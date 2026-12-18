import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

const $ = (sel, el = document) => el.querySelector(sel)
const esc = (s) =>
	String(s).replace(
		/[&<>"]/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
	)
const css = (name) =>
	getComputedStyle(document.documentElement).getPropertyValue(name).trim()

const FEATURES = await fetch('index.json').then((r) => r.json())
const MODELS = Object.fromEntries(FEATURES.map((f) => [f.key, f.title]))
// A feature switch re-imports this module with ?feature=, because the page may sit in a frame where neither a hash change nor a reload reaches it.
const pristine = (window.atlasPristine ??= document.body.innerHTML)
const asked =
	new URL(import.meta.url).searchParams.get('feature') ?? location.hash.slice(1)
const modelName = asked in MODELS ? asked : FEATURES[0].key
const data = await fetch(`${modelName}.json`).then((r) => r.json())

// ---------------------------------------------------------------- the model

const D = data.dims
const radix = D.map((d) => d.values.length)
const stride = radix.map((_, i) =>
	radix.slice(i + 1).reduce((a, b) => a * b, 1)
)
const coord = (s, d) => Math.floor(s / stride[d]) % radix[d]
const CLASSES = data.classes
const cls = Uint8Array.from(data.cls, Number)
const loadBearing = Uint8Array.from(data.loadBearing, Number)
const K = Object.fromEntries(CLASSES.map((c, i) => [c, i]))

const INFO = {
	db: {
		name: 'Rejected by the database',
		basis:
			'Breaks a constraint. Postgres refuses the commit, whatever the app does.',
	},
	dbwall: {
		name: 'Behind a database wall',
		basis:
			'A legal row, but every way in passes through a commit the database refuses.',
	},
	tested: {
		name: 'Held back by tested code',
		basis: 'Unreachable while the guards that have a unit test hold.',
	},
	nopath: {
		name: 'No path',
		basis:
			'No action in the model produces it, even with every guard off. Rests on the model listing every code path.',
	},
	untested: {
		name: 'Held back by untested code',
		basis: 'Reachable the moment one check with no test is wrong.',
	},
	ok: {
		name: 'Reachable',
		basis: 'The model walks here from the initial state.',
		solid: true,
	},
	bad: {
		name: 'Reachable and wrong',
		basis: 'The model walks here, and it breaks an invariant.',
		solid: true,
	},
	breach: {
		name: 'Reached on the real database',
		basis:
			'The spec says unreachable. The hammer got here anyway, on real Postgres.',
		solid: true,
	},
}
// strongest evidence first
const ORDER = [
	'db',
	'dbwall',
	'tested',
	'nopath',
	'untested',
	'ok',
	'bad',
	'breach',
].filter((c) => data.counts[c] > 0)
const SOLID = ['bad', 'breach', 'ok']
const EXCLUDED = ORDER.filter((c) => !INFO[c].solid)
const color = Object.fromEntries(CLASSES.map((c) => [c, css(`--c-${c}`)]))

const graphs = {}
function graph(name) {
	if (graphs[name]) return graphs[name]
	const flat = data.graphs[name]
	const out = new Map()
	for (let i = 0; i < flat.length; i += 3) {
		if (!out.has(flat[i])) out.set(flat[i], [])
		out.get(flat[i]).push([flat[i + 1], flat[i + 2]])
	}
	const prev = new Map([[data.init, null]])
	const queue = [data.init]
	for (let h = 0; h < queue.length; h++)
		for (const [v, a] of out.get(queue[h]) ?? [])
			if (!prev.has(v)) {
				prev.set(v, [queue[h], a])
				queue.push(v)
			}
	return (graphs[name] = { out, prev, order: queue })
}
function pathTo(name, s) {
	const g = graph(name)
	if (!g.prev.has(s)) return null
	const steps = []
	for (let cur = s; g.prev.get(cur); cur = g.prev.get(cur)[0])
		steps.push({
			from: g.prev.get(cur)[0],
			to: cur,
			action: g.prev.get(cur)[1],
		})
	return steps.toReversed()
}

// [graph with the defense off, graph with it on, kind of guard that was off]
const LADDER = {
	untested: ['noUntested', 'full', 'untested'],
	tested: ['noApp', 'noUntested', 'tested'],
	dbwall: ['nothing', 'noApp', 'db'],
}
function explain(s) {
	const c = CLASSES[cls[s]]
	if (c === 'ok' || c === 'bad') return { c, path: pathTo('full', s) }
	if (c === 'nopath' || c === 'breach') return { c }
	if (c === 'db') {
		if (!loadBearing[s]) return { c }
		const path = pathTo('noDb', s)
		return {
			c,
			path,
			blocked: path.findIndex((st) => !graph('full').prev.has(st.to)),
			kind: 'db',
		}
	}
	const [weak, strong, kind] = LADDER[c]
	const path = pathTo(weak, s)
	return {
		c,
		path,
		blocked: path.findIndex((st) => !graph(strong).prev.has(st.to)),
		kind,
	}
}
// nearest state of a kind, by steps from the initial state in the given graph
const nearest = (name, test) => graph(name).order.find(test)

// ---------------------------------------------------------------- the view

const AXES = ['x', 'y', 'z', 'w']
const dimIndex = (name) => D.findIndex((d) => d.name === name)
const view = {
	axes: Object.fromEntries(
		['x', 'y', 'z', 'w'].map((a) => [
			a,
			data.view?.[a] ? dimIndex(data.view[a]) : -1,
		])
	),
	allowed: D.map((d) => d.values.map(() => true)),
	shown: Object.fromEntries(CLASSES.map((c) => [c, true])),
	wMode: 'row',
	edges: true,
	selState: null,
	selCell: null,
}
const axisOf = (d) => AXES.find((a) => view.axes[a] === d) ?? null
const size = (a) => (view.axes[a] < 0 ? 1 : radix[view.axes[a]])

let cells = []
let stateCell = new Int32Array(data.total)

function computeCells() {
	const byKey = new Map()
	cells = []
	stateCell.fill(-1)
	const at = (s, a) => (view.axes[a] < 0 ? 0 : coord(s, view.axes[a]))
	for (let s = 0; s < data.total; s++) {
		if (!D.every((_, d) => view.allowed[d][coord(s, d)])) continue
		const x = at(s, 'x'),
			y = at(s, 'y'),
			z = at(s, 'z'),
			w = at(s, 'w')
		const key = ((x * 8 + y) * 8 + z) * 8 + w
		let i = byKey.get(key)
		if (i === undefined) {
			i = cells.length
			byKey.set(key, i)
			cells.push({
				i,
				x,
				y,
				z,
				w,
				states: [],
				counts: Array.from(CLASSES, () => 0),
			})
		}
		cells[i].states.push(s)
		cells[i].counts[cls[s]]++
		stateCell[s] = i
	}
	for (const cell of cells) {
		const n = cell.states.length
		const reach = SOLID.reduce((sum, c) => sum + (cell.counts[K[c]] ?? 0), 0)
		cell.core = SOLID.find((c) => view.shown[c] && cell.counts[K[c]]) ?? null
		cell.shell = null
		let most = 0
		for (const c of EXCLUDED)
			if (view.shown[c] && cell.counts[K[c]] > most) {
				most = cell.counts[K[c]]
				cell.shell = c
			}
		const { pos, scale } = place(cell)
		cell.pos = pos
		cell.unit = scale
		cell.coreSize =
			(cell.shell ? 0.2 + 0.34 * Math.sqrt(reach / n) : 0.56) * scale
		cell.shellSize = (cell.core ? 0.82 : 0.52) * scale
	}
}

const GAP = 1.6
function place(cell) {
	const nx = size('x'),
		ny = size('y'),
		nz = size('z'),
		nw = size('w')
	const p = new THREE.Vector3(
		cell.x - (nx - 1) / 2,
		cell.y - (ny - 1) / 2,
		cell.z - (nz - 1) / 2
	)
	if (nw === 1) return { pos: p, scale: 1 }
	if (view.wMode === 'row') {
		p.x += (cell.w - (nw - 1) / 2) * (nx - 1 + GAP + 1)
		return { pos: p, scale: 1 }
	}
	// a hypercube drawn in perspective along w: far slices sit inside near ones
	const scale = 1 / (1 + 0.85 * (nw - 1 - cell.w))
	return { pos: p.multiplyScalar(scale * 1.7), scale: scale * 1.25 }
}

// ---------------------------------------------------------------- the scene

const stage = $('#stage')
const canvas = $('#gl')
let renderer
try {
	renderer = new THREE.WebGPURenderer({ canvas, antialias: true })
	await renderer.init()
} catch (err) {
	stage.insertAdjacentHTML(
		'beforeend',
		`<div class="fail">This browser could not start WebGPU or WebGL 2, so the lattice cannot be drawn. The findings and counts beside it still hold.</div>`
	)
	console.error(err)
}
const isGpu = !!renderer?.backend?.isWebGPUBackend
$('#backend').textContent = renderer
	? isGpu
		? 'WEBGPU'
		: 'WEBGL 2 FALLBACK'
	: 'NO GPU'
$('#backend').classList.toggle('on', isGpu)

const scene = new THREE.Scene()
scene.background = new THREE.Color(css('--ink'))
const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200)
camera.position.set(7.5, 5.2, 10.5)
const controls = new OrbitControls(camera, canvas)
controls.enableDamping = true
controls.dampingFactor = 0.08
const still = matchMedia('(prefers-reduced-motion: reduce)').matches
controls.autoRotate = !still
controls.autoRotateSpeed = 0.55
canvas.addEventListener('pointerdown', () => (controls.autoRotate = false), {
	once: true,
})

