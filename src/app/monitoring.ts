import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { AnalyzerService } from './analyzer.service';
import { describeError } from './analyzer-errors';
import { AuthService } from './auth.service';
import { AnalyzerJob, AnalyzerStatus, DriftHistoryItem, DriftMetric, DriftRun, Loaded, MetricPoint } from './models';
import { parseUtc } from './time.util';
import { SCOPE_INFO, metricInfo, translateNote, translateJobMessage } from './metric-info';

const POLL_MS = 3000;
const POLL_MAX = 200; // ~10 min, puis on arrête d'interroger (le job continue côté analyzer)
const STATUS_COLOR: Record<string, string> = { ok: '#3fb950', warning: '#d9822b', alert: '#e5534b' };
const loading = <T>(): Loaded<T> => ({ state: 'loading', data: null, message: null });

@Component({
  selector: 'app-monitoring',
  imports: [DatePipe],
  template: `
    <section class="ops-page">
      <div class="ops-head">
        <div>
          <h1>Monitoring</h1>
          <p class="ops-sub">MLOps view: data drift of the embeddings, analyses, models and environments.</p>
        </div>
        <div class="ops-actions">
          @if (checkedAt(); as t) { <small>Last update {{ t | date: 'HH:mm:ss' }}</small> }
          <button class="ops-btn" (click)="refresh()" [disabled]="refreshing()">{{ refreshing() ? 'Loading…' : 'Refresh' }}</button>
        </div>
      </div>

      <div class="ops-section">
        <h2>Data drift &amp; alerts</h2>
        @if (shown().state === 'loading') {
          <p class="ops-empty">Loading the latest analysis…</p>
        } @else if (shown().state === 'error') {
          <p class="ops-notice">Could not read the analyzer: {{ shown().message }}</p>
        } @else if (shown().state === 'auth') {
          <p class="ops-notice">The analyzer requires a login to read results.
            <button class="ops-btn ghost" (click)="auth.open('login')">Login / Register</button></p>
        } @else if (shown().state === 'empty' || !run()) {
          <p class="ops-empty">No analysis yet. @if (auth.isAdmin()) { Create a baseline, then run an analysis below. } @else { An administrator must create a baseline and run an analysis. }</p>
        } @else if (run(); as r) {
          <div class="ops-card">
            <div class="ops-card-head">
              <div>
                <div class="ops-card-title">Analysis #{{ r.id }} @if (selected()) { <small class="ops-card-meta">· selected from history</small> }</div>
                <div class="ops-card-meta">Window axis: {{ r.window_axis ?? '—' }} · embeddings vs. baseline reference</div>
              </div>
              <span [class]="'ops-badge ' + badge(overall())">{{ overall() ?? r.status }}</span>
            </div>
            @if (r.error) { <p class="ops-notice">Analysis {{ r.status }}: {{ r.error }}</p> }
            <div class="ops-tiles">
              <div class="ops-tile" [class.idle]="!overall()">
                <div class="label">Drift status</div>
                <div class="value">{{ overall() ?? '—' }}</div>
                <div class="hint">Worst status across metrics</div>
              </div>
              <div class="ops-tile" [class.idle]="!counts()">
                <div class="label">Alerts</div>
                <div class="value">{{ counts()?.alert ?? 0 }} <small>alert · {{ counts()?.warning ?? 0 }} warning · {{ counts()?.ok ?? 0 }} ok</small></div>
                <div class="hint">Metrics by status</div>
              </div>
              <div class="ops-tile">
                <div class="label">Last analysis</div>
                <div class="value">{{ date(r.finished_at ?? r.started_at) ? (date(r.finished_at ?? r.started_at) | date: 'dd/MM HH:mm') : '—' }}</div>
                <div class="hint">{{ r.status }}@if (r.trigger) { · {{ r.trigger }} }</div>
              </div>
              <div class="ops-tile">
                <div class="label">Window</div>
                <div class="value">{{ r.n_analyzed ?? '—' }}@if (r.n_window != null) { <small> / {{ r.n_window }} repos</small> }</div>
                <div class="hint">@if (date(r.window_start); as ws) { {{ ws | date: 'dd/MM HH:mm' }} → {{ date(r.window_end) | date: 'dd/MM HH:mm' }} } @else { Analyzed / in window }</div>
              </div>
              <div class="ops-tile" [class.idle]="!r.baseline_id">
                <div class="label">Baseline</div>
                <div class="value">{{ r.baseline_name ?? (r.baseline_id ? '#' + r.baseline_id : '—') }}</div>
                <div class="hint">@if (r.n_reference != null) { {{ r.n_reference }} reference repos } @else { No baseline }@if (r.baseline_created_at) { · {{ date(r.baseline_created_at) | date: 'dd/MM HH:mm' }} }</div>
              </div>
              <div class="ops-tile" [class.idle]="!r.model_name">
                <div class="label">Embedding model</div>
                <div class="value mono">{{ r.model_name ?? '—' }}</div>
                <div class="hint">@if (r.app_version) { Analyzer {{ r.app_version }} } @else { Model of the embeddings }</div>
              </div>
            </div>
            @if (interpretation().length) {
              <h3 class="ops-sub-title">Interpretation</h3>
              <ul class="ops-list">@for (line of interpretation(); track $index) { <li>{{ line }}</li> }</ul>
            }
          </div>
        }
      </div>

      <div class="ops-section">
        <h2>Actions</h2>
        <div class="ops-card">
          @if (auth.isAdmin()) {
            <div class="ops-actions">
              <button class="ops-btn" (click)="run_('analyze')" [disabled]="acting() || jobRunning()">Run analysis</button>
              <button class="ops-btn ghost" (click)="showBaseline.set(!showBaseline())" [disabled]="acting() || jobRunning()">New baseline…</button>
              <button class="ops-btn ghost" disabled title="Pipeline not connected yet">Retrain model</button>
              <small>Logged in as {{ auth.user()?.username }} (admin). Jobs run on the analyzer; this page follows them.</small>
            </div>
            @if (showBaseline()) {
              <form class="ops-form" (submit)="$event.preventDefault(); run_('baseline')">
                <label>Name (optional)
                  <input type="text" [value]="baselineName()" (input)="baselineName.set($any($event.target).value)" placeholder="e.g. 2026-12 reference" maxlength="80">
                </label>
                <label class="check"><input type="checkbox" [checked]="baselineForce()" (change)="baselineForce.set($any($event.target).checked)">
                  Force (replace the current baseline even if the analyzer would refuse)</label>
                <div class="ops-actions">
                  <button class="ops-btn" type="submit" [disabled]="acting() || jobRunning()">Create baseline</button>
                  <small>A baseline freezes the current embeddings as the "normal" reference: future analyses are compared to it.</small>
                </div>
              </form>
            }
          } @else if (auth.isLoggedIn()) {
            <div class="ops-actions">
              <button class="ops-btn" disabled>Run analysis</button>
              <button class="ops-btn ghost" disabled>New baseline…</button>
              <small>Logged in as {{ auth.user()?.username }} ({{ auth.user()?.role }}): administrator rights are required to launch jobs.</small>
            </div>
          } @else {
            <div class="ops-actions">
              <button class="ops-btn" (click)="auth.open('login')">Login / Register</button>
              <small>@if (auth.sessionExpired()) { Your session expired. } Log in to launch analyses and follow jobs.</small>
            </div>
          }
          @if (actionError(); as e) { <p class="ops-notice">{{ e }}</p> }
          @if (job(); as j) {
            <div class="ops-job">
              <span [class]="'ops-badge ' + jobBadge(j.status)">{{ j.status }}</span>
              <span><b>{{ jobKind(j) }}</b> #{{ j.id }}</span>
              @if (jobMessage(j); as m) { <span class="ops-card-meta">{{ m }}</span> }
            </div>
          }
          @if (auth.isLoggedIn()) {
            <h3 class="ops-sub-title">Recent jobs</h3>
            @if (jobs().state === 'ok' && jobs().data?.length) {
              <div class="ops-scroll">
                <table class="ops-table">
                  <thead><tr><th>#</th><th>Type</th><th>Status</th><th>Started</th><th>Detail</th></tr></thead>
                  <tbody>
                    @for (j of jobs().data!.slice(0, 8); track j.id) {
                      <tr>
                        <td>{{ j.id }}</td><td>{{ jobKind(j) }}</td>
                        <td><span [class]="'ops-badge ' + jobBadge(j.status)">{{ j.status }}</span></td>
                        <td>{{ date(j['started_at']) ? (date(j['started_at']) | date: 'dd/MM HH:mm:ss') : '—' }}</td>
                        <td class="ops-card-meta">{{ jobMessage(j) ?? '' }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            } @else if (jobs().state === 'loading') {
              <p class="ops-card-meta">Loading…</p>
            } @else {
              <p class="ops-card-meta">{{ jobs().state === 'ok' || jobs().state === 'empty' ? 'No job yet.' : jobs().message }}</p>
            }
          }
        </div>
      </div>

      @if (run(); as r) {
        <div class="ops-section">
          <h2>Metrics <small class="ops-card-meta">analysis #{{ r.id }} · click a row for its history, ▾ for its explanation</small></h2>
          <div class="ops-actions"><button class="ops-btn ghost" (click)="toggleAll()">{{ expanded().size ? 'Hide all explanations' : 'Show all explanations' }}</button></div>
          @if (groups().length === 0) {
            <p class="ops-empty">This analysis has no metrics.</p>
          } @else {
            <div class="ops-stack">
              @for (g of groups(); track g.scope) {
                <details class="ops-panel" [open]="g.bad">
                  <summary>
                    <span class="ops-panel-title">{{ g.scope }} <small>{{ g.metrics.length }} metrics</small>
                      @if (scopeInfo(g.scope); as t) { <span class="ops-panel-desc">{{ t }}</span> }
                    </span>
                    <span [class]="'ops-badge ' + badge(g.worst)">{{ g.worst }}</span>
                  </summary>
                  <div class="ops-scroll">
                    <table class="ops-table">
                      <thead><tr><th>Metric</th><th>Value</th><th>Normal (mean ± std)</th><th>Z-score</th><th>Status</th></tr></thead>
                      <tbody>
                        @for (m of g.metrics; track m.name) {
                          <tr class="ops-row" [class.selected]="isPicked(m)" tabindex="0" (click)="pick(m)" (keydown.enter)="pick(m)"
                              [title]="details(m)">
                            <td class="mono"><button class="ops-chev" type="button" [class.open]="isOpen(m)" [attr.aria-expanded]="isOpen(m)"
                                aria-label="Explain this metric" (click)="toggle(m); $event.stopPropagation()" (keydown.enter)="$event.stopPropagation()">▾</button>{{ m.name }}</td>
                            <td>{{ num(m.value) }}</td>
                            <td>{{ num(m.null_mean) }}@if (m.null_std != null) { <small class="ops-card-meta"> ± {{ num(m.null_std) }}</small> }</td>
                            <td>{{ m.z_score != null ? m.z_score.toFixed(2) : '—' }}</td>
                            <td><span [class]="'ops-badge ' + badge(m.status)">{{ m.status }}</span></td>
                          </tr>
                          @if (isOpen(m)) {
                            <tr class="ops-explain"><td colspan="5">{{ info(m) }}</td></tr>
                          }
                        }
                      </tbody>
                    </table>
                  </div>
                </details>
              }
            </div>
          }
          @if (picked(); as p) {
            <div class="ops-card ops-chart-card">
              <div class="ops-card-head">
                <div>
                  <div class="ops-card-title mono">{{ p.scope }} / {{ p.name }}</div>
                  <div class="ops-card-meta">Value over the analyses · shaded band = normal range (mean ± 2 std)</div>
                </div>
                <button class="ops-btn ghost" (click)="clearPick()">Close</button>
              </div>
              @if (metricHist().state === 'loading') {
                <p class="ops-empty">Loading history…</p>
              } @else if (chart(); as c) {
                <svg class="ops-chart" viewBox="0 0 640 190" role="img" [attr.aria-label]="'History of ' + p.name">
                  @if (c.band) { <path [attr.d]="c.band" class="band" /> }
                  <path [attr.d]="c.line" class="line" fill="none" />
                  @for (d of c.dots; track $index) { <circle [attr.cx]="d.x" [attr.cy]="d.y" r="4" [attr.fill]="d.color"><title>{{ d.label }}</title></circle> }
                  <text x="6" y="16" class="axis">{{ c.yMax }}</text>
                  <text x="6" y="162" class="axis">{{ c.yMin }}</text>
                  <text x="52" y="184" class="axis">{{ c.xFirst }}</text>
                  <text x="628" y="184" class="axis" text-anchor="end">{{ c.xLast }}</text>
                </svg>
              } @else {
                <p class="ops-empty">{{ metricHist().state === 'auth' ? 'Login required to read this history.' : metricHist().message ?? 'Not enough points to draw a history yet.' }}</p>
              }
            </div>
          }
        </div>
      }

      <div class="ops-section">
        <h2>History</h2>
        @if (history().state === 'ok' && history().data?.length) {
          <div class="ops-card">
            <div class="ops-scroll">
              <table class="ops-table">
                <thead><tr><th>#</th><th>Date</th><th>Status</th><th>Drift</th><th>Alert / warning / ok</th><th>Analyzed</th><th></th></tr></thead>
                <tbody>
                  @for (h of history().data!; track h.id) {
                    <tr class="ops-row" [class.selected]="isShown(h.id)" tabindex="0" (click)="view(h.id)" (keydown.enter)="view(h.id)">
                      <td>{{ h.id }}</td>
                      <td>{{ date(h.started_at) ? (date(h.started_at) | date: 'dd/MM/yy HH:mm') : '—' }}</td>
                      <td>{{ h.status }}</td>
                      <td>@if (h.overall) { <span [class]="'ops-badge ' + badge(h.overall)">{{ h.overall }}</span> } @else { — }</td>
                      <td>{{ h.counts?.alert ?? 0 }} / {{ h.counts?.warning ?? 0 }} / {{ h.counts?.ok ?? 0 }}</td>
                      <td>{{ h.n_analyzed ?? '—' }}@if (h.n_window != null) { / {{ h.n_window }} }</td>
                      <td>@if (isShown(h.id)) { <small class="ops-card-meta">shown</small> }</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            @if (selected()) { <div class="ops-actions"><button class="ops-btn ghost" (click)="backToLatest()">Back to the latest analysis</button></div> }
          </div>
        } @else if (history().state === 'loading') {
          <p class="ops-empty">Loading history…</p>
        } @else if (history().state === 'auth') {
          <p class="ops-notice">Login required to read the history.</p>
        } @else if (history().state === 'error') {
          <p class="ops-notice">{{ history().message }}</p>
        } @else {
          <p class="ops-empty">No analysis in the history yet.</p>
        }
      </div>

      <div class="ops-section">
        <h2>Models</h2>
        <p class="ops-notice">No model is deployed yet: this part will be populated once the MLOps pipeline is connected.</p>
        <div class="ops-card">
          <div class="ops-scroll">
            <table class="ops-table">
              <thead><tr><th>Model</th><th>Version</th><th>Status</th><th>Environment</th><th>Last trained</th></tr></thead>
              <tbody><tr><td colspan="5" class="ops-empty">No model registered.</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="ops-section">
        <h2>Environments</h2>
        <div class="ops-grid">
          @for (e of environments; track e) {
            <div class="ops-card">
              <div class="ops-card-head"><div class="ops-card-title">{{ e }}</div><span class="ops-badge">No deployment</span></div>
              <div class="ops-card-meta">No model version deployed.</div>
            </div>
          }
        </div>
      </div>
    </section>`,
})
export class Monitoring {
  private api = inject(AnalyzerService);
  auth = inject(AuthService);

