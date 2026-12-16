# Files carried over or derived from Fraymus Ultimate / Project NOMAD

Apache-2.0 section 4(b): files carried over from those projects, and what changed.

| File here | From | Change |
| --- | --- | --- |
| `LICENSE` | fraymus-ultimate `LICENSE` | Copyright line of the appendix set to this project's owner; the licence text is unchanged |
| `packages/import-nomad/test/fixtures/fraymus-ultimate-0cd5dbf/admin/database/seeders/service_seeder.ts` | fraymus-ultimate `admin/database/seeders/service_seeder.ts` at 0cd5dbf | None. Test fixture, read but never run |
| `packages/import-nomad/test/fixtures/fraymus-ultimate-0cd5dbf/admin/constants/service_names.ts` | fraymus-ultimate `admin/constants/service_names.ts` at 0cd5dbf | None. Test fixture |
| `packages/import-nomad/test/fixtures/fraymus-ultimate-0cd5dbf/admin/constants/kiwix.ts` | fraymus-ultimate `admin/constants/kiwix.ts` at 0cd5dbf | None. Test fixture |
| `catalog/apps/*.json` | Generated from the seeder above | Same data in the `fraymus-app/1` format; storage paths written as `${storage}` |
| `packages/receipts/src/legacy.ts` (`verifyShellReceipts`) | fraymus-ultimate `admin/app/utils/agent_tools/run_shell.ts` (`verifyReceipts`) at 0cd5dbf | Same rule, rewritten; plus the import into the signed chain |
| `packages/receipts/test/fixtures/fraymus-ultimate-run-shell-receipts.jsonl` | Written by fraymus-ultimate's `makeReceipt` at 0cd5dbf | None. Test fixture |

| `packages/installer/src/guard.ts` | fraymus-ultimate `admin/app/services/custom_app_guard.ts` at 0cd5dbf | Storage root passed in instead of read from the environment; `evaluateManifest` added; messages say "the box" instead of "project-nomad" |
| `packages/installer/test/installer.test.ts` (the first 15 tests) | fraymus-ultimate `admin/tests/unit/custom_app_guard.spec.ts` at 0cd5dbf | Same cases, calling the ported functions with the storage root |
| `packages/installer/src/service.ts` (update, rollback, `waitReady`, failed-install cleanup) | fraymus-ultimate `admin/app/services/docker_service.ts` (`updateContainer`, `_awaitContainerReady`, `_cleanupFailedInstallation`) at 0cd5dbf | Same order and safety net, on compose files instead of renamed containers; rewritten |
| `packages/core/src/apps.ts` (dependencies first, one operation per app, update to a tag) | fraymus-ultimate `admin/app/services/docker_service.ts` at 0cd5dbf | Rewritten as signed plans and jobs |
| `packages/import-nomad/src/additions.ts` | fraymus-ultimate `admin/app/services/docker_service.ts` (`_runPreinstallActions__KiwixServe`, `__Jellyfin`, `_resolveHomeboxPepper`) at 0cd5dbf | Same effect, as manifest fields; the ZIM download is now checked against its sha256 |
| `catalog/stacks/*.json` | fraymus-ultimate `fraymus-spine/`, `fraymus-supply/`, `fraymus-media/`, `fraymus-train/` (`docker-compose.yml`, `prep.sh`) at 0cd5dbf | Same images, ports, volumes and env as manifests; secrets made by the core; container names used as host names; data under the storage root; media-worker and the supply Docker-socket overlay left out |
| `catalog/stacks/spine.json` (config contents) | fraymus-ultimate `fraymus-spine/litellm_config.yaml`, `init-pgvector.sql`, `init-hindsight.sh` at 0cd5dbf | None; carried as file contents |

`packages/receipts/src/chain.ts` is ported from the Scott OS workspace (`src/chain.ts`), a Fraymus project by the same owner; it is not NOMAD code.

`packages/core/src/host.ts` is adapted from chandra-fraymus (`server/local-http.js`, `allowedHost`), a Fraymus project by the same owner; it is not NOMAD code.

`packages/core/src/verified.ts` reads the report format written by agent-exam-platform's `src/fraymus/signing.py` and `gate.py` (a Fraymus project by the same owner, not NOMAD code); `scripts/gate-sign-app.py` and `scripts/make-gate-fixture.py` call that gate.

`packages/gateway/src/gateway.ts` and `net.ts` port the provider plugin layer and address classes of ai-creation-studio (`server/plugins.mjs`, `server/hosts.mjs`), a Fraymus project by the same owner, not NOMAD code.
