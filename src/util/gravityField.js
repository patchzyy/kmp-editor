// Gravity Field AREA (type 71 / 0x47) helpers. Type 11 is already used by other tracks,
// keep in sync with Gravity::AREA_TYPE in rr-pulsar (scripts/check_area_types.py checks for collisions).
//
// Field layout (shared with the Pulsar game-side implementation):
//   shape      : native KMP shape, kept at 0 (box) or 1 (cylinder) for vanilla compatibility
//   enemyIndex : gravity volume shape (0 box, 1 cylinder, 2 sphere/ellipsoid, 0xff = use native shape),
//                or for path gates (mode 5) the AREA index of the next gate in the chain (0xff = end of chain)
//   routeIndex : field mode (0/0xff parallel, 1 point attract, 2 point repel, 3 axis attract, 4 axis repel, 5 path)
//   setting1   : strength x1000 (1300 = normal MKW gravity, 0 = normal)
//   setting2   : transition frames when entering the zone (0 = default 10)
//   priority   : higher priority wins when zones overlap
//   cameraIndex: unused, kept at 0xff
//   padding    : (0x2e) flags (chains share one value per flag):
//                bit 0 = gravity resets when leaving the volume even while airborne
//                        (default 0: airborne karts keep the field until they land)
//                bit 1 = the camera stays world Y up (default 0: the camera follows the gravity)
//
// Volumes in AREA local space (sx, sy, sz = AREA scale):
//   box      : |x| <= 5000 sx, 0 <= y <= 10000 sy, |z| <= 5000 sz
//   cylinder : (x / 5000 sx)^2 + (z / 5000 sz)^2 <= 1, 0 <= y <= 10000 sy
//   sphere   : ellipsoid centered at (0, 5000 sy, 0) with radii 5000 (sx, sy, sz)
// Field center (point modes) = local (0, 5000 sy, 0); axis (axis modes) = local Y line through the origin.
//
// Path mode (5): every AREA is a gate, the rectangle |x| <= 5000 sx, 0 <= y <= 10000 sy, z = 0 (sz is ignored).
// Its local +Z points toward the next gate and its local +Y is "up". Between linked gates i -> j the frame is
// interpolated (origin along a Hermite curve with the gates' forward axes as tangents, rotation nlerp,
// size/strength lerp); see getGravityPathSegmentHit for containment.
// A segment uses gate i's priority and transition frames. All gates reachable through links form one zone.
// Gates facing against the chain (previous -> next gate) are turned 180 degrees about their local Y,
// like the game does, see getGravityPathGateFrames.

const { Vec3 } = require("../math/vec3.js")
const { Mat4 } = require("../math/mat4.js")


const GRAVITY_AREA_TYPE = 71

const GRAVITY_RADIUS = 5000
const GRAVITY_HEIGHT = 10000

const GravityVolume = { Box: 0, Cylinder: 1, Sphere: 2, Native: 0xff }
const GravityMode = { Parallel: 0, PointAttract: 1, PointRepel: 2, AxisAttract: 3, AxisRepel: 4, Path: 5 }

const GRAVITY_PATH_END = 0xff
const GRAVITY_PATH_BISECT_ITERATIONS = 14

const GRAVITY_NORMAL_STRENGTH = 1300
const GRAVITY_DEFAULT_TRANSITION_FRAMES = 10

const GravityFlag = { ResetOnExit: 0x1, CameraWorldUp: 0x2 }

const gravityVolumeOptions =
[
	{ str: "Box", value: GravityVolume.Box },
	{ str: "Cylinder", value: GravityVolume.Cylinder },
	{ str: "Sphere", value: GravityVolume.Sphere },
]

const gravityModeOptions =
[
	{ str: "Parallel (local -Y)", value: GravityMode.Parallel },
	{ str: "Point attract (planet)", value: GravityMode.PointAttract },
	{ str: "Point repel (inside sphere)", value: GravityMode.PointRepel },
	{ str: "Axis attract (outside tube)", value: GravityMode.AxisAttract },
	{ str: "Axis repel (inside tube / loop)", value: GravityMode.AxisRepel },
	{ str: "Path (gate chain)", value: GravityMode.Path },
]

const gravityResetOptions =
[
	{ str: "On landing", value: 0 },
	{ str: "On leaving the volume", value: GravityFlag.ResetOnExit },
]

const gravityResetHelp =
[
	"Airborne karts keep this gravity until they land, even outside the volume (jumps feel like jumps off normal road).",
	"Gravity resets as soon as a kart leaves the volume, even in the air.",
]

const gravityCameraOptions =
[
	{ str: "Follow gravity", value: 0 },
	{ str: "Stay upright (world Y up)", value: GravityFlag.CameraWorldUp },
]

const gravityCameraHelp =
[
	"The camera turns with the gravity, so the road ahead always looks level (walls, ceilings, loops).",
	"The camera keeps world Y up the whole time, even while the kart drives on a wall or ceiling.",
]

const gravityModeHelp =
[
	"Gravity pulls along the AREA's local -Y, from the top of the volume to its bottom. Rotate the AREA to aim it.",
	"Gravity pulls toward the volume center. Drive on the outside of a planet.",
	"Gravity pushes away from the volume center. Drive on the inside of a sphere.",
	"Gravity pulls toward the AREA's local Y axis. Drive on the outside of a tube.",
	"Gravity pushes away from the AREA's local Y axis. Drive on the inside of a tube / loop-the-loop.",
	"Each AREA is a gate (its local XY cross-section); local -Y is down and local +Z points to the Next Gate. Between linked gates gravity twists smoothly, so chains of gates make corkscrews and loops.",
]


