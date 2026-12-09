import { toEnglish } from './i18n-en';
import { Component, DestroyRef, OnInit, computed, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AnalyzerService } from './analyzer.service';
import { AuthService } from './auth.service';
import { KnownProfile, ProfileInfo, ProfileRelation, ProfileRequest, Repository } from './models';
import { RepoRow } from './repo-row';
import { RepoService } from './repo.service';
import { PROFILE_LOGIN_KEY, parseGithubLogin } from './github-login';
import { TopicsService } from './topics.service';

const KEY = PROFILE_LOGIN_KEY;
const POLL_MS = 4000;
const POLL_MAX = 150; // ~10 min : au-delà, on arrête de suivre (la demande continue côté collecteur)
const GROUPS: { relation: ProfileRelation; title: string; subtitle: (l: string) => string }[] = [
  { relation: 'starred', title: 'Starred', subtitle: l => `Repositories starred by @${l}` },
  { relation: 'owned', title: 'Own repositories', subtitle: l => `Public, non-fork repositories owned by @${l}` },
  { relation: 'watching', title: 'Watching', subtitle: l => `Repositories @${l} is watching` },
];

type State =
  | 'idle' | 'loading'
  | 'ready'        // profil affiché
  | 'missing'      // inconnu : un admin peut le demander, les autres voient un message
  | 'syncing'      // demande en attente / en cours côté collecteur
  | 'failed'       // la demande a échoué
  | 'unavailable'  // le serveur n'est pas encore prêt pour les profils (base pas à jour)
  | 'error';       // erreur réseau ou autre

