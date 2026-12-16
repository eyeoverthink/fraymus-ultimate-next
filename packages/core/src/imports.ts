// Step 14: settings, chat history and dashboard links in the core, and bringing them over from an
// existing Fraymus Ultimate box (a dump of its MySQL database).
//
// An import never installs anything by itself and never runs anything from the dump. It records the
// old box's apps; the owner then installs the ones the new box knows (POST /api/import/apps/install).
// Settings land in the settings table as they were, the old Ollama address becomes the Ollama
// provider's address, and the box-specific ones (context cap, AMD override, flash attention) come
// back as lines for the machine profile, because that file is the owner's to change.

import { randomUUID } from 'node:crypto';
import type { AnchoredChain } from './anchor.ts';
import type { Db } from './db.ts';
import { HttpError, type Route, type RouteContext } from './http.ts';
import type { AppOps, Job } from './apps.ts';
import { profileHints, readNomadInstall, type NomadInstall } from '../../migrate/src/index.ts';
import { DumpError } from '../../migrate/src/sqldump.ts';

export interface ImportReport {
  id: string;
  digest: string;
  migrations: number;
  apps: { id: string; name: string; kind: string; oldImage: string; wasInstalled: boolean; oldStatus: string; note: string | null }[];
  settings: number;
  chats: number;
  messages: number;
  links: number;
  /** Settings that were applied somewhere else than the settings table. */
  applied: string[];
  /** Lines for machine.json the old box's settings ask for. */
  profile: ReturnType<typeof profileHints>;
}

const now = () => Date.now();

export interface ImportsState {
  importNomad(sql: string, who: string, opts?: { storage?: string }): Promise<ImportReport>;
  /** Installs the old box's catalog apps one job after another, in the background. */
  installImported(force: boolean, who: string): { queued: string[]; jobs: Job[]; skipped: { id: string; reason: string }[] };
  /** The install run started last (for tests and for waiting). */
  batch: Promise<unknown>;
}

