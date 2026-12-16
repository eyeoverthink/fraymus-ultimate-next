// Map helpers ported from the original admin: which paths a map viewer in another app may read
// (maps_cors_middleware.ts) and whether the world basemap is already on disk (global_map_banner.ts).

import { posix } from 'node:path';

const MAP_ASSET_EXACT_PATHS = ['/api/maps/styles'];
const MAP_ASSET_PREFIXES = ['/pmtiles/', '/basemaps-assets/', '/storage/maps/'];
const READABLE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** True for map tiles and assets that may be read without a session, from any origin. */
export function isMapAssetPath(rawPath: string): boolean {
  // Match on the path a file server will resolve, so ..%2F can't climb out of a prefix.
  let pathname: string;
  try {
    pathname = posix.normalize(decodeURIComponent(rawPath));
  } catch {
    return false;
  }
  return MAP_ASSET_EXACT_PATHS.includes(pathname) || MAP_ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function isReadableMethod(method: string): boolean {
  return READABLE_METHODS.has(method);
}

/** The CORS headers for a readable map asset, or null when the request gets none. */
export function mapCorsHeaders(path: string, method: string): Record<string, string> | null {
  if (!isMapAssetPath(path) || !isReadableMethod(method)) return null;
  return {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'ETag, Content-Range, Accept-Ranges, Content-Length',
    vary: 'Origin',
  };
}

export function hasDownloadedGlobalMap(
  globalMapKey: string | null | undefined,
  storedMapFiles: Array<{ name: string }>,
): boolean {
  if (!globalMapKey) return false;
  return storedMapFiles.some((file) => file.name === globalMapKey || /^\d{8}\.pmtiles$/.test(file.name));
}
