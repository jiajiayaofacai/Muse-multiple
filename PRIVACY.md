# Privacy & Network Transparency (`PRIVACY.md`)

**Muse-multiple** is a local-first Windows desktop workbench built with Rust, Tauri, and TypeScript. It collects **no analytics, no telemetry, and no crash reports**.

## 1. Outbound Network Connections

Muse-multiple only connects to the following destinations:

| Destination | Purpose | When |
| --- | --- | --- |
| `https://muse.ai` (and official Muse/Meta login redirects) | Remote account web views opened inside isolated per-account WebView2 profiles | Only when you open/use an account or group chat view |
| `https://api.github.com/repos/jiajiayaofacai/Muse-multiple/releases/latest` | Read-only check for latest stable release version, highlights, and `SHA256SUMS.txt` availability (`credentials: 'omit'`, `redirect: 'error'`) | Manual update check or startup check when enabled |
| `https://github.com/jiajiayaofacai/Muse-multiple/releases/download/<tag>/` (redirect allowlist: `objects.githubusercontent.com`, `release-assets.githubusercontent.com`) | Explicit user-triggered download of `SHA256SUMS.txt` and installer package (`.exe` / `.msi`), strictly verified by SHA-256 before launch | Only when you click "Download & Verify" |
| User-configured HTTP / HTTPS / SOCKS5 proxies | Routing account traffic through your own proxy node or local loopback auth relay | Only when you configure and enable a proxy |

## 2. Local Data Storage

All workbench data stays on your local device under the application data directory:

- **Per-account isolated WebView2 profiles**: `<app_data>/m0-verification/profiles/<account-uuid>/`
- **Account metadata & settings**: non-sensitive display names, notes, tags, groups, sort order, zoom, and proxy host/port settings
- **Redacted task & download history**: filenames, timestamps, status codes (no raw chat logs, no cookies, no tokens)
- **Redacted local action audit**: operation types and outcomes without credentials or full URLs
- **Temporary update staging**: `<app_data>/updates/<uuid>/` (deleted automatically if SHA-256 verification fails)

## 3. Credential & Security Boundaries

- **No credential custody**: Muse-multiple never stores plaintext Muse passwords, verification codes, or cookies in source code, logs, diagnostics, or normal configuration.
- **Official-page authentication**: Login, 2FA, CAPTCHAs, and security approval cards stay inside the official `muse.ai` page and are completed manually by you.
- **Encrypted export only**: Optional credential backup (`.musecred`) uses `PBKDF2 + AES-256-GCM`; work-data transfer excludes profiles, cookies, and login sessions.
- **Fail-closed updates**: In-app updates only allow HTTPS downloads from GitHub's official release hosts and require a 100% SHA-256 match against `SHA256SUMS.txt` before launching the installer.
