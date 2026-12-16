# Fraymus Ultimate Next

Your own offline box: apps, an offline library and maps, chat with local models, agents that ask before they act, memory, media, and a signed record of everything that happened. It runs on one Linux machine with Docker, and you reach it from that machine, your phone or a desktop app on the same network.

This is a ground-up rebuild of [Fraymus Ultimate](https://github.com/eyeoverthink/fraymus-ultimate), itself a modified Project NOMAD. It keeps the original's apps, catalog and data, and rebuilds the rest from the Fraymus systems: agent-exam-platform, ai-creation-studio, the Scott OS workspace, flygnn and fraymus-user-agent. The original repo is only read, never changed.

**Status:** all 16 steps of the plan are built and tested on Linux: 668 tests pass (2 skipped), plus 17 web shell tests and 3 desktop app tests, and the fresh-install and phone checks pass. The checks that need your own hardware (a real Docker install, Ollama with a GPU, a phone) are listed in [`deploy/LIVE-CHECK.md`](deploy/LIVE-CHECK.md).

## What the box does

| Part | What you get | Where it lives |
| --- | --- | --- |
| **Sign-in** | One owner account, made only on the box itself; guest accounts; agent tokens; lockout after failed sign-ins | `packages/core` |
| **App catalog** | The original's 18 apps (Kiwix, Ollama, Jellyfin, Vaultwarden and the rest) and four Fraymus stacks, installed in dependency order, with update and rollback | `catalog/`, `packages/core` |
| **Verified apps** | Apps from your own repos install only with a signed PASS from the agent-exam-platform gate, for that exact image | `catalog/verified/` |
| **Model gateway** | One OpenAI-style endpoint (`/v1/chat/completions`) over Ollama, a LAN server, OpenAI or Gemini. The local-only route never falls back to the cloud | `packages/gateway` |
| **Knowledge** | Search and question answering over your documents and the offline library, plus place lookups from the offline maps | `packages/knowledge` |
| **Agents** | One runtime with approvals: risky steps wait for you, each step has a budget, and nothing replays | `packages/agents` |
| **Memory** | Hindsight for long-term memory and flygnn for learned associations; storing a memory waits for your approval | `packages/memory` |
| **Media** | The Ouroboros renderer: narration and video on Linux, speech through the gateway | `apps/ouroboros-media` |
| **Receipts** | One Ed25519-signed chain of what happened (installs, sign-ins, agent steps, model calls), digests only, never your text | `packages/receipts` |
| **Web app** | Home, Apps, Library, Maps, Chat, Approvals, the Scott OS Workspace and Devices. Installable on a phone; opens offline and says when it can't reach the box | `packages/web` |
| **Phone and desktop** | An HTTPS listener for your local network with the box's own certificate, and a Tauri desktop app that opens only your box | `packages/lan`, `desktop/` |
| **Machine profile** | One file per machine for paths, GPU (NVIDIA, AMD ROCm or CPU) and context sizes, with GPU detection | `packages/machine` |
| **Moving in** | Brings an old Fraymus Ultimate box's apps, settings and chats over from its database dump | `packages/migrate` |

## How it is put together

```
 phone / laptop ──HTTPS :8443──┐
                               ▼
 this machine ──HTTP 127.0.0.1:8380──▶ core ──signed install plans──▶ installer ──▶ Docker
                                        │      (Unix socket only)     (no network)
                                        ├─ SQLite: accounts, sessions, apps, chats, settings
                                        ├─ receipt chain (Ed25519)
                                        └─ gateway ─▶ Ollama / LAN / cloud models
```

- **The core** is one Node process with its own SQLite database. Every route says who may call it (public, guest, agent or owner), and the API document is generated from the same table.
- **The installer** is the only part that can reach Docker. It has no network at all, and it runs only install plans signed by the core.
- **Apps** run in their own containers, under a storage folder the machine profile names.

### Security in short

- The owner account can only be made from the box itself. Sessions use HttpOnly, SameSite=Strict cookies and a CSRF token on every change.
- The core answers only requests addressed to it by name, which blocks DNS rebinding. Plain HTTP stays on 127.0.0.1.
- The network listener is HTTPS only. Its certificate authority is limited to the box's names and private addresses, so even a copied key couldn't pass for any other site.
- The web app's offline copy holds the app's pages only, never anything from `/api/` or `/v1/`.
- Everything the build downloads is pinned: base images by digest, npm by lockfile, Rust by Cargo.lock, and CI actions by commit.

## Install

On a Linux machine with Docker and the compose plugin:

```bash
git clone https://github.com/eyeoverthink/fraymus-ultimate-next.git
cd fraymus-ultimate-next
sudo deploy/install.sh            # installs under /opt/fraymus; run it again to update
```

Then open http://127.0.0.1:8380 on that machine and make the owner account.

- **Run it again any time.** `install.sh` never deletes anything. It writes the machine profile once (`/opt/fraymus/config/machine.json`); after that the file is yours to edit.
- **Coming from Fraymus Ultimate:** dump the old box's database and add `--import nomad.sql` (the steps are at the top of `deploy/install.sh`).
- **Phones and laptops:** add `--lan`, then open **Devices** on the box. It shows the address to use, the certificate to install and the fingerprint to check first.
- **Desktop app:** see [`desktop/README.md`](desktop/README.md). Tagged releases build it for Linux, Windows and macOS.

## Develop

Needs Node 22.18 or newer. TypeScript runs directly, so there is no build step except the web app.

```bash
npm install
npm run check                          # typecheck and every test (core packages and web app)
npm run build:web                      # the web app into packages/web/dist; the core serves it
npm start                              # the core on http://127.0.0.1:8380 (data in ./data)
npm run test:media                     # the media renderer (Python 3.11+, Pillow, pytest, FFmpeg)
npm run check:fresh                    # a fresh Linux install, checked for machine-specific paths
npm run check:phone                    # a stand-in phone installs the web app and signs in over HTTPS
npm run release:reports                # bill of materials and licence report into ./release
npm run machine -- init machine.json   # write this machine's profile (paths, GPU, Ollama, context)
npm run eval:retrieval                 # retrieval against saved baselines (needs Ollama with nomic-embed-text:v1.5)
cargo test --manifest-path desktop/src-tauri/Cargo.toml   # the desktop app's checks
```

CI runs all of these on every pull request ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)). A tag `v*` publishes the images to GitHub's container registry, with a bill of materials, the licence report and the desktop builds attached to the release.

