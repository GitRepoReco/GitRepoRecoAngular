import { AfterViewInit, Component, DestroyRef, ElementRef, ViewChild, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import createScatterplot from 'regl-scatterplot';
import { scaleLinear } from 'd3-scale';
import { AnalyzerService } from './analyzer.service';
import { describeError } from './analyzer-errors';
import { AuthService } from './auth.service';
import { AnalyzerJob, Loaded, VizClusters, VizPoints, VizStatus } from './models';
import { parseUtc } from './time.util';
import { translateJobMessage } from './metric-info';
import { RepoService, LANG_COLORS } from './repo.service';
import { RepoCard } from './repo-card';
import { RepoDetail } from './repo-detail';
import { Repository } from './models';

type ColorMode = 'cluster' | 'language' | 'stars' | 'year';
type Rgba = [number, number, number, number];
type Plot = ReturnType<typeof createScatterplot>;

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
  n: number; ids: string[]; nx: Float32Array; ny: Float32Array; cluster: Int16Array; stars: Int32Array; lang: Uint8Array; year: Int16Array;
  minStars: number; maxStars: number; minYear: number; maxYear: number;
}
interface Label { text: string; x: number; y: number; cluster: number }
interface Pin { x: number; y: number; name: string; edge: boolean; lx: number; ly: number; line: boolean }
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

  private plot: Plot | null = null;
  private viewX: ((v: number) => number) | null = null;
  private viewY: ((v: number) => number) | null = null;
  private rafLabels = 0;
  private clusterPal: Rgba[] = [];
  private langPal: Rgba[] = [];

  projection = computed(() => this.status().data?.projection ?? null);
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
    this.destroyRef.onDestroy(() => { this.stopPoll(); this.resizer?.disconnect(); cancelAnimationFrame(this.rafLabels); this.plot?.destroy(); });
    // Rechargement quand la session change (lecture privée possible)
    effect(() => { this.auth.token(); untracked(() => { if (this.plot) this.load(); }); });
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
    this.initPlot();
    this.load();
  }

  // --- Scatterplot WebGL ---
  private initPlot() {
    const stage = this.stageRef.nativeElement, canvas = this.canvasRef.nativeElement;
    const { width, height } = stage.getBoundingClientRect();
    const xScale = scaleLinear().domain([-1, 1]);
    const yScale = scaleLinear().domain([-1, 1]);
    try {
      this.plot = createScatterplot({
        canvas, width: Math.max(width, 300), height: Math.max(height, 300), xScale, yScale,
        pointSize: 2.2, opacity: 0.85, backgroundColor: [0, 0, 0, 0], colorBy: 'valueA',
        pointColor: [[0.5, 0.5, 0.5, 1]], pointColorHover: this.themeIsLight() ? [0, 0, 0, 1] : [1, 1, 1, 1], pointColorActive: [1, 0.2, 0.35, 1], pointSizeSelected: 6,
        lassoColor: [0.4, 0.6, 1, 1], pointOutlineWidth: 0,
      });
    } catch (e) {
      console.error('WebGL indisponible', e);
      this.webgl.set(false);
      return;
    }
    const plot = this.plot;
    // 'view' : la caméra bouge ; 'draw' : premier affichage (les échelles de la vue n'arrivent qu'avec ces événements)
    const onView = ({ xScale: xs, yScale: ys }: any) => { if (xs && ys) { this.viewX = xs; this.viewY = ys; this.scheduleLabels(); } };
    plot.subscribe('view', onView);
    plot.subscribe('draw', onView);
    plot.subscribe('pointOver', (i: number) => {
      const pos = plot.getScreenPosition(i);
      this.hovered.set(pos ? { i, x: pos[0], y: pos[1] } : null);
    });
    plot.subscribe('pointOut', () => this.hovered.set(null));
    plot.subscribe('select', ({ points }: { points: number[] }) => this.onSelect(points));
    plot.subscribe('deselect', () => { this.detail.set(null); this.group.set(null); this.scheduleLabels(); });
    this.resizer = new ResizeObserver(() => {
      const r = stage.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) plot.set({ width: r.width, height: r.height });
    });
    this.resizer.observe(stage);
  }

  private themeIsLight() { return document.documentElement.dataset['theme'] === 'light'; }

  // --- Chargement des données ---
  load() {
    this.loadError.set(null);
    this.status.set({ state: 'loading', data: null, message: null });
    this.api.vizStatus().subscribe(st => {
      this.status.set(st);
      if (st.state === 'ok' && st.data?.projection) {
        if (st.data.projection.id !== this.pts()?.n && !this.loading()) this.loadProjection();
      } else {
        const cj = st.data?.current_job;
        if (cj && cj['id'] != null && cj['kind'] === 'projection' && !this.timer) this.follow({ status: 'running', ...cj, id: cj['id'] });
      }
    });
  }

  private loadProjection() {
    this.loading.set(true);
    let pending = 2;
    let points: Loaded<VizPoints> | null = null, clusters: Loaded<VizClusters> | null = null;
    const done = () => {
      if (--pending > 0) return;
      this.loading.set(false);
      if (points?.state === 'ok' && clusters?.state === 'ok' && points.data && clusters.data) this.show(points.data, clusters.data);
      else this.loadError.set(points?.message ?? clusters?.message ?? 'Could not load the projection.');
    };
    this.api.vizPoints().subscribe(r => { points = r; done(); });
    this.api.vizClusters().subscribe(r => { clusters = r; done(); });
  }

  private show(d: VizPoints, cl: VizClusters) {
    const n = d.n;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minS = Infinity, maxS = 0, minYr = Infinity, maxYr = 0;
    for (let i = 0; i < n; i++) {
      const x = d.x[i], y = d.y[i];
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      const s = d.stars[i]; if (s < minS) minS = s; if (s > maxS) maxS = s;
      const yr = d.year[i]; if (yr > 0) { if (yr < minYr) minYr = yr; if (yr > maxYr) maxYr = yr; }
    }
    // Coordonnées normalisées dans [-0.95, 0.95] sur chaque axe (les distances d'UMAP n'ont pas d'unité : on remplit toute la zone)
    const fx = (v: number) => ((v - minX) / Math.max(maxX - minX, 1e-9)) * 1.9 - 0.95;
    const fy = (v: number) => ((v - minY) / Math.max(maxY - minY, 1e-9)) * 1.9 - 0.95;
    const nx = new Float32Array(n), ny = new Float32Array(n);
    for (let i = 0; i < n; i++) { nx[i] = fx(d.x[i]); ny[i] = fy(d.y[i]); }
    this.normX = fx; this.normY = fy;
    this.pts.set({
      n, ids: d.ids, nx, ny, cluster: Int16Array.from(d.cluster), stars: Int32Array.from(d.stars), lang: Uint8Array.from(d.lang), year: Int16Array.from(d.year),
      minStars: minS, maxStars: maxS, minYear: isFinite(minYr) ? minYr : 0, maxYear: maxYr,
    });
    this.clusters.set(cl);
    const nc = Math.max(64, ...cl.clusters.map(c => c.cluster + 1));
    this.clusterPal = Array.from({ length: nc }, (_, c) => hsl((c * 137.508) % 360, 0.7, c % 2 ? 0.62 : 0.52));
    this.langPal = cl.languages.map((l, i) => (l === 'other' || l === 'unknown' ? [0.55, 0.57, 0.62, 1] as Rgba : hsl((i * 360) / Math.max(cl.languages.length - 1, 1) + 10, 0.72, 0.56)));
    this.applyColors();
    // Noms complets (recherche, infobulle) : chargés en arrière-plan
    this.api.vizNames().subscribe(r => {
      if (r.state === 'ok' && r.data && r.data.length === n) { this.lower = r.data.map(s => s.toLowerCase()); this.names.set(r.data); }
    });
  }
  private normX: (v: number) => number = v => v;
  private normY: (v: number) => number = v => v;

  // Redessine avec le mode de couleur courant (catégoriel : cluster / langage ; continu : stars / année)
  private applyColors() {
    const p = this.pts(), plot = this.plot, mode = this.colorMode();
    if (!p || !plot) return;
    const z = new Float32Array(p.n);
    let palette: Rgba[], type: 'categorical' | 'continuous';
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
    plot.set({ pointColor: palette, colorBy: 'valueA' });
    plot.draw({ x: p.nx, y: p.ny, valueA: z } as any, { zDataType: type } as any).then(() => this.scheduleLabels());
  }

  setMode(m: ColorMode) { this.colorMode.set(m); }

  // --- Étiquettes de clusters (HTML au-dessus du canvas, sans chevauchement) ---
  private scheduleLabels() {
    cancelAnimationFrame(this.rafLabels);
    this.rafLabels = requestAnimationFrame(() => this.computeLabels());
  }

  private computeLabels() {
    const cl = this.clusters(), vx = this.viewX, vy = this.viewY;
    this.computePin();
    if (!this.showLabels() || !cl || !vx || !vy) { this.labels.set([]); return; }
    const { width: W, height: H } = this.stageRef.nativeElement.getBoundingClientRect();
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const out: Label[] = [];
    for (const c of [...cl.clusters].sort((a, b) => b.n - a.n)) {
      const sx = vx(this.normX(c.x)), sy = vy(this.normY(c.y));
      if (!(sx > 10 && sx < W - 10 && sy > 10 && sy < H - 10)) continue;
      const text = c.short || c.label;
      const w = Math.min(190, text.length * 6.6 + 18), h = 22;
      const r = { x: sx - w / 2, y: sy - h / 2, w, h };
      if (placed.some(q => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y)) continue;
      placed.push(r);
      out.push({ text, x: sx, y: sy, cluster: c.cluster });
      if (out.length >= LABEL_MAX) break;
    }
    this.labels.set(out);
  }

  // Épingle du repo sélectionné : suit la caméra, et un trait la relie à sa carte (colonne de droite)
  private computePin() {
    const d = this.detail(), p = this.pts(), vx = this.viewX, vy = this.viewY;
    if (d == null || !p || !vx || !vy) { this.pin.set(null); return; }
    const st = this.stageRef.nativeElement, sr = st.getBoundingClientRect();
    const rawX = vx(p.nx[d]), rawY = vy(p.ny[d]);
    const x = Math.min(Math.max(rawX, 14), sr.width - 14), y = Math.min(Math.max(rawY, 14), sr.height - 14);
    const card = st.parentElement?.querySelector('.viz-pick') as HTMLElement | null;
    let ly = sr.height / 2, line = false;
    if (card) { const cr = card.getBoundingClientRect(); ly = Math.min(Math.max(cr.top + Math.min(cr.height, 160) / 2 - sr.top, 8), sr.height - 8); line = cr.width > 0; }
    this.pin.set({ x, y, name: this.lower.length ? (this.names()?.[d] ?? '') : '', edge: x !== rawX || y !== rawY, lx: sr.width, ly, line });
  }

  // --- Sélection, recherche, légende ---
  private onSelect(points: number[]) {
    const p = this.pts(), cl = this.clusters();
    if (!p || !cl || points.length === 0) { this.detail.set(null); this.group.set(null); this.scheduleLabels(); return; }
    if (points.length === 1) { this.detail.set(points[0]); this.group.set(null); this.scheduleLabels(); return; }
    const byCluster = new Map<number, number>(), byLang = new Map<number, number>();
    for (const i of points) {
      byCluster.set(p.cluster[i], (byCluster.get(p.cluster[i]) ?? 0) + 1);
      byLang.set(p.lang[i], (byLang.get(p.lang[i]) ?? 0) + 1);
    }
    const top = <K,>(m: Map<K, number>, label: (k: K) => string) =>
      [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => ({ label: label(k), n }));
    this.detail.set(null);
    this.scheduleLabels();
    this.group.set({
      n: points.length,
      clusters: top(byCluster, k => this.clusterById().get(k)?.label ?? `cluster ${k}`),
      languages: top(byLang, k => cl.languages[k] ?? '?'),
    });
  }

  pickLegend(item: LegendItem) {
    const p = this.pts(), plot = this.plot, mode = this.colorMode();
    if (!p || !plot) return;
    const idx: number[] = [];
    const arr = mode === 'cluster' ? p.cluster : p.lang;
    for (let i = 0; i < p.n; i++) if (arr[i] === item.id) idx.push(i);
    if (!idx.length) return;
    plot.select(idx);
    plot.zoomToPoints(idx, { transition: true, transitionDuration: 600 } as any);
  }

  pickResult(i: number) {
    const p = this.pts(), plot = this.plot;
    if (!p || !plot) return;
    this.query.set('');
    plot.select(i);
    plot.zoomToLocation([p.nx[i], p.ny[i]], 0.05, { transition: true, transitionDuration: 700 } as any);   // 0.25 = 4x ; 0.05 = ~20x : voisinage immédiat
  }

  setLegendFilter(v: string) { this.legendFilter.set(v); }
  clearSelection() { this.plot?.deselect(); }
  resetView() { this.plot?.reset(); }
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
