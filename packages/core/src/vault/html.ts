import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';

/**
 * HTML / URL → clean Markdown. Readability strips nav/ads/boilerplate; Turndown
 * converts the article to Markdown. The untouched original is archived under
 * `raw/` by the ingest pipeline (immutable snapshot).
 */

export interface ExtractedArticle {
  title: string;
  byline: string | null;
  siteName: string | null;
  excerpt: string;
  /** Clean Markdown body. */
  markdown: string;
  /** Plain text (for embedding / FTS). */
  text: string;
  publishedTime: string | null;
  lang: string | null;
  /** True when Readability found an article; false when we fell back to <body>. */
  readable: boolean;
}

let turndown: TurndownService | null = null;

function getTurndown(): TurndownService {
  if (turndown) return turndown;
  turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    linkStyle: 'inlined'
  });
  turndown.remove(['script', 'style', 'noscript', 'iframe', 'object', 'embed', 'form', 'button', 'svg', 'canvas']);
  return turndown;
}

export function htmlToMarkdown(html: string): string {
  return getTurndown()
    .turndown(html)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collapse(text: string): string {
  return text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();
}

type LinkedomDocument = ReturnType<typeof parseHTML>['document'];

function meta(document: LinkedomDocument, ...names: string[]): string | null {
  for (const name of names) {
    const el = document.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
    const content = el?.getAttribute('content')?.trim();
    if (content) return content;
  }
  return null;
}

export function extractArticle(html: string, url?: string): ExtractedArticle {
  const { document } = parseHTML(html);
  const docTitle = document.querySelector('title')?.textContent?.trim() || meta(document, 'og:title') || '';
  const lang = document.documentElement?.getAttribute('lang') ?? null;
  const publishedTime = meta(document, 'article:published_time', 'date', 'pubdate');

  // Readability mutates the document; parse a fresh copy for it.
  const { document: readDoc } = parseHTML(html);
  let article: ReturnType<Readability<string>['parse']> = null;
  try {
    article = new Readability(readDoc as unknown as ConstructorParameters<typeof Readability>[0], { charThreshold: 200 }).parse();
  } catch {
    article = null;
  }

  // Readability still returns tiny pages wholesale (nav included); treat those as non-articles.
  if (article?.content && (article.textContent ?? '').trim().length >= 200) {
    const markdown = htmlToMarkdown(article.content);
    const text = collapse(article.textContent ?? '');
    return {
      title: (article.title ?? '').trim() || docTitle || titleFromUrl(url) || 'Untitled',
      byline: article.byline?.trim() || null,
      siteName: article.siteName?.trim() || meta(document, 'og:site_name'),
      excerpt: (article.excerpt ?? '').trim() || text.slice(0, 280),
      markdown,
      text,
      publishedTime: article.publishedTime ?? publishedTime,
      lang: article.lang ?? lang,
      readable: true
    };
  }

  // Fallback: strip chrome elements and convert <body>.
  for (const sel of ['script', 'style', 'noscript', 'nav', 'header', 'footer', 'aside', 'form', 'iframe']) {
    for (const el of [...document.querySelectorAll(sel)]) el.remove();
  }
  const bodyHtml = document.body?.innerHTML ?? html;
  const markdown = htmlToMarkdown(bodyHtml);
  const text = collapse(document.body?.textContent ?? '');
  return {
    title: docTitle || document.querySelector('h1')?.textContent?.trim() || titleFromUrl(url) || 'Untitled',
    byline: meta(document, 'author'),
    siteName: meta(document, 'og:site_name'),
    excerpt: meta(document, 'description', 'og:description') ?? text.slice(0, 280),
    markdown,
    text,
    publishedTime,
    lang,
    readable: false
  };
}

function titleFromUrl(url?: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last).replace(/[-_]+/g, ' ').replace(/\.\w+$/, '') : u.hostname;
  } catch {
    return null;
  }
}

export interface FetchedPage {
  html: string;
  finalUrl: string;
  contentType: string;
}

/** Fetch a web page (http/https only) with a timeout and size cap. */
export async function fetchPage(
  url: string,
  options: { timeoutMs?: number; maxBytes?: number; fetch?: typeof fetch } = {}
): Promise<FetchedPage> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`unsupported URL scheme: ${parsed.protocol}`);
  const doFetch = options.fetch ?? fetch;
  const res = await doFetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    headers: { 'User-Agent': 'FoundryKB/0.1 (+local knowledge base)', Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' }
  });
  if (!res.ok) throw new Error(`fetch ${url} failed: HTTP ${res.status}`);
  const contentType = res.headers.get('content-type') ?? '';
  const buf = Buffer.from(await res.arrayBuffer());
  const max = options.maxBytes ?? 10 * 1024 * 1024;
  if (buf.byteLength > max) throw new Error(`page too large (${buf.byteLength} bytes)`);
  return { html: buf.toString('utf8'), finalUrl: res.url || url, contentType };
}

/** Derive a title from free text (first Markdown heading or first line). */
export function titleFromText(text: string, maxLength = 90): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const heading = lines.find((l) => /^#{1,3}\s+/.test(l));
  const first = (heading ?? lines[0] ?? 'Untitled note').replace(/^#{1,6}\s+/, '').replace(/[*_`]/g, '');
  return first.length > maxLength ? `${first.slice(0, maxLength - 1).trimEnd()}…` : first;
}
