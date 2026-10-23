const { GfxScene, GfxCamera, GfxMaterial, GfxModel, GfxNodeRenderer, GfxNodeRendererTransform } = require("../gl/scene.js")
const { ModelBuilder } = require("../util/modelBuilder.js")
const { Vec3 } = require("../math/vec3.js")
const { Mat4 } = require("../math/mat4.js")
const { Geometry } = require("../math/geometry.js")


const DEG = Math.PI / 180


// Rotation convention used by KMP files (and mirrored by the editor's guides):
// R = Rz(rz) * Ry(ry) * Rx(rx), with the point's up on the Y column and its forward on the Z column.
// The editor stores positions with Y and Z flipped and swapped, so normals are converted first.
function rotationBasis(rotation)
{
	const cx = Math.cos(rotation.x * DEG), sx = Math.sin(rotation.x * DEG)
	const cy = Math.cos(rotation.y * DEG), sy = Math.sin(rotation.y * DEG)
	const cz = Math.cos(rotation.z * DEG), sz = Math.sin(rotation.z * DEG)

	return {
		right:   new Vec3(cz * cy,  sz * cy, -sy),
		up:      new Vec3(cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx),
		forward: new Vec3(cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx)
	}
}


// Tilts a rotation so that its up vector matches the given ground normal (in editor space),
// keeping the original heading as closely as possible.
function alignRotationToNormal(rotation, editorNormal)
{
	const up = new Vec3(editorNormal.x, -editorNormal.z, -editorNormal.y).normalize()
	const basis = rotationBasis(rotation)

	let forward = basis.forward.sub(up.scale(basis.forward.dot(up)))
	if (forward.magn() < 0.0001)
		forward = basis.right.cross(up)
	forward = forward.normalize()

	const right = up.cross(forward)

	let rx, ry, rz
	if (Math.abs(right.z) > 0.99999)
	{
		ry = right.z > 0 ? -Math.PI / 2 : Math.PI / 2
		rx = Math.atan2(-forward.y, up.y)
		rz = 0
	}
	else
	{
		ry = -Math.asin(right.z)
		rx = Math.atan2(up.z, forward.z)
		rz = Math.atan2(right.y, right.x)
	}

	return new Vec3(rx / DEG + 0, ry / DEG + 0, rz / DEG + 0)
}


class PointViewer
{
	constructor(window, viewer, data)
	{
		this.window = window
		this.viewer = viewer
		this.data = data
        this.renderers = []
		
		this.scene = new GfxScene()
		this.sceneAfter = new GfxScene()
		
		this.hoveringOverPoint = null
		this.targetPos = null
		this.ctrlIsHeld = false
		this.pendingSingleSelection = null
		this.lastMoveHit = null

		this.lastAxisHotkey = ""
		this.snapCollision = this.viewer.cfg.snapToCollision
		this.lockX = this.viewer.cfg.lockAxisX
		this.lockY = this.viewer.cfg.lockAxisY
		this.lockZ = this.viewer.cfg.lockAxisZ
		
		this.modelPoint = new ModelBuilder()
			.addSphere(-150, -150, -150, 150, 150, 150)
			.calculateNormals()
			.makeModel(viewer.gl)
		
		this.modelPointSelection = new ModelBuilder()
			.addSphere(-250, -250, 250, 250, 250, -250)
			.calculateNormals()
			.makeModel(viewer.gl)
			
		this.modelPath = new ModelBuilder()
			.addCylinder(-150, -150, 0, 150, 150, 1000, 8, new Vec3(1, 0, 0))
			.calculateNormals()
			.makeModel(viewer.gl)
		
		this.modelArrow = new ModelBuilder()
			.addCone(-250, -250, 1000, 250, 250, 1300, 8, new Vec3(1, 0, 0))
			.calculateNormals()
			.makeModel(viewer.gl)
			
		this.modelArrowUp = new ModelBuilder()
			.addCone(-150, -150, 600, 150, 150, 1500, 8, new Vec3(0, 0.01, 1).normalize())
			.calculateNormals()
			.makeModel(viewer.gl)
	}
	
	
	setData(data)
	{
		this.data = data
		this.refresh()
	}
	
	
	destroy()
	{
		for (let r of this.renderers)
			r.detach()
		
		this.renderers = []
	}
	
	
	refresh()
	{
		for (let r of this.renderers)
			r.detach()
		
		this.renderers = []
		
		for (let point of this.points().nodes)
		{
			if (point.selected === undefined)
			{
				point.selected = false
				point.moveOrigin = point.pos
			}

			if (point.hidden === undefined)
				point.hidden = false

			if (point.hidden)
				point.selected = false
			
			point.renderer = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelPoint)
				.setMaterial(this.viewer.material)
			
			point.rendererSelected = new GfxNodeRendererTransform()
				.attach(this.sceneAfter.root)
				.setModel(this.modelPointSelection)
				.setMaterial(this.viewer.materialUnshaded)
				.setEnabled(false)
				
			point.rendererSelectedCore = new GfxNodeRenderer()
				.attach(point.rendererSelected)
				.setModel(this.modelPoint)
				.setMaterial(this.viewer.material)
				
			point.rendererDirection = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelPath)
				.setMaterial(this.viewer.material)
				
