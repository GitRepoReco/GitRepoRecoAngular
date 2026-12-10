import { Component, HostListener, computed, effect, inject, input, output, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Repository } from './models';
import { RepoService } from './repo.service';
import { renderReadme } from './readme-render';

type ReadmeState = { kind: 'loading' } | { kind: 'none' } | { kind: 'error' } | { kind: 'ok'; html: SafeHtml; truncated: boolean };

// Detail window of a repository: summary, rendered README (loaded from the API), and a button to open the repository on GitHub.
@Component({
  selector: 'repo-detail',
  template: `
    @let r = repo();
    <div class="backdrop" (click)="closed.emit()">
      <div class="modal" role="dialog" aria-modal="true" [attr.aria-label]="r.full_name" (click)="$event.stopPropagation()">
        <div class="hero" [style.background]="'linear-gradient(135deg,' + (r.language_color ?? '#667') + ',#0b0d12)'">
          <button class="close" (click)="closed.emit()" aria-label="Close">✕</button>
          @if (r.owner_avatar_url) { <img class="hero-avatar" [src]="r.owner_avatar_url" [alt]="r.owner_login" referrerpolicy="no-referrer"> }
          <h2>{{ r.full_name }}</h2>
        </div>
        <div class="content">
          @if (r.description) { <p>{{ r.description }}</p> }
          <div class="stats">
            <span>⭐ {{ r.stars }}</span><span>🍴 {{ r.forks }}</span>
            @if (r.total_watchers != null) { <span>👀 {{ r.total_watchers }}</span> }
            @if (r.total_issues_open != null) { <span>🐛 {{ r.total_issues_open }} issues</span> }
            @if (r.total_prs_open != null) { <span>🔀 {{ r.total_prs_open }} PR</span> }
            @if (r.total_releases != null) { <span>📦 {{ r.total_releases }} releases</span> }
          </div>
          @if (r.topics.length) { <div class="tags">@for (t of r.topics; track t) { <span>#{{ t }}</span> }</div> }
          @if (langs().length) { <div class="langs">@for (l of langs(); track l[0]) { <small>{{ l[0] }}@if (l[1] !== null) { {{ l[1] }}% }</small> }</div> }
          @if (r.license_name || r.last_commit_date) { <small class="muted">{{ r.license_name }}@if (r.license_name && r.last_commit_date) { · }@if (r.last_commit_date) { last commit : {{ r.last_commit_date.slice(0, 10) }} }</small> }
          <div class="actions">
            <a class="gh" [href]="r.url" target="_blank" rel="noopener">Open on GitHub →</a>
            <button type="button" class="secondary" (click)="closed.emit()">Close</button>
          </div>
          <section class="readme-wrap" aria-label="README">
            <h3>README</h3>
            @switch (readme().kind) {
              @case ('loading') { <p class="muted" role="status">Loading README…</p> }
              @case ('none') { <p class="muted">No README collected for this repository.</p> }
              @case ('error') { <p class="muted warn">The README could not be loaded. <button type="button" class="link" (click)="reload()">Retry</button></p> }
              @case ('ok') {
                <article class="readme" [innerHTML]="html()"></article>
                @if (truncated()) { <p class="muted">The README is very long: only the beginning is shown. <a class="inline" [href]="r.url" target="_blank" rel="noopener">Read the rest on GitHub</a></p> }
              }
            }
          </section>
        </div>
      </div>
    </div>`,
  styles: `
    .backdrop{position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;z-index:50;padding:1rem}
    .modal{width:min(860px,100%);max-height:92vh;overflow:auto;background:var(--surface);border-radius:14px;box-shadow:var(--shadow);color:var(--text)}
    .hero{height:130px;display:flex;align-items:flex-end;padding:1rem 1.4rem;position:relative;color:#fff}
    .hero h2{margin:0;overflow-wrap:anywhere}
    .hero-avatar{width:64px;height:64px;border-radius:50%;object-fit:cover;border:3px solid rgba(255,255,255,.85);margin-right:.8rem}
    .close{position:absolute;top:10px;right:10px;border:0;background:rgba(0,0,0,.5);color:#fff;border-radius:50%;width:32px;height:32px;cursor:pointer}
    .content{padding:1.2rem 1.4rem;display:grid;gap:.8rem}
    .content p{margin:0}
    .stats,.tags,.langs{display:flex;flex-wrap:wrap;gap:.6rem}.tags span{background:var(--surface2);padding:2px 10px;border-radius:99px;font-size:.8rem}
    .muted,.langs small{color:var(--muted)}.warn{color:#d9822b}
    .actions{display:flex;gap:.6rem;flex-wrap:wrap}
    .gh,a.inline{background:var(--accent);color:#fff;text-decoration:none;padding:.6rem 1rem;border-radius:9px;font-weight:600}
    a.inline{padding:.15rem .5rem;font-weight:500}
    .secondary{background:var(--surface2);color:var(--text);border:1px solid var(--border);border-radius:9px;padding:.6rem 1rem;font:inherit;cursor:pointer}
    .link{background:none;border:0;color:var(--accent);cursor:pointer;font:inherit;text-decoration:underline;padding:0}
    .readme-wrap{border-top:1px solid var(--border);padding-top:.8rem}
    .readme-wrap h3{margin:0 0 .6rem;font-size:.85rem;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
    .readme{background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:1rem 1.2rem;overflow-wrap:anywhere;line-height:1.55;font-size:.92rem}
    .readme ::ng-deep :is(h1,h2,h3,h4){margin:1.1em 0 .5em;line-height:1.25}
    .readme ::ng-deep h1{font-size:1.5rem;border-bottom:1px solid var(--border);padding-bottom:.3em}
    .readme ::ng-deep h2{font-size:1.25rem;border-bottom:1px solid var(--border);padding-bottom:.25em}
    .readme ::ng-deep > :first-child{margin-top:0}
    .readme ::ng-deep p{margin:.6em 0}
    .readme ::ng-deep a{color:var(--accent);background:none;padding:0;font-weight:inherit;text-decoration:underline}
    .readme ::ng-deep img{max-width:100%;height:auto}
    .readme ::ng-deep pre{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:.7rem .9rem;overflow:auto}
    .readme ::ng-deep code{background:var(--surface);border-radius:5px;padding:.1em .35em;font-size:.88em}
    .readme ::ng-deep pre code{background:none;padding:0}
    .readme ::ng-deep blockquote{margin:.6em 0;padding:.1em 1em;border-left:3px solid var(--border);color:var(--muted)}
    .readme ::ng-deep table{border-collapse:collapse;display:block;overflow:auto;max-width:100%}
    .readme ::ng-deep :is(th,td){border:1px solid var(--border);padding:.35rem .6rem}
    .readme ::ng-deep hr{border:0;border-top:1px solid var(--border)}
    .readme ::ng-deep :is(ul,ol){padding-left:1.4em}`,
})
export class RepoDetail {
  private api = inject(RepoService);
  private sanitizer = inject(DomSanitizer);
  repo = input.required<Repository>();
  closed = output<void>();

