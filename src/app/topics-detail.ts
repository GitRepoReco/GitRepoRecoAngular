import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Observable } from 'rxjs';
import { TopicInfo, TopicsCompare, TopicsModel } from './models';
import { toEnglish } from './i18n-en';
import { TopicsService } from './topics.service';
import { describeTopicsError } from './topics-errors';
import { EVAL_METHODS, TOPIC_METRIC_INFO as HELP } from './topics-info';

interface Tile { label: string; value: string; hint: string; help: string }
const PAGE = 20;
const fmtInt = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('en-US') : '—');
const fmtPct = (v: unknown, d = 1) => (typeof v === 'number' ? (v * 100).toFixed(d) + ' %' : '—');
const fmtNum = (v: unknown, d = 2) => (typeof v === 'number' ? v.toFixed(d) : '—');

// Détail d'une version de modèle : actions, métriques d'entraînement, hyperparamètres, évaluation de recommandation,
// navigation dans les topics (masquer / renommer) et comparaison avec une autre version.
@Component({
  selector: 'topics-detail',
  imports: [DatePipe, FormsModule],
  template: `
    @if (model(); as m) {
      <div class="ops-card">
        <div class="ops-card-head">
          <div>
            <div class="ops-card-title">#{{ m.id }} · {{ m.name }}</div>
            <div class="ops-card-meta">{{ m.algorithm === 'bertopic' ? 'BERTopic' : 'kNN on embeddings (baseline)' }} · created {{ m.created_at | date: 'yyyy-MM-dd HH:mm' }}@if (m.created_by) { by {{ m.created_by }} }
              @if (m.activated_at) { · in service since {{ m.activated_at | date: 'yyyy-MM-dd HH:mm' }} }</div>
          </div>
          <span [class]="'ops-badge ' + badge(m.status)">{{ m.status }}</span>
        </div>
        @if (m.notes) { <p class="ops-notice notes">{{ m.notes }}</p> }
        @if (isAdmin()) {
          <div class="actions">
            @if (m.status === 'candidate' || m.status === 'archived') { <button class="ops-btn" (click)="act('activate', svc.activate(m.id), 'Version put into service.')" [disabled]="busy()">Put into service</button> }
            @if (m.status === 'candidate' || m.status === 'active') { <button class="ops-btn ghost" (click)="act('archive', svc.archive(m.id), 'Version archived.')" [disabled]="busy()">{{ m.status === 'active' ? 'Take out of service' : 'Archive' }}</button> }
            @if (m.status !== 'training' && m.status !== 'failed') { <button class="ops-btn ghost" (click)="act('evaluate', svc.evaluate(m.id), 'Evaluation queued.')" [disabled]="busy()" title="Hide part of each profile and check that the model finds it again">Evaluate</button> }
            @if (m.algorithm === 'bertopic' && m.status !== 'training' && m.status !== 'failed') {
              <button class="ops-btn ghost" (click)="act('assign', svc.assign(m.id, 'missing'), 'Assignment of new repositories queued.')" [disabled]="busy()" title="Attach repositories collected since the training">Assign new repos</button>
            }
            @if (m.algorithm === 'bertopic') { <button class="ops-btn ghost" (click)="retrain.emit(m)">Retrain from this…</button> }
            @if (m.status !== 'active') {
              <button class="ops-btn ghost danger" (click)="confirmDelete(m)" [disabled]="busy()">{{ confirming() === 'delete' ? 'Click again to delete' : 'Delete' }}</button>
            }
          </div>
        } @else {
          <p class="ops-card-meta">Administrators can put a version into service, evaluate, retrain or delete it.</p>
        }
      </div>

      @if (m.algorithm === 'bertopic' && m.status !== 'training' && m.status !== 'failed') {
        <div class="ops-card">
          <div class="ops-card-head"><div class="ops-card-title">Training metrics</div>
            <div class="ops-card-meta">{{ fmtInt(m.n_assigned_repos) }} repositories assigned · {{ m.n_hidden_topics ?? 0 }} hidden topic(s) · hover a tile for its meaning</div></div>
          <div class="ops-tiles">
            @for (t of tiles(); track t.label) {
              <div class="ops-tile" [title]="t.help"><div class="label">{{ t.label }}</div><div class="value">{{ t.value }}</div><div class="hint">{{ t.hint }}</div></div>
            }
          </div>
        </div>
      }
      @if (m.status === 'failed') { <p class="ops-notice">This version failed. See the log of its training job below for the reason.</p> }

      @if (m.status !== 'training') {
        <details class="ops-panel">
          <summary><span class="ops-panel-title">Hyperparameters <small>exact copy of what this version was trained with</small></span></summary>
          <div class="ops-panel-body">
            @if (paramEntries().length) {
              <div class="params">@for (p of paramEntries(); track p[0]) { <div><span>{{ p[0] }}</span><b>{{ p[1] }}</b></div> }</div>
            } @else { <p class="ops-card-meta">No hyperparameters: this version does not train anything.</p> }
            @if (m.embedding_model) { <p class="ops-card-meta">Embeddings: {{ m.embedding_model }} · {{ fmtInt(m.data_fingerprint['n_embeddings']) }} vectors in the database at training time</p> }
          </div>
        </details>

        <div class="ops-card">
          <div class="ops-card-head"><div class="ops-card-title">Recommendation quality (offline)</div>
            @if (m.latest_evaluation; as ev) { <div class="ops-card-meta">{{ ev.created_at | date: 'yyyy-MM-dd HH:mm' }} · {{ ev.metrics['n_profiles'] }} profile(s) · {{ fmtPct(ev.metrics['mask_frac'], 0) }} of each profile hidden</div> }</div>
          @if (evalRows(); as rows) {
            <div class="ops-scroll"><table class="ops-table">
              <thead><tr><th>Method</th><th>Hit-rate &#64;10</th><th>Recall &#64;10</th><th>NDCG &#64;10</th><th>Hit-rate &#64;20</th><th>Recall &#64;20</th><th>NDCG &#64;20</th><th title="Share of distinct repositories among all recommended: 1 = nothing repeated from one profile to another">Coverage</th><th title="1 − mean cosine similarity between the repositories of a list">Diversity</th></tr></thead>
              <tbody>@for (r of rows; track r.key) {
                <tr [class.me]="r.key === 'model'"><td>{{ r.label }}</td>@for (c of r.cells; track $index) { <td>{{ c }}</td> }</tr>
              }</tbody>
            </table></div>
            @if (evalCaveat(); as c) { <p class="ops-notice">{{ c }}</p> }
            <p class="ops-card-meta">A fraction of each profile is hidden, the rest is used to recommend, and we check whether the hidden repositories come back. Profiles only list starred / own / watched repositories, so a good recommendation can be missing from them: compare versions rather than reading the absolute numbers.</p>
          } @else {
            <p class="ops-empty">No evaluation yet. @if (isAdmin()) { Use “Evaluate” above (it needs synchronized GitHub profiles). }</p>
          }
        </div>
      }

      @if (m.algorithm === 'bertopic' && m.status !== 'training' && m.status !== 'failed') {
        <div class="ops-card">
          <div class="ops-card-head"><div class="ops-card-title">Topics</div>
            <div class="ops-card-meta">Hidden topics are never proposed in recommendations (spam, boilerplate…). Changes apply immediately.</div></div>
          <form class="filters" (submit)="$event.preventDefault(); search()">
            <input type="search" name="q" [(ngModel)]="q" placeholder="Search words or names" aria-label="Search topics">
            <select name="hid" [(ngModel)]="hiddenFilter" (ngModelChange)="search()" aria-label="Visibility">
              <option value="all">All</option><option value="visible">Visible</option><option value="hidden">Hidden only</option>
            </select>
            <select name="sort" [(ngModel)]="sort" (ngModelChange)="search()" aria-label="Sort"><option value="size">Biggest first</option><option value="id">By number</option></select>
            <button class="ops-btn ghost" type="submit">Search</button>
          </form>
          @if (list(); as l) {
            <div class="ops-scroll"><table class="ops-table topics-table">
              <thead><tr><th>#</th><th>Topic</th><th>Size</th><th></th></tr></thead>
              <tbody>
                @for (t of l.items; track t.topic_id) {
                  <tr [class.dim]="t.hidden">
                    <td class="mono">{{ t.topic_id }}</td>
                    <td>
                      @if (editing() === t.topic_id) {
                        <form class="rename" (submit)="$event.preventDefault(); saveLabel(t)">
                          <input name="lab" [(ngModel)]="labelDraft" maxlength="120" placeholder="Name (empty = show words)" aria-label="Topic name" autofocus>
                          <button class="ops-btn" type="submit" [disabled]="busy()">Save</button><button class="ops-btn ghost" type="button" (click)="editing.set(null)">Cancel</button>
                        </form>
                      } @else {
                        @if (t.label) { <b>{{ t.label }}</b> <small class="words">{{ t.words.slice(0, 6).join(', ') }}</small> } @else { {{ t.words.slice(0, 7).join(', ') }} }
                        @if (t.hidden) { <span class="ops-badge warn">hidden</span> }
                      }
                    </td>
                    <td>{{ t.size }}</td>
                    <td class="row-actions">
                      <button class="link" (click)="togglePreview(t)">{{ previewId() === t.topic_id ? 'Hide repos' : 'Repos' }}</button>
                      @if (isAdmin()) {
                        <button class="link" (click)="toggleHidden(t)" [disabled]="busy()">{{ t.hidden ? 'Show' : 'Hide' }}</button>
                        <button class="link" (click)="startEdit(t)">Rename</button>
                      }
                    </td>
                  </tr>
                  @if (previewId() === t.topic_id) {
                    <tr class="ops-explain"><td colspan="4">
                      @if (preview(); as p) {
                        <small>{{ p.n_assigned_repos }} repositories have this as main topic. Most representative:</small>
                        <ul class="sample">@for (r of p.sample_repos ?? []; track r.id) {
                          <li><a [href]="r.url" target="_blank" rel="noopener">{{ r.full_name }}</a> <small>⭐ {{ r.stars }}</small> <span>{{ r.description }}</span></li>
                        }</ul>
                      } @else { Loading… }
                    </td></tr>
                  }
                } @empty { <tr><td colspan="4" class="ops-empty">No topic matches.</td></tr> }
              </tbody>
            </table></div>
            <div class="pager">
              <span>{{ l.total }} topic(s)@if (l.total > 0) { · {{ offset() + 1 }}–{{ Math.min(offset() + PAGE, l.total) }} }</span>
              <button class="ops-btn ghost" (click)="page(-1)" [disabled]="offset() === 0">‹ Previous</button>
              <button class="ops-btn ghost" (click)="page(1)" [disabled]="offset() + PAGE >= l.total">Next ›</button>
            </div>
          } @else { <p class="ops-empty">Loading topics…</p> }
        </div>

        <div class="ops-card">
          <div class="ops-card-head"><div class="ops-card-title">Compare with another version</div>
            <div class="ops-card-meta">On the repositories assigned by both versions</div></div>
          <form class="filters" (submit)="$event.preventDefault(); compare()">
            <select name="other" [(ngModel)]="otherId" aria-label="Other version">
              <option [ngValue]="null">Choose a version…</option>
              @for (o of others(); track o.id) { <option [ngValue]="o.id">#{{ o.id }} · {{ o.name }} ({{ o.status }})</option> }
            </select>
            <button class="ops-btn" type="submit" [disabled]="otherId === null || comparing()">{{ comparing() ? 'Comparing…' : 'Compare' }}</button>
          </form>
          @if (cmp(); as c) {
            @if (c.message) { <p class="ops-notice">{{ en(c.message) }}</p> } @else {
              <div class="ops-tiles">
                <div class="ops-tile" title="Normalized mutual information between the two groupings: 1 = same grouping, 0 = unrelated."><div class="label">Agreement (NMI)</div><div class="value">{{ fmtNum(c.nmi, 3) }}</div><div class="hint">{{ fmtInt(c.n_common_repos) }} common repos</div></div>
                <div class="ops-tile" title="Share of the repositories of this version that stay together in a single topic of the other one."><div class="label">This → other</div><div class="value">{{ fmtPct(c.agreement_a_in_b) }}</div><div class="hint">stay grouped</div></div>
                <div class="ops-tile" title="Share of the repositories of the other version that stay together in a single topic of this one."><div class="label">Other → this</div><div class="value">{{ fmtPct(c.agreement_b_in_a) }}</div><div class="hint">stay grouped</div></div>
                <div class="ops-tile"><div class="label">Topics without match</div><div class="value">{{ c.topics_a_without_match }} / {{ c.topics_b_without_match }}</div><div class="hint">disappeared / appeared</div></div>
              </div>
              <div class="two">
                <div><h4>Disappeared (in this version only)</h4><ul class="sample">@for (t of c.disappeared ?? []; track t.topic_id) { <li><b>{{ t.size }}</b> {{ t.words.join(', ') }}</li> } @empty { <li>None</li> }</ul></div>
                <div><h4>Appeared (in the other only)</h4><ul class="sample">@for (t of c.appeared ?? []; track t.topic_id) { <li><b>{{ t.size }}</b> {{ t.words.join(', ') }}</li> } @empty { <li>None</li> }</ul></div>
              </div>
            }
          }
        </div>
      }
    } @else if (loadError()) {
      <p class="ops-notice">{{ loadError() }}</p>
    } @else { <p class="ops-empty">Loading version…</p> }
  `,
  styles: `
    :host{display:grid;gap:1rem}
    .actions{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.3rem}
    .ops-btn.danger:hover{border-color:#e5534b;color:#e5534b}.notes{margin:.2rem 0 .6rem}
    .params{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:.3rem .9rem;font-size:.88rem}
    .params div{display:flex;justify-content:space-between;gap:.6rem;border-bottom:1px dashed var(--border);padding:.2rem 0}.params span{color:var(--muted)}
    tr.me td{font-weight:600;background:var(--surface2)}
    .filters{display:flex;flex-wrap:wrap;gap:.6rem;margin:.2rem 0 .8rem}
    .filters input,.filters select,.rename input{font:inherit;color:var(--text);background:var(--surface2);border:1px solid var(--border);border-radius:9px;padding:.45rem .7rem}
    .filters input{flex:1;min-width:200px}
    .topics-table td{vertical-align:top}.words{color:var(--muted);margin-left:.4rem}.mono{font-family:ui-monospace,Menlo,monospace;color:var(--muted)}
    tr.dim td{opacity:.55}
    .row-actions{white-space:nowrap;text-align:right}
    .link{background:none;border:0;color:var(--accent);padding:0 .3rem;font-size:.85rem}.link:disabled{opacity:.5}
    .rename{display:flex;gap:.4rem;flex-wrap:wrap;align-items:center}.rename input{flex:1;min-width:180px}
    .pager{display:flex;align-items:center;justify-content:flex-end;gap:.6rem;margin-top:.8rem;color:var(--muted);font-size:.85rem}.pager span{margin-right:auto}
    .sample{margin:.3rem 0 0;padding-left:1.1rem;display:grid;gap:.25rem;font-size:.86rem}.sample a{color:var(--accent)}.sample span{color:var(--muted)}
    .two{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem;margin-top:1rem}.two h4{margin:0;font-size:.85rem;color:var(--muted)}
    .ops-badge.warn{margin-left:.5rem}`,
})
export class TopicsDetail {
  svc = inject(TopicsService);
  en = toEnglish;
  readonly Math = Math;
  readonly PAGE = PAGE;
  fmtInt = fmtInt; fmtPct = fmtPct; fmtNum = fmtNum;

