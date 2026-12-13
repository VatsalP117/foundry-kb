import DOMPurify from 'dompurify';

/**
 * Sanitize an archived raw HTML article for display inside
 * `<iframe sandbox="" srcDoc=…>`. Defence in depth: the empty sandbox already
 * blocks scripts, forms, popups and same-origin access; DOMPurify additionally
 * strips scripts, event handlers and active/embedding elements, and every
 * remote resource is neutralised so opening a saved article never phones home.
 */
const FORBID_TAGS = ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'base', 'meta', 'link', 'noscript', 'template', 'portal'];

export function sanitizeArticleHtml(html: string, theme: 'dark' | 'light'): string {
  // Chromium checks inline handler attributes against this page's CSP even while
  // parsing into an inert DOMParser document (body/frameset handlers forward to the
  // parsing window). CSP blocks them, but pre-strip so nothing is ever compiled and
  // no violation is reported. DOMPurify below remains the actual sanitizer.
  const preclean = html
    .replace(/<(body|frameset)\b[^>]*>/gi, '<$1>')
    .replace(/(<[a-z][^>]*?)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1');
  const clean = DOMPurify.sanitize(preclean, {
    WHOLE_DOCUMENT: false,
    FORBID_TAGS,
    FORBID_ATTR: ['srcset', 'ping', 'background', 'poster', 'formaction', 'style'],
    ALLOW_DATA_ATTR: false
  });
  // Drop remote image sources (tracking pixels); data: URIs stay.
  const doc = new DOMParser().parseFromString(`<body>${clean}</body>`, 'text/html');
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('data:')) {
      img.removeAttribute('src');
      img.setAttribute('alt', img.getAttribute('alt') || '[remote image blocked]');
    }
  }
  for (const a of Array.from(doc.querySelectorAll('a'))) a.removeAttribute('target');
  const dark = theme === 'dark';
  const css = `
    :root { color-scheme: ${dark ? 'dark' : 'light'}; }
    body { margin: 0; padding: 24px 28px; font: 14px/1.65 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      background: ${dark ? '#0f0f12' : '#ffffff'}; color: ${dark ? '#e4e4e7' : '#141416'}; max-width: 760px; }
    h1,h2,h3,h4 { line-height: 1.3; color: ${dark ? '#f4f4f6' : '#141416'}; }
    a { color: ${dark ? '#ef6f2e' : '#d95a1b'}; }
    pre, code { font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 12px; background: ${dark ? '#15151a' : '#f1efe9'}; }
    pre { padding: 12px; overflow-x: auto; border-radius: 6px; }
    img { max-width: 100%; height: auto; }
    img:not([src]) { display: inline-block; padding: 4px 8px; border: 1px dashed #71717a; color: #71717a; font-size: 11px; }
    blockquote { border-left: 2px solid ${dark ? '#ef6f2e' : '#d95a1b'}; margin-left: 0; padding-left: 12px; color: #a1a1aa; }
    table { border-collapse: collapse; } td, th { border: 1px solid ${dark ? '#232329' : '#e2dfd7'}; padding: 4px 8px; }
  `;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${doc.body.innerHTML}</body></html>`;
}