  environments = ['Development', 'Staging', 'Production'];

  latest = signal<Loaded<DriftRun>>(loading());
  selected = signal<Loaded<DriftRun> | null>(null); // analyse choisie dans l'historique (sinon la dernière)
  history = signal<Loaded<DriftHistoryItem[]>>(loading());
  jobs = signal<Loaded<AnalyzerJob[]>>(loading());
  checkedAt = signal<Date | null>(null);
  refreshing = signal(false);

  shown = computed(() => this.selected() ?? this.latest());
  run = computed(() => this.shown().data);
  summary = computed(() => this.run()?.summary ?? null);
  overall = computed(() => this.summary()?.overall ?? null);
  counts = computed(() => this.summary()?.counts ?? null);
  interpretation = computed(() => (this.summary()?.interpretation ?? []).filter(l => typeof l === 'string' && l.trim()).map(translateNote));
  groups = computed(() => {
    const by = new Map<string, DriftMetric[]>();
    for (const m of this.run()?.metrics ?? []) by.set(m.scope, [...(by.get(m.scope) ?? []), m]);
    return [...by].map(([scope, metrics]) => {
      const worst = metrics.some(m => m.status === 'alert') ? 'alert' : metrics.some(m => m.status === 'warning') ? 'warning' : metrics.some(m => m.status === 'ok') ? 'ok' : 'info';
      return { scope, metrics, worst, bad: worst === 'alert' || worst === 'warning' };
    });
  });

