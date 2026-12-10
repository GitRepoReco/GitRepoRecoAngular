import { AfterViewInit, Component, DestroyRef, ElementRef, ViewChild, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { AnalyzerService } from './analyzer.service';
import { describeError } from './analyzer-errors';
import { AuthService } from './auth.service';
import { AnalyzerJob, Loaded, VizClusters, VizDims, VizPoints, VizStatus } from './models';
import { ColorType, EngineEvents, MapEngine, Regl2D, Rgba } from './viz-engine';
import { Points3D } from './viz-engine3d';
import { parseUtc } from './time.util';
import { translateJobMessage } from './metric-info';
import { RepoService, LANG_COLORS } from './repo.service';
import { RepoCard } from './repo-card';
import { RepoDetail } from './repo-detail';
import { Repository } from './models';

type ColorMode = 'cluster' | 'language' | 'stars' | 'year';
const DIMS_KEY = 'viz-dims';

const POLL_MS = 3000;
const POLL_MAX = 400;           // ~20 min : une projection de 150 000 points dure quelques minutes
const LABEL_MAX = 90;

function hsl(h: number, s: number, l: number): Rgba {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4), 1];
}
const css = (c: Rgba) => `rgb(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)})`;
// Rampe continue (bleu -> cyan -> vert -> jaune -> rouge) lisible sur fond clair comme sur fond sombre
const RAMP_STOPS: [number, number, number][] = [[0.2, 0.3, 0.8], [0.12, 0.72, 0.78], [0.5, 0.85, 0.3], [0.98, 0.8, 0.2], [0.93, 0.3, 0.25]];
function ramp(steps = 256): Rgba[] {
  return Array.from({ length: steps }, (_, i) => {
    const t = (i / (steps - 1)) * (RAMP_STOPS.length - 1), k = Math.min(Math.floor(t), RAMP_STOPS.length - 2), u = t - k;
    const a = RAMP_STOPS[k], b = RAMP_STOPS[k + 1];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, 1] as Rgba;
  });
}
const RAMP = ramp();
const RAMP_CSS = `linear-gradient(90deg, ${RAMP_STOPS.map(c => css([c[0], c[1], c[2], 1])).join(', ')})`;

interface Pts {
  n: number; ids: string[]; nx: Float32Array; ny: Float32Array; nz: Float32Array | null; cluster: Int16Array; stars: Int32Array; lang: Uint8Array; year: Int16Array;
  minStars: number; maxStars: number; minYear: number; maxYear: number;
}
interface Label { text: string; x: number; y: number; cluster: number; fade: number }
interface Pin { x: number; y: number; name: string; edge: boolean; lx: number; ly: number; line: boolean }
// A loaded projection (one per dimension, kept so that switching 2D/3D is instant after the first load)
interface Dataset { projectionId: number; pts: Pts; clusters: VizClusters; norm: { x: (v: number) => number; y: (v: number) => number; z: (v: number) => number } }
interface LegendItem { id: number; label: string; n: number; color: string }

@Component({
  selector: 'app-visualize',
  imports: [DatePipe, DecimalPipe, RepoCard, RepoDetail],
  templateUrl: './visualize.html',
})
export class Visualize implements AfterViewInit {
  private api = inject(AnalyzerService);
  private repos = inject(RepoService);
  auth = inject(AuthService);
  private destroyRef = inject(DestroyRef);

  @ViewChild('stage', { static: true }) stageRef!: ElementRef<HTMLDivElement>;
  @ViewChild('canvas', { static: true }) canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('host3d', { static: true }) host3dRef!: ElementRef<HTMLDivElement>;

  status = signal<Loaded<VizStatus>>({ state: 'loading', data: null, message: null });
  clusters = signal<VizClusters | null>(null);
  loadError = signal<string | null>(null);
  loading = signal(false);
  webgl = signal(true);
  pts = signal<Pts | null>(null);
  names = signal<string[] | null>(null);
  private lower: string[] = [];

  colorMode = signal<ColorMode>('cluster');
  showLabels = signal(true);
  labels = signal<Label[]>([]);
  pin = signal<Pin | null>(null);
  legendFilter = signal('');
  hovered = signal<{ i: number; x: number; y: number } | null>(null);
  detail = signal<number | null>(null);
  group = signal<{ n: number; clusters: { label: string; n: number }[]; languages: { label: string; n: number }[] } | null>(null);
  query = signal('');