// Section "GitHub profile" de la page principale : un nom d'utilisateur ou un lien -> les repos étoilés / possédés / suivis par ce compte.
// Seul un administrateur peut faire synchroniser un nouveau compte (le collecteur les ajoute à la base, l'encodeur les vectorise) ; tout le monde
// peut afficher les profils déjà synchronisés.
@Component({
  selector: 'profile-section',
  imports: [FormsModule, DatePipe, RepoRow],
  template: `
    <section>
      <h2>GitHub profile</h2>
      <p class="sub">Enter a GitHub username or profile link to see the repositories that account stars, owns and watches.</p>
      <form class="box" (submit)="submit($event)">
        <input name="login" type="text" [(ngModel)]="input" placeholder="octocat or https://github.com/octocat" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="GitHub username or link">
        <button type="submit" [disabled]="!input.trim() || state() === 'loading' || state() === 'syncing'">{{ state() === 'loading' ? 'Loading ...' : 'Show profile' }}</button>
      </form>
      @if (known().length) {
        <div class="chips" aria-label="Profiles already available">
          <small>Available:</small>
          @for (p of known(); track p.login) { <button type="button" class="chip" (click)="pick(p.login)" [class.on]="p.login === login()">{{ p.login }}</button> }
        </div>
      }

      @switch (state()) {
        @case ('missing') {
          <div class="note">
            @if (auth.isAdmin()) {
              <p>No data for <b>&#64;{{ login() }}</b> yet. Synchronizing fetches up to 50 of its repositories (starred, own, watched) into the database so they can be used for recommendations.</p>
              <button type="button" class="act" (click)="sync()" [disabled]="busy()">{{ busy() ? 'Sending ...' : 'Synchronize this profile' }}</button>
            } @else if (auth.isLoggedIn()) {
              <p>This section is not available for <b>&#64;{{ login() }}</b>: the profile has not been synchronized yet, and only administrators can add new ones.</p>
            } @else {
              <p>This section is not available for <b>&#64;{{ login() }}</b>: the profile has not been synchronized yet. Administrators can add new profiles after
                <a href="#" (click)="$event.preventDefault(); auth.open('login')">signing in</a>.</p>
            }
          </div>
        }
        @case ('syncing') {
          <div class="note"><p><span class="spin"></span>
            {{ request()?.status === 'running' ? 'Collecting the repositories of' : 'Waiting for the collector to pick up' }} <b>&#64;{{ login() }}</b>… this usually takes under a minute.
            The page updates by itself.</p></div>
        }
        @case ('failed') {
          <div class="note err"><p>The synchronization of <b>&#64;{{ login() }}</b> failed{{ request()?.message ? ': ' + en(request()?.message) : '.' }}</p>
            @if (auth.isAdmin()) { <button type="button" class="act" (click)="sync()" [disabled]="busy()">Try again</button> }
          </div>
        }
        @case ('unavailable') {
          <div class="note err"><p>Profiles are not available yet: the server is still being updated. Please try again later.</p></div>
        }
        @case ('error') {
          <div class="note err"><p>{{ message() }}</p></div>
        }
      }

      @if (state() === 'ready' && info(); as p) {
        <div class="head">
          @if (p.avatar_url) { <img class="avatar" [src]="p.avatar_url" [alt]="p.login" referrerpolicy="no-referrer"> }
          <div class="who">
            <strong>{{ p.display_name || p.login }}</strong>
            <a [href]="p.html_url || 'https://github.com/' + p.login" target="_blank" rel="noopener">&#64;{{ p.login }} on GitHub →</a>
          </div>
          <div class="counts">
            <span><b>{{ p.repos.total }}</b> repositories</span>
            <span>{{ p.repos.starred }} starred</span><span>{{ p.repos.owned }} own</span><span>{{ p.repos.watching }} watched</span>
          </div>
          @if (p.synced_at) { <small class="muted">Synchronized {{ p.synced_at | date: 'yyyy-MM-dd HH:mm' }} (UTC)</small> }
        </div>
        @if (!repos().length) { <p class="empty">No public repository found for this account.</p> }
        @for (g of groups(); track g.relation) {
          <repo-row [title]="g.title" [subtitle]="g.subtitle(p.login)" [repos]="g.repos" (select)="openRepo.emit($event)" />
        }
      }
    </section>`,
  styles: `
    section{margin:2.5rem 0}.sub{color:var(--muted);font-size:.9rem;margin:0 0 .8rem}
    .box{display:flex;gap:.8rem;align-items:stretch;flex-wrap:wrap}
    input{flex:1;min-width:260px;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:.8rem;font:inherit}
    button[type=submit],.act{background:var(--accent);color:#fff;border:0;border-radius:10px;padding:.7rem 1.4rem;font-weight:600;cursor:pointer}
    button:disabled{opacity:.5;cursor:default}
    .chips{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;margin-top:.7rem}.chips small{color:var(--muted)}
    .chip{background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:99px;padding:.2rem .7rem;font-size:.8rem;cursor:pointer}
    .chip:hover,.chip.on{border-color:var(--accent)}
    .note{margin-top:1rem;padding:.8rem 1rem;border:1px solid var(--border);border-radius:10px;background:var(--surface)}
    .note p{margin:0 0 .6rem}.note p:last-child{margin:0}.note.err{border-color:#d9822b}
    .note a{color:var(--accent)}
    .spin{display:inline-block;width:.9em;height:.9em;margin-right:.5em;border:2px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:s 1s linear infinite;vertical-align:-.1em}
    @keyframes s{to{transform:rotate(360deg)}}
    .head{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem 1.2rem;margin-top:1.4rem}
    .avatar{width:56px;height:56px;border-radius:50%;object-fit:cover;border:2px solid var(--border)}
    .who{display:flex;flex-direction:column}.who a{color:var(--accent);font-size:.85rem}
    .counts{display:flex;flex-wrap:wrap;gap:.9rem;color:var(--muted);font-size:.85rem}.counts b{color:var(--text)}
    .muted{color:var(--muted)}.empty{color:var(--muted)}`,
})
export class ProfileSection implements OnInit {
  private api = inject(RepoService);
  private analyzer = inject(AnalyzerService);
  private topics = inject(TopicsService);
  private destroyRef = inject(DestroyRef);
  auth = inject(AuthService);
  // Nom volontairement différent de `select` : c'est aussi un évènement DOM natif (sélection de texte dans le champ) qui remonterait jusqu'à l'hôte.
  openRepo = output<Repository>();

  input = '';
  state = signal<State>('idle');
  en = (t: string | null | undefined) => toEnglish(t);
  message = signal('');
  login = signal('');
  info = signal<ProfileInfo | null>(null);
  repos = signal<Repository[]>([]);
  request = signal<ProfileRequest | null>(null);
  known = signal<KnownProfile[]>([]);
  busy = signal(false);
  // Un repo présent dans plusieurs listes (ex. possédé ET étoilé) apparaît dans chacune.
  groups = computed(() => GROUPS
    .map(g => ({ ...g, repos: this.repos().filter(r => r.relations?.includes(g.relation)) }))
    .filter(g => g.repos.length));
  private run = 0; // invalide les chargements / suivis en cours quand on en lance un autre

  ngOnInit() {
    this.destroyRef.onDestroy(() => this.run++);
    this.analyzer.knownProfiles().subscribe(p => this.known.set(p));
    try {
      const saved = localStorage.getItem(KEY);
      if (saved) { this.input = saved; void this.load(saved); }
    } catch { /* stockage indisponible */ }
  }

