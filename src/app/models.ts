// Miroir de la table github.repositories (snake_case, comme renvoyé par la future API)
export interface Repository {
  id: string; name: string; full_name: string; description: string | null;
  url: string; homepage_url?: string | null; open_graph_image_url?: string | null;
  stars: number; forks: number; disk_usage_kb?: number; visibility?: string;
  is_archived?: boolean; is_fork?: boolean; language: string | null; language_color: string | null;
  default_branch?: string; owner_login: string; owner_avatar_url?: string | null;
  license_name?: string | null; topics: string[]; languages?: Record<string, number> | { name: string; color?: string | null }[];
  total_releases?: number; total_issues_open?: number; total_prs_open?: number; total_watchers?: number;
  created_at?: string; pushed_at?: string; last_commit_date?: string;
  score?: number; // similarité (0-1) pour les repos jumeaux
  // Repos d'un profil GitHub (GET /profiles/{login}/repositories) : liens du profil avec ce repo et date de l'interaction la plus récente
  relations?: ProfileRelation[]; interacted_at?: string | null;
  // Recommandations par topics (service GitRepoRecoBERTopic) : centre d'intérêt du profil visé et repo du profil dont celui-ci est le plus proche
  interest?: { topic_id: number; label: string; weight: number }; similar_to?: { full_name: string; score: number }; reason?: string;
}
// GET /repositories/readme
export interface RepoReadme { repository_id: string; full_name: string; commit_sha: string; collected_at: string | null; content: string; size: number; truncated: boolean }
export interface QuizOption { label: string; tag: string }
export interface QuizQuestion { question: string; options: QuizOption[] }
export interface QuizResult { title: string; blurb: string; repos: Repository[] }

// --- Pages Dashboard / Monitoring ---
export type CheckState = 'checking' | 'up' | 'down';
// Résultat d'un appel GET /health
export interface HealthCheck { state: CheckState; latencyMs: number | null; checkedAt: Date | null; detail: string | null; uptime: string | null }
// Résultat d'un appel GET /version
export interface VersionInfo { state: 'checking' | 'ok' | 'error'; value: string | null }

// Pipelines CI/CD : runs GitHub Actions (GET /repos/{repo}/actions/runs) et jobs du dernier run, un état par repo
export interface PipelineRun {
  id: number; name: string; title: string; status: string; conclusion: string | null;
  event: string; branch: string; sha: string; url: string; actor: string | null;
  startedAt: string; durationSec: number | null;
}
export interface PipelineJob { name: string; status: string; conclusion: string | null; durationSec: number | null; url: string }
export interface PipelineData { runs: PipelineRun[]; jobs: PipelineJob[]; fetchedAt: number }
export interface PipelineState { state: 'checking' | 'ok' | 'error'; data: PipelineData | null; stale: boolean; message: string | null }

// Base de données : endpoints /monitoring/* de l'API (instance PostgreSQL)
export interface DbGeneral { version: string; start_time: string; uptime: string; max_connections: number; active_connections: number; total_connections: number }
export interface DbSize { database: string; size_bytes: number; size: string }
export interface DbSchema { schemaname: string; table_count: number }
export interface DbTable { schemaname: string; table_name: string; estimated_rows: number; total_size_bytes: number }
export interface DbCache { cache_hits: number; disk_reads: number; cache_hit_ratio: number }
export interface DatabaseStatus {
  state: CheckState; checkedAt: Date | null; latencyMs: number | null;
  general: DbGeneral | null; databases: DbSize[] | null; schemas: DbSchema[] | null; tables: DbTable[] | null; cache: DbCache | null;
  activeQueries: number | null;
  failed: string[]; // endpoints /monitoring/* qui n'ont pas répondu
}

// Collecteur : GET /monitoring/rate-limit/latest (dernier relevé du quota de l'API GitHub, horodatages en UTC sans suffixe "Z")
export interface RateLimit {
  id: number; timestamp: string; limit_value: number; remaining: number; used: number; cost: number;
  reset_at: string; operation_name: string;
}
export interface CollectorStatus {
  state: CheckState; checkedAt: Date | null;
  remaining: number | null; limit: number | null; resetAt: Date | null; operation: string | null; recordedAt: Date | null;
}

