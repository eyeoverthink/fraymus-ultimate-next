// Reads a MySQL or MariaDB dump (mysqldump, mariadb-dump) without a database: the column order
// from each CREATE TABLE, and the rows from each INSERT. Handles both dump layouts (one long line
// of rows, as mysqldump 8 writes, or one row per line, as newer mariadb-dump writes), INSERT with
// a column list (--complete-insert), MySQL's backslash escapes, NULL, numbers, 0x hex and _binary.
// It never runs anything in the dump.

export type SqlValue = string | number | null;

export interface DumpTable {
  columns: string[];
  rows: SqlValue[][];
}

export class DumpError extends Error {}

const ESCAPES: Record<string, string> = { '0': '\0', "'": "'", '"': '"', b: '\b', n: '\n', r: '\r', t: '\t', Z: '\x1a', '\\': '\\', '%': '\\%', _: '\\_' };

/** Splits the dump into statements, keeping quoted text whole, and drops comments. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (sql[j] === '\\' && q !== '`') j += 2;
        else if (sql[j] === q) {
          if (sql[j + 1] === q) j += 2;
          else break;
        } else j++;
      }
      if (j >= n) throw new DumpError('A quoted value is never closed; the dump looks cut short.');
      cur += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '-' && sql[i + 1] === '-' && (sql[i + 2] === ' ' || sql[i + 2] === '\n' || sql[i + 2] === '\t' || i + 2 === n)) {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === '#') {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) throw new DumpError('A comment is never closed.');
      i = end + 2;
      continue;
    }
    if (c === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const unquoteName = (s: string) => s.trim().replace(/^`|`$/g, '').replace(/``/g, '`');

/** Column names of a CREATE TABLE, in order (keys and constraints left out). */
function createColumns(stmt: string): { table: string; columns: string[] } | null {
  const m = stmt.match(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(`(?:[^`]|``)+`|\w+)\s*\(([\s\S]*)\)[^)]*$/i);
  if (!m) return null;
  const columns: string[] = [];
  for (const raw of m[2].split('\n')) {
    const line = raw.trim();
    const col = line.match(/^(`(?:[^`]|``)+`)\s/);
    if (col) columns.push(unquoteName(col[1]));
  }
  return { table: unquoteName(m[1]), columns };
}

/** The values of one INSERT: (a,b),(c,d) → rows. */
function parseTuples(text: string, at: number): SqlValue[][] {
  const rows: SqlValue[][] = [];
  let i = at;
  const n = text.length;
  const skipWs = () => {
    while (i < n && /\s/.test(text[i])) i++;
  };
  skipWs();
  while (i < n) {
    if (text[i] !== '(') throw new DumpError(`Expected "(" in the rows at ${i}.`);
    i++;
    const row: SqlValue[] = [];
    for (;;) {
      skipWs();
      const charset = /^_(?:binary|utf8mb4|utf8mb3|utf8|latin1)\s*'/.exec(text.slice(i, i + 16));
      if (text[i] === "'" || charset) {
        if (charset) i += charset[0].length - 1;
        i++;
        let s = '';
        for (;;) {
          if (i >= n) throw new DumpError('A text value is never closed.');
          const c = text[i];
          if (c === '\\') {
            const e = text[i + 1];
            s += ESCAPES[e] ?? e;
            i += 2;
          } else if (c === "'") {
            if (text[i + 1] === "'") {
              s += "'";
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            s += c;
            i++;
          }
        }
        row.push(s);
      } else {
        const m = /^(NULL|0x[0-9A-Fa-f]*|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/i.exec(text.slice(i, i + 64));
        if (!m) throw new DumpError(`A value this reader does not know at ${i}: ${text.slice(i, i + 20)}`);
        const v = m[1];
        if (/^NULL$/i.test(v)) row.push(null);
        else if (/^0x/i.test(v)) row.push(Buffer.from(v.slice(2), 'hex').toString('utf8'));
        else row.push(/[.eE]/.test(v) ? Number(v) : Number.isSafeInteger(Number(v)) ? Number(v) : v);
        i += v.length;
      }
      skipWs();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === ')') {
        i++;
        break;
      }
      throw new DumpError(`Expected "," or ")" in a row at ${i}.`);
    }
    rows.push(row);
    skipWs();
    if (text[i] === ',') {
      i++;
      skipWs();
      continue;
    }
    if (i >= n) break;
    throw new DumpError(`Unexpected text after a row at ${i}.`);
  }
  return rows;
}

/** Every table the dump creates or fills, by name. */
export function parseDump(sql: string): Map<string, DumpTable> {
  const tables = new Map<string, DumpTable>();
  for (const stmt of statements(sql.replace(/^﻿/, ''))) {
    if (/^CREATE TABLE/i.test(stmt)) {
      const t = createColumns(stmt);
      if (t) tables.set(t.table, { columns: t.columns, rows: tables.get(t.table)?.rows ?? [] });
      continue;
    }
    const ins = stmt.match(/^(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+(`(?:[^`]|``)+`|\w+)\s*(\(([^)]*)\))?\s*VALUES\s*/i);
    if (!ins) continue;
    const name = unquoteName(ins[1]);
    const t = tables.get(name);
    const listed = ins[3]?.split(',').map(unquoteName);
    const columns = listed ?? t?.columns;
    if (!columns?.length) throw new DumpError(`Rows for ${name} come before its CREATE TABLE and name no columns.`);
    const rows = parseTuples(stmt, ins[0].length);
    for (const r of rows) {
      if (r.length !== columns.length) throw new DumpError(`A row of ${name} has ${r.length} values for ${columns.length} columns.`);
    }
    const target = t ?? { columns, rows: [] };
    if (!t) tables.set(name, target);
    // Rows with a column list are stored in the table's own column order.
    for (const r of rows) {
      if (listed && target.columns !== listed) {
        const byName = new Map(listed.map((c, k) => [c, r[k]]));
        target.rows.push(target.columns.map((c) => (byName.has(c) ? byName.get(c)! : null)));
      } else target.rows.push(r);
    }
  }
  return tables;
}

/** A table's rows as objects keyed by column name. */
export function rowsOf(tables: Map<string, DumpTable>, name: string): Record<string, SqlValue>[] {
  const t = tables.get(name);
  if (!t) return [];
  return t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
}
