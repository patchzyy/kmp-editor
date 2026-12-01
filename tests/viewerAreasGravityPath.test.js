const assert = require("node:assert/strict")
const { test } = require("node:test")
const { KmpData } = require("../src/util/kmpData.js")
const { Vec3 } = require("../src/math/vec3.js")
const Gravity = require("../src/util/gravityField.js")
const { ViewerAreas } = require("../src/viewer/viewerAreas.js")


const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps
const nearVec = (a, b, eps = 1e-6) => a.sub(b).magn() <= eps


// Path gate at a game-space position (rotation in degrees, as stored in the KMP)
function makeGate(gamePos, fields = {})
{
	return Object.assign({
		pos: Gravity.gameToEditor(gamePos), rotation: new Vec3(0, 0, 0), scale: new Vec3(1, 1, 1),
		shape: 0, type: Gravity.GRAVITY_AREA_TYPE, priority: 0, setting1: 1300, setting2: 10,
		cameraIndex: 0xff, routeIndex: 5, enemyIndex: 0xff, selected: false,
	}, fields)
}


// Adds a path gate to a KmpData AREA graph
function addGate(data, gamePos, fields = {})
{
	const node = data.areaPoints.addNode()
	Object.assign(node, makeGate(gamePos, fields))
	return node
}


function makeViewer(data, cfg = {})
{
	const controls = new Map()
	const buttons = new Map()
	const texts = []
	const panel = {
		addText(group, str) { const el = { innerHTML: str }; texts.push(el); return el },
		addSpacer() {}, addGroup() { return {} },
		addButton(group, label, onclick) { buttons.set(label, onclick) },
		addCheckbox(group, label, value, onchange) { controls.set(label, { values: value, onchange }) },
		addSelectionNumericInput(...args) { controls.set(args[1], { values: args[4], onchange: args[9] }) },
		addSelectionDropdown(...args) { controls.set(args[1], { values: args[2], options: args[3], onchange: args[6] }) },
	}
	let dirty = false
	let undoPoints = 0
	const window = { addPanel: () => panel, setNotSaved() { dirty = true }, setUndoPoint() { undoPoints++ } }
	const viewer = Object.create(ViewerAreas.prototype)
	Object.assign(viewer, {
		window,
		viewer: { cfg: Object.assign({ enableRotationRender: true, enableRrFeatures: true }, cfg) },
		data,
		hidden: false,
		gravityAnimFrame: null,
	})
	viewer.refresh = () => { controls.clear(); buttons.clear(); viewer.refreshPanels() }
	return { viewer, controls, buttons, texts, isDirty: () => dirty, undoPoints: () => undoPoints }
}


function makeData(...areas)
{
	const data = new KmpData()
	for (const fields of areas)
		Object.assign(data.areaPoints.addNode(), fields)
	return data
}


test("path gate frames use the same rotation as the drawn AREA box", () =>
{
	const gate = makeGate(new Vec3(1000, 2000, 3000), { rotation: new Vec3(20, -35, 50), scale: new Vec3(2, 0.5, 7) })
	const frame = Gravity.getGravityGateFrame(gate)
	assert.ok(nearVec(frame.origin, new Vec3(1000, 2000, 3000)))
	assert.equal(frame.halfWidth, 10000)
	assert.equal(frame.height, 5000)

	// Gate corners = the AREA box's local XY cross-section through its origin (scale.z ignored)
	const viewer = Object.create(ViewerAreas.prototype)
	const m = viewer.getAreaMatrix(gate).m
	const boxToWorld = (local) =>
	{
		const v = Gravity.gravityLocalToModel(local)
		return new Vec3(
			v.x * m[0][0] + v.y * m[1][0] + v.z * m[2][0] + m[3][0],
			v.x * m[0][1] + v.y * m[1][1] + v.z * m[2][1] + m[3][1],
			v.x * m[0][2] + v.y * m[1][2] + v.z * m[2][2] + m[3][2])
	}
	for (const [x, y] of [[-1, 0], [1, 0], [1, 1], [-1, 1]])
	{
		const corner = frame.origin.add(frame.x.scale(x * frame.halfWidth)).add(frame.y.scale(y * frame.height))
		assert.ok(nearVec(Gravity.gameToEditor(corner), boxToWorld(new Vec3(x * 5000, y * 10000, 0)), 1e-6))
	}

	// rotation.z rolls around the forward axis
	const rolled = Gravity.getGravityGateFrame(makeGate(new Vec3(0, 0, 0), { rotation: new Vec3(0, 0, 90) }))
	assert.ok(nearVec(rolled.z, new Vec3(0, 0, 1)))
	assert.ok(nearVec(rolled.y, new Vec3(-1, 0, 0)))
})


