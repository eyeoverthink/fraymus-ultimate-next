// Step 13's promise: nothing the box ships names a Windows drive or WSL's view of one. Every file in
// the repo is read (git's list when there is one, else the tree without node_modules and builds).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMachinePaths } from '../src/portable.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
// Only the tests of the scanner and of the profile schema hold such paths, as things to refuse.
const EXAMPLES = new Set(['packages/machine/test/machine.test.ts', 'packages/contracts/test/contracts.test.ts']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.ssr', '__pycache__', '.pytest_cache', 'data']);

function files(): string[] {
  try {
    return execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (SKIP_DIRS.has(name)) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else out.push(relative(root, p));
      }
    };
    walk(root);
    return out;
  }
}

test('no file in the repo names a Windows drive path or a WSL drive mount', () => {
  const hits: string[] = [];
  let read = 0;
  for (const f of files()) {
    if (EXAMPLES.has(f)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, f), 'utf8');
    } catch {
      continue; // deleted in the working tree
    }
    if (text.includes('\u0000')) continue; // binary
    read++;
    for (const h of findMachinePaths(text)) hits.push(`${f}:${h.line}: ${h.text}`);
  }
  assert.ok(read > 100, `only ${read} files were read`);
  assert.deepEqual(hits, []);
});
