import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';
import { ANALYZER_BASE_URL } from './api.config';
import { describeError } from './analyzer-errors';
import { AnalyzerHealth, AnalyzerJob, AnalyzerOverview, AnalyzerProfileState, AnalyzerStatus, DriftHistoryItem, DriftRun, KnownProfile, Loaded, MetricPoint, ProfileRequest, VizClusters, VizPoints, VizStatus } from './models';
import { formatUptime } from './time.util';

const B = ANALYZER_BASE_URL;

// Transforme un appel en Loaded<T> : 401/403 => "auth", 404 => "empty", autre erreur => "error" (jamais d'exception vers les composants).
function loaded<T>(source: Observable<T>, label: string): Observable<Loaded<T>> {
  return source.pipe(
    map((data): Loaded<T> => ({ state: 'ok', data, message: null })),
    catchError((err: HttpErrorResponse) => {
      if (err.status === 401 || err.status === 403) return of<Loaded<T>>({ state: 'auth', data: null, message: describeError(err) });
      if (err.status === 404) return of<Loaded<T>>({ state: 'empty', data: null, message: null });
      console.error(`Analyzer ${label} :`, err);
      return of<Loaded<T>>({ state: 'error', data: null, message: describeError(err, `${label} failed`) });
    }),
  );
}

// Accès à l'API GitRepoAnalyzer (data drift). Lectures publiques (sauf PUBLIC_READ=0), actions réservées aux admins.
// `?dims=2|3` selects the projection of that dimension; without it the analyzer answers with its default (the latest 2D one).
const dimsParam = (dims?: number): Record<string, string> => (dims ? { dims: String(dims) } : {});

@Injectable({ providedIn: 'root' })
export class AnalyzerService {
  private http = inject(HttpClient);

  // GET /health : "up" si 2xx. Corps JSON { status, uptime, analysis_ready, auth_enabled, job_running } lu de façon tolérante.
  health(): Observable<AnalyzerHealth> {
    const t0 = performance.now();
    const base = { checkedAt: new Date(), analysisReady: null, authEnabled: null, jobRunning: null };
    return this.http.get(`${B}/health`, { observe: 'response', responseType: 'text' }).pipe(
      map((res): AnalyzerHealth => {
        let j: any = null;
        try { j = JSON.parse(res.body ?? ''); } catch { /* corps non JSON */ }
        return {
          ...base, state: 'up', latencyMs: Math.round(performance.now() - t0),
          detail: typeof j?.status === 'string' ? j.status : null, uptime: formatUptime(j?.uptime),
          analysisReady: typeof j?.analysis_ready === 'boolean' ? j.analysis_ready : null,
          authEnabled: typeof j?.auth_enabled === 'boolean' ? j.auth_enabled : null,
          jobRunning: typeof j?.job_running === 'boolean' ? j.job_running : null,
        };
      }),
      catchError((err): Observable<AnalyzerHealth> => of({
        ...base, state: 'down', latencyMs: null, uptime: null, detail: err?.status ? `HTTP ${err.status}` : 'Unreachable',
      })),
    );
  }

  version(): Observable<string | null> {
    return this.http.get<{ version: string }>(`${B}/version`).pipe(map(r => r.version ?? null), catchError(() => of(null)));
  }

  status(): Observable<Loaded<AnalyzerStatus>> { return loaded(this.http.get<AnalyzerStatus>(`${B}/status`), 'GET /status'); }

  // Tout ce que la carte "Analyzer" du Dashboard affiche, en une fois (chaque appel est indépendant).
  overview(): Observable<AnalyzerOverview> {
    return forkJoin({ health: this.health(), version: this.version(), status: this.status() });
  }

  driftLatest(): Observable<Loaded<DriftRun>> { return loaded(this.http.get<DriftRun>(`${B}/drift/latest`), 'GET /drift/latest'); }
  driftRun(id: number): Observable<Loaded<DriftRun>> { return loaded(this.http.get<DriftRun>(`${B}/drift/runs/${id}`), `GET /drift/runs/${id}`); }