scene.add(new THREE.AmbientLight(0xffffff, 1.5))
const sun = new THREE.DirectionalLight(0xfff4dd, 2.4)
sun.position.set(4, 7, 5)
scene.add(sun)

const world = new THREE.Group()
const marks = new THREE.Group()
scene.add(world, marks)

const box = new THREE.BoxGeometry(1, 1, 1)
const boxEdges = new THREE.EdgesGeometry(box).attributes.position.array
let pickables = []
let pulsing = []
let labels = []

function clear(group) {
	// A copy: remove() edits group.children while the loop reads it.
	for (const child of group.children.slice()) {
		group.remove(child)
		if (child.geometry !== box) child.geometry?.dispose()
		child.material?.dispose()
	}
}

function instanced(list, sizeOf, material) {
	const mesh = new THREE.InstancedMesh(box, material, list.length)
	const m = new THREE.Matrix4()
	list.forEach((cell, i) => {
		const k = sizeOf(cell)
		m.makeScale(k, k, k).setPosition(cell.pos)
		mesh.setMatrixAt(i, m)
	})
	mesh.userData.cells = list
	world.add(mesh)
	pickables.push(mesh)
	return mesh
}

function wireBoxes(list, sizeOf, hex, opacity) {
	const pos = new Float32Array(list.length * boxEdges.length)
	list.forEach((cell, i) => {
		const k = sizeOf(cell)
		for (let j = 0; j < boxEdges.length; j += 3) {
			pos[i * boxEdges.length + j] = boxEdges[j] * k + cell.pos.x
			pos[i * boxEdges.length + j + 1] = boxEdges[j + 1] * k + cell.pos.y
			pos[i * boxEdges.length + j + 2] = boxEdges[j + 2] * k + cell.pos.z
		}
	})
	const geo = new THREE.BufferGeometry()
	geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
	return new THREE.LineSegments(
		geo,
		new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity })
	)
}