  modelId = input.required<number>();
  isAdmin = input(false);
  allModels = input<TopicsModel[]>([]);
  refreshKey = input(0);           // change à chaque rafraîchissement de la page : recharge le détail
  changed = output<void>();
  retrain = output<TopicsModel>();
  notify = output<{ ok: boolean; text: string }>();

  model = signal<TopicsModel | null>(null);
  loadError = signal('');
  busy = signal(false);
  confirming = signal<string | null>(null);

  // navigateur de topics
  q = ''; hiddenFilter: 'all' | 'visible' | 'hidden' = 'all'; sort: 'size' | 'id' = 'size';
  offset = signal(0);
  list = signal<{ total: number; items: TopicInfo[] } | null>(null);
  previewId = signal<number | null>(null);
  preview = signal<TopicInfo | null>(null);
  editing = signal<number | null>(null);
  labelDraft = '';
  // comparaison
  otherId: number | null = null;
  cmp = signal<TopicsCompare | null>(null);
  comparing = signal(false);

  others = computed(() => this.allModels().filter(o => o.id !== this.modelId() && o.algorithm === 'bertopic' && (o.status === 'candidate' || o.status === 'active' || o.status === 'archived')));
  paramEntries = computed(() => Object.entries(this.model()?.params ?? {}).map(([k, v]) => [k, String(v)] as [string, string]));

