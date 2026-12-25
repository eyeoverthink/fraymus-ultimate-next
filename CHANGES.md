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

| `packages/knowledge/src/{library_text,places,pmtiles,rag_prompt,context_window,context_budget,token_estimate,relevance_judge,structured_output,terrain_tiles}.ts`, `src/eval/{corpus_source,generation_metrics,golden_set,report,retrieval_metrics}.ts` | fraymus-ultimate `admin/app/utils/` (same names) at 0cd5dbf | Import paths only (`.ts`, local types) |
| `packages/knowledge/src/maps.ts`, `src/relevance.ts` | fraymus-ultimate `admin/app/middleware/maps_cors_middleware.ts`, `admin/inertia/lib/global_map_banner.ts`, `admin/app/utils/misc.ts` (`parseMinRelevance`, `applyRelevanceFloor`) at 0cd5dbf | The helpers only, without the AdonisJS middleware; `mapCorsHeaders` added |
| `packages/knowledge/src/retrieval.ts` | fraymus-ultimate `admin/app/services/rag_service.ts` (`embedAndStoreText`, `searchSimilarDocuments`, `rerankResults`, `applySourceDiversity`, query expansion) at 0cd5dbf | Same numbers and order; the embedder and vector store are interfaces; @chonkiejs/core's character chunker rewritten in place, checked chunk for chunk against the library |
| `packages/knowledge/src/pipeline.ts` | fraymus-ultimate `admin/app/services/rag_pipeline_service.ts`, `relevance_judge_service.ts` at 0cd5dbf | Same steps; outside calls are dependencies; the slow-search back-off belongs to the instance instead of the class |
| `packages/knowledge/src/library.ts`, `src/place-lookup.ts` | fraymus-ultimate `admin/app/services/library_search_service.ts`, `place_lookup_service.ts` at 0cd5dbf | The library's address and fetch are given to it; caches belong to the instance; a `..` path from the library's suggestions is refused |
| `packages/knowledge/src/prompts.ts` | fraymus-ultimate `admin/constants/ollama.ts` (`SYSTEM_PROMPTS.default`, `rag_context`, `relevance_check`, `query_rewrite`, RAG limits) at 0cd5dbf | None |
| `packages/knowledge/src/eval/run.ts` | fraymus-ultimate `admin/app/services/eval_retrieval_service.ts`, `eval_corpus_service.ts`, `eval_report_service.ts` (`fromRetrieval`) at 0cd5dbf | Same run and report; reads the fixtures from this package |
| `packages/knowledge/test/*.test.ts` (all but `pipeline`, `retrieval`, `library`, `eval_baseline`) | fraymus-ultimate `admin/tests/unit/*.spec.ts` (same names) at 0cd5dbf | Import paths only |
| `packages/knowledge/test/pipeline.test.ts` | fraymus-ultimate `admin/tests/unit/rag_retrieval_toggle.spec.ts`, `library_fallback.spec.ts` at 0cd5dbf | Japa to node:test, same cases; two added |
| `packages/knowledge/eval/` (corpus, goldens, baselines, `README-original.md`) | fraymus-ultimate `admin/tests/eval/` at 0cd5dbf | None. The corpus files carry their own sources and licences in their headers (Project Gutenberg texts: public domain; Python tutorial: PSF License v2; MDN: CC-BY-SA 2.5) |

| `packages/agents/src/tools/*.ts`, `src/agent_media.ts`, `src/agent_media_md.ts` | fraymus-ultimate `admin/app/utils/agent_tools/` (same names), `admin/app/utils/agent_media.ts`, `admin/inertia/lib/agent_media_md.ts` at 0cd5dbf | Import paths; parameter properties written out (the code runs without a build step) |
| `packages/agents/src/duet/*.ts` | fraymus-ultimate `admin/app/utils/duet/` at 0cd5dbf | Same; `gateway.ts` posts with fetch instead of the openai package and can use the box's own gateway |
| `packages/agents/test/*.test.ts` (all but `runtime`) | fraymus-ultimate `admin/tests/unit/*.spec.ts` (same names) at 0cd5dbf | Import paths only |
| `packages/agents/src/runtime.ts`, `test/runtime.test.ts` | fraymus-ultimate `fraymus-ouroboros/spine/runtime.py`, `spine/tools.py` (`policy`), `tests/test_runtime.py` at 0cd5dbf | Rewritten in TypeScript on node:sqlite with Duet's profiles and risk levels; the Python test cases rewritten for it |

