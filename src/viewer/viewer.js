const { GLProgram } = require("../gl/shader.js")
const { GfxScene, GfxCamera, GfxMaterial, GfxModel, GfxNodeRenderer, GfxNodeRendererTransform } = require("../gl/scene.js")
const { ViewerStartPoints } = require("./viewerStartPoints.js")
const { ViewerEnemyPaths } = require("./viewerEnemyPaths.js")
const { ViewerItemPaths } = require("./viewerItemPaths.js")
const { ViewerCheckpoints } = require("./viewerCheckpoints.js")
const { ViewerObjects } = require("./viewerObjects.js")
const { ViewerRoutes } = require("./viewerRoutes.js")
const { ViewerAreas } = require("./viewerAreas.js")
const { ViewerCameras } = require("./viewerCameras.js")
const { ViewerRespawnPoints } = require("./viewerRespawnPoints.js")
const { ViewerCannonPoints } = require("./viewerCannonPoints.js")
const { ViewerFinishPoints } = require("./viewerFinishPoints.js")
const { ViewerTrackInformation } = require("./viewerTrackInformation.js")
const { ModelBuilder } = require("../util/modelBuilder.js")
const { Vec3 } = require("../math/vec3.js")
const { Mat4 } = require("../math/mat4.js")


class Viewer
{
	constructor(mainWindow, canvas, cfg, data)
	{
		this.window = mainWindow
		this.cfg = cfg
		this.data = data
		
		this.canvas = canvas
		this.circleSelect = document.createElement("div")
		this.circleSelect.hidden = true
		Object.assign(this.circleSelect.style, {
			position: "fixed",
			pointerEvents: "none",
			zIndex: "1",
			border: "1px dashed white",
			borderRadius: "50%",
			boxSizing: "border-box",
			boxShadow: "0 0 0 1px black",
			transform: "translate(-50%, -50%)"
		})
		document.body.appendChild(this.circleSelect)
		this.circleRadius = 25
		this.circleSelection = null
		this.lastPointerEvent = null
		this.canvas.onresize = () => this.resize()
		this.canvas.onmousedown = (ev) => this.onMouseDown(ev)
		document.addEventListener("mousemove", (ev) => this.onMouseMove(ev))
		document.addEventListener("mouseup", (ev) => this.onMouseUp(ev))
		document.addEventListener("mouseleave", (ev) => this.onMouseUp(ev))
		this.canvas.onwheel = (ev) => this.onMouseWheel(ev)
		this.canvas.oncontextmenu = (ev) => ev.preventDefault()
		document.onkeydown = (ev) => this.onKeyDown(ev)
		document.addEventListener("keyup", (ev) => this.onKeyUp(ev))
		globalThis.window.addEventListener("blur", () =>
		{
			this.keysDown = {}
			this.circleSelect.hidden = true
			this.lastPointerEvent = null
			this.setCursor("default")
			this.stopFlyMovementLoop()
		})
		
		this.subviewer = null
		
		this.mouseDown = false
		this.mouseDownOrigin = null
		this.mouseDownRaycast = null
		this.mouseLastClickDate = new Date()
		this.mouseAction = null
		this.mouseLast = null
		
		this.mouseMoveOffsetPixels = { x: 0, y: 0 }
		this.mouseMoveOffsetPan = new Vec3(0, 0, 0)
		this.mouseMoveOffsetPanDelta = new Vec3(0, 0, 0)
		this.mouseMoveOffsetRaycast = new Vec3(0, 0, 0)
		this.keysDown = {}
		this.flyMoveAnimFrame = null
		this.flyMoveLastTime = 0
		
		this.cameraFocus = new Vec3(0, 0, 0)
		this.cameraHorzAngle = Math.PI / 2
		this.cameraVertAngle = 1
		this.cameraDist = 10000
		
		this.gl = canvas.getContext("webgl", { stencil: true })
		
		this.resize()
		
		this.gl.clearColor(0, 0, 0, 1)
		this.gl.clearDepth(1.0)
		
		this.gl.enable(this.gl.DEPTH_TEST)
		this.gl.enable(this.gl.CULL_FACE)
		this.gl.depthFunc(this.gl.LEQUAL)
		this.gl.enable(this.gl.BLEND)
		this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA)