function arcCurve(a, b) {
	const d = b.clone().sub(a)
	const up =
		Math.abs(d.clone().normalize().y) > 0.95
			? new THREE.Vector3(1, 0, 0)
			: new THREE.Vector3(0, 1, 0)
	const side = d.clone().cross(up).normalize()
	const mid = a
		.clone()
		.add(b)
		.multiplyScalar(0.5)
		.addScaledVector(side, 0.1 + 0.14 * d.length())
	return new THREE.QuadraticBezierCurve3(a, mid, b)
}

function tube(a, b, hex) {
	const curve = arcCurve(a, b)
	const material = new THREE.MeshBasicMaterial({
		color: hex,
		transparent: true,
		depthTest: false,
	})
	const group = [
		new THREE.Mesh(new THREE.TubeGeometry(curve, 20, 0.035, 8), material),
	]
	const head = new THREE.Mesh(
		new THREE.ConeGeometry(0.11, 0.3, 12),
		material.clone()
	)
	head.position.copy(curve.getPoint(0.72))
	head.quaternion.setFromUnitVectors(
		new THREE.Vector3(0, 1, 0),
		curve.getTangent(0.72).normalize()
	)
	group.push(head)
	return group
}

function arcs(pairs, from, to, opacity) {
	const pos = []
	const col = []
	const c0 = new THREE.Color(from),
		c1 = new THREE.Color(to),
		c = new THREE.Color()
	for (const [a, b] of pairs) {
		const pts = arcCurve(a, b).getPoints(12)
		for (let i = 0; i < pts.length - 1; i++)
			for (const j of [i, i + 1]) {
				pos.push(pts[j].x, pts[j].y, pts[j].z)
				c.copy(c0).lerp(c1, Math.pow(j / (pts.length - 1), 1.6))
				col.push(c.r, c.g, c.b)
			}
	}
	const geo = new THREE.BufferGeometry()
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
	geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
	return new THREE.LineSegments(
		geo,
		new THREE.LineBasicMaterial({
			vertexColors: true,
			transparent: true,
			opacity,
		})
	)
}

let fitted = ''
function rebuild() {
	computeCells()
	clear(world)
	pickables = []
	pulsing = []

	for (const c of SOLID) {
		const list = cells.filter((cell) => cell.core === c)
		if (!list.length) continue
		const mesh = instanced(
			list,
			(cell) => cell.coreSize,
			new THREE.MeshLambertMaterial({ color: color[c] })
		)
		if (c !== 'ok') pulsing.push(mesh)
		else
			world.add(
				wireBoxes(list, (cell) => cell.coreSize * 1.002, css('--ink'), 0.55)
			)
	}
	for (const c of EXCLUDED) {
		const list = cells.filter((cell) => cell.shell === c)
		if (!list.length) continue
		instanced(
			list,
			(cell) => cell.shellSize,
			new THREE.MeshBasicMaterial({
				color: color[c],
				transparent: true,
				opacity: c === 'untested' ? 0.2 : 0.1,
				depthWrite: false,
			})
		)
		world.add(
			wireBoxes(
				list,
				(cell) => cell.shellSize,
				color[c],
				c === 'nopath' ? 0.35 : 0.6
			)
		)
	}

	if (view.edges) {
		const seen = new Set()
		const pairs = []
		const flat = data.graphs.full
		for (let i = 0; i < flat.length; i += 3) {
			const a = stateCell[flat[i]],
				b = stateCell[flat[i + 1]]
			if (a < 0 || b < 0 || a === b || !cells[a].core || !cells[b].core)
				continue
			const key = a * 4096 + b
			if (seen.has(key)) continue
			seen.add(key)
			pairs.push([cells[a].pos, cells[b].pos])
		}
		if (pairs.length) world.add(arcs(pairs, css('--rule'), css('--paper'), 0.7))
	}

	// floor graticule
	const ext = extent()
	const span = Math.ceil(Math.max(ext.x, ext.z) + 3)
	const grid = new THREE.GridHelper(span, span, css('--rule'), css('--rule'))
	grid.position.y = -ext.y / 2 - 1.1
	grid.material.transparent = true
	grid.material.opacity = 0.35
	world.add(grid)

	buildLabels()
	drawMarks()

	const shape = AXES.map((a) => view.axes[a]).join() + view.wMode
	if (shape !== fitted) {
		fitted = shape
		frame()
	}
}

