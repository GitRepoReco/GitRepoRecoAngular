import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ANALYZER_BASE_URL, API_BASE_URL, PIPELINES, TOPICS_BASE_URL } from './api.config';
import { AnalyzerOverview, CollectorStatus, DatabaseStatus, DriftRun, HealthCheck, Loaded, PipelineState, TopicsHealth, TopicsOverview, VersionInfo } from './models';
import { TopicsService } from './topics.service';
import { AnalyzerService } from './analyzer.service';
import { parseUtc } from './time.util';
import { PipelinePanel } from './pipeline-panel';
import { StatusService } from './status.service';

const REFRESH_MS = 30_000;

@Component({
  selector: 'app-dashboard',
  imports: [DatePipe, PipelinePanel],
  template: `
    <section class="ops-page">
      <div class="ops-head">
        <div>
          <h1>Dashboard</h1>
          <p class="ops-sub">DevOps view: components status and CI/CD pipelines (Frontend, API, Database, Collector, Encoder, Analyzer, BERTopic).</p>
        </div>
        <div class="ops-actions">
          @if (health().checkedAt; as t) { <small>Last check {{ t | date: 'HH:mm:ss' }} · auto-refresh every 30 s</small> }
          <button class="ops-btn" (click)="refresh(true)" [disabled]="loading()">{{ loading() ? 'Checking…' : 'Refresh' }}</button>
        </div>
      </div>

      <div class="ops-section">
        <h2>Components</h2>
        <div class="ops-stack">
        <div class="ops-card">
          <div class="ops-card-head"><div class="ops-card-title">Frontend</div><span class="ops-badge up">Operational</span></div>
          <div class="ops-card-meta">Angular app · you are looking at it.</div>
        </div>
        <div class="ops-card">
          <div class="ops-card-head">
            <div>
              <div class="ops-card-title">API</div>
              <div class="ops-card-meta">GitRepoReco API · {{ apiUrl }}</div>
            </div>
            <span [class]="'ops-badge ' + health().state">{{ statusLabel() }}</span>
          </div>
          <div class="ops-tiles">
            <div class="ops-tile">
              <div class="label">Healthcheck</div>
              <div class="value">{{ health().state === 'checking' ? '…' : health().state === 'up' ? 'Healthy' : 'Failing' }}</div>
              <div class="hint">GET /health @if (health().detail) { · {{ health().detail }} }</div>
            </div>
            <div class="ops-tile">
              <div class="label">Version</div>
              <div class="value">{{ version().state === 'ok' ? version().value : version().state === 'checking' ? '…' : 'Unavailable' }}</div>
              <div class="hint">GET /version</div>
            </div>
            <div class="ops-tile">
              <div class="label">Response time</div>
              <div class="value">{{ health().latencyMs !== null ? health().latencyMs + ' ms' : '—' }}</div>
              <div class="hint">Round trip of the last healthcheck</div>
            </div>
            <div class="ops-tile" [class.idle]="!health().uptime">
              <div class="label">Uptime</div>
              <div class="value">{{ health().uptime ?? '—' }}</div>
              <div class="hint">{{ health().uptime ? 'Reported by /health' : 'Reported as unknown by /health' }}</div>
            </div>
          </div>
        </div>
        <div class="ops-card">
          <div class="ops-card-head">
            <div>
              <div class="ops-card-title">Database</div>
              <div class="ops-card-meta">{{ dbVersion() }} · via /monitoring/*</div>
            </div>
            <span [class]="'ops-badge ' + db().state">{{ db().state === 'checking' ? 'Checking…' : db().state === 'up' ? 'Operational' : 'Down' }}</span>
          </div>
          @if (db().state === 'down') {
            <p class="ops-notice">The API did not return the database status (GET /monitoring/general failed).</p>
          } @else if (db().state === 'up') {
            <div class="ops-tiles">
              @if (db().general; as g) {
                <div class="ops-tile">
                  <div class="label">Uptime</div>
                  <div class="value">{{ g.uptime }}</div>
                  <div class="hint">Since {{ g.start_time | date: 'dd/MM HH:mm' }}</div>
                </div>
                <div class="ops-tile">
                  <div class="label">Connections</div>
                  <div class="value">{{ g.active_connections }} / {{ g.max_connections }}</div>
                  <div class="hint">{{ g.total_connections }} total</div>
                </div>
              }
              <div class="ops-tile">
                <div class="label">Response time</div>
                <div class="value">{{ db().latencyMs }} ms</div>
                <div class="hint">GET /monitoring/general</div>
              </div>
              @if (largestDb(); as l) {
                <div class="ops-tile">
                  <div class="label">Size</div>
                  <div class="value">{{ l.size }}</div>
                  <div class="hint">{{ l.database }}{{ dbCount() > 1 ? ' · ' + dbCount() + ' databases' : '' }}</div>
                </div>
              }
              @if (db().cache; as c) {
                <div class="ops-tile">
                  <div class="label">Cache hit ratio</div>
                  <div class="value">{{ c.cache_hit_ratio }} %</div>
                  <div class="hint">Buffer cache, global</div>
                </div>
              }
              @if (db().activeQueries !== null) {
                <div class="ops-tile">
                  <div class="label">Active queries</div>
                  <div class="value">{{ db().activeQueries }}</div>
                  <div class="hint">Running right now</div>
                </div>
              }
              @if (repoCount() !== null) {
                <div class="ops-tile">
                  <div class="label">Repositories</div>
                  <div class="value">{{ repoCount() }}</div>
                  <div class="hint">github.repositories · estimated</div>
                </div>
              }
              @if (readmeCount() !== null) {
                <div class="ops-tile">
                  <div class="label">READMEs</div>
                  <div class="value">{{ readmeCount() }}</div>
                  <div class="hint">github.readmes · estimated</div>
                </div>
              }
              @if (db().schemas; as sc) {
                <div class="ops-tile">
                  <div class="label">Schemas</div>
                  <div class="value">{{ sc.length }}</div>
                  <div class="hint">{{ schemaList() }}</div>
                </div>
              }
            </div>
            @if (db().failed.length) { <p class="ops-card-meta">Unavailable: {{ db().failed.join(', ') }}</p> }
          } @else {
            <p class="ops-empty">Checking the database…</p>
          }
        </div>
        <div class="ops-card">
          <div class="ops-card-head">
            <div>
              <div class="ops-card-title">Collector</div>
              <div class="ops-card-meta">Fetches repositories and READMEs from GitHub · via /monitoring/rate-limit/latest</div>
            </div>
            <span [class]="'ops-badge ' + collector().state">{{ collector().state === 'checking' ? 'Checking…' : collector().state === 'up' ? 'Operational' : 'Down' }}</span>
          </div>
          @if (collector().state === 'down') {
            <p class="ops-notice">The API did not return the collector status (GET /monitoring/rate-limit/latest failed).</p>
          } @else {
            <div class="ops-tiles">
              <div class="ops-tile">
                <div class="label">Healthcheck</div>
                <div class="value">{{ collector().state === 'up' ? 'Healthy' : '…' }}</div>
                <div class="hint">Collector data returned by the API</div>
              </div>
              <div class="ops-tile">
                <div class="label">Tokens remaining</div>
                <div class="value">{{ collector().remaining ?? '—' }}@if (collector().limit !== null) { <small> / {{ collector().limit }}</small> }</div>
                <div class="hint">GitHub API quota</div>
              </div>
              <div class="ops-tile">
                <div class="label">Reset at</div>
                <div class="value">{{ collector().resetAt ? (collector().resetAt | date: 'HH:mm:ss') : '—' }}</div>
                <div class="hint">Next quota reset</div>
              </div>
              <div class="ops-tile">
                <div class="label">Operation</div>
                <div class="value">{{ collector().operation ?? '—' }}</div>
                <div class="hint">@if (collector().recordedAt) { Last record {{ collector().recordedAt | date: 'dd/MM HH:mm:ss' }} } @else { Last operation }</div>
              </div>
            </div>
          }
        </div>
        <div class="ops-card">
          <div class="ops-card-head">
            <div>
              <div class="ops-card-title">Encoder</div>
              <div class="ops-card-meta">GitRepoRecoEncoder · embeddings of the repositories · no healthcheck: state inferred from the embeddings table</div>
            </div>
            <span [class]="'ops-badge ' + encoderBadge()">{{ encoderLabel() }}</span>
          </div>
          @if (encoderRun().state === 'loading') {
            <p class="ops-card-meta">Reading the latest analysis…</p>
          } @else if (!encoderRun().data) {
            <p class="ops-notice">{{ encoderRun().state === 'auth' ? 'The analyzer requires a login to read the encoder indicators.' : encoderRun().state === 'error' ? 'The analyzer did not answer: the encoder indicators are unavailable.' : 'No analysis yet: the encoder indicators come from the analyzer.' }}</p>
          } @else {
            <div class="ops-tiles">
              <div class="ops-tile" [class.idle]="encoderMetric('quality', 'embeddings_total') === null">
                <div class="label">Embeddings</div>
                <div class="value">{{ fmt(encoderMetric('quality', 'embeddings_total')) }}<small> / {{ fmt(encoderMetric('quality', 'repos_total')) }} repos</small></div>
                <div class="hint">Vectors stored vs. repositories collected</div>
              </div>
              <div class="ops-tile" [class.idle]="encoderMetric('quality', 'embedding_coverage') === null">
                <div class="label">Coverage</div>
                <div class="value">{{ pct(encoderMetric('quality', 'embedding_coverage')) }}</div>
                <div class="hint">{{ fmt(encoderDetail('quality', 'embedding_coverage', 'missing')) }} repos waiting to be encoded</div>
              </div>
              <div class="ops-tile" [class.idle]="encoderMetric('quality', 'embeddings_stale_share') === null">
                <div class="label">Out of date</div>
                <div class="value">{{ pct(encoderMetric('quality', 'embeddings_stale_share')) }}</div>
                <div class="hint">Repos modified since their last encoding</div>
              </div>
              <div class="ops-tile" [class.idle]="encoderMetric('encoder', 'same_text_changed_share') === null">
                <div class="label">Consistency</div>
                <div class="value">{{ encoderMetric('encoder', 'same_text_changed_share') === null ? '—' : (encoderMetric('encoder', 'same_text_changed_share') === 0 ? 'Stable' : pct(encoderMetric('encoder', 'same_text_changed_share')) + ' changed') }}</div>
                <div class="hint">Same text must give the same vector</div>
              </div>
              <div class="ops-tile" [class.idle]="!encoderRun().data?.model_name">
                <div class="label">Model</div>
                <div class="value mono">{{ encoderRun().data?.model_name ?? '—' }}</div>
                <div class="hint">Embedding model of the baseline</div>
              </div>
              <div class="ops-tile" [class.idle]="!lastEmbeddingDate()">
                <div class="label">Last new embedding</div>
                <div class="value">{{ lastEmbeddingDate() ? (lastEmbeddingDate() | date: 'dd/MM HH:mm') : '—' }}</div>
                <div class="hint">Seen by the analyzer (hourly check)</div>
              </div>
            </div>
          }
        </div>
        <div class="ops-card">
          <div class="ops-card-head">
            <div>
              <div class="ops-card-title">Analyzer</div>
              <div class="ops-card-meta">GitRepoAnalyzer · data drift API · {{ analyzerUrl }}</div>
            </div>
            <span [class]="'ops-badge ' + analyzer().health.state">{{ analyzer().health.state === 'checking' ? 'Checking…' : analyzer().health.state === 'up' ? 'Operational' : 'Down' }}</span>
          </div>
          @if (analyzer().health.state === 'down') {
            <p class="ops-notice">The analyzer did not answer GET /health ({{ analyzer().health.detail }}).</p>
          } @else {
            <div class="ops-tiles">
              <div class="ops-tile">
                <div class="label">Healthcheck</div>
                <div class="value">{{ analyzer().health.state === 'checking' ? '…' : 'Healthy' }}</div>
                <div class="hint">GET /health @if (analyzer().health.detail) { · {{ analyzer().health.detail }} }</div>
              </div>
              <div class="ops-tile">
                <div class="label">Version</div>
                <div class="value">{{ analyzer().health.state === 'checking' ? '…' : analyzer().version ?? 'Unavailable' }}</div>
                <div class="hint">GET /version</div>
              </div>
              <div class="ops-tile">
                <div class="label">Response time</div>
                <div class="value">{{ analyzer().health.latencyMs !== null ? analyzer().health.latencyMs + ' ms' : '—' }}</div>
                <div class="hint">Round trip of the last healthcheck</div>
              </div>
              <div class="ops-tile" [class.idle]="!analyzer().health.uptime">
                <div class="label">Uptime</div>
                <div class="value">{{ analyzer().health.uptime ?? '—' }}</div>
                <div class="hint">Reported by /health</div>
              </div>
              @if (analysisReady() !== null) {
                <div class="ops-tile">
                  <div class="label">Analysis</div>
                  <div class="value">{{ analysisReady() ? 'Ready' : 'Not ready' }}</div>
                  <div class="hint">@if (analyzerProblems().length) { {{ analyzerProblems().join(' · ') }} } @else { Analyzer tables and permissions }</div>
                </div>
              }
              @if (analyzer().status.data; as st) {
                <div class="ops-tile" [class.idle]="!st.baseline">
                  <div class="label">Baseline</div>
                  <div class="value">{{ st.baseline?.['name'] ?? (st.baseline ? '#' + st.baseline['id'] : 'None') }}</div>
                  <div class="hint">@if (baselineDate(); as d) { Created {{ d | date: 'dd/MM HH:mm' }} } @else { No reference yet }</div>
                </div>
                <div class="ops-tile" [class.idle]="!st.last_run">
                  <div class="label">Last analysis</div>
                  <div class="value">{{ lastRunDate() ? (lastRunDate() | date: 'dd/MM HH:mm') : '—' }}</div>
                  <div class="hint">{{ st.last_run ? (st.last_run['overall'] ?? st.last_run['status']) : 'Never run' }}</div>
                </div>
                <div class="ops-tile" [class.idle]="!analyzer().health.jobRunning && !st.current_job">
                  <div class="label">Job</div>
                  <div class="value">{{ analyzer().health.jobRunning || st.current_job ? 'Running' : 'Idle' }}</div>
                  <div class="hint">Analysis / baseline in progress</div>
                </div>
              }
              @if (analyzer().health.authEnabled !== null) {
                <div class="ops-tile">
                  <div class="label">Accounts</div>
                  <div class="value">{{ analyzer().health.authEnabled ? 'Enabled' : 'Disabled' }}</div>
                  <div class="hint">Login required to run analyses</div>
                </div>
              }
            </div>
            @if (analyzer().status.state === 'auth') { <p class="ops-card-meta">Details (baseline, last analysis) require a login.</p> }
          }
        </div>
        <div class="ops-card">
          <div class="ops-card-head">
            <div>
              <div class="ops-card-title">BERTopic</div>
              <div class="ops-card-meta">GitRepoRecoBERTopic · topic modeling API · {{ topicsUrl }}</div>
            </div>
            <span [class]="'ops-badge ' + topicsHealth().state">{{ topicsHealth().state === 'checking' ? 'Checking…' : topicsHealth().state === 'up' ? 'Operational' : 'Down' }}</span>
          </div>
          @if (topicsHealth().state === 'down') {
            <p class="ops-notice">The topics service did not answer GET /health.</p>
          } @else {
            <div class="ops-tiles">
              <div class="ops-tile">
                <div class="label">Healthcheck</div>
                <div class="value">{{ topicsHealth().state === 'checking' ? '…' : 'Healthy' }}</div>
                <div class="hint">GET /health</div>
              </div>
              <div class="ops-tile">
                <div class="label">Version</div>
                <div class="value">{{ topicsHealth().state === 'checking' ? '…' : topicsVersion() ?? 'Unavailable' }}</div>
                <div class="hint">GET /version</div>
              </div>
              <div class="ops-tile">
                <div class="label">Response time</div>
                <div class="value">{{ topicsHealth().latencyMs !== null ? topicsHealth().latencyMs + ' ms' : '—' }}</div>
                <div class="hint">Latency of /health</div>
              </div>
              <div class="ops-tile" [class.idle]="!topicsHealth().activeModel">
                <div class="label">Version in service</div>
                <div class="value">{{ topicsHealth().activeModel ?? 'None' }}</div>
                <div class="hint">{{ topicsOverview().data?.active_model ? topicsOverview().data!.active_model!.n_topics + ' topics' : 'Model used for recommendations' }}</div>
              </div>
              @if (topicsOverview().data; as o) {
                <div class="ops-tile" [class.idle]="!o.active_model">
                  <div class="label">Coverage</div>
                  <div class="value">{{ o.active_model && o.n_embeddings ? ((o.active_model.n_assigned_repos / o.n_embeddings) * 100).toFixed(1) + ' %' : '—' }}</div>
                  <div class="hint">Repositories assigned to a topic</div>
                </div>
                <div class="ops-tile" [class.idle]="o.job_manager !== 'active' || !o.pending_jobs.length">
                  <div class="label">Jobs</div>
                  <div class="value">{{ o.job_manager !== 'active' ? 'Inactive' : o.pending_jobs.length ? o.pending_jobs.length + ' pending' : 'Idle' }}</div>
                  <div class="hint">Training / assignment / evaluation</div>
                </div>
              }
            </div>
          }
        </div>
        </div>
      </div>

      <div class="ops-section">
        <h2>Pipelines</h2>
        <div class="ops-stack">
          @for (p of pipelines; track p.repo; let first = $first) {
            <app-pipeline-panel [repo]="p.repo" [label]="p.label" [state]="pipeline()[p.repo] ?? pending" [open]="first" />
          }
        </div>
        <small class="ops-card-meta">Source: GitHub Actions API · cached for 20 min (60 requests/hour limit without a token, 2 requests per repository)</small>
      </div>
    </section>`,
})
export class Dashboard {
  private status = inject(StatusService);
  private analyzerApi = inject(AnalyzerService);
  private topicsApi = inject(TopicsService);