test("path segment containment: between gates, width/height limits, beyond the ends", () =>
{
	const a = Gravity.getGravityGateFrame(makeGate(new Vec3(0, 0, 0)))
	const b = Gravity.getGravityGateFrame(makeGate(new Vec3(0, 0, 20000), { scale: new Vec3(1, 2, 1), setting1: 2600 }))

	const hit = Gravity.getGravityPathSegmentHit(a, b, new Vec3(1000, 3000, 10000))
	assert.ok(hit != null && hit.inside)
	assert.ok(near(hit.t, 0.5, 1e-4))
	assert.ok(near(hit.x, 1000, 1) && near(hit.y, 3000, 1))
	assert.ok(nearVec(hit.up, new Vec3(0, 1, 0)))
	assert.ok(near(hit.frame.height, 15000, 1))
	assert.ok(near(hit.frame.strength, 1950, 1))

	// Height lerps (15000 at the middle), width doesn't (5000)
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, 14000, 10000)).inside, true)
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, 16000, 10000)).inside, false)
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(5500, 3000, 10000)).inside, false)
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(-5500, 3000, 10000)).inside, false)
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, -100, 10000)).inside, false)

	// Beyond either end gate: not in this segment at all
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, 3000, -100)), null)
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, 3000, 20100)), null)

	// Exactly on a gate plane
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, 3000, 0)).t, 0)
	assert.equal(Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, 3000, 20000)).t, 1)
})


test("a 90 degree twist between gates gives up rotated by 45 degrees at the middle", () =>
{
	const a = Gravity.getGravityGateFrame(makeGate(new Vec3(0, 0, 0)))
	const b = Gravity.getGravityGateFrame(makeGate(new Vec3(0, 0, 20000), { rotation: new Vec3(0, 0, 90) }))

	const hit = Gravity.getGravityPathSegmentHit(a, b, new Vec3(0, 1000, 10000))
	assert.ok(hit != null && hit.inside)
	assert.ok(near(hit.t, 0.5, 1e-4))
	assert.ok(near(hit.up.dot(a.y), Math.SQRT1_2, 1e-3))
	assert.ok(near(hit.up.dot(b.y), Math.SQRT1_2, 1e-3))
	assert.ok(nearVec(hit.up, new Vec3(-Math.SQRT1_2, Math.SQRT1_2, 0), 1e-3))

	// The quaternion sign doesn't matter (nlerp sign fix)
	const flipped = Object.assign({}, b, { q: { x: -b.q.x, y: -b.q.y, z: -b.q.z, w: -b.q.w } })
	assert.ok(nearVec(Gravity.getGravityPathFrame(a, flipped, 0.5).y, hit.up, 1e-3))
})