function frame() {
	const ext = extent()
	const r =
		Math.hypot(ext.x, ext.y, ext.z) / 2 + (camera.aspect < 1 ? 2.8 : 1.8)
	const half = Math.tan((camera.fov * Math.PI) / 360)
	const dist = r / Math.sin(Math.atan(half * Math.min(1, camera.aspect)))
	camera.position.sub(controls.target).setLength(dist)
	controls.target.set(0, 0, 0)
	controls.maxDistance = dist * 3
	controls.minDistance = 2
}

function extent() {
	const b = new THREE.Box3()
	for (const cell of cells) b.expandByPoint(cell.pos)
	const v = new THREE.Vector3()
	if (!b.isEmpty()) b.getSize(v)
	return v
}

// ---------------------------------------------------------------- labels

function buildLabels() {
	const host = $('#labels')
	host.textContent = ''
	labels = []
	const add = (text, pos, kind = '') => {
		const el = document.createElement('span')
		el.textContent = text
		if (kind) el.className = kind
		host.append(el)
		labels.push({ el, pos })
	}
	const nx = size('x'),
		ny = size('y'),
		nz = size('z'),
		nw = size('w')
	const nested = nw > 1 && view.wMode === 'nest'
	const blocks = nw > 1 && view.wMode === 'row' ? nw : 1
	// the frame is drawn around the outermost (or first) block
	const probe = place({ x: 0, y: 0, z: 0, w: nested ? nw - 1 : 0 })
	const u = nested ? (probe.scale * 1.7) / 1.25 : 1
	const origin = probe.pos
	const off = 0.95
	const far = {
		x: origin.x + (nx - 1) * u,
		y: origin.y + (ny - 1) * u,
		z: origin.z + (nz - 1) * u,
	}
	const name = (a) => D[view.axes[a]].name
	const val = (a, i) => D[view.axes[a]].values[i]
	const keep = (a, i) => view.allowed[view.axes[a]][i]

	if (view.axes.x >= 0) {
		for (let i = 0; i < nx; i++)
			if (keep('x', i))
				add(
					val('x', i),
					new THREE.Vector3(origin.x + i * u, origin.y - off, far.z + off)
				)
		add(
			`${name('x')} →`,
			new THREE.Vector3(
				(origin.x + far.x) / 2,
				origin.y - off * 1.7,
				far.z + off * 1.7
			),
			'dim'
		)
	}
	if (view.axes.y >= 0) {
		for (let i = 0; i < ny; i++)
			if (keep('y', i))
				add(
					val('y', i),
					new THREE.Vector3(origin.x - off, origin.y + i * u, far.z + off)
				)
		add(
			`${name('y')} ↑`,
			new THREE.Vector3(origin.x - off, far.y + off, far.z + off),
			'dim'
		)
	}
	if (view.axes.z >= 0) {
		for (let i = 0; i < nz; i++)
			if (keep('z', i))
				add(
					val('z', i),
					new THREE.Vector3(origin.x - off, origin.y - off, origin.z + i * u)
				)
		add(
			`${name('z')} ↗`,
			new THREE.Vector3(
				origin.x - off * 1.8,
				origin.y - off * 1.7,
				(origin.z + far.z) / 2
			),
			'dim'
		)
	}
	if (nw > 1)
		for (let i = 0; i < nw; i++) {
			if (!keep('w', i)) continue
			const p = place({ x: (nx - 1) / 2, y: ny - 1, z: (nz - 1) / 2, w: i })
			const lift = nested ? 0.45 * p.scale : 1.0
			add(
				`${name('w')} = ${val('w', i)}`,
				p.pos.clone().add(new THREE.Vector3(0, lift, 0)),
				'w'
			)
		}
	void blocks
}

const projected = new THREE.Vector3()
function placeLabels(w, h) {
	for (const { el, pos } of labels) {
		projected.copy(pos).project(camera)
		const hidden = projected.z > 1
		el.style.display = hidden ? 'none' : ''
		if (!hidden)
			el.style.transform = `translate(-50%, -50%) translate(${((projected.x + 1) / 2) * w}px, ${((1 - projected.y) / 2) * h}px)`
	}
}

// ---------------------------------------------------------------- selection marks

function drawMarks() {
	clear(marks)
	if (view.selState !== null && stateCell[view.selState] >= 0)
		view.selCell = stateCell[view.selState]
	else if (view.selState !== null) view.selCell = null
	const cell = view.selCell === null ? null : cells[view.selCell]
	if (!cell) return
	const k = (cell.shell ? cell.shellSize : cell.coreSize) + 0.1
	const outline = wireBoxes([cell], () => k, css('--paper'), 1)
	outline.material.depthTest = false
	outline.renderOrder = 10
	marks.add(outline)

	if (view.selState === null) return
	const why = explain(view.selState)
	if (!why.path) return
	const hops = []
	why.path.forEach((st, i) => {
		const a = stateCell[st.from],
			b = stateCell[st.to]
		if (a < 0 || b < 0 || a === b) return
		hops.push({
			pair: [cells[a].pos, cells[b].pos],
			blocked: i === why.blocked,
		})
	})
	for (const hop of hops)
		marks.add(
			...tube(
				hop.pair[0],
				hop.pair[1],
				hop.blocked ? color[why.c] : css('--brass')
			)
		)
	for (const mesh of marks.children) mesh.renderOrder = 10
}

// ---------------------------------------------------------------- picking

