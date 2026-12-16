// The library fallback and the place lookup, against a fake kiwix-serve and a PMTiles file built
// in the test.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { LibrarySearch } from '../src/library.ts';
import { PlaceLookup } from '../src/place-lookup.ts';
import { lonLatToTile, zxyToTileId } from '../src/pmtiles.ts';

const CATALOG = `<feed>
<entry><title>Wikipedia (English)</title><language>eng</language><tags>_ftindex:yes;wikipedia</tags><updated>2025-01-01</updated>
<link type="text/html" href="/content/wikipedia_en_all_maxi_2025-01"/></entry>
<entry><title>WikiMed</title><language>eng</language><tags>_ftindex:yes</tags><updated>2024-06-01</updated>
<link type="text/html" href="/content/wikimed_en"/></entry>
<entry><title>Unindexed</title><language>eng</language><tags>_ftindex:no</tags><updated>2024-01-01</updated>
<link type="text/html" href="/content/plain_en"/></entry>
<entry><title>Bad</title><language>eng</language><tags>_ftindex:yes</tags><link href="/content/../etc"/></entry>
</feed>`;

const PAGE = `<html><body><p>short</p>
<p>Water purification is the process of removing undesirable chemicals, biological contaminants and suspended solids from water.</p>
<p>Boiling water for one minute kills most pathogens; at high altitude boil for three minutes.</p>
<h2>History</h2><p>Not part of the opening at all, because it comes after the first heading.</p></body></html>`;

function fakeKiwix() {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const u = new URL(url);
    if (u.pathname === '/catalog/v2/entries') return new Response(CATALOG);
    if (u.pathname === '/search') {
      return new Response(`<rss><channel>
        <item><title>Poetry of rivers</title><link>/content/wikipedia_en_all_maxi_2025-01/A/Poetry</link></item>
        <item><title>Water purification</title><link>/content/wikipedia_en_all_maxi_2025-01/A/Water_purification</link></item>
        <item><title>Elsewhere</title><link>/content/someone_elses_book/A/X</link></item>
      </channel></rss>`);
    }
    if (u.pathname === '/suggest') {
      return new Response(JSON.stringify([{ kind: 'path', value: 'Leith', path: 'A/Leith' }, { kind: 'pattern', value: 'containing leith' }]));
    }
    if (u.pathname === '/content/wikipedia_en_all_maxi_2025-01/A/Water_purification') return new Response(PAGE);
    if (u.pathname === '/content/wikipedia_en_all_maxi_2025-01/A/Leith') {
      return new Response('<p>Leith is a port.</p><span class="geo">55.9755; -3.1665</span>');
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch, asked };
}

test('the library finds the page whose title fits, reads its opening and cites it', async () => {
  const k = fakeKiwix();
  const lib = new LibrarySearch({ fetch: k.fetch, baseUrl: () => 'http://kiwix:8080/' });
  const books = await lib.books();
  assert.deepEqual(books.map((b) => b.content), ['wikipedia_en_all_maxi_2025-01', 'wikimed_en', 'plain_en']);

  const page = await lib.ground('How do I purify water?');
  assert.ok(page);
  assert.equal(page.metadata?.article_title, 'Water purification');
  assert.equal(page.metadata?.origin, 'library');
  assert.equal(page.metadata?.source, '/content/wikipedia_en_all_maxi_2025-01/A/Water_purification');
  assert.match(page.text, /^Water purification is the process/);
  assert.doesNotMatch(page.text, /History|Not part of the opening/);
  assert.ok(page.score >= 0.6 && page.score <= 0.9);

  const search = new URL(k.asked.find((u) => u.includes('/search?'))!);
  assert.deepEqual(search.searchParams.getAll('books.name'), ['wikipedia_en_all_maxi_2025-01', 'wikimed_en']);
  assert.ok(k.asked.every((u) => u.startsWith('http://kiwix:8080/')), 'only the library is asked');
  assert.equal(k.asked.filter((u) => u.includes('/catalog/')).length, 1, 'the catalog is kept');
});

test('the library stays out of requests to make something, and fails quietly', async () => {
  const k = fakeKiwix();
  const lib = new LibrarySearch({ fetch: k.fetch, baseUrl: () => 'http://kiwix:8080' });
  assert.equal(await lib.ground('Write a poem about water'), null);
  assert.equal(k.asked.length, 0);
  const off = new LibrarySearch({ fetch: k.fetch, baseUrl: () => null });
  assert.equal(await off.ground('How do I purify water?'), null);
  const down = new LibrarySearch({ fetch: async () => { throw new Error('ECONNREFUSED'); }, baseUrl: () => 'http://kiwix:8080' });
  assert.equal(await down.ground('How do I purify water?'), null);
});

