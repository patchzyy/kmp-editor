const assert = require("node:assert/strict")
const { test } = require("node:test")
const { KmpData } = require("../src/util/kmpData.js")
const { Vec3 } = require("../src/math/vec3.js")
const Gravity = require("../src/util/gravityField.js")
const { ViewerAreas } = require("../src/viewer/viewerAreas.js")


function makeArea(fields = {})
{
	return Object.assign({
		pos: new Vec3(0, 0, 0), rotation: new Vec3(0, 0, 0), scale: new Vec3(1, 1, 1),
		shape: 0, type: 0, priority: 0, setting1: 0, setting2: 0,
		cameraIndex: 0xff, routeIndex: 0xff, enemyIndex: 0xff, selected: false,
	}, fields)
}


function makeViewer(points, cfg = {})
{
	const controls = new Map()
	const texts = []
	const panel = {
		addText(group, str) { const el = { innerHTML: str }; texts.push(el); return el },
		addSpacer() {}, addButton() {}, addGroup() { return {} },
		addCheckbox(group, label, value, onchange) { controls.set(label, { values: value, onchange }) },
		addSelectionNumericInput(...args) { controls.set(args[1], { values: args[4], onchange: args[9] }) },
		addSelectionDropdown(...args) { controls.set(args[1], { values: args[2], options: args[3], onchange: args[6] }) },
	}
	let dirty = false
	const window = { addPanel: () => panel, setNotSaved() { dirty = true } }
	const viewer = Object.create(ViewerAreas.prototype)
	Object.assign(viewer, {
		window,
		viewer: { cfg: Object.assign({ enableRotationRender: true, enableRrFeatures: true }, cfg) },
		data: { areaPoints: { nodes: points }, cameras: { nodes: [] }, routes: [] },
		hidden: false,
		gravityAnimFrame: null,
	})
	viewer.refresh = () => viewer.refreshPanels()
	return { viewer, controls, texts, isDirty: () => dirty }
}


test("switching AREA type to/from Gravity Field initializes and clears its fields", () =>
{
	const cyl = makeArea({ type: 3, shape: 1, routeIndex: 2, setting1: 7, setting2: 0 })
	Gravity.setAreaType(cyl, Gravity.GRAVITY_AREA_TYPE)
	assert.equal(cyl.type, Gravity.GRAVITY_AREA_TYPE)
	assert.equal(cyl.enemyIndex, Gravity.GravityVolume.Cylinder)
	assert.equal(cyl.shape, 1)
	assert.equal(cyl.routeIndex, Gravity.GravityMode.Parallel)
	assert.equal(cyl.setting1, 1300)
	assert.equal(cyl.setting2, 10)
	assert.equal(cyl.cameraIndex, 0xff)

	// Re-applying the same type keeps user edits
	cyl.routeIndex = 4
	cyl.setting1 = 2600
	Gravity.setAreaType(cyl, Gravity.GRAVITY_AREA_TYPE)
	assert.equal(cyl.routeIndex, 4)
	assert.equal(cyl.setting1, 2600)

	// Leaving the type clears mode/volume so they aren't read as route/enemy indices
	Gravity.setAreaType(cyl, 3)
	assert.equal(cyl.type, 3)
	assert.equal(cyl.routeIndex, 0xff)
	assert.equal(cyl.enemyIndex, 0xff)

	const box = makeArea({ shape: 0 })
	Gravity.setAreaType(box, String(Gravity.GRAVITY_AREA_TYPE))
	assert.equal(box.enemyIndex, Gravity.GravityVolume.Box)
	assert.equal(box.shape, 0)
})


test("type 11 AREAs from other tracks are not gravity fields", () =>
{
	// Ported tracks already place type 11 AREAs with their own meaning
	assert.notEqual(Gravity.GRAVITY_AREA_TYPE, 11)
	const legacy = makeArea({ type: 11, setting1: 200, routeIndex: 0xff, enemyIndex: 25 })
	assert.equal(Gravity.isGravityArea(legacy), false)
	Gravity.setAreaType(legacy, 11)
	assert.deepEqual([legacy.setting1, legacy.routeIndex, legacy.enemyIndex], [200, 0xff, 25])
})


