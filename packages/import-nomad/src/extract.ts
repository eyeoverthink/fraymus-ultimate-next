// Reads Fraymus Ultimate's built-in app list (ServiceSeeder.DEFAULT_SERVICES) without running it.
//
// The seeder is TypeScript that imports AdonisJS, so it can't be imported outside the admin app.
// Instead this parses it with the TypeScript compiler and evaluates the one array literal with a
// small evaluator that understands only literals, template strings, constants imported from
// relative files, and JSON.stringify. Anything else stops the import with its line number, so
// nothing in the file is ever executed.

import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

/** Placeholder for the storage root in the seeder's bind paths. */
export const STORAGE_TOKEN = '${storage}';

/** One row as the seeder would insert it, with container_config and metadata still JSON strings. */
export interface SeedRow {
  service_name: string;
  friendly_name: string | null;
  powered_by: string | null;
  display_order: number | null;
  description: string | null;
  icon: string | null;
  container_image: string;
  source_repo: string | null;
  container_command: string | null;
  container_config: string | null;
  ui_location: string | null;
  installed: boolean;
  installation_status: string;
  is_dependency_service: boolean;
  is_custom: boolean;
  category: string | null;
  depends_on: string | null;
  metadata?: string | null;
}

export const SEED_ROW_KEYS: readonly (keyof SeedRow)[] = [
  'service_name', 'friendly_name', 'powered_by', 'display_order', 'description', 'icon',
  'container_image', 'source_repo', 'container_command', 'container_config', 'ui_location',
  'installed', 'installation_status', 'is_dependency_service', 'is_custom', 'category',
  'depends_on', 'metadata',
];

export const SEEDER_PATH = 'admin/database/seeders/service_seeder.ts';

type Value = string | number | boolean | null | Value[] | { [k: string]: Value };

class Unsupported extends Error {}

function where(node: ts.Node): string {
  const sf = node.getSourceFile();
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${sf.fileName}:${line + 1}:${character + 1}`;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
}

/** Resolves `../../constants/x.js` to the .ts file next to it. */
function resolveModule(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  for (const candidate of [base.replace(/\.js$/, '.ts'), base, `${base}.ts`]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Exported `const NAME = <literal>` declarations of a module, evaluated lazily. */
function moduleConstants(file: string): Map<string, ts.Expression> {
  const out = new Map<string, ts.Expression>();
  for (const st of parse(file).statements) {
    if (!ts.isVariableStatement(st)) continue;
    const exported = st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer) out.set(d.name.text, d.initializer);
    }
  }
  return out;
}

class Evaluator {
  private imports = new Map<string, { file: string; name: string }>();
  private cache = new Map<string, Value>();

  private readonly className: string;

  constructor(file: string, sf: ts.SourceFile, className: string) {
    this.className = className;
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings) continue;
      if (!ts.isNamedImports(st.importClause.namedBindings)) continue;
      const target = resolveModule(file, (st.moduleSpecifier as ts.StringLiteral).text);
      if (!target) continue; // package imports (Adonis) are never needed by the array
      for (const el of st.importClause.namedBindings.elements) {
        this.imports.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text });
      }
    }
  }

  private constant(id: string, node: ts.Node): Value {
    const key = id;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const imp = this.imports.get(id);
    if (!imp) throw new Unsupported(`${where(node)}: unknown identifier ${id}`);
    const init = moduleConstants(imp.file).get(imp.name);
    if (!init) throw new Unsupported(`${where(node)}: ${imp.name} is not an exported constant in ${imp.file}`);
    const value = new Evaluator(imp.file, init.getSourceFile(), '').eval(init);
    this.cache.set(key, value);
    return value;
  }

  eval(node: ts.Node): Value {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
      return this.eval(node.expression);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
      return -Number(node.operand.text);
    }
    if (ts.isTemplateExpression(node)) {
      let out = node.head.text;
      for (const span of node.templateSpans) {
        const v = this.eval(span.expression);
        if (typeof v !== 'string' && typeof v !== 'number') throw new Unsupported(`${where(span)}: template part is not text`);
        out += String(v) + span.literal.text;
      }
      return out;
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.map((el) => {
        if (ts.isSpreadElement(el)) throw new Unsupported(`${where(el)}: spread is not supported`);
        return this.eval(el);
      });
    }
    if (ts.isObjectLiteralExpression(node)) {
      const out: { [k: string]: Value } = {};
      for (const p of node.properties) {
        if (!ts.isPropertyAssignment(p)) throw new Unsupported(`${where(p)}: only plain "key: value" properties are supported`);
        let key: string;
        if (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name)) key = p.name.text;
        else throw new Unsupported(`${where(p)}: computed keys are not supported`);
        out[key] = this.eval(p.initializer);
      }
      return out;
    }
    if (ts.isPropertyAccessExpression(node)) {
      // ServiceSeeder.NOMAD_STORAGE_ABS_PATH is read from the environment at run time: keep it as a token.
      if (ts.isIdentifier(node.expression) && node.expression.text === this.className && node.name.text === 'NOMAD_STORAGE_ABS_PATH') {
        return STORAGE_TOKEN;
      }
      const base = this.eval(node.expression);
      if (base && typeof base === 'object' && !Array.isArray(base) && node.name.text in base) return base[node.name.text];
      throw new Unsupported(`${where(node)}: cannot read ${node.getText()}`);
    }
    if (ts.isIdentifier(node)) return this.constant(node.text, node);
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (callee === 'JSON.stringify' && node.arguments.length === 1) return JSON.stringify(this.eval(node.arguments[0]));
      throw new Unsupported(`${where(node)}: call to ${callee} is not supported`);
    }
    throw new Unsupported(`${where(node)}: ${ts.SyntaxKind[node.kind]} is not supported`);
  }
}

/** Reads DEFAULT_SERVICES from a Fraymus Ultimate checkout (or the fixture copy of one). */
export function extractSeedRows(fraymusUltimateDir: string): SeedRow[] {
  const file = resolve(fraymusUltimateDir, SEEDER_PATH);
  const sf = parse(file);
  let found: { init: ts.Expression; className: string } | null = null;
  const visit = (n: ts.Node, className: string) => {
    if (ts.isClassDeclaration(n) && n.name) className = n.name.text;
    if (ts.isPropertyDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'DEFAULT_SERVICES' && n.initializer) {
      found = { init: n.initializer, className };
    }
    ts.forEachChild(n, (c) => visit(c, className));
  };
  visit(sf, '');
  if (!found) throw new Error(`${file}: DEFAULT_SERVICES not found`);
  const { init, className } = found as { init: ts.Expression; className: string };
  const value = new Evaluator(file, sf, className).eval(init);
  if (!Array.isArray(value)) throw new Error(`${file}: DEFAULT_SERVICES is not an array`);
  return value.map((row, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`row ${i} is not an object`);
    for (const key of Object.keys(row)) {
      if (!(SEED_ROW_KEYS as readonly string[]).includes(key)) throw new Error(`row ${i} has an unexpected field "${key}"`);
    }
    return row as unknown as SeedRow;
  });
}