  // Calcul (administrateur)
  job = signal<AnalyzerJob | null>(null);
  acting = signal(false);
  actionError = signal<string | null>(null);
  jobRunning = computed(() => this.job()?.status === 'running');
  private timer: ReturnType<typeof setInterval> | null = null;
  private polls = 0;

  // Dimension shown (2 = scatterplot, 3 = point cloud). Each engine is created the first time its dimension is shown.
  dims = signal<VizDims>(Visualize.storedDims());
  switching = signal(false);
  available = computed<Record<VizDims, boolean>>(() => {
    const d = this.status().data;
    return { 2: !!(d?.projections?.['2'] ?? (d?.projection?.n_components === 2 ? d.projection : null)), 3: !!d?.projections?.['3'] };
  });
  private engine: MapEngine | null = null;
  private engines: Partial<Record<VizDims, MapEngine>> = {};
  private datasets = new Map<VizDims, Dataset>();
  private current: Dataset | null = null;
  private selectedId: string | null = null;
  private loadingDims: VizDims | null = null;
  private static storedDims(): VizDims { try { return localStorage.getItem(DIMS_KEY) === '3' ? 3 : 2; } catch { return 2; } }
  private rafLabels = 0;
  private clusterPal: Rgba[] = [];
  private langPal: Rgba[] = [];

  projection = computed(() => {
    const d = this.status().data;
    return (this.dims() === 3 ? d?.projections?.['3'] : d?.projections?.['2']) ?? d?.projection ?? null;
  });
  languages = computed(() => this.clusters()?.languages ?? []);
  clusterById = computed(() => new Map((this.clusters()?.clusters ?? []).map(c => [c.cluster, c])));

  legend = computed<LegendItem[]>(() => {
    const mode = this.colorMode(), cl = this.clusters(), p = this.pts();
    if (!cl || !p) return [];
    if (mode === 'cluster') {
      const f = this.legendFilter().trim().toLowerCase();
      return [...cl.clusters].filter(c => !f || c.label.toLowerCase().includes(f) || (c.keywords ?? []).some(k => k.includes(f))).sort((a, b) => b.n - a.n).map(c => ({ id: c.cluster, label: c.label, n: c.n, color: css(this.clusterPal[c.cluster % this.clusterPal.length]) }));
    }
    if (mode === 'language') {
      const counts = new Array(cl.languages.length).fill(0);
      for (let i = 0; i < p.n; i++) counts[p.lang[i]]++;
      return cl.languages.map((l, i) => ({ id: i, label: l, n: counts[i], color: css(this.langPal[i]) })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
    }
    return [];
  });

  searchResults = computed(() => {
    const q = this.query().trim().toLowerCase();
    if (q.length < 2 || !this.names()) return [];
    const out: number[] = [];
    for (let i = 0; i < this.lower.length && out.length < 8; i++) if (this.lower[i].includes(q)) out.push(i);
    return out;
  });

  rampCss = RAMP_CSS;
  rangeMin = computed(() => (this.colorMode() === 'stars' ? this.pts()?.minStars : this.pts()?.minYear) ?? 0);
  rangeMax = computed(() => (this.colorMode() === 'stars' ? this.pts()?.maxStars : this.pts()?.maxYear) ?? 0);

  constructor() {
    this.destroyRef.onDestroy(() => { this.stopPoll(); this.resizer?.disconnect(); cancelAnimationFrame(this.rafLabels); for (const e of Object.values(this.engines)) e?.destroy(); });
    // Rechargement quand la session change (lecture privée possible)
    effect(() => { this.auth.token(); untracked(() => { if (this.engine) this.load(); }); });
    effect(() => { this.colorMode(); untracked(() => this.applyColors()); });
    effect(() => { this.showLabels(); untracked(() => this.scheduleLabels()); });
    effect(() => {
      const name = this.detailInfo()?.name;
      if (!name || !name.includes('/')) return;
      untracked(() => {
        if (this.ghCache.has(name)) return;
        this.ghCache.set(name, null);
        this.repos.githubRepo(name).subscribe(r => { this.ghCache.set(name, r); this.ghFetched.update(v => v + 1); });
      });
    });
  }

  private resizer: ResizeObserver | null = null;

  ngAfterViewInit() {
    const stage = this.stageRef.nativeElement;
    this.resizer = new ResizeObserver(() => {
      const r = stage.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) for (const e of Object.values(this.engines)) e?.resize(r.width, r.height);
    });
    this.resizer.observe(stage);
    this.load();
  }

