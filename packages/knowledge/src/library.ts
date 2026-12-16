// Answer from the offline library (Kiwix) when document search has nothing.
//
// A port of LibrarySearchService. kiwix-serve already holds the books with a full-text index that
// answers in well under a second, so when the knowledge base is empty, switched off or too slow,
// this asks it, reads the best page's opening and hands it to the pipeline as an ordinary
// retrieved chunk, cited like any other source. Only GET requests, only to the library's own
// address. A page is used only when its title shares a content word with the question.
//
// Unlike the original, the library's address is given to it (the core reads it from the installed
// Kiwix app), and its fetch is the caller's, so the core can hold it to the local network.

import { contentWords, decodeEntities, openingText, pickBest, wantsLibraryLookup } from './library_text.ts';
import { normName } from './places.ts';
import type { RetrievedChunk } from './types.ts';

const TIMEOUT_MS = 10_000;
const CATALOG_TTL_MS = 10 * 60_000;
const PAGE_CHARS = 2500;
const SAFE_SEGMENT = /^[^/\\]+$/;

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

export type Book = { content: string; title: string; language: string; fullText: boolean; updated: string };
export type Hit = { book: string; title: string; key: string };

export type LibraryOptions = {
  fetch: FetchLike;
  /** The library's base address, e.g. http://kiwix:8080, or null while it isn't installed. */
  baseUrl: () => Promise<string | null> | string | null;
  log?: (msg: string) => void;
  now?: () => number;
};

export class LibrarySearch {
  private fetchImpl: FetchLike;
  private resolveBase: LibraryOptions['baseUrl'];
  private log: (msg: string) => void;
  private now: () => number;
  private catalog: Book[] | null = null;
  private catalogAt = 0;

  constructor(opts: LibraryOptions) {
    this.fetchImpl = opts.fetch;
    this.resolveBase = opts.baseUrl;
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
  }

  private async get(path: string): Promise<string> {
    const base = ((await this.resolveBase()) || '').replace(/\/$/, '');
    if (!base) throw new Error('the library (Kiwix) is not running');
    const res = await this.fetchImpl(`${base}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await res.text();
    if (!res.ok) throw new Error(`library answered ${res.status}`);
    return body;
  }

  async books(): Promise<Book[]> {
    if (this.catalog && this.now() - this.catalogAt < CATALOG_TTL_MS) return this.catalog;
    const body = await this.get('/catalog/v2/entries?count=500');
    const tag = (e: string, t: string) => (e.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1] || '';
    this.catalog = body
      .split('<entry>')
      .slice(1)
      .map((e) => ({
        content: (e.match(/href="\/content\/([^"/]+)"/) || [])[1] || '',
        title: decodeEntities(tag(e, 'title')),
        language: tag(e, 'language'),
        fullText: /_ftindex:yes/.test(tag(e, 'tags')),
        updated: tag(e, 'updated'),
      }))
      .filter((b) => b.content && SAFE_SEGMENT.test(b.content));
    this.catalogAt = this.now();
    return this.catalog;
  }

  /** Full-text search over every indexed book in the library's main language (kiwix-serve refuses mixed languages). */
  async search(question: string, n = 5): Promise<Hit[]> {
    const words = contentWords(question);
    if (!words.length) return [];
    const indexed = (await this.books()).filter((b) => b.fullText);
    if (!indexed.length) return [];
    const count: Record<string, number> = {};
    for (const b of indexed) count[b.language] = (count[b.language] || 0) + 1;
    const lang = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
    const books = indexed.filter((b) => b.language === lang).map((b) => b.content);
    const body = await this.get(
      `/search?${books.map((c) => `books.name=${encodeURIComponent(c)}`).join('&')}&pattern=${encodeURIComponent(words.join(' '))}&pageLength=${n}&format=xml`,
    );
    return [...body.matchAll(/<item>\s*<title>([^<]*)<\/title>\s*<link>([^<]*)<\/link>/g)]
      .map((m) => {
        const p = decodeEntities(m[2]).match(/^\/content\/([^/]+)\/(.+)$/);
        return p && books.includes(p[1]) ? { book: p[1], title: decodeEntities(m[1]).trim(), key: decodeURIComponent(p[2]) } : null;
      })
      .filter((h): h is Hit => !!h);
  }

  /** A place's coordinates from its encyclopedia article (<span class="geo">lat; lon</span>), or null. */
  async coords(name: string): Promise<{ title: string; lat: number; lon: number; book: string } | null> {
    try {
      const wanted = normName(name);
      if (!wanted) return null;
      const wiki = (await this.books())
        .filter((b) => /wikipedia/i.test(b.content) && b.fullText)
        .sort((a, b) => b.updated.localeCompare(a.updated))[0];
      if (!wiki) return null;
      const body = await this.get(`/suggest?content=${encodeURIComponent(wiki.content)}&term=${encodeURIComponent(name)}&count=10`);
      let list: { kind?: string; path?: string; value?: string }[] = [];
      try {
        list = JSON.parse(body);
      } catch {
        return null;
      }
      const hit = list.find((x) => x.kind === 'path' && x.path && normName(decodeEntities(x.value || '')) === wanted);
      if (!hit?.path) return null;
      const segs = hit.path.split('/');
      if (segs.some((s) => s === '.' || s === '..')) return null;
      const html = await this.get(`/content/${wiki.content}/${segs.map(encodeURIComponent).join('/')}`);
      const m = html.match(/<span class="geo"[^>]*>\s*(-?\d+(?:\.\d+)?)\s*;\s*(-?\d+(?:\.\d+)?)\s*<\/span>/);
      return m ? { title: decodeEntities(hit.value || name), lat: Number(m[1]), lon: Number(m[2]), book: wiki.title } : null;
    } catch (error) {
      this.log(`[Library] no coordinates for "${name}": ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  /** The best page for a question as a retrieved chunk, or null. */
  async ground(question: string): Promise<RetrievedChunk | null> {
    try {
      if (!wantsLibraryLookup(question)) return null;
      const words = contentWords(question);
      const best = pickBest(await this.search(question, 5), words);
      if (!best) return null;
      const segs = best.h.key.split('/');
      if (segs.some((s, i) => s === '.' || s === '..' || (!s && i !== segs.length - 1))) return null;
      const html = await this.get(`/content/${best.h.book}/${segs.map(encodeURIComponent).join('/')}`);
      let text = openingText(html);
      if (text.length < 80) return null;
      if (text.length > PAGE_CHARS) text = text.slice(0, text.lastIndexOf('. ', PAGE_CHARS) + 1 || PAGE_CHARS);
      const book = (await this.books()).find((b) => b.content === best.h.book);
      return {
        text,
        score: Math.min(0.9, 0.5 + 0.1 * best.o),
        metadata: {
          article_title: best.h.title,
          archive_title: `${best.h.title} — ${book?.title || best.h.book}`,
          source: `/content/${best.h.book}/${best.h.key}`,
          origin: 'library',
        },
      };
    } catch (error) {
      this.log(`[Library] no library answer: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }
}
