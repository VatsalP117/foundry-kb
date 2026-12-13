import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractArticle, fetchPage, htmlToMarkdown, titleFromText } from '../src/index.js';

const fixture = readFileSync(new URL('../fixtures/sample-article.html', import.meta.url), 'utf8');

describe('HTML extraction', () => {
  it('extracts the article as clean Markdown and drops chrome, ads and scripts', () => {
    const a = extractArticle(fixture, 'https://storage.example.com/posts/bloom-lsm');
    expect(a.readable).toBe(true);
    expect(a.title).toContain('Bloom Filters and LSM-Tree Read Amplification');
    expect(a.markdown).toContain('## How Bloom filters help');
    expect(a.markdown).toContain('false negatives are impossible');
    for (const junk of ['Subscribe', 'Sponsored', 'All rights reserved', 'tracker', 'evil.example.com', 'alert(']) {
      expect(a.markdown).not.toContain(junk);
    }
    expect(a.siteName).toBe('Storage Notes');
  });

  it('falls back to <body> for short non-article pages', () => {
    const a = extractArticle('<html><head><title>Tiny</title></head><body><nav>menu</nav><p>Just one line.</p></body></html>');
    expect(a.title).toBe('Tiny');
    expect(a.markdown).toContain('Just one line.');
    expect(a.markdown).not.toContain('menu');
  });

  it('converts HTML to Markdown with fenced code and dash bullets', () => {
    expect(htmlToMarkdown('<ul><li>a</li></ul><pre><code>x = 1</code></pre>')).toBe('-   a\n\n```\nx = 1\n```');
  });

  it('derives titles from text', () => {
    expect(titleFromText('\n\n# My *Heading*\nbody')).toBe('My Heading');
    expect(titleFromText('first line here\nsecond')).toBe('first line here');
  });

  it('fetchPage rejects non-http schemes and HTTP errors', async () => {
    await expect(fetchPage('file:///etc/passwd')).rejects.toThrow(/scheme/);
    const fakeFetch = (async () => new Response('nope', { status: 503 })) as typeof fetch;
    await expect(fetchPage('https://x.example.com', { fetch: fakeFetch })).rejects.toThrow(/503/);
  });
});