  // --- Engines (2D scatterplot / 3D point cloud) ---
  private events(dims: VizDims): EngineEvents {
    const active = () => this.engine?.dims === dims;
    return {
      view: () => { if (active()) this.scheduleLabels(); },
      hover: (i, x, y) => { if (active()) this.hovered.set(i == null ? null : { i, x, y }); },
      select: points => { if (active()) this.onSelect(points); },
      deselect: () => { if (active()) { this.selectedId = null; this.detail.set(null); this.group.set(null); this.scheduleLabels(); } },
    };
  }

  /** Creates (once) the engine of a dimension. Returns null if WebGL is not available. */
  private async ensureEngine(dims: VizDims): Promise<MapEngine | null> {
    const existing = this.engines[dims];
    if (existing) return existing;
    const { width, height } = this.stageRef.nativeElement.getBoundingClientRect();
    try {
      const engine = dims === 2
        ? new Regl2D(this.canvasRef.nativeElement, width, height, this.themeIsLight(), this.events(2))
        : await Points3D.create(this.host3dRef.nativeElement, width, height, this.events(3));
      this.engines[2 === dims ? 2 : 3] = engine;
      return engine;
    } catch (e) {
      console.error(`WebGL unavailable (${dims}D)`, e);
      this.webgl.set(false);
      return null;
    }
  }

  private themeIsLight() { return document.documentElement.dataset['theme'] === 'light'; }

  // --- Loading ---
  load() {
    this.loadError.set(null);
    this.status.set({ state: 'loading', data: null, message: null });
    this.api.vizStatus().subscribe(st => {
      this.status.set(st);
      if (st.state === 'ok' && st.data?.projection) {
        const av = this.available();
        this.activate(av[this.dims()] ? this.dims() : av[2] ? 2 : 3);       // 3D asked but not computed yet: fall back to 2D
      } else {
        const cj = st.data?.current_job;
        if (cj && cj['id'] != null && cj['kind'] === 'projection' && !this.timer) this.follow({ status: 'running', ...cj, id: cj['id'] });
      }
    });
  }

  /** Switch 2D <-> 3D (the slider). Only possible once the projection of that dimension exists. */
  setDims(d: VizDims) {
    if (d === this.dims() || !this.available()[d] || this.switching() || this.loading()) return;
    try { localStorage.setItem(DIMS_KEY, String(d)); } catch { /* storage unavailable: the choice is just not remembered */ }
    this.activate(d);
  }

  private projectionId(d: VizDims): number | null {
    const st = this.status().data;
    return (d === 3 ? st?.projections?.['3'] : (st?.projections?.['2'] ?? (st?.projection?.n_components === 2 ? st.projection : null)))?.id ?? null;
  }

  /** Shows the projection of a dimension, loading it first if it has not been loaded (or if a newer one exists). */
  private activate(d: VizDims) {
    const id = this.projectionId(d);
    if (id == null) return;
    const ds = this.datasets.get(d);
    if (ds && ds.projectionId === id) { void this.show(ds, d); return; }
    if (this.loadingDims === d) return;
    this.loadingDims = d;
    this.loading.set(true);
    let pending = 2;
    let points: Loaded<VizPoints> | null = null, clusters: Loaded<VizClusters> | null = null;
    const done = () => {
      if (--pending > 0) return;
      this.loading.set(false);
      this.loadingDims = null;
      if (points?.state === 'ok' && clusters?.state === 'ok' && points.data && clusters.data && points.data.dims === d) {
        const built = this.build(points.data, clusters.data);
        this.datasets.set(d, built);
        void this.show(built, d);
        this.loadNames(d, built.pts.n);
      } else this.loadError.set(points?.message ?? clusters?.message ?? 'Could not load the projection.');
    };
    this.api.vizPoints(d).subscribe(r => { points = r; done(); });
    this.api.vizClusters(d).subscribe(r => { clusters = r; done(); });
  }