		this.gl.clear(this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT)
		
		this.scene = new GfxScene()
		
		this.material = new GfxMaterial()
			.setProgram(
				GLProgram.makeFromSrc(this.gl, vertexSrc, fragmentSrc)
				.registerLocations(this.gl, ["aPosition", "aNormal"], ["uMatProj", "uMatView", "uMatModel", "uAmbientColor", "uDiffuseColor"]))
				
		this.materialColor = new GfxMaterial()
			.setProgram(
				GLProgram.makeFromSrc(this.gl, vertexSrcColor, fragmentSrcColor)
				.registerLocations(this.gl, ["aPosition", "aNormal", "aColor"], ["uMatProj", "uMatView", "uMatModel", "uAmbientColor", "uDiffuseColor", "uFogDensity"]))
				
		this.materialUnshaded = new GfxMaterial()
			.setProgram(
				GLProgram.makeFromSrc(this.gl, vertexSrc, fragmentSrcUnshaded)
				.registerLocations(this.gl, ["aPosition", "aNormal"], ["uMatProj", "uMatView", "uMatModel", "uDiffuseColor"]))
				
		this.model = null
		this.collision = null
			
		this.renderer = new GfxNodeRenderer()
			.attach(this.scene.root)
			.setMaterial(this.materialColor)
			.setDiffuseColor([1, 1, 1, 1])
			
		this.cachedCamera = new GfxCamera()
		this.cachedCameraPos = new Vec3(0, 0, 0)

			
		this.enableDebugRaycast = false

		let debugRaycastBuilder = new ModelBuilder()
			.addSphere(-100, -100, -100, 100, 100, 100)
			.calculateNormals()
			
		this.debugRaycastRenderer = new GfxNodeRendererTransform()
			.attach(this.scene.root)
			.setModel(debugRaycastBuilder.makeModel(this.gl))
			.setMaterial(this.material)
			.setDiffuseColor([1, 0, 1, 1])
			.setEnabled(this.enableDebugRaycast)
			
			
		this.subviewers =
		[
			new ViewerTrackInformation(this.window, this, this.data),
			new ViewerStartPoints(this.window, this, this.data),
			new ViewerEnemyPaths(this.window, this, this.data),
			new ViewerItemPaths(this.window, this, this.data),
			new ViewerCheckpoints(this.window, this, this.data),
			new ViewerRespawnPoints(this.window, this, this.data),
			new ViewerObjects(this.window, this, this.data),
			new ViewerRoutes(this.window, this, this.data),
			new ViewerAreas(this.window, this, this.data),
			new ViewerCameras(this.window, this, this.data),
			new ViewerCannonPoints(this.window, this, this.data),
			new ViewerFinishPoints(this.window, this, this.data),
		]
		
		this.subviewerRoutes = this.subviewers[7]
		
		this.currentSubviewer = this.subviewers[0]
		
