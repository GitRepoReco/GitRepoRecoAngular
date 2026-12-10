# GitRepoReco Angular

Web interface of **GitRepoReco**, a GitHub repository recommender system developed as part of the Big Data and MLOps courses of the Master's in AI (M2) at Le Mans University.

The application is inspired by Netflix's interface: scrollable rows of recommended repositories, a search for "twin" repositories, and a quiz to discover repositories in a playful way. It presents the results of the different recommendation algorithms built in the project.

---

## Features

- **Light / dark mode**: toggle from the header. The choice is remembered, and defaults to the system preference.
- **Five recommendation rows**, with horizontal scrolling:
  - *For you*: aggregation of trending, collaborative filtering and topic modeling results
  - *Trending*
  - *Collaborative filtering*
  - *Topic modeling*
  - *By devteam*: the repositories built by the RepoReco team
- **Repository details**: description, statistics, topics, language breakdown, license, last commit and a link to GitHub.
- **GitHub profile** (Home): a field accepting a GitHub username or profile link (`github-login.ts`). It shows the repositories that account starred, owns (non-fork) and watches, as the same cards as the other rows (a repository in several lists appears in each). Data comes from the main API (`GET /profiles/{login}` and `/profiles/{login}/repositories`). Anyone can display a profile that is already synchronized (they are also offered as one-click chips). A profile that is not synchronized yet can only be added by an **administrator**: a *Synchronize this profile* button sends `POST /profiles` to the analyzer, the collector fetches up to 50 repositories (the encoder then embeds them), and the page follows the request (`pending` / `running` / `done` / `failed`) until the profile is displayed. Other visitors see a "section not available" message. The last profile shown is remembered in `localStorage`.
- **Twin repositories**: free-text search (README, title, topics...) to find equivalent repositories, with a similarity score and a badge for abandoned projects.
- **Buzzfeed-style quiz**: a few questions, a developer profile, then recommended repositories.
- **Login / Register** button in the header (modal): accounts of the **GitRepoAnalyzer** API. Creating an account requires a login (3-32 chars), a password (10-128 chars) and a registration token (`REGISTER_TOKEN_ADMIN` / `REGISTER_TOKENS_VIEWER` in `api.config.ts`) that sets the role. The tokens are hardcoded and visible in the repo: they only keep bots and casual visitors away; the analyzer must know the same values (`REGISTRATION_TOKEN_ADMIN` / `REGISTRATION_TOKEN_VIEWER`). The session (JWT, 12 h) is kept in `localStorage` and sent as `Authorization: Bearer` to the analyzer only (`auth.interceptor.ts`).
- **Visualize** tab: map of all repositories (one point = one repo, UMAP 2D computed by the analyzer, drawn with WebGL via `regl-scatterplot`). Colors by cluster / language / stars / creation year, cluster labels, hover tooltip, click or lasso selection, repo search, zoom on a cluster from the legend. Reads `/viz/status|clusters|points|names` of the analyzer; admins can start a new projection (needs `05_schema_analyzer_viz.sql` applied by GitRepoSetup and at least one baseline).
- **Monitoring** tab (MLOps), organised in three blocks, each with its own detail page:
  - *Data drifting* (summary of the latest analysis + **Go to Data Drifting page** → `/monitoring/drift`): data drift read from the analyzer (latest analysis, interpretation, metrics grouped by scope (each block has a one-sentence description, each metric an expandable ▾ explanation, texts in `metric-info.ts`) with a per-metric history chart, run history). Admins can run an analysis or create a baseline; the page follows the job until it ends.
  - *Models*: one sub-block per family. **Topic modeling** (live: service state, version in service, coverage, last job + **Go to Topics page** → `/monitoring/topics`), **Retrieval** and **Collaborative filtering** (placeholders, disabled buttons until those models are connected).
  - *Environments*: Development / Staging / Production (placeholders, no deployment yet).
