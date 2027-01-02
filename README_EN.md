# Muse-multiple (English)

[简体中文](README.md) · **English**

A local-first Windows desktop workspace for managing multiple **Muse for Meta (`muse.ai`)** accounts with isolated WebView2 profiles, group chat orchestration, creative image/video studios, and verified in-app updates.

## Key Features (`v1.0.0`)

- **Isolated Multi-Account Profiles**: Each account has a stable UUID and its own persistent WebView2 profile directory. Switching accounts never overwrites cookies or logs out sibling profiles.
- **Anti-Throttling & Proxy Guard**: Keeps non-hibernated account tabs responsive in the background (with an opt-in **Background Power Save** toggle), disables non-proxied WebRTC UDP when a proxy is active, and includes read-only Windows WinINet / TUN conflict diagnostics.
- **Merged Account Pools (`×N`)**: Group 2+ accounts into a virtual pool (`highestQuota` / `videoReady`) that automatically routes to the best available member without merging cookies or profiles.
- **Creative Studio**: Image and Video workbenches with multi-image 8 MiB payload budget compression, multi-ref capture isolation, and optional Start/End Frame slots.
- **Group Chat 3.0**: WeChat-style unified room with `@member` / `@all` mentions, sequential relay controls, native card pass-through, and Markdown + media bundle export.
- **Verified In-App Updates & Redacted Diagnostics**: Reuses `ring` for Ed25519 signature verification of `SHA256SUMS.txt.sig` (when configured in CI, falling back smoothly to SHA-256 verification otherwise), plus one-click redacted diagnostics export.
- **Bilingual Core UI**: Switch between `简体中文` and `English` in Settings.

## Security & Privacy Boundaries

- Zero `unsafe` Rust code (`#![forbid(unsafe_code)]`).
- Remote `muse.ai` pages never gain local filesystem or workspace-management IPC permissions.
- All local tests and diagnostics are redacted; no credentials, cookies, tokens, or emails are exported.
- Captchas, 2FA, and security challenges are always completed manually by the user on the original page.

## Development

```powershell
# Frontend checks (in app/)
npm ci
npm run typecheck
npm run lint
npm run test:coverage
npm run build

# Rust checks (in app/src-tauri/)
cargo fmt --check
cargo test --locked -j 1
cargo clippy --locked --all-targets -j 1 -- -D warnings
```

## License

See [LICENSE](LICENSE).