test("gravity volume keeps the native KMP shape valid", () =>
{
	const p = makeArea({ type: Gravity.GRAVITY_AREA_TYPE })
	Gravity.setGravityVolume(p, 2)
	assert.equal(p.enemyIndex, 2)
	assert.equal(p.shape, 1)
	Gravity.setGravityVolume(p, 0)
	assert.equal(p.enemyIndex, 0)
	assert.equal(p.shape, 0)

	// Native shape edits on a gravity area sync the volume
	Gravity.setAreaShape(p, 1)
	assert.equal(p.enemyIndex, 1)
	assert.equal(p.shape, 1)

	// 0xff = use native shape; mode 0xff = parallel
	const native = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, shape: 1, enemyIndex: 0xff, routeIndex: 0xff })
	assert.equal(Gravity.getGravityVolume(native), 1)
	assert.equal(Gravity.getGravityMode(native), 0)
	assert.equal(Gravity.getGravityModeSelection(native), 0)
	assert.equal(Gravity.getGravityStrength(native), 1300)
	assert.equal(Gravity.getGravityTransitionFrames(native), 10)
})


test("gravity AREA fields round-trip through KMP save/load and undo clones", () =>
{
	const data = new KmpData()
	const gravity = data.areaPoints.addNode()
	gravity.pos = new Vec3(100, -200, -300)
	gravity.scale = new Vec3(2, 3, 4)
	Gravity.setAreaType(gravity, Gravity.GRAVITY_AREA_TYPE)
	Gravity.setGravityVolume(gravity, 2)
	gravity.routeIndex = 4
	gravity.setting1 = 2600
	gravity.setting2 = 25
	gravity.priority = 7

	const water = data.areaPoints.addNode()
	water.type = 3
	water.routeIndex = 0

	// No routes exist: the gravity mode byte must still survive
	assert.equal(data.routes.length, 0)

	for (const source of [data, data.clone()])
	{
		const loaded = KmpData.convertToWorkingFormat(KmpData.load(source.convertToStorageFormat()))
		const p = loaded.areaPoints.nodes[0]
		assert.equal(p.type, Gravity.GRAVITY_AREA_TYPE)
		assert.equal(p.shape, 1)
		assert.equal(p.enemyIndex, 2)
		assert.equal(p.routeIndex, 4)
		assert.equal(p.setting1, 2600)
		assert.equal(p.setting2, 25)
		assert.equal(p.priority, 7)
		assert.equal(p.cameraIndex, 0xff)
		assert.equal(loaded.areaPoints.nodes[1].routeIndex, 0)
	}
})


test("gravity volume outline and sweeping outline stay inside the volume", () =>
{
	for (const volume of [0, 1, 2])
	{
		for (const mode of [0, 1, 2, 3, 4])
		{
			const point = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, scale: new Vec3(2, 0.5, 3), routeIndex: mode })
			Gravity.setGravityVolume(point, volume)

			const outline = Gravity.buildGravityVolumeOutline(point)
			assert.ok(outline.length >= 12, `volume ${volume}: ${outline.length} outline segments`)

			const segments = [...outline]
			for (const t of [0, 0.1, 0.5, 0.9, 1])
				segments.push(...Gravity.buildGravityPulse(point, t))

			for (const [a, b] of segments)
				for (const p of [a, b, a.lerp(b, 0.5)])
					assert.ok(Gravity.isInsideGravityVolume(point, p.mul(point.scale)), `volume ${volume} mode ${mode}: ${JSON.stringify(p)} outside`)
		}
	}
})


test("sweeping outline moves along the gravity direction", () =>
{
	for (const volume of [0, 1, 2])
	{
		for (const mode of [0, 1, 2, 3, 4])
		{
			const point = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, scale: new Vec3(2, 0.5, 3), routeIndex: mode })
			Gravity.setGravityVolume(point, volume)

			for (const t of [0.15, 0.4, 0.6, 0.85])
			{
				const before = Gravity.buildGravityPulse(point, t)
				const after = Gravity.buildGravityPulse(point, t + 0.01)
				assert.ok(before.length > 0, `volume ${volume} mode ${mode} t ${t}: empty`)
				assert.equal(before.length, after.length)

				for (let i = 0; i < before.length; i++)
				{
					const p = before[i][0].mul(point.scale)
					const moved = after[i][0].mul(point.scale).sub(p)
					const gravity = Gravity.getGravityDirection(point, p)
					if (gravity == null)
						continue
					assert.ok(moved.dot(gravity) > 0, `volume ${volume} mode ${mode} t ${t}: vertex ${i} moves against gravity`)
				}
			}
		}
	}
})


