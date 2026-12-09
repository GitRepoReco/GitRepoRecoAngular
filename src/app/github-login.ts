// Nom d'utilisateur GitHub à partir d'un nom, d'un @nom ou d'un lien de profil (https://github.com/nom, avec ou sans chemin / paramètres).
// Mêmes règles que l'analyzer (parse_login) et que la contrainte du schéma `profiles` : minuscules, 1 à 39 caractères [a-z0-9_-], sans tiret initial.
// Retourne null si le texte n'est ni l'un ni l'autre (le serveur revérifie de toute façon).
const LOGIN = /^[a-z0-9][a-z0-9_-]{0,38}$/;
const URL_RE = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)/i;

export function parseGithubLogin(text: string): string | null {
  let v = (text ?? '').trim();
  const m = URL_RE.exec(v);
  if (m) v = m[1];
  else if (v.includes('/') || /^https?:/i.test(v)) return null;
  v = v.replace(/^@+/, '').trim().toLowerCase();
  return LOGIN.test(v) ? v : null;
}

// Dernier profil GitHub consulté (partagé entre la section « GitHub profile » et les recommandations par topics).
export const PROFILE_LOGIN_KEY = 'profile_login_v1';
