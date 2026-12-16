# Step 4 live check (on a machine with Docker)

Docker can't run where step 4 was built, so this part was not run there. Everything below needs
Docker Engine with the compose plugin, on Linux, macOS (Docker Desktop) or WSL2.

```bash
# 1. Folders the box uses. The core runs as uid 1000.
sudo mkdir -p /opt/fraymus/core /opt/fraymus/installer /opt/fraymus/storage
sudo chown 1000:1000 /opt/fraymus/core

# 2. Build both images and start the core first, so its public key exists before the installer mounts it.
docker compose -f deploy/compose.yml build
docker compose -f deploy/compose.yml up -d core
ls /opt/fraymus/core/keys/receipts.pub
docker compose -f deploy/compose.yml up -d installer

# 3. Sign install, stop and start plans for Kiwix with the core's key, send them to the installer,
#    and check a plan signed by another key is refused.
docker exec fraymus_core node --disable-warning=ExperimentalWarning scripts/live-install-check.mts nomad_kiwix_server /opt/fraymus/storage

# 4. Kiwix answers (it serves an empty library until a ZIM file is added).
curl -sI http://127.0.0.1:8090 | head -1
docker ps --filter label=fraymus.app

# 5. The core has no Docker socket; the installer has no network.
docker inspect fraymus_core --format '{{range .Mounts}}{{.Source}} {{end}}'
docker inspect fraymus_installer --format '{{.HostConfig.NetworkMode}}'
```

What passing looks like: `install: HTTP 200, done`, `stop: HTTP 200, done`, `start: HTTP 200, done`,
`forged plan: HTTP 403, refused (...does not trust)`, an `HTTP/1.1 200` (or 302) from port 8090, no
`docker.sock` in the core's mounts, and `none` for the installer's network mode.

To remove the test app: `docker compose -p fraymus-app-nomad_kiwix_server down` (its data in
/opt/fraymus/storage/zim stays).

# Step 5 live check: Kiwix from the catalog

After the step 4 check, with the core and installer running (rebuild both images first:
`docker compose -f deploy/compose.yml up -d --build`). Remove step 4's test Kiwix if it is still
there, so the core installs it itself: `docker compose -p fraymus-app-nomad_kiwix_server down`.

```bash
# 1. Make the owner account (once), from this machine.
curl -s -X POST http://127.0.0.1:8380/api/setup -H 'content-type: application/json' \
  -d '{"username":"vaughn","password":"<at least 12 characters>"}'

# 2. Install Kiwix through the core, update it to 3.8.2, roll back to 3.8.1, and try a tag
#    that doesn't exist. Each step goes core → signed plan → installer → docker compose.
docker exec -e FRAYMUS_OWNER=vaughn -e FRAYMUS_PASSWORD='<that password>' fraymus_core \
  node --disable-warning=ExperimentalWarning scripts/live-catalog-check.mts

# 3. Look at it yourself.
open http://127.0.0.1:8090        # or visit it in a browser on that machine
ls /opt/fraymus/storage/zim       # wikipedia_en_100_mini_2026-01.zim and kiwix-library.xml
```

What passing looks like: five `PASS` lines and `All 5 checks passed.` Kiwix's first install
downloads the mini Wikipedia (about 4.5 MB) from the fraymus-ultimate repo on GitHub and checks
its sha256 before using it. If that repo is private, the download fails and the install says so;
copy `install/wikipedia_en_100_mini_2026-01.zim` from your checkout into
`/opt/fraymus/storage/zim/` and run the check again (the download is skipped when the file is
there).

The update step pulls `ghcr.io/kiwix/kiwix-serve:3.8.2`; the failed update must leave 3.8.1
running and the page still up.

# Step 6 live check: Agent Factory with your gate's PASS

1. Sign the PASS with your gate key, as `catalog/verified/README.md` shows. It writes
   `catalog/verified/nomad_agent_factory/gate-pass.json`.
2. Start the core with your gate's public key: `FRAYMUS_GATE_PUBLIC_KEY=<base64> docker compose -f deploy/compose.yml up -d --build`.
3. Check and install:

