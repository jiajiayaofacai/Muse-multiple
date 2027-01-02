# Muse-multiple `v1.0.0` 发布验证记录

- **发布版本**：`v1.0.0`（基于 `v0.9.0` 里程碑，分支 `feat/v100-stability-merged-pool-creative-and-trusted-release`）
- **决策锁定**：`1A / 2A / 3A / 4A`（见 [PLAN-2027-01-02-v100-stability-merged-pool-creative-and-trusted-release.md](../plans/PLAN-2027-01-02-v100-stability-merged-pool-creative-and-trusted-release.md)）
- **依赖与安全边界**：零新增 Cargo 依赖、`#![forbid(unsafe_code)]`、不混用账号 Cookie/Profile、不向真实账号启用 CDP。

## 1. 本版新增能力（`v1.0.0`）

1. **方向一（P0 稳定性底座）**：
   - `Settings` 新增 `backgroundPowerSave`（默认 `false`，即默认启用后台防节流）、`cloudBrowserH264Compat`（默认 `false`）、`language`（默认 `'zh-CN'`），设置页已完整接入控件与持久化；
   - WebView2 启动参数接入 `with_background_keep_active` 与 `with_webrtc_proxy_guard`（代理启用时追加 `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`）；
   - `proxy_env_diagnostics` 新增只读 Windows WinINet 与 TUN 虚拟网卡冲突体检，前端 `account-audit.ts` 展示提醒；
   - `background.rs` CLI 严格校验：兼容 `--probe-switch A,B` / `--probe-switch A B`，任何未知 `--probe-*` / `--verify-*` 参数立即打印中文用法并返回退出码 `2`。
2. **方向二（P0 联合工作组与草稿提取）**：
   - 新增 `MergedPool` 持久化与受限命令 `merged_pools_snapshot` / `merged_pool_save` / `merged_pool_delete`；
   - 新增 `app/src/features/merged-pools.ts` 纯函数调度；
   - 新增只读草稿提取受限命令 `account_read_composer_draft`（`eval_with_callback` 有界超时，绝不读取 password/OTP/cookie），顶栏「按已知余量切换」支持自动复制未发送草稿到剪贴板并写入收件箱轻提示（决策 `2A`）。
3. **方向三（P1 创意 8 MiB 预算、尾帧与防误抓）**：
   - `app/src/features/media-preprocess.ts` 新增 `preprocessImagesWithBudget`（默认 8 MiB 总内联预算动态压缩）；
   - 视频工作台新增可选「尾帧图片」上传槽位；
   - `app/src-tauri/src/creative/composer.js` `findCandidateMedia` 排除用户气泡内的参考图 URL 并优先限定在最新助手气泡；
   - `app/src/features/group-room.ts` 导出 `computeAnchoredScrollTop` 滚动锚点防跳动函数。
4. **方向四（P1 更新验签、脱敏诊断与双语）**：
   - `app/src-tauri/src/updater.rs` 新增 `verify_ed25519_signature`（复用已有 `ring`）、`configured_ed25519_pubkey` 及 `verificationMode`（`'ed25519+sha256' | 'sha256'`），`.github/workflows/release.yml` 增加可选 `MUSE_UPDATER_ED25519_PRIVATE_KEY` 签名钩子（决策 `1A`）；
   - 新增受限命令 `export_redacted_diagnostics` 并在设置页接入「导出脱敏诊断包」按钮；
   - 新增 `app/src/i18n/index.ts` 双语词典（`zh-CN` / `en-US`）与根目录 `README_EN.md`（决策 `4A`）。

## 2. 自动化门禁结果

- **版本号一致性**：`scripts/verify-release-version.ps1 -Tag v1.0.0` 通过（5 处均为 `1.0.0`）。
- **前端门禁**：
  - `typecheck` / `lint` / `build`：通过；
  - Vitest：**35 文件 / 466 用例全部通过**（语句 `85.94%`、分支 `79.92%`、函数 `89.33%`、行 `90.86%`）；
  - `test:sites`：**100/100 通过**；
  - `test:connectors`：**4/4 通过**。
- **Rust 门禁**：
  - `cargo fmt`：通过；
  - `cargo test --locked -j 1`：**160 passed; 0 failed**；
  - `cargo clippy --locked --all-targets -j 1 -- -D warnings`：零警告通过。

## 3. 本机终版 Release 构建与只读核验

产物路径：`app/src-tauri/target/release/1.0.0/`

- `muse-multiple.exe` — SHA-256: `CEE48C053E257128C1692F54F84CD6C9F00F9CB521ABEE9F8E05D876DFBB9758`
- `Muse-multiple_1.0.0_x64-setup.exe`（`3.78 MiB`）— SHA-256: `5DE7AE10055000AB85B25894C8F680FADEFBF471F9CB7EF40DE46AD798C6EBD7`
- `Muse-multiple_1.0.0_x64_en-US.msi`（`5.61 MiB`）— SHA-256: `7CF0D575591F88223FD7EC4D085F85CD3B0CF4F9E4302158E79F08945021F6EA`
- MSI 只读校验：`MSI_VERIFY_OK template=x64;0 product=Muse-multiple version=1.0.0 files=2 cab=True`

## 4. 真实账号只读轮换 CLI 探测（零 UI / 零 CDP / 零 PII）

- `--probe-unknown`：退出码 `2`（秒退并打印中文用法，不再弹出 GUI）；
- `--probe-account 4 --load-wait-secs 10`：退出码 `2`（越界拒绝）；
- `--probe-account 4 --load-wait-secs 90`（`27s`）：退出码 `0`，`session=confirmed workspace=assigned vm=unknown profile=available quota=available remaining=98 ok=true failure=-`；
- `--probe-switch 2,6 --load-wait-secs 90`（`1m10s`）：退出码 `0`，`switch #2->#6->#2 distinct=Some(true) ok=true`。

## 5. 待人工/外部验收边界

- 真实多账号 WebRTC 防泄露、TUN 冲突提示、联合工作组侧栏折叠交互、视频首尾帧提交与 Ed25519 私钥 Secret 启用后的 CI 签名实测；
- 物理双设备迁移及安装包签名与实机覆盖升级。
