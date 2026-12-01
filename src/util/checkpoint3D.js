const { Vec3 } = require("../math/vec3.js")
const Gravity = require("./gravityField.js")


// RR 3D checkpoints, the same rules the game uses (rr-pulsar Race/Checkpoint3D.cpp). Everything
// here is in game space (Y up); checkpoint points are stored in editor space.

// Any finite nonzero up counts, however small or big; anything else is +Y
function gateUp(point)
{
	let up = point.up3D
	if (up == null || !up.isFinite() || up.magn() == 0)
		return new Vec3(0, 1, 0)
	return up.normalize()
}


function gateMidpoint(point)
{
	return Gravity.editorToGame(point.pos[0].add(point.pos[1]).scale(0.5))
}


// The gate: forward = cross(up, right - left). If up runs along the line it retries with +Y, and
// if that fails too there is no gate (null). Left/right get swapped so forward faces the next
// checkpoint (or away from the previous one). Returns { left, right, up, forward }.
function gateOf(point)
{
	let left = Gravity.editorToGame(point.pos[0])
	let right = Gravity.editorToGame(point.pos[1])
	let up = gateUp(point)
	let forward = up.cross(right.sub(left))
	if (forward.magn() < 1e-6)
	{
		up = new Vec3(0, 1, 0)
		forward = up.cross(right.sub(left))
		if (forward.magn() < 1e-6)
			return null
	}

	let along = (point.next.length > 0 ? gateMidpoint(point.next[0].node).sub(gateMidpoint(point)) :
		point.prev.length > 0 ? gateMidpoint(point).sub(gateMidpoint(point.prev[0].node)) : null)
	if (along != null && forward.dot(along) < 0)
	{
		forward = forward.neg()
		let swap = left
		left = right
		right = swap
	}

	return { left, right, up, forward: forward.normalize() }
}


function lerp(a, b, t)
{
	return a.add(b.sub(a).scale(t))
}


// The game keeps a kart between the side walls of a link with a fixed winding:
//   dot(cross(Lj - Li, up), pos - Li) >= 0  and  dot(cross(Rj - Ri, up), pos - Ri) <= 0
// with up interpolated at the kart's ratio through the link. When two neighbouring checkpoints
// differ hugely (lots of roll plus a big width change) that can cut off road that's really there.
// This samples each link's centre line and returns the links where it does, as [from, to] nodes.
function findBadLinks(nodes)
{
	let bad = []
	for (let point of nodes)
	{
		let a = gateOf(point)
		if (a == null)
			continue

		for (let link of point.next)
		{
			let b = gateOf(link.node)
			if (b == null)
				continue

			for (let k = 1; k < 10; k++)
			{
				let t = k / 10
				let upT = lerp(a.up, b.up, t)
				upT = (upT.magn() > 1e-6 ? upT.normalize() : a.up)
				let pos = lerp(lerp(a.left, a.right, 0.5), lerp(b.left, b.right, 0.5), t).add(upT.scale(10))

				// The ratio and up the game would use for this spot (CheckSector): same-side distances
				// force the ratio out of range, and a ratio in range with reversed signs means the two
				// gates cross over the road, which is a bad link too
				let d0 = pos.sub(a.left).dot(a.forward)
				let d1 = pos.sub(b.left).dot(b.forward)
				let ratio = (d0 != d1 ? d0 / (d0 - d1) : (d0 < 0 ? -1 : d0 > 0 ? 2 : 0))
				if (d0 < 0 && d1 < 0 && ratio >= 0)
					ratio = -1
				if (d0 > 0 && d1 > 0 && ratio <= 1)
					ratio = 2
				let reversed = (ratio >= 0 && ratio <= 1 && (d0 < 0 || d1 > 0))
				ratio = Math.min(1, Math.max(0, ratio))
				let up = lerp(a.up, b.up, ratio)
				up = (up.magn() > 1e-6 ? up.normalize() : a.up)

				let insideLeft = b.left.sub(a.left).cross(up).dot(pos.sub(a.left)) >= 0
				let insideRight = b.right.sub(a.right).cross(up).dot(pos.sub(a.right)) <= 0
				if (reversed || !insideLeft || !insideRight)
				{
					bad.push([point, link.node])
					break
				}
			}
		}
	}
	return bad
}


if (module)
	module.exports = { gateUp, gateOf, findBadLinks }