  // Historique d'une métrique (clic sur une ligne)
  picked = signal<{ scope: string; name: string } | null>(null);
  metricHist = signal<Loaded<MetricPoint[]>>(loading());
  chart = computed(() => this.buildChart(this.metricHist().data));

  // Actions admin et suivi du job
  job = signal<AnalyzerJob | null>(null);
  jobRunning = computed(() => this.job()?.status === 'running');
  acting = signal(false);
  actionError = signal<string | null>(null);
  showBaseline = signal(false);
  baselineName = signal('');
  baselineForce = signal(false);
  private timer: ReturnType<typeof setInterval> | null = null;
  private polls = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPoll());
    // Premier chargement, puis rechargement à chaque connexion / déconnexion (les lectures peuvent exiger un compte).
    effect(() => { this.auth.token(); untracked(() => this.refresh()); });
  }

  refresh() {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    let pending = 3;
    const done = () => { if (--pending === 0) { this.refreshing.set(false); this.checkedAt.set(new Date()); } };
    this.api.driftLatest().subscribe(r => { this.latest.set(r); done(); });
    this.api.history(30).subscribe(h => { this.history.set(h); done(); });
    this.api.status().subscribe(s => { this.adoptRunningJob(s.data); done(); });
    if (this.auth.isLoggedIn()) this.loadJobs(); else this.jobs.set(loading());
  }

  private loadJobs() { this.api.jobs().subscribe(j => this.jobs.set(j)); }

  // Un job lancé depuis un autre onglet / par le scheduler : on le suit aussi.
  private adoptRunningJob(st: AnalyzerStatus | null) {
    const cj = st?.current_job;
    if (!cj || cj['id'] == null || this.timer) return;
    const j: AnalyzerJob = { status: 'running', ...cj, id: cj['id'] };
    this.job.set(j);
    this.track(j);
  }

  // --- Sélection d'une analyse dans l'historique
  view(id: number) {
    if (this.latest().data?.id === id) { this.selected.set(null); return; }
    this.selected.set(loading());
    this.api.driftRun(id).subscribe(r => this.selected.set(r.state === 'ok' ? r : { ...r, message: r.message ?? 'Analysis not found.' }));
  }
  backToLatest() { this.selected.set(null); }
  isShown(id: number) { return this.run()?.id === id; }

  // --- Historique d'une métrique
  pick(m: DriftMetric) {
    if (this.isPicked(m)) { this.clearPick(); return; }
    this.picked.set({ scope: m.scope, name: m.name });
    this.metricHist.set(loading());
    this.api.metricHistory(m.scope, m.name).subscribe(h => { if (this.isPicked(m)) this.metricHist.set(h); });
  }
  clearPick() { this.picked.set(null); }
  isPicked(m: DriftMetric) { const p = this.picked(); return !!p && p.scope === m.scope && p.name === m.name; }

  // --- Explications des métriques (flèche ▾ sous chaque métrique)
  expanded = signal<ReadonlySet<string>>(new Set());
  private key(m: DriftMetric) { return `${m.scope}/${m.name}`; }
  isOpen(m: DriftMetric) { return this.expanded().has(this.key(m)); }
  toggle(m: DriftMetric) {
    const next = new Set(this.expanded());
    const k = this.key(m);
    if (!next.delete(k)) next.add(k);
    this.expanded.set(next);
  }
  toggleAll() { this.expanded.set(this.expanded().size ? new Set() : new Set((this.run()?.metrics ?? []).map(m => this.key(m)))); }
  scopeInfo(scope: string) { return SCOPE_INFO[scope] ?? ''; }
  info(m: DriftMetric) { return metricInfo(m.name, m.value); }

  // --- Actions
  run_(kind: 'analyze' | 'baseline') {
    if (this.acting() || this.jobRunning()) return;
    this.acting.set(true);
    this.actionError.set(null);
    const name = this.baselineName().trim();
    const call = kind === 'analyze' ? this.api.analyze()
      : this.api.baseline({ ...(name ? { name } : {}), ...(this.baselineForce() ? { force: true } : {}) });
    call.subscribe({
      next: j => {
        this.acting.set(false);
        this.showBaseline.set(false);
        this.job.set(j);
        this.track(j);
        if (this.auth.isLoggedIn()) this.loadJobs();
      },
      error: err => {
        this.acting.set(false);
        this.actionError.set(err?.status === 401 ? 'Your session expired: please log in again.' : describeError(err, 'Action failed'));
      },
    });
  }

  private track(j: AnalyzerJob) {
    this.stopPoll();
    if (j.status !== 'running') { this.onJobEnd(); return; }
    this.polls = 0;
    this.timer = setInterval(() => this.poll(j.id), POLL_MS);
  }
  private poll(id: number | string) {
    if (++this.polls > POLL_MAX) { this.stopPoll(); return; }
    this.api.job(id).subscribe({
      next: j => { this.job.set(j); if (j.status !== 'running') { this.stopPoll(); this.onJobEnd(); } },
      error: err => { if (err?.status === 401 || err?.status === 403 || err?.status === 404) this.stopPoll(); }, // sinon réseau : on réessaie
    });
  }
  private stopPoll() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  private onJobEnd() {
    this.api.driftLatest().subscribe(r => this.latest.set(r));
    this.api.history(30).subscribe(h => this.history.set(h));
    if (this.auth.isLoggedIn()) this.loadJobs();
    this.checkedAt.set(new Date());
  }

  // --- Affichage
  date(v: string | null | undefined) { return parseUtc(v); }
  badge(status: string | null | undefined) {
    return ({ ok: 'up', completed: 'up', warning: 'warn', alert: 'down', failed: 'down', refused: 'warn', running: 'checking' } as Record<string, string>)[status ?? ''] ?? '';
  }
  jobBadge(status: string) { return this.badge(status); }
  jobKind(j: AnalyzerJob): string { return String(j['kind'] ?? j['type'] ?? j['job_type'] ?? 'job'); }
  jobMessage(j: AnalyzerJob): string | null {
    const m = j['message'] ?? j['error'] ?? j['detail'] ?? j['reason'] ?? j['result']?.['message'] ?? null;
    return typeof m === 'string' && m ? translateJobMessage(m) : null;
  }
  num(v: number | null | undefined): string {
    if (v == null || !isFinite(v)) return '—';
    return Math.abs(v) >= 1000 ? v.toLocaleString('fr-FR', { maximumFractionDigits: 0 }) : String(parseFloat(v.toPrecision(4)));
  }
  details(m: DriftMetric): string { return m.details && Object.keys(m.details).length ? JSON.stringify(m.details) : ''; }

  // Courbe SVG de la valeur d'une métrique au fil des analyses, avec la bande "normale" (moyenne ± 2 écarts-types).
  private buildChart(points: MetricPoint[] | null) {
    const pts = (points ?? []).filter(p => p.value != null && isFinite(p.value))
      .sort((a, b) => (parseUtc(a.window_end)?.getTime() ?? a.run_id) - (parseUtc(b.window_end)?.getTime() ?? b.run_id));
    if (pts.length < 2) return null;
    const L = 52, R = 628, T = 22, Bt = 160;
    const band = pts.map(p => p.null_mean != null && p.null_std != null ? [p.null_mean - 2 * p.null_std, p.null_mean + 2 * p.null_std] : null);
    const ys = [...pts.map(p => p.value as number), ...band.flatMap(b => b ?? [])];
    let lo = Math.min(...ys), hi = Math.max(...ys);
    if (lo === hi) { lo -= 1; hi += 1; }
    const x = (i: number) => L + (i * (R - L)) / (pts.length - 1);
    const y = (v: number) => Bt - ((v - lo) / (hi - lo)) * (Bt - T);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value as number).toFixed(1)}`).join(' ');
    const idx = band.map((b, i) => (b ? i : -1)).filter(i => i >= 0);
    const bandPath = idx.length < 2 ? null
      : idx.map((i, k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(band[i]![1]).toFixed(1)}`).join(' ') + ' '
        + [...idx].reverse().map(i => `L${x(i).toFixed(1)},${y(band[i]![0]).toFixed(1)}`).join(' ') + ' Z';
    const fmt = (s: string | null) => { const d = parseUtc(s); return d ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) : ''; };
    return {
      line, band: bandPath, yMin: this.num(lo), yMax: this.num(hi),
      xFirst: fmt(pts[0].window_end), xLast: fmt(pts[pts.length - 1].window_end),
      dots: pts.map((p, i) => ({
        x: x(i), y: y(p.value as number), color: STATUS_COLOR[p.status] ?? 'var(--accent)',
        label: `Run #${p.run_id} · ${this.num(p.value)}${p.z_score != null ? ` · z=${p.z_score.toFixed(2)}` : ''} · ${p.status}`,
      })),
    };
  }
}
