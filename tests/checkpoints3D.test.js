const assert = require("node:assert/strict")
const { test } = require("node:test")
const { KmpData } = require("../src/util/kmpData.js")
const { Vec3 } = require("../src/math/vec3.js")
const Gravity = require("../src/util/gravityField.js")
const { ViewerCheckpoints } = require("../src/viewer/viewerCheckpoints.js")


// Three linked checkpoints; editor space is (x, -z, -y) of game space
function makeTrack({ music = false, is3D = false } = {})
{
	const data = new KmpData()
	let last = null
	for (let i = 0; i < 3; i++)
	{
		const p = data.checkpointPoints.addNode()
		p.pos = [new Vec3(i * 1000, -500, -(100 + i)), new Vec3(i * 1000, 500, -(200.5 + i))]
		p.type = (i == 0 ? 0 : 0xff)
		p.rrMusic = (music && i == 1 ? 5 : 0)
		p.up3D = new Vec3(0.25 * i, 1, -0.5)
		p.heightAbove = 3000 + i
		p.heightBelow = (i == 2 ? 0 : 1000.5)
		if (last != null)
			data.checkpointPoints.linkNodes(last, p)
		last = p
	}
	data.checkpointPoints.nodes[0].firstInPath = true
	data.checkpoints3D = is3D
	return data
}


function u16(bytes, at) { return (bytes[at] << 8) | bytes[at + 1] }
function ascii(bytes, at) { return String.fromCharCode(...bytes.slice(at, at + 4)) }

// Start of a section (by index in the KMP section order) in the written file
function sectionStart(bytes, index)
{
	const headerLen = u16(bytes, 0xa)
	const at = 0x10 + index * 4
	return headerLen + ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3])
}

const CKPT = 5
const CKPH = 6


function roundTrip(data)
{
	const bytes = data.convertToStorageFormat()
	const loaded = KmpData.convertToWorkingFormat(KmpData.load(bytes))
	return { bytes, loaded }
}


for (const music of [false, true])
	test(`3D checkpoints round-trip losslessly (${music ? "with" : "without"} music bytes)`, () =>
	{
		const source = makeTrack({ music, is3D: true })
		const { bytes, loaded } = roundTrip(source)

		// Layout: flag 0x5252, entries, music bytes, padding to 4, CK3D block, then CKPH
		const ckpt = sectionStart(bytes, CKPT)
		assert.equal(ascii(bytes, ckpt), "CKPT")
		assert.equal(u16(bytes, ckpt + 4), 3)
		assert.equal(u16(bytes, ckpt + 6), 0x5252)
		const music0 = ckpt + 8 + 3 * 0x14
		assert.deepEqual(bytes.slice(music0, music0 + 3), music ? [0, 5, 0] : [0, 0, 0])
		const block = ckpt + Math.ceil((8 + 3 * 0x14 + 3) / 4) * 4
		assert.deepEqual(bytes.slice(music0 + 3, block), [0])
		assert.equal(ascii(bytes, block), "CK3D")
		assert.equal(u16(bytes, block + 4), 1)
		assert.equal(u16(bytes, block + 6), 3)
		assert.equal(sectionStart(bytes, CKPH), block + 8 + 3 * 0x1c)
		assert.equal(ascii(bytes, sectionStart(bytes, CKPH)), "CKPH")

		assert.equal(loaded.checkpoints3D, true)
		for (let i = 0; i < 3; i++)
		{
			const a = source.checkpointPoints.nodes[i]
			const b = loaded.checkpointPoints.nodes[i]
			for (let which = 0; which < 2; which++)
				assert.deepEqual(b.pos[which].asArray(), a.pos[which].asArray())
			assert.deepEqual(b.up3D.asArray(), a.up3D.asArray())
			assert.equal(b.heightAbove, a.heightAbove)
			assert.equal(b.heightBelow, a.heightBelow)
			assert.equal(b.rrMusic, a.rrMusic)
		}

		// Saving the loaded track (and an undo clone of it) gives the same bytes
		assert.deepEqual(loaded.convertToStorageFormat(), bytes)
		assert.deepEqual(loaded.clone().convertToStorageFormat(), bytes)
	})