  history(limit = 30): Observable<Loaded<DriftHistoryItem[]>> {
    return loaded(this.http.get<{ items: DriftHistoryItem[] } | DriftHistoryItem[]>(`${B}/drift/history`, { params: { limit } })
      .pipe(map(r => (Array.isArray(r) ? r : r.items ?? []))), 'GET /drift/history');
  }

  metricHistory(scope: string, name: string, limit = 60): Observable<Loaded<MetricPoint[]>> {
    const url = `${B}/drift/metrics/${encodeURIComponent(scope)}/${encodeURIComponent(name)}`;
    return loaded(this.http.get<{ items: MetricPoint[] } | MetricPoint[]>(url, { params: { limit } })
      .pipe(map(r => (Array.isArray(r) ? r : r.items ?? []))), 'GET /drift/metrics');
  }

  jobs(): Observable<Loaded<AnalyzerJob[]>> {
    return loaded(this.http.get<{ items?: AnalyzerJob[]; jobs?: AnalyzerJob[] } | AnalyzerJob[]>(`${B}/jobs`)
      .pipe(map(r => (Array.isArray(r) ? r : r.items ?? r.jobs ?? []))), 'GET /jobs');
  }

  // --- Visualisation (projection UMAP) ---
  vizStatus(): Observable<Loaded<VizStatus>> { return loaded(this.http.get<VizStatus>(`${B}/viz/status`), 'GET /viz/status'); }
  vizClusters(dims?: number): Observable<Loaded<VizClusters>> { return loaded(this.http.get<VizClusters>(`${B}/viz/clusters`, { params: dimsParam(dims) }), 'GET /viz/clusters'); }
  vizPoints(dims?: number): Observable<Loaded<VizPoints>> { return loaded(this.http.get<VizPoints>(`${B}/viz/points`, { params: dimsParam(dims) }), 'GET /viz/points'); }
  vizNames(dims?: number): Observable<Loaded<string[]>> {
    return loaded(this.http.get<{ names: string[] }>(`${B}/viz/names`, { params: dimsParam(dims) }).pipe(map(r => r.names)), 'GET /viz/names');
  }
  startProjection(): Observable<AnalyzerJob> { return this.http.post<AnalyzerJob>(`${B}/viz/projection`, {}).pipe(map(unwrapJob)); }

  // --- Profils GitHub : l'analyzer crée la demande (admin) et en donne l'état ; le collecteur fait le travail ---
  // Les erreurs HTTP sont propagées telles quelles (404 = ni profil ni demande) : c'est le composant qui les interprète.
  profileState(login: string): Observable<AnalyzerProfileState> { return this.http.get<AnalyzerProfileState>(`${B}/profiles/${encodeURIComponent(login)}`); }
  requestProfile(login: string): Observable<{ login: string; created: boolean; request: ProfileRequest }> {
    return this.http.post<{ login: string; created: boolean; request: ProfileRequest }>(`${B}/profiles`, { login });
  }
  // Profils déjà synchronisés (pour les proposer en un clic) ; liste vide si l'analyzer ne répond pas.
  knownProfiles(): Observable<KnownProfile[]> {
    return this.http.get<{ items: KnownProfile[] }>(`${B}/profiles`, { params: { limit: 50 } })
      .pipe(map(r => r.items ?? []), catchError(() => of([] as KnownProfile[])));
  }

  job(id: number | string): Observable<AnalyzerJob> { return this.http.get<AnalyzerJob>(`${B}/jobs/${id}`).pipe(map(unwrapJob)); }

  // Actions admin : l'analyzer répond 202 avec le job lancé (réponse { job } ou job directement).
  analyze(): Observable<AnalyzerJob> { return this.http.post<AnalyzerJob>(`${B}/analyze`, {}).pipe(map(unwrapJob)); }
  baseline(body: { name?: string; force?: boolean }): Observable<AnalyzerJob> { return this.http.post<AnalyzerJob>(`${B}/baseline`, body).pipe(map(unwrapJob)); }
}

function unwrapJob(r: any): AnalyzerJob { return (r && typeof r.job === 'object' && r.job ? r.job : r) as AnalyzerJob; }