function isGravityArea(point)
{
	return Number(point.type) === GRAVITY_AREA_TYPE
}


// Effective volume shape: 0 box, 1 cylinder, 2 sphere.
function getGravityVolume(point)
{
	// Path gates use enemyIndex as the next gate link; their AREA is drawn as a box
	if (isGravityPathGate(point))
		return GravityVolume.Box

	const volume = Number(point.enemyIndex)
	if (volume === GravityVolume.Box || volume === GravityVolume.Cylinder || volume === GravityVolume.Sphere)
		return volume

	return (Number(point.shape) === 1 ? GravityVolume.Cylinder : GravityVolume.Box)
}


// Value to show in the "Volume Shape" dropdown.
function getGravityVolumeSelection(point)
{
	return getGravityVolume(point)
}


function setGravityVolume(point, volume)
{
	// Path gates have no volume shape (enemyIndex is their next gate link)
	if (isGravityPathGate(point))
		return

	volume = Number(volume)
	point.enemyIndex = volume
	// Keep KMP's native shape field valid (0/1) for vanilla compatibility.
	point.shape = (volume === GravityVolume.Box ? 0 : 1)
}


// Effective field mode: 0..5 (0xff and unknown values behave like parallel).
function getGravityMode(point)
{
	const mode = Number(point.routeIndex)
	if (mode >= GravityMode.Parallel && mode <= GravityMode.Path)
		return mode

	return GravityMode.Parallel
}


function isGravityPathGate(point)
{
	return isGravityArea(point) && Number(point.routeIndex) === GravityMode.Path
}


// Change the field mode; entering/leaving path mode resets enemyIndex (next gate link <-> volume shape).
function setGravityMode(point, mode)
{
	mode = Number(mode)
	const wasPath = isGravityPathGate(point)
	point.routeIndex = mode

	if (mode === GravityMode.Path && !wasPath)
	{
		point.enemyIndex = GRAVITY_PATH_END
		point.shape = 0
	}
	else if (mode !== GravityMode.Path && wasPath)
		setGravityVolume(point, GravityVolume.Box)
}


// Value to show in the "Field Mode" dropdown (0xff shows as parallel, other unknown values show as blank).
function getGravityModeSelection(point)
{
	const mode = Number(point.routeIndex)
	if (mode === 0xff)
		return GravityMode.Parallel

	return mode
}


function getGravityStrength(point)
{
	const strength = Number(point.setting1)
	return (strength === 0 || !isFinite(strength) ? GRAVITY_NORMAL_STRENGTH : strength)
}


function getGravityStrengthPercent(point)
{
	return getGravityStrength(point) / GRAVITY_NORMAL_STRENGTH * 100
}


function getGravityTransitionFrames(point)
{
	const frames = Number(point.setting2)
	return (frames === 0 || !isFinite(frames) ? GRAVITY_DEFAULT_TRANSITION_FRAMES : frames)
}


// Value of one flag bit (GravityFlag) of a gravity AREA (0 if clear)
function getGravityFlag(point, flag)
{
	return (Number(point.padding) || 0) & flag
}


// Sets one flag bit; a path chain is one field, so every gate of the chain gets the value.
function setGravityFlag(points, point, flag, value)
{
	const apply = (p) => { p.padding = ((Number(p.padding) || 0) & ~flag & 0xffff) | (Number(value) ? flag : 0) }
	const index = points.indexOf(point)
	if (index >= 0 && isGravityPathGate(point))
	{
		const chain = getGravityPathChains(points).find(c => c.includes(index))
		for (const i of chain || [index])
			apply(points[i])
	}
	else
		apply(point)
}


// Effective flag of a gate: set for the chain if any of its gates has it (like the game).
function getGravityChainFlag(points, index, flag)
{
	const chain = getGravityPathChains(points).find(c => c.includes(index))
	return ((chain || [index]).some(i => getGravityFlag(points[i], flag)) ? flag : 0)
}


// When the gravity resets for airborne karts: 0 on landing, GravityFlag.ResetOnExit on leaving the volume.
function getGravityReset(point)
{
	return getGravityFlag(point, GravityFlag.ResetOnExit)
}


function setGravityReset(points, point, reset)
{
	setGravityFlag(points, point, GravityFlag.ResetOnExit, reset)
}


function getGravityChainReset(points, index)
{
	return getGravityChainFlag(points, index, GravityFlag.ResetOnExit)
}


// Camera behaviour: 0 follows the gravity, GravityFlag.CameraWorldUp keeps world Y up.
function getGravityCamera(point)
{
	return getGravityFlag(point, GravityFlag.CameraWorldUp)
}


function setGravityCamera(points, point, camera)
{
	setGravityFlag(points, point, GravityFlag.CameraWorldUp, camera)
}


function getGravityChainCamera(points, index)
{
	return getGravityChainFlag(points, index, GravityFlag.CameraWorldUp)
}


// Initialize a point that was just switched to the Gravity Field type.
function applyGravityDefaults(point)
{
	point.type = GRAVITY_AREA_TYPE
	point.routeIndex = GravityMode.Parallel
	setGravityVolume(point, Number(point.shape) === 1 ? GravityVolume.Cylinder : GravityVolume.Box)
	point.setting1 = GRAVITY_NORMAL_STRENGTH
	point.setting2 = GRAVITY_DEFAULT_TRANSITION_FRAMES
	point.cameraIndex = 0xff
	point.padding = 0
}