for (const music of [false, true])
	test(`3D checkpoints off writes no CK3D block (${music ? "with" : "without"} music bytes)`, () =>
	{
		const bytes = makeTrack({ music, is3D: false }).convertToStorageFormat()
		const ckpt = sectionStart(bytes, CKPT)
		assert.equal(u16(bytes, ckpt + 6), music ? 0x5252 : 0)
		const end = ckpt + 8 + 3 * 0x14 + (music ? 4 : 0)
		assert.equal(sectionStart(bytes, CKPH), end)
		assert.equal(ascii(bytes, end), "CKPH")

		// A 3D track saved with 3D turned off is the same file as a track that never had 3D data
		const loaded = KmpData.convertToWorkingFormat(KmpData.load(makeTrack({ music, is3D: true }).convertToStorageFormat()))
		loaded.checkpoints3D = false
		for (const p of loaded.checkpointPoints.nodes)
			p.pos.forEach(v => v.z = 0)
		const plain = makeTrack({ music, is3D: false })
		for (const p of plain.checkpointPoints.nodes)
			p.pos.forEach(v => v.z = 0)
		assert.deepEqual(loaded.convertToStorageFormat(), plain.convertToStorageFormat())
		assert.deepEqual(plain.convertToStorageFormat(), bytes)
	})


test("an invalid CK3D block is ignored, music bytes still load", () =>
{
	const bytes = makeTrack({ music: true, is3D: true }).convertToStorageFormat()
	const block = sectionStart(bytes, CKPT) + 8 + 3 * 0x14 + 4

	for (const [offset, value] of [[0, 0x41], [5, 2], [7, 4]])  // magic, version, count
	{
		const broken = bytes.slice()
		broken[block + offset] = value
		const loaded = KmpData.convertToWorkingFormat(KmpData.load(broken))
		assert.equal(loaded.checkpoints3D, false)
		assert.equal(loaded.checkpointPoints.nodes[1].rrMusic, 5)
		assert.equal(loaded.checkpointPoints.nodes[1].up3D, null)
	}
})


test("a CK3D block cut short by the next section is ignored, like the game does", () =>
{
	const bytes = makeTrack({ music: true, is3D: true }).convertToStorageFormat()
	const ckph = sectionStart(bytes, CKPH)

	// Drop the block's last float so CKPH starts right where heightBelow would be, then fix up the offsets
	const cut = ckph - 4
	const broken = bytes.slice(0, cut).concat(bytes.slice(ckph))
	const headerLen = u16(broken, 0xa)
	const setU32 = (at, v) => { broken[at] = (v >>> 24) & 0xff; broken[at + 1] = (v >>> 16) & 0xff; broken[at + 2] = (v >>> 8) & 0xff; broken[at + 3] = v & 0xff }
	const getU32 = (at) => ((broken[at] << 24) | (broken[at + 1] << 16) | (broken[at + 2] << 8) | broken[at + 3]) >>> 0
	setU32(4, getU32(4) - 4)
	for (let i = 0; i < 15; i++)
		if (getU32(0x10 + i * 4) + headerLen > cut)
			setU32(0x10 + i * 4, getU32(0x10 + i * 4) - 4)
	assert.equal(ascii(broken, sectionStart(broken, CKPH)), "CKPH")

	const loaded = KmpData.convertToWorkingFormat(KmpData.load(broken))
	assert.equal(loaded.checkpoints3D, false)
	assert.equal(loaded.checkpointPoints.nodes[1].rrMusic, 5)
})


test("gravity field up: (0, 1, 0) in a parallel field, away from a point attractor, null outside", () =>
{
	const area = (fields) => Object.assign({
		pos: new Vec3(0, 0, 0), rotation: new Vec3(0, 0, 0), scale: new Vec3(1, 1, 1), shape: 0,
		type: Gravity.GRAVITY_AREA_TYPE, priority: 0, setting1: 0, setting2: 0, cameraIndex: 0xff, routeIndex: 0, enemyIndex: 0,
	}, fields)

	const parallel = [area({})]
	assert.deepEqual(Gravity.getGravityUpAt(parallel, new Vec3(0, 3000, 0)).asArray().map(x => Math.round(x) + 0), [0, 1, 0])
	assert.equal(Gravity.getGravityUpAt(parallel, new Vec3(0, -100, 0)), null)
	assert.equal(Gravity.getGravityUpAt(parallel, new Vec3(6000, 3000, 0)), null)

	// Sphere attracting to its center (0, 5000, 0): up points away from the center
	const sphere = [area({ routeIndex: Gravity.GravityMode.PointAttract, enemyIndex: Gravity.GravityVolume.Sphere })]
	assert.deepEqual(Gravity.getGravityUpAt(sphere, new Vec3(0, 8000, 0)).asArray().map(x => Math.round(x) + 0), [0, 1, 0])
	assert.deepEqual(Gravity.getGravityUpAt(sphere, new Vec3(0, 2000, 0)).asArray().map(x => Math.round(x) + 0), [0, -1, 0])
	assert.deepEqual(Gravity.getGravityUpAt(sphere, new Vec3(3000, 5000, 0)).asArray().map(x => Math.round(x) + 0), [1, 0, 0])

	// Higher priority wins
	const both = [area({}), area({ priority: 1, routeIndex: Gravity.GravityMode.PointAttract, enemyIndex: Gravity.GravityVolume.Sphere })]
	assert.deepEqual(Gravity.getGravityUpAt(both, new Vec3(0, 2000, 0)).asArray().map(x => Math.round(x) + 0), [0, -1, 0])
})