		this.render()
	}
	
	
	resize()
	{
		let rect = this.canvas.getBoundingClientRect()
		let width = Math.max(1, Math.floor(rect.width))
		let height = Math.max(1, Math.floor(rect.height))
		
		this.width = this.canvas.width = width
		this.height = this.canvas.height = height
		
		this.gl.viewport(0, 0, width, height)
	}
	
	
	refreshPanels()
	{
		for (let subviewer of this.subviewers)
		{
			if (subviewer)
				subviewer.refreshPanels()
		}
	}
	
	
	setData(data)
	{
		this.data = data
		for (let subviewer of this.subviewers)
		{
			if (subviewer)
				subviewer.setData(data)
		}
	}
	
	
	setModel(modelBuilder)
	{
		this.modelBuilder = modelBuilder
		this.model = modelBuilder.makeModel(this.gl)
		if (this.renderer && this.renderer.setModel)
			this.renderer.setModel(this.model)
		
		this.collision = modelBuilder.makeCollision().buildCacheSubdiv()
		
		for (let subviewer of this.subviewers)
		{
			if (subviewer && subviewer.setModel)
				subviewer.setModel(modelBuilder)
		}
	}
	
	
	setSubviewer(subviewer)
	{
		if (!this.circleSelect.hidden)
		{
			this.circleSelect.hidden = true
			this.setCursor("default")
		}

		if (this.currentSubviewer != null && this.currentSubviewer != subviewer)
		{
			this.currentSubviewer.destroy()
			this.currentSubviewer.panel.setOpen(false)
		}
		
		this.currentSubviewer = subviewer
		
		if (this.currentSubviewer != null)
		{
			this.currentSubviewer.refresh()
			this.currentSubviewer.panel.setOpen(true)
		}

		if (this.window != null && this.window.onSubviewerChanged)
			this.window.onSubviewerChanged(this.currentSubviewer)
		
		this.render()
	}
	
	
	centerView()
	{
		if (this.modelBuilder == null)
			return
		
		let bbox = this.modelBuilder.getSaneBoundingBox()
		
		this.cameraFocus = new Vec3(bbox.xCenter, bbox.yCenter, bbox.zCenter)
		this.cameraHorzAngle = Math.PI / 2
		this.cameraVertAngle = 1
		this.cameraDist = Math.max(bbox.xSize, bbox.ySize, bbox.zSize) / 2
	}
	
	
	render()
	{
		if (!this.circleSelect.hidden)
			this.circleSelect.style.width = this.circleSelect.style.height = this.circleRadius * 2 + "px"

		// Cache camera position
		this.cachedCameraPos = this.cameraFocus.add(this.getCameraEyeOffset())
		
		// Cache camera
		if (this.cfg.useOrthoProjection)
		{
			let scale = this.cameraDist / 1000
			this.cachedCamera = new GfxCamera()
				.setProjection(Mat4.ortho(-this.width * scale, this.width * scale, -this.height * scale, this.height * scale, -500000, 1000000))
				.setView(Mat4.lookat(this.getCurrentCameraPosition(), this.cameraFocus, new Vec3(0, 0, -1)))
		}
		else
		{
			this.cachedCamera = new GfxCamera()
				.setProjection(Mat4.perspective(30 * Math.PI / 180, this.width / this.height, 100, 1000000))
				.setView(Mat4.lookat(this.getCurrentCameraPosition(), this.cameraFocus, new Vec3(0, 0, -1)))
		}
		
		// Render scene
		this.scene.clear(this.gl)
		
		let ambient = 1 - this.cfg.shadingFactor
		this.material.program.use(this.gl).setVec4(this.gl, "uAmbientColor", [ambient, ambient, ambient, 1])
		this.materialColor.program.use(this.gl).setVec4(this.gl, "uAmbientColor", [ambient, ambient, ambient, 1])
		this.materialColor.program.use(this.gl).setFloat(this.gl, "uFogDensity", this.cfg.fogFactor)
		
		if (this.currentSubviewer != null && this.currentSubviewer.drawBeforeModel)
			this.currentSubviewer.drawBeforeModel()
		
		this.scene.render(this.gl, this.getCurrentCamera())
		
		if (this.currentSubviewer != null && this.currentSubviewer.drawAfterModel)
			this.currentSubviewer.drawAfterModel()
	}
	
	
	getElementScale(pos)
	{
		if (this.cfg.useOrthoProjection)
			return this.cameraDist / 15000 * this.cfg.pointScale
		else
			return pos.sub(this.getCurrentCameraPosition()).magn() / 20000 * this.cfg.pointScale
	}
	
	
	getCurrentCameraPosition()
	{
		return this.cachedCameraPos
	}
	
	
	getCurrentCamera()
	{
		return this.cachedCamera
	}


	getCameraEyeOffset()
	{
		let eyeZDist = Math.cos(this.cameraVertAngle)
		return new Vec3(
			Math.cos(this.cameraHorzAngle) * this.cameraDist * eyeZDist,
			-Math.sin(this.cameraHorzAngle) * this.cameraDist * eyeZDist,
			-Math.sin(this.cameraVertAngle) * this.cameraDist)
	}


	isFlyMovementKey(ev)
	{
		return ev.code == "KeyW" || ev.code == "KeyA" || ev.code == "KeyS" || ev.code == "KeyD" || ev.code == "KeyQ" || ev.code == "KeyE"
	}


	hasFlyMovementInput()
	{
		return !!(this.keysDown["KeyW"] || this.keysDown["KeyA"] || this.keysDown["KeyS"] || this.keysDown["KeyD"] || this.keysDown["KeyQ"] || this.keysDown["KeyE"])
	}


	startFlyMovementLoop()
	{
		if (this.flyMoveAnimFrame != null)
			return
		
		if (!this.mouseDown || this.mouseAction != "fly")
			return
		
		if (!this.hasFlyMovementInput())
			return
		
		this.flyMoveLastTime = performance.now()
		this.flyMoveAnimFrame = globalThis.window.requestAnimationFrame((time) => this.updateFlyMovementFrame(time))
	}


	stopFlyMovementLoop()
	{
		if (this.flyMoveAnimFrame != null)
			globalThis.window.cancelAnimationFrame(this.flyMoveAnimFrame)
		
		this.flyMoveAnimFrame = null
		this.flyMoveLastTime = 0
	}


	updateFlyMovementFrame(time)
	{
		this.flyMoveAnimFrame = null
		
		if (!this.mouseDown || this.mouseAction != "fly" || !this.hasFlyMovementInput())
			return
		
		let dt = (time - this.flyMoveLastTime) / 1000
		this.flyMoveLastTime = time
		dt = Math.max(0.001, Math.min(0.05, dt))
		
		if (this.moveFlyCamera(dt))
			this.render()
		
		this.flyMoveAnimFrame = globalThis.window.requestAnimationFrame((nextTime) => this.updateFlyMovementFrame(nextTime))
	}


	moveFlyCamera(dt)
	{
		let worldUp = new Vec3(0, 0, -1)
		let cameraPos = this.getCurrentCameraPosition()
		let forward = this.cameraFocus.sub(cameraPos)
		
		if (forward.magn() <= 0.0001)
			return false
		
		forward = forward.normalize()
		let right = worldUp.cross(forward)
		
		if (right.magn() <= 0.0001)
			right = new Vec3(Math.sin(this.cameraHorzAngle), Math.cos(this.cameraHorzAngle), 0)
		else
			right = right.normalize()
		
		let move = new Vec3(0, 0, 0)
		
		if (this.keysDown["KeyW"])
			move = move.add(forward)
		if (this.keysDown["KeyS"])
			move = move.sub(forward)
		if (this.keysDown["KeyA"])
			move = move.sub(right)
		if (this.keysDown["KeyD"])
			move = move.add(right)
		if (this.keysDown["KeyE"])
			move = move.add(worldUp)
		if (this.keysDown["KeyQ"])
			move = move.sub(worldUp)
		
		if (move.magn() <= 0.0001)
			return false
		
		let speed = Math.max(2000, this.cameraDist * 3)
		speed *= (this.cfg.cameraMovementSpeed == null ? 0.5 : this.cfg.cameraMovementSpeed)
		if (this.keysDown["ShiftLeft"] || this.keysDown["ShiftRight"])
			speed *= 2.5
		
		this.cameraFocus = this.cameraFocus.add(move.normalize().scale(speed * dt))
		return true
	}
	
	
	getScreenRay(x, y)
	{
		let camera = this.getCurrentCamera()
		
		let xViewport = (x / this.width) * 2 - 1
		let yViewport = (y / this.height) * 2 - 1
		
		let matrix = camera.view.mul(camera.projection).invert()
		
		let near = matrix.mulVec4([xViewport, -yViewport, -1, 1])
		let far = matrix.mulVec4([xViewport, -yViewport, 1, 1])
			
		near = new Vec3(near[0], near[1], near[2]).scale(1 / near[3])
		far = new Vec3(far[0], far[1], far[2]).scale(1 / far[3])
		
		return { origin: near, direction: far.sub(near).normalize() } //.add(far.normalize().scale(1000))
	}
	
	
	pointToScreen(pos)
	{
		let camera = this.getCurrentCamera()
		
		let p = camera.projection.transpose().mul(camera.view.transpose()).mulVec4([pos.x, pos.y, pos.z, 1])
		
		p[0] /= p[3]
		p[1] /= p[3]
		p[2] /= p[3]
		
		return {
			x: (p[0] + 1) / 2 * this.width,
			y: (1 - (p[1] + 1) / 2) * this.height,
			z: p[2],
			w: p[3]
		}
	}
	
	
	getMousePosFromEvent(ev)
	{
		let rect = this.canvas.getBoundingClientRect()
		
		return {
			x: ev.clientX - rect.left,
			y: ev.clientY - rect.top
		}
	}
	
	
	setCursor(cursor)
	{
		this.canvas.style.cursor = cursor
	}
	
	
	onKeyDown(ev)
	{
		this.keysDown[ev.code] = true

		if (!this.circleSelect.hidden)
		{
			if (ev.key == "Escape" || ev.key == "Enter")
			{
				this.circleSelect.hidden = true
				this.setCursor("default")
			}
			else if (ev.code == "NumpadAdd" || ev.code == "NumpadSubtract")
			{
				this.circleRadius = Math.max(1, this.circleRadius + Math.ceil(this.circleRadius * 0.1) * (ev.code == "NumpadAdd" ? 1 : -1))
				this.render()
			}
			ev.preventDefault()
			return
		}

		let key = ev.key.toLowerCase()
		let subviewer = this.currentSubviewer
		if ((key == "c" || key == "l") && !ev.ctrlKey && !ev.metaKey && !ev.altKey &&
			!this.mouseDown && this.lastPointerEvent != null && subviewer?.getHoveringOverElement &&
			!ev.target.matches("input, textarea, select, [contenteditable]"))
		{
			ev.preventDefault()
			if (key == "c")
			{
				this.circleSelection = null
				this.circleSelect.hidden = false
				this.onMouseMove(this.lastPointerEvent)
				this.render()
			}
			else
			{
				let mouse = this.getMousePosFromEvent(this.lastPointerEvent)
				let ray = this.getScreenRay(mouse.x, mouse.y)
				let hit = this.collision.raycast(ray.origin, ray.direction)
				let hovered = subviewer.getHoveringOverElement(this.getCurrentCameraPosition(), ray, hit?.distScaled ?? 1000000)
				if (hovered != null)
				{
					let checkpoints = subviewer instanceof ViewerCheckpoints
					let points = checkpoints ? this.data.checkpointPoints : subviewer.points()
					for (let point of points.findConnectedPoints(checkpoints ? hovered.point : hovered))
						point.selected = checkpoints ? [true, true] : true

					subviewer.refreshPanels()
					this.render()
				}
			}
			return
		}
		
		if (ev.repeat == undefined)
			this.window.setUndoPoint()
		
		if (ev.key == "5")
		{
			this.cfg.useOrthoProjection = !this.cfg.useOrthoProjection
			ev.preventDefault()
			this.render()
			return
		}
		
		if (this.mouseDown && this.mouseAction == "fly" && this.isFlyMovementKey(ev))
		{
			this.startFlyMovementLoop()
			ev.preventDefault()
			return
		}
		
		if (this.currentSubviewer != null)
		{
			if (this.currentSubviewer.onKeyDown(ev))
			{
				ev.preventDefault()
				this.render()
				return
			}
		}
	}


	onKeyUp(ev)
	{
		delete this.keysDown[ev.code]
		
		if (!this.hasFlyMovementInput())
			this.stopFlyMovementLoop()
	}
	
	
	onMouseDown(ev)
	{
		this.lastPointerEvent = ev
		if (!this.circleSelect.hidden)
		{
			ev.preventDefault()
			if (ev.button == 2)
			{
				this.circleSelect.hidden = true
				this.setCursor("default")
			}
			else if (ev.button == 0 || ev.button == 1)
			{
				this.circleSelection = ev.button == 0 && !ev.shiftKey
				this.onMouseMove(ev)
			}
			return
		}

		//ev.preventDefault()
		this.window.setUndoPoint()
		
		let mouse = this.getMousePosFromEvent(ev)
		let ray = this.getScreenRay(mouse.x, mouse.y)
		let cameraPos = this.getCurrentCameraPosition()
		
		let clickDelta = new Date().getTime() - this.mouseLastClickDate.getTime()
		let doubleClick = clickDelta > 5 && clickDelta < 300
		
		let hit = this.collision.raycast(ray.origin, ray.direction)
		let distToHit = (hit == null ? 1000000 : hit.distScaled)
		
		this.mouseDown = true
		this.mouseDownOrigin = mouse
		this.mouseDownRaycast = hit
		this.mouseLast = mouse
		this.mouseAction = null
		
		this.mouseMoveOffsetPixels = { x: 0, y: 0 }
		this.mouseMoveOffsetPan = new Vec3(0, 0, 0)
		this.mouseMoveOffsetPanDelta = new Vec3(0, 0, 0)
		this.mouseMoveOffsetRaycast = new Vec3(0, 0, 0)
		
		if (ev.button == 2)
		{
			ev.preventDefault()
	
			if (doubleClick)
			{
				let ray = this.getScreenRay(mouse.x, mouse.y)
				let hit = this.collision.raycast(ray.origin, ray.direction)
				if (hit != null)
				{
					this.cameraFocus = hit.position
					this.cameraDist = 8000
				}
			}
			else
				this.mouseAction = "fly"
			
			this.startFlyMovementLoop()
		}
		else if (ev.button == 1)
		{
			ev.preventDefault()
	
			if (doubleClick)
			{
				let ray = this.getScreenRay(mouse.x, mouse.y)
				let hit = this.collision.raycast(ray.origin, ray.direction)
				if (hit != null)
				{
					this.cameraFocus = hit.position
					this.cameraDist = 8000
				}
			}
			else if (ev.shiftKey)
				this.mouseAction = "pan"
			else
				this.mouseAction = "orbit"
		}
		else
		{
			this.mouseAction = "move"
			
			let mouse3DPos = hit ? hit.position : ray.origin.add(ray.direction.scale(1000))
			
			if (this.currentSubviewer != null)
				this.currentSubviewer.onMouseDown(ev, mouse.x, mouse.y, cameraPos, ray, hit, distToHit, mouse3DPos)
		}
		
		this.mouseLastClickDate = new Date()
		this.render()
	}
	
	
	onMouseMove(ev)
	{
		let overCanvas = ev.target === this.canvas
		this.lastPointerEvent = overCanvas ? ev : null
		let mouse = this.getMousePosFromEvent(ev)
		if (!this.circleSelect.hidden)
		{
			this.circleSelect.style.visibility = overCanvas ? "visible" : "hidden"
			if (!overCanvas)
				return

			this.setCursor("crosshair")
			this.circleSelect.style.left = ev.clientX + "px"
			this.circleSelect.style.top = ev.clientY + "px"
			if (this.circleSelection === null)
				return

			let subviewer = this.currentSubviewer
			let checkpoints = subviewer instanceof ViewerCheckpoints
			let points = checkpoints ? this.data.checkpointPoints : subviewer.points()
			let changed = false
			for (let point of points.nodes)
			{
				if (point.hidden === true || (checkpoints && !point.isRendered &&
					!point.prev.some(p => p.node.isRendered && p.node.hidden !== true)))
					continue

				let positions = checkpoints ? point.pos : [point.pos]
				for (let i = 0; i < positions.length; i++)
				{
					let selected = checkpoints ? point.selected[i] : point.selected
					if (selected === this.circleSelection)
						continue

					let pos = positions[i]
					let screen = this.pointToScreen(pos)
					if (screen.w <= 0 || screen.z < -1 || screen.z > 1 ||
						screen.x < 0 || screen.x >= this.width || screen.y < 0 || screen.y >= this.height ||
						Math.hypot(screen.x - mouse.x, screen.y - mouse.y) > this.circleRadius)
						continue

					let ray = this.getScreenRay(screen.x, screen.y)
					let hit = this.collision.raycast(ray.origin, ray.direction, undefined, true)
					if (hit != null && pos.sub(ray.origin).magn() >= hit.distScaled + 1000)
						continue

					if (checkpoints)
						point.selected[i] = this.circleSelection
					else
						point.selected = this.circleSelection
					changed = true
				}
			}
			if (changed)
			{
				subviewer.refreshPanels()
				this.render()
			}
			return
		}

		let ray = this.getScreenRay(mouse.x, mouse.y)
		let cameraPos = this.getCurrentCameraPosition()
		
		this.setCursor("default")
		
		let hit = this.collision.raycast(ray.origin, ray.direction)
		let distToHit = (hit == null ? 1000000 : hit.distScaled)
		
		
		if (this.mouseDown)
		{
			ev.preventDefault()
			
			let dx = mouse.x - this.mouseLast.x
			let dy = mouse.y - this.mouseLast.y
			
			let ox = mouse.x - this.mouseDownOrigin.x
			let oy = mouse.y - this.mouseDownOrigin.y
			
			if (this.mouseAction == "pan")
			{
				let matrix = this.getCurrentCamera().view
				let delta = matrix.mulDirection(new Vec3(-dx * this.cameraDist / 500, -dy * this.cameraDist / 500, 0))
				
				this.cameraFocus = this.cameraFocus.add(delta)
			}
			else if (this.mouseAction == "orbit")
			{
				this.cameraHorzAngle += dx * 0.0075
				this.cameraVertAngle += dy * 0.0075
				
				this.cameraVertAngle = Math.max(-Math.PI / 2 + 0.0001, Math.min(Math.PI / 2 - 0.0001, this.cameraVertAngle))
			}
			else if (this.mouseAction == "fly")
			{
				let cameraPos = this.getCurrentCameraPosition()
				
				this.cameraHorzAngle += dx * 0.0075
				this.cameraVertAngle += dy * 0.0075
				this.cameraVertAngle = Math.max(-Math.PI / 2 + 0.0001, Math.min(Math.PI / 2 - 0.0001, this.cameraVertAngle))
				this.cameraFocus = cameraPos.sub(this.getCameraEyeOffset())
				this.startFlyMovementLoop()
			}
			else if (this.mouseAction == "move")
			{
				let matrix = this.getCurrentCamera().view
				let offset = matrix.mulDirection(new Vec3(ox * this.cameraDist / 500, oy * this.cameraDist / 500, 0))
				let delta = matrix.mulDirection(new Vec3(dx * this.cameraDist / 500, dy * this.cameraDist / 500, 0))
				
				this.mouseMoveOffsetPixels = { x: ox, y: oy }
				this.mouseMoveOffsetPan = offset
				this.mouseMoveOffsetPanDelta = delta
				this.mouseMoveOffsetRaycast = hit
			}
			
			if (this.currentSubviewer != null)
				this.currentSubviewer.onMouseMove(ev, mouse.x, mouse.y, cameraPos, ray, hit, distToHit)
			
			this.mouseLast = mouse
			this.render()
		}
		
		else
		{
			if (hit != null && this.enableDebugRaycast)
				  this.debugRaycastRenderer.setTranslation(hit.position)
			
			if (this.currentSubviewer != null)
				this.currentSubviewer.onMouseMove(ev, mouse.x, mouse.y, cameraPos, ray, hit, distToHit)
			
			//console.log(this.pointToScreen(ray.origin.add(ray.direction.scale(10000))))
		}
	}
	
	
	onMouseUp(ev)
	{
		if (ev.type == "mouseleave")
		{
			this.lastPointerEvent = null
			this.circleSelect.style.visibility = "hidden"
		}

		if (!this.circleSelect.hidden)
		{
			this.circleSelection = null
			return
		}

		if (!this.mouseDown)
			return
		
		ev.preventDefault()
		
		let mouse = this.getMousePosFromEvent(ev)
		
		if (this.currentSubviewer != null && this.currentSubviewer.onMouseUp)
			this.currentSubviewer.onMouseUp(ev, mouse.x, mouse.y)
		
		this.window.setUndoPoint()
		this.mouseDown = false
		this.mouseLast = mouse
		this.stopFlyMovementLoop()
	}
	
	
	onMouseWheel(ev)
	{
		if (!this.circleSelect.hidden)
		{
			ev.preventDefault()
			this.circleRadius = Math.max(1, this.circleRadius + Math.ceil(this.circleRadius * 0.1) * Math.sign(ev.deltaY))
			this.render()
			return
		}

		if (ev.deltaY > 0)
			this.cameraDist = Math.min(500000, this.cameraDist * 1.25)

		else if (ev.deltaY < 0)
		{
			if (this.cameraDist <= 1000)
			{
				let matrix = this.getCurrentCamera().view
				let delta = matrix.mulDirection(new Vec3(0, 0, ev.deltaY * 2))
				
				this.cameraFocus = this.cameraFocus.add(delta)
			}
			else
				this.cameraDist = Math.max(1000, this.cameraDist / 1.25)
		}
		this.render()
	}
}