			point.rendererDirectionArrow = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelArrow)
				.setMaterial(this.viewer.material)
				
			point.rendererDirectionUp = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelArrowUp)
				.setMaterial(this.viewer.material)
				
			this.renderers.push(point.renderer)
			this.renderers.push(point.rendererSelected)
			this.renderers.push(point.rendererDirection)
			this.renderers.push(point.rendererDirectionArrow)
			this.renderers.push(point.rendererDirectionUp)
		}
	}
	
	
	getHoveringOverElement(cameraPos, ray, distToHit, includeSelected = true)
	{
		let elem = null
		
		let minDistToCamera = distToHit + 1000
		let minDistToPoint = 1000000
		for (let point of this.points().nodes)
		{
			if (this.isPointHidden(point))
				continue

			if (!includeSelected && point.selected)
				continue
			
			let distToCamera = point.pos.sub(cameraPos).magn()
			if (distToCamera >= minDistToCamera)
				continue
			
			let scale = this.viewer.getElementScale(point.pos)
			
			let pointDistToRay = Geometry.linePointDistance(ray.origin, ray.direction, point.pos)
			
			if (pointDistToRay < 150 * scale * 4 && pointDistToRay < minDistToPoint)
			{
				elem = point
				minDistToCamera = distToCamera
				minDistToPoint = pointDistToRay
			}
		}
		
		return elem
	}


	isPointHidden(point)
	{
		return point.hidden === true
	}
	
	
	selectAll()
	{
		for (let point of this.points().nodes)
			point.selected = !this.isPointHidden(point)
		
		this.refreshPanels()
	}
	
	
	unselectAll()
	{
		for (let point of this.points().nodes)
			point.selected = false
		
		this.refreshPanels()
	}
	
	
	toggleAllSelection()
	{
		let hasSelection = (this.points().nodes.find(p => p.selected) != null)
		
		if (hasSelection)
			this.unselectAll()
		else
			this.selectAll()
	}


	hideSelectedPoints()
	{
		let hasChange = false
		for (let point of this.points().nodes)
		{
			if (!point.selected || this.isPointHidden(point))
				continue

			point.hidden = true
			point.selected = false
			hasChange = true
		}

		if (!hasChange)
			return

		this.refreshPanels()
	}


	unhideAllPoints()
	{
		let hasChange = false
		for (let point of this.points().nodes)
		{
			if (!this.isPointHidden(point))
				continue

			point.hidden = false
			hasChange = true
		}

		if (!hasChange)
			return

		this.refreshPanels()
	}
	
	
	deleteSelectedPoints()
	{
		let pointsToDelete = []
		
		for (let point of this.points().nodes)
		{
			if (!point.selected)
				continue
			
			pointsToDelete.push(point)
		}
		
		for (let point of pointsToDelete)
			this.points().removeNode(point)
		
		this.refresh()
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}


	snapSelectedToY()
	{
		for (let point of this.points().nodes)
		{
			if (point.selected)
			{
				let hit = this.viewer.collision.raycast(point.pos, new Vec3(0, 0, 1))
				if (hit != null && point.pos.sub(hit.position).magn() > 1)
				{
					let check = this.viewer.collision.raycast(hit.position, new Vec3(0, 0, 1))
					if (check != null && check.position.sub(hit.position).magn() > 1)
						point.pos = hit.position.sub(point.pos.mul(new Vec3(0, 0, 2))).mul(new Vec3(1, 1, -1))
					else 
						point.pos = hit.position
				}
			}
		}
		
		this.refresh()
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}
	
	
	alignSelectedToGround(hit)
	{
		if (hit == null)
			return

		const surfaceNormal = (point) =>
		{
			// Probe the surface right under each point so a multi-selection follows curved roads
			const probeDir = hit.tri.normal.scale(-1)
			const probe = this.viewer.collision.raycast(point.pos.add(hit.tri.normal.scale(50)), probeDir)
			return probe != null ? probe.tri.normal : hit.tri.normal
		}

		for (let point of this.points().nodes)
		{
			if (!point.selected || point.rotation == null)
				continue

			if (point.alignOriginRotation == null)
				point.alignOriginRotation = point.rotation.clone()

			point.rotation = alignRotationToNormal(point.alignOriginRotation, surfaceNormal(point))
		}

		this.refreshPanels()
	}


	onKeyDown(ev)
	{
		if ((ev.key == "n" || ev.key == "N") && !ev.ctrlKey && !ev.metaKey && !ev.altKey)
		{
			if (this.viewer.mouseDown && this.viewer.mouseAction == "move" && this.lastMoveHit != null)
			{
				this.window.setNotSaved()
				this.alignSelectedToGround(this.lastMoveHit)
				return true
			}
			return false
		}

		if (this.viewer.mouseDown && !ev.ctrlKey && this.viewer.mouseAction == "move")
		{
			const setAxisLocks = (s, x, y, z) =>
			{
				if (this.lastAxisHotkey === s)
					return false

				if (!this.lastAxisHotkey)
				{
					// save old state
					this.snapCollision = this.viewer.cfg.snapToCollision
					this.lockX = this.viewer.cfg.lockAxisX
					this.lockY = this.viewer.cfg.lockAxisY
					this.lockZ = this.viewer.cfg.lockAxisZ
				}

				this.lastAxisHotkey = s

				if (this.hoveringOverPoint != null)
					this.targetPos = this.hoveringOverPoint.pos

				if (x || y || z)
					this.viewer.cfg.snapToCollision = false
				this.viewer.cfg.lockAxisX = x
				this.viewer.cfg.lockAxisY = y
				this.viewer.cfg.lockAxisZ = z

				this.window.refreshPanels()
			}

			switch (ev.key)
			{
				case "X":
					setAxisLocks("X", true, false, false)
					return true

				case "x":
					setAxisLocks("x", false, true, true)
					return true

				case "Y":
					setAxisLocks("Y", false, true, false)
					return true

				case "y":
					setAxisLocks("y", true, false, true)
					return true
				
				case "Z":
					setAxisLocks("Z", false, false, true)
					return true

				case "z":
					setAxisLocks("z", true, true, false)
					return true
			}
		}
		
		switch (ev.key)
		{
			case "A":
			case "a":
				this.toggleAllSelection()
				return true

			case "H":
			case "h":
				if (ev.altKey)
					this.unhideAllPoints()
				else
					this.hideSelectedPoints()
				return true
			
			case "Backspace":
			case "Delete":
			case "X":
			case "x":
				this.deleteSelectedPoints()
				return true

			case "Y":
			case "y":
				this.snapSelectedToY()
				return true
		}
		
		return false
	}
	
	
	onMouseDown(ev, x, y, cameraPos, ray, hit, distToHit, mouse3DPos)
	{
		this.pendingSingleSelection = null

		for (let point of this.points().nodes)
			point.moveOrigin = point.pos
		
		let hoveringOverElem = this.getHoveringOverElement(cameraPos, ray, distToHit)
		let hasMultiSelection = (this.points().nodes.filter(p => p.selected && !this.isPointHidden(p)).length > 1)
		
		if (!(ev.altKey || ev.ctrlKey || ev.metaKey) && hasMultiSelection && hoveringOverElem != null && hoveringOverElem.selected)
			this.pendingSingleSelection = hoveringOverElem
		else if (ev.altKey || (!(ev.ctrlKey || ev.metaKey) && (hoveringOverElem == null || !hoveringOverElem.selected)))
			this.unselectAll()

		if (ev.ctrlKey || ev.metaKey)
			this.ctrlIsHeld = true
		
		if (hoveringOverElem != null)
		{
			if (ev.altKey)
			{
				if (this.points().nodes.length >= this.points().maxNodes)
				{
					alert("KMP error!\n\nMaximum number of points surpassed (" + this.points().maxNodes + ")")
					return
				}
					let newPoint = this.points().addNode()
					this.points().onCloneNode(newPoint, hoveringOverElem)
					newPoint.hidden = false
					
					this.refresh()
				
				newPoint.selected = true
				this.targetPos = newPoint.moveOrigin.clone()
				this.viewer.setCursor("-webkit-grabbing")
				this.refreshPanels()
				this.window.setNotSaved()
			}
			else
			{
				hoveringOverElem.selected = true
				this.targetPos = hoveringOverElem.moveOrigin.clone()
				this.refreshPanels()
				this.viewer.setCursor("-webkit-grabbing")
			}
		}
		else if (ev.altKey)
		{
			if (this.points().nodes.length >= this.points().maxNodes)
			{
				alert("KMP error!\n\nMaximum number of points surpassed (" + this.points().maxNodes + ")")
				return
			}
				let newPoint = this.points().addNode()
				newPoint.pos = mouse3DPos
				newPoint.hidden = false
				
				this.refresh()
			newPoint.selected = true
			this.targetPos = newPoint.moveOrigin.clone()
			this.viewer.setCursor("-webkit-grabbing")
			this.refreshPanels()
			this.window.setNotSaved()
		}
	}
	
	
	onMouseMove(ev, x, y, cameraPos, ray, hit, distToHit)
	{
		// Mouse not held OR mouse held, ctrl held
		if (!this.viewer.mouseDown || this.ctrlIsHeld)
		{
			let lastHover = this.hoveringOverPoint
			this.hoveringOverPoint = this.getHoveringOverElement(cameraPos, ray, distToHit)
			
			if (this.hoveringOverPoint != null)
			{
				this.viewer.setCursor("-webkit-grab")
				if (this.ctrlIsHeld)
				{
					this.hoveringOverPoint.selected = true
					this.refreshPanels()
				}
			}
			
			if (this.hoveringOverPoint != lastHover)
				this.viewer.render()
		}
		// Mouse held, ctrl not held, holding point(s)
		else if (this.viewer.mouseAction == "move")
		{
			this.window.setNotSaved()
			this.viewer.setCursor("-webkit-grabbing")

			let moveVector = null
							
			let screenPosMoved = this.viewer.pointToScreen(this.targetPos)
			screenPosMoved.x += this.viewer.mouseMoveOffsetPixels.x
			screenPosMoved.y += this.viewer.mouseMoveOffsetPixels.y
			let pointRayMoved = this.viewer.getScreenRay(screenPosMoved.x, screenPosMoved.y)
			
			let hit = this.viewer.collision.raycast(pointRayMoved.origin, pointRayMoved.direction)
			if (this.viewer.cfg.snapToCollision && hit != null)
				moveVector = hit.position.sub(this.targetPos)
			else
			{
				let screenPos = this.viewer.pointToScreen(this.targetPos)
				let pointRay = this.viewer.getScreenRay(screenPos.x, screenPos.y)
				let origDistToScreen = this.targetPos.sub(pointRay.origin).magn()
				
				let direction = pointRayMoved.direction

				if (this.viewer.cfg.lockAxisX && this.viewer.cfg.lockAxisY && this.viewer.cfg.lockAxisZ)
				{
					return
				}
				else if (this.viewer.cfg.lockAxisX)
				{
					if (this.viewer.cfg.lockAxisY)
						direction = Geometry.lineLineProjection(pointRayMoved.origin, direction, this.targetPos, new Vec3(0, 1, 0))
					else if (this.viewer.cfg.lockAxisZ)
						direction = Geometry.lineLineProjection(pointRayMoved.origin, direction, this.targetPos, new Vec3(0, 0, 1))
					direction = direction.scale((this.targetPos.x - pointRayMoved.origin.x) / direction.x)
				}
				else if (this.viewer.cfg.lockAxisY)
				{
					if (this.viewer.cfg.lockAxisZ)
						direction = Geometry.lineLineProjection(pointRayMoved.origin, direction, this.targetPos, new Vec3(1, 0, 0))
					direction = direction.scale((this.targetPos.z - pointRayMoved.origin.z) / direction.z)
				}
				else if (this.viewer.cfg.lockAxisZ)
				{
					direction = direction.scale((this.targetPos.y - pointRayMoved.origin.y) / direction.y)
				}
				else
				{
					direction = direction.scale(origDistToScreen)
				}

				let newPos = pointRayMoved.origin.add(direction)

				if (this.viewer.cfg.lockAxisX)
					newPos.x = this.targetPos.x
				if (this.viewer.cfg.lockAxisY)
					newPos.z = this.targetPos.z
				if (this.viewer.cfg.lockAxisZ)
					newPos.y = this.targetPos.y
				
				moveVector = newPos.sub(this.targetPos)
			}

			for (let point of this.points().nodes)
			{
				if (!point.selected)
					continue
				
				point.pos = point.moveOrigin.add(moveVector)
			}

			this.lastMoveHit = hit
			if (this.viewer.keysDown["KeyN"])
				this.alignSelectedToGround(hit)
			
			this.refreshPanels()
		}
	}


    onMouseUp(ev, x, y)
	{
		this.ctrlIsHeld = false
		this.lastMoveHit = null
		for (let point of this.points().nodes)
			point.alignOriginRotation = null

		if (this.pendingSingleSelection != null)
		{
			let moved = (Math.abs(this.viewer.mouseMoveOffsetPixels.x) > 3 || Math.abs(this.viewer.mouseMoveOffsetPixels.y) > 3)
			if (!moved)
			{
				for (let point of this.points().nodes)
					point.selected = false
				this.pendingSingleSelection.selected = true
				this.refreshPanels()
			}
			this.pendingSingleSelection = null
		}

		if (this.lastAxisHotkey) {
			this.lastAxisHotkey = ""
			this.viewer.cfg.snapToCollision = this.snapCollision
			this.viewer.cfg.lockAxisX = this.lockX
			this.viewer.cfg.lockAxisY = this.lockY
			this.viewer.cfg.lockAxisZ = this.lockZ
			this.window.refreshPanels()
		}
	}
}


if (module)
	module.exports = { PointViewer }