test('coordinates come from the encyclopedia article named exactly', async () => {
  const lib = new LibrarySearch({ fetch: fakeKiwix().fetch, baseUrl: () => 'http://kiwix:8080' });
  assert.deepEqual(await lib.coords('Leith'), { title: 'Leith', lat: 55.9755, lon: -3.1665, book: 'Wikipedia (English)' });
  assert.equal(await lib.coords('Nowhere'), null);
});

// --- a tiny PMTiles map: one zoom-8 tile holding the town of Leith

const vint = (n: number) => {
  const o: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n) b |= 128;
    o.push(b);
  } while (n);
  return o;
};
const zig = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);
const field = (f: number, wire: number, bytes: number[]) => [...vint(f * 8 + wire), ...(wire === 2 ? vint(bytes.length) : []), ...bytes];
const str = (s: string) => [...Buffer.from(s, 'utf8')];

function buildMap(lon: number, lat: number, name: string): Buffer {
  const z = 8;
  const t = lonLatToTile(lon, lat, z);
  const x = Math.floor(t.x);
  const y = Math.floor(t.y);
  const px = Math.round((t.x - x) * 4096);
  const py = Math.round((t.y - y) * 4096);
  const value = (s: string) => field(4, 2, field(1, 2, str(s)));
  const pt = field(2, 2, [...field(2, 2, [0, 0, 1, 1]), ...field(3, 0, [1]), ...field(4, 2, [...vint(9), ...vint(zig(px)), ...vint(zig(py))])]);
  const layer = field(3, 2, [
    ...field(15, 0, [2]),
    ...field(1, 2, str('places')),
    ...pt,
    ...field(3, 2, str('name')),
    ...field(3, 2, str('kind')),
    ...value(name),
    ...value('locality'),
    ...field(5, 0, vint(4096)),
  ]);
  const tile = gzipSync(Buffer.from(layer));
  const root = gzipSync(Buffer.from([...vint(1), ...vint(zxyToTileId(z, x, y)), ...vint(1), ...vint(tile.length), ...vint(1)]));
  const h = Buffer.alloc(127);
  h.write('PMTiles', 0, 'latin1');
  h[7] = 3;
  h.writeBigUInt64LE(BigInt(127), 8);
  h.writeBigUInt64LE(BigInt(root.length), 16);
  h.writeBigUInt64LE(BigInt(127 + root.length), 56);
  h[97] = 2;
  h[98] = 2;
  h[100] = 0;
  h[101] = 8;
  const e7 = (v: number) => Math.round(v * 1e7);
  h.writeInt32LE(e7(lon - 0.5), 102);
  h.writeInt32LE(e7(lat - 0.3), 106);
  h.writeInt32LE(e7(lon + 0.5), 110);
  h.writeInt32LE(e7(lat + 0.3), 114);
  return Buffer.concat([h, root, tile]);
}

test('a place question is answered from the offline map, then the encyclopedia', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'maps-'));
  writeFileSync(join(dir, 'scotland.pmtiles'), buildMap(-3.17, 55.97, 'Leith'));
  writeFileSync(join(dir, 'broken.pmtiles'), Buffer.from('not a map'));
  const lib = new LibrarySearch({ fetch: fakeKiwix().fetch, baseUrl: () => 'http://kiwix:8080' });
  const logs: string[] = [];
  const places = new PlaceLookup({ mapsDir: dir, coords: (n) => lib.coords(n), log: (m) => logs.push(m) });

  const found = await places.resolve('Leith');
  assert.equal(found?.source, 'offline map scotland.pmtiles');
  assert.ok(Math.abs(found!.lat - 55.97) < 0.01 && Math.abs(found!.lon + 3.17) < 0.01);
  assert.ok(logs.some((l) => l.includes('broken.pmtiles')), 'a bad file is logged, not fatal');

  const chunk = await places.ground('Where is Leith?');
  assert.ok(chunk);
  assert.equal(chunk.metadata?.origin, 'places');
  assert.equal(chunk.metadata?.source, 'place:leith');
  assert.match(chunk.text, /Leith/);

  assert.equal(await places.ground('How do I purify water?'), null, 'not a place question');
  const empty = new PlaceLookup({ mapsDir: join(dir, 'missing'), coords: (n) => lib.coords(n) });
  assert.equal((await empty.resolve('Leith'))?.source, 'the Wikipedia (English) article');
  rmSync(dir, { recursive: true, force: true });
});