```bash
curl -s -b cookies http://127.0.0.1:8380/api/verified          # nomad_agent_factory: verified true
# install as in step 5, then:
docker inspect nomad_agent_factory --format '{{.Config.Image}}'   # …agent-factory:0.1.0@sha256:d6831968…
curl -sI http://127.0.0.1:8510 | head -1
```

Passing: Agent Factory shows as verified, installs, and runs the pinned image. Change one hex
character of the digest in `manifest.json` and restart the core: it shows as not verified and the
install is refused.

# Step 7 live check: chat through the gateway with Ollama

Needs Ollama on the machine with a model pulled (`ollama pull llama3.1:8b`). Inside Docker,
"this machine" is the container, so give the core Ollama's address on your network.

```bash
# As the owner (cookie and CSRF from sign-in), point the Ollama provider at it:
curl -s -X PUT http://127.0.0.1:8380/api/providers/ollama/settings -b cookies \
  -H 'content-type: application/json' -H "x-csrf-token: $CSRF" \
  -d '{"values":{"baseUrl":"http://<your machine LAN address>:11434"}}'
curl -s http://127.0.0.1:8380/api/providers/ollama/health -b cookies

# Make an agent token (POST /api/tokens), then chat as that agent:
curl -s http://127.0.0.1:8380/v1/chat/completions -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"model":"fraymus-local","messages":[{"role":"user","content":"Say hi in five words."}]}'

# Stop Ollama and ask again: a 503 that says the route is local-only and nothing was sent anywhere else.
```

# Step 8 live check: retrieval against the saved baselines

Needs Node 22.18+ and Ollama with the embedding model (`ollama pull nomic-embed-text:v1.5`). No
Docker and no Qdrant: the eval keeps its chunks in memory.

```bash
npm install
npm run eval:retrieval                                   # Ollama on 127.0.0.1:11434
npm run eval:retrieval -- --ollama http://<address>:11434 --report step8-retrieval.json
```

Passing: it reports corpus fingerprint `b4ebe5dce8699f5d` (a saved baseline matches), ingests 34
documents as 306 chunks, prints each metric beside the baseline, and ends with "Every metric is
within 0.01 of the baseline or better" (exit 0). It exits 1 and marks the metric WORSE when one
moves more than 0.01 the wrong way.

Then the knowledge routes in the running core:

```bash
curl -s -X POST http://127.0.0.1:8380/api/knowledge/documents -b cookies \
  -H 'content-type: application/json' -H "x-csrf-token: $CSRF" \
  -d '{"source":"notes/water.md","text":"Boil water for one minute; at high altitude, three minutes."}'
curl -s -X POST http://127.0.0.1:8380/api/knowledge/search -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"query":"how long do I boil water at altitude?"}'
```

Passing: the search returns the water note with a score above 0.62 and its citation.

# Step 9 live check: an agent job with an approval

Needs the step 7 setup (Ollama reachable, `fraymus-local` working). Signed in as the owner:

```bash
H=(-b cookies -H 'content-type: application/json' -H "x-csrf-token: $CSRF")
PID=$(curl -s -X POST http://127.0.0.1:8380/api/agent/projects "${H[@]}" -d '{"title":"Check","budget":20}' | jq -r .id)
JOB=$(curl -s -X POST http://127.0.0.1:8380/api/agent/projects/$PID/jobs "${H[@]}" \
  -d '{"text":"What does my knowledge base say about boiling water?","model":"fraymus-local"}' | jq -r .id)
curl -s http://127.0.0.1:8380/api/agent/projects/$PID/jobs/$JOB -b cookies | jq '{status, reply, steps: [.steps[] | {tool, status}]}'
```

Passing: the job ends `done` with an answer, its steps show the tools the model used, and
`/api/agent/tools` shows `run_shell` as ask (or deny) for every profile and mode. A job queued with
`"tool":"mcp__<server>__<a tool not marked read-only>"` waits in `approval` until you POST
`/decide` with `{"step": "<its id>", "approve": true}`.

# Step 10 live check: Hindsight and flygnn

