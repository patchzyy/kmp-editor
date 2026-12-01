const { GfxScene, GfxCamera, GfxMaterial, GfxModel, GfxNodeRenderer, GfxNodeRendererTransform } = require("../gl/scene.js")
const { PointViewer } = require("./pointViewer.js")
const { ModelBuilder } = require("../util/modelBuilder.js")
const { Vec3 } = require("../math/vec3.js")
const { Mat4 } = require("../math/mat4.js")
const { Geometry } = require("../math/geometry.js")
const { GravityFlowRenderer } = require("./gravityFlowRenderer.js")
const Gravity = require("../util/gravityField.js")


class ViewerAreas extends PointViewer
{
    constructor(window, viewer, data)
	{
		super(window, viewer, data)
        
        this.modelAreaBox = new ModelBuilder()
            .addCube(5000, 5000, -10000, -5000, -5000, 0)
            .calculateNormals()
            .makeModel(viewer.gl)

        this.modelAreaCylinder = new ModelBuilder()
            .addCylinder(5000, 5000, -10000, -5000, -5000, 0, 24)
            .calculateNormals()
            .makeModel(viewer.gl)

        // Ellipsoid centered at local (0, 5000 sy, 0) with radii 5000 (sx, sy, sz)
        this.modelAreaSphere = new ModelBuilder()
            .addSphere(5000, 5000, -10000, -5000, -5000, 0, 12)
            .calculateNormals()
            .makeModel(viewer.gl)

        this.gravityFlow = new GravityFlowRenderer(viewer.gl)
        this.gravityAnimFrame = null
	}


	points()
	{
		return this.data.areaPoints
	}