const vertexSrc = `
	precision highp float;
	
	attribute vec4 aPosition;
	attribute vec4 aNormal;

	uniform mat4 uMatModel;
	uniform mat4 uMatView;
	uniform mat4 uMatProj;
	
	varying vec4 vNormal;
	varying vec4 vScreenNormal;

	void main()
	{
		vNormal = uMatModel * vec4(aNormal.xyz, 0);
		vScreenNormal = uMatView * uMatModel * vec4(aNormal.xyz, 0);
		
		gl_Position = uMatProj * uMatView * uMatModel * aPosition;
	}`


const fragmentSrc = `
	precision highp float;
	
	varying vec4 vNormal;
	varying vec4 vScreenNormal;
	
	uniform vec4 uDiffuseColor;
	uniform vec4 uAmbientColor;

	void main()
	{
		vec4 lightDir = vec4(0, 0, -1, 0);
		
		vec4 ambientColor = uAmbientColor;
		vec4 diffuseColor = uDiffuseColor;
		vec4 lightColor = vec4(1, 1, 1, 1);
		
		float lightIncidence = max(0.0, dot(normalize(lightDir), normalize(vScreenNormal)));
		
		gl_FragColor = diffuseColor * mix(ambientColor, lightColor, lightIncidence);
	}`


const vertexSrcColor = `
	precision highp float;
	
	attribute vec4 aPosition;
	attribute vec4 aNormal;
	attribute vec4 aColor;

	uniform mat4 uMatModel;
	uniform mat4 uMatView;
	uniform mat4 uMatProj;
	
	varying float vDepth;
	varying vec4 vNormal;
	varying vec4 vScreenNormal;
	varying vec4 vColor;

	void main()
	{
		vNormal = uMatModel * vec4(aNormal.xyz, 0);
		vScreenNormal = uMatView * uMatModel * vec4(aNormal.xyz, 0);
		
		vColor = aColor;
		
		vec4 position = uMatProj * uMatView * uMatModel * aPosition;
		gl_Position = position;
		vDepth = position.z / position.w;
	}`