test("a quarter loop finds the matching cross-section by bisection", () =>
{
	// Gate A faces +Z, gate B (above and ahead) faces +Y with up pointing back toward the loop center
	const R = 20000
	const a = Gravity.getGravityGateFrame(makeGate(new Vec3(0, 0, 0)))
	const b = Gravity.getGravityGateFrame(makeGate(new Vec3(0, R, R), { rotation: new Vec3(-90, 0, 0) }))
	assert.ok(nearVec(b.z, new Vec3(0, 1, 0)) && nearVec(b.y, new Vec3(0, 0, -1)))

	// The gate origins follow the arc itself (Hermite tangents sized for exact circular turns)
	let worst = 0
	for (let i = 0; i <= 50; i++)
	{
		const o = Gravity.getGravityPathFrame(a, b, i / 50).origin
		worst = Math.max(worst, Math.abs(o.sub(new Vec3(0, R, 0)).magn() - R))
	}
	assert.ok(worst < 0.005 * R, `radial error ${worst}`)

	// Half way round the arc, 8000 above the road
	const angle = Math.PI / 4
	const up = new Vec3(0, Math.cos(angle), -Math.sin(angle))
	const road = new Vec3(0, R - R * Math.cos(angle), R * Math.sin(angle))
	const pos = road.add(up.scale(8000))
	const hit = Gravity.getGravityPathSegmentHit(a, b, pos)
	assert.ok(hit != null && hit.inside)
	assert.ok(near(hit.t, 0.5, 1e-3))
	assert.ok(near(hit.y, 8000, 20))
	assert.ok(near(pos.sub(hit.frame.origin).dot(hit.frame.z), 0, 10))
	assert.ok(hit.up.dot(up) > 0.999)

	// A kart just above the road between the two gates stays inside (no sag below the gate bottom)
	const kart = Gravity.getGravityPathSegmentHit(a, b, road.add(up.scale(100)))
	assert.ok(kart != null && kart.inside)
})


test("path links: validity, mode switching and volume fields", () =>
{
	const points = [
		makeGate(new Vec3(0, 0, 0), { enemyIndex: 1 }),
		makeGate(new Vec3(0, 0, 10000), { enemyIndex: 1 }),             // links to itself
		makeGate(new Vec3(0, 0, 20000), { enemyIndex: 3 }),             // links to a non-path AREA
		makeGate(new Vec3(0, 0, 30000), { routeIndex: 0, enemyIndex: 0 }),
		makeGate(new Vec3(0, 0, 40000), { enemyIndex: 9 }),             // out of range
	]
	assert.deepEqual(points.map((p, i) => Gravity.getGravityPathNextIndex(points, i)), [1, -1, -1, -1, -1])
	assert.deepEqual(Gravity.getGravityPathSegments(points), [[0, 1]])
	assert.deepEqual(Gravity.getGravityPathChains(points).map(c => c.sort()), [[0, 1], [2], [4]])

	Gravity.setGravityPathNext(points, points[1], 1)
	assert.equal(points[1].enemyIndex, 0xff)
	Gravity.setGravityPathNext(points, points[1], 3)
	assert.equal(points[1].enemyIndex, 0xff)
	Gravity.setGravityPathNext(points, points[1], 2)
	assert.equal(points[1].enemyIndex, 2)

	// enemyIndex of a path gate is a link, not a volume shape
	const gate = points[0]
	assert.equal(Gravity.getGravityVolume(gate), Gravity.GravityVolume.Box)
	Gravity.setGravityVolume(gate, 2)
	Gravity.setAreaShape(gate, 1)
	assert.equal(gate.enemyIndex, 1)
	assert.equal(gate.shape, 0)

	// Entering path mode ends the chain, leaving it restores a box volume
	const cyl = makeGate(new Vec3(0, 0, 0), { routeIndex: 0, shape: 1, enemyIndex: 1 })
	Gravity.setGravityMode(cyl, 5)
	assert.deepEqual([cyl.routeIndex, cyl.enemyIndex, cyl.shape], [5, 0xff, 0])
	cyl.enemyIndex = 4
	Gravity.setGravityMode(cyl, 5)
	assert.equal(cyl.enemyIndex, 4)
	Gravity.setGravityMode(cyl, 3)
	assert.deepEqual([cyl.routeIndex, cyl.enemyIndex, cyl.shape], [3, Gravity.GravityVolume.Box, 0])

	// Switching to Gravity Field doesn't misread an old route index of 5 as path mode
	const water = makeGate(new Vec3(0, 0, 0), { type: 3, routeIndex: 5, shape: 1, enemyIndex: 0xff })
	Gravity.setAreaType(water, Gravity.GRAVITY_AREA_TYPE)
	assert.deepEqual([water.routeIndex, water.enemyIndex, water.shape], [0, 1, 1])
})


