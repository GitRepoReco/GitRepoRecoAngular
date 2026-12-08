// Textes d'aide du Monitoring : une phrase par bloc (scope) et par métrique. Les noms viennent de l'analyzer ;
// une métrique inconnue (ajoutée plus tard côté analyzer) retombe sur une explication générique par préfixe (ks_, psi_, w1_, js_).

const FEATURES: Record<string, string> = {
  stars: 'stars', readme_len: 'README length', desc_len: 'description length',
  n_topics: 'number of topics', language: 'programming language', created_year: 'creation year',
};

export const SCOPE_INFO: Record<string, string> = {
  embeddings: 'Compares the vectors of the new repos with the baseline reference, with no adjustment. A gap can come from the content itself or from which repos the collector happened to ingest (for instance fewer stars).',
  embeddings_matched: 'Same comparison, but the new repos are re-sampled to have the same popularity (stars) mix as the reference. Alerts here as well as above mean the content of repos really changes; alerts only above point to a collection effect.',
  encoder: 'Checks the embedding model itself: the same text must still give the same vector. A change here means the encoder was modified and the drift results cannot be compared with the baseline.',
  inputs: 'Compares the raw repository fields (stars, README length, language, creation year…) before any model. It tells what kind of repos changed, independently of the embeddings.',
  novelty: 'Looks for new dense groups of repos that fall outside every known topic of the baseline.',
  quality: 'Health of the data and of the encoding pipeline: embedding coverage, missing fields, volumes. These are checks, not drift.',
  recommendation: 'Impact on the product: for a fixed set of probe repos, how many of their original neighbours are still recommended.',
};

const METRIC_INFO: Record<string, string> = {
  // embeddings & embeddings_matched
  c2st_auc: 'Classifier two-sample test: a logistic regression tries to tell reference repos from new ones. AUC 0.5 = impossible to tell apart, 1 = perfectly separable. It reads like an effect size: about 0.6 is weak, above 0.8 is strong.',
  centroid_shift: 'How far the average embedding moved (1 − cosine between the two means). Values are tiny by nature: look at the status and the normal range rather than the magnitude.',
  cluster_js: 'Jensen–Shannon divergence between how repos spread over the 64 reference topic clusters (0 = same mix, 1 = completely different). Hover the row to see which clusters changed.',
  frechet: 'Fréchet distance in PCA space: compares the centre and the spread (covariance) of both clouds of vectors. Detects a shift or a change of shape.',
  mmd2: 'Squared Maximum Mean Discrepancy (unbiased, RBF kernel): very sensitive to subtle differences between two distributions. It can be slightly negative around 0 when there is no drift.',
  novelty_rate: 'Share of new repos farther from their closest topic centre than 99 % of the reference repos. About 1 % is expected; higher means more repos outside the known topics.',
  sliced_w1: 'Wasserstein-1 (earth mover’s distance) averaged over the PCA axes, in reference standard deviations: the average amount of “moving” needed to turn the reference distribution into the new one.',
  // novelty
  emerging_clusters: 'Number of dense groups of new repos that belong to no reference topic (HDBSCAN on the out-of-reference repos). One or more suggests a new subject or ecosystem; hover for size, topics and examples.',
  // encoder
  same_text_checked: 'Number of repos re-encoded as a test, whose text has not changed since the baseline.',
  same_text_changed_share: 'Share of those texts that now give a different vector. Must be 0: otherwise the encoder changed and drift results are not interpretable.',
  same_text_mean_cosine: 'Average cosine similarity between old and new vectors of the same text. 1 = identical, i.e. the model did not change.',
  // quality
  repos_total: 'Number of repositories in the database.',
  embeddings_total: 'Number of repositories that have an embedding from the analyzed model.',
  embedding_coverage: 'Share of repositories that have an embedding. A low value means the encoder is late or down.',
  embeddings_stale_share: 'Share of repositories modified since their last encoding (re-encoding pending). Informational.',
  embeddings_other_model: 'Vectors produced by another model than the analyzed one (ignored by the analyzer). Should be 0.',
  duplicate_text_share: 'Share of repositories whose text is identical to another one. Informational.',
  description_missing_share: 'Share of repositories without a description, compared to the baseline.',
  topics_missing_share: 'Share of repositories without topics, compared to the baseline.',
  readme_missing_share: 'Share of repositories without a README, compared to the baseline.',
  window_unembedded_share: 'Share of repos seen in the window that still have no embedding (encoder backlog).',
  // recommendation
  overlap_at_k: 'For the probe repos, share of their original top-k neighbours that are still recommended. 1 = recommendations unchanged; a drop is the closest thing to real product impact.',
  topk_mean_similarity: 'Average similarity of the top-k recommendations for the probe repos. Informational.',
  probes_missing: 'Probe repos that no longer exist or have no embedding. Should be 0.',
};