  tiles = computed((): Tile[] => {
    const mo = this.model(); const m = mo?.metrics ?? {}; const h = m['holdout'] ?? {}; const tm = m['timing'] ?? {};
    if (!mo || m['n_fit'] === undefined) return [];
    return [
      { label: 'Topics', value: fmtInt(mo.n_topics), hint: `${fmtInt(m['n_fit'])} repos in the fit`, help: HELP['n_topics'] },
      { label: 'Outliers', value: fmtPct(m['outlier_rate']), hint: `hold-out ${fmtPct(h['outlier_rate'])}`, help: HELP['outlier_rate'] },
      { label: 'Topic size', value: fmtInt(m['size_median']), hint: `median · max ${fmtInt(m['size_max'])} (${fmtPct(m['size_max_share'])})`, help: HELP['size_median'] },
      { label: 'Word diversity', value: fmtNum(m['word_diversity']), hint: 'distinct top words', help: HELP['word_diversity'] },
      { label: 'Coherence (NPMI)', value: fmtNum(m['npmi_mean'], 3), hint: `median ${fmtNum(m['npmi_median'], 3)}`, help: HELP['npmi_mean'] },
      { label: 'GitHub-tags agreement', value: fmtNum(m['tag_v_measure'], 2), hint: m['tag_n_repos'] ? `homog. ${fmtNum(m['tag_homogeneity'])} · compl. ${fmtNum(m['tag_completeness'])}` : 'not enough tagged repos', help: HELP['tag_v_measure'] },
      { label: 'Main-topic probability', value: fmtNum(m['top_prob_median']), hint: `${fmtNum(m['topics_above_5pct_median'], 0)} topics above 5 %`, help: HELP['top_prob_median'] },
      { label: 'Entropy', value: fmtNum(m['entropy_median']), hint: `max ${fmtNum(m['entropy_max'])}`, help: HELP['entropy_median'] },
      { label: 'Closeness to centre', value: fmtNum(m['cos_nearest_centroid_members'], 3), hint: `outliers ${fmtNum(m['cos_nearest_centroid_outliers'], 3)}`, help: HELP['cos_members'] },
      { label: 'Hold-out agreement', value: fmtPct(h['agreement_bertopic_vs_distribution']), hint: `${fmtInt(m['n_holdout'])} unseen repos`, help: HELP['holdout_agreement'] },
      { label: 'Training time', value: typeof tm['total_s'] === 'number' ? (tm['total_s'] / 60).toFixed(1) + ' min' : '—', hint: `fit ${typeof tm['fit_s'] === 'number' ? (tm['fit_s'] / 60).toFixed(1) + ' min' : '—'}`, help: HELP['total_s'] },
      { label: 'Peak memory', value: typeof m['peak_rss_mb'] === 'number' ? (m['peak_rss_mb'] / 1024).toFixed(1) + ' GB' : '—', hint: 'training process', help: HELP['peak_rss_mb'] },
    ];
  });

