import { Component, DestroyRef, effect, inject, output, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Repository, TopicsReco } from './models';
import { RepoRow } from './repo-row';
import { TopicsService } from './topics.service';

type State = 'none' | 'loading' | 'ok' | 'pending' | 'unknown' | 'nomodel' | 'error';

// Rangée « Topic modeling » de la page principale : repos conseillés au profil GitHub affiché dans la section « GitHub profile »
// (le dernier consulté), selon ses centres d'intérêt thématiques (BERTopic). Le calcul est fait par le service GitRepoRecoBERTopic
// avec la version de modèle active ; ici on n'affiche que le résultat.
@Component({
  selector: 'topic-recos',
  imports: [RepoRow],
  template: `
    @switch (state()) {
      @case ('ok') {
        @if (reco(); as r) {
          <div class="head">
            <div class="chips" aria-label="Detected interests">
              <small>Your interests:</small>
              @for (i of r.interests; track i.topic_id) {
                <span class="chip" [title]="i.words.join(', ')">{{ i.label }} <b>{{ (i.weight * 100).toFixed(0) }}%</b></span>
              }
            </div>
          </div>
          <repo-row [title]="'Recommended for @' + r.login" [repos]="r.items" (select)="openRepo.emit($event)"
            [subtitle]="'Topic modeling (BERTopic · ' + r.model.name + ') · based on ' + r.profile.n_used + ' of your repositories'" />
          @if ((r.profile.n_excluded_no_readme ?? 0) + (r.profile.n_excluded_off_topic ?? 0) > 0 && !r.profile.fallback) {
            <p class="foot">{{ (r.profile.n_excluded_no_readme ?? 0) + (r.profile.n_excluded_off_topic ?? 0) }} of your repositories were left out because they have no usable README, so they could not give a reliable topic.</p>
          }
          @if (r.profile.fallback) {
            <p class="foot">Few of your repositories have a usable README: the recommendations rely on the most informative ones and may be less precise.</p>
          }
          @if (r.profile.n_pending_embeddings > 0) {
            <p class="foot">{{ r.profile.n_pending_embeddings }} of your repositories are still being analyzed and are not taken into account yet.</p>
          }
        }
      }
      @case ('loading') {
        <section><h2>Topic modeling</h2><p class="sub"><span class="spin"></span>Finding repositories that match the interests of &#64;{{ login() }}…</p></section>
      }
      @case ('pending') {
        <section><h2>Topic modeling</h2><p class="sub">The repositories of <b>&#64;{{ login() }}</b> are still being analyzed. Recommendations will appear here shortly; reload the page in a few minutes.</p></section>
      }
      @case ('nomodel') {
        <section><h2>Topic modeling</h2><p class="sub">Topic-based recommendations will appear here as soon as a model version is put into service.</p></section>
      }
      @case ('error') {
        <section><h2>Topic modeling</h2><p class="sub">Recommendations are temporarily unavailable.</p></section>
      }
      @case ('none') {
        <section><h2>Topic modeling</h2><p class="sub">Enter a GitHub profile in the <i>GitHub profile</i> section below to get repositories that match its interests.</p></section>
      }
    }`,
  styles: `
    section{margin:1.8rem 0}.sub{margin:0;color:var(--muted);font-size:.9rem}
    .head{margin:1.8rem 0 -.8rem}
    .chips{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center}.chips small{color:var(--muted)}
    .chip{background:var(--surface);border:1px solid var(--border);border-radius:99px;padding:.15rem .7rem;font-size:.8rem}
    .chip b{color:var(--accent);margin-left:.25rem}
    .foot{margin:-.6rem 0 0;color:var(--muted);font-size:.8rem}
    .spin{display:inline-block;width:.9em;height:.9em;margin-right:.5em;border:2px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:s 1s linear infinite;vertical-align:-.1em}
    @keyframes s{to{transform:rotate(360deg)}}`,
})
export class TopicRecos {
  private topics = inject(TopicsService);
  private destroyRef = inject(DestroyRef);
  openRepo = output<Repository>();
  // Liste affichée (vide tant qu'il n'y en a pas) : la rangée « For you » de l'accueil en tire une partie
  listed = output<Repository[]>();

  login = this.topics.login;
  state = signal<State>('none');
  reco = signal<TopicsReco | null>(null);
  private run = 0;

  constructor() {
    this.destroyRef.onDestroy(() => this.run++);
    effect(() => {
      const login = this.topics.login();
      untracked(() => void this.load(login));
    });
  }

  private async load(login: string | null) {
    const run = ++this.run;
    this.reco.set(null);
    this.listed.emit([]);
    if (!login) { this.state.set('none'); return; }
    this.state.set('loading');
    try {
      const r = await firstValueFrom(this.topics.recommendations(login));
      if (run !== this.run) return;
      this.reco.set(r);
      this.listed.emit(r.items);
      this.state.set(r.items.length ? 'ok' : 'error');
    } catch (err) {
      if (run !== this.run) return;
      const e = err as HttpErrorResponse;
      const detail = typeof e?.error?.detail === 'string' ? e.error.detail : '';
      if (e?.status === 409) this.state.set('pending');
      else if (e?.status === 404 && (detail.startsWith('Aucune version') || detail.startsWith('No model version'))) this.state.set('nomodel');
      else if (e?.status === 404) this.state.set('none');         // profil pas encore synchronisé : la section « GitHub profile » l'explique
      else { console.error('Topic recommendations :', err); this.state.set('error'); }
    }
  }
}
