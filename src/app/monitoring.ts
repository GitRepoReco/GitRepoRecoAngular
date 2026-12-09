import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import { AnalyzerService } from './analyzer.service';
import { AuthService } from './auth.service';
import { DriftRun, Loaded, TopicsHealth, TopicsJob, TopicsModel, TopicsOverview } from './models';
import { TopicsService } from './topics.service';
import { parseUtc } from './time.util';
import { toEnglish } from './i18n-en';

const loading = <T>(): Loaded<T> => ({ state: 'loading', data: null, message: null });
const REFRESH_MS = 30_000;

// Vue d'ensemble MLOps : un résumé du data drifting, un résumé par famille de modèles, les environnements.
// Chaque brique a sa page de détail (/monitoring/drift, /monitoring/topics, ...).
@Component({
  selector: 'app-monitoring',
  imports: [DatePipe, RouterLink],
  template: `
    <section class="ops-page">
      <div class="ops-head">
        <div>
          <h1>Monitoring</h1>
          <p class="ops-sub">MLOps overview: data drifting, models and environments. Each block has its own page with all the details.</p>
        </div>
        <div class="ops-actions">
          @if (checkedAt(); as t) { <small>Last update {{ t | date: 'HH:mm:ss' }}</small> }
          <button class="ops-btn" (click)="refresh()" [disabled]="refreshing()">{{ refreshing() ? 'Loading…' : 'Refresh' }}</button>
        </div>
      </div>

      <div class="ops-section">
        <div class="sec-head"><h2>Data drifting</h2><a class="ops-btn ghost" routerLink="/monitoring/drift">Go to Data Drifting page →</a></div>
        @if (drift().state === 'loading') { <p class="ops-empty">Loading the latest analysis…</p> }
        @else if (drift().state === 'error') { <p class="ops-notice">Could not read the analyzer: {{ drift().message }}</p> }
        @else if (drift().state === 'auth') { <p class="ops-notice">The analyzer requires a login to read results. <button class="ops-btn ghost" (click)="auth.open('login')">Login / Register</button></p> }
        @else if (!run()) { <p class="ops-empty">No analysis yet. @if (auth.isAdmin()) { Create a baseline and run an analysis from the Data Drifting page. } @else { An administrator must create a baseline and run an analysis. }</p> }
        @else if (run(); as r) {
          <div class="ops-card">
            <div class="ops-card-head">
              <div>
                <div class="ops-card-title">Analysis #{{ r.id }}</div>
                <div class="ops-card-meta">Window axis: {{ r.window_axis ?? '—' }} · embeddings vs. baseline reference</div>
              </div>
              <span [class]="'ops-badge ' + badge(overall())">{{ overall() ?? r.status }}</span>
            </div>
            @if (r.error) { <p class="ops-notice">Analysis {{ r.status }}: {{ en(r.error) }}</p> }
            <div class="ops-tiles">
              <div class="ops-tile" [class.idle]="!overall()"><div class="label">Drift status</div><div class="value">{{ overall() ?? '—' }}</div><div class="hint">Worst status across metrics</div></div>
              <div class="ops-tile" [class.idle]="!counts()"><div class="label">Alerts</div>
                <div class="value">{{ counts()?.alert ?? 0 }} <small>alert · {{ counts()?.warning ?? 0 }} warning · {{ counts()?.ok ?? 0 }} ok</small></div><div class="hint">Metrics by status</div></div>
              <div class="ops-tile"><div class="label">Last analysis</div>
                <div class="value">{{ date(r.finished_at ?? r.started_at) ? (date(r.finished_at ?? r.started_at) | date: 'dd/MM HH:mm') : '—' }}</div><div class="hint">{{ r.status }}@if (r.trigger) { · {{ r.trigger }} }</div></div>
              <div class="ops-tile"><div class="label">Window</div>
                <div class="value">{{ r.n_analyzed ?? '—' }}@if (r.n_window != null) { <small> / {{ r.n_window }} repos</small> }</div><div class="hint">Analyzed / in window</div></div>
              <div class="ops-tile" [class.idle]="!r.baseline_id"><div class="label">Baseline</div>
                <div class="value">{{ r.baseline_name ?? (r.baseline_id ? '#' + r.baseline_id : '—') }}</div>
                <div class="hint">@if (r.n_reference != null) { {{ r.n_reference }} reference repos } @else { No baseline }</div></div>
            </div>
            @if (interpretation().length) {
              <h3 class="ops-sub-title">Interpretation</h3>
              <ul class="ops-list">@for (line of interpretation(); track $index) { <li>{{ line }}</li> }</ul>
            }
          </div>
        }
      </div>

      <div class="ops-section">
        <h2>Models</h2>
        <div class="models">
          <div class="ops-card">
            <div class="ops-card-head">
              <div><div class="ops-card-title">Topic modeling</div><div class="ops-card-meta">BERTopic · versions, training, recommendations</div></div>
              <span [class]="'ops-badge ' + topicsBadge()">{{ topicsLabel() }}</span>
            </div>
            @if (topicsError()) { <p class="ops-notice">{{ topicsError() }}</p> }
            <div class="ops-tiles">
              <div class="ops-tile" [class.idle]="!active()"><div class="label">Version in service</div><div class="value">{{ active()?.name ?? 'None' }}</div>
                <div class="hint">@if (active(); as a) { #{{ a.id }} · {{ a.n_topics ?? '—' }} topics } @else { No version used for recommendations }</div></div>
              <div class="ops-tile" [class.idle]="!coverage()"><div class="label">Coverage</div><div class="value">{{ coverage() ?? '—' }}</div>
                <div class="hint">Repositories assigned to a topic</div></div>
              <div class="ops-tile"><div class="label">Versions</div><div class="value">{{ models().data?.length ?? '—' }}</div>
                <div class="hint">{{ trainingNow() ? 'a job is running' : 'no job running' }}</div></div>
              <div class="ops-tile" [class.idle]="!lastJob()"><div class="label">Last job</div>
                <div class="value">{{ lastJob() ? '#' + lastJob()!.id + ' ' + lastJob()!.status : '—' }}</div>
                <div class="hint">{{ lastJob() ? (lastJob()!.kind + ' · ' + (date(lastJob()!.requested_at) | date: 'dd/MM HH:mm')) : 'No job yet' }}</div></div>
            </div>
            <div class="ops-actions"><a class="ops-btn" routerLink="/monitoring/topics">Go to Topics page →</a></div>
          </div>

          <div class="ops-card soon">
            <div class="ops-card-head">
              <div><div class="ops-card-title">Retrieval</div><div class="ops-card-meta">Search and retrieval of repositories</div></div>
              <span class="ops-badge">Coming soon</span>
            </div>
            <p class="ops-card-meta">No retrieval model is connected yet. Its versions, metrics and training will appear here.</p>
            <div class="ops-actions"><button class="ops-btn ghost" disabled title="Not available yet">Go to Retrieval page</button></div>
          </div>

          <div class="ops-card soon">
            <div class="ops-card-head">
              <div><div class="ops-card-title">Collaborative filtering</div><div class="ops-card-meta">Recommendations from user–repository interactions</div></div>
              <span class="ops-badge">Coming soon</span>
            </div>
            <p class="ops-card-meta">No collaborative filtering model is connected yet. Its versions, metrics and training will appear here.</p>
            <div class="ops-actions"><button class="ops-btn ghost" disabled title="Not available yet">Go to Collaborative Filtering page</button></div>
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
  styles: `
    .sec-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.6rem;margin-bottom:.4rem}.sec-head h2{margin:0}
    .models{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem}.models>.ops-card:first-child{grid-column:1/-1}
    .ops-actions{margin-top:.8rem}a.ops-btn{text-decoration:none;display:inline-block}a.ops-btn:not(.ghost){color:#fff}a.ops-btn.ghost{color:var(--text)}
    .soon{opacity:.8}`,
})
export class Monitoring {
  private analyzer = inject(AnalyzerService);
  private topics = inject(TopicsService);
  private destroyRef = inject(DestroyRef);
  auth = inject(AuthService);
  en = toEnglish;
  environments = ['Development', 'Staging', 'Production'];

  drift = signal<Loaded<DriftRun>>(loading());
  tHealth = signal<TopicsHealth | null>(null);
  overviewT = signal<Loaded<TopicsOverview>>(loading());
  models = signal<Loaded<TopicsModel[]>>(loading());
  jobs = signal<Loaded<TopicsJob[]>>(loading());
  checkedAt = signal<Date | null>(null);
  refreshing = signal(false);

  run = computed(() => this.drift().data);
  summary = computed(() => this.run()?.summary ?? null);
  overall = computed(() => this.summary()?.overall ?? null);
  counts = computed(() => this.summary()?.counts ?? null);
  interpretation = computed(() => (this.summary()?.interpretation ?? []).filter(l => typeof l === 'string' && l.trim()).map(toEnglish));
  active = computed(() => (this.models().data ?? []).find(m => m.status === 'active') ?? null);
  lastJob = computed(() => this.jobs().data?.[0] ?? null);
  trainingNow = computed(() => (this.jobs().data ?? []).some(j => j.status === 'running' || j.status === 'queued'));
  coverage = computed(() => {
    const a = this.overviewT().data?.active_model, n = this.overviewT().data?.n_embeddings;
    return a && n ? ((a.n_assigned_repos / n) * 100).toFixed(1) + ' %' : null;
  });
  topicsBadge = computed(() => this.tHealth()?.state === 'up' ? (this.active() ? 'up' : 'warn') : this.tHealth()?.state === 'down' ? 'down' : 'checking');
  topicsLabel = computed(() => this.tHealth()?.state === 'up' ? (this.active() ? 'In service' : 'No active version') : this.tHealth()?.state === 'down' ? 'Down' : 'Checking…');
  topicsError = computed(() => this.tHealth()?.state === 'down' ? 'The topics service does not answer.' : this.models().state === 'error' ? `Could not read the topics service: ${this.models().message}` : null);

  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => { this.auth.token(); untracked(() => this.refresh()); });
    this.timer = setInterval(() => this.refresh(), REFRESH_MS);
    this.destroyRef.onDestroy(() => { if (this.timer) clearInterval(this.timer); });
  }

  refresh() {
    this.refreshing.set(true);
    forkJoin({ d: this.analyzer.driftLatest(), h: this.topics.health(), o: this.topics.overview(), m: this.topics.models(), j: this.topics.jobs(5) }).subscribe(r => {
      this.drift.set(r.d); this.tHealth.set(r.h); this.overviewT.set(r.o); this.models.set(r.m); this.jobs.set(r.j);
      this.checkedAt.set(new Date()); this.refreshing.set(false);
    });
  }

  date(v: string | null | undefined) { return parseUtc(v); }
  badge(status: string | null | undefined) {
    return ({ ok: 'up', completed: 'up', warning: 'warn', alert: 'down', failed: 'down', refused: 'warn', running: 'checking' } as Record<string, string>)[status ?? ''] ?? '';
  }
}