  private build(d: VizPoints, cl: VizClusters): Dataset {
    const n = d.n, is3 = d.dims === 3 && !!d.z;
    let minS = Infinity, maxS = 0, minYr = Infinity, maxYr = 0;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      const x = d.x[i], y = d.y[i], z = is3 ? d.z![i] : 0;
      if (x < lo[0]) lo[0] = x; if (x > hi[0]) hi[0] = x; if (y < lo[1]) lo[1] = y; if (y > hi[1]) hi[1] = y; if (z < lo[2]) lo[2] = z; if (z > hi[2]) hi[2] = z;
      const s = d.stars[i]; if (s < minS) minS = s; if (s > maxS) maxS = s;
      const yr = d.year[i]; if (yr > 0) { if (yr < minYr) minYr = yr; if (yr > maxYr) maxYr = yr; }
    }
    // Normalized coordinates in [-0.95, 0.95]. 2D: each axis fills the whole area (UMAP distances have no unit).
    // 3D: one common scale, so that the cloud keeps its proportions when it is rotated.
    const span = (k: number) => Math.max(hi[k] - lo[k], 1e-9);
    const common = Math.max(span(0), span(1), span(2));
    const f = (k: number) => is3 ? (v: number) => ((v - (lo[k] + hi[k]) / 2) / common) * 1.9 : (v: number) => ((v - lo[k]) / span(k)) * 1.9 - 0.95;
    const norm = { x: f(0), y: f(1), z: is3 ? f(2) : () => 0 };
    const nx = new Float32Array(n), ny = new Float32Array(n), nz = is3 ? new Float32Array(n) : null;
    for (let i = 0; i < n; i++) { nx[i] = norm.x(d.x[i]); ny[i] = norm.y(d.y[i]); if (nz) nz[i] = norm.z(d.z![i]); }
    const pts: Pts = {
      n, ids: d.ids, nx, ny, nz, cluster: Int16Array.from(d.cluster), stars: Int32Array.from(d.stars), lang: Uint8Array.from(d.lang), year: Int16Array.from(d.year),
      minStars: minS, maxStars: maxS, minYear: isFinite(minYr) ? minYr : 0, maxYear: maxYr,
    };
    return { projectionId: d.projection_id, pts, clusters: cl, norm };
  }

  private async show(ds: Dataset, dims: VizDims) {
    this.switching.set(true);
    const engine = await this.ensureEngine(dims);
    if (!engine) { this.switching.set(false); return; }
    this.engine = engine;
    this.current = ds;
    this.dims.set(dims);
    this.hovered.set(null); this.detail.set(null); this.group.set(null); this.pin.set(null); this.labels.set([]);
    this.pts.set(ds.pts);
    const cl = ds.clusters;
    this.clusters.set(cl);
    const nc = Math.max(64, ...cl.clusters.map(c => c.cluster + 1));
    this.clusterPal = Array.from({ length: nc }, (_, c) => hsl((c * 137.508) % 360, 0.7, c % 2 ? 0.62 : 0.52));
    this.langPal = cl.languages.map((l, i) => (l === 'other' || l === 'unknown' ? [0.55, 0.57, 0.62, 1] as Rgba : hsl((i * 360) / Math.max(cl.languages.length - 1, 1) + 10, 0.72, 0.56)));
    const r = this.stageRef.nativeElement.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) engine.resize(r.width, r.height);
    await this.applyColors();
    this.attachNames(ds.pts.n);
    const keep = this.selectedId ? ds.pts.ids.indexOf(this.selectedId) : -1;       // the repo selected in the other view stays selected
    if (keep >= 0) engine.select([keep]);
    this.switching.set(false);
  }

  // Full names (search, tooltip): loaded in the background; same order and number of points in 2D and 3D, so loaded once
  private namesFor = 0;
  private loadNames(dims: VizDims, n: number) {
    if (this.names()?.length === n) return;
    this.api.vizNames(dims).subscribe(r => {
      if (r.state === 'ok' && r.data && r.data.length === n) { this.lower = r.data.map(s => s.toLowerCase()); this.names.set(r.data); this.namesFor = n; this.scheduleLabels(); }
    });
  }
  private attachNames(n: number) {
    if (this.names() && this.namesFor !== n) { this.names.set(null); this.lower = []; this.namesFor = 0; this.loadNames(this.dims(), n); }
  }

  // Draws with the current color mode (categorical: cluster / language; continuous: stars / year)
  private async applyColors() {
    const p = this.pts(), engine = this.engine, mode = this.colorMode();
    if (!p || !engine) return;
    const z = new Float32Array(p.n);
    let palette: Rgba[], type: ColorType;
    if (mode === 'cluster') { for (let i = 0; i < p.n; i++) z[i] = Math.max(p.cluster[i], 0); palette = this.clusterPal; type = 'categorical'; }
    else if (mode === 'language') { for (let i = 0; i < p.n; i++) z[i] = p.lang[i]; palette = this.langPal; type = 'categorical'; }
    else if (mode === 'stars') {
      const lo = Math.log10(p.minStars + 1), hi = Math.log10(p.maxStars + 1), span = Math.max(hi - lo, 1e-9);
      for (let i = 0; i < p.n; i++) z[i] = Math.min(Math.max((Math.log10(p.stars[i] + 1) - lo) / span, 0), 0.999);
      palette = RAMP; type = 'continuous';
    } else {
      const span = Math.max(p.maxYear - p.minYear, 1);
      for (let i = 0; i < p.n; i++) z[i] = p.year[i] > 0 ? Math.min((p.year[i] - p.minYear) / span, 0.999) : 0;
      palette = RAMP; type = 'continuous';
    }
    await engine.draw(p.nx, p.ny, p.nz, z, palette, type);
    this.scheduleLabels();
  }

  setMode(m: ColorMode) { this.colorMode.set(m); }

  // --- Étiquettes de clusters (HTML au-dessus du canvas, sans chevauchement) ---
  private scheduleLabels() {
    cancelAnimationFrame(this.rafLabels);
    this.rafLabels = requestAnimationFrame(() => this.computeLabels());
  }

  private computeLabels() {
    const cl = this.clusters(), eng = this.engine, ds = this.current;
    this.computePin();
    if (!this.showLabels() || !cl || !eng || !ds) { this.labels.set([]); return; }
    const { width: W, height: H } = this.stageRef.nativeElement.getBoundingClientRect();
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const out: Label[] = [];
    for (const c of [...cl.clusters].sort((a, b) => b.n - a.n)) {
      const sp = eng.toScreen(ds.norm.x(c.x), ds.norm.y(c.y), ds.norm.z(c.z ?? 0));
      if (!sp || sp.fade < 0.3) continue;                                        // not visible / on the far side of the cloud
      const sx = sp.x, sy = sp.y;
      if (!(sx > 10 && sx < W - 10 && sy > 10 && sy < H - 10)) continue;
      const text = c.short || c.label;
      const w = Math.min(190, text.length * 6.6 + 18), h = 22;
      const r = { x: sx - w / 2, y: sy - h / 2, w, h };
      if (placed.some(q => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y)) continue;
      placed.push(r);
      out.push({ text, x: sx, y: sy, cluster: c.cluster, fade: sp.fade });
      if (out.length >= LABEL_MAX) break;
    }
    this.labels.set(out);
  }

  // Pin of the selected repo: follows the camera, and a line links it to its card (right column)
  private computePin() {
    const d = this.detail(), p = this.pts(), eng = this.engine;
    if (d == null || !p || !eng) { this.pin.set(null); return; }
    const sp = eng.toScreen(p.nx[d], p.ny[d], p.nz ? p.nz[d] : 0);
    if (!sp) { this.pin.set(null); return; }
    const st = this.stageRef.nativeElement, sr = st.getBoundingClientRect();
    const rawX = sp.x, rawY = sp.y;
    const x = Math.min(Math.max(rawX, 14), sr.width - 14), y = Math.min(Math.max(rawY, 14), sr.height - 14);
    const card = st.parentElement?.querySelector('.viz-pick') as HTMLElement | null;
    let ly = sr.height / 2, line = false;
    if (card) { const cr = card.getBoundingClientRect(); ly = Math.min(Math.max(cr.top + Math.min(cr.height, 160) / 2 - sr.top, 8), sr.height - 8); line = cr.width > 0; }
    this.pin.set({ x, y, name: this.lower.length ? (this.names()?.[d] ?? '') : '', edge: x !== rawX || y !== rawY, lx: sr.width, ly, line });
  }

  // --- Sélection, recherche, légende ---
  private onSelect(points: number[]) {
    const p = this.pts(), cl = this.clusters();
    if (!p || !cl || points.length === 0) { this.selectedId = null; this.detail.set(null); this.group.set(null); this.scheduleLabels(); return; }
    if (points.length === 1) { this.selectedId = p.ids[points[0]]; this.detail.set(points[0]); this.group.set(null); this.scheduleLabels(); return; }
    const byCluster = new Map<number, number>(), byLang = new Map<number, number>();
    for (const i of points) {
      byCluster.set(p.cluster[i], (byCluster.get(p.cluster[i]) ?? 0) + 1);
      byLang.set(p.lang[i], (byLang.get(p.lang[i]) ?? 0) + 1);
    }
    const top = <K,>(m: Map<K, number>, label: (k: K) => string) =>
      [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => ({ label: label(k), n }));
    this.selectedId = null;
    this.detail.set(null);
    this.scheduleLabels();
    this.group.set({
      n: points.length,
      clusters: top(byCluster, k => this.clusterById().get(k)?.label ?? `cluster ${k}`),
      languages: top(byLang, k => cl.languages[k] ?? '?'),
    });
  }

  pickLegend(item: LegendItem) {
    const p = this.pts(), eng = this.engine, mode = this.colorMode();
    if (!p || !eng) return;
    const idx: number[] = [];
    const arr = mode === 'cluster' ? p.cluster : p.lang;
    for (let i = 0; i < p.n; i++) if (arr[i] === item.id) idx.push(i);
    if (!idx.length) return;
    eng.select(idx);
    eng.zoomToPoints(idx);
  }

  pickResult(i: number) {
    const p = this.pts(), eng = this.engine;
    if (!p || !eng) return;
    this.query.set('');
    eng.select([i]);
    eng.zoomToPoint(i);
  }

  setLegendFilter(v: string) { this.legendFilter.set(v); }
  clearSelection() { this.engine?.deselect(); }
  resetView() { this.engine?.reset(); }
  focusCluster(c: number) {
    const info = this.clusterById().get(c);
    if (info) this.pickLegend({ id: c, label: info.label, n: info.n, color: '' });
  }

  // --- Détails d'un point ---
  info(i: number) {
    const p = this.pts(), cl = this.clusters();
    if (!p || !cl) return null;
    const names = this.names();
    const fullName = names?.[i] ?? p.ids[i];
    return {
      id: p.ids[i], name: fullName, stars: p.stars[i], language: cl.languages[p.lang[i]] ?? '?', year: p.year[i] || null,
      cluster: this.clusterById().get(p.cluster[i]), github: names ? `https://github.com/${fullName}` : null,
    };
  }
  hoverInfo = computed(() => { const h = this.hovered(); return h ? { ...h, ...this.info(h.i)! } : null; });
  detailInfo = computed(() => { const d = this.detail(); return d == null ? null : this.info(d); });

  // Carte du repo sélectionné (même carte que la page Home) : données de l'analyzer tout de suite,
  // puis enrichie par l'API GitHub publique (description, forks, avatar, topics) si elle répond.
  private ghCache = new Map<string, Repository | null>();
  private ghFetched = signal(0);
  card = computed<Repository | null>(() => {
    this.ghFetched();
    const d = this.detailInfo();
    if (!d) return null;
    const gh = this.ghCache.get(d.name);
    if (gh) return gh;
    const [owner, ...rest] = d.name.split('/');
    const lang = d.language && d.language !== 'other' ? d.language : null;
    return {
      id: d.id, name: rest.join('/') || d.name, full_name: d.name, description: d.cluster ? `Cluster: ${d.cluster.label}` : null,
      url: `https://github.com/${d.name}`, stars: d.stars, forks: 0, language: lang, language_color: lang ? (LANG_COLORS[lang] ?? '#667') : null,
      owner_login: owner, owner_avatar_url: `https://github.com/${owner}.png?size=160`, topics: [],
    } as Repository;
  });
  // Opening a card shows the README window (with the button to open GitHub) instead of leaving the site.
  opened = signal<Repository | null>(null);
  openCard(r: Repository) { this.opened.set(r); }


  // --- Calcul d'une nouvelle projection (administrateur) ---
  compute() {
    if (this.acting() || this.jobRunning()) return;
    this.acting.set(true);
    this.actionError.set(null);
    this.api.startProjection().subscribe({
      next: j => { this.acting.set(false); this.follow(j); },
      error: err => { this.acting.set(false); this.actionError.set(err?.status === 401 ? 'Your session expired: please log in again.' : describeError(err, 'Could not start the computation')); },
    });
  }

  private follow(j: AnalyzerJob) {
    this.job.set(j);
    this.stopPoll();
    if (j.status !== 'running') { this.load(); return; }
    this.polls = 0;
    this.timer = setInterval(() => {
      if (++this.polls > POLL_MAX) { this.stopPoll(); return; }
      this.api.job(j.id).subscribe({
        next: cur => { this.job.set(cur); if (cur.status !== 'running') { this.stopPoll(); this.load(); } },
        error: err => { if (err?.status === 401 || err?.status === 403 || err?.status === 404) this.stopPoll(); },
      });
    }, POLL_MS);
  }
  private stopPoll() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  jobMessage(j: AnalyzerJob): string | null { const m = j['message'] ?? j['error']; return typeof m === 'string' && m ? translateJobMessage(m) : null; }
  date(v: string | null | undefined) { return parseUtc(v); }
}