| `packages/memory/src/verify.ts` | fraymus-ultimate `fraymus-spine/clients/verify.sh` at 0cd5dbf | Rewritten in TypeScript; returns each check with pass or fail; any recall hit counts, as the script printed them |
| `packages/memory/test/fake_hindsight.ts` | fraymus-ultimate `admin/tests/unit/hindsight_mcp.spec.ts` (`hindsightLike`) at 0cd5dbf | A REST stand-in instead of the MCP one |
| `deploy/compose.yml` (spine network) | fraymus-ultimate `fraymus-spine/wire-maestro-mcp.sh` (attaching the admin to `fraymus-spine`) at 0cd5dbf | Declared in the box's compose file instead of a root script |

| `apps/ouroboros-media/media.py` | fraymus-ultimate `fraymus-ouroboros/apps/media.py` at 0cd5dbf | Narration: the box's voice route, espeak-ng, macOS `say`, then Windows SAPI (was SAPI only); the voice's name in the audio cache key comes from the voice used |
| `apps/ouroboros-media/tests/test_media.py` | fraymus-ultimate `fraymus-ouroboros/tests/test_media.py` at 0cd5dbf | Imports from this folder; `test_render_and_shot_reuse` narrates through a stand-in voice route; voice tests added |

| `packages/machine/src/gpu_model.ts`, `src/amd_hsa_override.ts` | fraymus-ultimate `admin/app/utils/gpu_model.ts`, `amd_hsa_override.ts` at 0cd5dbf | None (a header line); the override's "KV" value is the profile's `gpu.amdHsaOverride` |
| `packages/machine/test/gpu_model.test.ts`, `test/amd_hsa_override.test.ts` | fraymus-ultimate `admin/tests/unit/gpu_model.spec.ts`, `amd_hsa_override.spec.ts` at 0cd5dbf | Import paths only |
| `packages/machine/src/detect.ts` | fraymus-ultimate `admin/app/services/docker_service.ts` (`_detectGPUType`, the AMD branch of the Ollama install) and `install/install_nomad.sh` (GPU detection, the AMD codename table) at 0cd5dbf | Rewritten: reads sysfs and ROCm's kfd topology instead of lspci and marker files; the codename table is kept as a fallback |
| `packages/machine/src/profile.ts` (`ollamaEnv`), `packages/installer/src/compose.ts` (GPU) | fraymus-ultimate `admin/app/services/docker_service.ts` (Ollama env, NVIDIA DeviceRequests, ROCm image and devices) and `admin/constants/ollama.ts` (8192, 15m) at 0cd5dbf | Values from the machine profile instead of the KV store and constants; Compose `deploy` and `devices` instead of Docker API host config |
| `packages/machine/src/context.ts` | fraymus-ultimate `admin/app/services/context_window_service.ts` at 0cd5dbf | Cap and measured windows from the profile (was `ai.contextWindow` and `NOMAD_CONTEXT_OVERRIDES`); memory from the detected card or the profile's RAM share |
| `apps/ouroboros-media/media.py` (`font`) | fraymus-ultimate `fraymus-ouroboros/apps/media.py` at 0cd5dbf | Fonts found on Linux, macOS and through WINDIR instead of fixed drive-letter paths |