// Clear gravity-specific fields when a point stops being a Gravity Field,
// so the mode/volume bytes are not misread as a route or enemy point index.
function clearGravityFields(point)
{
	point.routeIndex = 0xff
	point.enemyIndex = 0xff
	point.padding = 0
}


// Set a point's AREA type, handling gravity defaults on transitions.
function setAreaType(point, type)
{
	type = Number(type)
	const wasGravity = isGravityArea(point)

	if (type === GRAVITY_AREA_TYPE)
	{
		if (!wasGravity)
			applyGravityDefaults(point)
	}
	else if (wasGravity)
		clearGravityFields(point)

	point.type = type
}


// Native shape change on a gravity area keeps the volume shape in sync.
function setAreaShape(point, shape)
{
	shape = Number(shape)
	if (isGravityPathGate(point))
		point.shape = 0
	else if (isGravityArea(point))
		setGravityVolume(point, shape === 1 ? GravityVolume.Cylinder : GravityVolume.Box)
	else
		point.shape = shape
}


// Is a point given in AREA local space (game units, y up) inside the gravity volume?
// strict: the game's bounds, for anything that has to agree with the game. It only allows for the
// rounding of the editor's own axes (the guides get a looser tolerance).
function isInsideGravityVolume(point, local, strict = false)
{
	const rx = GRAVITY_RADIUS * Math.abs(point.scale.x)
	const ry = GRAVITY_RADIUS * Math.abs(point.scale.y)
	const rz = GRAVITY_RADIUS * Math.abs(point.scale.z)
	const height = GRAVITY_HEIGHT * Math.abs(point.scale.y)
	const eps = (strict ? 1e-9 : 1e-6)

	switch (getGravityVolume(point))
	{
		case GravityVolume.Box:
			return Math.abs(local.x) <= rx * (1 + eps) && local.y >= -eps * height && local.y <= height * (1 + eps) && Math.abs(local.z) <= rz * (1 + eps)

		case GravityVolume.Cylinder:
			return (local.x / rx) ** 2 + (local.z / rz) ** 2 <= 1 + eps && local.y >= -eps * height && local.y <= height * (1 + eps)

		case GravityVolume.Sphere:
			return (local.x / rx) ** 2 + ((local.y - ry) / ry) ** 2 + (local.z / rz) ** 2 <= 1 + eps
	}

	return false
}


// Gravity direction (unit vector, AREA local space) at a local point, or null if undefined (on the center/axis).
function getGravityDirection(point, local)
{
	// The game puts the centre half a height up using |scale.y|, its axes carry no scale sign
	const center = new Vec3(0, GRAVITY_RADIUS * Math.abs(point.scale.y), 0)

	switch (getGravityMode(point))
	{
		case GravityMode.Parallel:
		case GravityMode.Path:
			return new Vec3(0, -1, 0)

		case GravityMode.PointAttract:
		case GravityMode.PointRepel:
		{
			let d = center.sub(local)
			if (d.magn() < 1e-6)
				return null
			d = d.normalize()
			return (getGravityMode(point) === GravityMode.PointAttract ? d : d.neg())
		}

		case GravityMode.AxisAttract:
		case GravityMode.AxisRepel:
		{
			let d = new Vec3(-local.x, 0, -local.z)
			if (d.magn() < 1e-6)
				return null
			d = d.normalize()
			return (getGravityMode(point) === GravityMode.AxisAttract ? d : d.neg())
		}
	}

	return null
}


// Gravity guide geometry. Everything is returned as line segments [a, b] in *unscaled* local
// space (game units for scale = 1, y up, origin at the AREA position); the AREA matrix applies
// scale and rotation. Point/axis fields are defined in scaled space, and scaling maps lines
// through the center/axis onto lines through the center/axis, so the guides stay exact.

const GUIDE_CIRCLE_SEGMENTS = 48


// Closed ring in a plane: center + cos(a) * u + sin(a) * v
function addRing(segments, center, u, v, count = GUIDE_CIRCLE_SEGMENTS)
{
	let prev = center.add(u)
	for (let i = 1; i <= count; i++)
	{
		const a = 2 * Math.PI * i / count
		const p = center.add(u.scale(Math.cos(a))).add(v.scale(Math.sin(a)))
		segments.push([prev, p])
		prev = p
	}
}


// Outline of the gravity volume (box edges, cylinder caps + sides, ellipsoid great circles)
function buildGravityVolumeOutline(point)
{
	const R = GRAVITY_RADIUS
	const H = GRAVITY_HEIGHT
	const segments = []

	// Path gate: just the gate rectangle (local XY cross-section through the origin)
	if (isGravityPathGate(point))
	{
		const c = (x, y) => new Vec3(x * R, y * H, 0)
		segments.push([c(-1, 0), c(1, 0)], [c(1, 0), c(1, 1)], [c(1, 1), c(-1, 1)], [c(-1, 1), c(-1, 0)])
		return segments
	}

	switch (getGravityVolume(point))
	{
		case GravityVolume.Box:
		{
			const corner = (x, y, z) => new Vec3(x * R, y * H, z * R)
			const square = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
			for (let i = 0; i < 4; i++)
			{
				const [x0, z0] = square[i]
				const [x1, z1] = square[(i + 1) % 4]
				segments.push([corner(x0, 0, z0), corner(x1, 0, z1)])
				segments.push([corner(x0, 1, z0), corner(x1, 1, z1)])
				segments.push([corner(x0, 0, z0), corner(x0, 1, z0)])
			}
			break
		}

		case GravityVolume.Cylinder:
		{
			const u = new Vec3(R, 0, 0)
			const v = new Vec3(0, 0, R)
			addRing(segments, new Vec3(0, 0, 0), u, v)
			addRing(segments, new Vec3(0, H, 0), u, v)
			for (const side of [u, v, u.neg(), v.neg()])
				segments.push([side, side.add(new Vec3(0, H, 0))])
			break
		}

		case GravityVolume.Sphere:
		{
			const c = new Vec3(0, H / 2, 0)
			const x = new Vec3(R, 0, 0)
			const y = new Vec3(0, R, 0)
			const z = new Vec3(0, 0, R)
			addRing(segments, c, x, z)
			addRing(segments, c, x, y)
			addRing(segments, c, z, y)
			break
		}
	}

	return segments
}


