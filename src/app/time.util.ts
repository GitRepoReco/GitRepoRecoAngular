// Les horodatages de l'analyzer peuvent arriver sans fuseau (UTC) : sans "Z", new Date() les lirait en heure locale.
export function parseUtc(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
  return isNaN(d.getTime()) ? null : d;
}

// Uptime : nombre de secondes ou texte déjà formaté ("unknown" => null).
export function formatUptime(v: unknown): string | null {
  if (typeof v === 'number' && isFinite(v)) {
    const s = Math.max(0, Math.round(v));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
  }
  return typeof v === 'string' && v && v.toLowerCase() !== 'unknown' ? v : null;
}
