const { GfxScene, GfxCamera, GfxMaterial, GfxModel, GfxNodeRenderer, GfxNodeRendererTransform } = require("../gl/scene.js")
const { ModelBuilder } = require("../util/modelBuilder.js")
const { Vec3 } = require("../math/vec3.js")
const { Mat4 } = require("../math/mat4.js")
const { Geometry } = require("../math/geometry.js")
const Gravity = require("../util/gravityField.js")
const Checkpoint3D = require("../util/checkpoint3D.js")

// Display extent of an unlimited (<= 0) 3D checkpoint height
const UNLIMITED_HEIGHT_DISPLAY = 2000


class ViewerCheckpoints
{
	constructor(window, viewer, data)
	{
		this.window = window
		this.viewer = viewer
		this.data = data
		
		this.scene = new GfxScene()
		this.sceneAfter = new GfxScene()
		this.scenePanels = new GfxScene()
		this.sceneSidePanels = new GfxScene()
		
		this.hoveringOverPoint = null
		this.linkingPoints = false
		this.multiSelect = false
		this.pendingSingleSelection = null
		this.targetPos = null
		
		this.zTop = 0
		this.zBottom = 0
		
		this.modelPoint = new ModelBuilder()
			.addSphere(-150, -150, -150, 150, 150, 150)
			.calculateNormals()
			.makeModel(viewer.gl)
		
		this.modelPointSelection = new ModelBuilder()
			.addSphere(-250, -250, 250, 250, 250, -250)
			.calculateNormals()
			.makeModel(viewer.gl)
			
		this.modelPath = new ModelBuilder()
			.addCylinder(-100, -100, 0, 100, 100, 1)
			.calculateNormals()
			.makeModel(viewer.gl)
		
		this.modelArrow = new ModelBuilder()
			.addCone(-250, -250, -500, 250, 250, 0)
			.calculateNormals()
			.makeModel(viewer.gl)

		this.modelDirArrow = new ModelBuilder()
			.addCone(-100, -200, 0, 100, 200, 400, 8, new Vec3(1, 0, 0))
			.calculateNormals()
			.makeModel(viewer.gl)
		
		let panelFrontColor = [1, 1, 1, 1]
		let panelBackColor = [1, 1, 1, 0.5]
		this.modelPanel = new ModelBuilder()
			.addQuad(new Vec3(0, 0, 1), new Vec3(1, 0, 1), new Vec3(1, 0, 0), new Vec3(0, 0, 0), panelFrontColor, panelFrontColor, panelFrontColor, panelFrontColor)
			.addQuad(new Vec3(0, 0, 0), new Vec3(1, 0, 0), new Vec3(1, 0, 1), new Vec3(0, 0, 1), panelBackColor, panelBackColor, panelBackColor, panelBackColor)
			.calculateNormals()
			.makeModel(viewer.gl)
			
		this.modelPanelWithoutBacksize = new ModelBuilder()
			.addQuad(new Vec3(0, 0, 1), new Vec3(1, 0, 1), new Vec3(1, 0, 0), new Vec3(0, 0, 0), panelFrontColor, panelFrontColor, panelFrontColor, panelFrontColor)
			.calculateNormals()
			.makeModel(viewer.gl)
			
		this.renderers = []
	}
	
	
	setModel(model)
	{
		if (this.window.noModelLoaded)
		{
			let bbox = model.getBoundingBox()
			this.zTop = bbox.zMin - 1000
			this.refreshPanels()
		}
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
	
	
	// A multi-selection edit runs its callback once per selected checkpoint, so the warning is
	// rebuilt once afterwards instead of every time
	scheduleLinkWarning()
	{
		if (this.linkWarningPending)
			return
		this.linkWarningPending = true
		Promise.resolve().then(() =>
		{
			this.linkWarningPending = false
			this.updateLinkWarning()
		})
	}


	// Links the game's left/right test can't follow (see Checkpoint3D.findBadLinks). Updated in place
	// so typing in a field doesn't lose focus.
	updateLinkWarning()
	{
		if (this.linkWarning == null)
			return
		// Topology edits renumber the checkpoints only later (setUndoPoint), so number them now
		this.data.refreshIndices(this.viewer.cfg.isBattleTrack)
		let bad = Checkpoint3D.findBadLinks(this.data.checkpointPoints.nodes)
		let list = bad.slice(0, 8).map(([a, b]) => a.pointIndex + " \u2192 " + b.pointIndex).join(", ")
		this.linkWarning.innerHTML = (bad.length == 0 ? "" :
			"<strong>\u26a0 The game can lose karts between checkpoints " + list + (bad.length > 8 ? ", ..." : "") +
			"</strong> (too much roll and width change between them). Add a checkpoint in between.")
	}


	refreshPanels()
	{
		let panel = this.window.addPanel("Checkpoints", false, (open) => { if (open) this.viewer.setSubviewer(this) })
		this.panel = panel
		
		panel.addText(null, "<strong>Hold Alt + Click:</strong> Create Checkpoint")
		panel.addText(null, "<strong>Hold Alt + Drag Point:</strong> Extend Path")
		panel.addText(null, "<strong>Hold Ctrl:</strong> Multiselect")

		panel.addCheckbox(null, "Render vertical panels", this.viewer.cfg.checkpointsEnableVerticalPanels, (x) => this.viewer.cfg.checkpointsEnableVerticalPanels = x)
		panel.addCheckbox(null, "Render respawn point links", this.viewer.cfg.checkpointsEnableRespawnPointLinks, (x) => this.viewer.cfg.checkpointsEnableRespawnPointLinks = x)
		panel.addCheckbox(null, "Render direction indicators", this.viewer.cfg.checkpointsEnableDirectionArrows, (x) => this.viewer.cfg.checkpointsEnableDirectionArrows = x)
		if (this.viewer.cfg.enableRrFeatures || this.is3D())
			panel.addCheckbox(null, "3D checkpoints (RR)", this.is3D(), (x) => this.setCheckpoints3D(x))
		this.linkWarning = (this.is3D() ? panel.addText(null, "") : null)
		this.updateLinkWarning()
		panel.addSpacer(null)

		panel.addButton(null, "(A) Select/Unselect All", () => this.toggleAllSelection())
		panel.addButton(null, "(X) Delete Selected", () => this.deleteSelectedPoints())
		panel.addButton(null, "(U) Unlink Selected", () => this.unlinkSelectedPoints())
		panel.addButton(null, "(I) Select In-Between 2 Selected", () => this.selectBetweenTwoSelectedPoints())
		panel.addButton(null, "(S) Toggle Show Loaded Checkpoints", () => this.toggleShowLoaded())
		panel.addButton(null, "(E) Clear Respawn Point Assignment", () => this.clearRespawnPoints())
		panel.addButton(null, "(R) Assign Selected Respawn Point", () => this.assignRespawnPoints())
		if (this.is3D())
		{
			panel.addButton(null, "Up From Gravity Field", () => this.setSelectedUpFromGravity())
			panel.addButton(null, "Snap Heights To Collision", () => this.snapSelectedHeightsToCollision())
		}
		panel.addSpacer(null)

		panel.addSelectionNumericInput(null, "Editing Y", -1000000, 1000000, -this.zTop, null, 100.0, true, false, (x, i) => { this.zTop = -x })

		let selectedPoints = this.data.checkpointPoints.nodes.filter(p => p.selected[0] || p.selected[1])
		
		let selectionGroup = panel.addGroup(null, "Selection:")
		let enabled = (selectedPoints.length > 0)
		let multiedit = (selectedPoints.length > 1)
		
		if (selectedPoints.length == 1)
		{
			const formatNum = (x) =>
			{
				if (x === null || x === undefined)
					return ""
				
				return x.toString()
			}
			
			const formatNumHex = (x) =>
			{
				if (x === null || x === undefined)
					return ""
				
				return x.toString() + " (0x" + x.toString(16) + ")"
			}

			const setPath = (x) => 
			{
				if (selectedPoints[0].pointIndex != 0 && selectedPoints[0].prev.length == 1 && selectedPoints[0].prev[0].node.next.length == 1)
				{
					this.window.setNotSaved()
					selectedPoints[0].firstInPath = x
					this.refresh()
				}
				else
				{
					selectedPoints[0].firstInPath = true
				}
			}

			const getCompletion = () =>
			{
				let maxLayer = this.data.checkpointPoints.maxLayer
				let groupCompletion = selectedPoints[0].pathPointIndex / selectedPoints[0].pathLen
				let overallCompletion = (groupCompletion + selectedPoints[0].pathLayer) / (maxLayer + 1)
				return overallCompletion !== NaN ? (100 * overallCompletion).toFixed(4).toString() + "%" : "N/A"
			}
			
			panel.addText(selectionGroup, "<strong>CKPH Index:</strong> " + formatNumHex(selectedPoints[0].pathIndex) + ", point #" + formatNum(selectedPoints[0].pathPointIndex))
			panel.addText(selectionGroup, "<strong>CKPT Index:</strong> " + formatNumHex(selectedPoints[0].pointIndex))
			panel.addText(selectionGroup, "<strong>Group Layer:</strong> " + formatNum(selectedPoints[0].pathLayer))
			panel.addText(selectionGroup, "<strong>Lap Completion:</strong> " + getCompletion())
			panel.addCheckbox(selectionGroup, "Start new checkpoint group", selectedPoints[0].firstInPath, setPath)
		}
		
		for (let which = 0; which < 2; which++)
		{
			panel.addSelectionNumericInput(selectionGroup, "X" + (which + 1), -1000000, 1000000, selectedPoints.map(p =>  p.pos[which].x), null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].pos[which].x =  x; this.scheduleLinkWarning() })
			if (this.is3D())
				panel.addSelectionNumericInput(selectionGroup, "Y" + (which + 1), -1000000, 1000000, selectedPoints.map(p => -p.pos[which].z), null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].pos[which].z = -x; this.forgetRawHeight(selectedPoints[i], which); this.scheduleLinkWarning() })
			panel.addSelectionNumericInput(selectionGroup, "Z" + (which + 1), -1000000, 1000000, selectedPoints.map(p => -p.pos[which].y), null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].pos[which].y = -x; this.scheduleLinkWarning() })
		}
		panel.addSelectionNumericInput(selectionGroup,  "Type",        0,     255, selectedPoints.map(p =>  p.type),     null, 1.0,   enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].type     =  x; this.scheduleLinkWarning() })
		
		let respawnCount = this.data.respawnPoints.nodes.length
		const respawnIndex = (node) => { return this.data.respawnPoints.nodes.indexOf(node.respawnNode) }
		panel.addSelectionNumericInput(selectionGroup, "Respawn", 0, respawnCount - 1, selectedPoints.map(p => respawnIndex(p)), null, 1.0, enabled, multiedit, (x, i) => 
			{ this.window.setNotSaved(); selectedPoints[i].respawnNode = this.data.respawnPoints.nodes[x] })
		
		panel.addText(selectionGroup, "<strong>Type 0:</strong> Lap Counter")
		panel.addText(selectionGroup, "<strong>Type 1-254:</strong> Key Checkpoints")
		panel.addText(selectionGroup, "<strong>Type 255:</strong> Regular Checkpoint")

		if (this.is3D())
		{
			// Up vector and heights are shown and stored in game space (Y up)
			const getUp = (p) => (p.up3D || new Vec3(0, 1, 0))
			const setUp = (i, axis, x) =>
			{
				this.window.setNotSaved()
				selectedPoints[i].up3D = getUp(selectedPoints[i]).clone()
				selectedPoints[i].up3D[axis] = x
				this.scheduleLinkWarning()
			}

			panel.addSpacer(selectionGroup)
			panel.addText(selectionGroup, "<strong>3D Checkpoint:</strong>")
			panel.addSelectionNumericInput(selectionGroup, "Up X", -1000000, 1000000, selectedPoints.map(p => getUp(p).x), null, 0.1, enabled, multiedit, (x, i) => setUp(i, "x", x))
			panel.addSelectionNumericInput(selectionGroup, "Up Y", -1000000, 1000000, selectedPoints.map(p => getUp(p).y), null, 0.1, enabled, multiedit, (x, i) => setUp(i, "y", x))
			panel.addSelectionNumericInput(selectionGroup, "Up Z", -1000000, 1000000, selectedPoints.map(p => getUp(p).z), null, 0.1, enabled, multiedit, (x, i) => setUp(i, "z", x))
			panel.addSelectionNumericInput(selectionGroup, "Height Above", -1000000, 1000000, selectedPoints.map(p => p.heightAbove), null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].heightAbove = x })
			panel.addSelectionNumericInput(selectionGroup, "Height Below", -1000000, 1000000, selectedPoints.map(p => p.heightBelow), null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].heightBelow = x })
			panel.addText(selectionGroup, "<strong>Height &lt;= 0:</strong> Unlimited")
		}

		if (this.viewer.cfg.enableRrFeatures)
		{
			panel.addSpacer(selectionGroup)
			panel.addText(selectionGroup, "<strong>Checkpoint Music:</strong>")
			panel.addSelectionDropdown(selectionGroup, "Music Action", selectedPoints.map(p => p.rrMusic & 3), [
				{ str: "None", value: 0 },
				{ str: "Next BRSTM", value: 1 },
				{ str: "Final Lap BRSTM", value: 2 },
			], enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].rrMusic = (selectedPoints[i].rrMusic & 4) | x })
			panel.addSelectionDropdown(selectionGroup, "Lap Jingle", selectedPoints.map(p => (p.rrMusic >> 2) & 1), [
				{ str: "Off", value: 0 },
				{ str: "On", value: 1 },
			], enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].rrMusic = (selectedPoints[i].rrMusic & 3) | (x << 2) })
		}
	}
	
	
	is3D()
	{
		return !!this.data.checkpoints3D
	}


	// Editor Z of the top-most collision surface under an editor-space point (editor Z points down), or null
	getCollisionZ(pos)
	{
		// Without a course model the collision is just the editor's placeholder slab
		let collision = this.viewer.collision
		if (collision == null || collision.bboxMin == null || collision.isPlaceholder)
			return null

		// Two-sided: a ceiling road's triangles face down, away from this ray
		let hit = collision.raycast(new Vec3(pos.x, pos.y, collision.bboxMin.z - 1000), new Vec3(0, 0, 1), undefined, true, true)
		return (hit != null ? hit.position.z : null)
	}


	// Keeps the current height of a point that has no collision under it
	// Returns whether anything changed
	snapHeightsToCollision(point)
	{
		let changed = false
		for (let which = 0; which < 2; which++)
		{
			let z = this.getCollisionZ(point.pos[which])
			if (z == null)
				continue
			// Equal as saved (float32): keep the stored height as it is, signed zero included
			if (Math.fround(point.pos[which].z) !== Math.fround(z))
			{
				point.pos[which].z = z
				changed = true
			}
			if (this.forgetRawHeight(point, which))
				changed = true
		}
		return changed
	}


	// A height the user changed mustn't go back out as the inf/NaN it was loaded with (the writer
	// keeps those words for heights still at 0). Copied first, undo snapshots share the array.
	forgetRawHeight(point, which)
	{
		if (point.raw3D == null || point.raw3D[which] === undefined)
			return false
		// Only a non-finite word makes a difference when saving (finite ones are written as is anyway)
		let wasNonFinite = ((point.raw3D[which] >>> 0) & 0x7f800000) == 0x7f800000
		point.raw3D = point.raw3D.slice()
		point.raw3D[which] = undefined
		return wasNonFinite
	}


	// Gravity field "up" (game space) at the checkpoint's midpoint, (0, 1, 0) outside fields
	getGravityUp(point)
	{
		let mid = Gravity.editorToGame(point.pos[0].add(point.pos[1]).scale(0.5))
		let up = Gravity.getGravityUpAt(this.data.areaPoints.nodes, mid)
		return (up != null ? up : new Vec3(0, 1, 0))
	}


	setCheckpoints3D(enabled)
	{
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (!enabled)
			{
				// 2D mode draws everything at the editing height; keep the 3D heights for turning it back on
				point.heights3D = [point.pos[0].z, point.pos[1].z]
				continue
			}

			if (point.heights3D != null)
			{
				point.pos[0].z = point.heights3D[0]
				point.pos[1].z = point.heights3D[1]
			}
			else
			{
				point.pos[0].z = this.zTop
				point.pos[1].z = this.zTop
				this.snapHeightsToCollision(point)
			}

			if (point.up3D == null)
				point.up3D = this.getGravityUp(point)
		}

		this.data.checkpoints3D = enabled
		this.refresh()
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}


	setSelectedUpFromGravity()
	{
		// Only an actual change gets an undo point (one that changes nothing would cut off redo)
		let changed = false
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (!(point.selected[0] || point.selected[1]))
				continue
			let up = this.getGravityUp(point)
			let old = point.up3D
			// Compared as the float32 that gets saved, so recomputing the same up isn't a change
			let f = Math.fround
			if (old != null && f(old.x) === f(up.x) && f(old.y) === f(up.y) && f(old.z) === f(up.z))
				continue
			point.up3D = up
			changed = true
		}

		this.refreshPanels()
		if (!changed)
			return
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}


	snapSelectedHeightsToCollision()
	{
		let changed = false
		for (let point of this.data.checkpointPoints.nodes)
			if ((point.selected[0] || point.selected[1]) && this.snapHeightsToCollision(point))
				changed = true

		this.refreshPanels()
		if (!changed)
			return
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}


	refresh()
	{
		for (let r of this.renderers)
			r.detach()
		
		this.renderers = []
		
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (point.selected === undefined)
			{
				point.selected = [false, false]
				point.moveOrigin = [point.pos[0], point.pos[1]]
			}

			if (point.hidden === undefined)
				point.hidden = false

			if (point.hidden)
				point.selected = [false, false]
			
			let renderer1 = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelPoint)
				.setMaterial(this.viewer.material)
			
			let renderer2 = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelPoint)
				.setMaterial(this.viewer.materialColor)
				
			point.renderer = [renderer1, renderer2]
			
			point.rendererCheckbar = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelPath)
				.setMaterial(this.viewer.material)

			point.rendererDirArrow = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelDirArrow)
				.setMaterial(this.viewer.material)
				
			point.rendererCheckpanel = new GfxNodeRendererTransform()
				.attach(this.scenePanels.root)
				.setModel(this.modelPanelWithoutBacksize)
				.setMaterial(this.viewer.material)
			
			point.rendererRespawnLink = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.modelPath)
				.setMaterial(this.viewer.material)

			point.rendererGate = new GfxNodeRendererTransform()
				.attach(this.scenePanels.root)
				.setModel(this.modelPanel)
				.setMaterial(this.viewer.material)
				.setEnabled(false)

			let rendererSelected1 = new GfxNodeRendererTransform()
				.attach(this.sceneAfter.root)
				.setModel(this.modelPointSelection)
				.setMaterial(this.viewer.materialUnshaded)
				.setEnabled(false)
				
			let rendererSelectedCore1 = new GfxNodeRenderer()
				.attach(rendererSelected1)
				.setModel(this.modelPoint)
				.setMaterial(this.viewer.material)
				
			let rendererSelected2 = new GfxNodeRendererTransform()
				.attach(this.sceneAfter.root)
				.setModel(this.modelPointSelection)
				.setMaterial(this.viewer.materialUnshaded)
				.setEnabled(false)
				
			let rendererSelectedCore2 = new GfxNodeRenderer()
				.attach(rendererSelected2)
				.setModel(this.modelPoint)
				.setMaterial(this.viewer.material)
				
			point.rendererSelected = [rendererSelected1, rendererSelected2]
			point.rendererSelectedCore = [rendererSelectedCore1, rendererSelectedCore2]
			
			this.renderers.push(renderer1)
			this.renderers.push(renderer2)
			this.renderers.push(rendererSelected1)
			this.renderers.push(rendererSelected2)
			this.renderers.push(point.rendererCheckbar)
			this.renderers.push(point.rendererDirArrow)
			this.renderers.push(point.rendererCheckpanel)
			this.renderers.push(point.rendererRespawnLink)
			this.renderers.push(point.rendererGate)
				
			point.rendererOutgoingPaths = []
			point.rendererOutgoingPathArrows = []
			point.rendererOutgoingPathPanels = []
			point.rendererOutgoingQuads = []
			
			for (let next of point.next)
			{
				let rPath1 = new GfxNodeRendererTransform()
					.attach(this.scene.root)
					.setModel(this.modelPath)
					.setMaterial(this.viewer.material)
					
				let rArrow1 = new GfxNodeRendererTransform()
					.attach(this.scene.root)
					.setModel(this.modelArrow)
					.setMaterial(this.viewer.material)
					
				let rPath2 = new GfxNodeRendererTransform()
					.attach(this.scene.root)
					.setModel(this.modelPath)
					.setMaterial(this.viewer.material)
					
				let rArrow2 = new GfxNodeRendererTransform()
					.attach(this.scene.root)
					.setModel(this.modelArrow)
					.setMaterial(this.viewer.material)
					
				let rPanel1 = new GfxNodeRendererTransform()
					.attach(this.sceneSidePanels.root)
					.setModel(this.modelPanel)
					.setMaterial(this.viewer.material)
					
				let rPanel2 = new GfxNodeRendererTransform()
					.attach(this.sceneSidePanels.root)
					.setModel(this.modelPanel)
					.setMaterial(this.viewer.material)
				/*
				let modelQuad = new ModelBuilder()
					.addQuad(point.pos[0], point.pos[1], next.node.pos[1], next.node.pos[0])
					.calculateNormals()
					.makeModel(this.viewer.gl)
				let rQuad = new GfxNodeRendererTransform()
					.attach(this.scene.root)
					.setModel(modelQuad)
					.setMaterial(this.viewer.material)
				*/
				point.rendererOutgoingPaths.push([rPath1, rPath2])
				point.rendererOutgoingPathArrows.push([rArrow1, rArrow2])
				point.rendererOutgoingPathPanels.push([rPanel1, rPanel2])
				//point.rendererOutgoingQuads.push(rQuad)
					
				this.renderers.push(rPath1)
				this.renderers.push(rPath2)
				this.renderers.push(rArrow1)
				this.renderers.push(rArrow2)
				this.renderers.push(rPanel1)
				this.renderers.push(rPanel2)
				//this.renderers.push(rQuad)
			}
		}
		
		this.refreshPanels()
	}
	
	
	getHoveringOverElement(cameraPos, ray, distToHit, includeSelected = true)
	{
		let elem = null
		
		let minDistToCamera = distToHit + 1000
		let minDistToPoint = 1000000
		for (let which = 0; which < 2; which++)
		{
			for (let point of this.data.checkpointPoints.nodes)
			{
				if (point.hidden === true)
					continue

				if (!includeSelected && point.selected[which])
					continue
				
				let distToCamera = point.pos[which].sub(cameraPos).magn()
				if (distToCamera >= minDistToCamera)
					continue
				
				let scale = this.viewer.getElementScale(point.pos[which])
				
				let pointDistToRay = Geometry.linePointDistance(ray.origin, ray.direction, point.pos[which])
				
				if (pointDistToRay < 150 * scale * 4 && pointDistToRay < minDistToPoint)
				{
					elem = { point, which }
					minDistToCamera = distToCamera
					minDistToPoint = pointDistToRay
				}
			}
		}
		
		return elem
	}
	
	
	selectAll()
	{
		for (let point of this.data.checkpointPoints.nodes)
			point.selected = (point.hidden === true ? [false, false] : [true, true])
		
		this.refreshPanels()
	}
	
	
	unselectAll()
	{
		for (let point of this.data.checkpointPoints.nodes)
			point.selected = [false, false]
		
		this.refreshPanels()
	}
	
	
	toggleAllSelection()
	{
		let hasSelection = (this.data.checkpointPoints.nodes.find(p => p.selected[0] || p.selected[1]) != null)
		
		if (hasSelection)
			this.unselectAll()
		else
			this.selectAll()
	}


	hideSelectedPoints()
	{
		let hasChange = false
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (point.hidden === true || (!point.selected[0] && !point.selected[1]))
				continue

			point.hidden = true
			point.selected = [false, false]
			hasChange = true
		}

		if (!hasChange)
			return

		this.refreshPanels()
	}


	unhideAllPoints()
	{
		let hasChange = false
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (point.hidden !== true)
				continue

			point.hidden = false
			hasChange = true
		}

		if (!hasChange)
			return

		this.refreshPanels()
	}


	findPathBetweenPoints(startPoint, endPoint)
	{
		let queue = [startPoint]
		let visited = new Set([startPoint])
		let parent = new Map([[startPoint, null]])
		
		while (queue.length > 0)
		{
			let point = queue.shift()
			if (point == endPoint)
				break
			
			let neighbors = []
			for (let next of point.next)
				neighbors.push(next.node)
			for (let prev of point.prev)
				neighbors.push(prev.node)
			
			for (let neighbor of neighbors)
			{
				if (neighbor == null || neighbor.hidden === true || visited.has(neighbor))
					continue
				
				visited.add(neighbor)
				parent.set(neighbor, point)
				queue.push(neighbor)
			}
		}
		
		if (!visited.has(endPoint))
			return null
		
		let path = []
		let cur = endPoint
		while (cur != null)
		{
			path.push(cur)
			cur = parent.get(cur)
		}
		
		return path.reverse()
	}


	selectBetweenTwoSelectedPoints()
	{
		let selectedPoints = this.data.checkpointPoints.nodes.filter(p => p.hidden !== true && (p.selected[0] || p.selected[1]))
		if (selectedPoints.length != 2)
			return false
		
		let path = this.findPathBetweenPoints(selectedPoints[0], selectedPoints[1])
		if (path == null)
			return false
		
		for (let point of path)
			point.selected = [true, true]
		
		this.refreshPanels()
		return true
	}
	
	
	deleteSelectedPoints()
	{
		let pointsToDelete = []
		
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (!point.selected[0] && !point.selected[1])
				continue
			
			pointsToDelete.push(point)
		}
		
		for (let point of pointsToDelete)
		{
			let nextPoints = point.next.map((x) => x)
			let prevPoints = point.prev.map((x) => x)

			this.data.checkpointPoints.removeNode(point)
			
			for (let next of nextPoints)
			{
				if (next.node.pointIndex != 0 && next.node.prev.length == 1 && next.node.prev[0].node.next.length == 1)
					next.node.firstInPath = false
				else
					next.node.firstInPath = true
			}
			
			for (let prev of prevPoints)
				for (let adj of prev.node.next)
				{
					if (adj.node.pointIndex != 0 && adj.node.prev.length == 1 && adj.node.prev[0].node.next.length == 1)
						adj.node.firstInPath = false
					else
						adj.node.firstInPath = true
				}
		}

		this.refresh()
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}
	
	
	unlinkSelectedPoints()
	{
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (!point.selected[0] && !point.selected[1])
				continue
			
			let nextPointsToUnlink = []
			
			for (let next of point.next)
			{
				if (!next.node.selected[0] && !next.node.selected[1])
					continue
				
				nextPointsToUnlink.push(next.node)
			}
			
			for (let next of nextPointsToUnlink)
			{
				this.data.checkpointPoints.unlinkNodes(point, next)

				if (next.pointIndex != 0 && next.prev.length == 1 && next.prev[0].node.next.length == 1)
					next.firstInPath = false
				else
					next.firstInPath = true
			}
			
			for (let next of point.next)
			{
				if (next.node.pointIndex != 0 && next.node.prev.length == 1 && next.node.prev[0].node.next.length == 1)
					next.node.firstInPath = false
				else
					next.node.firstInPath = true
			}
		}
		
		this.refresh()
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}
	
	
	clearRespawnPoints()
	{
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (!point.selected[0] && !point.selected[1])
				continue
			
			point.respawnNode = null
		}
		
		this.refresh()
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}
	
	
	assignRespawnPoints()
	{
		let selectedRespawnNodes = this.data.respawnPoints.nodes.filter(p => p.selected === true)
		if (selectedRespawnNodes.length != 1)
		{
			alert("Select a single point using the Respawn Points panel.")
			return
		}
		
		for (let point of this.data.checkpointPoints.nodes)
		{
			if (!point.selected[0] && !point.selected[1])
				continue
			
			point.respawnNode = selectedRespawnNodes[0]
		}
		
		this.refresh()
		this.window.setNotSaved()
		this.window.setUndoPoint()
	}


	toggleShowLoaded()
	{
		let notAllRendered = this.data.checkpointPoints.nodes.some(p => !p.isRendered)

		for (let point of this.data.checkpointPoints.nodes)
			point.isRendered = notAllRendered

		if (notAllRendered)
			return


		let selectedPoints = []

		for (let point of this.data.checkpointPoints.nodes)
		{
			if (!point.selected[0] && !point.selected[1])
				continue

			point.isRendered = true
			selectedPoints.push(point)
		}

		while (selectedPoints.length > 0)
		{
			let point = selectedPoints.pop()

			for (let prev of point.prev)
			{
				if (prev.node.isRendered)
					continue

				prev.node.isRendered = true

				if (prev.node.type == 255)
					selectedPoints.push(prev.node)
			}

			for (let next of point.next)
			{
				if (next.node.isRendered)
					continue

				next.node.isRendered = true

				if (next.node.type == 255)
					selectedPoints.push(next.node)
			}
		}
	}
	
	
	onKeyDown(ev)
	{
		if (ev.ctrlKey || ev.metaKey)
			return false
		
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
				
			case "U":
			case "u":
				this.unlinkSelectedPoints()
				return true
				
			case "E":
			case "e":
				this.clearRespawnPoints()
				return true

			case "S":
			case "s":
				this.toggleShowLoaded()
				return true
				
			case "R":
			case "r":
				this.assignRespawnPoints()
				return true

			case "I":
			case "i":
				return this.selectBetweenTwoSelectedPoints()
		}
		
		return false
	}
	
	
	onMouseDown(ev, x, y, cameraPos, ray, hit, distToHit, mouse3DPos)
	{

		this.linkingPoints = false
		this.pendingSingleSelection = null
		this.targetPos = null

		for (let point of this.data.checkpointPoints.nodes)
			point.moveOrigin = [point.pos[0], point.pos[1]]
		
		let hoveringOverElem = this.getHoveringOverElement(cameraPos, ray, distToHit)
		let hasMultiSelection = (this.data.checkpointPoints.nodes.filter(p => p.hidden !== true && (p.selected[0] || p.selected[1])).length > 1)
		
		if (!(ev.altKey || ev.ctrlKey || ev.metaKey) && hasMultiSelection && hoveringOverElem != null && hoveringOverElem.point.selected[hoveringOverElem.which])
			this.pendingSingleSelection = hoveringOverElem
		else if (ev.altKey || (!(ev.ctrlKey || ev.metaKey) && (hoveringOverElem == null || !hoveringOverElem.point.selected[hoveringOverElem.which])))
			this.unselectAll()

		if (ev.ctrlKey || ev.metaKey)
			this.multiSelect = true
		
		if (hoveringOverElem != null)
		{
			if (ev.altKey)
			{
				if (hoveringOverElem.point.next.length >= this.data.checkpointPoints.maxNextNodes)
				{
					alert("Node link error!\n\nMax outgoing connections to a point surpassed (maximum " + this.data.checkpointPoints.maxNextNodes + ")")
					return
				}

				let newPoint = this.data.checkpointPoints.addNode()
				newPoint.pos = [hoveringOverElem.point.pos[0], hoveringOverElem.point.pos[1]]
				newPoint.respawnNode = hoveringOverElem.point.respawnNode
				// In 2D mode leave up unset so turning 3D on samples the new point's own spot
				newPoint.up3D = (this.is3D() && hoveringOverElem.point.up3D ? hoveringOverElem.point.up3D.clone() : null)
				newPoint.heightAbove = hoveringOverElem.point.heightAbove
				newPoint.heightBelow = hoveringOverElem.point.heightBelow
				this.placedPoint3D = (this.is3D() ? newPoint : null)
				
				this.data.checkpointPoints.linkNodes(hoveringOverElem.point, newPoint)

				if (hoveringOverElem.point.next.length > 1)
					for (let next of hoveringOverElem.point.next)
						next.node.firstInPath = true
				
				this.refresh()
				
				newPoint.selected = [true, true]
				this.linkingPoints = true
				this.data.refreshIndices(this.viewer.cfg.isBattleTrack)
				this.viewer.setCursor("-webkit-grabbing")
				this.refreshPanels()
				this.window.setNotSaved()
			}
			else
			{
				hoveringOverElem.point.selected[hoveringOverElem.which] = true
				this.refreshPanels()
				this.viewer.setCursor("-webkit-grabbing")
			}

			this.targetPos = hoveringOverElem.point.pos[hoveringOverElem.which].clone()
		}
		else if (ev.altKey)
		{
			let newPoint = this.data.checkpointPoints.addNode()

			if (this.is3D())
			{
				// On the mesh where clicked (else the editing height snapped to collision), up from the gravity field.
				// Raycast again forward-only: the viewer's raycast takes the distance absolute, so its hit can be
				// a triangle behind the camera.
				hit = (this.viewer.collision != null ? this.viewer.collision.raycast(ray.origin, ray.direction, undefined, true) : null)
				let pos = (hit != null ? hit.position : Geometry.lineZPlaneIntersection(ray.origin, ray.direction, this.zTop))
				let inFront = (hit != null || (this.zTop - ray.origin.z) / ray.direction.z > 0)
				if (!pos.isFinite() || !inFront)
				{
					// Looking along or away from the editing plane: there's nowhere to put it
					this.data.checkpointPoints.removeNode(newPoint)
					return
				}
				// Across the clicked surface: along its horizontal tangent, so on a wall the second end stays on
				// the wall (a fixed +X would stick out of a wall facing X); +X on flat ground
				let across = new Vec3(1000, 0, 0)
				if (hit != null)
				{
					let n = hit.tri.normal
					let tangent = n.cross(new Vec3(0, 0, 1))
					if (tangent.magn() > 0.5)
						across = tangent.normalize().scale(1000)
					else
						across = new Vec3(1000, 0, -1000 * n.x / n.z)  // +X tilted into the clicked surface (|n.z| > 0.86 here)
				}
				newPoint.pos[0] = pos
				newPoint.pos[1] = pos.add(across)
				if (hit == null)
					this.snapHeightsToCollision(newPoint)
				// On a mesh hit both ends keep the clicked height: a separate top-down raycast for the other
				// end would land on a bridge above the clicked road
				newPoint.up3D = this.getGravityUp(newPoint)
				this.placedPoint3D = newPoint
				this.targetPos = newPoint.pos[0].clone()
			}
			else
			{
				let zTopHit = Geometry.lineZPlaneIntersection(ray.origin, ray.direction, this.zTop)

				newPoint.pos[0] = zTopHit
				newPoint.pos[1] = zTopHit.add(new Vec3(1000, 0, 0))

				newPoint.pos[0].z = 0
				newPoint.pos[1].z = 0
			}

			newPoint.firstInPath = true
			
			this.refresh()
			newPoint.selected[0] = true
			newPoint.selected[1] = true
			this.data.refreshIndices(this.viewer.cfg.isBattleTrack)
			this.viewer.setCursor("-webkit-grabbing")
			this.refreshPanels()
			this.window.setNotSaved()
		}
	}
	
	
	onMouseMove(ev, x, y, cameraPos, ray, hit, distToHit)
	{
		if (!this.viewer.mouseDown)
		{
			let lastHover = this.hoveringOverPoint
			this.hoveringOverPoint = this.getHoveringOverElement(cameraPos, ray, distToHit)
			
			if (this.hoveringOverPoint != null)
			{
				this.viewer.setCursor("-webkit-grab")
			
				if (lastHover == null ||
					this.hoveringOverPoint.point != lastHover.point ||
					this.hoveringOverPoint.which != lastHover.which)
					this.viewer.render()
			}
			else if (lastHover != null)
				this.viewer.render()
		}
		else if (ev.ctrlKey || ev.metaKey)
		{
			let lastHover = this.hoveringOverPoint
			this.hoveringOverPoint = this.getHoveringOverElement(cameraPos, ray, distToHit)
			
			if (this.hoveringOverPoint != null)
			{
				this.viewer.setCursor("-webkit-grab")
				this.hoveringOverPoint.point.selected[this.hoveringOverPoint.which] = true
				this.refreshPanels()

				if (lastHover == null ||
					this.hoveringOverPoint.point != lastHover.point ||
					this.hoveringOverPoint.which != lastHover.which)
					this.viewer.render()
			}
			else if (lastHover != null)
				this.viewer.render()
		}
		else if (!this.multiSelect && this.viewer.mouseAction == "move")
		{
			// In 3D a move needs a grabbed point; the flat 2D move would drop everything to the editing height
			if (this.is3D() && this.targetPos == null)
				return

			let linkToPoint = this.getHoveringOverElement(cameraPos, ray, distToHit, false)
			let moveVector = (this.is3D() ? this.get3DMoveVector() : null)

			for (let point of this.data.checkpointPoints.nodes)
			{
				for (let which = 0; which < 2; which++)
				{
					if (!point.selected[which])
						continue
					
					this.window.setNotSaved()
					this.viewer.setCursor("-webkit-grabbing")
				
					if (this.linkingPoints && linkToPoint != null)
					{
						point.pos[which] = linkToPoint.point.pos[which]
					}
					else if (moveVector != null)
					{
						let oldZ = point.pos[which].z
						point.pos[which] = point.moveOrigin[which].add(moveVector)
						// -0 + 0 is +0, so a drag that doesn't move Z copies it (keeps the saved height's bytes)
						if (moveVector.z === 0)
							point.pos[which].z = point.moveOrigin[which].z
						if (point.pos[which].z !== oldZ)
							this.forgetRawHeight(point, which)
					}
					else
					{
						let screenPosMoved = this.viewer.pointToScreen(point.moveOrigin[which])
						screenPosMoved.x += this.viewer.mouseMoveOffsetPixels.x
						screenPosMoved.y += this.viewer.mouseMoveOffsetPixels.y
						let pointRayMoved = this.viewer.getScreenRay(screenPosMoved.x, screenPosMoved.y)

						point.pos[which] = Geometry.lineZPlaneIntersection(pointRayMoved.origin, pointRayMoved.direction, this.zTop)
					}
				}
			}
			
			this.refreshPanels()
		}
	}
	
	
	// 3D mode: like PointViewer, the grabbed point follows the collision (when snapping) or stays at the
	// same distance to the camera, and every selected point moves by the same vector
	get3DMoveVector()
	{
		if (this.targetPos == null)
			return null

		let screenPos = this.viewer.pointToScreen(this.targetPos)
		let pointRay = this.viewer.getScreenRay(screenPos.x, screenPos.y)
		let pointRayMoved = this.viewer.getScreenRay(
			screenPos.x + this.viewer.mouseMoveOffsetPixels.x,
			screenPos.y + this.viewer.mouseMoveOffsetPixels.y)

		let hit = (this.viewer.cfg.snapToCollision && this.viewer.collision != null ?
			this.viewer.collision.raycast(pointRayMoved.origin, pointRayMoved.direction, undefined, true) : null)

		if (hit != null)
			return hit.position.sub(this.targetPos)

		// Same axis locks as PointViewer
		let cfg = this.viewer.cfg
		let direction = pointRayMoved.direction
		if (cfg.lockAxisX && cfg.lockAxisY && cfg.lockAxisZ)
			return new Vec3(0, 0, 0)
		else if (cfg.lockAxisX)
		{
			if (cfg.lockAxisY)
				direction = Geometry.lineLineProjection(pointRayMoved.origin, direction, this.targetPos, new Vec3(0, 1, 0))
			else if (cfg.lockAxisZ)
				direction = Geometry.lineLineProjection(pointRayMoved.origin, direction, this.targetPos, new Vec3(0, 0, 1))
			direction = direction.scale((this.targetPos.x - pointRayMoved.origin.x) / direction.x)
		}
		else if (cfg.lockAxisY)
		{
			if (cfg.lockAxisZ)
				direction = Geometry.lineLineProjection(pointRayMoved.origin, direction, this.targetPos, new Vec3(1, 0, 0))
			direction = direction.scale((this.targetPos.z - pointRayMoved.origin.z) / direction.z)
		}
		else if (cfg.lockAxisZ)
			direction = direction.scale((this.targetPos.y - pointRayMoved.origin.y) / direction.y)
		else
			direction = direction.scale(this.targetPos.sub(pointRay.origin).magn())

		let newPos = pointRayMoved.origin.add(direction)
		if (cfg.lockAxisX)
			newPos.x = this.targetPos.x
		if (cfg.lockAxisY)
			newPos.z = this.targetPos.z
		if (cfg.lockAxisZ)
			newPos.y = this.targetPos.y

		// A ray parallel to the locked plane has no intersection: don't move
		let moveVector = newPos.sub(this.targetPos)
		return (moveVector.isFinite() ? moveVector : new Vec3(0, 0, 0))
	}


	onMouseUp(ev, x, y)
	{
		this.multiSelect = false

		// A new 3D checkpoint takes the gravity up of where it was dropped, not of where the drag
		// started (dragging one from a floor onto a ceiling would otherwise face it the wrong way)
		if (this.placedPoint3D != null)
		{
			if (this.data.checkpointPoints.nodes.includes(this.placedPoint3D))
			{
				this.placedPoint3D.up3D = this.getGravityUp(this.placedPoint3D)
				this.refreshPanels()
				this.viewer.render()
			}
			this.placedPoint3D = null
		}

		if (this.pendingSingleSelection != null)
		{
			let moved = (Math.abs(this.viewer.mouseMoveOffsetPixels.x) > 3 || Math.abs(this.viewer.mouseMoveOffsetPixels.y) > 3)
			if (!moved)
			{
				for (let point of this.data.checkpointPoints.nodes)
					point.selected = [false, false]
				this.pendingSingleSelection.point.selected[this.pendingSingleSelection.which] = true
				this.refreshPanels()
			}
			this.pendingSingleSelection = null
		}

		if (this.viewer.mouseAction == "move")
		{
			if (this.linkingPoints)
			{
				let pointBeingLinked = this.data.checkpointPoints.nodes.find(p => p.selected[0] || p.selected[1])
				if (pointBeingLinked == null)
					return
				
				let pointBeingLinkedTo = this.data.checkpointPoints.nodes.find(p =>
					p != pointBeingLinked &&
					(p.pos[0] == pointBeingLinked.pos[0] ||
					p.pos[0] == pointBeingLinked.pos[1] ||
					p.pos[1] == pointBeingLinked.pos[0] ||
					p.pos[1] == pointBeingLinked.pos[1]))
				
				if (pointBeingLinkedTo != null)
				{
					this.data.checkpointPoints.removeNode(pointBeingLinked)

					if (pointBeingLinkedTo.prev.length >= this.data.checkpointPoints.maxPrevNodes)
					{
						alert("Node link error!\n\nMax incoming connections to a point surpassed (maximum " + this.data.checkpointPoints.maxPrevNodes + ")")
						this.refresh()
						return
					}

					this.data.checkpointPoints.linkNodes(pointBeingLinked.prev[0].node, pointBeingLinkedTo)

					if (pointBeingLinkedTo.pointIndex != 0 && pointBeingLinkedTo.prev.length == 1 && pointBeingLinkedTo.prev[0].node.next.length == 1)
						pointBeingLinkedTo.firstInPath = false
					else
						pointBeingLinkedTo.firstInPath = true

					this.refresh()
					this.window.setNotSaved()
				}
			}
		}
	}
	
	
	drawAfterModel()
	{
		let cameraPos = this.viewer.getCurrentCameraPosition()
		let camera = this.viewer.getCurrentCamera()
		
		let setupPanelMatrices = (renderer, v1, v2) =>
		{
			let v = v2.sub(v1)
			let matrixScale = Mat4.scale(v.magn(), 1, this.zBottom - this.zTop)
			let matrixAlign = Mat4.rotationFromTo(new Vec3(1, 0, 0), v.normalize())
			let matrixTranslate = Mat4.translation(v1.x, v1.y, v1.z)
			
			renderer.setCustomMatrix(matrixScale.mul(matrixAlign.mul(matrixTranslate)))
		}
		
		let setupPathMatrices = (renderer, scale, v1, v2) =>
		{
			let v = v2.sub(v1)
			let matrixScale = Mat4.scale(scale, scale, v.magn())
			let matrixAlign = Mat4.rotationFromTo(new Vec3(0, 0, 1), v.normalize())
			let matrixTranslate = Mat4.translation(v1.x, v1.y, v1.z)
			
			renderer.setCustomMatrix(matrixScale.mul(matrixAlign.mul(matrixTranslate)))
		}

		let setupArrowMatrices = (renderer, scale, v1, v2, facing = null) =>
		{
			let midpoint = v1.add(v2).scale(0.5)
			if (facing == null)
				facing = v2.sub(v1).normalize().cross(new Vec3(0, 0, -1))

			let matrixScale = Mat4.scale(scale, scale, scale)
			let matrixAlign = Mat4.rotationFromTo(new Vec3(1, 0, 0), facing)
			let matrixTranslate = Mat4.translation(midpoint.x, midpoint.y, midpoint.z)

			renderer.setCustomMatrix(matrixScale.mul(matrixAlign.mul(matrixTranslate)))
		}

		// 3D checkpoints: all math in game space (Y up), editor space is a mirror of it.
		// The game's gate for each checkpoint (Checkpoint3D.gateOf), or null when there is none
		let getGate3D = (point) => Checkpoint3D.gateOf(point)

		// <= 0, NaN and infinity all mean "no limit" in the game
		let isLimited = (h) => Number.isFinite(h) && h > 0

		// Gate rectangle: the left-right line swept from -heightBelow to +heightAbove along up. The game
		// measures across the road perpendicular to up, so sweeping along up is exactly its height band.
		let setupGateMatrices = (renderer, point, gate) =>
		{
			let up = gate.up
			let above = (isLimited(point.heightAbove) ? point.heightAbove : UNLIMITED_HEIGHT_DISPLAY)
			let below = (isLimited(point.heightBelow) ? point.heightBelow : UNLIMITED_HEIGHT_DISPLAY)

			let left = Gravity.editorToGame(point.pos[0])
			let right = Gravity.editorToGame(point.pos[1])
			let origin = Gravity.gameToEditor(left.sub(up.scale(below)))
			let u = Gravity.gameToEditor(right.sub(left))
			let v = Gravity.gameToEditor(up.scale(above + below))
			// v x u keeps the (x, y, z) = (u, n, v) basis right-handed, so the lighting normals face the right way
			let n = v.cross(u)
			n = (n.magn() > 1e-6 ? n.normalize() : new Vec3(0, 0, 1))

			// The panel model spans x and z in [0, 1]
			renderer.setCustomMatrix(new Mat4([
				[u.x, u.y, u.z, 0],
				[n.x, n.y, n.z, 0],
				[v.x, v.y, v.z, 0],
				[origin.x, origin.y, origin.z, 1]]))
		}

		let is3D = this.is3D()
		if (!is3D)
		{
			for (let point of this.data.checkpointPoints.nodes)
			{
				point.pos[0].z = this.zTop
				point.pos[1].z = this.zTop
			}
		}

		for (let point of this.data.checkpointPoints.nodes)
		{
			let scales = [0, 0]
			let pointHidden = (point.hidden === true)
			let prevIsRendered = (!pointHidden && point.prev.some(p => p.node.isRendered && p.node.hidden !== true))
			let pointVisible = (!pointHidden && (point.isRendered || prevIsRendered))
			
			for (let which = 0; which < 2; which++)
			{
				let hovering = (this.hoveringOverPoint != null && this.hoveringOverPoint.point == point && this.hoveringOverPoint.which == which)
				let scale = (hovering ? 1.5 : 1) * this.viewer.getElementScale(point.pos[which])
				scales[which] = scale
				
				point.renderer[which]
					.setTranslation(point.pos[which])
					.setScaling(new Vec3(scale, scale, scale))
					.setDiffuseColor(point.type == 0 ? [1, 0.5, 1, 1] : point.type != 0xff ? [1, 0, 1, 1] : [0, 0, 1, 1])
					.setEnabled(pointVisible)
				
				for (let n = 0; n < point.next.length; n++)
				{
					let nextPoint = point.next[n].node
					let nextPos = nextPoint.pos[which]
					let nextVisible = (nextPoint.hidden !== true && nextPoint.isRendered)
					let linkVisible = (pointVisible && nextVisible)
					
					let scale2 = Math.min(scale, this.viewer.getElementScale(nextPos))
					
					let matrixScale = Mat4.scale(scale2, scale2, nextPos.sub(point.pos[which]).magn())
					let matrixAlign = Mat4.rotationFromTo(new Vec3(0, 0, 1), nextPos.sub(point.pos[which]).normalize())
					let matrixTranslate = Mat4.translation(point.pos[which].x, point.pos[which].y, point.pos[which].z)
					
					let matrixScaleArrow = Mat4.scale(scale2, scale2, scale2)
					let matrixTranslateArrow = Mat4.translation(nextPos.x, nextPos.y, nextPos.z)
					
					point.rendererOutgoingPaths[n][which]
						.setCustomMatrix(matrixScale.mul(matrixAlign.mul(matrixTranslate)))
						.setDiffuseColor(point.next[n].node.firstInPath ? [0, 0.8, 0.7, 1] : [0, 0.5, 1, 1])
						.setEnabled(linkVisible)
						
					point.rendererOutgoingPathArrows[n][which]
						.setCustomMatrix(matrixScaleArrow.mul(matrixAlign.mul(matrixTranslateArrow)))
						.setDiffuseColor(point.next[n].node.firstInPath ? [0, 0.9, 0.8, 1] : [0, 0.75, 1, 1])
						.setEnabled(linkVisible)
						
					setupPanelMatrices(point.rendererOutgoingPathPanels[n][which], point.pos[which], nextPos)
					point.rendererOutgoingPathPanels[n][which].setDiffuseColor([0, 0.25, 1, 0.3])
						.setEnabled(linkVisible && !is3D)
					/*
					point.rendererOutgoingQuads[n]
						.setTranslation(new Vec3(0, 0, this.zTop))
						.setDiffuseColor(point.type == 0 ? [1, 0.5, 1, 0.6] : point.type != 0xff ? [1, 0.25, 1, 0.6] : [0, 0.25, 1, 0.6])
						.setEnabled(true)
					*/
				}
			}
			
			let barScale = (this.hoveringOverPoint != null && this.hoveringOverPoint.point == point ? 1.5 : 1) * Math.min(scales[0], scales[1]) / 1.5
			
			setupPathMatrices(point.rendererCheckbar, barScale, point.pos[0], point.pos[1])
			point.rendererCheckbar
				.setDiffuseColor(point.type == 0 ? [1, 0.5, 1, 1] : point.type != 0xff ? [1, 0, 1, 1] : [0, 0, 1, 1])
				.setEnabled(pointVisible)
			
			setupPanelMatrices(point.rendererCheckpanel, point.pos[0], point.pos[1])
			point.rendererCheckpanel
				.setDiffuseColor(point.type == 0 ? [1, 0.5, 1, 0.6] : point.type != 0xff ? [1, 0.25, 1, 0.6] : [0, 0.25, 1, 0.6])
				.setEnabled(pointVisible && !is3D)

			let gate = (is3D ? getGate3D(point) : null)
			if (gate != null)
			{
				// Gates with an unlimited height are drawn capped, in orange
				let unlimited = !isLimited(point.heightAbove) || !isLimited(point.heightBelow)
				setupGateMatrices(point.rendererGate, point, gate)
				point.rendererGate
					.setDiffuseColor(unlimited ? [1, 0.6, 0, 0.35] : point.type == 0 ? [1, 0.5, 1, 0.45] : point.type != 0xff ? [1, 0.25, 1, 0.45] : [0, 0.25, 1, 0.45])
					.setEnabled(pointVisible)
			}
			else
				point.rendererGate.setEnabled(false)

			// A 3D checkpoint without a gate has no direction in the game either, so it gets no arrow
			setupArrowMatrices(point.rendererDirArrow, barScale, point.pos[0], point.pos[1], gate != null ? Gravity.gameToEditor(gate.forward) : null)
			point.rendererDirArrow
				.setDiffuseColor(point.type == 0 ? [1, 0.5, 1, 1] : point.type != 0xff ? [1, 0, 1, 1] : [0, 0, 1, 1])
				.setEnabled(pointVisible && this.viewer.cfg.checkpointsEnableDirectionArrows && (!is3D || gate != null))
			
			let respawnNode = point.respawnNode
			if (respawnNode == null && this.data.respawnPoints.nodes.length > 0)
				respawnNode = this.data.respawnPoints.nodes[0]
			
			if (pointVisible && respawnNode != null && respawnNode.hidden !== true)
			{
				setupPathMatrices(point.rendererRespawnLink, barScale, point.pos[0], respawnNode.pos)
				
				point.rendererRespawnLink
					.setDiffuseColor([0.85, 0.85, 0, 1])
					.setEnabled(this.viewer.cfg.checkpointsEnableRespawnPointLinks)
			}
			else
				point.rendererRespawnLink.setEnabled(false)
		}
		
		this.scene.render(this.viewer.gl, camera)
		
		if (this.viewer.cfg.checkpointsEnableVerticalPanels)
		{
			this.scenePanels.render(this.viewer.gl, camera)
			this.sceneSidePanels.render(this.viewer.gl, camera)
		}
		
		for (let point of this.data.checkpointPoints.nodes)
		{
			let pointHidden = (point.hidden === true)
			let prevIsRendered = (!pointHidden && point.prev.some(p => p.node.isRendered && p.node.hidden !== true))
			let pointVisible = (!pointHidden && (point.isRendered || prevIsRendered))

			for (let which = 0; which < 2; which++)
			{
				let hovering = (this.hoveringOverPoint != null && this.hoveringOverPoint.point == point && this.hoveringOverPoint.which == which)
				let scale = (hovering ? 1.5 : 1) * this.viewer.getElementScale(point.pos[which])
				
				point.rendererSelected[which]
					.setTranslation(point.pos[which])
					.setScaling(new Vec3(scale, scale, scale))
					.setDiffuseColor([0.5, 0.5, 1, 1])
					.setEnabled(pointVisible && point.selected[which])
					
				point.rendererSelectedCore[which]
					.setDiffuseColor([0, 0, 1, 1])
			}
		}
		
		this.sceneAfter.clearDepth(this.viewer.gl)
		this.sceneAfter.render(this.viewer.gl, camera)
	}
}


if (module)
	module.exports = { ViewerCheckpoints }
