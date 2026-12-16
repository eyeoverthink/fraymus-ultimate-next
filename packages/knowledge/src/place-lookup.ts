// Answer place questions from the offline maps.
//
// A port of PlaceLookupService: "where is X", "how far is X from Y" and "what is around X" are
// answered from the PMTiles basemaps already on disk (Protomaps, © OpenStreetMap contributors) and,
// failing those, from the coordinates in the offline encyclopedia. The answer goes to the chat as a
// retrieved chunk. Nothing leaves the machine.
//
// Lookup order for a name: with "near Y", the map's own names around Y (finds peaks, parks,
// neighbourhoods); then towns on every installed map (zoom 8, read once and kept); then the
// encyclopedia. The archive and town caches belong to the instance here, not the module, so a
// new map is picked up by making a new PlaceLookup.

import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { decodePoints, lonLatToTile, openArchive, tileToLonLat, type Header } from './pmtiles.ts';
import { describePlace, matchName, normName, parsePlaceQuestion, type NamedPlace } from './places.ts';
import type { RetrievedChunk } from './types.ts';

const TOWN_ZOOM = 8;
const MAX_TILES = 64;
const RANK: Record<string, number> = {
  locality: 1,
  neighbourhood: 2,
  macrohood: 2,
  peak: 2,
  castle: 2,
  attraction: 3,
  park: 3,
};

type Archive = { name: string; header: Header; tile: (z: number, x: number, y: number) => Promise<Buffer | null> };
type Coords = (name: string) => Promise<{ title: string; lat: number; lon: number; book: string } | null>;

export type PlaceLookupOptions = {
  /** The folder holding the .pmtiles files. */
  mapsDir: string;
  /** Encyclopedia coordinates (LibrarySearch.coords), or nothing. */
  coords?: Coords;
  log?: (msg: string) => void;
};

export class PlaceLookup {
  private mapsDir: string;
  private coords: Coords;
  private log: (msg: string) => void;
  private archiveList: Promise<Archive[]> | null = null;
  private towns = new Map<string, Promise<NamedPlace[]>>();

  constructor(opts: PlaceLookupOptions) {
    this.mapsDir = opts.mapsDir;
    this.coords = opts.coords ?? (async () => null);
    this.log = opts.log ?? (() => {});
  }

  private archives(): Promise<Archive[]> {
    this.archiveList ??= (async () => {
      let files: string[] = [];
      try {
        files = (await readdir(this.mapsDir)).filter((f) => f.endsWith('.pmtiles')).sort();
      } catch {
        return [];
      }
      const out: Archive[] = [];
      for (const name of files) {
        try {
          const fh = await open(join(this.mapsDir, name), 'r');
          const a = openArchive(async (offset, length) => {
            const buf = Buffer.alloc(length);
            await fh.read(buf, 0, length, offset);
            return buf;
          });
          out.push({ name, header: await a.header(), tile: a.tile });
        } catch (error) {
          this.log(`[Places] ${name}: ${error instanceof Error ? error.message : error}`);
        }
      }
      return out;
    })();
    return this.archiveList;
  }

  /** The most specific installed map holding a point (a detailed one before the world basemap). */
  private async archiveFor(lat: number, lon: number): Promise<Archive | null> {
    const holds = (a: Archive) =>
      lon >= a.header.bounds.west && lon <= a.header.bounds.east && lat >= a.header.bounds.south && lat <= a.header.bounds.north;
    const area = (a: Archive) => (a.header.bounds.east - a.header.bounds.west) * (a.header.bounds.north - a.header.bounds.south);
    return (
      (await this.archives())
        .filter(holds)
        .sort((a, b) => Number(b.header.maxZoom >= 10) - Number(a.header.maxZoom >= 10) || area(a) - area(b))[0] || null
    );
  }

