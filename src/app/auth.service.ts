import { HttpClient } from '@angular/common/http';
import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { Observable, catchError, map, of, switchMap, tap, throwError } from 'rxjs';
import { ANALYZER_BASE_URL, REGISTER_TOKEN_ADMIN, REGISTER_TOKENS_VIEWER } from './api.config';
import { AuthUser } from './models';

interface LoginResponse { access_token: string; token_type: string; expires_in?: number; user: AuthUser }
interface Stored { token: string; user: AuthUser; expiresAt: number }

const KEY = 'analyzer_auth_v1';
const DEFAULT_TTL_S = 12 * 3600; // durée du JWT côté analyzer

// Session sur l'analyzer : jeton JWT (Bearer) et utilisateur conservés dans localStorage.
// Le rôle est relu auprès de l'analyzer au démarrage (GET /auth/me) : il peut avoir changé depuis la dernière visite.
@Injectable({ providedIn: 'root' })
export class AuthService {
  // HttpClient récupéré à la demande : l'intercepteur injecte ce service, un `inject(HttpClient)` direct créerait une dépendance circulaire.
  private injector = inject(Injector);
  private get http() { return this.injector.get(HttpClient); }

  private session = signal<Stored | null>(this.read());
  token = computed(() => this.session()?.token ?? null);
  user = computed(() => this.session()?.user ?? null);
  isLoggedIn = computed(() => !!this.session());
  isAdmin = computed(() => this.user()?.role === 'admin');

  // Modale de connexion / création de compte (ouverte depuis l'en-tête ou depuis une page qui exige une connexion)
  modalMode = signal<'login' | 'register' | null>(null);
  sessionExpired = signal(false);

  open(mode: 'login' | 'register' = 'login') { this.modalMode.set(mode); }
  close() { this.modalMode.set(null); }

  login(username: string, password: string): Observable<AuthUser> {
    return this.http.post<LoginResponse>(`${ANALYZER_BASE_URL}/auth/login`, { username, password }).pipe(
      tap(r => {
        const ttl = typeof r.expires_in === 'number' && r.expires_in > 0 ? r.expires_in : DEFAULT_TTL_S;
        this.save({ token: r.access_token, user: r.user, expiresAt: Date.now() + ttl * 1000 });
        this.sessionExpired.set(false);
      }),
      map(r => r.user),
    );
  }

  // Le jeton d'inscription est d'abord contrôlé ici (retour immédiat), puis envoyé à l'analyzer avec login + mot de passe :
  // c'est l'analyzer qui fixe le rôle (jeton admin => administrateur, jeton viewer => viewer).
  register(username: string, password: string, token: string): Observable<AuthUser> {
    const t = token.trim();
    if (t !== REGISTER_TOKEN_ADMIN && !REGISTER_TOKENS_VIEWER.includes(t)) {
      return throwError(() => ({ status: 403, error: { detail: 'Invalid registration token.' } }));
    }
    return this.http.post<AuthUser>(`${ANALYZER_BASE_URL}/auth/register`, { username, password, token: t }).pipe(
      switchMap(() => this.login(username, password)),
    );
  }

  logout(expired = false) {
    this.sessionExpired.set(expired);
    this.session.set(null);
    try { localStorage.removeItem(KEY); } catch { /* ignoré */ }
  }

  // Revalide la session au démarrage : met le rôle à jour ; un 401 est géré par l'intercepteur (déconnexion).
  refreshMe() {
    if (!this.session()) return;
    this.http.get<AuthUser>(`${ANALYZER_BASE_URL}/auth/me`).pipe(catchError(() => of(null))).subscribe(u => {
      const s = this.session();
      if (u && s) this.save({ ...s, user: { id: u.id, username: u.username, role: u.role } });
    });
  }

  private save(s: Stored) {
    this.session.set(s);
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* quota / mode privé */ }
  }

  private read(): Stored | null {
    try {
      const raw = localStorage.getItem(KEY);
      const s = raw ? (JSON.parse(raw) as Stored) : null;
      if (!s?.token || !s.user || !(s.expiresAt > Date.now())) { if (raw) localStorage.removeItem(KEY); return null; }
      return s;
    } catch { return null; }
  }
}