const fragmentSrcColor = `
	precision highp float;
	
	varying float vDepth;
	varying vec4 vNormal;
	varying vec4 vScreenNormal;
	varying vec4 vColor;
	
	uniform vec4 uDiffuseColor;
	uniform vec4 uAmbientColor;
	uniform float uFogDensity;

	void main()
	{
		vec4 lightDir = vec4(0, 0, -1, 0);
		
		vec4 ambientColor = uAmbientColor;
		vec4 diffuseColor = uDiffuseColor * vColor;
		vec4 lightColor = vec4(1, 1, 1, 1);
		
		const float log2 = 1.442695;
		//const float fogDensity = 0.00001;
		float z = gl_FragCoord.z / gl_FragCoord.w;
		float fogFactor = clamp(exp2(-uFogDensity * uFogDensity * z * z * log2) + 0.01, 0.2, 1.0);
		
		float lightIncidence = max(0.0, dot(normalize(lightDir), normalize(vScreenNormal)));
		
		gl_FragColor = diffuseColor * mix(ambientColor, lightColor, lightIncidence) * vec4(vec3(fogFactor), 1.0);
	}`


const fragmentSrcUnshaded = `
	precision highp float;
	
	varying vec4 vNormal;
	varying vec4 vScreenNormal;
	
	uniform vec4 uDiffuseColor;

	void main()
	{
		gl_FragColor = uDiffuseColor;
	}`
	

module.exports = { Viewer }
