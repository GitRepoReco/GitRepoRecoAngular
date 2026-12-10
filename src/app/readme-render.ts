// marked and DOMPurify are loaded on first use: they stay out of the initial bundle.

/** Absolute URL for a link/image written relative to the repository root (README links are relative to the repo on GitHub). */
export function absolutize(url: string, fullName: string, kind: 'link' | 'image'): string {
  const u = url.trim();
  if (!u || /^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('//')) return u;      // already absolute (http:, mailto:, data:…)
  if (u.startsWith('#')) return `https://github.com/${fullName}${u}`;
  const path = u.replace(/^\.?\//, '');
  return kind === 'image' ? `https://raw.githubusercontent.com/${fullName}/HEAD/${path}` : `https://github.com/${fullName}/blob/HEAD/${path}`;
}

/** Markdown → sanitized HTML. DOMPurify removes scripts, event handlers, iframes, javascript: URLs…; links open in a new tab. */
export async function renderReadme(markdown: string, fullName: string): Promise<string> {
  const [{ Marked }, { default: DOMPurify }] = await Promise.all([import('marked'), import('dompurify')]);
  const md = new Marked({ gfm: true, breaks: false });
  const raw = md.parse(markdown, { async: false }) as string;
  const clean = DOMPurify.sanitize(raw, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'button'], FORBID_ATTR: ['style'] });
  const doc = new DOMParser().parseFromString(`<body>${clean}</body>`, 'text/html');
  doc.querySelectorAll('a[href]').forEach(a => {
    a.setAttribute('href', absolutize(a.getAttribute('href') ?? '', fullName, 'link'));
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer nofollow');
  });
  doc.querySelectorAll('img[src]').forEach(i => {
    i.setAttribute('src', absolutize(i.getAttribute('src') ?? '', fullName, 'image'));
    i.setAttribute('loading', 'lazy');
    i.setAttribute('referrerpolicy', 'no-referrer');
    i.removeAttribute('srcset');
  });
  return DOMPurify.sanitize(doc.body.innerHTML, { USE_PROFILES: { html: true }, ADD_ATTR: ['target'], FORBID_ATTR: ['style'] });
}