test("path links survive KMP save/load, undo clones and AREA deletion", () =>
{
	const data = new KmpData()
	const water = data.areaPoints.addNode()
	water.type = 3
	water.routeIndex = 0
	const enemy = data.areaPoints.addNode()
	enemy.type = 4
	enemy.enemyIndex = 3
	const g2 = addGate(data, new Vec3(0, 0, 0), { enemyIndex: 4, priority: 3 })
	const sphere = data.areaPoints.addNode()
	Gravity.setAreaType(sphere, Gravity.GRAVITY_AREA_TYPE)
	Gravity.setGravityVolume(sphere, 2)
	const g4 = addGate(data, new Vec3(0, 0, 10000), { enemyIndex: 5 })
	const g5 = addGate(data, new Vec3(0, 0, 20000), { enemyIndex: 0xff })

	for (const source of [data, data.clone()])
	{
		const loaded = KmpData.convertToWorkingFormat(KmpData.load(source.convertToStorageFormat()))
		assert.deepEqual(loaded.areaPoints.nodes.map(p => p.enemyIndex), [0xff, 3, 4, 2, 5, 0xff])
		assert.deepEqual(Gravity.getGravityPathSegments(loaded.areaPoints.nodes), [[2, 4], [4, 5]])
		assert.equal(loaded.areaPoints.nodes[2].routeIndex, 5)
		assert.equal(loaded.areaPoints.nodes[2].priority, 3)
	}

	// Undo snapshots keep remapping on deletion
	const snapshot = data.clone()
	snapshot.areaPoints.removeNode(snapshot.areaPoints.nodes[0])
	assert.deepEqual(Gravity.getGravityPathSegments(snapshot.areaPoints.nodes), [[1, 3], [3, 4]])

	// Deleting an AREA before the chain shifts the links; other AREA types keep their enemyIndex
	data.areaPoints.removeNode(water)
	assert.deepEqual(data.areaPoints.nodes.map(p => p.enemyIndex), [3, 3, 2, 4, 0xff])
	assert.deepEqual(Gravity.getGravityPathSegments(data.areaPoints.nodes), [[1, 3], [3, 4]])

	// Deleting a gate ends the chain at its predecessor
	data.areaPoints.removeNode(g4)
	assert.equal(g2.enemyIndex, 0xff)
	assert.equal(g5.enemyIndex, 0xff)
	assert.equal(sphere.enemyIndex, 2)
	assert.equal(enemy.enemyIndex, 3)

	// Through the viewer's Delete Selected
	const chain = makeData({ selected: true }, { selected: true })
	addGate(chain, new Vec3(0, 0, 0), { enemyIndex: 3 })
	addGate(chain, new Vec3(0, 0, 10000), { enemyIndex: 4 })
	addGate(chain, new Vec3(0, 0, 20000))
	const { viewer, isDirty, undoPoints } = makeViewer(chain)
	viewer.deleteSelectedPoints()
	assert.deepEqual(Gravity.getGravityPathSegments(chain.areaPoints.nodes), [[0, 1], [1, 2]])
	assert.equal(isDirty(), true)
	assert.equal(undoPoints(), 1)
})


