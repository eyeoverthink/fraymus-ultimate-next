# flygnn as an optional service (step 10)

flygnn's tool interface (`src/server.js` in your private repo `eyeoverthink/flygnn`, its step 9)
runs as the app `fraymus_flygnn`. The core reaches it by name on the app network at
`http://fraymus_flygnn:4183`; it has no host port. Agents get `flygnn_associate`,
`flygnn_predict` and `flygnn_prime` (reads) and `flygnn_learn` (observe or reinforce, high risk:
it waits for your Approve unless the job runs in full mode). It is an association service, not
recall: your LoCoMo run (flygnn step 11) showed it doesn't help recall, so it never feeds
`memory_recall`.

It comes from your own repo, so it installs only with a signed PASS from your agent-exam-platform
gate, like Agent Factory (see `catalog/verified/README.md`). This folder holds what you need:

1. Build and push the image from your flygnn checkout (the commit you want; step 12 is `d133169`):

   ```bash
   docker build -f deploy/flygnn/Dockerfile -t ghcr.io/eyeoverthink/flygnn:0.1.0 /path/to/flygnn
   docker push ghcr.io/eyeoverthink/flygnn:0.1.0
   ```

2. Pin the digest the registry gives back and put the manifest where verified apps live:

   ```bash
   mkdir -p catalog/verified/fraymus_flygnn
   # image becomes ghcr.io/eyeoverthink/flygnn:0.1.0@sha256:<digest>
   cp deploy/flygnn/manifest.json catalog/verified/fraymus_flygnn/manifest.json
   ```

3. Sign its PASS with your gate key (`scripts/gate-sign-app.py`, as in `catalog/verified/README.md`).

Then install it from Apps. To use a flygnn you already run elsewhere instead, set
`FRAYMUS_FLYGNN_URL` (for example `http://192.168.1.20:4183`).

## Checking it

`npm run check:flygnn -- --core http://127.0.0.1:8380 --token-file agent.token --flygnn-dir /path/to/flygnn` runs flygnn's own
`metrics:serve` checks against the running service instead of a server the bench starts itself:
the tool list, `associate("rain")` the same through the core as straight from the service, median
latency under 20 ms, 300 reads at once never changing the learned state, and (with
`--fresh-seed 42` on a new service) the same numbers as the bench network built in-process.
