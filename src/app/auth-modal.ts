import { Component, HostListener, computed, inject, signal } from '@angular/core';
import { PASSWORD_MAX, PASSWORD_MIN, REGISTER_TOKEN_ADMIN, USERNAME_PATTERN } from './api.config';
import { describeError } from './analyzer-errors';
import { AuthService } from './auth.service';

// Modale de connexion / création de compte sur l'analyzer. Styles : classes "auth-*" dans styles.scss.
@Component({
  selector: 'app-auth-modal',
  template: `
    @if (auth.modalMode(); as mode) {
      <div class="auth-backdrop" (click)="close()">
        <div class="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title" (click)="$event.stopPropagation()">
          <button class="auth-close" type="button" (click)="close()" aria-label="Fermer">✕</button>
          <div class="auth-tabs" role="tablist">
            <button role="tab" [class.active]="mode === 'login'" [attr.aria-selected]="mode === 'login'" (click)="switchTo('login')">Login</button>
            <button role="tab" [class.active]="mode === 'register'" [attr.aria-selected]="mode === 'register'" (click)="switchTo('register')">Create account</button>
          </div>
          <form class="auth-form" (submit)="submit($event)" autocomplete="on" novalidate>
            <h2 id="auth-title">{{ mode === 'login' ? 'Sign in' : 'Create an account' }}</h2>
            <p class="auth-hint">
              {{ mode === 'login'
                ? 'An account is needed to interact with the analyzer (run analyses, create a baseline).'
                : 'The registration token sets the account role (viewer or administrator).' }}
            </p>

            <label>Login
              <input name="username" type="text" autocomplete="username" autocapitalize="off" spellcheck="false" autofocus
                [value]="username()" (input)="username.set($any($event.target).value)" [disabled]="busy()">
            </label>
            <label>Password
              <input name="password" type="password" [attr.autocomplete]="mode === 'login' ? 'current-password' : 'new-password'"
                [value]="password()" (input)="password.set($any($event.target).value)" [disabled]="busy()">
            </label>
            @if (mode === 'register') {
              <label>Registration token
                <input name="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false"
                  [value]="token()" (input)="token.set($any($event.target).value)" [disabled]="busy()">
              </label>
              <small class="auth-rules">Login: 3–32 characters (letters, digits, _ . -) · Password: {{ min }}–{{ max }} characters.</small>
            }

            @if (error(); as e) { <p class="auth-error" role="alert">{{ e }}</p> }
            <button class="ops-btn" type="submit" [disabled]="busy() || !canSubmit()">
              {{ busy() ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account' }}
            </button>
          </form>
        </div>
      </div>
    }`,
})
export class AuthModal {
  auth = inject(AuthService);
  min = PASSWORD_MIN;
  max = PASSWORD_MAX;
  username = signal('');
  password = signal('');
  token = signal('');
  busy = signal(false);
  error = signal<string | null>(null);
  canSubmit = computed(() => this.username().trim() !== '' && this.password() !== '' && (this.auth.modalMode() === 'login' || this.token().trim() !== ''));

  @HostListener('document:keydown.escape') onEscape() { if (this.auth.modalMode() && !this.busy()) this.close(); }

  switchTo(mode: 'login' | 'register') { this.error.set(null); this.auth.open(mode); }
  close() { this.reset(); this.auth.close(); }
  private reset() { this.username.set(''); this.password.set(''); this.token.set(''); this.error.set(null); }

  submit(ev: Event) {
    ev.preventDefault();
    const mode = this.auth.modalMode();
    if (!mode || this.busy()) return;
    const username = this.username().trim(), password = this.password();
    if (mode === 'register') {
      if (!USERNAME_PATTERN.test(username)) return this.error.set('Login must be 3–32 characters: letters, digits, "_", "." or "-".');
      if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return this.error.set(`Password must be ${PASSWORD_MIN}–${PASSWORD_MAX} characters.`);
    }
    this.busy.set(true);
    this.error.set(null);
    const call = mode === 'login' ? this.auth.login(username, password) : this.auth.register(username, password, this.token());
    call.subscribe({
      next: user => {
        this.busy.set(false);
        // Jeton admin accepté par le site mais compte créé « viewer » : l'analyzer n'a pas (encore) le jeton admin configuré.
        if (mode === 'register' && this.token().trim() === REGISTER_TOKEN_ADMIN && user.role !== 'admin') {
          this.error.set('Account created and signed in, but as viewer: the analyzer does not know the admin token yet (REGISTRATION_TOKEN_ADMIN).');
          return;
        }
        this.close();
      },
      error: err => {
        this.busy.set(false);
        // Inscription réussie mais connexion échouée : on bascule sur l'onglet Login pour réessayer.
        this.error.set(describeError(err, mode === 'login' ? 'Sign-in failed' : 'Registration failed'));
        this.password.set('');
      },
    });
  }
}