test("path gate panel: no volume shape, next gate dropdown and extend chain", () =>
{
	const data = new KmpData()
	const water = data.areaPoints.addNode()
	water.type = 3
	const a = addGate(data, new Vec3(0, 0, 0), { enemyIndex: 2, selected: true })
	const b = addGate(data, new Vec3(0, 0, 10000))
	const parallel = data.areaPoints.addNode()
	Gravity.setAreaType(parallel, Gravity.GRAVITY_AREA_TYPE)

	const { viewer, controls, buttons, texts, isDirty } = makeViewer(data)
	viewer.refreshPanels()
	assert.equal(controls.has("Volume Shape"), false)
	assert.equal(controls.has("Shape"), false)
	assert.deepEqual(controls.get("Field Mode").values, [5])
	assert.ok(texts.some(t => t.innerHTML.includes("Next Gate")))
	assert.deepEqual(controls.get("Next Gate").values, [2])
	assert.deepEqual(controls.get("Next Gate").options.map(o => o.value), [0xff, 2])
	assert.equal(controls.get("Next Gate").options[0].str, "None (end of chain)")
	assert.equal(typeof buttons.get("Extend Chain"), "function")

	controls.get("Next Gate").onchange(0xff, 0)
	assert.equal(a.enemyIndex, 0xff)
	assert.equal(isDirty(), true)
	controls.get("Next Gate").onchange(2, 0)
	assert.equal(a.enemyIndex, 2)

	// Switching the field mode away from path restores the volume shape control
	controls.get("Field Mode").onchange(0, 0)
	assert.equal(a.enemyIndex, Gravity.GravityVolume.Box)
	assert.equal(controls.has("Volume Shape"), true)
	assert.equal(controls.has("Next Gate"), false)
	controls.get("Field Mode").onchange(5, 0)
	assert.equal(a.enemyIndex, 0xff)
	assert.equal(controls.has("Volume Shape"), false)

	// Multi-selection: shared dropdown, no Extend Chain
	b.selected = true
	viewer.refresh()
	assert.deepEqual(controls.get("Next Gate").values, [0xff, 0xff])
	assert.deepEqual(controls.get("Next Gate").options.map(o => o.value), [0xff, 1, 2])
	assert.equal(buttons.has("Extend Chain"), false)
	controls.get("Next Gate").onchange(2, 0)
	controls.get("Next Gate").onchange(2, 1)
	assert.equal(a.enemyIndex, 2)
	assert.equal(b.enemyIndex, 0xff)
})


test("extend chain clones the gate forward and links it in", () =>
{
	const data = new KmpData()
	data.areaPoints.addNode()
	const gate = addGate(data, new Vec3(1000, 500, 2000), {
		rotation: new Vec3(0, 90, 0), scale: new Vec3(0.4, 2, 3), setting1: 2000, setting2: 30, priority: 9, selected: true, isRendered: true })
	data.areaPoints.addNode()

	const { viewer, buttons, isDirty, undoPoints } = makeViewer(data)
	viewer.refreshPanels()
	buttons.get("Extend Chain")()

	assert.equal(data.areaPoints.nodes.length, 4)
	const added = data.areaPoints.nodes[3]
	assert.equal(gate.enemyIndex, 3)
	assert.equal(added.enemyIndex, 0xff)
	for (const prop of ["type", "routeIndex", "shape", "setting1", "setting2", "priority", "isRendered"])
		assert.equal(added[prop], gate[prop], prop)
	assert.ok(nearVec(added.rotation, gate.rotation) && added.rotation !== gate.rotation)
	assert.ok(nearVec(added.scale, gate.scale))

	// rotation.y = 90 turns local +Z to game +X; spacing = 2 W = 4000
	assert.ok(nearVec(Gravity.editorToGame(added.pos), new Vec3(5000, 500, 2000)))
	assert.deepEqual(data.areaPoints.nodes.map(p => p.selected), [false, false, false, true])
	assert.equal(isDirty(), true)
	assert.equal(undoPoints(), 1)

	// Extending again from the first gate inserts a gate between the two (and doesn't overshoot)
	added.selected = false
	gate.selected = true
	viewer.extendGravityPathChain()
	const inserted = data.areaPoints.nodes[4]
	assert.equal(gate.enemyIndex, 4)
	assert.equal(inserted.enemyIndex, 3)
	assert.ok(nearVec(Gravity.editorToGame(inserted.pos), new Vec3(3000, 500, 2000)))
	assert.deepEqual(Gravity.getGravityPathSegments(data.areaPoints.nodes), [[1, 4], [4, 3]])
	assert.equal(inserted.selected, true)
	assert.equal(gate.selected, false)

	// Not a path gate: nothing happens
	inserted.selected = false
	data.areaPoints.nodes[0].selected = true
	viewer.extendGravityPathChain()
	assert.equal(data.areaPoints.nodes.length, 5)
})