Needs the spine stack installed from Apps (it brings Hindsight as `fraymus-memory`, with the keys
the core made for it) and the box's compose file restarted once, so the core joins the spine
network. The core finds Hindsight by itself; `GET /api/memory` shows `"healthy": true`.

```bash
# The key the core made for Hindsight lives only in the core's database. Write it to a file
# that only you can read (never paste it into a command line):
sqlite3 /opt/fraymus/core/core.db "SELECT value FROM app_secrets WHERE scope='spine' AND name='HINDSIGHT_API_KEY'" > ~/.hindsight.key
chmod 600 ~/.hindsight.key

# verify.sh, ported: health, the key enforced, retain then recall of a marker; then the same recall
# through the core with an agent token (POST /api/tokens).
FRAYMUS_MEMORY_API_KEY_FILE=~/.hindsight.key npm run verify:memory -- \
  --url http://127.0.0.1:8890 --core http://127.0.0.1:8380 --token-file ~/agent.token
```

Passing: every line says pass and the last says `memory: PASS`. Hindsight's first retain can take a
few minutes while it downloads its local embedding model.

flygnn: build, pin and sign it as in `deploy/flygnn/README.md`, install it from Apps, then

```bash
npm run check:flygnn -- --core http://127.0.0.1:8380 --token-file ~/agent.token \
  --flygnn-dir /path/to/flygnn --fresh-seed 42     # leave out --fresh-seed once it has learned anything
```

Passing: `flygnn: PASS` (tool list, the same answers through the core as from flygnn, median under
20 ms, 300 reads at once without changing what it learned). Then an agent job that stores a memory
waits for you: queue `{"tool":"memory_retain","args":{"content":"Step 10 live check passed."}}` and
it stays in `approval` until you Approve it.

# Step 11 live check: the web shell in a real browser

The tests here drive the pages in jsdom and the user agent drives them over plain HTTP. A real
browser needs Chromium, which my workspace can't download. On your Mac or VPS:

```bash
npm install && npm run build:web && npm start        # the core serves the shell on http://127.0.0.1:8380
# In a fraymus-user-agent checkout (npx playwright install chromium, once):
node src/cli.mjs scenario /path/to/fraymus-ultimate-next/deploy/user-agent/box.scenarios.json --browser
node src/cli.mjs visit http://127.0.0.1:8380/ --browser --max-pages 10
```

Passing: 4 of 4 scenarios reach their goal, and the visit finds nothing serious (no page crash,
console error or blocked request; the CSP refuses anything from another origin). Then sign in
yourself and look at Approvals and Workspace.

# Step 12 live check: narration through the box's voice

Install the media stack from Apps (it brings Speaches). Point the OpenAI-style provider at it and
make a voice route, signed in as the owner:

```bash
curl -s -X PUT http://127.0.0.1:8380/api/providers/openai-compatible/settings "${H[@]}" \
  -d '{"values":{"baseUrl":"http://fraymus-speaches:8000/v1"}}'
curl -s -X PUT http://127.0.0.1:8380/api/model-routes/fraymus-voice "${H[@]}" \
  -d '{"localOnly":true,"targets":[{"provider":"openai-compatible","model":"speaches-ai/Kokoro-82M-v1.0-ONNX"}]}'
curl -s -X POST http://127.0.0.1:8380/v1/audio/speech -H "authorization: Bearer $(cat ~/agent.token)" \
  -H 'content-type: application/json' -d '{"model":"fraymus-voice","input":"Hello from the box.","voice":"af_heart"}' -o hello.wav
FRAYMUS_VOICE_URL=http://127.0.0.1:8380 FRAYMUS_VOICE_TOKEN_FILE=~/agent.token npm run test:media
```

Passing: `hello.wav` plays, and the media tests pass with the real voice (use the model name your
Speaches lists under `/v1/models`).

# Step 13 live check: the machine profile on a machine with a GPU