  apiUrl = API_BASE_URL;
  analyzerUrl = ANALYZER_BASE_URL.startsWith('http') ? ANALYZER_BASE_URL : 'analyzer.gitreporeco.duckdns.org';
  topicsUrl = TOPICS_BASE_URL.startsWith('http') ? TOPICS_BASE_URL : 'topics.gitreporeco.duckdns.org';
  pipelines = PIPELINES;
  pending: PipelineState = { state: 'checking', data: null, stale: false, message: null };

  loading = signal(false);
  private dbLoading = false;
  private collectorLoading = false;
  private analyzerLoading = false;
  private topicsLoading = false;
  private encoderLoading = false;
  health = signal<HealthCheck>({ state: 'checking', latencyMs: null, checkedAt: null, detail: null, uptime: null });
  db = signal<DatabaseStatus>({ state: 'checking', checkedAt: null, latencyMs: null, general: null, databases: null, schemas: null, cache: null, activeQueries: null, tables: null, failed: [] });
  collector = signal<CollectorStatus>({ state: 'checking', checkedAt: null, remaining: null, limit: null, resetAt: null, operation: null, recordedAt: null });
  // Version courte de PostgreSQL : "PostgreSQL 16.16 (Debian …)" -> "PostgreSQL 16.16"
  dbVersion = computed(() => this.db().general?.version?.match(/^PostgreSQL [\d.]+/)?.[0] ?? 'PostgreSQL');
  dbCount = computed(() => this.db().databases?.length ?? 0);
  // "github (4) · monitoring (1)" : nombre de tables par schéma
  schemaList = computed(() => (this.db().schemas ?? []).map(x => `${x.schemaname} (${x.table_count})`).join(' · '));
  largestDb = computed(() => [...(this.db().databases ?? [])].sort((a, b) => b.size_bytes - a.size_bytes)[0] ?? null);
  // Nombre de lignes (estimation PostgreSQL) d'une table du schéma github, null si /monitoring/tables n'a pas répondu
  private rows(table: string): string | null {
    const t = this.db().tables?.find(x => x.schemaname === 'github' && x.table_name === table);
    return t ? t.estimated_rows.toLocaleString('en-US') : null;
  }
  repoCount = computed(() => this.rows('repositories'));
  readmeCount = computed(() => this.rows('readmes'));
  analyzer = signal<AnalyzerOverview>({
    health: { state: 'checking', latencyMs: null, checkedAt: null, detail: null, uptime: null, analysisReady: null, authEnabled: null, jobRunning: null },
    version: null, status: { state: 'loading', data: null, message: null },
  });
  // /status prime sur /health pour l'état de la base ; null tant qu'on ne sait pas
  analysisReady = computed(() => this.analyzer().status.data?.database?.analysis_ready ?? this.analyzer().health.analysisReady);
  analyzerProblems = computed(() => this.analyzer().status.data?.database?.problems ?? []);
  baselineDate = computed(() => parseUtc(this.analyzer().status.data?.baseline?.['created_at']));
  lastRunDate = computed(() => { const r = this.analyzer().status.data?.last_run; return parseUtc(r?.['finished_at'] ?? r?.['started_at']); });
  // Encodeur : aucun healthcheck possible (c'est un job, pas une API) ; l'état est déduit de la dernière analyse du data drift
  encoderRun = signal<Loaded<DriftRun>>({ state: 'loading', data: null, message: null });
  encoderMetric(scope: string, name: string): number | null {
    const v = this.encoderRun().data?.metrics?.find(m => m.scope === scope && m.name === name)?.value;
    return typeof v === 'number' ? v : null;
  }
  encoderDetail(scope: string, name: string, key: string): number | null {
    const v = this.encoderRun().data?.metrics?.find(m => m.scope === scope && m.name === name)?.details?.[key];
    return typeof v === 'number' ? v : null;
  }
  private encoderStatus(scope: string, name: string): string | null {
    return this.encoderRun().data?.metrics?.find(m => m.scope === scope && m.name === name)?.status ?? null;
  }
  encoderBadge = computed(() => {
    if (this.encoderRun().state === 'loading') return 'checking';
    if (!this.encoderRun().data) return '';
    const st = [this.encoderStatus('quality', 'embedding_coverage'), this.encoderStatus('encoder', 'same_text_changed_share')];
    return st.includes('alert') ? 'down' : st.includes('warning') ? 'warn' : 'up';
  });
  encoderLabel = computed(() => ({ checking: 'Checking…', '': 'No data', up: 'Looks healthy', warn: 'Degraded', down: 'Problem' } as Record<string, string>)[this.encoderBadge()]);
  lastEmbeddingDate = computed(() => parseUtc(this.analyzer().status.data?.seen?.['last_seen_at']));
  fmt(v: number | null): string { return v === null ? '—' : v.toLocaleString('en-US'); }
  pct(v: number | null): string { return v === null ? '—' : (v * 100).toFixed(v > 0 && v < 0.001 ? 2 : 1) + ' %'; }
  topicsHealth = signal<TopicsHealth>({ state: 'checking', latencyMs: null, jobManager: null, activeModel: null, version: null });
  topicsVersion = signal<string | null>(null);
  topicsOverview = signal<Loaded<TopicsOverview>>({ state: 'loading', data: null, message: null });
  version = signal<VersionInfo>({ state: 'checking', value: null });
  // État du pipeline de chaque repo, indexé par "owner/repo"
  pipeline = signal<Partial<Record<string, PipelineState>>>({});
  statusLabel = computed(() => ({ checking: 'Checking…', up: 'Operational', down: 'Down' })[this.health().state]);