test("path guide draws gate rectangles, corkscrew loft edges and a sweeping sheet", () =>
{
	const data = new KmpData()
	const g0 = addGate(data, new Vec3(0, 0, 0), { enemyIndex: 1, selected: true })
	addGate(data, new Vec3(0, 0, 20000), { enemyIndex: 2, rotation: new Vec3(0, 0, 90) })
	addGate(data, new Vec3(0, 0, 40000), { rotation: new Vec3(0, 0, 180) })
	const box = data.areaPoints.addNode()
	Gravity.setAreaType(box, Gravity.GRAVITY_AREA_TYPE)

	// Pure geometry: half way through the sweep
	const groups = Gravity.buildGravityPathGuide(data.areaPoints.nodes, { sweepPhase: () => 0.5 })
	const kinds = (kind) => groups.filter(g => g.kind == kind)
	assert.equal(kinds("gate").length, 3)
	assert.equal(kinds("loft").length, 2)
	assert.equal(kinds("sweep").length, 1)
	assert.ok(kinds("gate").every(g => g.segments.length == 6))
	assert.ok(kinds("loft").every(g => g.segments.length == 4 * Gravity.GRAVITY_PATH_SAMPLES))
	assert.equal(kinds("sweep")[0].segments.length, 3 + 2 * 2 * Gravity.GRAVITY_PATH_SAMPLES)

	// The loft's top-left corner curve twists: at the middle of the first segment it's rotated by 45 degrees
	const topLeft = kinds("loft")[0].segments[2 * Gravity.GRAVITY_PATH_SAMPLES + Gravity.GRAVITY_PATH_SAMPLES / 2][0]
	const mid = new Vec3(0, 0, 10000)
	const expected = mid.add(new Vec3(-Math.SQRT1_2, Math.SQRT1_2, 0).scale(10000)).add(new Vec3(-Math.SQRT1_2, -Math.SQRT1_2, 0).scale(5000))
	assert.ok(nearVec(topLeft, expected, 1e-3))

	// The sheet is at half height of each gate
	const [crossA, crossB] = kinds("sweep")[0].segments[0]
	assert.ok(nearVec(crossA, new Vec3(-5000, 5000, 0)) && nearVec(crossB, new Vec3(5000, 5000, 0)))

	// Renderer: no box outline for path gates, finite world-space lines, selection is brighter
	let lines = []
	const { viewer } = makeViewer(data, { enableGravityFieldRender: true })
	viewer.gravityFlow = { setLines(l) { lines = l } }
	assert.equal(viewer.updateGravityFlowLines(0.6), 4)
	const boxLines = Gravity.buildGravityVolumeOutline(box).length + Gravity.buildGravityPulse(box, 0.25).length
	const pathLines = groups.reduce((sum, g) => sum + g.segments.length, 0)
	assert.equal(lines.length, boxLines + pathLines)
	assert.ok(lines.every(l => l.start.isFinite() && l.end.isFinite() && l.color.every(c => isFinite(c))))
	assert.ok(lines.some(l => nearVec(l.start, Gravity.gameToEditor(new Vec3(-5000, 0, 0))) && nearVec(l.end, Gravity.gameToEditor(new Vec3(5000, 0, 0)))))

	// Hidden gates and their segments are skipped
	g0.hidden = true
	viewer.updateGravityFlowLines(0.6)
	const visible = Gravity.buildGravityPathGuide(data.areaPoints.nodes, { isVisible: (i) => i != 0, sweepPhase: () => 0.5 })
	assert.equal(lines.length, boxLines + visible.reduce((sum, g) => sum + g.segments.length, 0))
	assert.equal(visible.filter(g => g.kind == "loft").length, 1)
})