  evalRows = computed(() => {
    const ev = this.model()?.latest_evaluation?.metrics;
    if (!ev?.['methods']) return null;
    return Object.keys(EVAL_METHODS).filter(k => ev['methods'][k]).map(key => {
      const mm = ev['methods'][key];
      const cells = [mm['@10']?.hit, mm['@10']?.recall, mm['@10']?.ndcg, mm['@20']?.hit, mm['@20']?.recall, mm['@20']?.ndcg].map(v => fmtNum(v, 3));
      return { key, label: EVAL_METHODS[key], cells: [...cells, fmtNum(mm['coverage']), fmtNum(mm['intra_list_diversity'])] };
    });
  });
  evalCaveat = computed(() => toEnglish(this.model()?.latest_evaluation?.metrics?.['caveat'] as string | undefined) ?? '');

  constructor() {
    effect(() => { this.modelId(); this.refreshKey(); untracked(() => this.reload()); });
    effect(() => { const id = this.modelId(); untracked(() => this.resetBrowser(id)); });
  }

  badge(status: string) { return status === 'active' ? 'up' : status === 'training' ? 'checking' : status === 'failed' ? 'down' : status === 'candidate' ? 'warn' : ''; }

  private reload() {
    const id = this.modelId();
    this.svc.model(id).subscribe(r => {
      if (id !== this.modelId()) return;
      if (r.state === 'ok') { this.model.set(r.data); this.loadError.set(''); }
      else if (r.state === 'empty') { this.model.set(null); this.loadError.set('This version no longer exists.'); }
      else if (!this.model()) this.loadError.set(r.message ?? 'Could not load this version.');
    });
    if (this.list()) this.fetchTopics();
  }