// Outline that sweeps through the volume along gravity; t in [0, 1] is the sweep progress.
// Each vertex moves along the local gravity direction as t increases:
//   parallel: horizontal cross-section moving from the top to the bottom
//   point:    shell shrinking toward (attract) / growing from (repel) the center
//   axis:     tube shrinking toward (attract) / growing from (repel) the local Y axis
function buildGravityPulse(point, t)
{
	const R = GRAVITY_RADIUS
	const H = GRAVITY_HEIGHT
	const halfH = H / 2
	const volume = getGravityVolume(point)
	const mode = getGravityMode(point)
	const segments = []

	const x = new Vec3(R, 0, 0)
	const z = new Vec3(0, 0, R)

	switch (mode)
	{
		case GravityMode.Parallel:
		{
			const y = H * (1 - t)
			const center = new Vec3(0, y, 0)
			if (volume == GravityVolume.Box)
			{
				const c = (cx, cz) => new Vec3(cx * R, y, cz * R)
				segments.push([c(-1, -1), c(1, -1)], [c(1, -1), c(1, 1)], [c(1, 1), c(-1, 1)], [c(-1, 1), c(-1, -1)])
			}
			else
			{
				const k = (volume == GravityVolume.Sphere ? Math.sqrt(Math.max(0, 1 - ((y - halfH) / halfH) ** 2)) : 1)
				if (k > 1e-3)
					addRing(segments, center, x.scale(k), z.scale(k))
			}
			break
		}

		case GravityMode.PointAttract:
		case GravityMode.PointRepel:
		{
			const r = (mode == GravityMode.PointAttract ? 1 - t : t)
			if (r < 1e-3)
				break
			const c = new Vec3(0, halfH, 0)
			const y = new Vec3(0, R * r, 0)
			addRing(segments, c, x.scale(r), z.scale(r))
			addRing(segments, c, x.scale(r), y)
			addRing(segments, c, z.scale(r), y)
			break
		}

		// Path gates sweep along the whole chain instead (buildGravityPathGuide)
		case GravityMode.Path:
			break

		case GravityMode.AxisAttract:
		case GravityMode.AxisRepel:
		{
			const r = (mode == GravityMode.AxisAttract ? 1 - t : t)
			if (r < 1e-3)
				break
			// Tube section that fits the volume (an ellipsoid only allows a shorter tube away from its rim)
			const h = (volume == GravityVolume.Sphere ? halfH * Math.sqrt(Math.max(0, 1 - r * r)) : halfH)
			const u = x.scale(r)
			const v = z.scale(r)
			const bottom = new Vec3(0, halfH - h, 0)
			const top = new Vec3(0, halfH + h, 0)
			addRing(segments, bottom, u, v)
			if (h > 1e-3)
			{
				addRing(segments, top, u, v)
				for (const side of [u, v, u.neg(), v.neg()])
					segments.push([bottom.add(side), top.add(side)])
			}
			break
		}
	}

	return segments
}


// Unscaled local (game axes, y up) -> AREA model space used by the editor's box/cylinder/sphere models
// (model z is the height axis pointing down, see ViewerAreas). Then apply the AREA matrix to get world space.
function gravityLocalToModel(local)
{
	return new Vec3(-local.x, local.z, -local.y)
}



// ---- Path mode (gate chains) ----
// The path math below runs in game space (y up). The editor stores positions in its own world space,
// see editorToGame / gameToEditor (the same mapping the KMP reader/writer use for positions).

const GRAVITY_PATH_SAMPLES = 8
const GRAVITY_PATH_MIN_SPACING = 1000


function editorToGame(v)
{
	return new Vec3(v.x, -v.z, -v.y)
}


function gameToEditor(v)
{
	return new Vec3(v.x, -v.z, -v.y)
}


// AREA rotation as an editor world-space matrix (row vectors); shared with ViewerAreas.getAreaDirectionMatrix
function getAreaRotationMatrix(point)
{
	return Mat4.rotation(new Vec3(0, 0, 1), 90 * Math.PI / 180)
		.mul(Mat4.rotation(new Vec3(1, 0, 0), point.rotation.x * Math.PI / 180))
		.mul(Mat4.rotation(new Vec3(0, 0, 1), -point.rotation.y * Math.PI / 180))
		.mul(Mat4.rotation(new Vec3(0, 1, 0), -point.rotation.z * Math.PI / 180))
}