test("gravity reset option: per AREA, shared by a whole chain, saved in the AREA padding", () =>
{
	const data = new KmpData()
	const box = data.areaPoints.addNode()
	Gravity.setAreaType(box, Gravity.GRAVITY_AREA_TYPE)
	assert.equal(box.padding, 0)
	assert.equal(Gravity.getGravityReset(box), 0)
	const a = addGate(data, new Vec3(0, 0, 0), { enemyIndex: 2 })
	const b = addGate(data, new Vec3(0, 0, 10000), { enemyIndex: 3 })
	const c = addGate(data, new Vec3(0, 0, 20000))
	const lone = addGate(data, new Vec3(50000, 0, 0))
	const nodes = data.areaPoints.nodes

	Gravity.setGravityReset(nodes, b, Gravity.GravityFlag.ResetOnExit)
	assert.deepEqual([a, b, c, lone].map(p => Gravity.getGravityReset(p)), [1, 1, 1, 0])
	assert.equal(Gravity.getGravityReset(box), 0)
	Gravity.setGravityReset(nodes, box, 1)
	assert.equal(box.padding, 1)

	// A chain resets on exit if any gate does (the game ORs the chain's flags)
	c.padding = 0
	assert.equal(Gravity.getGravityChainReset(nodes, 3), 1)

	const loaded = KmpData.convertToWorkingFormat(KmpData.load(data.convertToStorageFormat()))
	assert.deepEqual(loaded.areaPoints.nodes.map(p => p.padding), [1, 1, 1, 0, 0])

	// Panel
	a.selected = true
	const { viewer, controls, texts, isDirty } = makeViewer(data)
	viewer.refreshPanels()
	const reset = controls.get("Gravity Resets")
	assert.deepEqual(reset.values, [1])
	reset.onchange(0, 0)
	assert.deepEqual([a, b, c].map(p => Gravity.getGravityReset(p)), [0, 0, 0])
	assert.equal(isDirty(), true)
	assert.ok(texts.some(t => t.innerHTML.includes("whole chain")))
})


test("gravity camera option: bit 1 of the AREA padding, shared by a whole chain, independent of the reset bit", () =>
{
	const data = new KmpData()
	const box = data.areaPoints.addNode()
	Gravity.setAreaType(box, Gravity.GRAVITY_AREA_TYPE)
	assert.equal(Gravity.getGravityCamera(box), 0)
	const a = addGate(data, new Vec3(0, 0, 0), { enemyIndex: 2 })
	const b = addGate(data, new Vec3(0, 0, 10000))
	const lone = addGate(data, new Vec3(50000, 0, 0))
	const nodes = data.areaPoints.nodes

	Gravity.setGravityReset(nodes, box, 1)
	Gravity.setGravityCamera(nodes, box, Gravity.GravityFlag.CameraWorldUp)
	assert.equal(box.padding, 3)
	Gravity.setGravityReset(nodes, box, 0)
	assert.equal(box.padding, 2)

	Gravity.setGravityCamera(nodes, a, Gravity.GravityFlag.CameraWorldUp)
	assert.deepEqual([a, b, lone].map(p => Gravity.getGravityCamera(p)), [2, 2, 0])
	a.padding = 0
	assert.equal(Gravity.getGravityChainCamera(nodes, 1), 2)

	const loaded = KmpData.convertToWorkingFormat(KmpData.load(data.convertToStorageFormat()))
	assert.deepEqual(loaded.areaPoints.nodes.map(p => p.padding), [2, 0, 2, 0])

	// Panel
	box.selected = true
	const { viewer, controls, isDirty } = makeViewer(data)
	viewer.refreshPanels()
	const camera = controls.get("Camera")
	assert.deepEqual(camera.values, [2])
	camera.onchange(0, 0)
	assert.equal(box.padding, 0)
	assert.equal(isDirty(), true)
})


