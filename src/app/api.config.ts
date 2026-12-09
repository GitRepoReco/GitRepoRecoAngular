import { isDevMode } from '@angular/core';

// En dev (ng serve), on passe par le proxy défini dans proxy.conf.json : pas de CORS.
// En production, appel direct à l'API (elle devra alors autoriser l'origine du site via CORS).
export const API_BASE_URL = isDevMode() ? '/api' : 'https://api.reporeco.duckdns.org';
export const TRENDING_LIMIT = 20;

// --- GitRepoAnalyzer (seconde API : data drift, baseline, authentification) ---
// Même principe que l'API principale : en dev (ng serve, y compris dans le conteneur qui lance `npm start`), le proxy
// de proxy.conf.json relaie /analyzer-api vers l'analyzer (pas de CORS) ; sinon appel direct (origine à autoriser via CORS_ORIGINS côté analyzer).
export const ANALYZER_BASE_URL = isDevMode() ? '/analyzer-api' : 'https://analyzer.gitreporeco.duckdns.org';
// --- GitRepoRecoBERTopic (troisième API : versions de modèles de topics, entraînement, recommandations) ---
// Mêmes comptes que l'analyzer : le jeton de l'analyzer est présenté tel quel (le service le valide auprès de l'analyzer).
export const TOPICS_BASE_URL = isDevMode() ? '/topics-api' : 'https://topics.gitreporeco.duckdns.org';
// Jetons exigés à la création d'un compte depuis le site : ils fixent le rôle. Écrits en dur et visibles dans le dépôt : ils servent à
// écarter les bots et les inscriptions « au hasard » ; ce n'est pas une protection forte. Ils sont envoyés à l'analyzer, qui doit
// connaître les mêmes valeurs (variables REGISTRATION_TOKEN_ADMIN / REGISTRATION_TOKEN_VIEWER) pour attribuer le rôle.
export const REGISTER_TOKEN_ADMIN = 'MMLAccessTokenAdmin';
export const REGISTER_TOKENS_VIEWER = ['MMLAccessToken', 'MMLAccesToken']; // les deux orthographes sont acceptées
// Contraintes de /auth/register côté analyzer (reprises pour valider le formulaire avant l'envoi).
export const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

// --- Section "By devteam" : API REST publique de GitHub ---
export const GITHUB_API = 'https://api.github.com';
// Comptes GitHub de l'équipe : on récupère leurs repos publics + ceux de leurs organisations publiques.
export const TEAM_USERS = ['Pixis-py', 'meo-pill', 'Ge0mega'];
// Organisations à inclure même si l'appartenance n'est pas publique sur le profil.
export const TEAM_EXTRA_ORGS = ['GitRepoReco', 'Chalumna'];
// Exclure les forks (true) ou les afficher (false).
export const TEAM_EXCLUDE_FORKS = true;
// Nombre max de repos affichés et durée du cache navigateur (l'API GitHub non authentifiée est limitée à 60 requêtes/h/IP).
export const TEAM_LIMIT = 30;
export const TEAM_CACHE_MS = 30 * 60 * 1000;

// --- Page Dashboard : pipelines CI/CD (GitHub Actions) ---
// Repos dont on suit les runs (API REST publique : aucun token requis, limite de 60 requêtes/h/IP).
// Chaque repo coûte 2 requêtes par rafraîchissement (runs + jobs du dernier run).
export const PIPELINES = [
  { repo: 'GitRepoReco/GitRepoRecoAngular', label: 'Frontend' },
  { repo: 'GitRepoReco/GitRepoAPI', label: 'API' },
  { repo: 'GitRepoReco/GitRepoSetup', label: 'Database (Setup)' },
  { repo: 'GitRepoReco/GitRepoCollector', label: 'Collector' },
  { repo: 'GitRepoReco/GitRepoRecoEncoder', label: 'Encoder' },
  { repo: 'GitRepoReco/GitRepoRecoAnalyzer', label: 'Analyzer' },
  { repo: 'GitRepoReco/GitRepoRecoBERTopic', label: 'BERTopic' },
];
export const PIPELINE_RUNS_LIMIT = 10;
// Durée de validité du cache (localStorage, partagé entre onglets) ; le bouton Refresh ne contourne le cache qu'au-delà de PIPELINE_MIN_REFRESH_MS.
// 7 repos x 2 requêtes toutes les 20 min = 42 requêtes/h, sous la limite de 60.
export const PIPELINE_CACHE_MS = 20 * 60 * 1000;
export const PIPELINE_MIN_REFRESH_MS = 60 * 1000;