  constructor() {
    this.refresh();
    const timer = setInterval(() => this.refresh(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  // force = clic sur Refresh : le service ne contourne le cache GitHub que s'il a plus de PIPELINE_MIN_REFRESH_MS.
  refresh(force = false) {
    for (const { repo } of this.pipelines) {
      this.status.pipeline(repo, force).subscribe(p => this.pipeline.update(all => ({ ...all, [repo]: p })));
    }
    if (!this.dbLoading) {
      this.dbLoading = true;
      this.status.database().subscribe(d => { this.db.set(d); this.dbLoading = false; });
    }
    if (!this.collectorLoading) {
      this.collectorLoading = true;
      this.status.collector().subscribe(c => { this.collector.set(c); this.collectorLoading = false; });
    }
    if (!this.analyzerLoading) {
      this.analyzerLoading = true;
      this.analyzerApi.overview().subscribe(o => { this.analyzer.set(o); this.analyzerLoading = false; });
    }
    if (!this.encoderLoading) {
      this.encoderLoading = true;
      this.analyzerApi.driftLatest().subscribe(r => { this.encoderRun.set(r); this.encoderLoading = false; });
    }
    if (!this.topicsLoading) {
      this.topicsLoading = true;
      this.topicsApi.health().subscribe(h => this.topicsHealth.set(h));
      this.topicsApi.version().subscribe(v => this.topicsVersion.set(v));
      this.topicsApi.overview().subscribe(o => { this.topicsOverview.set(o); this.topicsLoading = false; });
    }
    if (this.loading()) return;
    this.loading.set(true);
    this.status.health().subscribe(h => { this.health.set(h); this.loading.set(false); });
    this.status.version().subscribe({
      next: value => this.version.set({ state: 'ok', value }),
      error: err => { console.error('API /version :', err); this.version.set({ state: 'error', value: null }); },
    });
  }
}