    refreshPanels()
	{
		let panel = this.window.addPanel("Area", false, (open) => { if (open) this.viewer.setSubviewer(this) })
		this.panel = panel
        
		panel.addText(null, "<strong>Hold Alt + Click:</strong> Create Area")
		panel.addText(null, "<strong>Hold Alt + Drag Object:</strong> Duplicate Area")
		panel.addText(null, "<strong>Hold Ctrl:</strong> Multiselect")

        panel.addCheckbox(null, "Draw rotation guides", this.viewer.cfg.enableRotationRender, (x) => this.viewer.cfg.enableRotationRender = x)
        if (this.gravityEnabled())
            panel.addCheckbox(null, "Draw gravity flow guides", this.viewer.cfg.enableGravityFieldRender !== false, (x) => this.viewer.cfg.enableGravityFieldRender = x)
		panel.addSpacer(null)

		panel.addButton(null, "(A) Select/Unselect All", () => this.toggleAllSelection())
		panel.addButton(null, "(T) Select All With Same Type", () => this.toggleAllSelectionByType())
        panel.addButton(null, "(X) Delete Selected", () => this.deleteSelectedPoints())
		panel.addButton(null, "(Y) Snap To Collision Y", () => this.snapSelectedToY())
		panel.addSpacer(null)

        let selectedPoints = this.data.areaPoints.nodes.filter(p => p.selected)
		
		let selectionGroup = panel.addGroup(null, "Selection:")
		let enabled = (selectedPoints.length > 0)
		let multiedit = (selectedPoints.length > 1)

		if (selectedPoints.length == 1)
		{
			let i = this.data.areaPoints.nodes.findIndex(p => p === selectedPoints[0])
			panel.addText(selectionGroup, "<strong>AREA Index:</strong> " + i.toString() + " (0x" + i.toString(16) + ")")
		}
		
		panel.addCheckbox(selectionGroup, "Render Area", (!enabled ? false : multiedit ? selectedPoints.every(p => p.isRendered) : selectedPoints[0].isRendered), (x) => {
            for (let point of selectedPoints)
                point.isRendered = x
         })

        let typeOptions =
		[
			{ str: "Camera", value: 0 },
			{ str: "Env Effect", value: 1 },
            { str: "Fog Effect", value: 2 },
            { str: "Moving Water", value: 3 },
            { str: "Force Recalc", value: 4 },
            { str: "Minimap Control", value: 5 },
            { str: "Bloom Effect", value: 6 },
            { str: "Enable Boos", value: 7 },
            { str: "Object Group", value: 8 },
            { str: "Object Unload", value: 9 },
            { str: "Fall Boundary", value: 10 },
		]
        // Gravity fields are an RR feature; an existing one still shows its type name with RR off
        if (this.gravityEnabled() || selectedPoints.some(p => Gravity.isGravityArea(p)))
            typeOptions.push({ str: "Gravity Field", value: Gravity.GRAVITY_AREA_TYPE })
		panel.addSelectionDropdown(selectionGroup, "Type", selectedPoints.map(p => p.type), typeOptions, enabled, multiedit, (x, i) => {
            this.window.setNotSaved()
            // Switching to/from Gravity Field initializes/clears its mode and volume bytes
            Gravity.setAreaType(selectedPoints[i], x)
            if (i == selectedPoints.length - 1)
                this.refresh()
        })

        let selectionType = (enabled && selectedPoints.every(p => Number(p.type) === Number(selectedPoints[0].type)) ? Number(selectedPoints[0].type) : -1)

        if (selectionType == Gravity.GRAVITY_AREA_TYPE && this.gravityEnabled())
        {
            // Gravity Field: the volume shape replaces the native shape (which is kept as 0/1 for vanilla).
            // Path gates have no volume shape (enemyIndex is their next gate link).
            if (!selectedPoints.some(p => Gravity.isGravityPathGate(p)))
            {
                panel.addSelectionDropdown(selectionGroup, "Volume Shape", selectedPoints.map(p => Gravity.getGravityVolumeSelection(p)), Gravity.gravityVolumeOptions, enabled, multiedit, (x, i) => {
                    this.window.setNotSaved()
                    Gravity.setGravityVolume(selectedPoints[i], x)
                    if (i == selectedPoints.length - 1)
                        this.refresh()
                })
            }
        }
        else
        {
            let shapeOptions =
            [
                { str: "Box", value: 0 },
                { str: "Cylinder", value: 1 },
            ]
            panel.addSelectionDropdown(selectionGroup, "Shape", selectedPoints.map(p => p.shape), shapeOptions, enabled, multiedit, (x, i) => {
                this.window.setNotSaved()
                Gravity.setAreaShape(selectedPoints[i], x)
                if (i == selectedPoints.length - 1)
                    this.refresh()
            })
        }

		panel.addSelectionNumericInput(selectionGroup,       "X", -1000000, 1000000, selectedPoints.map(p =>  p.pos.x),       null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].pos.x = x })
		panel.addSelectionNumericInput(selectionGroup,       "Y", -1000000, 1000000, selectedPoints.map(p => -p.pos.z),       null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].pos.z = -x })
		panel.addSelectionNumericInput(selectionGroup,       "Z", -1000000, 1000000, selectedPoints.map(p => -p.pos.y),       null, 100.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].pos.y = -x })
		panel.addSelectionNumericInput(selectionGroup,  "Rot. X", -1000000, 1000000, selectedPoints.map(p =>  p.rotation.x),  null, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].rotation.x = x % 360 }, x => { return x % 360 })
		panel.addSelectionNumericInput(selectionGroup,  "Rot. Y", -1000000, 1000000, selectedPoints.map(p =>  p.rotation.y),  null, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].rotation.y = x % 360 }, x => { return x % 360 })
		panel.addSelectionNumericInput(selectionGroup,  "Rot. Z", -1000000, 1000000, selectedPoints.map(p =>  p.rotation.z),  null, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].rotation.z = x % 360 }, x => { return x % 360 })
		panel.addSelectionNumericInput(selectionGroup, "Scale X", -1000000, 1000000, selectedPoints.map(p =>  p.scale.x),     null, 0.1, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].scale.x = x })
		panel.addSelectionNumericInput(selectionGroup, "Scale Y", -1000000, 1000000, selectedPoints.map(p =>  p.scale.y),     null, 0.1, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].scale.y = x })
		panel.addSelectionNumericInput(selectionGroup, "Scale Z", -1000000, 1000000, selectedPoints.map(p =>  p.scale.z),     null, 0.1, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].scale.z = x })
        panel.addSelectionNumericInput(selectionGroup, "Priority", 0, 0xff, selectedPoints.map(p => p.priority), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].priority = x })

		switch (selectionType)
		{
			case 0:
				let camOptions = [{ str: "None", value: 0xff }]
				for (let i = 0; i < this.data.cameras.nodes.length; i++)
					camOptions.push({ str: "Camera " + i + " (0x" + i.toString(16) + ")", value: i })
				panel.addSelectionDropdown(selectionGroup, "Camera", selectedPoints.map(p => p.cameraIndex), camOptions, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].cameraIndex = x })
				break

			case 1:
				let envOptions =
				[
					{ str: "EnvKareha", value: 0 },
					{ str: "EnvKarehaUp", value: 1 },
				]
				panel.addSelectionDropdown(selectionGroup, "Object", selectedPoints.map(p => p.setting1), envOptions, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting1 = x })
				break

			case 2:
				panel.addSelectionNumericInput(selectionGroup, "BFG entry", 0, 0xffff, selectedPoints.map(p => p.setting1), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting1 = x })
				panel.addSelectionNumericInput(selectionGroup, "Setting 2", 0, 0xffff, selectedPoints.map(p => p.setting2), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting2 = x })
				break

			case 3:
				let routeOptions = [{ str: "None", value: 0xff }]
				for (let i = 0; i < this.data.routes.length; i++)
					routeOptions.push({ str: "Route " + i + " (0x" + i.toString(16) + ")", value: i })
				panel.addSelectionDropdown(selectionGroup, "Route", selectedPoints.map(p => p.routeIndex), routeOptions, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].routeIndex = x })
			
				panel.addSelectionNumericInput(selectionGroup, "Acceleration", 0, 0xffff, selectedPoints.map(p => p.setting1), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting1 = x })
				panel.addSelectionNumericInput(selectionGroup, "Route Speed", 0, 0xffff, selectedPoints.map(p => p.setting2), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting2 = x })
				break

			case 4:
				panel.addSelectionNumericInput(selectionGroup, "Enemy Point", 0, 0xff, selectedPoints.map(p => p.enemyIndex), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].enemyIndex = x })
				break

			case 5:
				panel.addSelectionNumericInput(selectionGroup, "Setting 1", 0, 0xffff, selectedPoints.map(p => p.setting1), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting1 = x })
				panel.addSelectionNumericInput(selectionGroup, "Setting 2", 0, 0xffff, selectedPoints.map(p => p.setting2), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting2 = x })
				break

			case 6:
				panel.addSelectionNumericInput(selectionGroup, "BBLM File", 0, 0xffff, selectedPoints.map(p => p.setting1), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting1 = x })
				panel.addSelectionNumericInput(selectionGroup, "Fade Time", 0, 0xffff, selectedPoints.map(p => p.setting2), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting2 = x })
				break

			case 7:
				break

			case 8:
			case 9:
				panel.addSelectionNumericInput(selectionGroup, "Group ID", 0, 0xffff, selectedPoints.map(p => p.setting1), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting1 = x })
				break

			case 10:
				panel.addCheckbox(selectionGroup, "Enable Conditional OOB (requires LE-CODE)", this.data.areaPoints.enableCOOB, (x) => { this.data.areaPoints.enableCOOB = x; this.refreshPanels() })
				if (this.data.areaPoints.enableCOOB)
				{
					let coobPoints = this.data.areaPoints.nodes.filter(p => p.type === 10)
					let modeOptions =
					[
						{ str: "Checkpoint Range", value: 0xff },
						{ str: "KCP Region", value: 1 },
					]
					panel.addSelectionDropdown(selectionGroup, "Mode", coobPoints.map(p => p.routeIndex), modeOptions, enabled, multiedit, (x, i) => { coobPoints[i].routeIndex = x; this.refreshPanels() })
					
					panel.addSelectionNumericInput(selectionGroup, (coobPoints[0].routeIndex == 1 ? "Setting" : "Start Index"), 0, 0xffff, selectedPoints.map(p => p.setting1), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting1 = x })
					panel.addSelectionNumericInput(selectionGroup, (coobPoints[0].routeIndex == 1 ? "KCP Number" : "End Index"), 0, 0xffff, selectedPoints.map(p => p.setting2), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting2 = x })
				}
				break

            case Gravity.GRAVITY_AREA_TYPE:
            {
                if (!this.gravityEnabled())
                    break

                // routeIndex holds the field mode here, NOT a route reference
                panel.addSelectionDropdown(selectionGroup, "Field Mode", selectedPoints.map(p => Gravity.getGravityModeSelection(p)), Gravity.gravityModeOptions, enabled, multiedit, (x, i) => {
                    this.window.setNotSaved()
                    // Entering/leaving path mode resets enemyIndex (next gate link <-> volume shape)
                    Gravity.setGravityMode(selectedPoints[i], x)
                    if (i == selectedPoints.length - 1)
                        this.refresh()
                })

                let modes = selectedPoints.map(p => Gravity.getGravityMode(p))
                let modeHelp = (modes.every(m => m === modes[0]) ? Gravity.gravityModeHelp[modes[0]] : "Multiple field modes selected.")
                panel.addText(selectionGroup, "<em>" + modeHelp + "</em>")

                if (selectedPoints.every(p => Gravity.isGravityPathGate(p)))
                    this.addGravityPathControls(panel, selectionGroup, selectedPoints, multiedit)

                let strengthHint = null
                const strengthHintText = () =>
                {
                    let percents = selectedPoints.map(p => Gravity.getGravityStrengthPercent(p))
                    if (!percents.every(p => p === percents[0]))
                        return "= (mixed) of normal gravity"

                    return "= " + (Math.round(percents[0] * 10) / 10) + "% of normal gravity" + (selectedPoints.every(p => Number(p.setting1) === 0) ? " (0 = normal)" : "")
                }

                panel.addSelectionNumericInput(selectionGroup, "Strength (x1000, 1300 = normal)", 0, 0xffff, selectedPoints.map(p => p.setting1), 1.0, 10.0, enabled, multiedit, (x, i) => {
                    this.window.setNotSaved()
                    selectedPoints[i].setting1 = x
                    if (strengthHint != null)
                        strengthHint.innerHTML = strengthHintText()
                })
                strengthHint = panel.addText(selectionGroup, strengthHintText()) || null

                panel.addSelectionNumericInput(selectionGroup, "Transition Frames (0 = 10)", 0, 0xffff, selectedPoints.map(p => p.setting2), 1.0, 1.0, enabled, multiedit, (x, i) => { this.window.setNotSaved(); selectedPoints[i].setting2 = x })

                // Path gates show the chain's effective value (the whole chain is one field)
                let nodes = this.data.areaPoints.nodes
                let resets = selectedPoints.map(p => Gravity.isGravityPathGate(p) ? Gravity.getGravityChainReset(nodes, nodes.indexOf(p)) : Gravity.getGravityReset(p))
                panel.addSelectionDropdown(selectionGroup, "Gravity Resets", resets, Gravity.gravityResetOptions, enabled, multiedit, (x, i) => {
                    this.window.setNotSaved()
                    Gravity.setGravityReset(nodes, selectedPoints[i], x)
                    if (i == selectedPoints.length - 1)
                        this.refreshPanels()
                })
                let resetHelp = (resets.every(r => r === resets[0]) ? Gravity.gravityResetHelp[resets[0] ? 1 : 0] : "Mixed reset behaviours selected.")
                panel.addText(selectionGroup, "<em>" + resetHelp + (selectedPoints.some(p => Gravity.isGravityPathGate(p)) ? " Applies to the whole chain." : "") + "</em>")

                let cameras = selectedPoints.map(p => Gravity.isGravityPathGate(p) ? Gravity.getGravityChainCamera(nodes, nodes.indexOf(p)) : Gravity.getGravityCamera(p))
                panel.addSelectionDropdown(selectionGroup, "Camera", cameras, Gravity.gravityCameraOptions, enabled, multiedit, (x, i) => {
                    this.window.setNotSaved()
                    Gravity.setGravityCamera(nodes, selectedPoints[i], x)
                    if (i == selectedPoints.length - 1)
                        this.refreshPanels()
                })
                let cameraHelp = (cameras.every(c => c === cameras[0]) ? Gravity.gravityCameraHelp[cameras[0] ? 1 : 0] : "Mixed camera behaviours selected.")
                panel.addText(selectionGroup, "<em>" + cameraHelp + (selectedPoints.some(p => Gravity.isGravityPathGate(p)) ? " Applies to the whole chain." : "") + "</em>")
                panel.addText(selectionGroup, "<em>Higher Priority wins where gravity zones overlap.</em>")
                break
            }
		}
    }


    // Path gates: "Next Gate" link and "Extend Chain"
    addGravityPathControls(panel, selectionGroup, selectedPoints, multiedit)
    {
        let nodes = this.data.areaPoints.nodes
        let selectedIndices = selectedPoints.map(p => nodes.indexOf(p))

        let nextOptions = [{ str: "None (end of chain)", value: Gravity.GRAVITY_PATH_END }]
        for (let i = 0; i < nodes.length; i++)
        {
            // A gate can't link to itself
            if (Gravity.isGravityPathGate(nodes[i]) && !(selectedIndices.length == 1 && selectedIndices[0] == i))
                nextOptions.push({ str: "AREA " + i + " (0x" + i.toString(16) + ")", value: i })
        }

        let nextValues = selectedIndices.map(i => { let next = Gravity.getGravityPathNextIndex(nodes, i); return (next >= 0 ? next : Gravity.GRAVITY_PATH_END) })
        panel.addSelectionDropdown(selectionGroup, "Next Gate", nextValues, nextOptions, true, multiedit, (x, i) => {
            this.window.setNotSaved()
            Gravity.setGravityPathNext(nodes, selectedPoints[i], x)
            if (i == selectedPoints.length - 1)
                this.refreshPanels()
        })

        let brokenLinks = selectedPoints.filter((p, k) => Number(p.enemyIndex) !== Gravity.GRAVITY_PATH_END && nextValues[k] === Gravity.GRAVITY_PATH_END)
        if (brokenLinks.length > 0)
            panel.addText(selectionGroup, "<em>Next Gate points to an AREA that isn't a path gate; the chain ends here.</em>")

        if (!multiedit)
            panel.addButton(selectionGroup, "Extend Chain", () => this.extendGravityPathChain())
    }


    // Adds a gate after the selected path gate (inserting it if the gate already had a next gate)
    extendGravityPathChain()
    {
        let selectedPoints = this.data.areaPoints.nodes.filter(p => p.selected)
        if (selectedPoints.length != 1 || !Gravity.isGravityPathGate(selectedPoints[0]))
            return

        if (this.data.areaPoints.nodes.length >= this.data.areaPoints.maxNodes)
        {
            alert("KMP error!\n\nMaximum number of points surpassed (" + this.data.areaPoints.maxNodes + ")")
            return
        }

        let newPoint = Gravity.extendGravityPathChain(this.data.areaPoints, selectedPoints[0])
        if (newPoint == null)
            return

        for (let point of this.data.areaPoints.nodes)
            point.selected = false

        newPoint.hidden = false
        newPoint.selected = true
        newPoint.moveOrigin = newPoint.pos

        this.refresh()
        this.window.setNotSaved()
        this.window.setUndoPoint()
    }


    refresh()
	{
		super.refresh()
		
		for (let point of this.data.areaPoints.nodes)
		{
            point.rendererArea = new GfxNodeRendererTransform()
				.attach(this.scene.root)
				.setModel(this.getAreaModel(point))
				.setMaterial(this.viewer.material)
				
            this.renderers.push(point.rendererArea)
		}

		// Solid volume of the stretches between linked path gates (model is rebuilt when the gates change)
		this.pathVolumeKey = null
		this.pathVolumeRenderer = new GfxNodeRendererTransform()
			.attach(this.scene.root)
			.setMaterial(this.viewer.material)
			.setEnabled(false)
		this.renderers.push(this.pathVolumeRenderer)

		this.refreshPanels()
	}


	destroy()
	{
		super.destroy()
		this.stopGravityAnimation()
	}


	// Gravity fields (and everything that draws or edits them) only show with RR features on
	gravityEnabled()
	{
		return !!this.viewer.cfg.enableRrFeatures
	}


	// With RR features off a gravity field is drawn like any other AREA (its native shape)
	getAreaModel(point)
	{
		if (this.gravityEnabled() && Gravity.isGravityArea(point))
		{
			switch (Gravity.getGravityVolume(point))
			{
				case Gravity.GravityVolume.Box: return this.modelAreaBox
				case Gravity.GravityVolume.Cylinder: return this.modelAreaCylinder
				case Gravity.GravityVolume.Sphere: return this.modelAreaSphere
			}
		}
		return (Number(point.shape) === 1 ? this.modelAreaCylinder : this.modelAreaBox)
	}


    toggleAllSelectionByType()
	{
		let selectedPoints = this.data.areaPoints.nodes.filter(p => p.selected)
		
		for (let point of this.data.areaPoints.nodes)
			point.selected = (selectedPoints.find(p => p.type == point.type) != null)
		
		this.refreshPanels()
	}


    onKeyDown(ev)
	{
		if (super.onKeyDown(ev))
			return true
		
		switch (ev.key)
		{
			case "T":
			case "t":
				this.toggleAllSelectionByType()
				return true
		}
		
		return false
	}


	onMouseDown(ev, x, y, cameraPos, ray, hit, distToHit, mouse3DPos)
	{
		super.onMouseDown(ev, x, y, cameraPos, ray, hit, distToHit, mouse3DPos)

		if (ev.altKey)
		{
			let newPointIndex = this.data.areaPoints.nodes.findIndex(p => p.selected)
			if (newPointIndex > 0)
			{
				this.data.areaPoints.nodes[newPointIndex].isRendered = true
				this.refresh()
			}
		}
	}


	// AREA model space -> world space matrix (row-vector convention, same as the drawn volume)
	getAreaMatrix(point)
	{
		return Mat4.scale(point.scale.x, point.scale.z, point.scale.y)
			.mul(Mat4.rotation(new Vec3(0, 0, 1), 90 * Math.PI / 180))
			.mul(this.getAreaDirectionMatrix(point))
	}


	getAreaDirectionMatrix(point)
	{
		// Rotation shared with the gravity path gate frames
		return Gravity.getAreaRotationMatrix(point)
			.mul(Mat4.translation(point.pos.x, point.pos.y, point.pos.z))
	}


	isGravityFlowVisible(point)
	{
		return this.gravityEnabled() && this.viewer.cfg.enableGravityFieldRender !== false && Gravity.isGravityArea(point) && !this.isPointHidden(point)
	}


	// Builds this frame's world-space gravity guide lines: the volume outline plus an outline
	// that sweeps through the volume along gravity
	updateGravityFlowLines(timeSeconds)
	{
		let nodes = this.data.areaPoints.nodes
		let gravityPoints = nodes.filter(p => this.isGravityFlowVisible(p))
		if (gravityPoints.length == 0)
			return 0

		const modeColors =
		[
			[0.3, 0.8, 1.0],   // parallel
			[0.4, 1.0, 0.55],  // point attract
			[1.0, 0.5, 0.85],  // point repel
			[0.4, 1.0, 0.55],  // axis attract
			[1.0, 0.5, 0.85],  // axis repel
			[0.72, 0.62, 1.0], // path (gate chain)
		]

		// Sweep progress in [0, 1]; sweeps faster for stronger fields (normal gravity = one sweep every 2.4 s)
		const sweepPhase = (strength) =>
		{
			let strengthRatio = Math.max(0.1, Math.min(10, strength / Gravity.GRAVITY_NORMAL_STRENGTH))
			let period = 2.4 / Math.sqrt(strengthRatio)
			return (timeSeconds / period) % 1
		}

		let lines = []
		for (let point of gravityPoints)
		{
			// Path gates are drawn per chain below
			if (Gravity.isGravityPathGate(point))
				continue

			let m = this.getAreaMatrix(point).m
			const toWorld = (local) =>
			{
				let v = Gravity.gravityLocalToModel(local)
				return new Vec3(
					v.x * m[0][0] + v.y * m[1][0] + v.z * m[2][0] + m[3][0],
					v.x * m[0][1] + v.y * m[1][1] + v.z * m[2][1] + m[3][1],
					v.x * m[0][2] + v.y * m[1][2] + v.z * m[2][2] + m[3][2])
			}

			let color = modeColors[Gravity.getGravityMode(point)]
			let selected = (point.selected ? 1 : 0)

			let outlineColor = [color[0], color[1], color[2], 0.45 + 0.4 * selected]
			for (let [a, b] of Gravity.buildGravityVolumeOutline(point))
				lines.push({ start: toWorld(a), end: toWorld(b), width: 1.5 + 0.5 * selected, color: outlineColor })

			let t = sweepPhase(Gravity.getGravityStrength(point))
			// Fade in/out at both ends of the sweep
			let fade = Math.sin(Math.PI * t)
			let pulseColor = [
				color[0] + (1 - color[0]) * 0.35,
				color[1] + (1 - color[1]) * 0.35,
				color[2] + (1 - color[2]) * 0.35,
				(0.55 + 0.3 * selected) * fade]

			for (let [a, b] of Gravity.buildGravityPulse(point, t))
				lines.push({ start: toWorld(a), end: toWorld(b), width: 2, color: pulseColor })
		}

		// Path gates: gate rectangles with a forward chevron, faint loft edges between linked gates,
		// and one sheet per chain sweeping from the top of the gates to their bottom (game space -> world)
		let pathColor = modeColors[Gravity.GravityMode.Path]
		let pathGuide = Gravity.buildGravityPathGuide(nodes, {
			isVisible: (i) => this.isGravityFlowVisible(nodes[i]),
			sweepPhase: (chain) => sweepPhase(chain.reduce((sum, i) => sum + Gravity.getGravityStrength(nodes[i]), 0) / chain.length),
		})

		for (let group of pathGuide)
		{
			let selected = (group.indices.some(i => nodes[i].selected) ? 1 : 0)
			let width = 1.5 + 0.5 * selected
			let color = [pathColor[0], pathColor[1], pathColor[2], 0.45 + 0.4 * selected]

			if (group.kind == "loft")
			{
				width = 1
				color = [pathColor[0], pathColor[1], pathColor[2], 0.25 + 0.25 * selected]
			}
			else if (group.kind == "sweep")
			{
				width = 1.5
				color = [
					pathColor[0] + (1 - pathColor[0]) * 0.35,
					pathColor[1] + (1 - pathColor[1]) * 0.35,
					pathColor[2] + (1 - pathColor[2]) * 0.35,
					(0.55 + 0.3 * selected) * Math.sin(Math.PI * group.tau)]
			}

			for (let [a, b] of group.segments)
				lines.push({ start: Gravity.gameToEditor(a), end: Gravity.gameToEditor(b), width, color })
		}

		this.gravityFlow.setLines(lines)
		return gravityPoints.length
	}


	drawGravityFlow()
	{
		let count = this.updateGravityFlowLines((performance.now() / 1000) % 3600)
		if (count == 0)
		{
			this.stopGravityAnimation()
			return
		}

		let camera = this.viewer.getCurrentCamera()
		let cameraPos = this.viewer.getCurrentCameraPosition()
		let viewDir = this.viewer.cameraFocus.sub(cameraPos)
		viewDir = (viewDir.magn() > 0.0001 ? viewDir.normalize() : new Vec3(0, 0, 1))
		let ortho = !!this.viewer.cfg.useOrthoProjection

		this.gravityFlow.draw({
			view: camera.view,
			projection: camera.projection,
			pos: cameraPos,
			viewDir,
			ortho,
			// World units per screen pixel (perspective: at unit distance; matches Viewer.render projections)
			pixelWorld: (ortho ?
				this.viewer.cameraDist / 500 :
				2 * Math.tan(30 * Math.PI / 180) / Math.max(1, this.viewer.height)),
		})

		this.scheduleGravityAnimation()
	}


	// Keep re-rendering while animated gravity guides are on screen; stops by itself otherwise
	scheduleGravityAnimation()
	{
		if (this.gravityAnimFrame != null)
			return

		const raf = globalThis.requestAnimationFrame
		if (typeof raf !== "function")
			return

		this.gravityAnimFrame = raf(() =>
		{
			this.gravityAnimFrame = null
			if (this.viewer.currentSubviewer === this)
				this.viewer.render()
		})
	}


	stopGravityAnimation()
	{
		if (this.gravityAnimFrame == null)
			return

		if (typeof globalThis.cancelAnimationFrame === "function")
			globalThis.cancelAnimationFrame(this.gravityAnimFrame)

		this.gravityAnimFrame = null
	}


	// Shows the solid volume between the linked gates of every rendered path chain
	updatePathVolume(renderedGates)
	{
		let nodes = this.data.areaPoints.nodes
		let gates = new Set([...renderedGates].filter(i => !this.isPointHidden(nodes[i])))
		let frames = Gravity.getGravityPathGateFrames(nodes)
		let key = [...gates].map(i =>
		{
			let f = frames.get(i)
			return [i, nodes[i].enemyIndex, f.origin.x, f.origin.y, f.origin.z, f.q.x, f.q.y, f.q.z, f.q.w, f.halfWidth, f.height].join(",")
		}).join(";")

		if (key !== this.pathVolumeKey)
		{
			this.pathVolumeKey = key

			let tris = Gravity.buildGravityPathVolume(nodes, gates)
			if (tris.length == 0)
				this.pathVolumeRenderer.setModel(null)
			else
			{
				let builder = new ModelBuilder()
				for (let [a, b, c] of tris)
					builder.addTri(Gravity.gameToEditor(a), Gravity.gameToEditor(b), Gravity.gameToEditor(c))
				
				this.pathVolumeRenderer.setModel(builder.makeDoubleSided().calculateNormals().makeModel(this.viewer.gl))
			}
		}

		this.pathVolumeRenderer
			.setCustomMatrix(Mat4.identity())
			.setDiffuseColor([0.35, 0.6, 1, 0.3])
			.setEnabled(this.pathVolumeKey !== "" && this.pathVolumeRenderer.model != null)
	}


	drawAfterModel()
	{
		let nodes = this.data.areaPoints.nodes
		let gravityOn = this.gravityEnabled()
		let pathRendered = (gravityOn ? Gravity.getGravityPathRenderedGates(nodes) : new Set())
		this.updatePathVolume(pathRendered)

		for (let point of this.data.areaPoints.nodes)
		{
			let pointHidden = this.isPointHidden(point)
			let scale = (this.hoveringOverPoint == point ? 1.5 : 1) * this.viewer.getElementScale(point.pos)
			
			point.renderer
				.setTranslation(point.pos)
				.setScaling(new Vec3(scale, scale, scale))
				.setDiffuseColor([1, 0.5, 0, 1])
				.setEnabled(!pointHidden)
				
			point.rendererSelected
				.setTranslation(point.pos)
				.setScaling(new Vec3(scale, scale, scale))
				.setDiffuseColor([1, 0.7, 0, 1])
				.setEnabled(!pointHidden && point.selected)
				
			point.rendererSelectedCore
				.setDiffuseColor([1, 0.5, 0, 1])
				
            let pointScale = Mat4.scale(scale, scale / 1.5, scale / 1.5)
			let matrixDirection = this.getAreaDirectionMatrix(point)
				
			point.rendererDirection
				.setCustomMatrix(pointScale.mul(matrixDirection))
				.setDiffuseColor([1, 0.7, 0, 1])
				.setEnabled(!pointHidden && this.viewer.cfg.enableRotationRender)
				
			point.rendererDirectionArrow
				.setCustomMatrix(pointScale.mul(matrixDirection))
				.setDiffuseColor([1, 0.35, 0, 1])
				.setEnabled(!pointHidden && this.viewer.cfg.enableRotationRender)
				
			point.rendererDirectionUp
				.setCustomMatrix(pointScale.mul(matrixDirection))
				.setDiffuseColor([0.75, 0.5, 0, 1])
				.setEnabled(!pointHidden && this.viewer.cfg.enableRotationRender)

            point.rendererArea
                .setModel(this.getAreaModel(point))
                .setCustomMatrix(this.getAreaMatrix(point))
                .setDiffuseColor(gravityOn && Gravity.isGravityArea(point) ? [0.35, 0.6, 1, 0.3] : [1, 0.7, 0, 0.5])
                .setEnabled(!pointHidden && (point.isRendered || pathRendered.has(nodes.indexOf(point))))
		}

		// Drawn before the area volumes (depth-tested against the course only) so they show through the translucent volumes
		this.drawGravityFlow()
		
		this.scene.render(this.viewer.gl, this.viewer.getCurrentCamera())
		this.sceneAfter.clearDepth(this.viewer.gl)
		this.sceneAfter.render(this.viewer.gl, this.viewer.getCurrentCamera())
	}
}


if (module)
	module.exports = { ViewerAreas }