test("turning 3D checkpoints on initialises heights from collision and up from gravity", () =>
{
	const data = makeTrack({ is3D: false })
	for (const p of data.checkpointPoints.nodes)
	{
		p.up3D = null
		p.heightAbove = 3000
		p.heightBelow = 1000
		p.selected = [false, false]
	}

	// Collision: a floor at game Y 250 (editor z -250) for x < 1500, nothing beyond
	const collision = {
		bboxMin: new Vec3(-10000, -10000, -5000),
		raycast(origin, dir)
		{
			assert.deepEqual(dir.asArray(), [0, 0, 1])
			assert.ok(origin.z < -5000)
			return origin.x < 1500 ? { position: new Vec3(origin.x, origin.y, -250) } : null
		},
	}
	const panel = { addText() {}, addSpacer() {}, addButton() {}, addGroup() { return {} }, addCheckbox() {}, addSelectionNumericInput() {}, addSelectionDropdown() {} }
	const viewer = Object.create(ViewerCheckpoints.prototype)
	Object.assign(viewer, {
		window: { addPanel: () => panel, setNotSaved() {}, setUndoPoint() {} },
		viewer: { cfg: { enableRrFeatures: true }, collision },
		data,
		zTop: -777,
	})
	viewer.refresh = () => {}

	viewer.setCheckpoints3D(true)
	assert.equal(data.checkpoints3D, true)
	const nodes = data.checkpointPoints.nodes
	assert.deepEqual(nodes.map(p => p.pos.map(v => v.z)), [[-250, -250], [-250, -250], [-777, -777]])
	for (const p of nodes)
	{
		assert.deepEqual(p.up3D.asArray(), [0, 1, 0])
		assert.equal(p.heightAbove, 3000)
		assert.equal(p.heightBelow, 1000)
	}

	// Turning it off and on again keeps the 3D heights
	viewer.setCheckpoints3D(false)
	nodes.forEach(p => p.pos.forEach(v => v.z = -777))
	viewer.setCheckpoints3D(true)
	assert.deepEqual(nodes.map(p => p.pos.map(v => v.z)), [[-250, -250], [-250, -250], [-777, -777]])

	const bytes = data.convertToStorageFormat()
	const block = sectionStart(bytes, CKPT) + 8 + 3 * 0x14 + 4
	assert.equal(ascii(bytes, block), "CK3D")
})


test("non-finite CK3D floats keep their exact bytes through load, undo clone and save", () =>
{
	const bytes = makeTrack({ is3D: true }).convertToStorageFormat()
	const block = sectionStart(bytes, CKPT) + Math.ceil((8 + 3 * 0x14 + 3) / 4) * 4 + 8
	const put = (at, words) => { broken[at] = words[0]; broken[at + 1] = words[1]; broken[at + 2] = words[2]; broken[at + 3] = words[3] }
	const broken = bytes.slice()
	put(block + 0, [0x7f, 0x80, 0x00, 0x00])        // checkpoint 0 leftY = +inf
	put(block + 8, [0x7f, 0xc1, 0x23, 0x45])        // checkpoint 0 up.x = NaN with a payload
	put(block + 0x1c + 20, [0xff, 0x80, 0x00, 0x00]) // checkpoint 1 heightAbove = -inf

	const loaded = KmpData.convertToWorkingFormat(KmpData.load(broken))
	assert.equal(loaded.checkpointPoints.nodes[0].pos[0].z, 0)  // the game puts it at 0 too
	assert.deepEqual(loaded.clone().convertToStorageFormat(), broken)

	// Once edited, the field is written as a normal float again
	loaded.checkpointPoints.nodes[0].pos[0].z = -50
	const edited = loaded.convertToStorageFormat()
	assert.deepEqual(edited.slice(block, block + 4), [0x42, 0x48, 0x00, 0x00])  // 50.0
	assert.deepEqual(edited.slice(block + 8, block + 12), [0x7f, 0xc1, 0x23, 0x45])
})