const ray = new THREE.Raycaster()
const ndc = new THREE.Vector2()
function pick(ev) {
	const r = canvas.getBoundingClientRect()
	ndc.set(
		((ev.clientX - r.left) / r.width) * 2 - 1,
		-((ev.clientY - r.top) / r.height) * 2 + 1
	)
	ray.setFromCamera(ndc, camera)
	const hits = ray.intersectObjects(pickables, false)
	// a solid core wins over the glass in front of it, when both are on the ray
	const hit =
		hits.find(
			(h) => h.object.material.opacity === 1 || !h.object.material.transparent
		) ?? hits[0]
	return hit ? hit.object.userData.cells[hit.instanceId] : null
}

const tip = $('#tip')
const cellName = (cell) =>
	AXES.filter((a) => view.axes[a] >= 0)
		.map((a) => `${D[view.axes[a]].name}=${D[view.axes[a]].values[cell[a]]}`)
		.join('  ')
canvas.addEventListener('pointermove', (ev) => {
	if (ev.pointerType === 'touch' || ev.buttons)
		return (tip.style.display = 'none')
	const cell = pick(ev)
	canvas.style.cursor = cell ? 'pointer' : 'grab'
	if (!cell) return (tip.style.display = 'none')
	const parts = ORDER.filter((c) => cell.counts[K[c]]).map(
		(c) =>
			`<span style="color:${color[c]}">${cell.counts[K[c]]} ${esc(INFO[c].name.toLowerCase())}</span>`
	)
	tip.innerHTML = `<span class="mono">${esc(cellName(cell))}</span>${parts.join('<br>')}`
	tip.style.display = 'block'
	const r = stage.getBoundingClientRect()
	const x = Math.min(ev.clientX - r.left + 14, r.width - tip.offsetWidth - 8)
	const y = Math.min(ev.clientY - r.top + 14, r.height - tip.offsetHeight - 8)
	tip.style.transform = `translate(${x}px, ${y}px)`
})
canvas.addEventListener('pointerleave', () => (tip.style.display = 'none'))
let down = null
canvas.addEventListener(
	'pointerdown',
	(ev) => (down = [ev.clientX, ev.clientY])
)
canvas.addEventListener('pointerup', (ev) => {
	if (!down || Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) > 6)
		return
	const cell = pick(ev)
	if (!cell) return select(null, null)
	// open on the state with the most to say
	const rank = [
		'breach',
		'bad',
		'untested',
		'tested',
		'dbwall',
		'ok',
		'db',
		'nopath',
	]
	const best = cell.states.toSorted(
		(a, b) =>
			rank.indexOf(CLASSES[cls[a]]) - rank.indexOf(CLASSES[cls[b]]) ||
			loadBearing[b] - loadBearing[a] ||
			(pathTo('full', a)?.length ?? 0) - (pathTo('full', b)?.length ?? 0)
	)[0]
	select(cell.i, best)
})

function select(cellIndex, state) {
	view.selCell = cellIndex
	view.selState = state
	drawMarks()
	renderSelection()
}

// Make sure a state is on screen, then select it.
function focus(state) {
	D.forEach((_, d) => {
		if (!view.allowed[d][coord(state, d)]) view.allowed[d].fill(true)
	})
	view.shown[CLASSES[cls[state]]] = true
	view.selState = state
	rebuild()
	renderControls()
	renderSelection()
	if (matchMedia('(max-width: 1080px)').matches)
		stage.scrollIntoView({
			behavior: still ? 'auto' : 'smooth',
			block: 'start',
		})
}

// ---------------------------------------------------------------- panels

const pill = (c) =>
	`<span class="pill${INFO[c].solid ? ' solid' : ''}" style="--c:${color[c]}">${esc(INFO[c].name)}</span>`
const kv = (d, s) =>
	`<span class="kv"><i>${esc(D[d].name)}=</i>${esc(D[d].values[coord(s, d)])}</span>`
