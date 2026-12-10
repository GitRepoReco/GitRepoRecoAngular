import type { ColorType, EngineEvents, MapEngine, Rgba, ScreenPos } from './viz-engine';

// three.js is loaded on first use (dynamic import): the 2D map and the rest of the site do not pay for it.
type Three = typeof import('three');

const HOME = [1.5, 1.05, 2.0];            // initial camera direction (the cloud is a cube of half-size ~0.95)
const HOME_DIST = 3.1;
const PICK_RADIUS = 7;                    // pixels
const DRAG_TOLERANCE = 4;                 // pixels: below, a pointer press is a click

const VERT = `
  attribute vec3 aColor; attribute float aSel;
  uniform float uSize; uniform float uScale; uniform float uRatio;
  varying vec3 vColor; varying float vSel;
  void main() {
    vColor = aColor; vSel = aSel;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(uSize * (aSel > 0.5 ? 2.4 : 1.0) * uScale / -mv.z, 1.6, 26.0) * uRatio;
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = `
  varying vec3 vColor; varying float vSel;
  void main() {
    vec2 c = gl_PointCoord - 0.5; float r = dot(c, c);
    if (r > 0.25) discard;
    gl_FragColor = vec4(vSel > 0.5 ? vec3(1.0, 0.2, 0.35) : vColor, 1.0);
  }`;

/** 3D engine: point cloud (GPU) with orbit camera. Nearest-point picking is done on the CPU (150,000 points: ~2 ms). */
export class Points3D implements MapEngine {
  readonly dims = 3 as const;
  private T!: Three;
  private renderer: any; private scene: any; private camera: any; private controls: any; private material: any; private geometry: any; private points: any;
  private pos = new Float32Array(0);
  private sel = new Float32Array(0);
  private n = 0;
  private w = 300; private h = 300;
  private selected: number[] = [];
  private raf = 0; private tween = 0; private hoverRaf = 0;
  private down: { x: number; y: number } | null = null;
  private mouse: { x: number; y: number } | null = null;
  private lastHover = -1;
  private listeners: [string, (e: any) => void][] = [];

  private constructor(private host: HTMLElement, private ev: EngineEvents) {}

  static async create(host: HTMLElement, width: number, height: number, ev: EngineEvents): Promise<Points3D> {
    const e = new Points3D(host, ev);
    const [T, { OrbitControls }] = await Promise.all([import('three'), import('three/examples/jsm/controls/OrbitControls.js')]);
    e.T = T;
    e.w = Math.max(width, 300); e.h = Math.max(height, 300);
    e.renderer = new T.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance' });
    e.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    e.renderer.setClearColor(0x000000, 0);
    e.renderer.setSize(e.w, e.h);
    e.renderer.domElement.className = 'viz-canvas';
    host.appendChild(e.renderer.domElement);
    e.scene = new T.Scene();
    e.camera = new T.PerspectiveCamera(50, e.w / e.h, 0.05, 50);
    e.controls = new OrbitControls(e.camera, e.renderer.domElement);
    e.controls.enableDamping = false;                       // no animation loop: rendering happens on demand
    e.controls.minDistance = 0.08; e.controls.maxDistance = 12;
    e.controls.rotateSpeed = 0.7; e.controls.zoomSpeed = 1.1;
    e.controls.addEventListener('change', () => { e.requestRender(); e.ev.view(); });
    e.home();
    // Bounding cube: gives a sense of orientation while rotating
    const cube = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(1.9, 1.9, 1.9)), new T.LineBasicMaterial({ color: 0x8a90a0, transparent: true, opacity: 0.28 }));
    e.scene.add(cube);
    e.bindPointer();
    return e;
  }

  private home() {
    const [x, y, z] = HOME, l = Math.hypot(x, y, z);
    this.controls.target.set(0, 0, 0);
    this.camera.position.set((x / l) * HOME_DIST, (y / l) * HOME_DIST, (z / l) * HOME_DIST);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  private on(type: string, fn: (e: any) => void) { this.renderer.domElement.addEventListener(type, fn); this.listeners.push([type, fn]); }

  private bindPointer() {
    this.on('pointerdown', (e: PointerEvent) => { this.down = { x: e.clientX, y: e.clientY }; this.cancelTween(); });
    this.on('pointerup', (e: PointerEvent) => {
      const d = this.down; this.down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_TOLERANCE || e.button !== 0) return;
      const m = this.local(e), i = this.pick(m.x, m.y);
      if (i >= 0) this.select([i]); else if (this.selected.length) this.deselect();
    });
    this.on('pointermove', (e: PointerEvent) => {
      if (e.buttons) { if (this.lastHover >= 0) { this.lastHover = -1; this.ev.hover(null, 0, 0); } return; }
      this.mouse = this.local(e);
      if (!this.hoverRaf) this.hoverRaf = requestAnimationFrame(() => { this.hoverRaf = 0; this.updateHover(); });
    });
    this.on('pointerleave', () => { this.mouse = null; if (this.lastHover >= 0) { this.lastHover = -1; this.ev.hover(null, 0, 0); } });
  }
  private local(e: PointerEvent) { const r = this.renderer.domElement.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  private updateHover() {
    if (!this.mouse || !this.n) return;
    const i = this.pick(this.mouse.x, this.mouse.y);
    if (i === this.lastHover) return;
    this.lastHover = i;
    if (i < 0) { this.ev.hover(null, 0, 0); return; }
    const s = this.screenOf(this.pos[3 * i], this.pos[3 * i + 1], this.pos[3 * i + 2]);
    this.ev.hover(s ? i : null, s?.x ?? 0, s?.y ?? 0);
  }

  /** Index of the point closest to the camera among those within PICK_RADIUS pixels of (mx, my); -1 if none. */
  private pick(mx: number, my: number): number {
    const T = this.T, m = new T.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    const hw = this.w / 2, hh = this.h / 2, r2 = PICK_RADIUS * PICK_RADIUS, p = this.pos;
    let best = -1, bestW = Infinity;
    for (let i = 0, j = 0; i < this.n; i++, j += 3) {
      const x = p[j], y = p[j + 1], z = p[j + 2];
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (w <= 0.05 || w >= bestW) continue;
      const sx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w * hw + hw, sy = hh - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * hh;
      const dx = sx - mx, dy = sy - my;
      if (dx * dx + dy * dy < r2) { best = i; bestW = w; }
    }
    return best;
  }

  private screenOf(x: number, y: number, z: number): ScreenPos | null {
    const v = new this.T.Vector3(x, y, z), cam = this.camera;
    const dist = cam.position.distanceTo(v);
    v.project(cam);
    if (v.z < -1 || v.z > 1) return null;                    // behind the camera / beyond the far plane
    const focus = cam.position.distanceTo(this.controls.target) || 1, d = dist / focus;
    return { x: (v.x * 0.5 + 0.5) * this.w, y: (1 - (v.y * 0.5 + 0.5)) * this.h, fade: Math.min(1, Math.max(0.2, 1.7 - 0.7 * d)) };
  }

  draw(nx: Float32Array, ny: Float32Array, nz: Float32Array | null, values: Float32Array, palette: Rgba[], type: ColorType): Promise<void> {
    const T = this.T, n = nx.length;
    const color = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const c = type === 'categorical' ? palette[Math.min(Math.max(Math.round(values[i]), 0), palette.length - 1) % palette.length]
        : palette[Math.min(Math.max(Math.floor(values[i] * palette.length), 0), palette.length - 1)];
      color[3 * i] = c[0]; color[3 * i + 1] = c[1]; color[3 * i + 2] = c[2];
    }
    if (n !== this.n || !this.geometry) {                     // new data: new buffers
      this.pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { this.pos[3 * i] = nx[i]; this.pos[3 * i + 1] = ny[i]; this.pos[3 * i + 2] = nz ? nz[i] : 0; }
      this.n = n; this.sel = new Float32Array(n);
      this.points?.removeFromParent(); this.geometry?.dispose();
      this.geometry = new T.BufferGeometry();
      this.geometry.setAttribute('position', new T.BufferAttribute(this.pos, 3));
      this.geometry.setAttribute('aColor', new T.BufferAttribute(color, 3));
      this.geometry.setAttribute('aSel', new T.BufferAttribute(this.sel, 1));
      this.geometry.boundingSphere = new T.Sphere(new T.Vector3(), 2);       // the cloud always fits in the cube: no frustum culling surprises
      this.material ??= new T.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { uSize: { value: 0.0085 }, uScale: { value: 1 }, uRatio: { value: 1 } } });
      this.points = new T.Points(this.geometry, this.material);
      this.points.frustumCulled = false;
      this.scene.add(this.points);
    } else {                                                   // same points, other colors
      this.geometry.getAttribute('aColor').array.set(color);
      this.geometry.getAttribute('aColor').needsUpdate = true;
    }
    this.updateUniforms();
    this.render();
    this.ev.view();
    return Promise.resolve();
  }

  toScreen(x: number, y: number, z: number): ScreenPos | null { return this.screenOf(x, y, z); }

  select(points: number[]) {
    this.setSelection(points);
    this.ev.select(points);
  }
  deselect() { this.setSelection([]); this.ev.deselect(); }
  private setSelection(points: number[]) {
    if (!this.geometry) return;
    for (const i of this.selected) this.sel[i] = 0;
    this.selected = points;
    for (const i of points) this.sel[i] = 1;
    this.geometry.getAttribute('aSel').needsUpdate = true;
    this.requestRender();
  }

  zoomToPoint(i: number) { this.flyTo([this.pos[3 * i], this.pos[3 * i + 1], this.pos[3 * i + 2]], 0.3); }
  zoomToPoints(points: number[]) {
    if (!points.length) return;
    let cx = 0, cy = 0, cz = 0;
    for (const i of points) { cx += this.pos[3 * i]; cy += this.pos[3 * i + 1]; cz += this.pos[3 * i + 2]; }
    cx /= points.length; cy /= points.length; cz /= points.length;
    let r = 0;
    for (const i of points) r = Math.max(r, Math.hypot(this.pos[3 * i] - cx, this.pos[3 * i + 1] - cy, this.pos[3 * i + 2] - cz));
    this.flyTo([cx, cy, cz], Math.max(r * 2.6, 0.3));
  }
  reset() {
    const [x, y, z] = HOME, l = Math.hypot(x, y, z);
    this.flyTo([0, 0, 0], HOME_DIST, [x / l, y / l, z / l]);
  }

  /** Smooth move of the camera to look at `target` from `dist` (same viewing direction unless `dir` is given). */
  private flyTo(target: number[], dist: number, dir?: number[]) {
    this.cancelTween();
    const T = this.T, cam = this.camera, ctl = this.controls;
    const from = { t: ctl.target.clone(), p: cam.position.clone() };
    const d = dir ? new T.Vector3(...dir) : cam.position.clone().sub(ctl.target).normalize();
    const toT = new T.Vector3(...target), toP = toT.clone().add(d.multiplyScalar(dist));
    const t0 = performance.now(), dur = 650;
    const step = (now: number) => {
      const u = Math.min((now - t0) / dur, 1), e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      ctl.target.lerpVectors(from.t, toT, e);
      cam.position.lerpVectors(from.p, toP, e);
      ctl.update();                                            // fires 'change' -> render + labels
      this.tween = u < 1 ? requestAnimationFrame(step) : 0;
    };
    this.tween = requestAnimationFrame(step);
  }
  private cancelTween() { if (this.tween) { cancelAnimationFrame(this.tween); this.tween = 0; } }

  resize(width: number, height: number) {
    this.w = Math.max(width, 1); this.h = Math.max(height, 1);
    this.renderer.setSize(this.w, this.h);
    this.camera.aspect = this.w / this.h; this.camera.updateProjectionMatrix();
    this.updateUniforms();
    this.requestRender();
    this.ev.view();
  }
  private updateUniforms() {
    if (!this.material) return;
    this.material.uniforms['uScale'].value = this.h / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    this.material.uniforms['uRatio'].value = this.renderer.getPixelRatio();
  }

  private requestRender() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  private render() { this.renderer.render(this.scene, this.camera); }

  destroy() {
    this.cancelTween(); cancelAnimationFrame(this.raf); cancelAnimationFrame(this.hoverRaf);
    for (const [t, f] of this.listeners) this.renderer.domElement.removeEventListener(t, f);
    this.controls.dispose(); this.geometry?.dispose(); this.material?.dispose();
    this.renderer.dispose(); this.renderer.domElement.remove();
  }
}
