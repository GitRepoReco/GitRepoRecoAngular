import { toEnglish } from './i18n-en';
// Message lisible pour une erreur HTTP du service de topics (FastAPI : { detail: string | object | [{ msg }] }).
export function describeTopicsError(err: any, fallback = 'Request failed.'): string {
  const status: number | undefined = err?.status;
  if (status === 0 || status === undefined) return 'Topics service unreachable (network, proxy or CORS).';
  const d = err?.error?.detail;
  const rawDetail = typeof d === 'string' ? d
    : Array.isArray(d) ? d.map((x: any) => (x?.loc ? `${(x.loc as any[]).slice(-1)[0]}: ` : '') + (x?.msg ?? '')).filter(Boolean).join(' · ')
    : typeof d?.message === 'string' ? d.message : '';
  const detail = toEnglish(rawDetail);
  switch (status) {
    case 401: return detail || 'Please sign in.';
    case 403: return detail || 'Not allowed: administrator rights are required.';
    case 404: return detail || 'Not found.';
    case 409: return detail || 'Conflict with the current state.';
    case 422: return detail || 'Invalid values.';
    case 503: return detail || 'The topics service is not ready (database or authentication unavailable).';
    default: return detail || `${fallback} (HTTP ${status})`;
  }
}
