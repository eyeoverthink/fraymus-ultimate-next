// What an existing Fraymus Ultimate box holds, read from a dump of its MySQL database
// (docker exec nomad_mysql mysqldump ... nomad > nomad.sql): the apps it has installed, its
// settings (the kv_store table), and its chat history (chat_sessions and chat_messages, with the
// sources each answer cited). The table layouts are the original's migrations at 0cd5dbf.

import { createHash } from 'node:crypto';
import type { AppManifest } from '../../contracts/src/types.ts';
import { rowToManifest } from '../../import-nomad/src/convert.ts';
import type { SeedRow } from '../../import-nomad/src/extract.ts';
import { DumpError, parseDump, rowsOf, type SqlValue } from './sqldump.ts';

export interface ImportedApp {
  id: string;
  name: string;
  /** The image the old box ran. */
  image: string;
  /** catalog: one of the 18 built-in apps. custom: an app the owner added. link: a dashboard link, no container. */
  kind: 'catalog' | 'custom' | 'link';
  installed: boolean;
  /** installation_status on the old box: idle, installing, error ... */
  status: string;
  customUrl: string | null;
  autoUpdate: boolean;
  /** A custom app as a fraymus-app/1 manifest, its storage paths written as ${storage}. */
  manifest?: AppManifest;
  /** Why a custom app could not be turned into a manifest. */
  problem?: string;
  link?: { url: string; description: string | null; icon: string | null; color: string | null };
}

export interface ImportedMessage {
  oldId: number;
  role: 'system' | 'user' | 'assistant';
  content: string;
  sources: unknown[] | null;
  createdAt: string | null;
}

export interface ImportedChat {
  oldId: number;
  title: string;
  model: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  messages: ImportedMessage[];
}

export interface NomadInstall {
  /** sha256 of the dump, so the same dump is never imported twice. */
  digest: string;
  /** How many of the original's migrations the database had run. */
  migrations: number;
  apps: ImportedApp[];
  settings: { key: string; value: string | null }[];
  chats: ImportedChat[];
}

const bool = (v: SqlValue) => v === 1 || v === '1' || v === 'true';
const str = (v: SqlValue) => (v === null ? null : String(v));
/** MySQL DATETIME as the dump writes it (UTC, the dump sets TIME_ZONE='+00:00') → ISO 8601. */
export const isoTime = (v: SqlValue) => (v === null || v === '0000-00-00 00:00:00' ? null : `${String(v).replace(' ', 'T')}Z`);

// The same token as import-nomad's STORAGE_TOKEN; not imported from extract.ts, which loads the
// TypeScript compiler, a build-time tool the core's image does not carry.
const STORAGE_TOKEN = '${storage}';

/** The original's storage path on the old box (NOMAD_STORAGE_PATH; the installer's default). */
export const NOMAD_STORAGE = '/opt/project-nomad/storage';

function customManifest(row: Record<string, SqlValue>, storage: string): { manifest?: AppManifest; problem?: string } {
  const root = storage.replace(/\/+$/, '');
  let cfg = str(row.container_config);
  // Binds under the old storage folder become ${storage}, so the new box can point it anywhere.
  if (cfg) cfg = cfg.split(`"${root}/`).join(`"${STORAGE_TOKEN}/`).split(`"${root}:`).join(`"${STORAGE_TOKEN}:`);
  const seed: SeedRow = {
    service_name: String(row.service_name),
    friendly_name: str(row.friendly_name),
    powered_by: str(row.powered_by),
    display_order: row.display_order === null ? null : Number(row.display_order),
    description: str(row.description),
    icon: str(row.icon),
    container_image: String(row.container_image),
    source_repo: str(row.source_repo),
    container_command: str(row.container_command),
    container_config: cfg,
    ui_location: str(row.ui_location),
    // rowToManifest reads a seed row, which starts uninstalled, idle and not custom.
    installed: false,
    installation_status: 'idle',
    is_dependency_service: bool(row.is_dependency_service),
    is_custom: false,
    category: str(row.category),
    depends_on: str(row.depends_on),
    metadata: str(row.metadata),
  };
  try {
    return { manifest: rowToManifest(seed) };
  } catch (e) {
    return { problem: (e as Error).message };
  }
}