const varNames = (dims) => dims.map((d) => D[d].name)
const list = (xs) =>
	xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`

// A model written before the evaluator replaced TLC keeps its runs under `tlc`.
const checkerOf = () => data.checker ?? data.tlc
const checkerName = () => {
	const checker = checkerOf()
	return checker.name ?? checker.checker ?? `TLC build ${checker.version}`
}

function renderControls() {
	const reach = data.counts.ok + data.counts.bad
	$('#sub').innerHTML =
		`<b>${esc(data.spec)}</b> · ${D.length} variables · ${data.total} states · checked by ${esc(checkerName())}`
	$('#models').innerHTML = FEATURES.map(
		(f) =>
			`<a href="#${f.key}" data-feature="${f.key}" title="${esc(f.title)}" aria-current="${f.key === modelName}">${esc(f.label ?? f.key)}</a>`
	).join('')
	$('#models').addEventListener('click', (ev) => {
		const key = ev.target.closest('a')?.dataset.feature
		if (!key) return
		ev.preventDefault()
		if (key === modelName) return
		renderer.setAnimationLoop(null)
		renderer.dispose()
		document.body.innerHTML = pristine
		try {
			history.replaceState(null, '', `#${key}`)
		} catch {}
		import(`./app.js?feature=${key}&n=${Date.now()}`)
	})
	$('#lede').innerHTML =
		`<b>${reach}</b> of <b>${data.total}</b> conceivable states are reachable. Each of the other <b>${data.total - reach}</b> is filed under the strongest thing that keeps it out.`
	$('#bar').innerHTML = ORDER.map(
		(c) =>
			`<i style="flex:${data.counts[c]};background:${color[c]}" title="${esc(INFO[c].name)}: ${data.counts[c]}"></i>`
	).join('')
	$('#legend').innerHTML = ORDER.map(
		(
			c
		) => `<button data-class="${c}" aria-pressed="${view.shown[c]}" class="${INFO[c].solid ? 'solid' : ''}" style="--c:${color[c]}">
			<span class="sw"></span><span class="name">${esc(INFO[c].name)}</span><span class="n">${data.counts[c]}</span>
			<span class="basis">${esc(INFO[c].basis)}</span>
		</button>`
	).join('')
	$('#vars').innerHTML = D.map((d, i) => {
		const cur = axisOf(i)
		const seg = [...AXES, null]
			.map(
				(a) =>
					`<button data-dim="${i}" data-axis="${a ?? ''}" aria-pressed="${cur === a}" aria-label="${a ? `Put ${d.name} on the ${a} axis` : `Fold ${d.name} into cells`}">${a ? a.toUpperCase() : '·'}</button>`
			)
			.join('')
		const chips = d.values
			.map(
				(v, j) =>
					`<button data-dim="${i}" data-value="${j}" aria-pressed="${view.allowed[i][j]}">${esc(v)}</button>`
			)
			.join('')
		return `<div class="var">
			<div class="top"><span class="vname">${esc(d.name)}</span><span class="seg" role="group" aria-label="Axis for ${esc(d.name)}">${seg}</span></div>
			<div class="chips">${chips}</div>
			<span class="about">${esc(d.about)}</span>
		</div>`
	}).join('')
	$('#colophon').innerHTML =
		`${esc(data.note ?? '')} ${esc(checkerName())}, ${checkerOf().runs.length} runs.`
}

$('#legend').addEventListener('click', (ev) => {
	const b = ev.target.closest('button')
	if (!b) return
	view.shown[b.dataset.class] = !view.shown[b.dataset.class]
	rebuild()
	renderControls()
})
$('#vars').addEventListener('click', (ev) => {
	const b = ev.target.closest('button')
	if (!b) return
	const d = Number(b.dataset.dim)
	if ('axis' in b.dataset) {
		const want = b.dataset.axis || null
		const had = axisOf(d)
		if (want === had) return
		if (had) view.axes[had] = want ? view.axes[want] : -1
		if (want) view.axes[want] = d
	} else {
		const j = Number(b.dataset.value)
		const row = view.allowed[d]
		if (row[j] && row.filter(Boolean).length === 1) return
		row[j] = !row[j]
	}
	rebuild()
	renderControls()
	renderSelection()
})
$('#wmode').addEventListener('click', (ev) => {
	const b = ev.target.closest('button')
	if (!b) return
	view.wMode = b.dataset.w
	for (const x of $('#wmode').children) x.setAttribute('aria-pressed', x === b)
	rebuild()
})
$('#edges').addEventListener('click', (ev) => {
	view.edges = !view.edges
	ev.currentTarget.setAttribute('aria-pressed', view.edges)
	rebuild()
})

