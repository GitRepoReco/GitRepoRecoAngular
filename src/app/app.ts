import { Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { forkJoin, catchError, of, filter, map } from 'rxjs';
import { Repository } from './models';
import { RepoService } from './repo.service';
import { RepoRow } from './repo-row';
import { TwinSearch } from './twin-search';
import { Quiz } from './quiz';
import { AuthModal } from './auth-modal';
import { ProfileSection } from './profile-section';
import { TopicRecos } from './topic-recos';
import { AuthService } from './auth.service';

// `topics` : rangée remplie par le composant TopicRecos (recommandations réelles du service de topics) plutôt que par une liste de repos
interface Row { title: string; subtitle: string; repos: Repository[]; topics?: boolean; forYou?: boolean }

const FOR_YOU_SOURCES = ['trends', 'collaborative', 'topics', 'devteam'];
const FOR_YOU_PER_SOURCE = 5;
const FOR_YOU_SIZE = 20;
const FOR_YOU_RESERVE = 5;

@Component({ selector: 'app-root', imports: [RepoRow, TwinSearch, Quiz, AuthModal, ProfileSection, TopicRecos, RouterLink, RouterLinkActive, RouterOutlet], templateUrl: './app.html', styleUrl: './app.scss' })
export class App {
  private api = inject(RepoService);
  private router = inject(Router);
  auth = inject(AuthService);
  // URL courante (null tant que la navigation initiale n'est pas terminée) : la page principale n'est affichée que sur "/".
  private url = toSignal(
    this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd), map((e): string | null => e.urlAfterRedirects)),
    { initialValue: null });
  onHome = computed(() => { const u = this.url(); return u !== null && u.split(/[?#]/)[0] === '/'; });
  theme = signal<'dark' | 'light'>(
    (localStorage.getItem('theme') as 'dark' | 'light') ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  rows = signal<Row[]>([]);
  selected = signal<Repository | null>(null);
  trendError = signal(false);
  teamError = signal(false);

  // « For you » = agrégat de Trends, Collaborative filtering, Recommended for (topics) et By devteam :
  // FOR_YOU_PER_SOURCE repos tirés au hasard dans chaque liste (une seule fois par liste : la rangée ne bouge pas à chaque affichage).
  // Une source qui en a moins (ou absente, par ex. sans profil) est compensée par les réserves des autres, pour viser FOR_YOU_SIZE.
  private pools = signal<Record<string, { picked: Repository[]; reserve: Repository[] }>>({});
  forYou = computed(() => this.mergeForYou(this.pools()));

  setPool(source: string, repos: Repository[]) {
    const shuffled = this.shuffle(repos);
    this.pools.update(p => ({ ...p, [source]: { picked: shuffled.slice(0, FOR_YOU_PER_SOURCE), reserve: shuffled.slice(FOR_YOU_PER_SOURCE, FOR_YOU_PER_SOURCE + FOR_YOU_RESERVE) } }));
  }
  private shuffle<T>(list: T[]): T[] {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  private mergeForYou(pools: Record<string, { picked: Repository[]; reserve: Repository[] }>): Repository[] {
    const out: Repository[] = [], seen = new Set<string>();
    const add = (r: Repository | undefined) => { if (r && !seen.has(r.id) && out.length < FOR_YOU_SIZE) { seen.add(r.id); out.push(r); } };
    const lists = FOR_YOU_SOURCES.map(k => pools[k]).filter(Boolean);
    // à tour de rôle (un de chaque source) pour mélanger les provenances plutôt que de les mettre en blocs
    for (let i = 0; i < FOR_YOU_PER_SOURCE; i++) for (const l of lists) add(l.picked[i]);
    for (let i = 0; out.length < FOR_YOU_SIZE && i < FOR_YOU_RESERVE; i++) for (const l of lists) add(l.reserve[i]);
    return out;
  }

  constructor() {
    this.auth.refreshMe();
    effect(() => { document.documentElement.dataset['theme'] = this.theme(); localStorage.setItem('theme', this.theme()); });
    forkJoin([this.api.trending().pipe(catchError(err => { console.error('API /repositories/top :', err); this.trendError.set(true); return of([] as Repository[]); })), this.api.collaborative(), this.api.devTeam().pipe(catchError(err => { console.error('GitHub devteam :', err); this.teamError.set(true); return of([] as Repository[]); }))]).subscribe(([b, c, e]) => {
      this.setPool('trends', b); this.setPool('collaborative', c); this.setPool('devteam', e);
      this.rows.set([
        { title: 'For you', subtitle: 'A mix of trends, collaborative filtering, topic modeling and the devteam', repos: this.forYou(), forYou: true },
        { title: 'Trends', subtitle: 'Stars, recent activity, and growth', repos: b },
        { title: 'Collaborative filtering', subtitle: 'Liked by developers like you', repos: c },
        { title: 'Topic modeling', subtitle: '', repos: [], topics: true },
        { title: 'By devteam', subtitle: 'Repositories built by the RepoReco team', repos: e },
      ]);
    });
  }
  toggleTheme() { this.theme.update(t => (t === 'dark' ? 'light' : 'dark')); }
  langs(r: Repository): [string, number | null][] {
    const l = r.languages ?? [];
    return Array.isArray(l) ? l.map(x => [x.name, null] as [string, null]) : Object.entries(l);
  }
}