// Explication d'une métrique, avec une lecture contextuelle pour le PSI (repères usuels).
export function metricInfo(name: string, value?: number | null): string {
  const exact = METRIC_INFO[name];
  if (exact) return exact;
  const m = /^(ks|psi|w1|js)_(.+)$/.exec(name);
  if (!m) return 'No description available for this metric.';
  const [, kind, key] = m;
  const f = FEATURES[key] ?? key;
  switch (kind) {
    case 'ks': return `Kolmogorov–Smirnov distance on ${f}: the largest gap between the two cumulative distributions (0 = identical, 1 = fully separated).`;
    case 'psi': {
      const base = `Population Stability Index on ${f}: compares the share of repos in each bin (reference deciles or categories). Usual rule of thumb: below 0.1 stable, 0.1–0.25 moderate shift, above 0.25 major shift. The status itself comes from the normal range, not from these thresholds.`;
      if (value == null || !isFinite(value)) return base;
      const band = value < 0.1 ? 'stable' : value < 0.25 ? 'moderate shift' : 'major shift';
      return `${base} Current value: ${band} by that rule.`;
    }
    case 'w1': return `Wasserstein-1 distance on ${f}: the average distance repos must be moved to turn the reference distribution into the new one${key === 'created_year' ? ' (in years)' : ' (on a log scale, so it reads as relative change)'}.`;
    default: return `Jensen–Shannon divergence on ${f}: how different the share per category is (0 = same mix, 1 = completely different).`;
  }
}

// L'analyzer écrit ses phrases d'interprétation en français (et les conserve telles quelles dans les anciens runs) :
// on les affiche en anglais, comme le reste du site. Une phrase inconnue est affichée telle quelle.
const NOTES: [string, string][] = [
  ['Encodeur modifié', 'Encoder changed: identical texts now give different vectors. The rest of the results cannot be read as data drift; rebuild the baseline.'],
  ['Les embeddings diffèrent de la référence, mais plus', 'Embeddings differ from the reference, but not at equal popularity (stars): most likely a popularity mix effect from the collector, not a change of content.'],
  ['Dérive des embeddings confirmée', 'Embedding drift confirmed at equal popularity: the content of the repos is changing.'],
  ['Un groupe dense de repos hors référence', 'A dense group of out-of-reference repos is appearing: a new emerging subject (see the details).'],
  ['Les entrées brutes', 'The raw inputs (languages, stars, README length…) have changed.'],
  ['Les recommandations des repos-sondes', 'Recommendations for the probe repos moved noticeably compared to the baseline.'],
  ['Problème de couverture', 'Coverage problem: some repos have no embedding (yet), which points to an encoder delay or outage.'],
];
export function translateNote(line: string): string {
  return NOTES.find(([fr]) => line.startsWith(fr))?.[1] ?? line;
}

// Messages de progression / résultat des jobs (écrits en français par l'analyzer) -> anglais. Inconnu : tel quel.
const JOB_RULES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^(\d+) repos à projeter/, m => `${m[1]} repos to project`],
  [/^calcul UMAP/, () => 'computing UMAP'],
  [/^enregistrement/, () => 'saving'],
  [/^Projection #(\d+) enregistrée\.?/, m => `Projection #${m[1]} saved.`],
  [/^Baseline #(\d+) « (.*) » activée\.?/, m => `Baseline #${m[1]} “${m[2]}” activated.`],
  [/^Aucune baseline active/, () => 'No active baseline: create one first (New baseline) once the corpus is encoded.'],
  [/^(\d+) embeddings : minimum (\d+)/, m => `${m[1]} embeddings: at least ${m[2]} are needed for a projection.`],
  [/^(\d+) embeddings lisibles : minimum (\d+)/, m => `${m[1]} readable embeddings: at least ${m[2]} are needed for a projection.`],
  [/^Base non prête/, () => 'Database not ready for the analysis.'],
  [/^Tables de visualisation absentes/, () => 'Visualization tables missing: apply 05_schema_analyzer_viz.sql (GitRepoSetup).'],
];
export function translateJobMessage(msg: string): string {
  for (const [re, f] of JOB_RULES) { const m = msg.match(re); if (m) return f(m); }
  return msg;
}