function renderFindings() {
	const cards = (data.cards ?? []).map((card) => ({
		c: card.c,
		title: card.title,
		body: card.body,
		go: card.state === undefined ? null : [card.go, card.state],
	}))
	const stepNames = (path) =>
		path.map((st) => data.actions[st.action].name).join(' → ')

	for (const inv of data.invariants.filter((i) => !i.holds)) {
		const bit = data.invariants.indexOf(inv)
		const s = nearest('full', (x) => data.invViol[x] & (1 << bit))
		cards.push({
			c: 'bad',
			title: `${inv.violating} reachable states break ${inv.name}`,
			body: `“${esc(inv.says)}” The model found a way in ${pathTo('full', s).length} steps: <code>${esc(stepNames(pathTo('full', s)))}</code>.`,
			go: ['Show the shortest way in', s],
		})
	}
	for (const dead of data.deadActions) {
		const total = data.constraints
			.filter((c) => dead.constraints.includes(c.name))
			.reduce((n, c) => n + c.loadBearing, 0)
		const s = nearest('noDb', (x) => loadBearing[x])
		cards.push({
			c: 'db',
			title: `${dead.action} never commits`,
			body: `Every attempt breaks <code>${esc(dead.constraints.join(', '))}</code>, so Postgres refuses it. The app code as written would write ${total} illegal states. The constraint is the only thing in the way.`,
			go: ['Show a state the constraint catches', s],
		})
	}
	if (data.counts.untested) {
		const guards = data.actions.flatMap((a) =>
			a.guards
				.filter((g) => g.kind === 'untested')
				.map((g) => `${a.name}: ${g.says}`)
		)
		const s = nearest('noUntested', (x) => CLASSES[cls[x]] === 'untested')
		cards.push({
			c: 'untested',
			title: `${data.counts.untested} states rest on ${guards.length === 1 ? 'one untested check' : `${guards.length} untested checks`}`,
			body: `${esc(guards.join(' '))} Nothing verifies it. If it is wrong, these states open up.`,
			go: ['Show what gets through', s],
		})
	}
	if (data.counts.tested) {
		const held = data.invariants.filter(
			(i) => i.holds && i.brokenAt === 'noApp'
		)
		const s = nearest('noApp', (x) => CLASSES[cls[x]] === 'tested')
		cards.push({
			c: 'tested',
			title: `${data.counts.tested} states are held back by tested guards`,
			body:
				`Switch those guards off and the model reaches them.` +
				(held.length
					? ` ${esc(list(held.map((i) => i.name)))} ${held.length === 1 ? 'holds' : 'hold'} only because of them.`
					: ''),
			go: ['Show one', s],
		})
	}
	const small = data.factors.filter((f) => f.dims.length < D.length)
	const sum = data.factors.reduce((n, f) => n + f.reachable, 0)
	// Splitting only helps when each part has more than one reachable value.
	if (
		data.factorisationHolds &&
		small.length > 1 &&
		sum < data.counts.ok + data.counts.bad
	) {
		const lone = small.toSorted((a, b) => a.size - b.size)[0]
		cards.push({
			c: 'ok',
			title: `${list(varNames(lone.dims))} ${lone.dims.length === 1 ? 'is' : 'are'} independent of everything else`,
			body: `No action reads or writes across the two groups, checked over all ${data.universe} database-legal states. The reachable set is exactly the product of its two shadows: ${data.factors.map((f) => f.reachable).join(' × ')} = ${data.counts.ok + data.counts.bad}. Checking them apart means ${sum} states, not ${data.counts.ok + data.counts.bad}.`,
			go: [
				`Put ${D[lone.dims[0]].name} on W and compare the slices`,
				{ axis: lone.dims[0] },
			],
		})
	}
	$('#findings').innerHTML = cards
		.map(
			(card, i) => `<article class="card" style="--c:${color[card.c]}">
				<h3>${esc(card.title)}</h3><p>${card.body}</p>
				${card.go ? `<button class="go" data-card="${i}">${esc(card.go[0])}</button>` : ''}
			</article>`
		)
		.join('')
	$('#findings').onclick = (ev) => {
		const b = ev.target.closest('button')
		if (!b) return
		const target = cards[Number(b.dataset.card)].go[1]
		if (typeof target === 'number') return focus(target)
		const had = axisOf(target.axis)
		if (had) view.axes[had] = -1
		view.axes.w = target.axis
		view.allowed[target.axis].fill(true)
		view.selState = view.selCell = null
		rebuild()
		renderControls()
		renderSelection()
	}
}

function changeText(st) {
	return D.map((d, i) => {
		const a = coord(st.from, i),
			b = coord(st.to, i)
		return a === b ? null : `${d.name}: ${d.values[a]} → ${d.values[b]}`
	})
		.filter(Boolean)
		.join(', ')
}

function renderWhy(s) {
	const why = explain(s)
	const c = why.c
	const out = [
		`<div class="coords">${D.map((_, d) => kv(d, s)).join('')}</div>`,
	]
	const constraintList = (mask) =>
		data.constraints
			.filter((_, bit) => mask & (1 << bit))
			.map(
				(k) =>
					`<p class="note"><b style="color:var(--paper)">${esc(k.name)}</b> ${esc(k.says)}</p><div class="sql">${esc(k.sql)}</div>`
			)
			.join('')

	if (c === 'ok')
		out.push(
			`<p class="verdict">${pill(c)} in <b>${why.path.length}</b> ${why.path.length === 1 ? 'step' : 'steps'} from the initial state.</p>`
		)
	if (c === 'bad') {
		const broken = data.invariants.filter(
			(_, bit) => data.invViol[s] & (1 << bit)
		)
		out.push(
			`<p class="verdict">${pill(c)} in <b>${why.path.length}</b> steps. It breaks ${broken.map((i) => `<b>${esc(i.name)}</b>: ${esc(i.says)}`).join(' ')}</p>`
		)
	}
	if (c === 'nopath')
		out.push(`<p class="verdict">${pill(c)} ${esc(INFO.nopath.basis)}</p>`)
	if (c === 'breach')
		out.push(`<p class="verdict">${pill(c)} ${esc(INFO.breach.basis)}</p>`)
	const recipe = data.reached?.[s]
	if (recipe) {
		if (c !== 'breach')
			out.push(
				`<p class="verdict"><b>Also reached a second way on the real database</b>, one the spec has no action for:</p>`
			)
		out.push(
			`<ol class="steps">${recipe.steps
				.map(
					(st) =>
						`<li class="blocked" style="--c:${color.breach}"><span><span class="act">${esc(st.who)} ${esc(st.what)}</span><span class="guard"><small>${esc(st.outcome)}</small></span></span></li>`
				)
				.join('')}</ol>`
		)
	}
	if (c === 'db') {
		out.push(
			`<p class="verdict">${pill(c)} This row cannot exist.</p>${constraintList(data.dbViol[s])}`
		)
		out.push(
			loadBearing[s]
				? `<p class="verdict"><b>The app would write this.</b> With the constraint switched off, the model reaches it:</p>`
				: `<p class="note">The app code never tries to write it either: the model cannot reach it with the database checks switched off.</p>`
		)
	}
	if (c === 'tested' || c === 'untested' || c === 'dbwall')
		out.push(
			`<p class="verdict">${pill(c)} ${esc(INFO[c].basis)} With that defense off, the model reaches it:</p>`
		)

	if (why.path?.length) {
		out.push('<ol class="steps">')
		why.path.forEach((st, i) => {
			const action = data.actions[st.action]
			let extra = ''
			if (i === why.blocked) {
				const guards = action.guards.filter((g) => g.kind === why.kind)
				if (why.kind === 'db' && data.dbViol[st.to])
					extra = data.constraints
						.filter((_, bit) => data.dbViol[st.to] & (1 << bit))
						.map(
							(k) =>
								`<span class="guard">Refused by ${esc(k.name)}<small>${esc(k.sql)}</small></span>`
						)
						.join('')
				else if (
					data.observed?.refusedBy[`${st.from}/${st.action}`] !== undefined
				)
					extra = `<span class="guard">Postgres refused this attempt<small>${esc(data.observed.messages[data.observed.refusedBy[`${st.from}/${st.action}`]])}</small></span>`
				else
					extra = guards
						.map(
							(g) =>
								`<span class="guard">${esc(g.says)}<small><code>${esc(g.expr)}</code>${g.evidence ? ` · ${esc(g.evidence)}` : ''}</small></span>`
						)
						.join('')
			}
			out.push(
				`<li class="${i === why.blocked ? 'blocked' : ''}" style="--c:${color[c]}"><span><span class="act">${esc(action.name)}</span><span class="chg">${esc(changeText(st))}</span>${extra}</span></li>`
			)
		})
		out.push('</ol>')
		if (why.blocked >= 0 && why.blocked !== undefined)
			out.push(
				`<p class="note">The marked step is where the real system stops. In the lattice the path is drawn in brass and the stopped step in the class color.</p>`
			)
	} else if (why.path)
		out.push(`<p class="note">This is the initial state.</p>`)
	return out.join('')
}