// The AREA's rotated local axes (unit vectors, game space), as used for the drawn AREA box
function getAreaLocalAxes(point)
{
	// Model -> world rotation of ViewerAreas.getAreaMatrix (without scale/translation)
	const m = Mat4.rotation(new Vec3(0, 0, 1), 90 * Math.PI / 180).mul(getAreaRotationMatrix(point)).m
	const axis = (local) =>
	{
		const v = gravityLocalToModel(local)
		return editorToGame(new Vec3(
			v.x * m[0][0] + v.y * m[1][0] + v.z * m[2][0],
			v.x * m[0][1] + v.y * m[1][1] + v.z * m[2][1],
			v.x * m[0][2] + v.y * m[1][2] + v.z * m[2][2]))
	}

	return { x: axis(new Vec3(1, 0, 0)), y: axis(new Vec3(0, 1, 0)), z: axis(new Vec3(0, 0, 1)) }
}


// Quaternion { x, y, z, w } of the rotation whose columns are the axes x, y, z
function quatFromAxes(x, y, z)
{
	const trace = x.x + y.y + z.z
	let q
	if (trace > 0)
	{
		const s = Math.sqrt(trace + 1) * 2
		q = { w: s / 4, x: (y.z - z.y) / s, y: (z.x - x.z) / s, z: (x.y - y.x) / s }
	}
	else if (x.x > y.y && x.x > z.z)
	{
		const s = Math.sqrt(1 + x.x - y.y - z.z) * 2
		q = { w: (y.z - z.y) / s, x: s / 4, y: (y.x + x.y) / s, z: (z.x + x.z) / s }
	}
	else if (y.y > z.z)
	{
		const s = Math.sqrt(1 + y.y - x.x - z.z) * 2
		q = { w: (z.x - x.z) / s, x: (y.x + x.y) / s, y: s / 4, z: (z.y + y.z) / s }
	}
	else
	{
		const s = Math.sqrt(1 + z.z - x.x - y.y) * 2
		q = { w: (x.y - y.x) / s, x: (z.x + x.z) / s, y: (z.y + y.z) / s, z: s / 4 }
	}

	return quatNormalize(q)
}


function quatNormalize(q)
{
	const len = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w)
	return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len }
}


// nlerp with sign fix: normalize((1 - t) a + t b'), b' = -b if dot(a, b) < 0
function quatNlerp(a, b, t)
{
	const sign = (a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1)
	return quatNormalize({
		x: (1 - t) * a.x + t * sign * b.x,
		y: (1 - t) * a.y + t * sign * b.y,
		z: (1 - t) * a.z + t * sign * b.z,
		w: (1 - t) * a.w + t * sign * b.w })
}


function quatRotate(q, v)
{
	// v' = v + w t + u x t, with t = 2 (u x v)
	const u = new Vec3(q.x, q.y, q.z)
	const t = u.cross(v).scale(2)
	return v.add(t.scale(q.w)).add(u.cross(t))
}


// Gate frame in game space: origin, rotation, axes (x, y = up, z = forward), half width, height, strength
function getGravityGateFrame(point)
{
	const axes = getAreaLocalAxes(point)
	const q = quatFromAxes(axes.x, axes.y, axes.z)
	return {
		origin: editorToGame(point.pos),
		q,
		x: quatRotate(q, new Vec3(1, 0, 0)),
		y: quatRotate(q, new Vec3(0, 1, 0)),
		z: quatRotate(q, new Vec3(0, 0, 1)),
		halfWidth: GRAVITY_RADIUS * Math.abs(point.scale.x),
		height: GRAVITY_HEIGHT * Math.abs(point.scale.y),
		strength: getGravityStrength(point),
	}
}


// Gate frame turned 180 degrees about its local Y (same up, facing the other way)
function flipGravityGateFrame(frame)
{
	const q = frame.q
	const flipped = { x: -q.z, y: q.w, z: q.x, w: -q.y }  // q * (0, 1, 0, 0)
	return {
		...frame,
		q: flipped,
		x: quatRotate(flipped, new Vec3(1, 0, 0)),
		y: quatRotate(flipped, new Vec3(0, 1, 0)),
		z: quatRotate(flipped, new Vec3(0, 0, 1)),
	}
}


// Gate frames of all path gates (Map index -> frame), each facing along its chain: a gate whose forward axis
// points against (previous gate -> gate) + (gate -> next gate) is turned around, exactly like the game does
function getGravityPathGateFrames(points)
{
	const frames = new Map()
	for (let i = 0; i < points.length; i++)
		if (isGravityPathGate(points[i]))
			frames.set(i, getGravityGateFrame(points[i]))

	const dir = new Map([...frames.keys()].map(i => [i, new Vec3(0, 0, 0)]))
	const unit = (v) => { const len = v.magn(); return (len * len > 1e-12 ? v.scale(1 / len) : null) }
	for (const [i, j] of getGravityPathSegments(points))
	{
		const d = unit(frames.get(j).origin.sub(frames.get(i).origin))
		if (d == null)
			continue
		dir.set(i, dir.get(i).add(d))
		dir.set(j, dir.get(j).add(d))
	}

	for (const [i, frame] of frames)
		if (frame.z.dot(dir.get(i)) < 0)
			frames.set(i, flipGravityGateFrame(frame))

	return frames
}