test("parallel sweep goes from the top of the drawn AREA volume to its base", () =>
{
	const point = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, shape: 1, enemyIndex: 1, routeIndex: 0, pos: new Vec3(1000, 2000, -3000), scale: new Vec3(1, 2, 1) })
	const viewer = Object.create(ViewerAreas.prototype)
	const m = viewer.getAreaMatrix(point).m
	const toWorld = (v) => new Vec3(
		v.x * m[0][0] + v.y * m[1][0] + v.z * m[2][0] + m[3][0],
		v.x * m[0][1] + v.y * m[1][1] + v.z * m[2][1] + m[3][1],
		v.x * m[0][2] + v.y * m[1][2] + v.z * m[2][2] + m[3][2])
	const centroid = (segments) => segments.reduce((sum, [a]) => sum.add(toWorld(Gravity.gravityLocalToModel(a))), new Vec3(0, 0, 0)).scale(1 / segments.length)

	const start = centroid(Gravity.buildGravityPulse(point, 0))
	const end = centroid(Gravity.buildGravityPulse(point, 1))
	const top = toWorld(new Vec3(0, 0, -10000))

	assert.ok(start.sub(top).magn() < 1e-6)
	assert.ok(end.sub(point.pos).magn() < 1e-6)
	// Editor world z = -game Y, so gravity "down" (local -Y, no rotation) is world +z
	assert.ok(end.sub(start).normalize().sub(new Vec3(0, 0, 1)).magn() < 1e-6)
	assert.ok(Math.abs(start.sub(end).magn() - 20000) < 1e-6)
})


test("gravity panel shows mode/volume/strength controls and supports multi-edit", () =>
{
	const a = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, shape: 0, enemyIndex: 0, routeIndex: 0, setting1: 1300, setting2: 10, selected: true })
	const b = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, shape: 1, enemyIndex: 1, routeIndex: 0xff, setting1: 0, setting2: 0, selected: true })
	const { viewer, controls, texts, isDirty } = makeViewer([a, b])

	viewer.refreshPanels()
	for (const label of ["Volume Shape", "Field Mode", "Strength (x1000, 1300 = normal)", "Transition Frames (0 = 10)", "Priority"])
		assert.equal(typeof controls.get(label).onchange, "function", label)
	assert.equal(controls.has("Route"), false)
	assert.equal(controls.has("Shape"), false)
	assert.deepEqual(controls.get("Field Mode").values, [0, 0])
	assert.deepEqual(controls.get("Volume Shape").values, [0, 1])
	assert.equal(controls.get("Field Mode").options.length, 6)
	assert.ok(texts.some(t => t.innerHTML.includes("local -Y")))
	assert.ok(texts.some(t => t.innerHTML.includes("100% of normal gravity")))

	// Multi-edit: the panel calls onchange once per selected point
	const multi = (label, value) => [a, b].forEach((_, i) => controls.get(label).onchange(value, i))
	multi("Field Mode", 3)
	multi("Volume Shape", 2)
	multi("Strength (x1000, 1300 = normal)", 2600)
	multi("Transition Frames (0 = 10)", 30)
	for (const p of [a, b])
	{
		assert.equal(p.routeIndex, 3)
		assert.equal(p.enemyIndex, 2)
		assert.equal(p.shape, 1)
		assert.equal(p.setting1, 2600)
		assert.equal(p.setting2, 30)
	}
	assert.equal(isDirty(), true)
	assert.ok(texts.some(t => t.innerHTML.includes("200% of normal gravity")))
	assert.ok(texts.some(t => t.innerHTML.includes("tube")))
})