function renderSelection() {
	const host = $('#selection')
	const cell = view.selCell === null ? null : cells[view.selCell]
	if (!cell) {
		host.innerHTML =
			view.selState === null
				? `<p class="empty">Click a cell in the lattice, or use a finding above, to see the states behind it and what keeps each one in or out.</p>`
				: `<p class="empty">The selected state is filtered out of the current view.</p>`
		return
	}
	const hidden = D.map((_, d) => d).filter((d) => !axisOf(d))
	const onAxes = AXES.filter((a) => view.axes[a] >= 0)
		.map((a) => kv(view.axes[a], cell.states[0]))
		.join('')
	const n = cell.states.length
	const bar = ORDER.filter((c) => cell.counts[K[c]])
		.map(
			(c) =>
				`<i style="flex:${cell.counts[K[c]]};background:${color[c]}" title="${esc(INFO[c].name)}: ${cell.counts[K[c]]}"></i>`
		)
		.join('')
	const rows = cell.states
		.toSorted(
			(a, b) =>
				ORDER.indexOf(CLASSES[cls[b]]) - ORDER.indexOf(CLASSES[cls[a]]) || a - b
		)
		.slice(0, 80)
		.map((s) => {
			const what =
				hidden
					.map((d) => `${D[d].name}=${D[d].values[coord(s, d)]}`)
					.join(' ') || 'the only state here'
			return `<li><button data-state="${s}" aria-current="${s === view.selState}"><span class="mono">${esc(what)}</span>${pill(CLASSES[cls[s]])}</button></li>`
		})
		.join('')
	const chosen = view.selState !== null && stateCell[view.selState] === cell.i
	host.innerHTML = `
		<div class="block">
			${chosen ? `<div class="why">${renderWhy(view.selState)}</div>` : ''}
			<h2>${chosen ? 'Also behind this cell' : 'Behind this cell'}</h2>
			<div class="coords">${onAxes}</div>
			<p class="note">${n} ${n === 1 ? 'state sits' : 'states sit'} behind this cell${hidden.length ? `, one for each combination of ${esc(list(varNames(hidden)))}` : ''}.</p>
			<div class="bar">${bar}</div>
			<ul class="states">${rows}</ul>
		</div>`
	const side = $('#inspector').closest('.side')
	if (side.scrollHeight > side.clientHeight)
		side.scrollTo({
			top: $('#inspector').offsetTop - 16,
			behavior: still ? 'auto' : 'smooth',
		})
}
$('#selection').addEventListener('click', (ev) => {
	const b = ev.target.closest('button[data-state]')
	if (b) select(view.selCell, Number(b.dataset.state))
})

// ---------------------------------------------------------------- go

renderControls()
renderFindings()

if (renderer) {
	const fit = () => {
		const w = stage.clientWidth,
			h = stage.clientHeight
		if (!w || !h) return
		renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
		renderer.setSize(w, h, false)
		const before = camera.aspect
		camera.aspect = w / h
		camera.updateProjectionMatrix()
		if (cells.length && Math.abs(before - camera.aspect) > 0.05) frame()
	}
	fit()
	new ResizeObserver(fit).observe(stage)
	rebuild()

	const m = new THREE.Matrix4()
	renderer.setAnimationLoop((t) => {
		controls.update()
		if (!still)
			for (const mesh of pulsing) {
				const beat = 1 + 0.12 * Math.sin(t / 260)
				mesh.userData.cells.forEach((cell, i) => {
					const k = cell.coreSize * beat
					mesh.setMatrixAt(i, m.makeScale(k, k, k).setPosition(cell.pos))
				})
				mesh.instanceMatrix.needsUpdate = true
			}
		placeLabels(stage.clientWidth, stage.clientHeight)
		renderer.render(scene, camera)
	})
} else {
	computeCells()
}