export function createImports(opts: { db: Db; chain: AnchoredChain; apps: AppOps; catalogIds: () => string[] }): ImportsState {
  const { db, chain, apps } = opts;

  function noteFor(a: NomadInstall['apps'][number]): string | null {
    if (a.kind === 'link') return 'A dashboard link: kept on Home.';
    if (a.kind === 'custom') {
      if (a.problem) return `Not brought over: ${a.problem}`;
      return 'An app you added yourself. The new box installs only catalog apps and verified apps from your repos, so add it again as a verified app if you still want it.';
    }
    let catalogImage: string | null = null;
    try {
      catalogImage = apps.app(a.id).image;
    } catch {
      return 'Not in the new catalog.';
    }
    if (a.status !== 'idle') return `On the old box its status was "${a.status}". It will be installed fresh.`;
    if (catalogImage !== a.image) return `The old box ran ${a.image}; the new box installs ${catalogImage}.`;
    return null;
  }

  return {
    async importNomad(sql, who, o = {}) {
      let data: NomadInstall;
      try {
        data = readNomadInstall(sql, { catalogIds: opts.catalogIds(), storage: o.storage });
      } catch (e) {
        if (e instanceof DumpError) throw new HttpError(422, e.message);
        throw e;
      }
      if (db.prepare('SELECT 1 FROM imports WHERE digest = ?').get(data.digest)) throw new HttpError(409, 'This dump was already imported.');
      const id = randomUUID();
      const tag = data.digest.slice(0, 16);
      const applied: string[] = [];
      let messages = 0;
      const report: ImportReport = {
        id, digest: data.digest, migrations: data.migrations, apps: [], settings: data.settings.length, chats: data.chats.length, messages: 0,
        links: data.apps.filter((a) => a.kind === 'link').length, applied, profile: profileHints(data.settings),
      };
      db.exec('BEGIN');
      try {
        db.prepare('INSERT INTO imports (id, kind, digest, at, who, report_json) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'fraymus-ultimate', data.digest, now(), who, '{}');
        const setting = db.prepare('INSERT INTO settings (key, value, source, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, source = excluded.source, updated_at = excluded.updated_at');
        for (const s of data.settings) setting.run(s.key, s.value, `import ${tag}`, now());
        const ollama = data.settings.find((s) => s.key === 'ai.remoteOllamaUrl')?.value;
        if (ollama && /^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(ollama)) {
          db.prepare('INSERT INTO provider_values (provider_id, key, value_json) VALUES (?, ?, ?) ON CONFLICT(provider_id, key) DO UPDATE SET value_json = excluded.value_json').run('ollama', 'baseUrl', JSON.stringify(ollama.replace(/\/+$/, '')));
          applied.push('ai.remoteOllamaUrl → the Ollama provider\'s address');
        }
        const session = db.prepare('INSERT INTO chat_sessions (title, model, created_at, updated_at, origin) VALUES (?, ?, ?, ?, ?)');
        const message = db.prepare('INSERT INTO chat_messages (session_id, role, content, sources_json, created_at, origin) VALUES (?, ?, ?, ?, ?, ?)');
        const stamp = new Date(now()).toISOString();
        for (const c of data.chats) {
          const sid = Number(session.run(c.title, c.model, c.createdAt ?? stamp, c.updatedAt ?? c.createdAt ?? stamp, `nomad:${tag}:${c.oldId}`).lastInsertRowid);
          for (const m of c.messages) {
            message.run(sid, m.role, m.content, m.sources ? JSON.stringify(m.sources) : null, m.createdAt ?? stamp, `nomad:${tag}:${m.oldId}`);
            messages++;
          }
        }
        const link = db.prepare('INSERT INTO home_links (id, name, url, description, icon, color) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, url = excluded.url, description = excluded.description, icon = excluded.icon, color = excluded.color');
        const app = db.prepare(`INSERT INTO imported_apps (app_id, import_id, kind, name, old_image, old_status, custom_url, auto_update, manifest, note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(app_id) DO UPDATE SET import_id = excluded.import_id, kind = excluded.kind, name = excluded.name,
          old_image = excluded.old_image, old_status = excluded.old_status, custom_url = excluded.custom_url, auto_update = excluded.auto_update, manifest = excluded.manifest, note = excluded.note`);
        for (const a of data.apps) {
          const note = noteFor(a);
          if (a.kind === 'link' && a.link) link.run(a.id, a.name, a.link.url, a.link.description, a.link.icon, a.link.color);
          app.run(a.id, id, a.kind, a.name, a.image, a.status, a.customUrl, a.autoUpdate ? 1 : 0, a.manifest ? JSON.stringify(a.manifest) : null, note);
          report.apps.push({ id: a.id, name: a.name, kind: a.kind, oldImage: a.image, wasInstalled: a.installed, oldStatus: a.status, note });
        }
        report.messages = messages;
        db.prepare('UPDATE imports SET report_json = ? WHERE id = ?').run(JSON.stringify(report), id);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      // Counts and the dump's digest only: no chat text, setting values or addresses.
      await chain.append({
        type: 'IMPORT',
        what: `imported a Fraymus Ultimate box (dump sha256 ${tag}, ${data.migrations} migrations): ${report.apps.length} apps, ${report.settings} settings, ${report.chats} chats with ${messages} messages`,
        who,
      });
      return report;
    },

    installImported(force, who) {
      const rows = db.prepare("SELECT app_id FROM imported_apps WHERE kind = 'catalog' ORDER BY rowid").all() as { app_id: string }[];
      const skipped: { id: string; reason: string }[] = [];
      const others = db.prepare("SELECT app_id, kind, note FROM imported_apps WHERE kind NOT IN ('catalog', 'link') ORDER BY rowid").all() as { app_id: string; note: string | null }[];
      for (const o of others) skipped.push({ id: o.app_id, reason: o.note ?? 'Not a catalog app.' });
      const todo = rows.map((r) => r.app_id).filter((id) => {
        if (!apps.installed(id)) return true;
        skipped.push({ id, reason: 'Already installed here.' });
        return false;
      });
      // An app another one depends on is installed by that one's job (Qdrant before Ollama), and the
      // jobs run one after another, as the original installed them, so two never share a dependency.
      const deps = new Set(todo.flatMap((id) => apps.installOrder(id).slice(0, -1).map((m) => m.id)));
      const queued = todo.filter((id) => !deps.has(id));
      for (const id of queued) apps.checkBeforeStart(apps.installOrder(id), force);
      const jobs: Job[] = [];
      // The first job starts now, so a missing installer or a busy app is an answer, not a log line.
      if (queued.length) jobs.push(apps.install(queued[0], force, who));
      const runAll = (async () => {
        for (const [i, id] of queued.entries()) {
          if (i > 0) {
            if (apps.installed(id)) continue;
            jobs.push(apps.install(id, force, who));
          }
          const done = await apps.wait(jobs[jobs.length - 1].id);
          if (done.state !== 'done') break;
        }
      })();
      this.batch = runAll.catch((e) => console.error(e));
      return { queued: [...queued, ...[...deps].filter((d) => todo.includes(d))], jobs, skipped };
    },
    batch: Promise.resolve(),
  };
}

const MAX_DUMP = 64 * 1024 * 1024;
const TITLE = { type: 'string', minLength: 1, maxLength: 300 };
const who = (ctx: RouteContext) => ctx.principal!.name;

interface SessionRow { id: number; title: string; model: string | null; created_at: string; updated_at: string; origin: string | null }
interface MessageRow { id: number; role: string; content: string; sources_json: string | null; created_at: string }

export function buildImportRoutes(db: Db, imports: ImportsState): Route[] {
  const sessionOut = (s: SessionRow) => ({ id: s.id, title: s.title, model: s.model, createdAt: s.created_at, updatedAt: s.updated_at, imported: s.origin !== null });
  const getSession = (id: string) => {
    const s = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(Number(id)) as unknown as SessionRow | undefined;
    if (!s) throw new HttpError(404, 'No such chat.');
    return s;
  };
  return [
    {
      method: 'POST', path: '/api/import/nomad', access: 'owner', tag: 'import',
      summary: 'Bring over an existing Fraymus Ultimate box from a dump of its database (mysqldump of the nomad database): its apps (as a list to install), settings, chat history and dashboard links. Nothing is installed or run.',
      maxBody: MAX_DUMP + 1024,
      body: {
        type: 'object', additionalProperties: false, required: ['dump'],
        properties: {
          dump: { type: 'string', minLength: 1, maxLength: MAX_DUMP },
          storage: { type: 'string', pattern: '^/[^:\\\\]*$', maxLength: 400, description: "The old box's storage folder (default /opt/project-nomad/storage)." },
        },
      },
      responses: { '201': 'What was brought over', '409': 'This dump was already imported', '422': 'Not a dump this reader understands' },
      async handler(ctx) {
        const b = ctx.body as { dump: string; storage?: string };
        return { status: 201, body: await imports.importNomad(b.dump, who(ctx), { storage: b.storage }) };
      },
    },
    {
      method: 'GET', path: '/api/import', access: 'owner', tag: 'import',
      summary: 'Imports so far, and the apps the old box had with what happens to each',
      responses: { '200': 'imports and apps' },
      handler() {
        const imports = (db.prepare('SELECT id, kind, digest, at, who, report_json FROM imports ORDER BY at').all() as { id: string; kind: string; digest: string; at: number; who: string; report_json: string }[]).map((r) => ({
          id: r.id, kind: r.kind, digest: r.digest, at: new Date(r.at).toISOString(), by: r.who, report: JSON.parse(r.report_json),
        }));
        const apps = (db.prepare('SELECT app_id, kind, name, old_image, old_status, custom_url, auto_update, note FROM imported_apps ORDER BY rowid').all() as Record<string, unknown>[]).map((r) => ({
          id: r.app_id, kind: r.kind, name: r.name, oldImage: r.old_image, oldStatus: r.old_status, customUrl: r.custom_url, autoUpdate: r.auto_update === 1, note: r.note,
        }));
        return { body: { imports, apps } };
      },
    },
    {
      method: 'POST', path: '/api/import/apps/install', access: 'owner', tag: 'import',
      summary: 'Install the catalog apps the old box had (each its own job, dependencies first); custom apps are listed as skipped with the reason',
      body: { type: 'object', additionalProperties: false, properties: { force: { type: 'boolean' } } },
      responses: { '202': 'jobs started', '503': 'No installer connected' },
      handler(ctx) {
        const out = imports.installImported(Boolean((ctx.body as { force?: boolean } | undefined)?.force), who(ctx));
        return { status: 202, body: out };
      },
    },
    {
      method: 'GET', path: '/api/settings', access: 'owner', tag: 'settings',
      summary: 'The box settings (including those brought over from an old box)',
      responses: { '200': 'key, value, source' },
      handler() {
        const rows = db.prepare('SELECT key, value, source, updated_at FROM settings ORDER BY key').all() as { key: string; value: string | null; source: string; updated_at: number }[];
        return { body: { settings: rows.map((r) => ({ key: r.key, value: r.value, source: r.source, updatedAt: new Date(r.updated_at).toISOString() })) } };
      },
    },
    {
      method: 'PUT', path: '/api/settings/:key', access: 'owner', tag: 'settings',
      summary: 'Set one setting (value null clears it)',
      body: { type: 'object', additionalProperties: false, required: ['value'], properties: { value: { type: ['string', 'null'], maxLength: 4000 } } },
      responses: { '200': 'Saved', '400': 'Bad key' },
      handler(ctx) {
        const key = ctx.params.key;
        if (!/^[A-Za-z0-9_.-]{1,100}$/.test(key)) throw new HttpError(400, 'A setting key is letters, digits, dots, dashes and underscores.');
        const value = (ctx.body as { value: string | null }).value;
        db.prepare('INSERT INTO settings (key, value, source, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, source = excluded.source, updated_at = excluded.updated_at').run(key, value, 'owner', now());
        return { body: { key, value } };
      },
    },
    {
      method: 'GET', path: '/api/links', access: 'owner', tag: 'settings',
      summary: 'Dashboard links (shortcuts to things that run elsewhere)',
      responses: { '200': 'links' },
      handler() {
        return { body: { links: db.prepare('SELECT id, name, url, description, icon, color FROM home_links ORDER BY name').all() } };
      },
    },
    {
      method: 'GET', path: '/api/chats', access: 'owner', tag: 'chat',
      summary: 'Saved chats, newest first',
      responses: { '200': 'chats with their message counts' },
      handler() {
        const rows = db.prepare('SELECT s.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id) AS n FROM chat_sessions s ORDER BY s.updated_at DESC, s.id DESC').all() as unknown as (SessionRow & { n: number })[];
        return { body: { chats: rows.map((s) => ({ ...sessionOut(s), messages: s.n })) } };
      },
    },
    {
      method: 'POST', path: '/api/chats', access: 'owner', tag: 'chat',
      summary: 'Start a saved chat',
      body: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: TITLE, model: { type: 'string', maxLength: 200 } } },
      responses: { '201': 'The chat' },
      handler(ctx) {
        const b = ctx.body as { title: string; model?: string };
        const t = new Date(now()).toISOString();
        const id = Number(db.prepare('INSERT INTO chat_sessions (title, model, created_at, updated_at) VALUES (?, ?, ?, ?)').run(b.title, b.model ?? null, t, t).lastInsertRowid);
        return { status: 201, body: sessionOut(getSession(String(id))) };
      },
    },
    {
      method: 'GET', path: '/api/chats/:id', access: 'owner', tag: 'chat',
      summary: 'One chat with its messages and the sources each answer cited',
      responses: { '200': 'chat and messages', '404': 'No such chat' },
      handler(ctx) {
        const s = getSession(ctx.params.id);
        const msgs = (db.prepare('SELECT id, role, content, sources_json, created_at FROM chat_messages WHERE session_id = ? ORDER BY id').all(s.id) as unknown as MessageRow[]).map((m) => ({
          id: m.id, role: m.role, content: m.content, sources: m.sources_json ? JSON.parse(m.sources_json) : null, createdAt: m.created_at,
        }));
        return { body: { ...sessionOut(s), messages: msgs } };
      },
    },
    {
      method: 'POST', path: '/api/chats/:id/messages', access: 'owner', tag: 'chat',
      summary: 'Add a message to a saved chat',
      maxBody: 1024 * 1024,
      body: {
        type: 'object', additionalProperties: false, required: ['role', 'content'],
        properties: {
          role: { enum: ['system', 'user', 'assistant'] },
          content: { type: 'string', maxLength: 500_000 },
          sources: { type: 'array', maxItems: 50, items: { type: 'object' } },
        },
      },
      responses: { '201': 'Added', '404': 'No such chat' },
      handler(ctx) {
        const s = getSession(ctx.params.id);
        const b = ctx.body as { role: string; content: string; sources?: unknown[] };
        const t = new Date(now()).toISOString();
        const id = Number(db.prepare('INSERT INTO chat_messages (session_id, role, content, sources_json, created_at) VALUES (?, ?, ?, ?, ?)').run(s.id, b.role, b.content, b.sources?.length ? JSON.stringify(b.sources) : null, t).lastInsertRowid);
        db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(t, s.id);
        return { status: 201, body: { id, role: b.role, content: b.content, sources: b.sources?.length ? b.sources : null, createdAt: t } };
      },
    },
    {
      method: 'DELETE', path: '/api/chats/:id', access: 'owner', tag: 'chat',
      summary: 'Delete a saved chat and its messages',
      responses: { '200': 'Deleted', '404': 'No such chat' },
      handler(ctx) {
        const s = getSession(ctx.params.id);
        db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(s.id);
        return { body: { deleted: s.id } };
      },
    },
  ];
}