test("a gate rotated against the chain direction is turned around (like the game)", () =>
{
	const data = new KmpData()
	addGate(data, new Vec3(0, 0, 0), { enemyIndex: 1 })
	addGate(data, new Vec3(0, 0, 20000), { enemyIndex: 2, rotation: new Vec3(0, 180, 0) })
	addGate(data, new Vec3(0, 0, 40000))
	const nodes = data.areaPoints.nodes

	const raw = Gravity.getGravityGateFrame(nodes[1])
	assert.ok(raw.z.z < -0.99)
	const frames = Gravity.getGravityPathGateFrames(nodes)
	assert.ok(frames.get(1).z.z > 0.99)
	assert.ok(nearVec(frames.get(1).y, new Vec3(0, 1, 0), 1e-6))
	assert.ok(frames.get(0).z.z > 0.99)

	for (const [i, j, z] of [[0, 1, 10000], [1, 2, 30000]])
	{
		const hit = Gravity.getGravityPathSegmentHit(frames.get(i), frames.get(j), new Vec3(1000, 3000, z))
		assert.equal(hit.inside, true)
		assert.ok(nearVec(hit.up, new Vec3(0, 1, 0), 1e-6))
	}
})


test("entering a chain anywhere (not through a gate) is detected with the right up", () =>
{
	// Corkscrew: 5 gates along +Z rolled 0..180 degrees, plus a quarter loop
	const corkscrew = new KmpData()
	for (let k = 0; k < 5; k++)
		addGate(corkscrew, new Vec3(0, 0, 20000 * k), { enemyIndex: k < 4 ? k + 1 : 0xff, rotation: new Vec3(0, 0, 45 * k) })
	const R = 20000
	const loop = new KmpData()
	for (let k = 0; k < 4; k++)
	{
		const a = k * Math.PI / 6
		addGate(loop, new Vec3(0, R - R * Math.cos(a), R * Math.sin(a)), { enemyIndex: k < 3 ? k + 1 : 0xff, rotation: new Vec3(-30 * k, 0, 0) })
	}

	let seed = 12345
	const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
	for (const data of [corkscrew, loop])
	{
		const nodes = data.areaPoints.nodes
		const frames = Gravity.getGravityPathGateFrames(nodes)
		const segments = Gravity.getGravityPathSegments(nodes)
		for (let n = 0; n < 400; n++)
		{
			const [i, j] = segments[Math.floor(rand() * segments.length)]
			const t = 0.01 + 0.98 * rand()
			const f = Gravity.getGravityPathFrame(frames.get(i), frames.get(j), t)
			const pos = f.origin.add(f.x.scale((rand() * 2 - 1) * 0.98 * f.halfWidth)).add(f.y.scale((0.01 + 0.98 * rand()) * f.height))
			const hits = segments.map(([a, b]) => Gravity.getGravityPathSegmentHit(frames.get(a), frames.get(b), pos)).filter(h => h != null && h.inside)
			assert.ok(hits.length >= 1, "point inside the chain volume was not detected")
			assert.ok(hits.some(h => nearVec(h.up, f.y, 2e-3)), "wrong up for a point inside the chain")
		}
	}
})


test("rendering the first gate of a chain renders the whole chain and its volume", () =>
{
	const data = new KmpData()
	const a = addGate(data, new Vec3(0, 0, 0))
	const b = addGate(data, new Vec3(0, 0, 3000))
	const c = addGate(data, new Vec3(0, 0, 6000))
	const lone = addGate(data, new Vec3(5000, 0, 0))
	a.enemyIndex = 1
	b.enemyIndex = 2

	assert.deepEqual([...Gravity.getGravityPathRenderedGates(data.areaPoints.nodes)], [])

	b.isRendered = true
	assert.deepEqual([...Gravity.getGravityPathRenderedGates(data.areaPoints.nodes)], [1])

	b.isRendered = false
	a.isRendered = true
	assert.deepEqual([...Gravity.getGravityPathRenderedGates(data.areaPoints.nodes)].sort(), [0, 1, 2])

	const nodes = data.areaPoints.nodes
	assert.equal(Gravity.buildGravityPathVolume(nodes, new Set([0])).length, 0)
	const tris = Gravity.buildGravityPathVolume(nodes, new Set([0, 1, 2]))
	assert.equal(tris.length, 2 * 2 * 4 * Gravity.GRAVITY_PATH_SAMPLES)
})