| `packages/migrate/test/fixtures/nomad-install.sql` | Made by fraymus-ultimate's own `admin/database/migrations/*`, `database/seeders/service_seeder.ts`, models and `ChatService` at 0cd5dbf, run on MariaDB 10.11 and dumped with mariadb-dump | None. Test fixture; the used box's apps, settings and chats were added by `make-fixture.seeder.ts.txt` beside it |
| `packages/migrate/src/nomad.ts` | fraymus-ultimate's table layouts (`services`, `kv_store`, `chat_sessions`, `chat_messages` migrations) and `admin/app/controllers/system_controller.ts` (custom apps, link tiles) at 0cd5dbf | Rewritten as a reader of a dump; custom apps go through this repo's `rowToManifest` |
| `deploy/install.sh` | fraymus-ultimate `install/install_nomad.sh` at 0cd5dbf (what it set up) | Rewritten: never deletes data, doesn't install Docker through a piped script, no debug, pinned images, core started before the installer |

`packages/receipts/src/chain.ts` is ported from the Scott OS workspace (`src/chain.ts`), a Fraymus project by the same owner; it is not NOMAD code.

`packages/core/src/host.ts` is adapted from chandra-fraymus (`server/local-http.js`, `allowedHost`), a Fraymus project by the same owner; it is not NOMAD code.

`packages/core/src/verified.ts` reads the report format written by agent-exam-platform's `src/fraymus/signing.py` and `gate.py` (a Fraymus project by the same owner, not NOMAD code); `scripts/gate-sign-app.py` and `scripts/make-gate-fixture.py` call that gate.

`packages/gateway/src/gateway.ts` and `net.ts` port the provider plugin layer and address classes of ai-creation-studio (`server/plugins.mjs`, `server/hosts.mjs`), a Fraymus project by the same owner, not NOMAD code.

`packages/knowledge/src/stopwords.ts` holds the English word list of the stopword package (v3.1.5, MIT licence, Copyright (c) 2015 - 2022 Fergus McDowall), which the original used through `removeStopwords`.

`packages/agents/src/skills.ts` reads the registry format of agent-exam-platform's `src/fraymus/registry.py` (a Fraymus project by the same owner, not NOMAD code).

`packages/memory/src/flygnn.ts`, `src/flygnn_check.ts`, `deploy/flygnn/` and `packages/agents/src/tools/memory.ts` talk to flygnn (`eyeoverthink/flygnn`, a Fraymus project by the same owner, not NOMAD code) over its HTTP tool interface; `flygnn_check.ts` follows its `bench/serve.js` and loads its own code from a checkout when given one. Nothing of flygnn is copied into this repo.

`packages/memory/src/hindsight.ts` is a client for Hindsight's REST API (Vectorize AI, MIT licence); Hindsight itself runs unmodified from its official image as part of the spine stack and is not part of this repository's code.

`packages/core/vendor/scott-os/` holds files built by Scott-OS-v1's `npm run vendor` (`eyeoverthink/Scott-OS-v1`, `component/`, commit named in VERSION.json), a Fraymus project by the same owner, not NOMAD code; taken from Agent Factory's vendored copy, unchanged, except the two screen files, which come from Scott-OS-v1 at the commit under `screens` in VERSION.json. The fonts inside `scott-os-fonts.css` are under the SIL Open Font License 1.1. The `*.d.mts` beside them and `packages/core/src/scott.ts` were written for this repo.

`packages/web/src/look/` and `packages/web/src/styles.css` carry the look of Fraymus City (`eyeoverthink/fraymus-open-world`, commit ae57145), a Fraymus project by the same owner, not NOMAD code: its colours, type, shop fronts, sounds, and pictures taken in it. They replace the look first taken from ai-creation-studio. The Barlow fonts in `look/fonts/` are under the SIL Open Font License 1.1. `deploy/user-agent/box.scenarios.json` is written for fraymus-user-agent (`eyeoverthink/fraymus-user-agent`, same owner), whose scenario format it follows; nothing of it is copied here.

`catalog/licences.json` records, for each catalog app, the address and sha256 of its project's own licence file as read on 2026-12-16; no licence text is copied into this repo.

Step 16 (`packages/lan`, `packages/core/src/lan.ts`, the Devices page, the web app's manifest, icons and service worker, and `desktop/`) is written for this project; nothing in it is carried over from Fraymus Ultimate or Project NOMAD. The desktop app builds on Tauri (MIT or Apache-2.0), fetched by Cargo and listed in the release's bill of materials.