// Hermite tangents of the segment a -> b: the gates' forward axes (flipped to point along the chain),
// length = chord * 2 / (1 + cos(theta / 2)), which makes planar turns exact circular arcs
function getGravityPathTangents(a, b)
{
	const chord = b.origin.sub(a.origin)
	const len = chord.magn()
	let d0 = a.z
	let d1 = b.z
	if (d0.dot(chord) < 0)
		d0 = d0.neg()
	if (d1.dot(chord) < 0)
		d1 = d1.neg()

	const c = Math.max(-1, Math.min(1, d0.dot(d1)))
	const k = 2 / (1 + Math.sqrt(0.5 * (1 + c)))
	return { m0: d0.scale(len * k), m1: d1.scale(len * k) }
}


// Interpolated frame of the segment between gate frames a -> b at t in [0, 1].
// The origin follows a cubic Hermite curve so loops don't sag between gates.
function getGravityPathFrame(a, b, t)
{
	const q = quatNlerp(a.q, b.q, t)
	const { m0, m1 } = getGravityPathTangents(a, b)
	const t2 = t * t
	const t3 = t2 * t
	const origin = a.origin.scale(2 * t3 - 3 * t2 + 1)
		.add(m0.scale(t3 - 2 * t2 + t))
		.add(b.origin.scale(-2 * t3 + 3 * t2))
		.add(m1.scale(t3 - t2))
	return {
		origin,
		q,
		x: quatRotate(q, new Vec3(1, 0, 0)),
		y: quatRotate(q, new Vec3(0, 1, 0)),
		z: quatRotate(q, new Vec3(0, 0, 1)),
		halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * t,
		height: a.height + (b.height - a.height) * t,
		strength: a.strength + (b.strength - a.strength) * t,
	}
}


// Locate a game-space position in the segment between gate frames a -> b.
// Returns null if the position isn't between the two gate planes, otherwise
// { t, x, y, inside, up, frame } (x, y = position in the frame at t, up = frame Y axis).
function getGravityPathSegmentHit(a, b, pos)
{
	const f = (t) =>
	{
		const frame = getGravityPathFrame(a, b, t)
		return pos.sub(frame.origin).dot(frame.z)
	}

	const f0 = f(0)
	const f1 = f(1)
	let t
	if (f0 === 0)
		t = 0
	else if (f1 === 0)
		t = 1
	else if (Math.sign(f0) === Math.sign(f1))
		return null
	else
	{
		// Bisection, keeping (f(lo) > 0) == (f(0) > 0) (same tie-break as the game)
		let lo = 0
		let hi = 1
		for (let i = 0; i < GRAVITY_PATH_BISECT_ITERATIONS; i++)
		{
			const mid = (lo + hi) / 2
			if ((f(mid) > 0) === (f0 > 0))
				lo = mid
			else
				hi = mid
		}
		t = (lo + hi) / 2
	}

	const frame = getGravityPathFrame(a, b, t)
	const d = pos.sub(frame.origin)
	const x = d.dot(frame.x)
	const y = d.dot(frame.y)
	const inside = (Math.abs(x) <= frame.halfWidth && y >= 0 && y <= frame.height)
	return { t, x, y, inside, up: frame.y, frame }
}


// Road "up" (unit vector, game space, opposite of gravity) of the gravity fields at a game-space position,
// or null outside all fields. The highest priority field containing the position wins.
function getGravityUpAt(points, pos)
{
	let best = null
	let bestPriority = -Infinity

	// Only the fields the game keeps (Gravity.cpp BuildZones): zero-size volumes and zero-width/height
	// path gates are dropped, and it stops at 64 volumes and 64 gates (in AREA order). Dropped ones
	// become non-gravity copies so indices (and gate links) stay as they are.
	const MAX_ZONES = 64
	let volumeCount = 0
	let gateCount = 0
	const kept = points.map(p =>
	{
		if (!isGravityArea(p))
			return p
		const usable = (isGravityPathGate(p) ?
			p.scale.x != 0 && p.scale.y != 0 && gateCount++ < MAX_ZONES :
			p.scale.x != 0 && p.scale.y != 0 && p.scale.z != 0 && volumeCount++ < MAX_ZONES)
		return (usable ? p : { ...p, type: -1 })
	})
	volumeCount = Math.min(volumeCount, MAX_ZONES)

	for (const point of kept)
	{
		if (!isGravityArea(point) || isGravityPathGate(point) || Number(point.priority) <= bestPriority)
			continue

		const axes = getAreaLocalAxes(point)
		const d = pos.sub(editorToGame(point.pos))
		const local = new Vec3(d.dot(axes.x), d.dot(axes.y), d.dot(axes.z))
		if (!isInsideGravityVolume(point, local, true))
			continue

		// Dead centre of a point/axis field: the game falls back to the AREA's own up
		const dir = getGravityDirection(point, local)
		best = (dir == null) ? axes.y : axes.x.scale(-dir.x).add(axes.y.scale(-dir.y)).add(axes.z.scale(-dir.z))
		bestPriority = Number(point.priority)
	}

	// Path segments take the zone slots the volumes left, in gate order
	const frames = getGravityPathGateFrames(kept)
	const segments = getGravityPathSegments(kept).slice(0, MAX_ZONES - volumeCount)
	for (const [i, j] of segments)
	{
		if (Number(points[i].priority) <= bestPriority)
			continue

		const hit = getGravityPathSegmentHit(frames.get(i), frames.get(j), pos)
		if (hit != null && hit.inside)
		{
			best = hit.up
			bestPriority = Number(points[i].priority)
		}
	}

	return best
}


