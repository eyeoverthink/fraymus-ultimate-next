# Verified apps

Apps built from your own repos (image or source under `eyeoverthink`) install only with a signed
PASS from the agent-exam-platform gate, signed for the exact manifest in this folder. The image is
pinned by digest, so the PASS covers the exact image too. Change one character of the manifest
(the digest included) and the PASS no longer fits.

One folder per app:

- `manifest.json`: the `fraymus-app/1` manifest, image pinned as `name:tag@sha256:…`.
- `gate-pass.json`: the gate's signed report (scope `publish`), made by you with your gate key.

`nomad_agent_factory/manifest.json` pins `ghcr.io/eyeoverthink/agent-factory:0.1.0` to the digest
GitHub's registry served for that tag on 2026-12-16. It has no `gate-pass.json` yet: the PASS is
yours to sign.

## Signing a PASS

```bash
# The hash the gate signs (sha256 of the manifest's canonical JSON)
node --disable-warning=ExperimentalWarning scripts/verified-app-hash.mts catalog/verified/nomad_agent_factory/manifest.json

# The gate signs it, using its own gate_check, after checking the exam report it rests on
FRAYMUS_SIGNING_KEY_FILE=/path/to/your/gate/private.key python3 -I scripts/gate-sign-app.py \
  /path/to/agent-exam-platform \
  catalog/verified/nomad_agent_factory/manifest.json \
  /path/to/agent-exam-platform/exam/results/factory-receptionist/report.json \
  catalog/verified/nomad_agent_factory/gate-pass.json
```

Then give the core the gate's public key: `FRAYMUS_GATE_PUBLIC_KEY=<base64>` (or
`FRAYMUS_GATE_PUBLIC_KEY_FILE`). Without a trusted key, no app from your repos installs.

You can also add one while the box runs: `POST /api/verified` with `{"manifest": …, "gatePass": "…"}`
(owner only). It is checked the same way, kept in the core's database, and checked again on every start.
