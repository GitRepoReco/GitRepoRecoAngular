// Textes d'aide de la page Topics : une phrase par métrique d'un modèle de topics, et par hyperparamètre quand le service n'en fournit pas.
export const TOPIC_METRIC_INFO: Record<string, string> = {
  n_topics: 'Number of topics found. More topics means a finer granularity.',
  outlier_rate: 'Share of repositories that the clustering did not attach to any topic. They still get a probability distribution over the topics (the closest ones), so they remain usable.',
  size_median: 'Median number of repositories per topic in the training set.',
  size_max: 'Size of the biggest topic. A topic that swallows a large share of the repositories is a sign of a too coarse setting.',
  word_diversity: 'Share of distinct words among the top words of all topics. 1 means no word is repeated from one topic to another; low values mean overlapping topics.',
  npmi_mean: 'Topic coherence (NPMI, from −1 to 1): do the top words of a topic really appear together in the same READMEs? Higher is better; 0.1 to 0.3 is typical for short technical texts.',
  tag_v_measure: 'Agreement with the GitHub topics (tags) chosen by the authors, which the model never saw. V-measure combines homogeneity (a topic does not mix tags) and completeness (a tag is not scattered over many topics). Indicative: tags are sparse and noisy.',
  top_prob_median: 'Median probability of the main topic of a repository. Low values mean most repositories are spread over several topics.',
  entropy_median: 'Median entropy of the topic distribution of a repository (0 = one topic, higher = spread out). The maximum possible value is the logarithm of the number of topics.',
  topics_above_5pct_median: 'Median number of topics that get more than 5 % of the probability of a repository: how many themes a typical repository touches.',
  cos_members: 'Median cosine similarity between a repository and the centre of its topic (members) or of its closest topic (outliers). Higher means the topics describe their repositories well.',
  holdout_agreement: 'On repositories kept aside during training (never seen), share for which the model’s own prediction and the centroid-based assignment used in production pick the same topic. It checks that production behaves like the trained model.',
  holdout_outliers: 'Outlier rate on the repositories kept aside; it should be close to the training outlier rate.',
  fit_s: 'Duration of the BERTopic fit (UMAP, clustering, c-TF-IDF) on the server.',
  peak_rss_mb: 'Peak memory of the training process. Use it to size the container limit.',
  total_s: 'Total duration of the training job, including reading the data.',
};

export const TOPIC_PARAM_GROUPS: { title: string; hint: string; keys: string[] }[] = [
  { title: 'Granularity', hint: 'The three main knobs: how many topics and how fine.', keys: ['min_cluster_size', 'min_samples', 'umap_neighbors', 'cluster_selection', 'umap_dims'] },
  { title: 'Data', hint: 'Which repositories are used and how their text is prepared.', keys: ['sample_size', 'holdout_frac', 'readme_chars', 'min_text_chars', 'seed'] },
  { title: 'Topic words', hint: 'Vocabulary used to name the topics (does not change the grouping).', keys: ['top_words', 'ngram_max', 'min_df', 'max_df', 'max_features'] },
  { title: 'Distribution', hint: 'How sharp the topic distribution of a repository is.', keys: ['temperature'] },
  { title: 'After training', hint: 'Extra checks run once the model is trained.', keys: ['evaluate_holdout', 'auto_evaluate'] },
];

export const EVAL_METHODS: Record<string, string> = { model: 'This version', knn_baseline: 'kNN baseline (embeddings only)', popularity_baseline: 'Popularity baseline (stars)' };