/** Reads the dump. catalogIds are the built-in apps' ids (the 18 from the seeder). */
export function readNomadInstall(sql: string, opts: { catalogIds: Iterable<string>; storage?: string }): NomadInstall {
  const tables = parseDump(sql);
  if (!tables.has('services') || !tables.has('kv_store')) throw new DumpError('This is not a dump of a Fraymus Ultimate box: it has no services or kv_store table.');
  const catalog = new Set(opts.catalogIds);
  const apps: ImportedApp[] = [];
  for (const row of rowsOf(tables, 'services')) {
    const id = String(row.service_name);
    const base = {
      id,
      name: str(row.friendly_name) ?? id,
      image: String(row.container_image ?? ''),
      installed: bool(row.installed),
      status: String(row.installation_status ?? 'idle'),
      customUrl: str(row.custom_url),
      autoUpdate: bool(row.auto_update_enabled),
    };
    if (bool(row.is_link_tile)) {
      apps.push({ ...base, kind: 'link', link: { url: String(row.custom_url ?? ''), description: str(row.description), icon: str(row.icon), color: str(row.link_color) } });
    } else if (bool(row.is_custom)) {
      apps.push({ ...base, kind: 'custom', ...customManifest(row, opts.storage ?? NOMAD_STORAGE) });
    } else if (base.installed) {
      apps.push({ ...base, kind: catalog.has(id) ? 'catalog' : 'custom' });
    }
  }
  const settings = rowsOf(tables, 'kv_store').map((r) => ({ key: String(r.key), value: str(r.value) }));
  const messages = rowsOf(tables, 'chat_messages');
  const chats: ImportedChat[] = rowsOf(tables, 'chat_sessions').map((s) => ({
    oldId: Number(s.id),
    title: String(s.title),
    model: str(s.model),
    createdAt: isoTime(s.created_at),
    updatedAt: isoTime(s.updated_at),
    messages: messages
      .filter((m) => Number(m.session_id) === Number(s.id))
      .sort((a, b) => Number(a.id) - Number(b.id))
      .map((m) => {
        let sources: unknown[] | null = null;
        if (m.sources !== null && m.sources !== undefined) {
          try {
            const parsed = JSON.parse(String(m.sources));
            sources = Array.isArray(parsed) ? parsed : null;
          } catch {
            sources = null;
          }
        }
        return { oldId: Number(m.id), role: String(m.role) as ImportedMessage['role'], content: String(m.content), sources, createdAt: isoTime(m.created_at) };
      }),
  }));
  return {
    digest: createHash('sha256').update(sql).digest('hex'),
    migrations: tables.get('adonis_schema')?.rows.length ?? 0,
    apps,
    settings,
    chats,
  };
}

/** Context cap and Ollama choices the old box kept as settings, as a machine profile fragment. */
export function profileHints(settings: { key: string; value: string | null }[]) {
  const get = (k: string) => settings.find((s) => s.key === k)?.value ?? null;
  const hints: { gpu?: { amdHsaOverride: string }; ollama?: { flashAttention: boolean }; context?: { cap: number } } = {};
  const hsa = get('ai.amdHsaOverride');
  if (hsa && /^(none|\d+\.\d+\.\d+)$/i.test(hsa.trim())) hints.gpu = { amdHsaOverride: hsa.trim().toLowerCase() };
  const fa = get('ai.ollamaFlashAttention');
  if (fa === 'false') hints.ollama = { flashAttention: false };
  const cap = Number(get('ai.contextWindow'));
  if ([4096, 8192, 16384, 32768, 65536, 131072].includes(cap)) hints.context = { cap };
  return hints;
}
