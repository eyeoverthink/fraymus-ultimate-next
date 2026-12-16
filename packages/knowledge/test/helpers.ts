// Shared test helpers (not a test file itself).

import type { Embedder } from '../src/retrieval.ts';

/** A deterministic stand-in for an embedding model: hashed bag of words, 256 dimensions. */
export const hashEmbedder: Embedder = async (_model, inputs) =>
  inputs.map((text) => {
    const v = new Array(256).fill(0);
    const body = text.replace(/^search_(document|query): /, '');
    for (const w of body.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 2166136261;
      for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619) >>> 0;
      v[h % 256] += 1;
    }
    return v;
  });
