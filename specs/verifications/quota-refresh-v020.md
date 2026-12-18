---
type: verification
context: BUG-2026-12-17T223712 quota refresh fix and Muse-multiple 0.2.0 production build
---

# Quota refresh fallback and 0.2.0 verification

Date: 2026-12-18

Branch: `feat/local-completion`

Quota implementation: `f835940`; reauthentication hardening: `2f12f8f`

Settings validation: `8618f55`; final panel fixes: `d233bdb`, `a58ac88`

Version metadata: `9b440f5`

Product source commit: `a58ac88269f777d6217d4e73389d8f76c30fae21`

## Diagnosis and behavior

`account-probe.js` previously waited for the settings-panel search before starting the existing same-origin RSC Action fallback. If no Usage panel was available,
this could leave only a few seconds of the 20-second page budget for the fallback. Synthetic fixtures reproduced that time-budget problem. Historical live
failures did not record failure codes, so their actual cause is not established.

The panel now has a 2.5-second priority window. If it does not return a known quota, the existing fallback starts without waiting for the full panel search.
The first known reading wins; if neither source succeeds, the result remains unknown. Page and native deadlines remain 20 and 25 seconds. No endpoint,
credential access, or account storage was added.

Panel read exceptions resolve as no result so they do not prevent the fallback. Once a reply has been sent, late waits and cleanup do not click or close the
settings panel. If the fallback wins after the panel opened, that panel can remain open; no broader panel ownership/cancellation protocol was added.

When the native registry confirms `reauthRequired`, it removes that account's pending quota nonce. A late receipt for that nonce is ignored; other accounts'
pending probes are unaffected.

The related proxy-settings regression rejects saving when proxy use is enabled but the host/port endpoint is empty. Test proxy domains use the reserved
`.example.test` suffix and do not connect to a provider.

## Regression and verification

- RED `0ef8b87`: an application-route fixture without a Usage panel and with a delayed successful fallback returned `unknown/timeout` on the old code.
  GREEN `3c3e09f` made the fallback start before the panel search exhausted the deadline. Follow-up `f835940` sets a 2.5-second priority window and keeps
  the no-entry keyboard-shortcut path.
- Reauthentication RED `0ad0279` reproduced a late quota receipt restoring a reading after `reauthRequired`; GREEN `2f12f8f` removes that account's
  pending quota nonce.
- Proxy RED `902f69d` covers an enabled proxy with no endpoint; GREEN `8618f55` rejects saving. The fixture hostname changed to
  `proxy-fixture.example.test` in `ae48965`; its assertion was restored in `7fe080c`.
- Panel RED `33ef9e9` covers a panel exception and late interaction. GREEN `d233bdb` normalizes panel errors and guards post-wait interactions;
  `a58ac88` prevents post-reply panel closing.
- Frontend typecheck, lint and coverage passed: 23 files, 344 tests, 88.61% statements and 83.51% branches.
- Site tests: 76 passed; connector tests: 4 passed. The full 12-scenario production Edge gate passed in an earlier round. After the final panel changes,
  settings-menu and studio-composer Edge tests were each rerun and passed (1/1 each).
- Rust checks passed with an isolated scratch target: `cargo fmt --check`,
  `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked -j 1` (125 passed).
- The Tauri CLI production build passed with a single-job scratch target using
  `npm.cmd run tauri -- build --no-bundle --ci -- --locked`. Incomplete shared/parallel-cache attempts were not used as artifacts.

## Production artifact

- Path: `app/src-tauri/target/release/0.2.0-panel-fix/muse-multiple.exe`
- Product/File version: `0.2.0`
- Source code: product changes through `a58ac88269f777d6217d4e73389d8f76c30fae21`.
- Size: 13,358,080 bytes
- SHA-256: `5164D9A26F5E9569D123C7A0F7C22DC94D060595EB5DE97BEC9A0534DFDD26F2`
- Embedded frontend entry: `index-sq_5mSZW.js`
- Previous `0.2.0-production` and `0.2.0-reauth-fix` candidates remain unchanged. This candidate is unsigned and unpackaged.
- With a fresh scratch data directory, the EXE process remained alive for 13 seconds; ports 1420 and 9224 had no listeners. The process was then stopped.
  The desktop UI driver was unavailable, so no window-level AX assertion is claimed.

## Evidence boundary

No real Muse account was opened or probed for this fix. A historical background run recorded session confirmation 6/6, profile `available` 5/6,
and quota available 5/6; `available` does not confirm both a name and avatar. A historical `/thread/new` run recorded 0/6 quota reads without failure codes.

Manual acceptance remains: in the 0.2.0 Release, refresh the same account on the home page and `https://muse.ai/thread/new`. Report only each UI status
text; no account identifiers, screenshots, credentials, or developer-tool logs are needed.

This is an unsigned, unpackaged `--no-bundle` EXE. No MSI installation/upgrade test or public GitHub Release upload is claimed.
