import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import { AuthService } from './auth.service';
import { Loaded, TopicParamSpec, TopicsHealth, TopicsJob, TopicsModel, TopicsOverview, TopicsServing } from './models';
import { TOPICS_BASE_URL } from './api.config';
import { TopicsService } from './topics.service';
import { describeTopicsError } from './topics-errors';
import { TOPIC_PARAM_GROUPS } from './topics-info';
import { toEnglish } from './i18n-en';
import { TopicsDetail } from './topics-detail';

const FAST_MS = 3000;     // un job tourne ou attend : suivi serré
const SLOW_MS = 30_000;
const loading = <T>(): Loaded<T> => ({ state: 'loading', data: null, message: null });
const fmtInt = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('en-US') : '—');

// Page « Topics » : versions de modèles de topics (BERTopic + baseline kNN), entraînement distant avec choix des hyperparamètres,
// suivi des jobs, métriques, activation d'une version, et métriques de service. Lectures ouvertes à tous, actions réservées aux admins.
@Component({
  selector: 'app-topics',
  imports: [DatePipe, FormsModule, RouterLink, TopicsDetail],
  template: `
    <section class="ops-page">
      <div class="ops-head">
        <div>
          <a class="back" routerLink="/monitoring">← Monitoring</a>
          <h1>Topic modeling</h1>
          <p class="ops-sub">Topic models (BERTopic), versions, remote training, metrics and the version used for recommendations.</p>
        </div>
        <div class="ops-actions">
          @if (checkedAt(); as t) { <small>Last update {{ t | date: 'HH:mm:ss' }}</small> }
          <button class="ops-btn" (click)="refresh(true)" [disabled]="refreshing()">{{ refreshing() ? 'Loading…' : 'Refresh' }}</button>
        </div>
      </div>

      @if (flash(); as f) {
        <p [class]="f.ok ? 'ops-notice ok' : 'ops-notice err'" role="status">{{ f.text }} <button class="x" (click)="flash.set(null)" aria-label="Dismiss">✕</button></p>
      }
      @if (!auth.isAdmin()) {
        <p class="ops-notice">Read-only view. @if (auth.isLoggedIn()) { Your account is not an administrator: } @else { <button class="ops-btn ghost" (click)="auth.open('login')">Login / Register</button> as an administrator to }
          train, evaluate and put versions into service.</p>
      }

      <div class="ops-section">
        <h2>Service</h2>
        <div class="ops-tiles">
          <div class="ops-tile"><div class="label">Topics service</div>
            <div class="value"><span [class]="'ops-badge ' + health().state">{{ health().state === 'checking' ? 'Checking…' : health().state === 'up' ? 'Operational' : 'Down' }}</span></div>
            <div class="hint">{{ health().latencyMs !== null ? health().latencyMs + ' ms · ' : '' }}{{ version() ? 'v' + version() + ' · ' : '' }}{{ baseUrl }}</div></div>
          <div class="ops-tile" [class.idle]="!active()"><div class="label">Version in service</div>
            <div class="value">{{ active()?.name ?? 'None' }}</div>
            <div class="hint">@if (active(); as a) { #{{ a.id }} · {{ a.n_topics ?? '—' }} topics } @else { No version is used for recommendations yet }</div></div>
          <div class="ops-tile" [class.idle]="!overview().data?.active_model"><div class="label">Coverage</div>
            <div class="value">{{ coverage() }}</div>
            <div class="hint">@if (overview().data?.active_model; as a) { {{ fmtInt(a.n_assigned_repos) }} of {{ fmtInt(overview().data?.n_embeddings) }} repositories assigned@if ((a.n_unassigned_repos ?? 0) > 0) { · {{ fmtInt(a.n_unassigned_repos) }} waiting } } @else { —}</div></div>
          <div class="ops-tile"><div class="label">GitHub profiles</div><div class="value">{{ fmtInt(overview().data?.n_profiles) }}</div><div class="hint">usable for recommendations and evaluation</div></div>
          <div class="ops-tile" [class.idle]="overview().data?.job_manager !== 'active'"><div class="label">Job runner</div>
            <div class="value">{{ overview().data?.job_manager === 'active' ? (runningJob() ? 'Busy' : 'Idle') : overview().data ? 'Inactive' : '—' }}</div>
            <div class="hint">{{ runningJob() ? 'job #' + runningJob()!.id + ' · ' + runningJob()!.kind : 'one job at a time, in its own process' }}</div></div>
        </div>
        @if (health().state === 'down') { <p class="ops-notice">The topics service does not answer ({{ baseUrl }}). Is the container running?</p> }
        @if (overview().data?.job_manager === 'inactive') { <p class="ops-notice">The job runner is inactive: trainings will stay queued until the service is restarted.</p> }
      </div>

      <div class="ops-section">
        <h2>Versions</h2>
        @if (models().state === 'loading') { <p class="ops-empty">Loading versions…</p> }
        @else if (models().state === 'auth') { <p class="ops-notice">Reading is restricted. <button class="ops-btn ghost" (click)="auth.open('login')">Login / Register</button></p> }
        @else if (models().state === 'error') { <p class="ops-notice">Could not read the topics service: {{ models().message }}</p> }
        @else if (!modelList().length) { <p class="ops-empty">No version yet. @if (auth.isAdmin()) { Train the first one below. } @else { An administrator has to train the first one. }</p> }
        @else {
          <div class="ops-card"><div class="ops-scroll"><table class="ops-table">
            <thead><tr><th>Version</th><th>Type</th><th>Status</th><th>Topics</th><th title="Share of repositories attached to no topic">Outliers</th><th title="Topic coherence (NPMI)">Coherence</th><th>Created</th>@if (auth.isAdmin()) { <th></th> }</tr></thead>
            <tbody>
              @for (m of modelList(); track m.id) {
                <tr class="ops-row" [class.selected]="m.id === selectedId()" (click)="select(m.id)" tabindex="0" (keydown.enter)="select(m.id)">
                  <td><b>#{{ m.id }}</b> {{ m.name }}</td>
                  <td>{{ m.algorithm === 'bertopic' ? 'BERTopic' : 'kNN baseline' }}</td>
                  <td><span [class]="'ops-badge ' + badge(m.status)">{{ m.status }}</span></td>
                  <td>{{ m.n_topics ?? '—' }}</td>
                  <td>{{ pct(m.metrics['outlier_rate']) }}</td>
                  <td>{{ num(m.metrics['npmi_mean']) }}</td>
                  <td>{{ m.created_at | date: 'dd/MM HH:mm' }}</td>
                  @if (auth.isAdmin()) {
                    <td class="end" (click)="$event.stopPropagation()">
                      @if (m.status === 'candidate' || m.status === 'archived') { <button class="ops-btn ghost" (click)="activate(m)" [disabled]="busy()">Put into service</button> }
                    </td>
                  }
                </tr>
              }
            </tbody></table></div></div>
        }

        @if (auth.isAdmin()) {
          <details class="ops-panel newform" [open]="showForm()" (toggle)="showForm.set($any($event.target).open)" #formPanel>
            <summary><span class="ops-panel-title">New version <small>train a BERTopic model with your own hyperparameters, or add the kNN baseline</small></span></summary>
            <div class="ops-panel-body">
              @if (params().state === 'loading') { <p class="ops-card-meta">Loading the form…</p> }
              @else if (params().state !== 'ok') { <p class="ops-notice">Could not load the hyperparameters ({{ params().message ?? 'service unavailable' }}).</p> }
              @else {
                <form (submit)="$event.preventDefault(); train()" class="train">
                  <div class="row2">
                    <label>Name<input name="name" [(ngModel)]="formName" maxlength="80" placeholder="e.g. bertopic-fine-30" aria-label="Version name"></label>
                    <label>Start from<select name="from" [ngModel]="fromId()" (ngModelChange)="startFrom($event)" aria-label="Start from a version">
                      <option [ngValue]="null">Default values</option>
                      @for (m of bertopicModels(); track m.id) { <option [ngValue]="m.id">#{{ m.id }} · {{ m.name }}</option> }
                    </select></label>
                  </div>
                  @for (g of groups; track g.title) {
                    <fieldset>
                      <legend>{{ g.title }} <small>{{ g.hint }}</small></legend>
                      <div class="fields">
                        @for (k of g.keys; track k) {
                          @if (spec(k); as s) {
                            <label [class.check]="s.type === 'bool'" [title]="en(s.description)">
                              @if (s.type === 'bool') {
                                <input type="checkbox" [name]="k" [attr.data-k]="k" [ngModel]="form()[k]" (ngModelChange)="setField(k, $event)"> {{ k }}
                              } @else if (s.type === 'choice') {
                                <span>{{ k }}</span><select [name]="k" [attr.data-k]="k" [ngModel]="form()[k]" (ngModelChange)="setField(k, $event)">@for (c of s.choices ?? []; track c) { <option [value]="c">{{ c }}</option> }</select>
                              } @else {
                                <span>{{ k }}</span><input type="number" [name]="k" [attr.data-k]="k" [ngModel]="form()[k]" (ngModelChange)="setField(k, $event)"
                                  [attr.min]="s.min ?? null" [attr.max]="s.max ?? null" [step]="s.type === 'float' ? 'any' : 1">
                              }
                              <small>{{ en(s.description) }}@if (s.min !== undefined || s.max !== undefined) { ({{ s.min ?? '…' }} – {{ s.max ?? '…' }}) }@if (isChanged(k)) { · <b>changed</b> }</small>
                            </label>
                          }
                        }
                      </div>
                    </fieldset>
                  }
                  <p class="ops-card-meta">Training runs in its own process on the server (up to 16 GB and 4 cores, released when it ends) and typically takes 10 to 30 minutes on the whole corpus. Only one job runs at a time; others wait in line.</p>
                  <div class="btns">
                    <button class="ops-btn" type="submit" [disabled]="busy() || !formName.trim()">{{ busy() ? 'Sending…' : 'Train' }}</button>
                    <button class="ops-btn ghost" type="button" (click)="resetForm()">Reset values</button>
                    <button class="ops-btn ghost" type="button" (click)="addKnn()" [disabled]="busy() || !formName.trim()" title="Nearest neighbours on the embeddings, no topics: the reference to beat">Add as kNN baseline instead</button>
                  </div>
                </form>
              }
            </div>
          </details>
        }
      </div>

      <div class="ops-section">
        <h2>Jobs</h2>
        @if (jobs().state === 'loading') { <p class="ops-empty">Loading jobs…</p> }
        @else if (!jobList().length) { <p class="ops-empty">No job yet.</p> }
        @else {
          <div class="ops-card"><div class="ops-scroll"><table class="ops-table">
            <thead><tr><th>Job</th><th>Version</th><th>Status</th><th class="wide">Progress</th><th>Requested</th><th></th></tr></thead>
            <tbody>
              @for (j of jobList(); track j.id) {
                <tr class="ops-row" [class.selected]="openJob()?.id === j.id" (click)="toggleJob(j)" tabindex="0" (keydown.enter)="toggleJob(j)">
                  <td><b>#{{ j.id }}</b> {{ kindLabel(j.kind) }}</td>
                  <td>@if (j.model_id) { #{{ j.model_id }} }</td>
                  <td><span [class]="'ops-badge ' + jobBadge(j.status)">{{ j.status }}</span></td>
                  <td>
                    @if (j.status === 'running' || j.status === 'queued') {
                      <div class="bar"><i [style.width.%]="j.progress * 100"></i></div>
                      <small>{{ j.status === 'queued' ? 'waiting for the runner' : en(j.message ?? j.step ?? '') }}</small>
                    } @else { <small>{{ en(j.message) }}</small> }
                  </td>
                  <td><small>{{ j.requested_at | date: 'dd/MM HH:mm' }}@if (j.requested_by) { · {{ j.requested_by }} }@if (duration(j); as d) { · {{ d }} }</small></td>
                  <td class="end" (click)="$event.stopPropagation()">
                    @if (auth.isAdmin() && (j.status === 'running' || j.status === 'queued')) { <button class="ops-btn ghost" (click)="cancel(j)" [disabled]="busy()">Cancel</button> }
                  </td>
                </tr>
                @if (openJob()?.id === j.id) {
                  <tr class="ops-explain"><td colspan="6">
                    @if (openJob()?.events; as ev) {
                      <pre class="log">@for (e of ev; track e.id) {{{ e.at | date: 'HH:mm:ss' }} {{ e.level === 'error' ? '✖' : '·' }} {{ en(e.message) }}
}@empty {(no event yet)}</pre>
                    } @else { Loading the log… }
                  </td></tr>
                }
              }
            </tbody></table></div></div>
        }
      </div>

      @if (selectedId() !== null) {
        <div class="ops-section">
          <h2>Version #{{ selectedId() }}</h2>
          <topics-detail [modelId]="selectedId()!" [isAdmin]="auth.isAdmin()" [allModels]="modelList()" [refreshKey]="refreshKey()"
            (changed)="refresh()" (retrain)="retrainFrom($event)" (notify)="flash.set($event)" />
        </div>
      }

      <div class="ops-section">
        <h2>Recommendations served</h2>
        @if (serving().state === 'ok' && serving().data; as s) {
          @if (!s.per_model.length) { <p class="ops-empty">No recommendation served in the last {{ s.days }} days.</p> }
          @else {
            <div class="ops-card">
              <div class="ops-card-head"><div class="ops-card-title">Last {{ s.days }} days</div><div class="ops-card-meta">Latency measured by the service (time to compute a list)</div></div>
              <div class="ops-scroll"><table class="ops-table">
                <thead><tr><th>Version</th><th>Calls</th><th>Distinct profiles</th><th>Latency p50</th><th>Latency p95</th><th>Avg. profile size</th></tr></thead>
                <tbody>@for (r of s.per_model; track r.model_id) {
                  <tr><td>{{ r.name ? '#' + r.model_id + ' ' + r.name : 'deleted version' }}</td><td>{{ fmtInt(r.calls) }}</td><td>{{ r.distinct_logins }}</td><td>{{ r.p50_ms ?? '—' }} ms</td><td>{{ r.p95_ms ?? '—' }} ms</td><td>{{ r.avg_profile_repos ?? '—' }}</td></tr>
                }</tbody></table></div>
              @if (s.per_day.length > 1) {
                <div class="days" role="img" aria-label="Calls per day">@for (d of s.per_day; track d.day) { <div [title]="(d.day | date: 'dd/MM') + ' : ' + d.calls + ' calls'"><i [style.height.%]="dayHeight(d.calls, s)"></i><small>{{ d.day | date: 'dd/MM' }}</small></div> }</div>
              }
            </div>
          }
        } @else if (serving().state === 'loading') { <p class="ops-empty">Loading…</p> }
        @else { <p class="ops-empty">Not available.</p> }
      </div>
    </section>`,
  styles: `
    .ops-notice.ok{border-left-color:#3fb950}.ops-notice.err{border-left-color:#e5534b;color:var(--text)}
    .back{font-size:.85rem;color:var(--accent);text-decoration:none}.back:hover{text-decoration:underline}
    .x{float:right;background:none;border:0;color:var(--muted)}
    td.end{text-align:right;white-space:nowrap}.wide{min-width:240px}
    .bar{height:8px;border-radius:99px;background:var(--surface2);overflow:hidden;margin-bottom:.25rem;border:1px solid var(--border)}
    .bar i{display:block;height:100%;background:var(--accent);transition:width .6s}
    .log{margin:0;white-space:pre-wrap;font:12px/1.5 ui-monospace,Menlo,monospace;max-height:260px;overflow:auto}
    .newform{margin-top:1rem}
    .train{display:grid;gap:1rem}
    .row2{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:.8rem}
    label{display:grid;gap:.25rem;font-size:.85rem;color:var(--muted)}label span{color:var(--text);font-weight:500}
    label small{font-size:.75rem}
    input[type=text],input[type=number],select,input:not([type]){font:inherit;color:var(--text);background:var(--surface2);border:1px solid var(--border);border-radius:9px;padding:.45rem .65rem}
    label.check{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem;color:var(--text)}label.check small{flex-basis:100%;color:var(--muted)}
    fieldset{border:1px solid var(--border);border-radius:12px;padding:.8rem 1rem 1rem;margin:0}
    legend{padding:0 .4rem;font-weight:600}legend small{font-weight:400;color:var(--muted);margin-left:.4rem}
    .fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:.9rem 1.2rem}
    .btns{display:flex;flex-wrap:wrap;gap:.6rem}
    .days{display:flex;align-items:flex-end;gap:.4rem;height:110px;margin-top:1rem}
    .days>div{flex:1;min-width:14px;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:100%}
    .days i{display:block;width:100%;background:var(--accent);border-radius:4px 4px 0 0;min-height:2px}.days small{font-size:.65rem;color:var(--muted);margin-top:.2rem}`,
})
export class Topics {
  private svc = inject(TopicsService);
  private destroyRef = inject(DestroyRef);
  auth = inject(AuthService);
  readonly baseUrl = TOPICS_BASE_URL;
  readonly groups = TOPIC_PARAM_GROUPS;
  fmtInt = fmtInt;
  en = toEnglish;