// --- GitRepoAnalyzer (seconde API) ---
type Rec = Record<string, any>;
export type DriftStatus = 'ok' | 'warning' | 'alert' | 'info' | string;
// Résultat d'un appel à l'analyzer : "auth" = 401/403 (connexion requise), "empty" = 404 (rien à afficher), "error" = injoignable / erreur.
export interface Loaded<T> { state: 'loading' | 'ok' | 'empty' | 'auth' | 'error'; data: T | null; message: string | null }

// GET /health (+ champs propres à l'analyzer)
export interface AnalyzerHealth extends HealthCheck { analysisReady: boolean | null; authEnabled: boolean | null; jobRunning: boolean | null }
// GET /status : lu de façon tolérante (les sous-objets ne sont pas figés ici)
export interface AnalyzerStatus {
  database?: { user?: string; analysis_ready?: boolean; auth_ready?: boolean; problems?: string[] } | null;
  config?: Rec | null; auth_enabled?: boolean; current_job?: Rec | null; baseline?: Rec | null; last_run?: Rec | null; seen?: Rec | null;
}
export interface AnalyzerOverview { health: AnalyzerHealth; version: string | null; status: Loaded<AnalyzerStatus> }

export interface DriftMetric {
  scope: string; name: string; value: number | null; null_mean: number | null; null_std: number | null;
  z_score: number | null; status: DriftStatus; details?: Rec | null;
}
export interface DriftSummary {
  overall?: DriftStatus; counts?: { ok?: number; warning?: number; alert?: number }; interpretation?: string[]; [k: string]: any;
}
export interface DriftRun {
  id: number; status: string; trigger?: string | null; started_at: string | null; finished_at?: string | null;
  window_axis?: string | null; window_start?: string | null; window_end?: string | null; n_window?: number | null; n_analyzed?: number | null;
  summary?: DriftSummary | null; error?: string | null; app_version?: string | null;
  baseline_id?: number | null; baseline_name?: string | null; baseline_created_at?: string | null; model_name?: string | null; n_reference?: number | null;
  metrics?: DriftMetric[];
}
export interface DriftHistoryItem {
  id: number; status: string; started_at: string | null; window_start?: string | null; window_end?: string | null;
  n_window?: number | null; n_analyzed?: number | null; baseline_id?: number | null; overall?: DriftStatus | null;
  counts?: { ok?: number; warning?: number; alert?: number } | null;
}
export interface MetricPoint {
  run_id: number; window_end: string | null; value: number | null; null_mean: number | null; null_std: number | null; z_score: number | null; status: DriftStatus;
}
// Job asynchrone lancé par POST /analyze ou /baseline (status : running | completed | refused | failed)
export interface AnalyzerJob { id: number | string; status: string; kind?: string | null; [k: string]: any }

export interface AuthUser { id: number; username: string; role: string }

// --- Visualisation (projection UMAP des embeddings, GET /viz/*) ---
export interface VizProjectionInfo { id: number; created_at: string; n_points: number; n_components: number; n_clusters: number; duration_s?: number; sampled?: boolean }
export type VizDims = 2 | 3;
export interface VizStatus {
  ready: boolean; problems: string[]; current_job?: Rec | null;
  projection: VizProjectionInfo | null;
  // Latest projection of each dimension, by "2" / "3" (absent for an analyzer that predates the 3D view: then only `projection` exists)
  projections?: Partial<Record<'2' | '3', VizProjectionInfo>>;
}
export interface VizCluster {
  cluster: number; n: number; x: number; y: number; z?: number; label: string; short?: string; keywords?: string[]; top_topics: string[]; top_languages: string[]; examples: string[];
}
export interface VizClusters {
  projection_id: number; created_at: string; dims: number; n_points: number; clusters: VizCluster[]; languages: string[];
  bounds?: { min: number[]; max: number[] }; sampled?: boolean;
}
// Colonnes alignées : le point i a pour id ids[i], position (x[i], y[i]), cluster cluster[i], lang[i] = indice dans VizClusters.languages
export interface VizPoints {
  projection_id: number; n: number; dims: number; ids: string[]; x: number[]; y: number[]; z?: number[];
  cluster: number[]; stars: number[]; lang: number[]; year: number[];
}