On each machine (your Mac's Linux VM or the VPS, and the PC with the graphics card):

```bash
npm run machine -- detect                                    # what it finds, and which card GPU apps get
sudo mkdir -p /opt/fraymus/config
sudo npm run machine -- init /opt/fraymus/config/machine.json --name "$(hostname)"
npm run machine -- check /opt/fraymus/config/machine.json
npm run check:fresh                                          # a fresh install in a throwaway folder
docker compose -f deploy/compose.yml up -d --build           # both containers read /opt/fraymus/config
docker logs fraymus_installer | head -3                      # "GPU apps run on nvidia" (or amd, or cpu) and why
```

Then install the AI Assistant (Ollama) from Apps, and:

- NVIDIA: `docker exec nomad_ollama nvidia-smi` lists the card, and `docker logs nomad_ollama` shows CUDA.
- AMD: the container runs `ollama/ollama:0.33.3-rocm` (check that tag exists on Docker Hub first; if Ollama names it differently, change `gpuImages.amd` in `packages/import-nomad/src/additions.ts` and re-import), `docker logs nomad_ollama` shows ROCm, and a 780M gets `HSA_OVERRIDE_GFX_VERSION=11.0.0`.
- Every machine: `curl -s http://127.0.0.1:8380/api/machine` (signed in) shows the same card from the core and the installer, and `docker inspect nomad_ollama` has `OLLAMA_CONTEXT_LENGTH` from the profile.

Passing: `check:fresh` ends with every line PASS, the card is the one you expect, and nothing anywhere names a Windows drive (`npm run machine -- check` exits 0).

# Step 14 live check: install twice, and bring over your old box

On a Linux machine with Docker (the VPS, or a Linux VM on the Mac):

```bash
sudo deploy/install.sh                     # first install; open http://127.0.0.1:8380 and make the owner
sudo deploy/install.sh                     # again: "Kept your machine profile", and the owner can still sign in
```

Then on the old Fraymus Ultimate box (WSL2 on the PC):

```bash
docker exec nomad_mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" nomad' > nomad.sql
```

Copy `nomad.sql` over, and on the new box:

```bash
sudo deploy/install.sh --import nomad.sql --old-storage /opt/project-nomad/storage
sudo deploy/install.sh --import nomad.sql   # again: "imported before; nothing changed"
```

Passing: the import lists the apps your old box had, Settings has its values, `GET /api/chats` has its
chats with their messages, and `POST /api/import/apps/install` installs the same catalog apps. If you
want the new box to keep using the old box's files (the Wikipedia library, maps, Jellyfin media), set
`paths.storage` in `/opt/fraymus/config/machine.json` to the old storage folder before installing the
apps, and stop the old box's containers first so the names are free.

## Step 15: CI and releases

Once this code is in its GitHub repo, open any pull request and wait for the CI check.

Passing: both jobs are green; the run's summary page shows the licence report with its "GPL and AGPL parts"
section; the run's files include `sbom.cdx.json`, `sbom-core-image.cdx.json`, `sbom-installer-image.cdx.json`
and `licences.md`. For a release, push a tag (`git tag v0.6.0 && git push origin v0.6.0`): the release
page then carries the same files and the two images appear under the repo's Packages.

## Step 16: phone and desktop

On the box (the machine, not a VM without a network bridge):

```bash
sudo deploy/install.sh --lan
```

Open http://127.0.0.1:8380/devices on the box and note the address and the fingerprint.

On your iPhone or Android phone, on the same Wi-Fi:

1. Open `https://<address>/fraymus-ca.crt` (the browser warns once: the phone doesn't trust the box yet). Install it as the Devices page says, after checking that its fingerprint matches the one on the box's screen.
2. Open `https://<address>/` again: no warning now. Sign in.
3. iPhone: Share › Add to Home Screen. Android: menu › Install app.
4. Open Fraymus from the home screen. Turn Wi-Fi off and open it again: it opens and says it can't reach the box.

Passing: the app installs, opens full screen with its icon, reaches the box after signing in, and the
Devices page on the box lists the phone ("iPhone, Safari" or "Android, Chrome", over the network). Sign
it out there: the phone is asked to sign in again.

Desktop: download the build for your system from the release (or build it, `desktop/README.md`), install
the box's certificate on the computer as the Devices page says, open Fraymus and type the box's address.
