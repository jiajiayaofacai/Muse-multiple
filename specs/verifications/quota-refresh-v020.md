---
type: verification
context: BUG-2026-12-17T223712 quota refresh fix and Muse-multiple 0.2.0 production build
---

# Quota refresh fallback and 0.2.0 verification

- Date: 2026-12-18
- Branch: `feat/local-completion`
- Quota implementation: `f835940`
- Version metadata: `9b440f5`
- Production artifact: `0.2.0-production/muse-multiple.exe`

## Diagnosis and change

`account-probe.js` waited for the settings panel before starting the existing same-origin RSC Action fallback. If no Usage panel was available, the search could leave only a few seconds of the 20-second page budget for the fallback.

The panel now has a 2.5-second head start. If it returns no known result, the fallback starts without waiting for the full panel search. The first known reading wins. If neither source succeeds, the reply stays unknown.

The page and native deadlines remain 20 and 25 seconds. This change adds no endpoint, credential access or account storage. The synthetic regression confirms the time-budget problem, not the cause of the historical live failures.

## Regression and verification

- RED commit `0ef8b87`: an application-route fixture with no Usage panel and a delayed successful fallback returned `unknown/timeout` on the old code.
- GREEN commit `3c3e09f`: the fallback started before the panel search exhausted the deadline; the fixture returned its expected 37% result.
- Follow-up commit `f835940` uses a 2.5-second panel priority window; both the existing no-entry keyboard-shortcut fixture and the new delayed-fallback regression pass.
- `node --test tests/sites/account-probe.test.cjs`: 32 passed, 0 failed.
- Final frontend gates: typecheck, lint, 339 Vitest tests across 22 files; statement coverage 88.47%, branch coverage 82.84%; 74 site tests; 4 connector tests.
- Production Edge gates: 8 route/UI tests, 1 settings-menu test, 1 studio-composer test and 2 theme tests passed. The updated settings-menu assertion checks the requested single-line, ellipsis-ready identifier presentation.
- Rust gates: `cargo fmt --check`; `cargo clippy --locked --all-targets -- -D warnings`; `cargo test --locked -j 1` (125 passed).
- Tauri CLI production command `npm.cmd run tauri -- build --no-bundle --ci -- --locked` passed. It built the Vite production entry and the optimized Tauri application.

## Production artifact

- Path: `app/src-tauri/target/release/0.2.0-production/muse-multiple.exe`
- Product/File version: `0.2.0`
- Source code: product changes through `f835940`; the later `f322c21` change updates only a browser-test assertion.
- Size: 13,364,224 bytes
- SHA-256: `2ACA51E8D64D7F5A2DC267CC390D41B495BDF94D0493FC77A1BF58564B9A1A7A`
- Embedded frontend entry: `index-YE_OAnTe.js`
- The EXE started independently with a fresh scratch data directory. The `Muse-multiple` window responded, and neither 1420 nor 9224 was listening. The scratch process was then closed. This was a shell check, not a live-account test.

## Evidence boundary

No real Muse account was opened or probed for this fix. The historical background run recorded session 6/6, profile `available` 5/6 and quota available 5/6. Profile availability alone does not confirm both a name and an avatar.

The historical `/thread/new` run recorded 0/6 quota reads and no failure codes. In the 0.2.0 Release UI, manually refresh the same account on the home page and `https://muse.ai/thread/new`. Report only the status text for each page.

The executable is an unsigned, unpackaged `--no-bundle` build. No MSI installation/upgrade test or public GitHub Release upload is claimed here.
