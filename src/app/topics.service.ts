import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { Observable, catchError, map, of } from 'rxjs';
import { TOPICS_BASE_URL } from './api.config';
import { PROFILE_LOGIN_KEY } from './github-login';
import { describeTopicsError } from './topics-errors';
import {
  Loaded, Repository, TopicInfo, TopicParamSpec, TopicsCompare, TopicsEvaluation, TopicsHealth, TopicsJob, TopicsModel, TopicsOverview, TopicsReco, TopicsServing,
} from './models';

const B = TOPICS_BASE_URL;

// Transforme un appel en Loaded<T> : 401/403 => "auth", 404 => "empty", autre erreur => "error" (jamais d'exception vers les composants).
export function loadedTopics<T>(source: Observable<T>, label: string): Observable<Loaded<T>> {
  return source.pipe(
    map((data): Loaded<T> => ({ state: 'ok', data, message: null })),
    catchError((err: HttpErrorResponse) => {
      if (err.status === 401 || err.status === 403) return of<Loaded<T>>({ state: 'auth', data: null, message: describeTopicsError(err) });
      if (err.status === 404) return of<Loaded<T>>({ state: 'empty', data: null, message: null });
      console.error(`Topics ${label} :`, err);
      return of<Loaded<T>>({ state: 'error', data: null, message: describeTopicsError(err, `${label} failed`) });
    }),
  );
}

export interface TopicQuery { q?: string; hidden?: boolean | null; sort?: 'size' | 'id'; limit?: number; offset?: number }
export interface CreateModelBody { name: string; algorithm?: 'bertopic' | 'knn_embedding'; params?: Record<string, unknown>; from_model_id?: number | null; notes?: string | null }

// Accès au service GitRepoRecoBERTopic. Lectures publiques (selon PUBLIC_READ côté service), actions réservées aux administrateurs.
// Les erreurs HTTP des actions sont propagées telles quelles : c'est le composant qui les affiche (describeTopicsError).
@Injectable({ providedIn: 'root' })
export class TopicsService {
  private http = inject(HttpClient);

  // Profil GitHub dont on affiche les recommandations : le dernier consulté (voir ProfileSection, qui le met à jour).
  login = signal<string | null>(readSavedLogin());

  health(): Observable<TopicsHealth> {
    const t0 = performance.now();
    return this.http.get<any>(`${B}/health`).pipe(
      map((j): TopicsHealth => ({
        state: 'up', latencyMs: Math.round(performance.now() - t0), jobManager: j?.job_manager ?? null,
        activeModel: j?.active_model?.name ?? null, version: null,
      })),
      catchError(() => of<TopicsHealth>({ state: 'down', latencyMs: null, jobManager: null, activeModel: null, version: null })),
    );
  }
  version(): Observable<string | null> {
    return this.http.get<{ version: string }>(`${B}/version`).pipe(map(r => r.version ?? null), catchError(() => of(null)));
  }

  params(): Observable<Loaded<Record<string, TopicParamSpec>>> {
    return loadedTopics(this.http.get<{ train: Record<string, TopicParamSpec> }>(`${B}/params`).pipe(map(r => r.train)), 'GET /params');
  }
  overview(): Observable<Loaded<TopicsOverview>> { return loadedTopics(this.http.get<TopicsOverview>(`${B}/metrics/overview`), 'GET /metrics/overview'); }
  serving(days = 7): Observable<Loaded<TopicsServing>> { return loadedTopics(this.http.get<TopicsServing>(`${B}/metrics/serving`, { params: { days } }), 'GET /metrics/serving'); }

  models(): Observable<Loaded<TopicsModel[]>> { return loadedTopics(this.http.get<TopicsModel[]>(`${B}/models`), 'GET /models'); }
  model(id: number): Observable<Loaded<TopicsModel>> { return loadedTopics(this.http.get<TopicsModel>(`${B}/models/${id}`), `GET /models/${id}`); }
  evaluations(id: number): Observable<Loaded<TopicsEvaluation[]>> { return loadedTopics(this.http.get<TopicsEvaluation[]>(`${B}/models/${id}/evaluations`), 'GET /evaluations'); }
  compare(a: number, b: number): Observable<TopicsCompare> { return this.http.get<TopicsCompare>(`${B}/models/${a}/compare/${b}`); }

  topics(id: number, q: TopicQuery): Observable<{ total: number; items: TopicInfo[] }> {
    const params: Record<string, string | number | boolean> = { sort: q.sort ?? 'size', limit: q.limit ?? 25, offset: q.offset ?? 0 };
    if (q.q?.trim()) params['q'] = q.q.trim();
    if (q.hidden !== null && q.hidden !== undefined) params['hidden'] = q.hidden;
    return this.http.get<{ total: number; items: TopicInfo[] }>(`${B}/models/${id}/topics`, { params });
  }
  topic(id: number, topicId: number, sample = 8): Observable<TopicInfo> { return this.http.get<TopicInfo>(`${B}/models/${id}/topics/${topicId}`, { params: { sample } }); }

  jobs(limit = 15): Observable<Loaded<TopicsJob[]>> { return loadedTopics(this.http.get<TopicsJob[]>(`${B}/jobs`, { params: { limit } }), 'GET /jobs'); }
  job(id: number): Observable<TopicsJob> { return this.http.get<TopicsJob>(`${B}/jobs/${id}`, { params: { events: 80 } }); }

  // --- actions (admin) ---
  createModel(body: CreateModelBody): Observable<{ model: TopicsModel; job: TopicsJob | null; warning?: string | null }> {
    return this.http.post<{ model: TopicsModel; job: TopicsJob | null; warning?: string | null }>(`${B}/models`, body);
  }
  patchModel(id: number, body: { name?: string; notes?: string }): Observable<TopicsModel> { return this.http.patch<TopicsModel>(`${B}/models/${id}`, body); }
  activate(id: number): Observable<TopicsModel> { return this.http.post<TopicsModel>(`${B}/models/${id}/activate`, {}); }
  archive(id: number): Observable<TopicsModel> { return this.http.post<TopicsModel>(`${B}/models/${id}/archive`, {}); }
  deleteModel(id: number): Observable<void> { return this.http.delete<void>(`${B}/models/${id}`); }
  assign(id: number, mode: 'missing' | 'all'): Observable<TopicsJob> { return this.http.post<TopicsJob>(`${B}/models/${id}/assign`, { mode }); }
  evaluate(id: number): Observable<TopicsJob> { return this.http.post<TopicsJob>(`${B}/models/${id}/evaluate`, {}); }
  cancelJob(id: number): Observable<TopicsJob> { return this.http.post<TopicsJob>(`${B}/jobs/${id}/cancel`, {}); }
  patchTopics(id: number, updates: { topic_id: number; hidden?: boolean; label?: string }[]): Observable<{ updated: number }> {
    return this.http.patch<{ updated: number }>(`${B}/models/${id}/topics`, { updates });
  }

  // --- recommandations ---
  recommendations(login: string, k = 15): Observable<TopicsReco> {
    return this.http.get<TopicsReco>(`${B}/recommendations/${encodeURIComponent(login)}`, { params: { k } }).pipe(map(r => ({ ...r, items: r.items.map(withReason) })));
  }
}

function withReason(r: Repository): Repository {
  return r.similar_to ? { ...r, reason: `Similar to ${r.similar_to.full_name}` } : r;
}

function readSavedLogin(): string | null {
  try { return localStorage.getItem(PROFILE_LOGIN_KEY); } catch { return null; }
}