  private async pointsIn(a: Archive, z: number, x0: number, x1: number, y0: number, y1: number): Promise<NamedPlace[]> {
    const out = new Map<string, NamedPlace & { rank: number }>();
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const raw = await a.tile(z, x, y);
        if (!raw) continue;
        const layers = decodePoints(raw, ['places', 'pois']);
        for (const L of Object.values(layers))
          for (const p of L.points) {
            const name = (p.props['name:en'] || p.props.name) as string | undefined;
            if (!name) continue;
            const ll = tileToLonLat(x + p.x / L.extent, y + p.y / L.extent, z);
            const kind = String(p.props.kind || 'place');
            const rank = RANK[kind] ?? 5;
            const key = normName(name);
            const prev = out.get(key);
            if (!prev || rank < prev.rank) out.set(key, { name: String(name), kind, lat: ll.lat, lon: ll.lon, rank });
          }
      }
    return [...out.values()].sort((p, q) => p.rank - q.rank).map(({ rank: _rank, ...p }) => p);
  }

  /** Named places within roughly radiusKm of a point, at the most detailed zoom within MAX_TILES. */
  async namesAround(c: { lat: number; lon: number }, radiusKm: number): Promise<{ names: NamedPlace[]; archive: string } | null> {
    const a = await this.archiveFor(c.lat, c.lon);
    if (!a) return null;
    const dLat = radiusKm / 111.32;
    const dLon = radiusKm / (111.32 * Math.cos((c.lat * Math.PI) / 180));
    for (let z = Math.min(14, a.header.maxZoom); z >= 7; z--) {
      const p0 = lonLatToTile(c.lon - dLon, c.lat + dLat, z);
      const p1 = lonLatToTile(c.lon + dLon, c.lat - dLat, z);
      const [x0, x1, y0, y1] = [Math.floor(p0.x), Math.floor(p1.x), Math.floor(p0.y), Math.floor(p1.y)];
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) continue;
      return { names: await this.pointsIn(a, z, x0, x1, y0, y1), archive: a.name };
    }
    return null;
  }

  private townsOf(a: Archive): Promise<NamedPlace[]> {
    if (!this.towns.has(a.name)) {
      this.towns.set(
        a.name,
        (async () => {
          if (a.header.maxZoom < TOWN_ZOOM) return [];
          const b = a.header.bounds;
          const p0 = lonLatToTile(b.west, b.north, TOWN_ZOOM);
          const p1 = lonLatToTile(b.east, b.south, TOWN_ZOOM);
          const [x0, x1, y0, y1] = [Math.floor(p0.x), Math.floor(p1.x), Math.floor(p0.y), Math.floor(p1.y)];
          if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) return [];
          return (await this.pointsIn(a, TOWN_ZOOM, x0, x1, y0, y1)).filter((p) => p.kind === 'locality');
        })(),
      );
    }
    return this.towns.get(a.name)!;
  }

  /** Where a place is, by the lookup order above; null when nothing knows it. */
  async resolve(name: string, near: { lat: number; lon: number } | null = null): Promise<(NamedPlace & { source: string }) | null> {
    if (near) {
      const around = await this.namesAround(near, 15);
      const m = around && matchName(name, around.names);
      if (m) return { ...m, source: `offline map ${around!.archive}` };
    }
    for (const a of await this.archives()) {
      const m = matchName(name, await this.townsOf(a));
      if (m) return { ...m, source: `offline map ${a.name}` };
    }
    const c = await this.coords(name);
    return c ? { name: c.title, kind: 'place', lat: c.lat, lon: c.lon, source: `the ${c.book} article` } : null;
  }

  /** A place question as a retrieved chunk, or null when it isn't one or nothing was found. */
  async ground(question: string): Promise<RetrievedChunk | null> {
    try {
      const ask = parsePlaceQuestion(question);
      if (!ask) return null;
      const nearPlace = ask.near ? await this.resolve(ask.near) : null;
      const found = await this.resolve(ask.name, nearPlace);
      if (!found) return null;
      const around = await this.namesAround(found, ask.kind === 'around' ? 2 : 3);
      const text = describePlace(
        found,
        nearPlace ? { name: nearPlace.name, lat: nearPlace.lat, lon: nearPlace.lon } : null,
        around?.names ?? [],
      );
      return {
        text,
        score: 0.9,
        metadata: {
          article_title: found.name,
          archive_title: `${found.name} — offline map (Protomaps © OpenStreetMap contributors)`,
          source: `place:${normName(found.name)}`,
          origin: 'places',
        },
      };
    } catch (error) {
      this.log(`[Places] no place answer: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }
}