// Valid next gate index of the path gate at index, or -1 (end of chain / invalid link)
function getGravityPathNextIndex(points, index)
{
	const point = points[index]
	if (point == null || !isGravityPathGate(point))
		return -1

	const next = Number(point.enemyIndex)
	if (!Number.isInteger(next) || next === GRAVITY_PATH_END || next === index || next < 0 || next >= points.length)
		return -1

	return (isGravityPathGate(points[next]) ? next : -1)
}


// Link a path gate to the gate at index next (anything invalid, e.g. itself, ends the chain)
function setGravityPathNext(points, point, next)
{
	next = Number(next)
	const index = points.indexOf(point)
	const valid = (Number.isInteger(next) && next >= 0 && next < points.length && next !== index && isGravityPathGate(points[next]))
	point.enemyIndex = (valid ? next : GRAVITY_PATH_END)
}


// All valid links [from, to] between path gates
function getGravityPathSegments(points)
{
	const segments = []
	for (let i = 0; i < points.length; i++)
	{
		const next = getGravityPathNextIndex(points, i)
		if (next >= 0)
			segments.push([i, next])
	}
	return segments
}


// Path gates grouped by chain (gates connected through valid links; each chain is one gravity zone)
function getGravityPathChains(points)
{
	const parent = new Map()
	const find = (i) =>
	{
		while (parent.get(i) !== i)
		{
			parent.set(i, parent.get(parent.get(i)))
			i = parent.get(i)
		}
		return i
	}

	for (let i = 0; i < points.length; i++)
		if (isGravityPathGate(points[i]))
			parent.set(i, i)

	for (const [from, to] of getGravityPathSegments(points))
		parent.set(find(from), find(to))

	const chains = new Map()
	for (const i of parent.keys())
	{
		const root = find(i)
		if (!chains.has(root))
			chains.set(root, [])
		chains.get(root).push(i)
	}

	return [...chains.values()]
}


// Indices of the path gates that should be drawn as volumes: every gate with "Render Area" on, plus
// whole chains whose first gate (the one nothing links to) has it on
function getGravityPathRenderedGates(points)
{
	const rendered = new Set()
	const linkedTo = new Set(getGravityPathSegments(points).map(([from, to]) => to))

	for (const chain of getGravityPathChains(points))
	{
		const chainRendered = chain.some(i => !linkedTo.has(i) && points[i].isRendered)
		for (const i of chain)
			if (chainRendered || points[i].isRendered)
				rendered.add(i)
	}

	return rendered
}


// Triangles (game space) of the solid volume lofted between every linked pair of the given path gates
function buildGravityPathVolume(points, gateIndices, samples = GRAVITY_PATH_SAMPLES)
{
	const allFrames = getGravityPathGateFrames(points)
	const tris = []

	for (const [i, j] of getGravityPathSegments(points))
	{
		if (!gateIndices.has(i) || !gateIndices.has(j))
			continue

		const sampled = []
		for (let k = 0; k <= samples; k++)
			sampled.push(getGravityPathFrame(allFrames.get(i), allFrames.get(j), k / samples))

		// Walls: bottom, top, left, right
		for (const [[ax, ay], [bx, by]] of [[[-1, 0], [1, 0]], [[-1, 1], [1, 1]], [[-1, 0], [-1, 1]], [[1, 0], [1, 1]]])
		{
			const corner = (f, cx, cy) => f.origin.add(f.x.scale(cx * f.halfWidth)).add(f.y.scale(cy * f.height))
			for (let k = 0; k < samples; k++)
			{
				const a0 = corner(sampled[k], ax, ay), b0 = corner(sampled[k], bx, by)
				const a1 = corner(sampled[k + 1], ax, ay), b1 = corner(sampled[k + 1], bx, by)
				tris.push([a0, b0, b1], [a0, b1, a1])
			}
		}
	}

	return tris
}


// Keep path links pointing at the same AREAs after the AREA at removedIndex was removed from points
function remapGravityPathLinksAfterRemoval(points, removedIndex)
{
	const oldLength = points.length + 1
	for (const point of points)
	{
		if (!isGravityPathGate(point))
			continue

		const next = Number(point.enemyIndex)
		if (next === removedIndex)
			point.enemyIndex = GRAVITY_PATH_END
		else if (next > removedIndex && next < oldLength)
			point.enemyIndex = next - 1
	}
}


// Add a gate after the given path gate in an AREA NodeGraph: a clone placed one gate spacing forward
// (local +Z), inserted between the gate and its current next gate. Returns the new gate, or null.
function extendGravityPathChain(graph, gate)
{
	const points = graph.nodes
	const index = points.indexOf(gate)
	if (index < 0 || !isGravityPathGate(gate) || points.length >= (graph.maxNodes ?? 0xff))
		return null

	const oldNext = getGravityPathNextIndex(points, index)
	const frame = getGravityGateFrame(gate)

	let spacing = Math.max(2 * frame.halfWidth, GRAVITY_PATH_MIN_SPACING)
	// Inserting: stay before the old next gate
	if (oldNext >= 0)
		spacing = Math.min(spacing, editorToGame(points[oldNext].pos).sub(frame.origin).magn() / 2)

	const newGate = graph.addNode()
	graph.onCloneNode(newGate, gate)
	newGate.isRendered = gate.isRendered
	newGate.pos = gate.pos.add(gameToEditor(frame.z).scale(spacing))
	newGate.enemyIndex = (oldNext >= 0 ? oldNext : GRAVITY_PATH_END)
	gate.enemyIndex = points.indexOf(newGate)
	return newGate
}