- **Topics page** (`/monitoring/topics`, reached from Monitoring): versions of the BERTopic topic model served by the *GitRepoRecoBERTopic* service (`TOPICS_BASE_URL` in `api.config.ts`, proxy `/topics-api` in dev). Status tiles, versions table, per-version detail (training metrics, hyperparameters, offline recommendation quality vs kNN and popularity baselines, topic browser with hide/rename, comparison between versions) and serving latency. Reads are public; admins (analyzer JWT) can train a new version from a hyperparameter form (prefilled from an existing version), add the kNN baseline, evaluate, assign new repositories, cancel jobs and put a version into service. Jobs are followed live (progress, step, event log).
- **Home**: the "Recommended for @login" row shows real recommendations for the profile in use (diversified by interest, with the interests as chips and the reason for each repository). The **For you** row is an aggregate: 5 repos drawn at random from each of Trends, Collaborative filtering, Recommended for and By devteam (20 in total, drawn once per page load; a missing or short source is topped up from the others).
- Tabs order: Home · Visualize · Monitoring · Dashboard.
- **Dashboard** tab: DevOps view, refreshed every 30 s. *Components* come first, in the order Frontend, API, Database, Collector, Encoder, Analyzer, BERTopic: Frontend, the *GitRepoReco API* (healthcheck, version, response time, uptime), the PostgreSQL database (uptime, connections, size, number of repositories and READMEs, cache hit ratio, active queries, schemas, read from the API's `/monitoring/*` endpoints) and the *Collector* (healthcheck, remaining GitHub API tokens, quota reset time and last operation, read from `GET /monitoring/rate-limit/latest`). the *Encoder* (no healthcheck is possible: state inferred from the analyzer's latest analysis (embedding coverage, out-of-date share, same-text consistency, model, last new embedding)), the *Analyzer* (healthcheck, version, response time, uptime, analysis readiness, baseline, last analysis, running job). *Pipelines* come next: one collapsible block per repository listed in `PIPELINES` in `api.config.ts` (Frontend, API, Database/Setup, Collector, Encoder, Analyzer, BERTopic), each showing the last GitHub Actions run, its stages and the recent runs. No token needed: results are cached 20 min per repository in `localStorage` because of the 60 requests/hour limit (2 requests per repository). The *BERTopic* card (healthcheck, version, response time, version in service, coverage, jobs) comes last.

---

## Tech stack

| Element | Choice |
|---|---|
| Framework | Angular 20 (standalone components, signals, `@if` / `@for` control flow) |
| Language | TypeScript |
| Styles | SCSS, theming through CSS variables |

---

## Prerequisites

- **Node.js** 20.19+, 22.12+ or 24+
- **npm** (installed with Node.js)

There is no need to install the Angular CLI globally: the project uses the version declared in `package.json`.

---

## Getting started

```bash
git clone https://github.com/GitRepoReco/GitRepoRecoAngular.git
cd GitRepoRecoAngular

npm install
npm start
```

