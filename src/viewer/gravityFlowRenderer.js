const { GLShader } = require("../gl/shader.js")


// Draws thin anti-aliased lines with a constant on-screen width (camera-facing ribbons).
// Used for the gravity AREA outlines and the outline that sweeps along gravity. Geometry
// is uploaded every frame; it's only a few hundred segments.

// Per-vertex layout (floats):
//   aStart  (3) segment start, world space
//   aEnd    (3) segment end, world space
//   aParams (3) x: s along the segment (0/1), y: side (-1/1), z: width in pixels
//   aColor  (4) rgba
const FLOATS_PER_VERTEX = 13


const vertexSrc = `
	precision highp float;

	attribute vec3 aStart;
	attribute vec3 aEnd;
	attribute vec3 aParams;
	attribute vec4 aColor;

	uniform mat4 uMatView;
	uniform mat4 uMatProj;
	uniform vec3 uCamPos;
	uniform vec3 uViewDir;
	uniform float uPixelWorld;
	uniform float uOrtho;

	varying float vSide;
	varying float vWidth;
	varying vec4 vColor;

	float worldPerPixel(vec3 p)
	{
		if (uOrtho > 0.5)
			return uPixelWorld;

		return uPixelWorld * max(distance(p, uCamPos), 1.0);
	}

	vec3 sideDir(vec3 p, vec3 dir)
	{
		vec3 view = (uOrtho > 0.5 ? uViewDir : p - uCamPos);
		vec3 sd = cross(dir, view);
		float len = length(sd);

		if (len < 0.0001)
		{
			sd = cross(dir, abs(dir.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0));
			len = length(sd);
		}

		return sd / len;
	}

	void main()
	{
		vec3 lineVec = aEnd - aStart;
		vec3 dir = lineVec / max(length(lineVec), 0.0001);

		vec3 p = mix(aStart, aEnd, aParams.x);
		// One extra pixel for the anti-aliased edge
		float width = (aParams.z + 1.0) * worldPerPixel(p);
		p += sideDir(p, dir) * aParams.y * width * 0.5;

		vSide = aParams.y;
		vWidth = aParams.z + 1.0;
		vColor = aColor;

		gl_Position = uMatProj * uMatView * vec4(p, 1.0);
	}`


const fragmentSrc = `
	precision highp float;

	uniform float uAlphaScale;

	varying float vSide;
	varying float vWidth;
	varying vec4 vColor;

	void main()
	{
		// Distance to the line center in pixels; fade out over the last pixel
		float d = abs(vSide) * vWidth * 0.5;
		float aa = clamp(vWidth * 0.5 - d, 0.0, 1.0);
		gl_FragColor = vec4(vColor.rgb, vColor.a * aa * uAlphaScale);
	}`


const attributes = ["aStart", "aEnd", "aParams", "aColor"]
const uniforms = ["uMatView", "uMatProj", "uCamPos", "uViewDir", "uPixelWorld", "uOrtho", "uAlphaScale"]

const ribbon =
[
	[0, -1], [1, -1], [1, 1],
	[0, -1], [1, 1], [0, 1],
]


class GravityFlowRenderer
{
	constructor(gl)
	{
		this.gl = gl
		this.program = null
		this.buffer = null
		this.vertexCount = 0
		this.attributes = {}
		this.uniforms = {}

		let vertexShader = GLShader.makeVertex(gl, vertexSrc)
		let fragmentShader = GLShader.makeFragment(gl, fragmentSrc)
		if (vertexShader == null || fragmentShader == null)
			return

		let program = gl.createProgram()
		gl.attachShader(program, vertexShader.id)
		gl.attachShader(program, fragmentShader.id)
		for (let i = 0; i < attributes.length; i++)
			gl.bindAttribLocation(program, i, attributes[i])
		gl.linkProgram(program)

		if (!gl.getProgramParameter(program, gl.LINK_STATUS))
		{
			console.error("Error creating gravity line program: \n\n" + gl.getProgramInfoLog(program))
			gl.deleteProgram(program)
			return
		}

		this.program = program
		for (let a of attributes)
			this.attributes[a] = gl.getAttribLocation(program, a)
		for (let u of uniforms)
			this.uniforms[u] = gl.getUniformLocation(program, u)

		this.buffer = gl.createBuffer()
	}


	// lines: [{ start: Vec3, end: Vec3, width: pixels, color: [r, g, b, a] }], world space
	setLines(lines)
	{
		const gl = this.gl
		if (this.program == null)
			return

		const data = new Float32Array(lines.length * ribbon.length * FLOATS_PER_VERTEX)
		let k = 0

		for (let line of lines)
		{
			for (let [s, side] of ribbon)
			{
				data[k++] = line.start.x
				data[k++] = line.start.y
				data[k++] = line.start.z
				data[k++] = line.end.x
				data[k++] = line.end.y
				data[k++] = line.end.z
				data[k++] = s
				data[k++] = side
				data[k++] = line.width
				data[k++] = line.color[0]
				data[k++] = line.color[1]
				data[k++] = line.color[2]
				data[k++] = line.color[3]
			}
		}

		gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
		gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
		this.vertexCount = lines.length * ribbon.length
	}


	// camera: { view: Mat4, projection: Mat4, pos: Vec3, viewDir: Vec3, ortho: bool, pixelWorld: number }
	draw(camera)
	{
		const gl = this.gl
		if (this.program == null || this.vertexCount == 0)
			return

		gl.useProgram(this.program)

		gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
		const stride = FLOATS_PER_VERTEX * 4
		const bind = (name, size, offset) =>
		{
			const loc = this.attributes[name]
			if (loc < 0)
				return
			gl.enableVertexAttribArray(loc)
			gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset * 4)
		}
		bind("aStart", 3, 0)
		bind("aEnd", 3, 3)
		bind("aParams", 3, 6)
		bind("aColor", 4, 9)

		gl.uniformMatrix4fv(this.uniforms.uMatView, false, camera.view.asFloat32Array())
		gl.uniformMatrix4fv(this.uniforms.uMatProj, false, camera.projection.asFloat32Array())
		gl.uniform3f(this.uniforms.uCamPos, camera.pos.x, camera.pos.y, camera.pos.z)
		gl.uniform3f(this.uniforms.uViewDir, camera.viewDir.x, camera.viewDir.y, camera.viewDir.z)
		gl.uniform1f(this.uniforms.uPixelWorld, camera.pixelWorld)
		gl.uniform1f(this.uniforms.uOrtho, camera.ortho ? 1 : 0)

		gl.disable(gl.CULL_FACE)
		gl.depthMask(false)

		// Occluded parts (behind the course model): faint x-ray pass
		gl.depthFunc(gl.GREATER)
		gl.uniform1f(this.uniforms.uAlphaScale, 0.35)
		gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount)

		// Visible parts
		gl.depthFunc(gl.LEQUAL)
		gl.uniform1f(this.uniforms.uAlphaScale, 1)
		gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount)

		gl.depthMask(true)
		gl.enable(gl.CULL_FACE)

		// Don't leave our attribute arrays enabled for the other programs
		for (let name of attributes)
		{
			const loc = this.attributes[name]
			if (loc >= 0)
				gl.disableVertexAttribArray(loc)
		}
	}
}


if (module)
	module.exports = { GravityFlowRenderer }
