# Fraymus Ultimate Next

A modern rebuild of [Fraymus Ultimate](https://github.com/eyeoverthink/fraymus-ultimate), built one step at a time from the systems already in the Fraymus ecosystem (agent-exam-platform, ai-creation-studio, Scott OS workspace, flygnn, fraymus-user-agent). The original repo is left untouched; this repo only reads from it.

The full map of the original and the 16-step plan are in the Claude Doc "Fraymus Ultimate: map and modern rebuild plan".

**Status: steps 1 to 4 of 16 are built.** Step 4's live install check still has to run on a machine with Docker (`deploy/LIVE-CHECK.md`).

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

## Step 2: one receipt chain

| Path | What it is |
| --- | --- |
| `packages/receipts/src/chain.ts` | The signed chain, ported from the Scott OS workspace (same scheme as Agent Factory's ledger): canonical JSON, SHA-256, `prevHash` links, Ed25519 signatures. Adds saved keys, canonical-base64 signatures and a strict one-way-to-write log line |
| `packages/receipts/src/log.ts` | A receipt log on disk (JSON lines, mode 600), appended in order under concurrent writes, refused on open if it doesn't verify |
| `packages/receipts/src/legacy.ts` | Checks a Fraymus Ultimate run_shell receipt log with the same rule as `run_shell.ts`, then imports it: one signed `TOOL_RESULT` record per old receipt, naming the old receipt's hash at its original time |
| `packages/receipts/test/fixtures/fraymus-ultimate-run-shell-receipts.jsonl` | Five receipts written by Fraymus Ultimate's own `makeReceipt` (rebuild with `scripts/make-run-shell-fixture.mts`) |

What the tests check: a 1,000-record chain verifies; changing any single byte of a log fails (every byte of a 4-record log, and 300 spread-out bytes of the 1,000-record log); removing, reordering, adding a field or signing with another key fails; a saved key reloads and continues the chain; and the sample run_shell log imports and verifies, while an edited one is refused before anything is imported.

One limit to know: a chain alone can't tell that its newest records were cut off. The head hash has to be kept somewhere else too; step 3 will keep it in the core's database.

## Step 3: the core server, with sign-in

| Path | What it is |
| --- | --- |
| `packages/core/src/server.ts` | `createCore()`: one Node process, built-in `node:sqlite`, no MySQL, Redis or native modules. Listens on 127.0.0.1 and refuses any other address unless `allowRemote` is set |
| `packages/core/src/auth.ts` | scrypt passwords, sessions (only a hash of the cookie is stored), agent tokens, sign-in lockout |
| `packages/core/src/routes.ts` | The 16 routes, each naming the least role that may call it (public, guest, agent, owner) and the JSON Schema its body must match |
| `packages/core/src/openapi.ts` | The OpenAPI 3.1 document, generated from the same route table |
| `packages/core/src/anchor.ts` | The step 2 receipt chain, with its newest record kept in the database, so a log with records cut off the end stops the core from starting |

How access works:

- **First run:** `POST /api/setup` makes the owner. It works once, and only from this machine.
- **Sessions:** an HttpOnly, SameSite=Strict cookie. Every change also needs the `X-CSRF-Token` from sign-in, a JSON body, and no foreign Origin.
- **Roles:** guest (read the catalog), agent (guest plus the receipt head; uses `Authorization: Bearer fut_…` tokens the owner makes), owner (everything).
- **Lockout:** 5 wrong passwords for one name from one address lock it for 15 minutes. A wrong name and a wrong password get the same answer.
- **Receipts:** making the owner, sign-ins, sign-outs, lockouts, new guests and token changes are signed `ACCESS` records on the chain.

Only health, setup and sign-in are public. The tests call every other route without a session, with a forged cookie and with a fake token, and expect 401 each time; they also check that the API document lists exactly the routes the server has.

## Step 4: the installer service

| Path | What it is |
| --- | --- |
| `packages/installer/src/guard.ts` | The safety check for app installs, ported from Fraymus Ultimate's `custom_app_guard.ts` (same bind-mount and image rules), plus whole-manifest checks: Docker settings it can't pass on, the box's own ports, volume options |
| `packages/installer/src/plan.ts` | Signed install plans (`fraymus-install-plan/1`): the core signs with its receipt key; the installer checks the key, the signature, a 5-minute window and that the plan was never used before |
| `packages/installer/src/compose.ts` | One manifest to one Compose project, with `$` escaped so a value can't pull in a variable |
| `packages/installer/src/service.ts` | Carries out plans one at a time: install, start, stop, uninstall (uninstall keeps the app's data) |
| `packages/installer/src/http.ts` | Its only door: `POST /v1/plans` over a Unix socket, mode 600 |
| `deploy/compose.yml`, `Dockerfile` | The box: the core (no Docker socket, published on 127.0.0.1 only) and the installer (the only container with the socket, no network at all) |

A plan is refused if it is unsigned, signed by another key, changed after signing, expired, dated in the future, valid for too long, or already used. A correctly signed plan is still refused if the app asks for the Docker socket, a system folder or the box's own files. Warnings (a moving tag, an unknown registry, a path outside storage) need the owner's `force`; a block never yields to it. Docker runs through an argument list, never a shell.

The core writes `keys/receipts.pub` next to its key, and the installer is given only that file.

## Run it

Needs Node 22.18 or newer (TypeScript runs directly, no build step).

```bash
npm install
npm run check                          # typecheck + all tests
npm start                              # the core on http://127.0.0.1:8380 (data in ./data)
npm run import:nomad -- /path/to/fraymus-ultimate   # re-import the catalog from a checkout
FRAYMUS_ULTIMATE_DIR=/path/to/fraymus-ultimate npm test   # also test against a live checkout
```

## Licence

Apache-2.0. Parts are derived from Fraymus Ultimate, which is a modified version of Project NOMAD by Crosstalk Solutions; see `NOTICE` and `CHANGES.md`. This project is not made, endorsed or supported by Crosstalk Solutions.
