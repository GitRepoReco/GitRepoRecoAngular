import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { ANALYZER_BASE_URL } from './api.config';
import { AuthService } from './auth.service';

// Ajoute `Authorization: Bearer …` aux seules requêtes vers l'analyzer (jamais vers l'API principale ni GitHub).
// Un 401 alors qu'on était connecté = jeton expiré ou révoqué : on déconnecte (hors /auth/login et /auth/register, où 401 = mauvais identifiants).
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith(ANALYZER_BASE_URL)) return next(req);
  const auth = inject(AuthService);
  const token = auth.token();
  const authed = token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;
  const isCredentialCall = /\/auth\/(login|register)$/.test(req.url);
  return next(authed).pipe(
    catchError((err: unknown) => {
      if (token && !isCredentialCall && err instanceof HttpErrorResponse && err.status === 401) auth.logout(true);
      return throwError(() => err);
    }),
  );
};
