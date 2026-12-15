# Fraymus Ultimate Next

A modern rebuild of [Fraymus Ultimate](https://github.com/eyeoverthink/fraymus-ultimate), built one step at a time from the systems already in the Fraymus ecosystem (agent-exam-platform, ai-creation-studio, Scott OS workspace, flygnn, fraymus-user-agent). The original repo is left untouched; this repo only reads from it.

The full map of the original and the 16-step plan are in the Claude Doc "Fraymus Ultimate: map and modern rebuild plan".

**Status: step 1 of 16 is built.**

## Step 1: contracts and the catalog import

| Path | What it is |
| --- | --- |
| `packages/contracts/schemas/` | JSON Schemas (draft 2020-12) for the seven shared contracts: app manifest, tool, skill, model provider, content source, receipt, approval |
| `packages/contracts/src/types.ts` | The same contracts as TypeScript types |
| `packages/contracts/src/validate.ts` | `validate(name, value)` and `assertValid(...)` over the schemas |
| `packages/import-nomad/src/extract.ts` | Reads the built-in app list (`ServiceSeeder.DEFAULT_SERVICES`) from a Fraymus Ultimate checkout by parsing it, never running it |
| `packages/import-nomad/src/convert.ts` | Seeder row to `fraymus-app/1` manifest and back, plus a field-by-field diff |
| `packages/import-nomad/src/cli.ts` | Writes one manifest per app and fails on any schema error or difference |
| `catalog/apps/` | The 18 built-in apps as manifests, imported from fraymus-ultimate at 0cd5dbf |

### How the import stays safe

The seeder is TypeScript that imports AdonisJS. The importer parses it with the TypeScript compiler and evaluates only the one array, with an evaluator that understands literals, template strings, constants exported from relative files and `JSON.stringify`. A function call, a spread, an unknown name or anything else stops the import with its file and line, so nothing in the checkout is executed.

### What "zero differences" means

For each app, the manifest is turned back into the row the seeder would write and compared field by field. Text, numbers and flags must be identical. `container_config` and `metadata` are JSON, so they're compared by value with object keys sorted (key order in a Docker create body has no meaning) and array order kept. 7 of the 18 configs also come back byte-for-byte; the other 11 differ only in key order.

## Run it

Needs Node 22.18 or newer (TypeScript runs directly, no build step).

```bash
npm install
npm run check                          # typecheck + all tests
npm run import:nomad -- /path/to/fraymus-ultimate   # re-import the catalog from a checkout
FRAYMUS_ULTIMATE_DIR=/path/to/fraymus-ultimate npm test   # also test against a live checkout
```

## Licence

Apache-2.0. Parts are derived from Fraymus Ultimate, which is a modified version of Project NOMAD by Crosstalk Solutions; see `NOTICE` and `CHANGES.md`. This project is not made, endorsed or supported by Crosstalk Solutions.
