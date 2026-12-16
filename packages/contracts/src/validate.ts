import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { ErrorObject } from 'ajv';
import type Ajv2020Class from 'ajv/dist/2020.js';

// ajv ships CommonJS, so it is loaded with require to get the class itself.
const Ajv2020 = createRequire(import.meta.url)('ajv/dist/2020.js') as typeof Ajv2020Class.default;

export const CONTRACTS = {
  app: 'app-manifest.schema.json',
  tool: 'tool-spec.schema.json',
  skill: 'skill-spec.schema.json',
  provider: 'model-provider.schema.json',
  content: 'content-source.schema.json',
  receipt: 'receipt.schema.json',
  approval: 'approval.schema.json',
  plan: 'install-plan.schema.json',
  machine: 'machine-profile.schema.json',
  // After app: a stack's members refer to the app schema.
  stack: 'stack.schema.json',
} as const;

export type ContractName = keyof typeof CONTRACTS;

export function loadSchema(name: ContractName): Record<string, unknown> {
  const url = new URL(`../schemas/${CONTRACTS[name]}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
}

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const validators = Object.fromEntries(
  (Object.keys(CONTRACTS) as ContractName[]).map((name) => [name, ajv.compile(loadSchema(name))]),
) as Record<ContractName, ReturnType<typeof ajv.compile>>;

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

function describe(e: ErrorObject): string {
  const where = e.instancePath || '(root)';
  return `${where} ${e.message ?? 'is invalid'}${e.params && 'allowedValues' in e.params ? ` (${(e.params as { allowedValues: unknown[] }).allowedValues.join(', ')})` : ''}`;
}

export function validate(name: ContractName, value: unknown): ValidationResult {
  const check = validators[name];
  const ok = check(value) as boolean;
  return { ok, errors: ok ? [] : (check.errors ?? []).map(describe) };
}

/** Throws with every problem listed when the value does not match the contract. */
export function assertValid(name: ContractName, value: unknown, label: string = name): void {
  const result = validate(name, value);
  if (!result.ok) throw new Error(`${label} does not match ${CONTRACTS[name]}:\n  ${result.errors.join('\n  ')}`);
}