// --- Profils GitHub (ingérés par le collecteur à la demande d'un admin) ---
export type ProfileRelation = 'starred' | 'owned' | 'watching';
// GET /profiles/{login} de l'API principale : profil synchronisé et nombre de repos par lien (total = repos distincts)
export interface ProfileInfo {
  login: string; display_name: string | null; avatar_url: string | null; html_url: string | null; synced_at: string | null;
  repos: Record<ProfileRelation, number> & { total: number };
}
// Demande de synchronisation (table profiles.requests), vue par l'analyzer
export interface ProfileRequest {
  id: number; login: string; status: 'pending' | 'running' | 'done' | 'failed'; n_repos: number | null; message: string | null;
  requested_by?: string | null; requested_at?: string | null; finished_at?: string | null;
}
// GET /profiles/{login} de l'analyzer : profil (si synchronisé) et dernière demande
export interface AnalyzerProfileState { login: string; profile: Omit<ProfileInfo, 'repos'> | null; request: ProfileRequest | null }
export interface KnownProfile { login: string; display_name: string | null; n_repos: number }

// --- GitRepoRecoBERTopic : versions de modèles de topics, jobs, métriques, recommandations ---
export type TopicsStatus = 'training' | 'candidate' | 'active' | 'archived' | 'failed';
export interface TopicsEventItem { id: number; at: string; level: string; message: string }
export interface TopicsJob {
  id: number; kind: 'train' | 'assign' | 'evaluate'; model_id: number | null; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  params: Rec; progress: number; step: string | null; message: string | null; requested_by: string | null; requested_at: string;
  started_at: string | null; finished_at: string | null; events?: TopicsEventItem[];
}
export interface TopicsEvaluation { id: number; model_id: number; job_id: number | null; kind: string; params: Rec; metrics: Rec; created_at: string }
export interface TopicsModel {
  id: number; name: string; algorithm: 'bertopic' | 'knn_embedding'; status: TopicsStatus; params: Rec; metrics: Rec;
  n_topics: number | null; n_fit_repos: number | null; embedding_model: string | null; data_fingerprint: Rec; notes: string | null;
  created_by: string | null; created_at: string; finished_at: string | null; activated_at: string | null; activated_by: string | null;
  // GET /models/{id} seulement
  n_assigned_repos?: number; n_hidden_topics?: number; latest_evaluation?: TopicsEvaluation | null; jobs?: TopicsJob[];
}
export interface TopicInfo {
  topic_id: number; size: number; words: string[]; label: string | null; hidden: boolean;
  n_assigned_repos?: number; sample_repos?: (Repository & { prob?: number })[];
}
export interface TopicParamSpec { default: any; description: string | null; min?: number; max?: number; exclusive_min?: number; type: 'int' | 'float' | 'bool' | 'choice'; choices?: string[] | null }
export interface TopicsOverview {
  n_embeddings: number; n_profiles: number; models_by_status: Record<string, number>; job_manager: 'active' | 'inactive';
  active_model: { id: number; name: string; algorithm: string; n_topics: number | null; n_assigned_repos: number; n_unassigned_repos: number | null } | null;
  pending_jobs: TopicsJob[];
}
export interface TopicsHealth { state: CheckState; latencyMs: number | null; jobManager: string | null; activeModel: string | null; version: string | null }
export interface TopicsCompare {
  n_common_repos: number; nmi?: number; agreement_a_in_b?: number; agreement_b_in_a?: number; message?: string;
  topics_a_without_match?: number; topics_b_without_match?: number;
  disappeared?: { topic_id: number; size: number; words: string[]; best_match_share: number }[];
  appeared?: { topic_id: number; size: number; words: string[]; best_match_share: number }[];
}
export interface TopicsServing {
  days: number;
  per_model: { model_id: number | null; name: string | null; algorithm: string | null; calls: number; distinct_logins: number; p50_ms: number | null; p95_ms: number | null; avg_profile_repos: number | null; avg_k: number | null }[];
  per_day: { day: string; calls: number }[];
}
export interface TopicInterest { topic_id: number; label: string; words: string[]; weight: number }
export interface TopicsReco {
  login: string; model: { id: number; name: string; algorithm: string };
  profile: { n_repos: number; n_used: number; n_pending_embeddings: number; n_excluded_no_readme?: number; n_excluded_off_topic?: number; fallback?: boolean };
  interests: TopicInterest[]; profile_confidence: number | null; items: Repository[]; latency_ms: number;
}