test("links the game's side test can't follow are reported, ordinary ones aren't", () =>
{
	const Checkpoint3D = require("../src/util/checkpoint3D.js")
	// Editor space is (x, -z, -y) of game space; build gates in game space and convert
	const toEditor = (v) => Gravity.gameToEditor(v)
	const makePath = (gates) =>
	{
		const data = new KmpData()
		let last = null
		for (const g of gates)
		{
			const p = data.checkpointPoints.addNode()
			p.pos = [toEditor(g.left), toEditor(g.right)]
			p.up3D = g.up
			if (last != null)
				data.checkpointPoints.linkNodes(last, p)
			last = p
		}
		return data.checkpointPoints.nodes
	}

	// A vertical loop with 16 checkpoints: fine
	const loop = []
	for (let k = 0; k <= 16; k++)
	{
		const th = 2 * Math.PI * k / 16
		const pos = new Vec3(0, 1000 - 1000 * Math.cos(th), 1000 * Math.sin(th))
		const up = new Vec3(0, 1000, 0).sub(pos).normalize()
		loop.push({ left: pos.add(new Vec3(300, 0, 0)), right: pos.add(new Vec3(-300, 0, 0)), up })
	}
	assert.equal(Checkpoint3D.findBadLinks(makePath(loop)).length, 0)

	// One link that rolls 120 degrees and gets 20 times wider: reported
	const c = Math.cos(2 * Math.PI / 3), s = Math.sin(2 * Math.PI / 3)
	const right = new Vec3(c, s, 0)
	const twisted = makePath([
		{ left: new Vec3(100, 0, 0), right: new Vec3(-100, 0, 0), up: new Vec3(0, 1, 0) },
		{ left: right.scale(2000).add(new Vec3(0, 0, 1000)), right: right.scale(-2000).add(new Vec3(0, 0, 1000)), up: new Vec3(-s, c, 0) },
	])
	assert.equal(Checkpoint3D.findBadLinks(twisted).length, 1)
})


test("the bad-link warning row updates in place, and forward-only raycasts skip triangles behind the ray", () =>
{
	const { CollisionMesh } = require("../src/util/collisionMesh.js")
	const mesh = new CollisionMesh()
	// Two floors facing the ray from either side of the origin, at z = -100 (behind) and z = 500 (ahead)
	for (const z of [-100, 500])
	{
		mesh.addTri(new Vec3(-1000, -1000, z), new Vec3(1000, -1000, z), new Vec3(0, 1000, z))
		mesh.addTri(new Vec3(-1000, -1000, z), new Vec3(0, 1000, z), new Vec3(1000, -1000, z))
	}
	const dir = new Vec3(0, 0, 1)
	assert.equal(mesh.raycast(new Vec3(0, 0, 0), dir).position.z, 100)  // the mirrored hit, pre-existing behaviour
	assert.equal(mesh.raycast(new Vec3(0, 0, 0), dir, undefined, true).position.z, 500)

	const data = new KmpData()
	const a = data.checkpointPoints.addNode()
	const b = data.checkpointPoints.addNode()
	a.pos = [Gravity.gameToEditor(new Vec3(100, 0, 0)), Gravity.gameToEditor(new Vec3(-100, 0, 0))]
	a.up3D = new Vec3(0, 1, 0)
	const c = Math.cos(2 * Math.PI / 3), s = Math.sin(2 * Math.PI / 3)
	b.pos = [Gravity.gameToEditor(new Vec3(2000 * c, 2000 * s, 1000)), Gravity.gameToEditor(new Vec3(-2000 * c, -2000 * s, 1000))]
	b.up3D = new Vec3(-s, c, 0)
	data.checkpointPoints.linkNodes(a, b)
	data.refreshIndices(false)
	const viewer = { linkWarning: { innerHTML: "" }, data, viewer: { cfg: { isBattleTrack: false } } }
	ViewerCheckpoints.prototype.updateLinkWarning.call(viewer)
	assert.match(viewer.linkWarning.innerHTML, /checkpoints 0 \u2192 1/)
	b.up3D = new Vec3(0, 1, 0)
	b.pos = [Gravity.gameToEditor(new Vec3(100, 0, 1000)), Gravity.gameToEditor(new Vec3(-100, 0, 1000))]
	ViewerCheckpoints.prototype.updateLinkWarning.call(viewer)
	assert.equal(viewer.linkWarning.innerHTML, "")
})


