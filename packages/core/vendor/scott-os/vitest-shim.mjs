/**
 * Just enough of vitest's API, on Node's own test runner, to run the shared
 * ScottHost suite in hosts that test with `node --test` (Agent Factory).
 * Covers only what test/contract-suite.ts uses.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

export { describe, it };

const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function contains(actual, expected) {
  if (expected === null || typeof expected !== 'object') return isDeepStrictEqual(actual, expected);
  if (actual === null || typeof actual !== 'object') return false;
  if (Array.isArray(expected))
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => contains(actual[i], e));
  return Object.keys(expected).every((k) => contains(actual[k], expected[k]));
}

export function expect(actual, message) {
  const m = (text) => (message ? `${message}: ${text}` : text);
  return {
    toBe: (e) => assert.ok(Object.is(actual, e), m(`expected ${JSON.stringify(actual)} to be ${JSON.stringify(e)}`)),
    toEqual: (e) => assert.deepStrictEqual(plain(actual), plain(e), m('values differ')),
    toMatchObject: (e) =>
      assert.ok(contains(plain(actual), plain(e)), m(`expected ${JSON.stringify(actual)} to include ${JSON.stringify(e)}`)),
    toContain: (e) => assert.ok(actual.includes(e), m(`expected ${JSON.stringify(actual)} to contain ${JSON.stringify(e)}`)),
    toHaveLength: (n) => assert.equal(actual.length, n, m(`expected length ${n}`)),
    toMatch: (re) => assert.match(actual, re, m('no match')),
    toBeGreaterThan: (n) => assert.ok(actual > n, m(`expected ${actual} > ${n}`)),
    toBeGreaterThanOrEqual: (n) => assert.ok(actual >= n, m(`expected ${actual} >= ${n}`)),
    toBeLessThanOrEqual: (n) => assert.ok(actual <= n, m(`expected ${actual} <= ${n}`)),
    toBeNull: () => assert.equal(actual, null, m('expected null')),
    rejects: {
      toThrow: async (re) => {
        await assert.rejects(Promise.resolve(actual), re ?? Error, m('expected a refusal'));
      },
    },
  };
}

export const vi = {
  async waitFor(fn, { timeout = 2000, interval = 25 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      try {
        return await fn();
      } catch (e) {
        if (Date.now() > end) throw e;
        await new Promise((r) => setTimeout(r, interval));
      }
    }
  },
};
