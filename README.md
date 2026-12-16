# Fraymus Ultimate Next

A modern rebuild of [Fraymus Ultimate](https://github.com/eyeoverthink/fraymus-ultimate), built one step at a time from the systems already in the Fraymus ecosystem (agent-exam-platform, ai-creation-studio, Scott OS workspace, flygnn, fraymus-user-agent). The original repo is left untouched; this repo only reads from it.

The full map of the original and the 16-step plan are in the Claude Doc "Fraymus Ultimate: map and modern rebuild plan".

**Status: steps 1 to 14 of 16 are built.** The live checks for steps 4, 5, 7, 8, 9, 10, 11, 12, 13 and 14 still have to run on a machine with Docker or Ollama (`deploy/LIVE-CHECK.md`).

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

## Step 5: the app catalog

| Path | What it is |
| --- | --- |
| `packages/core/src/apps.ts` | Install (dependencies first), start, stop, update, roll back and uninstall, as jobs. The core checks everything a job touches before the first plan goes out, signs each plan just before sending it, and writes a receipt for every outcome |
| `packages/core/src/catalog.ts` | Loads `catalog/apps` and `catalog/stacks`, and checks ids, dependencies and secrets across them |
| `packages/installer/src/service.ts` | Update and rollback, ported from `DockerService.updateContainer`: pull the new image first, swap, wait until it stays up or passes its health check (`_awaitContainerReady`), and put the old version back if it doesn't. A failed install is taken away again (`_cleanupFailedInstallation`); data always stays |
| `packages/import-nomad/src/additions.ts` | What Fraymus Ultimate did for single apps in code, now in their manifests: Kiwix's mini Wikipedia download (now checked against its sha256) and library, Jellyfin's media folders, the Homebox pepper |
| `catalog/stacks/` | The four Fraymus stacks (spine, supply, media, train) as `fraymus-stack/1` files: 14 apps. Secrets the `prep.sh` scripts made are made by the core instead, and each stack gets a network of its own, as before |
| `scripts/live-catalog-check.mts` | The step 5 live check: Kiwix installs, serves its Wikipedia, updates to 3.8.2, rolls back, and a bad tag changes nothing |

New routes (owner only for anything that changes something): `GET /api/installed`, `GET /api/apps/:id/preflight`, `POST /api/apps/:id/{install,update,rollback,start,stop,uninstall}`, `GET /api/stacks`, `POST /api/stacks/:id/install`, `GET /api/jobs`, `GET /api/jobs/:id`, `GET /api/secrets`, `PUT /api/secrets/:scope/:name`. An action answers 202 with a job; `GET /api/jobs/:id` follows it.

New manifest fields, all optional: `secrets` (with `${secret:NAME}` in env values), `stack`, `gpu: "nvidia"`, `healthcheck`, `prepare` (a one-off step in a throwaway container of the same image, before the app starts), `configs` (small read-only files), `hostGateway`, `shmSizeMB`, and `bind` on a port. Install plans gain `update` and `rollback`.

How update works: `POST /api/apps/:id/update` with no body moves to the catalog's version; `{"tag": "3.8.2"}` moves to another tag of the same image. The installer pulls first, so an image that can't be pulled changes nothing. The previous compose file is kept as the way back, so `rollback` works later too, and a second rollback goes forward again.

Not carried over yet: Calibre-Web's empty library (needs the bundled `metadata.db`), the self-signed certificates for Vaultwarden and MeshCore Web (made with openssl outside their images), Ollama's GPU detection, the media stack's `media-worker` (its image is built from a local folder), checking registries for new versions, and the supply stack's optional Docker socket for code-server, which is left out on purpose.

## Step 6: verified apps from your own repos

| Path | What it is |
| --- | --- |
| `packages/core/src/verified.ts` | Reads the agent-exam-platform gate's signed report (Ed25519, `key_id` as in its `signing.py`), checks it against the gate keys this box trusts, and checks it is a `publish` PASS for the sha256 of this exact manifest's canonical JSON |
| `catalog/verified/` | Verified manifests, one folder each, with the gate pass beside it. Agent Factory is pinned to its real `0.1.0` digest |
| `scripts/verified-app-hash.mts`, `scripts/gate-sign-app.py` | The hash the gate signs, and a script that has the gate's own `gate_check` sign it after checking the exam report |
| `scripts/make-gate-fixture.py` | Test passes made by the gate's own code with a throwaway key, so the tests read its real format |

The rule: an app whose image or source is under `eyeoverthink` installs only when a trusted gate signed a PASS for its exact manifest, image digest included. Anything else from your repos stays listed but can't install, and can't be updated to a tag. `GET /api/verified` shows which apps have a PASS and why not; `POST /api/verified` adds one while the box runs (refusals are receipts too). The gate keys come from `FRAYMUS_GATE_PUBLIC_KEY`.

## Step 7: the model gateway

| Path | What it is |
| --- | --- |
| `packages/gateway/src/gateway.ts` | Provider plugins, ported from ai-creation-studio's `server/plugins.mjs` (manifest + `.mjs` code, settings form, secrets kept apart, code loaded only when used), plus `chat(ctx, request)`, routes and fallback rules |
| `packages/gateway/src/net.ts` | Each provider's own `fetch`, held to the network its manifest names (`loopback`, `lan`, `internet`), checked when the connection is made. Cloud metadata addresses are never reachable. Address classes ported from ai-creation-studio's `server/hosts.mjs` |
| `providers/` | Ollama (this machine or your network), any OpenAI-style server on your network (llama.cpp, LM Studio, vLLM, LiteLLM), OpenAI and Gemini with your keys |
| `packages/core/src/models.ts` | `POST /v1/chat/completions` and `GET /v1/models` for agents (Bearer token) and the owner; provider settings and routes for the owner; a `MODEL_RECEIPT` for every call, with no message text in it |

How routing works: a caller names a route (`fraymus-local` is made on first start: Ollama, `llama3.1:8b`, local-only) or `provider/model`. A route tries its listed targets in order. A local-only route may list only providers that stay on your network, so it can't be saved with a cloud provider in it, and it is checked again on every call. A failed provider is never swapped for one the route doesn't list, so nothing reaches the cloud unless you put a cloud provider in that route. `provider/model` has no fallback, and a request a provider calls wrong (4xx) isn't retried elsewhere.

Not yet: streaming answers (`stream: true` is refused for now), embeddings, image and speech (step 12), and encrypting provider keys at rest (they sit in the core's database, in its mode-700 data folder, like app secrets).

## Step 8: the knowledge module

| Path | What it is |
| --- | --- |
| `packages/knowledge/src/retrieval.ts` | Chunking, embedding and search, ported from the original's `RagService` with the same numbers: 3,000-character chunks with 300 overlap, `nomic-embed-text:v1.5` with its prefixes, a candidate net at cosine 0.3, keyword, direct-term and heading boosts, the 0.62 relevance floor, then the 0.85 same-document penalty |
| `packages/knowledge/src/stores.ts` | Where chunks live: `knowledge.db` in the data folder (built-in SQLite, exact cosine, no Qdrant needed), or a Qdrant you already run; and the Ollama embedder |
| `packages/knowledge/src/pipeline.ts` | The RAG pipeline: system prompts, the one-line query rewrite, search with an optional time limit, the optional relevance check, place answers, the library fallback, and the prompt fitted to the model's window |
| `packages/knowledge/src/library.ts`, `place-lookup.ts` | The offline library (Kiwix full-text search) and place questions from the offline maps (PMTiles), ported |
| `packages/knowledge/src/eval/` | `eval:retrieval`: the frozen corpus, the 99 golden questions and the original's saved baselines |
| `packages/core/src/knowledge.ts` | Routes: documents for the owner (`/api/knowledge…`), and search, prompt building (`/api/knowledge/context`), the library and places for agents. Adding, removing or switching off a document leaves a `KNOWLEDGE` receipt with no text in it |

What is checked here: the chunker and the stopword list give the same output as the original's libraries, chunk for chunk; the corpus and settings give the same fingerprint as the newest saved baseline (`b4ebe5dce8699f5d`); fed each baseline question's retrieved documents, the ported metrics give back every baseline number. What needs your machine: the real embeddings. `npm run eval:retrieval` (with `nomic-embed-text:v1.5` pulled into Ollama) runs the 99 questions and fails if any metric is more than 0.01 worse than the baseline.

Embeddings, the library and the maps are reached on this machine or your network only (`FRAYMUS_OLLAMA_URL`, `FRAYMUS_LIBRARY_URL`, `FRAYMUS_MAPS_DIR`, `FRAYMUS_QDRANT_URL`; by default the installed Ollama and Kiwix apps). Not yet: reading PDFs, Word files, EPUBs and ZIM files into the knowledge base (the original's file ingest), and chat answering from `/api/knowledge/context` on its own; the agent runtime in step 9 uses it.

## Step 9: one agent runtime

| Path | What it is |
| --- | --- |
| `packages/agents/src/runtime.ts` | The one runtime. Ouroboros's coordinator (projects with budgets, idempotent jobs, approvals bound to the owner and one step, policy checked when an action runs, no replay of an interrupted action, jobs pinned to their model) rewritten on node:sqlite, with Duet's profiles (duet, grok, dot, claude) and risk levels as the policy and the box's one signed receipt chain |
| `packages/agents/src/tools/`, `src/duet/` | The admin's agent tools, MCP client (HTTP servers, allow-lists, read-only lists), run_shell and Python sandboxes, the agent loop and Duet, ported with their specs |
| `packages/agents/src/skills.ts` | Skills from the agent-exam-platform registry: offered only when registered, gate-passed and unchanged since (the SKILL.md's SHA-256 still matches) |
| `packages/core/src/agents.ts` | Routes for the owner: projects, jobs, Approve or Deny, cancel, the tool table and skills. Agent tokens can't reach them, so an agent can't approve its own action |

Modes: `plan` only reads; `ask` asks before every action; `supervised` asks before high-risk actions; `full` runs them too, except the shell, hardware that moves and MCP tools not marked read-only, which always ask. An unclassified tool never runs. Every queueing, decision, action and result is a receipt, with the arguments and results only as digests.

Not yet: the shell and Python sandboxes in the running box (they need Docker, which only the installer holds), Duet's watchers and its chat thread, and ECS blueprints as compositions.

## Step 10: memory

| Path | What it is |
| --- | --- |
| `packages/memory/src/hindsight.ts` | A client for Hindsight (Vectorize AI, MIT), kept as the installable app `fraymus-memory` in the spine stack: retain, recall and reflect on the shared bank `fraymus` that Claude Code, Codex, Hermes and OpenClaw also use |
| `packages/memory/src/guard.ts` | What never goes into the shared memory: private keys, API keys and tokens, `password=…`, card numbers (Luhn-checked, so timestamps pass), and any of the box's own secrets |
| `packages/memory/src/flygnn.ts` | A client for flygnn's tool interface (your `eyeoverthink/flygnn`, its step 9): an optional association service, never part of recall |
| `packages/memory/src/verify.ts`, `src/flygnn_check.ts` | The spine's `clients/verify.sh` and flygnn's `metrics:serve` as checks against a running service |
| `packages/agents/src/tools/memory.ts` | Runtime tools: `memory_recall`, `memory_reflect`, `flygnn_associate`, `flygnn_predict`, `flygnn_prime` read; `memory_retain` and `flygnn_learn` are high risk and wait for your Approve unless the job runs in full mode |
| `packages/core/src/memory.ts` | `GET /api/memory` (status), `POST /api/memory/retain` (owner), `/recall` and `/reflect` (agents too), `POST /api/flygnn/:tool` (reads for agents, writes owner-only). When the spine stack is installed the core finds Hindsight by name and uses the key it made for it |
| `deploy/flygnn/` | The Dockerfile, a draft manifest and the steps to build, pin, gate-sign and install flygnn as the app `fraymus_flygnn` |

A retain and every flygnn write leave a `MEMORY` receipt with a digest of what was stored, never the text. The core joins the spine network (as the original's `wire-maestro-mcp.sh` attached the admin) so it reaches Hindsight; agent sandboxes don't.

Checked here: retain then recall end to end through the core and the runtime against a Hindsight stand-in, and flygnn's `metrics:serve` checks against a real flygnn server behind the core (same numbers as flygnn's own run: `associate("rain")` 0.715, fingerprint `0d9a0796c144`, P(wet | rain) 0.814 after learning). The live run against your Hindsight is in `deploy/LIVE-CHECK.md`.

## Step 11: the web shell

| Path | What it is |
| --- | --- |
| `packages/web/` | The shell: the AI creation studio's look (top bar, panels, its colours) with seven pages: Home (what waits, apps, memory, models, receipts), Apps (install, start, stop, update), Library (your documents and the offline library), Maps (place questions), Chat (a model route, with your documents), Approvals (what waits, with Approve or Deny and each job's signed receipts) and Workspace (Scott OS) |
| `packages/web/src/entry-server.tsx`, `scripts/build-web.mts` | `npm run build:web`: the bundle, then each page rendered once (signed out) into its own HTML, so it reads before its script runs |
| `packages/core/src/web.ts` | The core serves `packages/web/dist`: GET and HEAD only, nothing outside the folder, and a Content-Security-Policy that allows this origin and nothing else (inline styles only, for React and Scott OS's shadow root) |
| `packages/core/vendor/scott-os/` | The Scott OS workspace from your `eyeoverthink/Scott-OS-v1` (commit 4dd56dc), the same vendored files Agent Factory runs, each checked against VERSION.json |
| `packages/core/src/scott.ts` | Scott OS's server (`mountScottOS`) on `/api/scott/projects/:id/scott/*`, behind the owner sign-in, CSRF and the Host check; ledger, state and key per project in `<data>/scott-os/<id>/` |
| `GET /api/agent/projects/:pid/jobs/:id/receipts` | A job's receipts from the verified chain, for the Approvals page |
| `deploy/user-agent/box.scenarios.json` | fraymus-user-agent scenarios for the box |

Checked here: the shell's 10 tests (`npm run test:web`): 8 against a stand-in core, and 2 against a real core in its own process, where the page makes the owner account, a held `run_shell` shows its INTENT and HELD receipts, Approve runs it, and the Scott OS workspace loads with its chain verified. Scott-OS-v1's shared ScottHost suite passes against the core's routes. fraymus-user-agent against a local box: 4 of 4 scenarios reach their goal and a 7-page visit scores 100/100, with its HTTP driver; its browser driver needs Chromium, which can't be downloaded here (`deploy/LIVE-CHECK.md`).

## Step 12: media

| Path | What it is |
| --- | --- |
| `POST /v1/audio/speech` (core), `Gateway.speech` | OpenAI-style speech through the same routes and rules as chat: providers that don't speak are skipped, a refused request isn't sent anywhere else, a local-only route stays on the local network. The audio comes back with the route, provider and model in headers; the receipt records sizes, never the text |
| `providers/openai-compatible` | Now also speaks: voice servers with the OpenAI API, like Speaches in the media stack, as a route such as `fraymus-voice` |
| `apps/ouroboros-media/` | The Ouroboros storyboard-to-MP4 renderer with narration that works on Linux: the box's voice route first, then espeak-ng, macOS `say`, Windows SAPI |

Checked here: the original media tests pass on Linux, including `test_render_and_shot_reuse`, which failed before because narration needed PowerShell (12 pass, with real espeak-ng too); the speech route against a stand-in voice server. Not yet: images through the gateway (agents still reach ComfyUI directly), and the agents' `synthesize_audio` tool still calls the voice container directly instead of the route.

## Step 13: machine profiles

Everything that differs from one machine to the next is in one file, `machine.json` (`fraymus-machine/1`), read by the core and the installer. The original spread it over compose files that bound model and GPU-lock folders from drive D through WSL, install-script marker files, its settings store and constants.

| Path | What it is |
| --- | --- |
| `packages/contracts/schemas/machine-profile.schema.json` | The profile: data folder and storage root (absolute Linux paths only), `gpu.use` (auto, nvidia, amd, none), the AMD override, Ollama's context length, flash attention, KV cache and keep-alive, a context cap and windows measured per model. Anything left out takes the default |
| `packages/machine/` | GPU detection without lspci (sysfs, ROCm's kfd topology for the exact gfx target, nvidia-smi, Docker's runtimes), the choice of card (ported from DockerService: NVIDIA needs the toolkit, AMD needs ROCm, Intel and none run on the CPU), Ollama's env, the context window per model, and the scanner for machine-specific paths. The original's GPU and AMD override modules and their tests are carried over unchanged |
| App manifests: `gpu: "any"`, `gpuImages.amd`, `tuning: "ollama"` | Ollama now gets the NVIDIA card, or ROCm's build with `/dev/kfd` and `/dev/dri` (and `HSA_OVERRIDE_GFX_VERSION` for cards like the 780M), or the CPU, with the profile's settings. An NVIDIA-only app (ComfyUI) is refused, with the reason, on a machine without a usable NVIDIA card |
| `GET /api/machine` (owner), `GET /api/machine/context?model=` (agent) | The profile, what was detected, which card GPU apps get according to the core and the installer, and the context window a model gets here |
| `npm run machine -- detect | init <file> | check [file]` | Look at this machine, write a profile, check one |
| `npm run check:fresh` | A fresh Linux install in a throwaway folder: clone HEAD, `npm ci`, write a profile, start the core from it alone, render every app for this machine, then read every file for Windows drive paths or WSL drive mounts, and run the clone's tests |

Checked here: 641 tests pass (2 skipped), including the original's GPU and AMD override tests and a scan of every file in the repo; `npm run check:fresh` passes on this Linux workspace (no GPU, so the CPU path). Not checked here: a real NVIDIA or AMD card, and whether Ollama's ROCm image tag matches the CPU one (`deploy/LIVE-CHECK.md`, step 13).

## Step 14: installer and migration

| Path | What it is |
| --- | --- |
| `deploy/install.sh` | Installs the box, or brings it up to date when run again. It never deletes anything: it only makes missing folders and writes a missing machine profile, so data, keys, chats and an edited profile stay as they are. It doesn't install Docker by piping a script; it stops and says how. It starts the core before the installer, so the installer finds the core's key. `--import nomad.sql` brings over an old box |
| `Dockerfile` | Every download pinned: the Node base image, the Docker CLI and the compose plugin by digest (no more unpinned `apk add`), npm packages by the lockfile; `NODE_ENV=production` |
| `packages/migrate/` | Reads a dump of an old box's MySQL database (mysqldump or mariadb-dump, either layout) without a database server: the apps it had installed, custom apps as `fraymus-app/1` manifests, dashboard links, its settings and its chat history with each answer's sources |
| `POST /api/import/nomad`, `GET /api/import`, `POST /api/import/apps/install` (owner) | Import a dump (the same dump twice is refused), see what came over and what happens to each app, then install the old box's catalog apps (dependencies first, one job after another). The old remote Ollama becomes the Ollama provider's address; the context cap, AMD override and flash attention come back as lines for `machine.json`. Custom apps are listed with the reason, since the new box installs only catalog and verified apps |
| `GET/PUT /api/settings`, `/api/chats`, `GET /api/links` (owner) | Settings, saved chats (with their sources) and dashboard links now live in the core's database |
| `scripts/import-install.mts` | The same import from the command line, with the core stopped (the install script runs it for you) |

Checked here: the dump in `packages/migrate/test/fixtures` is real. I ran the original's own 51 migrations and its seeder on MariaDB 10.11, added a used box's apps, settings and chats through its own models and chat service, and dumped it. Importing it gives the same installed apps, every setting, and both chats with all 5 messages, times and sources, checked against what the database itself returned. Running `install.sh` twice against a stand-in Docker keeps every file byte for byte; 654 tests pass (2 skipped). Not checked here: a real Docker install and a dump from your own box (`deploy/LIVE-CHECK.md`, step 14). The Chat page doesn't list saved chats yet; the routes are there.

## Step 15: CI and releases

| Path | What it is |
| --- | --- |
| `.github/workflows/ci.yml` | On every pull request and every push to main: typecheck and all tests, the media renderer's tests, the fresh-install check, the web shell build; then both images are built, the core image is started and must answer `/api/health`, the installer image must have Docker's CLI and compose, the box's compose file must be valid, and each image gets a bill of materials (syft). The reports are kept with the run and shown on its summary page. Every action is pinned to a commit |
| `.github/workflows/release.yml` | On a tag such as `v0.6.0`: the same checks first, then both images pushed to GitHub's container registry next to this repo, and the bill of materials and licence report attached to the GitHub release |
| `catalog/licences.json` | The licence of every app and stack member in the catalog, read from each project's own licence file (address and sha256 of the file as read, 2026-12-16). Two have no licence file: MeshCore Web and Agent Factory are listed as unknown |
| `packages/release/` | Builds the box's bill of materials (CycloneDX 1.5: the npm packages that ship in the core image, the web shell's bundle, the base images, the files carried over from other projects, the host tools the media renderer calls, every catalog image) and the licence report, with a section listing every GPL and AGPL part and what each one means for the box |
| `scripts/release-reports.mts` | `npm run release:reports` writes `release/sbom.cdx.json`, `release/licences.md` and `release/licences.json`; `--image-sbom core=file.json` adds an image's own bill of materials; `--verify-licence-files` fetches each licence file again and checks its sha256 |

Checked here: 658 tests pass (2 skipped), including one that follows every import the core makes at run time and allows only Node's own modules and the packages that ship in the image (this found ajv listed as a build-only package, which `npm ci --omit=dev` would have left out). Both images build from the Dockerfile on this Linux workspace; the core image starts and answers `/api/health`, and the installer image has Docker 28.5.2 and Compose 2.40.3. The licence report lists 12 GPL or AGPL parts: the media renderer's host tools FFmpeg and espeak-ng, Calibre-Web and its image, IT-Tools, Jellyfin, kiwix-serve, Meshtastic Web, ComfyUI, the code-server image, and Homebox and Vaultwarden (AGPL). Browserless is SSPL and Bergamot MPL-2.0; those are listed with their terms too. None of these is linked into the box's own code; each runs as its own program. Not checked here: CI on GitHub itself, which can only run once this code is in its repo.

## Step 16: phone and desktop

| Path | What it is |
| --- | --- |
| `packages/lan/` | The box's own certificate authority and HTTPS certificate (ECDSA P-256), written by the box itself (Node reads certificates but cannot make them). The CA is fenced in with name constraints: it can vouch for the box's names and private network addresses only, so even if its key were copied it could not pass for a bank or any other site on your phone. The server certificate meets Apple's and Chrome's rules (names in subjectAltName, serverAuth, at most 397 days) and is made again when the box's address changes; the CA stays, so phones keep working |
| `packages/core/src/lan.ts` | A second listener for phones and laptops on the local network: HTTPS only, answering only the names and addresses in its certificate. Same sign-in, CSRF token and Host check; the owner account can still only be made on the box. `GET /fraymus-ca.crt` (the CA to install), `GET /api/lan` (addresses and the CA's fingerprint), `GET /api/sessions` and `DELETE /api/sessions/:id` (signed-in devices) |
| `deploy/install.sh --lan` | Turns it on: writes `config/lan.env` once (name `<this machine>.local`), finds this machine's private addresses on every run, and publishes port 8443 to the network. Plain HTTP on 8380 stays on this machine; without `--lan` (or `lan.env`) 8443 does too |
| Devices page | Where to open the box from a phone, the CA's fingerprint to check before installing it, install steps for iPhone, Android, Mac and Windows, and every signed-in device with Sign out |
| The web app | Installable: manifest, icons (`scripts/make-icons.py`), and a service worker that keeps the built shell so the app opens offline and says it can't reach the box. It never keeps anything under `/api/` or `/v1/`, so nothing you see after signing in is stored on the phone |
| `desktop/` | The Tauri app for Linux, Windows and macOS (and, built on your Mac, Android and iOS): one window that opens only your box, see `desktop/README.md`. Release builds for the three desktop systems come from CI, unsigned |
| `scripts/check-phone.mts` | `npm run check:phone`: a stand-in phone that trusts only the box's CA reaches it by name over HTTPS, checks everything Chrome and Safari need to install the app, signs in and finds itself on the Devices page |

Checked here: 668 tests pass (2 skipped), plus 17 web shell tests and 3 desktop app tests; the phone check passes 14 of 14. A certificate the CA signs for another site or a public address is refused in a real TLS handshake, and a phone without the CA cannot connect. The core image, read-only and with no capabilities as in the box, made its CA and answered on its network port, and left out a public address it was given. The desktop app was built here (a 1.9 MB Linux package) and run on a virtual screen: it refused an http address, opened the box over HTTPS with the CA installed in the system, signed in, and showed the Devices page with itself listed (screenshots in the shared folder). Not checked here: a real phone and the Android and iOS builds (`deploy/LIVE-CHECK.md`, step 16).

## Run it

Needs Node 22.18 or newer (TypeScript runs directly, no build step).

```bash
npm install
npm run check                          # typecheck + all tests (the core's and the web shell's)
npm run build:web                      # the web shell into packages/web/dist; the core serves it on /
npm run test:media                     # step 12's renderer (Python 3.11+, Pillow, pytest, FFmpeg)
sudo deploy/install.sh                 # install with Docker, or re-run to update (never deletes data; --import nomad.sql to bring over an old box)
npm run machine -- init /etc/fraymus/machine.json   # this machine's profile (paths, GPU, Ollama, context)
npm start                              # the core on http://127.0.0.1:8380 (data in ./data, or the profile's paths.data with FRAYMUS_MACHINE)
npm run check:fresh                    # step 13: a fresh Linux install, checked for machine-specific paths
npm run release:reports                # step 15: bill of materials and licence report into ./release
sudo deploy/install.sh --lan           # step 16: also answer phones and laptops on this network (HTTPS, port 8443)
npm run check:phone                    # step 16: a stand-in phone installs the web app and signs in over the network
npm run import:nomad -- /path/to/fraymus-ultimate   # re-import the catalog from a checkout
npm run eval:retrieval                 # step 8 against the saved baselines (needs Ollama with nomic-embed-text:v1.5)
FRAYMUS_ULTIMATE_DIR=/path/to/fraymus-ultimate npm test   # also test against a live checkout
FLYGNN_DIR=/path/to/flygnn npm test                       # also run flygnn's metrics:serve checks against a real flygnn
npm run verify:memory -- --url http://127.0.0.1:8890        # step 10: verify.sh against your Hindsight
npm run check:flygnn -- --core http://127.0.0.1:8380 --token-file agent.token   # step 10: flygnn through the core
```

## Licence

Apache-2.0. Parts are derived from Fraymus Ultimate, which is a modified version of Project NOMAD by Crosstalk Solutions; see `NOTICE` and `CHANGES.md`. This project is not made, endorsed or supported by Crosstalk Solutions.