  // --- actions ---
  act(key: string, call: Observable<unknown>, okText: string) {
    this.busy.set(true);
    call.subscribe({
      next: () => { this.busy.set(false); this.confirming.set(null); this.notify.emit({ ok: true, text: okText }); this.changed.emit(); this.reload(); },
      error: err => { this.busy.set(false); this.notify.emit({ ok: false, text: describeTopicsError(err, `${key} failed`) }); },
    });
  }
  confirmDelete(m: TopicsModel) {
    if (this.confirming() !== 'delete') { this.confirming.set('delete'); setTimeout(() => this.confirming.set(null), 4000); return; }
    this.act('delete', this.svc.deleteModel(m.id), `Version #${m.id} deleted.`);
  }

  // --- topics ---
  private resetBrowser(id: number) {
    this.offset.set(0); this.list.set(null); this.previewId.set(null); this.preview.set(null); this.editing.set(null); this.cmp.set(null); this.otherId = null;
    this.q = ''; this.hiddenFilter = 'all'; this.sort = 'size'; this.model.set(null); this.loadError.set('');
    this.fetchTopics(id);
  }
  search() { this.offset.set(0); this.fetchTopics(); }
  page(d: number) { this.offset.update(o => Math.max(0, o + d * PAGE)); this.fetchTopics(); }
  private fetchTopics(id = this.modelId()) {
    const hidden = this.hiddenFilter === 'all' ? null : this.hiddenFilter === 'hidden';
    this.svc.topics(id, { q: this.q, hidden, sort: this.sort, limit: PAGE, offset: this.offset() }).subscribe({
      next: r => { if (id === this.modelId()) this.list.set(r); },
      error: err => { if (id === this.modelId()) { this.list.set({ total: 0, items: [] }); if (err?.status !== 404) this.notify.emit({ ok: false, text: describeTopicsError(err, 'Could not load topics') }); } },
    });
  }
  togglePreview(t: TopicInfo) {
    if (this.previewId() === t.topic_id) { this.previewId.set(null); return; }
    this.previewId.set(t.topic_id); this.preview.set(null);
    this.svc.topic(this.modelId(), t.topic_id).subscribe({
      next: p => { if (this.previewId() === t.topic_id) this.preview.set(p); },
      error: err => this.notify.emit({ ok: false, text: describeTopicsError(err) }),
    });
  }
  toggleHidden(t: TopicInfo) {
    this.busy.set(true);
    this.svc.patchTopics(this.modelId(), [{ topic_id: t.topic_id, hidden: !t.hidden }]).subscribe({
      next: () => { this.busy.set(false); this.fetchTopics(); this.reload(); },
      error: err => { this.busy.set(false); this.notify.emit({ ok: false, text: describeTopicsError(err) }); },
    });
  }
  startEdit(t: TopicInfo) { this.labelDraft = t.label ?? ''; this.editing.set(t.topic_id); }
  saveLabel(t: TopicInfo) {
    this.busy.set(true);
    this.svc.patchTopics(this.modelId(), [{ topic_id: t.topic_id, label: this.labelDraft.trim() }]).subscribe({
      next: () => { this.busy.set(false); this.editing.set(null); this.fetchTopics(); },
      error: err => { this.busy.set(false); this.notify.emit({ ok: false, text: describeTopicsError(err) }); },
    });
  }

  // --- comparaison ---
  compare() {
    if (this.otherId === null) return;
    this.comparing.set(true); this.cmp.set(null);
    this.svc.compare(this.modelId(), this.otherId).subscribe({
      next: c => { this.comparing.set(false); this.cmp.set(c); },
      error: err => { this.comparing.set(false); this.notify.emit({ ok: false, text: describeTopicsError(err, 'Comparison failed') }); },
    });
  }
}
