---
type: verification
context: BUG-2026-12-17T223712 quota refresh fix and Muse-multiple 0.2.0 production build
---

# Quota refresh fallback and 0.2.0 verification

Date: 2026-12-18
Branch: `feat/local-completion`
Quota implementation: `f835940`; reauthentication hardening: `2f12f8f`; settings validation: `8618f55`
Version metadata: `9b440f5`
Production artifact: `0.2.0-reauth-fix/muse-multiple.exe`

## Diagnosis and change

`account-probe.js` waited for the settings panel before starting the existing same-origin RSC Action fallback. If no Usage panel was available, the search could leave only a few seconds of the 20-second page budget for the fallback.

The panel now has a 2.5-second head start. If it returns no known result, the fallback starts without waiting for the full panel search. The first known reading wins. If neither source succeeds, the reply stays unknown.

The page and native deadlines remain 20 and 25 seconds. This change adds no endpoint, credential access or account storage. The synthetic regression confirms the time-budget problem, not the cause of the historical live failures.

## Regression and verification

- RED commit `0ef8b87`: an application-route fixture with no Usage panel and a delayed successful fallback returned `unknown/timeout` on the old code.
- GREEN commit `3c3e09f`: the fallback started before the panel search exhausted the deadline; the fixture returned its expected 37% result.
- Follow-up commit `f835940` uses a 2.5-second panel priority window; both the existing no-entry keyboard-shortcut fixture and the new delayed-fallback regression pass.
- B1 RED `0ad0279` reproduced a late quota receipt restoring a reading after `reauthRequired`; GREEN `2f12f8f` removes that account's pending quota nonce. The registry regression passes.
- Settings RED `902f69d` covered an enabled proxy with no endpoint; GREEN `8618f55` rejects the save. The public proxy fixture hostname was replaced with `example.test` in `ae48965`; the final assertion syntax was restored in `7fe080c`.
- `node --test tests/sites/account-probe.test.cjs`: 32 passed, 0 failed; frontend typecheck, lint and coverage: 23 files, 344 tests, 88.61% statements and 83.51% branches.
- Site tests: 74 passed; connector tests: 4 passed. Final production Edge settings-menu and studio-composer reruns passed (1/1 each); the earlier 12-scenario production Edge gate also passed.
- Rust: `cargo fmt --check`; `cargo clippy --locked --all-targets -- -D warnings`; `cargo test --locked -j 1` (125 passed), using an isolated scratch target after the shared Windows target was locked.
- Tauri CLI `npm.cmd run tauri -- build --no-bundle --ci -- --locked` passed with a clean single-job scratch target. The first two shared/parallel-cache attempts failed before application compilation and were not used as artifacts.

## Production artifact

- Path: `app/src-tauri/target/release/0.2.0-reauth-fix/muse-multiple.exe`
- Product/File version: `0.2.0`
- Source code: product changes through `81a2f44` (format-only after `8618f55`); final test assertion commit `7fe080c` does not change the EXE.
- Size: 13,358,080 bytes
- SHA-256: `506D4F032E1D909A0DB7BA807E11E453D0C03595C05DBA3C102C5851B2691CEB`
- Embedded frontend entry: `index-sq_5mSZW.js`
- The previous `0.2.0-production` artifact remains unchanged with its earlier SHA. The new candidate is unsigned and unpackaged; scratch launch verification follows.
- With a fresh scratch data directory, the new EXE remained alive for 13 seconds and neither port 1420 nor 9224 was listening; it was then stopped. The desktop UI driver was unavailable, so no window-level AX assertion is claimed.

## Evidence boundary

No real Muse account was opened or probed for this fix. The historical background run recorded session 6/6, profile `available` 5/6 and quota available 5/6. Profile availability alone does not confirm both a name and an avatar.

The historical `/thread/new` run recorded 0/6 quota reads and no failure codes. In the 0.2.0 Release UI, manually refresh the same account on the home page and `https://muse.ai/thread/new`. Report only the status text for each page.

The executable is an unsigned, unpackaged `--no-bundle` build. No MSI installation/upgrade test or public GitHub Release upload is claimed here.