test("a height edited away from a loaded inf and back to 0 is written as 0", () =>
{
	const bytes = makeTrack({ is3D: true }).convertToStorageFormat()
	const block = sectionStart(bytes, CKPT) + Math.ceil((8 + 3 * 0x14 + 3) / 4) * 4 + 8
	const broken = bytes.slice()
	broken.splice(block, 4, 0x7f, 0x80, 0x00, 0x00)  // checkpoint 0 leftY = +inf
	const loaded = KmpData.convertToWorkingFormat(KmpData.load(broken))
	const undo = loaded.clone()

	const point = loaded.checkpointPoints.nodes[0]
	point.pos[0].z = -100
	ViewerCheckpoints.prototype.forgetRawHeight(point, 0)
	point.pos[0].z = 0
	const word = loaded.convertToStorageFormat().slice(block, block + 4)
	assert.deepEqual([word[0] & 0x7f, word[1], word[2], word[3]], [0, 0, 0, 0])  // +-0.0, not +inf
	assert.deepEqual(undo.convertToStorageFormat(), broken)  // the undo snapshot keeps the original word
})


test("two-sided raycasts also hit triangles from behind (ceiling roads face down)", () =>
{
	const { CollisionMesh } = require("../src/util/collisionMesh.js")
	const mesh = new CollisionMesh()
	// One triangle at z = 500, wound so it faces the ray only from one side
	mesh.addTri(new Vec3(-1000, -1000, 500), new Vec3(1000, -1000, 500), new Vec3(0, 1000, 500))
	const down = new Vec3(0, 0, 1), up = new Vec3(0, 0, -1)
	const front = mesh.raycast(new Vec3(0, 0, 0), down) ? down : up
	const back = (front === down ? up : down)
	const origin = (d) => (d === down ? new Vec3(0, 0, 0) : new Vec3(0, 0, 1000))
	assert.equal(mesh.raycast(origin(back), back), null)
	assert.equal(mesh.raycast(origin(back), back, undefined, true, true).position.z, 500)
	assert.equal(mesh.raycast(origin(front), front, undefined, true, true).position.z, 500)
})


test("the link warning follows the game's ratio rules (same-side distances push the ratio out of range)", () =>
{
	const Checkpoint3D = require("../src/util/checkpoint3D.js")
	const data = new KmpData()
	// First gate's up leans almost along the road, the second is upside down: on the centre line
	// 0 < d0 < d1, the game forces the ratio to 2 and uses the second gate's up, and the walls fail
	const make = (left, right, up) => { const p = data.checkpointPoints.addNode(); p.pos = [Gravity.gameToEditor(left), Gravity.gameToEditor(right)]; p.up3D = up; return p }
	const a = make(new Vec3(500, 0, 0), new Vec3(-500, 0, 0), new Vec3(0, 0.05, 1).normalize())
	const b = make(new Vec3(-500, 0, 10000), new Vec3(500, 0, 10000), new Vec3(0, -1, 0))
	const c = make(new Vec3(-500, 0, 0), new Vec3(500, 0, 0), new Vec3(0, -1, 0))
	data.checkpointPoints.linkNodes(a, b)
	data.checkpointPoints.linkNodes(b, c)
	assert.ok(Checkpoint3D.findBadLinks([a, b, c]).some(([x, y]) => x === a && y === b))
})


test("checkpoint gravity sampling uses the game's bounds: a point on a face counts, one just outside doesn't", () =>
{
	const area = (fields) => Object.assign({
		pos: new Vec3(0, 0, 0), rotation: new Vec3(0, 0, 0), scale: new Vec3(1, 1, 1), shape: 0,
		type: Gravity.GRAVITY_AREA_TYPE, priority: 0, setting1: 0, setting2: 0, cameraIndex: 0xff, routeIndex: 0, enemyIndex: 0,
	}, fields)
	// Axis-attract box at the origin: on its +X face, up points away from the Y axis (+X)
	const box = [area({ routeIndex: Gravity.GravityMode.AxisAttract, enemyIndex: Gravity.GravityVolume.Box })]
	const onFace = Gravity.getGravityUpAt(box, new Vec3(5000, 5000, -4999))
	assert.ok(onFace != null)
	assert.ok(onFace.x > 0.7)
	assert.equal(Gravity.getGravityUpAt(box, new Vec3(5000.5, 5000, 0)), null)
})
