import { toEnglish } from './i18n-en';
// Message lisible pour une erreur HTTP de l'analyzer (FastAPI : { detail: string | [{ msg }] }).
export function describeError(err: any, fallback = 'Request failed.'): string {
  const status: number | undefined = err?.status;
  if (status === 0 || status === undefined) return 'Analyzer unreachable (network, proxy or CORS).';
  const d = err?.error?.detail;
  const raw = typeof d === 'string' ? d : Array.isArray(d) ? d.map((x: any) => x?.msg).filter(Boolean).join(' · ') : typeof d?.message === 'string' ? d.message : '';
  const detail = toEnglish(raw);
  switch (status) {
    case 401: return detail || 'Invalid login or password.';
    case 403: return detail || 'Not allowed: administrator rights are required.';
    case 409: return detail || 'Conflict: this login already exists, or a job is already running.';
    case 422: return detail || 'Invalid values.';
    case 429: return detail || 'Too many attempts: try again in a few minutes.';
    case 503: return detail || 'The analyzer service is not ready (database or authentication unavailable).';
    default: return detail || `${fallback} (HTTP ${status})`;
  }
}