  submit(e: Event) {
    e.preventDefault();
    const login = parseGithubLogin(this.input);
    if (!login) { this.fail("That doesn't look like a GitHub username or profile link (letters, digits, '-' and '_', 39 characters max)."); return; }
    void this.load(login);
  }
  pick(login: string) { this.input = login; void this.load(login); }

  private fail(msg: string) { this.state.set('error'); this.message.set(msg); }
  private reset(login: string) {
    this.login.set(login); this.info.set(null); this.repos.set([]); this.request.set(null); this.message.set('');
  }

  // Affiche le profil s'il est synchronisé ; sinon regarde l'état de la demande côté analyzer.
  private async load(login: string) {
    const run = ++this.run;
    this.reset(login); this.state.set('loading');
    try {
      const info = await firstValueFrom(this.api.profile(login));
      const repos = await firstValueFrom(this.api.profileRepos(login));
      if (run !== this.run) return;
      this.info.set(info); this.repos.set(repos); this.state.set('ready');
      if (!this.known().some(k => k.login === login)) this.analyzer.knownProfiles().subscribe(p => this.known.set(p));
      try { localStorage.setItem(KEY, login); } catch { /* ignoré */ }
      this.topics.login.set(login);                 // les recommandations par topics suivent le profil affiché
      return;
    } catch (err) {
      if (run !== this.run) return;
      const status = (err as HttpErrorResponse)?.status;
      if (status === 503) { this.state.set('unavailable'); return; }
      if (status !== 404) { console.error('Profile :', err); this.fail(status === 0 ? 'The API is unreachable. Please try again later.' : `Could not load the profile (HTTP ${status ?? '?'}).`); return; }
    }
    await this.checkRequest(login, run);
  }

  // Pas de profil synchronisé : une demande est-elle en cours, a-t-elle échoué, ou n'y en a-t-il aucune ?
  private async checkRequest(login: string, run: number) {
    try {
      const st = await firstValueFrom(this.analyzer.profileState(login));
      if (run !== this.run) return;
      this.request.set(st.request);
      const status = st.request?.status;
      if (status === 'pending' || status === 'running') { this.state.set('syncing'); void this.poll(login, run); }
      else if (status === 'failed' && !st.profile) this.state.set('failed');
      else if (st.profile) this.fail('This profile exists but its repositories could not be read yet. Please try again in a moment.');
      else this.state.set('missing');
    } catch (err) {
      if (run !== this.run) return;
      const status = (err as HttpErrorResponse)?.status;
      if (status === 404) this.state.set('missing');
      else if (status === 401 || status === 403) this.state.set('missing'); // lecture de l'analyzer protégée : même message que « inconnu »
      else if (status === 409 || status === 503) this.state.set('unavailable');
      else { console.error('Profile (analyzer) :', err); this.fail('The analyzer is unreachable. Please try again later.'); }
    }
  }

  // Admin : crée la demande puis suit son avancement.
  async sync() {
    const login = this.login();
    if (!login || this.busy()) return;
    const run = ++this.run;
    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.analyzer.requestProfile(login));
      if (run !== this.run) return;
      this.request.set(r.request); this.state.set('syncing');
      void this.poll(login, run);
    } catch (err) {
      if (run !== this.run) return;
      const status = (err as HttpErrorResponse)?.status;
      if (status === 401 || status === 403) this.fail('Only administrators can synchronize a new profile. Please sign in with an administrator account.');
      else if (status === 409) this.state.set('unavailable');
      else if (status === 422) this.fail('Invalid GitHub username.');
      else { console.error('POST /profiles :', err); this.fail('Could not send the request (the analyzer is unreachable?).'); }
    } finally { this.busy.set(false); }
  }

  private async poll(login: string, run: number) {
    for (let i = 0; i < POLL_MAX; i++) {
      await new Promise(r => setTimeout(r, POLL_MS));
      if (run !== this.run) return;
      try {
        const st = await firstValueFrom(this.analyzer.profileState(login));
        if (run !== this.run) return;
        this.request.set(st.request);
        const status = st.request?.status;
        if (status === 'done') { await this.load(login); return; }
        if (status === 'failed') { this.state.set('failed'); return; }
      } catch { /* erreur passagère : on réessaie au prochain tour */ }
    }
    if (run === this.run) this.fail('The synchronization is taking longer than expected. It keeps running in the background: show the profile again in a few minutes.');
  }
}