test("with RR features off gravity fields are hidden: no type option, controls, guides or volume shapes", () =>
{
	const plain = makeArea({ type: 3, selected: true })
	const field = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, shape: 0, enemyIndex: Gravity.GravityVolume.Sphere, routeIndex: 1, setting1: 1300 })
	const { viewer, controls } = makeViewer([plain, field], { enableRrFeatures: false, enableGravityFieldRender: true })

	viewer.refreshPanels()
	assert.equal(controls.has("Draw gravity flow guides"), false)
	assert.equal(controls.get("Type").options.some(o => o.value === Gravity.GRAVITY_AREA_TYPE), false)

	// An existing field still shows its type name, but none of its controls
	plain.selected = false
	field.selected = true
	controls.clear()
	viewer.refreshPanels()
	assert.equal(controls.get("Type").options.some(o => o.value === Gravity.GRAVITY_AREA_TYPE), true)
	for (const label of ["Volume Shape", "Field Mode", "Strength (x1000, 1300 = normal)", "Gravity Resets", "Camera"])
		assert.equal(controls.has(label), false, label)
	assert.equal(controls.has("Shape"), true)

	// Drawn as a plain AREA (native shape), no flow guides
	Object.assign(viewer, { modelAreaBox: "box", modelAreaCylinder: "cylinder", modelAreaSphere: "sphere", isPointHidden: () => false })
	assert.equal(viewer.getAreaModel(field), "box")
	assert.equal(viewer.isGravityFlowVisible(field), false)

	// Turning RR features on brings it all back
	viewer.viewer.cfg.enableRrFeatures = true
	controls.clear()
	viewer.refreshPanels()
	assert.equal(controls.has("Field Mode"), true)
	assert.equal(controls.has("Draw gravity flow guides"), true)
	assert.equal(viewer.getAreaModel(field), "sphere")
	assert.equal(viewer.isGravityFlowVisible(field), true)
})


test("switching AREAs to Gravity Field through the panel initializes defaults", () =>
{
	const a = makeArea({ type: 3, shape: 1, routeIndex: 1, selected: true })
	const b = makeArea({ type: 0, shape: 0, selected: true })
	const { viewer, controls } = makeViewer([a, b])

	viewer.refreshPanels()
	assert.equal(controls.has("Shape"), true)
	const onType = controls.get("Type").onchange
	onType(Gravity.GRAVITY_AREA_TYPE, 0)
	onType(Gravity.GRAVITY_AREA_TYPE, 1)
	assert.deepEqual([a.routeIndex, a.enemyIndex, a.setting1, a.setting2], [0, 1, 1300, 10])
	assert.deepEqual([b.routeIndex, b.enemyIndex, b.setting1, b.setting2], [0, 0, 1300, 10])
	assert.equal(controls.has("Volume Shape"), true)
	assert.equal(controls.has("Route"), false)
})


test("gravity flow animation only runs while gravity guides are visible", () =>
{
	const frames = []
	const savedRaf = globalThis.requestAnimationFrame
	const savedCaf = globalThis.cancelAnimationFrame
	globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length }
	globalThis.cancelAnimationFrame = () => {}

	try
	{
		const point = makeArea({ type: Gravity.GRAVITY_AREA_TYPE, enemyIndex: 0, routeIndex: 1, setting1: 1300 })
		const { viewer } = makeViewer([point], { enableGravityFieldRender: true })
		let drawn = 0
		let lineCount = 0
		let renders = 0
		viewer.gravityFlow = { setLines(lines) { lineCount = lines.length }, draw() { drawn++ } }
		Object.assign(viewer.viewer, {
			currentSubviewer: viewer,
			cameraFocus: new Vec3(0, 0, 0),
			cameraDist: 10000,
			height: 600,
			getCurrentCamera: () => ({ view: null, projection: null }),
			getCurrentCameraPosition: () => new Vec3(0, -10000, -10000),
			render: () => { renders++; viewer.drawGravityFlow() },
		})

		viewer.drawGravityFlow()
		assert.equal(drawn, 1)
		assert.ok(lineCount > 0)
		assert.equal(frames.length, 1)

		// Re-rendering before the frame fires doesn't queue another frame
		viewer.drawGravityFlow()
		assert.equal(frames.length, 1)

		frames.shift()()
		assert.equal(renders, 1)
		assert.equal(frames.length, 1)

		// Turning the guides off stops the loop
		viewer.viewer.cfg.enableGravityFieldRender = false
		frames.shift()()
		assert.equal(frames.length, 0)

		// Hidden areas don't animate either
		viewer.viewer.cfg.enableGravityFieldRender = true
		point.hidden = true
		viewer.drawGravityFlow()
		assert.equal(frames.length, 0)
	}
	finally
	{
		globalThis.requestAnimationFrame = savedRaf
		globalThis.cancelAnimationFrame = savedCaf
	}
})