The application is then available at [http://localhost:4200](http://localhost:4200) and reloads automatically on every change.

Other commands:

```bash
npm run build   # production build in dist/
```

The analyzer is reached through the dev proxy `/analyzer-api` (`proxy.conf.json`), like `/api` for the main API. The container runs `ng serve`, so this proxy is also what production uses.

```bash
```

---

## Project structure

```
public/
└── logo.png              — project logo (favicon and header)
src/
├── index.html
├── styles.scss           — theme variables (light / dark) and global styles
└── app/
    ├── app.ts / .html / .scss   — shell: header, theme, rows, repository details
    ├── models.ts                — interfaces (Repository, quiz...)
    ├── repo.service.ts          — data access layer
    ├── repo-card.ts             — repository card
    ├── repo-row.ts              — horizontally scrollable row
    ├── app.routes.ts            — routes (/, /monitoring, /monitoring/drift, /monitoring/topics, /dashboard)
    ├── dashboard.ts             — Dashboard tab (DevOps): components, then pipelines
    ├── pipeline-panel.ts        — GitHub Actions pipeline of one repository
    ├── topics.ts                — Topics page (versions, training form, jobs, serving metrics)
    ├── topics-detail.ts         — detail of one version (metrics, evaluation, topics, compare)
    ├── topic-recos.ts           — Home row of topic-based recommendations
    ├── topics.service.ts        — client of the topics service
    ├── monitoring.ts            — Monitoring overview: drifting, models, environments
    ├── drift.ts                 — Data drifting page: drift, actions, history
    ├── visualize.ts / .html     — Visualize tab: embeddings map (WebGL)
    ├── analyzer.service.ts      — GitRepoAnalyzer API client
    ├── auth.service.ts / auth.interceptor.ts / auth-modal.ts — login, register, Bearer token
    ├── status.service.ts        — API healthcheck / version, database, collector, GitHub Actions
    ├── twin-search.ts           — twin repositories search
    └── quiz.ts                  — recommendation quiz
```

---

## Data access

All data goes through `RepoService`, the single data access layer of the application. Every method returns an `Observable`, so components stay independent from the source of the data.

| Method | Returns |
|---|---|
| `forYou()` | aggregated list of recommended repositories |
| `trending()` | trending repositories |
| `collaborative()` | collaborative filtering results |
| `topicModeling()` | topic modeling (BERTopic) results |
| `findTwins(query)` | twin repositories with a similarity `score` |
| `quizResult(tag)` | developer profile and recommended repositories for the quiz answers |

The `Repository` interface (`src/app/models.ts`) mirrors the columns of the `github.repositories` table of the [collector](https://github.com/GitRepoReco/Analyse-github), in `snake_case`. READMEs are stored in a separate table (`github.readmes`).

---

## Team

| Role        | Name            | Email                               | University Identifier |
|-------------|-----------------|--------------------------------------|------------------------|
| Developer   | Maelig Pesantez | maelig.pesantez.Etu@univ-lemans.fr   | @e2103064               |
| Developer   | Luka Cognard    | Luka.Cognard.Etu@univ-lemans.fr      | @s2200371               |
| Developer   | Mewen Puren     | Mewen.Puren.Etu@univ-lemans.fr       | @s201509                |
| Supervisor  | Nicolas Dugué   | Nicolas.Dugue@univ-lemans.fr         | LIUM, Le Mans University |
| Supervisor  | Aghilas Sini    | Aghilas.Sini@univ-lemans.fr          | LIUM, Le Mans University |

---

## Repositories

- **Main Repository:** [Repo Recommender](https://github.com/GitRepoReco/Analyse-github)
- **Angular Repository:** [Repo Recommender - angular project](https://github.com/GitRepoReco/GitRepoRecoAngular)
- **Encoder:** [Repo Recommender - encoder](https://github.com/GitRepoReco/GitRepoRecoEncoder)
- **Setup:** [Repo Recommender - DB setup](https://github.com/GitRepoReco/GitRepoSetup)
- **Collector:** [Repo Recommender - collector](https://github.com/GitRepoReco/GitRepoCollector)
- **.github:** [.github](https://github.com/GitRepoReco/.github)


## Language

The UI is entirely in English. Some messages written in French by the analyzer and topics services are translated at display time by `src/app/i18n-en.ts` (unknown messages are shown as is: add a rule there when a service gets a new French message).

## Visualize : recherche et noms de clusters

- Chercher un repo zoome fortement sur lui (~20x), le met en évidence (épingle rouge avec anneau pulsé et son nom, point agrandi) et
  le relie par un trait pointillé à sa carte dans la colonne de droite ; si le point sort de l'écran l'épingle reste collée au bord.
- Les noms viennent de l'analyzer (`label`, `short`, `keywords` de `GET /viz/clusters`) : la carte affiche `short` (2 termes) et la
  légende le nom complet, filtrable. Une projection recalculée avec l'analyzer à jour est nécessaire pour les nouveaux noms.