  health = signal<TopicsHealth>({ state: 'checking', latencyMs: null, jobManager: null, activeModel: null, version: null });
  version = signal<string | null>(null);
  overview = signal<Loaded<TopicsOverview>>(loading());
  models = signal<Loaded<TopicsModel[]>>(loading());
  jobs = signal<Loaded<TopicsJob[]>>(loading());
  serving = signal<Loaded<TopicsServing>>(loading());
  params = signal<Loaded<Record<string, TopicParamSpec>>>(loading());
  checkedAt = signal<Date | null>(null);
  refreshing = signal(false);
  busy = signal(false);
  flash = signal<{ ok: boolean; text: string } | null>(null);
  selectedId = signal<number | null>(null);
  refreshKey = signal(0);
  openJob = signal<TopicsJob | null>(null);

  // formulaire d'entraînement
  showForm = signal(false);
  formName = '';
  fromId = signal<number | null>(null);
  form = signal<Record<string, any>>({});

  modelList = computed(() => this.models().data ?? []);
  jobList = computed(() => this.jobs().data ?? []);
  bertopicModels = computed(() => this.modelList().filter(m => m.algorithm === 'bertopic'));
  active = computed(() => this.modelList().find(m => m.status === 'active') ?? null);
  runningJob = computed(() => this.jobList().find(j => j.status === 'running') ?? null);
  coverage = computed(() => {
    const a = this.overview().data?.active_model, n = this.overview().data?.n_embeddings;
    return a && n ? ((a.n_assigned_repos / n) * 100).toFixed(1) + ' %' : '—';
  });

  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = new Set<number>();
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => { if (this.timer) clearTimeout(this.timer); if (this.flashTimer) clearTimeout(this.flashTimer); });
    this.svc.version().subscribe(v => this.version.set(v));
    this.svc.params().subscribe(p => { this.params.set(p); if (p.data) this.resetForm(); });
    this.refresh();
  }

  // --- chargement ---
  refresh(manual = false) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.refreshing.set(true);
    forkJoin({ health: this.svc.health(), overview: this.svc.overview(), models: this.svc.models(), jobs: this.svc.jobs(), serving: this.svc.serving(7) })
      .subscribe(r => {
        this.health.set(r.health); this.overview.set(r.overview); this.models.set(r.models); this.jobs.set(r.jobs); this.serving.set(r.serving);
        this.checkedAt.set(new Date()); this.refreshing.set(false);
        const list = r.models.data ?? [];
        const sel = this.selectedId();
        if (list.length && (sel === null || !list.some(m => m.id === sel))) this.selectedId.set((list.find(m => m.status === 'active') ?? list[0]).id);
        if (!list.length) this.selectedId.set(null);
        // un job vient de se terminer : le détail de la version (métriques, évaluation) a changé
        const now = new Set((r.jobs.data ?? []).filter(j => j.status === 'running' || j.status === 'queued').map(j => j.id));
        if ([...this.running].some(id => !now.has(id)) || manual) this.refreshKey.update(k => k + 1);
        this.running = now;
        const open = this.openJob();
        if (open) this.loadJob(open.id, false);
        this.schedule(now.size > 0);
      });
  }
  private schedule(fast: boolean) {
    this.timer = setTimeout(() => this.refresh(), fast ? FAST_MS : SLOW_MS);
  }

  private say(ok: boolean, text: string) {
    this.flash.set({ ok, text });
    if (this.flashTimer) clearTimeout(this.flashTimer);
    if (ok) this.flashTimer = setTimeout(() => this.flash.set(null), 8000);
  }

  select(id: number) { this.selectedId.set(id); }

  // --- jobs ---
  toggleJob(j: TopicsJob) {
    if (this.openJob()?.id === j.id) { this.openJob.set(null); return; }
    this.openJob.set(j);
    this.loadJob(j.id, true);
  }
  private loadJob(id: number, first: boolean) {
    this.svc.job(id).subscribe({ next: job => { if (this.openJob()?.id === id) this.openJob.set(job); }, error: () => { if (first) this.openJob.set(null); } });
  }
  cancel(j: TopicsJob) {
    this.busy.set(true);
    this.svc.cancelJob(j.id).subscribe({
      next: () => { this.busy.set(false); this.say(true, `Job #${j.id} cancelled.`); this.refresh(); },
      error: err => { this.busy.set(false); this.say(false, describeTopicsError(err, 'Cancel failed')); },
    });
  }
  kindLabel(k: string) { return k === 'train' ? 'training' : k === 'assign' ? 'assignment' : 'evaluation'; }
  jobBadge(s: string) { return s === 'done' ? 'up' : s === 'failed' ? 'down' : s === 'running' ? 'checking' : s === 'queued' ? 'warn' : ''; }
  badge(s: string) { return s === 'active' ? 'up' : s === 'training' ? 'checking' : s === 'failed' ? 'down' : s === 'candidate' ? 'warn' : ''; }
  duration(j: TopicsJob): string {
    if (!j.started_at) return '';
    const s = ((j.finished_at ? Date.parse(j.finished_at) : Date.now()) - Date.parse(j.started_at)) / 1000;
    return s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`;
  }
  pct(v: unknown) { return typeof v === 'number' ? (v * 100).toFixed(1) + ' %' : '—'; }
  num(v: unknown) { return typeof v === 'number' ? v.toFixed(3) : '—'; }
  dayHeight(n: number, s: TopicsServing) { const max = Math.max(...s.per_day.map(d => d.calls), 1); return Math.max(2, (n / max) * 100); }

  // --- actions ---
  activate(m: TopicsModel) {
    this.busy.set(true);
    this.svc.activate(m.id).subscribe({
      next: () => { this.busy.set(false); this.say(true, `“${m.name}” is now used for recommendations.`); this.refresh(true); },
      error: err => { this.busy.set(false); this.say(false, describeTopicsError(err, 'Activation failed')); },
    });
  }

  // --- formulaire ---
  spec(k: string): TopicParamSpec | undefined { return this.params().data?.[k]; }
  setField(k: string, v: unknown) { this.form.update(f => ({ ...f, [k]: v })); }
  isChanged(k: string) { const s = this.spec(k); return !!s && this.form()[k] !== s.default; }
  resetForm() {
    const defaults: Record<string, any> = {};
    for (const [k, s] of Object.entries(this.params().data ?? {})) defaults[k] = s.default;
    this.form.set(defaults); this.fromId.set(null);
  }
  startFrom(id: number | null) {
    this.fromId.set(id);
    const m = id === null ? null : this.modelList().find(x => x.id === id);
    if (!m) { this.resetForm(); this.fromId.set(null); return; }
    this.form.set({ ...this.defaultsPlus(m.params) });
  }
  private defaultsPlus(p: Record<string, any>) {
    const out: Record<string, any> = {};
    for (const [k, s] of Object.entries(this.params().data ?? {})) out[k] = p[k] ?? s.default;
    return out;
  }
  retrainFrom(m: TopicsModel) {
    this.startFrom(m.id); this.formName = `${m.name} (retrain)`; this.fromId.set(m.id); this.showForm.set(true);
    setTimeout(() => document.querySelector('.newform')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }
  train() {
    const name = this.formName.trim();
    if (!name || this.busy()) return;
    const params: Record<string, unknown> = {};
    for (const [k, s] of Object.entries(this.params().data ?? {})) {
      let v = this.form()[k];
      if (s.type === 'int' || s.type === 'float') { v = v === null || v === '' || v === undefined ? s.default : Number(v); }
      params[k] = v;
    }
    this.busy.set(true);
    this.svc.createModel({ name, algorithm: 'bertopic', params }).subscribe({
      next: r => {
        this.busy.set(false); this.showForm.set(false); this.selectedId.set(r.model.id);
        this.say(!r.warning, this.en(r.warning) || `Training of “${name}” queued (job #${r.job?.id}).`);
        this.refresh(true);
      },
      error: err => { this.busy.set(false); this.say(false, describeTopicsError(err, 'Could not start the training')); },
    });
  }
  addKnn() {
    const name = this.formName.trim();
    if (!name) return;
    this.busy.set(true);
    this.svc.createModel({ name, algorithm: 'knn_embedding' }).subscribe({
      next: r => { this.busy.set(false); this.selectedId.set(r.model.id); this.say(true, `Baseline “${name}” added.`); this.refresh(true); },
      error: err => { this.busy.set(false); this.say(false, describeTopicsError(err, 'Could not add the baseline')); },
    });
  }
}
