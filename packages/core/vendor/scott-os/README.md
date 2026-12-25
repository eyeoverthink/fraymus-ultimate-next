# Scott OS (vendored)

These files come from eyeoverthink/Scott-OS-v1 (`component/`), built by its
`npm run vendor -- <folder>` at the commit VERSION.json names. They are the same files Agent
Factory carries in `vendor/scott-os/` (taken here from that copy, every SHA-256 checked against
VERSION.json). Don't edit them here: rebuild from Scott-OS-v1 and copy the folder in again.
`packages/core/test/scott.test.ts` checks them.

The two screen files, `scott-os.js` and `scott-os-fonts.css`, are newer: they carry the look of
Fraymus City, from the commit under `screens` in VERSION.json. The server file is as it was.

| File | Used by |
| --- | --- |
| `scott-os-server.mjs` | `packages/core/src/scott.ts`: `mountScottOS` behind the core's owner sign-in; records in `<data>/scott-os/<project id>/` |
| `scott-os.js`, `scott-os-fonts.css` | The web shell's Scott OS page (step 11, once the shell's packages are installed) |
| `scott-os-contract-suite.mjs`, `vitest-shim.mjs` | `packages/core/test/scott.test.ts`, the shared ScottHost suite against the core |
| `*.d.mts` | Types for the files above, written for this repo (not part of the vendored set) |

The fonts (Barlow, Barlow Condensed, JetBrains Mono) are under the SIL Open Font License 1.1.
