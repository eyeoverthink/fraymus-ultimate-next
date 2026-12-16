// Vector stores and the embedder.
//
// SqliteVectorStore is the default: built-in node:sqlite, vectors as Float32 blobs, exact cosine
// over every candidate. It needs no Qdrant container and suits a library of up to a few hundred
// thousand chunks. QdrantVectorStore talks to a Qdrant the owner already runs (the original's
// store) for anything bigger. Both are held to the same interface, so search results are the same.
//
// ollamaEmbedder posts to Ollama's /api/embed with whatever fetch it is given; the core passes the
// gateway's safeFetch held to the local network, so a mistyped address can't reach the internet.

import { DatabaseSync } from 'node:sqlite';
import { cosine, type StoredPoint, type VectorHit, type VectorQuery, type VectorStore } from './retrieval.ts';
import type { Embedder } from './retrieval.ts';

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export class SqliteVectorStore implements VectorStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        collection TEXT,
        source TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        vector BLOB NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chunks_collection ON chunks (collection);
      CREATE INDEX IF NOT EXISTS chunks_source ON chunks (source);`);
  }

  async upsert(points: StoredPoint[]): Promise<void> {
    const put = this.db.prepare(
      'INSERT OR REPLACE INTO chunks (id, collection, source, active, vector, payload) VALUES (?, ?, ?, ?, ?, ?)',
    );
    this.db.exec('BEGIN');
    try {
      for (const p of points) {
        const vec = new Uint8Array(new Float32Array(p.vector).buffer);
        put.run(
          p.id,
          typeof p.payload.collection === 'string' ? p.payload.collection : null,
          typeof p.payload.source === 'string' ? p.payload.source : null,
          p.payload.active === false ? 0 : 1,
          vec,
          JSON.stringify(p.payload),
        );
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async search(q: VectorQuery): Promise<VectorHit[]> {
    const rows = (q.collection === undefined
      ? this.db.prepare('SELECT vector, payload FROM chunks WHERE active = 1').all()
      : this.db.prepare('SELECT vector, payload FROM chunks WHERE active = 1 AND collection = ?').all(q.collection)) as Array<{
      vector: Uint8Array;
      payload: string;
    }>;
    const hits: Array<{ score: number; payload: string }> = [];
    for (const r of rows) {
      const v = new Float32Array(r.vector.buffer, r.vector.byteOffset, r.vector.byteLength / 4);
      const score = cosine(q.vector, v);
      if (score >= q.scoreThreshold) hits.push({ score, payload: r.payload });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, q.limit).map((h) => ({ score: h.score, payload: JSON.parse(h.payload) }));
  }

  async count(collection?: string): Promise<number> {
    const row = (collection === undefined
      ? this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get()
      : this.db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE collection = ?').get(collection)) as { n: number };
    return Number(row.n);
  }

  async deleteCollection(collection: string): Promise<number> {
    return Number(this.db.prepare('DELETE FROM chunks WHERE collection = ?').run(collection).changes);
  }

  async deleteSource(source: string): Promise<number> {
    return Number(this.db.prepare('DELETE FROM chunks WHERE source = ?').run(source).changes);
  }

  /** Every stored source with its chunk count and whether it is switched on. */
  sources(): Array<{ source: string; collection: string | null; chunks: number; active: boolean }> {
    const rows = this.db
      .prepare('SELECT source, collection, COUNT(*) AS n, MAX(active) AS active FROM chunks GROUP BY source, collection ORDER BY source')
      .all() as Array<{ source: string; collection: string | null; n: number; active: number }>;
    return rows.map((r) => ({ source: r.source, collection: r.collection, chunks: Number(r.n), active: r.active === 1 }));
  }

  setSourceActive(source: string, active: boolean): number {
    const changed = Number(this.db.prepare('UPDATE chunks SET active = ? WHERE source = ?').run(active ? 1 : 0, source).changes);
    const rows = this.db.prepare('SELECT id, payload FROM chunks WHERE source = ?').all(source) as Array<{ id: string; payload: string }>;
    const put = this.db.prepare('UPDATE chunks SET payload = ? WHERE id = ?');
    for (const r of rows) put.run(JSON.stringify({ ...JSON.parse(r.payload), active }), r.id);
    return changed;
  }

  close(): void {
    this.db.close();
  }
}

/** Qdrant over its REST API: one collection, payload tags for "collections", as the original did. */
export class QdrantVectorStore implements VectorStore {
  private base: string;
  private name: string;
  private fetch: FetchLike;
  private ready: Promise<void> | null = null;
  private dims: number;

  constructor(opts: { url: string; collection?: string; fetch: FetchLike; dimensions?: number }) {
    this.base = opts.url.replace(/\/$/, '');
    this.name = opts.collection ?? 'nomad_knowledge_base';
    this.fetch = opts.fetch;
    this.dims = opts.dimensions ?? 768;
  }

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    const res = await this.fetch(`${this.base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Qdrant answered ${res.status} to ${method} ${path}`);
    return text ? JSON.parse(text) : null;
  }

  private ensure(): Promise<void> {
    this.ready ??= (async () => {
      const list = await this.call('GET', '/collections');
      const names = (list?.result?.collections ?? []).map((c: { name: string }) => c.name);
      if (!names.includes(this.name)) {
        await this.call('PUT', `/collections/${encodeURIComponent(this.name)}`, {
          vectors: { size: this.dims, distance: 'Cosine' },
        });
      }
      for (const field of ['collection', 'source']) {
        await this.call('PUT', `/collections/${encodeURIComponent(this.name)}/index`, { field_name: field, field_schema: 'keyword' });
      }
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }

  private path(suffix: string): string {
    return `/collections/${encodeURIComponent(this.name)}${suffix}`;
  }

  async upsert(points: StoredPoint[]): Promise<void> {
    await this.ensure();
    await this.call('PUT', this.path('/points?wait=true'), { points });
  }

  async search(q: VectorQuery): Promise<VectorHit[]> {
    await this.ensure();
    const out = await this.call('POST', this.path('/points/search'), {
      vector: q.vector,
      limit: q.limit,
      score_threshold: q.scoreThreshold,
      with_payload: true,
      filter: {
        must_not: [{ key: 'active', match: { value: false } }],
        ...(q.collection !== undefined ? { must: [{ key: 'collection', match: { value: q.collection } }] } : {}),
      },
    });
    return (out?.result ?? []).map((r: { score: number; payload?: Record<string, any> }) => ({ score: r.score, payload: r.payload ?? {} }));
  }

  async count(collection?: string): Promise<number> {
    await this.ensure();
    const out = await this.call('POST', this.path('/points/count'), {
      exact: true,
      ...(collection !== undefined ? { filter: { must: [{ key: 'collection', match: { value: collection } }] } } : {}),
    });
    return Number(out?.result?.count ?? 0);
  }

  private async deleteWhere(key: string, value: string): Promise<number> {
    const filter = { must: [{ key, match: { value } }] };
    const before = Number((await this.call('POST', this.path('/points/count'), { exact: true, filter }))?.result?.count ?? 0);
    await this.call('POST', this.path('/points/delete?wait=true'), { filter });
    return before;
  }

  async deleteCollection(collection: string): Promise<number> {
    await this.ensure();
    return this.deleteWhere('collection', collection);
  }

  async deleteSource(source: string): Promise<number> {
    await this.ensure();
    return this.deleteWhere('source', source);
  }
}

/** An embedder that calls Ollama's /api/embed. */
export function ollamaEmbedder(baseUrl: string, fetchImpl: FetchLike, timeoutMs = 120_000): Embedder {
  const base = baseUrl.replace(/\/$/, '');
  return async (model, inputs) => {
    const res = await fetchImpl(`${base}/api/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: inputs }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Ollama answered ${res.status} to an embedding request`);
    const json = JSON.parse(text) as { embeddings?: number[][] };
    if (!Array.isArray(json.embeddings) || json.embeddings.length !== inputs.length) {
      throw new Error('Ollama returned the wrong number of embeddings');
    }
    return json.embeddings;
  };
}