// Gate outline (game space): the gate rectangle plus a small chevron pointing forward (+Z)
function buildGravityPathGateOutline(frame)
{
	const at = (x, y, z = 0) => frame.origin.add(frame.x.scale(x)).add(frame.y.scale(y)).add(frame.z.scale(z))
	const W = frame.halfWidth
	const H = frame.height
	const segments = [
		[at(-W, 0), at(W, 0)], [at(W, 0), at(W, H)], [at(W, H), at(-W, H)], [at(-W, H), at(-W, 0)],
	]

	const s = 0.2 * Math.min(W, H)
	const tip = at(0, H / 2, s)
	segments.push([at(-s, H / 2), tip], [at(s, H / 2), tip])
	return segments
}


// Path guide geometry (game space), grouped for styling:
//   { kind: "gate", indices: [i], segments }          gate rectangle + forward chevron
//   { kind: "loft", indices: [i, j], segments }       the 4 corner curves between linked gates
//   { kind: "sweep", indices: chain, tau, segments }  sheet at height (1 - tau) H sweeping down the chain
// options.isVisible(index) filters gates, options.sweepPhase(chain) gives tau in [0, 1] (or null: no sweep).
function buildGravityPathGuide(points, options = {})
{
	const isVisible = options.isVisible || (() => true)
	const sweepPhase = options.sweepPhase || null
	const samples = options.samples || GRAVITY_PATH_SAMPLES
	const links = getGravityPathSegments(points)
	const allFrames = getGravityPathGateFrames(points)
	const groups = []

	for (const chain of getGravityPathChains(points))
	{
		const gates = chain.filter(i => isVisible(i))
		if (gates.length == 0)
			continue

		const frames = new Map(gates.map(i => [i, allFrames.get(i)]))
		const tau = (sweepPhase != null ? sweepPhase(chain) : null)
		const sweep = []
		const sheet = (f, side) => f.origin.add(f.x.scale(side * f.halfWidth)).add(f.y.scale((1 - tau) * f.height))

		for (const i of gates)
		{
			groups.push({ kind: "gate", indices: [i], segments: buildGravityPathGateOutline(frames.get(i)) })
			if (tau != null)
				sweep.push([sheet(frames.get(i), -1), sheet(frames.get(i), 1)])
		}

		for (const [i, j] of links)
		{
			if (!frames.has(i) || !frames.has(j))
				continue

			const sampled = []
			for (let k = 0; k <= samples; k++)
				sampled.push(getGravityPathFrame(frames.get(i), frames.get(j), k / samples))

			const loft = []
			for (const [cx, cy] of [[-1, 0], [1, 0], [-1, 1], [1, 1]])
			{
				const corner = (f) => f.origin.add(f.x.scale(cx * f.halfWidth)).add(f.y.scale(cy * f.height))
				for (let k = 0; k < samples; k++)
					loft.push([corner(sampled[k]), corner(sampled[k + 1])])
			}
			groups.push({ kind: "loft", indices: [i, j], segments: loft })

			if (tau != null)
				for (const side of [-1, 1])
					for (let k = 0; k < samples; k++)
						sweep.push([sheet(sampled[k], side), sheet(sampled[k + 1], side)])
		}

		if (tau != null)
			groups.push({ kind: "sweep", indices: chain, tau, segments: sweep })
	}

	return groups
}


if (module)
	module.exports =
	{
		GRAVITY_AREA_TYPE,
		GRAVITY_RADIUS,
		GRAVITY_HEIGHT,
		GRAVITY_NORMAL_STRENGTH,
		GRAVITY_DEFAULT_TRANSITION_FRAMES,
		GravityVolume,
		GravityMode,
		GravityFlag,
		GRAVITY_PATH_END,
		GRAVITY_PATH_BISECT_ITERATIONS,
		GRAVITY_PATH_SAMPLES,
		gravityVolumeOptions,
		gravityModeOptions,
		gravityModeHelp,
		gravityResetOptions,
		gravityResetHelp,
		gravityCameraOptions,
		gravityCameraHelp,
		isGravityArea,
		getGravityVolume,
		getGravityVolumeSelection,
		setGravityVolume,
		getGravityMode,
		setGravityMode,
		isGravityPathGate,
		getGravityModeSelection,
		getGravityStrength,
		getGravityStrengthPercent,
		getGravityTransitionFrames,
		getGravityReset,
		setGravityReset,
		getGravityChainReset,
		getGravityFlag,
		setGravityFlag,
		getGravityChainFlag,
		getGravityCamera,
		setGravityCamera,
		getGravityChainCamera,
		applyGravityDefaults,
		clearGravityFields,
		setAreaType,
		setAreaShape,
		isInsideGravityVolume,
		getGravityDirection,
		buildGravityVolumeOutline,
		buildGravityPulse,
		gravityLocalToModel,
		editorToGame,
		gameToEditor,
		getAreaRotationMatrix,
		getAreaLocalAxes,
		quatFromAxes,
		quatNlerp,
		quatRotate,
		getGravityGateFrame,
		getGravityPathGateFrames,
		getGravityPathFrame,
		getGravityPathSegmentHit,
		getGravityUpAt,
		getGravityPathNextIndex,
		setGravityPathNext,
		getGravityPathSegments,
		getGravityPathChains,
		getGravityPathRenderedGates,
		buildGravityPathVolume,
		remapGravityPathLinksAfterRemoval,
		extendGravityPathChain,
		buildGravityPathGateOutline,
		buildGravityPathGuide,
	}