## Repository layout

```
packages/      the box: core, installer, gateway, knowledge, agents, memory, receipts, lan, machine, migrate, web, contracts, release
apps/          the media app (Ouroboros renderer)
catalog/       app manifests, the four stacks, verified-app PASS files, the licence table
desktop/       the Tauri desktop and mobile app
deploy/        compose file, install script, live checks
providers/     model provider definitions for the gateway
scripts/       build, import, checks and release reports
docs/          the build log
```

## More

- [`docs/BUILD-LOG.md`](docs/BUILD-LOG.md): the 16 steps, what each added and what was checked
- [`deploy/LIVE-CHECK.md`](deploy/LIVE-CHECK.md): the checks to run on your own Mac, VPS and phone
- [`catalog/verified/README.md`](catalog/verified/README.md): signing a PASS for an app from your own repos
- [`CHANGES.md`](CHANGES.md) and [`NOTICE`](NOTICE): what came from Fraymus Ultimate and Project NOMAD, and what changed

## Licence

Apache-2.0. Parts are derived from Fraymus Ultimate, which is a modified version of Project NOMAD by Crosstalk Solutions; see `NOTICE` and `CHANGES.md`. This project is not made, endorsed or supported by Crosstalk Solutions. The licences of the apps the catalog installs are in each release's licence report.