  readme = signal<ReadmeState>({ kind: 'loading' });
  html = computed(() => { const s = this.readme(); return s.kind === 'ok' ? s.html : ''; });
  truncated = computed(() => { const s = this.readme(); return s.kind === 'ok' && s.truncated; });
  langs = computed<[string, number | null][]>(() => {
    const l = this.repo().languages ?? [];
    return Array.isArray(l) ? l.map(x => [x.name, null] as [string, null]) : Object.entries(l);
  });
  private seq = 0;

  constructor() { effect(() => { this.repo(); this.reload(); }); }

  @HostListener('document:keydown.escape') onEscape() { this.closed.emit(); }

  reload() {
    const fullName = this.repo().full_name;
    const n = ++this.seq;                                              // a slow answer for a previously opened repository is ignored
    this.readme.set({ kind: 'loading' });
    this.api.readme(fullName).subscribe({
      next: res => {
        renderReadme(res.content, fullName).then(
          html => { if (n === this.seq) this.readme.set({ kind: 'ok', html: this.sanitizer.bypassSecurityTrustHtml(html), truncated: res.truncated }); },
          () => { if (n === this.seq) this.readme.set({ kind: 'error' }); });
      },
      error: err => { if (n === this.seq) this.readme.set(err?.status === 404 ? { kind: 'none' } : { kind: 'error' }); },
    });
  }
}
