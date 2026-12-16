// The two files a release carries beside its images: a CycloneDX bill of materials and a licence
// report a person can read, with every GPL and AGPL part listed in its own section.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COPYLEFT, isGplFamily, type Part } from './inventory.ts';

export function cycloneDx(parts: Part[], meta: { version: string; serial: string; timestamp: string }) {
  const seen = new Set<string>();
  const components = [];
  for (const p of parts) {
    const ref = p.purl ?? `local:${p.where}:${p.name}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const docker = p.purl?.startsWith('pkg:docker/');
    components.push({
      type: docker ? 'container' : p.where === 'host tool' ? 'application' : 'library',
      'bom-ref': ref,
      name: p.name,
      ...(p.version ? { version: p.version } : {}),
      ...(p.purl ? { purl: p.purl } : {}),
      scope: p.where === 'build and test only' ? 'excluded' : p.where === 'host tool' || p.where === 'catalog app' ? 'optional' : 'required',
      licenses: p.spdx === 'NOASSERTION' ? [] : [{ expression: p.spdx }],
      properties: [{ name: 'fraymus:where', value: p.where }, ...(p.note ? [{ name: 'fraymus:note', value: p.note }] : [])],
    });
  }
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: meta.serial,
    version: 1,
    metadata: {
      timestamp: meta.timestamp,
      component: { type: 'application', 'bom-ref': 'fraymus-ultimate-next', name: 'fraymus-ultimate-next', version: meta.version, licenses: [{ license: { id: 'Apache-2.0' } }] },
    },
    components,
  };
}

const ORDER: Part['where'][] = ['core image', 'web shell bundle', 'desktop app', 'base image', 'in the repo', 'catalog app', 'host tool', 'build and test only'];
const HEAD: Record<Part['where'], string> = {
  'core image': 'npm packages in the core and installer images',
  'web shell bundle': 'npm packages bundled into the web shell',
  'base image': 'Base images (and their packages, when image SBOMs are given)',
  'in the repo': 'Code carried in the repository',
  'catalog app': 'Apps the catalog installs (separate containers, run unmodified)',
  'host tool': 'Programs the media app calls on its machine',
  'build and test only': 'npm packages used only to build and test (not shipped)',
  'desktop app': 'Rust crates built into the desktop app (desktop/src-tauri)',
};

const row = (p: Part) => `| ${p.name.replace(/\|/g, '\\|')} | ${p.version ?? ''} | ${p.spdx} | ${(p.note ?? (p.source ?? '')).replace(/\|/g, '\\|')} |`;

export function licenceReport(parts: Part[], meta: { version: string; repo: string; checked: string }): string {
  const lines: string[] = [];
  lines.push(`# Licence report: fraymus-ultimate-next ${meta.version}`, '');
  lines.push('This project is under Apache-2.0 (LICENSE), with the credits in NOTICE. Below is everything else a release is made of or installs, and under which terms.', '');
  const copyleft = parts.filter((p) => COPYLEFT.test(p.spdx));
  const gpl = copyleft.filter((p) => isGplFamily(p.spdx));
  const other = copyleft.filter((p) => !isGplFamily(p.spdx));
  const unknown = parts.filter((p) => p.spdx === 'NOASSERTION' && p.where !== 'build and test only');
  lines.push('## GPL and AGPL parts', '');
  lines.push('Each runs as its own program (an app container, a host tool, or a package inside a base image); none is linked into this project\'s code. Publishing an image that contains one means offering its source with the image.', '');
  lines.push('| Part | Version | Licence | Where it is / source |', '| --- | --- | --- | --- |', ...gpl.map((p) => `| ${p.name} | ${p.version ?? ''} | ${p.spdx} | ${p.where}${p.source ? `: ${p.source}` : ''} |`), '');
  lines.push('## Other copyleft or source-available terms', '');
  lines.push('| Part | Version | Licence | Where it is / source |', '| --- | --- | --- | --- |', ...other.map((p) => `| ${p.name} | ${p.version ?? ''} | ${p.spdx} | ${p.where}${p.source ? `: ${p.source}` : ''} |`), '');
  lines.push('## Licence not known', '');
  lines.push(unknown.length ? unknown.map((p) => `- ${p.name} (${p.where})${p.note ? `: ${p.note}` : ''}`).join('\n') : 'None.', '');
  for (const where of ORDER) {
    const list = parts.filter((p) => p.where === where);
    if (!list.length) continue;
    lines.push(`## ${HEAD[where]} (${list.length})`, '', '| Name | Version | Licence | Note or source |', '| --- | --- | --- | --- |', ...list.map(row), '');
  }
  lines.push(`Catalog licences were read from each project's own licence file on ${meta.checked} (catalog/licences.json).`, '');
  return lines.join('\n');
}

export function repoVersion(repo: string): string {
  return (JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { version: string }).version;
}
