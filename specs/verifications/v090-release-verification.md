# v0.9.0 全量验证与发布报告

- **版本**：`v0.9.0`（基于 `v0.8.0` / `main@6ba1f20`）
- **日期**：`2027-01-01`
- **分支 / PR**：`feat/v090-diagnostics-group3-and-inapp-updater` / PR #20
- **实施范围**：按 [PLAN-2026-12-31-v090-diagnostics-group3-and-inapp-updater.md](../plans/PLAN-2026-12-31-v090-diagnostics-group3-and-inapp-updater.md) 全部 3 项方案 A 完整实施：
  1. **方向一（可靠性与诊断）**：认证/挑战页路径守卫（`is_auth_or_challenge_path`）、3 阶段慢加载诊断条与「重新连接 / 清空代理直连」（不删 Profile/Cookie）、账号三点菜单「重新连接」、额度单调时间戳与非降级保护、下载完成 Toast 与 `explorer_select_path` 剥离 `\\?\` 前缀、双显卡/防黑屏兼容模式（`disableHardwareAcceleration`）以及「切可用号」快捷推荐。
  2. **方向二（任务收件箱与群聊 3.0）**：App Dock 任务收件箱（`150` 条有界存储、未读角标、过滤与跳转、`Ctrl+K` 联动、打开前避让原生 WebView2）；群聊 3.0 顺序接力模式与遇原生卡片自动暂停（方案 A：`pausedOnCard` + 展开原页处理 / 继续接力 / 跳过当前继续 / 中止接力）、主持人汇总栏、`expectedThreadPath` / `thread_mismatch` 防串发守卫、`90s`/`180s` 停滞超时自愈与阅读位置锁定。
  3. **方向三（应用内已校验更新）**：零新增 Cargo 依赖、零 GitHub Secrets；基于 `C:\Windows\System32\curl.exe`（`--max-redirs 0`）+ Rust 逐跳 GitHub 域名白名单 + `ring` SHA-256 校验（不匹配自动删除），安装前优雅关闭子 WebView、停止代理中继、移除托盘图标再启动 NSIS/MSI 安装器并退出。
  4. **隐私说明**：新增 [PRIVACY.md](../../PRIVACY.md) 并在根 [README.md](../../README.md) 挂徽章。

## 一、自动化门禁（本地通过）

| 门禁 | 结果 |
| --- | --- |
| 版本四方一致性 (`./scripts/verify-release-version.ps1 -Tag v0.9.0`) | **PASS** (`0.9.0`) |
| 前端 `typecheck` / `lint` / `build` | **PASS**（42 modules，0 错误） |
| Vitest 单元测试与覆盖率 (`npm --prefix app run test:coverage`) | **33/33 文件，456/456 PASS**（Stmts `85.99%`、Branches `80.00%`、Funcs `89.27%`、Lines `90.97%`，全部 >= `80%`） |
| 站点与脚本单测 (`npm --prefix app run test:sites`) | **100/100 PASS** |
| 连接器回调夹具 (`npm --prefix app run test:connectors`) | **4/4 PASS** |
| 5 组 Edge E2E（`ui-routes`、`command-palette`、`ui-theme`、`settings-menu`、`studio-composer`） | **14/14 PASS**（零控制台错误） |
| Rust `cargo fmt --check` | **PASS** |
| Rust `cargo clippy --locked --all-targets -j 1 -- -D warnings` | **PASS**（0 警告） |
| Rust `cargo test --locked -j 1` | **159/159 PASS** |

## 二、Windows WebView2 隔离探针与 IPC ACL 冒烟（全新 scratch 资料，零真实账号）

| 探针 | 结果 |
| --- | --- |
| `app/tests/e2e/native-probe.cjs` | **23/23 PASS**（`realMuseAuthentication: not-tested`） |
| `app/tests/e2e/native-group-room-probe.cjs` | **8/8 PASS**（含修正 `b` 页未打开状态下的重定向竞态；`realMuseAuthentication: not-tested`） |
| `app/tests/e2e/native-workdata-probe.cjs` | **5/5 PASS**（`loginTransfer: not-implemented`、`physicalTwoDeviceAcceptance: not-tested`） |
| 新命令真实 Tauri IPC ACL 冒烟 | **PASS**：`updater_download_verified({ tag: 'bad', installerKind: 'nsis' })` 返回 `updater_invalid_tag`；`updater_install_and_exit({ downloadId: 'bad' })` 返回 `updater_invalid_id`（证明 ACL 放行并进入业务校验） |

## 三、本地 Release `0.9.0` 构建与 MSI 只读核验

- 产物目录（已忽略）：`app/src-tauri/target/release/0.9.0/`
- 构建方式：`CARGO_BUILD_PIPELINING=false`、`CARGO_BUILD_JOBS=1`、`--locked -j 1`，并分别打包 MSI / NSIS。
- Windows Installer COM 只读核验（`./scripts/verify-msi-readonly.ps1`）：
  `MSI_VERIFY_OK template=x64;0 product=Muse-multiple version=0.9.0 files=2 cab=True`

| 文件 | 大小（字节） | 签名状态 | SHA-256 |
| --- | ---: | --- | --- |
| `muse-multiple.exe` | `15,586,816` | `NotSigned` | `A63934492D65289782AA9EA5B79AFF28E2E6D66BDAFA9D5DAD3707B522A98EEE` |
| `Muse-multiple_0.9.0_x64-setup.exe` | `3,916,347` | `NotSigned` | `A5DA3280E95B86551005929D3D740B337DD2C65661D037BE1F6AA32DF0392F66` |
| `Muse-multiple_0.9.0_x64_en-US.msi` | `5,808,128` | `NotSigned` | `A87CB4D0CD9B633B7FDC7D8BC36F7A1ADFB204510EE0C4224C1DB83067B1376B` |

> 注：本地 `tauri bundle` 分步补包时打印了 `__TAURI_BUNDLE_TYPE variable not found` 提示（未影响 MSI/NSIS 结构）；正式 GitHub Release 产物以 `.github/workflows/release.yml` 自动化流水线产出为准。

## 四、真实账号只读轮换 CLI 实测（零 UI / 零 CDP / 零 PII）

- `--probe-account 6 --load-wait-secs 10`：**退出码 `2`**（按预期拒绝越界参数）。
- `--probe-account 6 --load-wait-secs 90`：**通过（退出码 `0`）**，`session=confirmed`、`workspace=assigned`、`vm=unknown`、`profile=available`、`quota=available`、`remaining=99`、`ok=true`。
- `--probe-switch 2,6 --load-wait-secs 90`：本机测试中超过 300s 未返回（已终止进程清理，无真实资料写入）；双账号真实切换隔离待人工在正式版 GUI 中确认。

## 五、待人工 / 外部验收边界

- 真实多账号 GUI 下：`Ctrl+K` 与任务收件箱抽屉打开时对原生 WebView2 的避让、群聊 3.0 顺序接力遇真实审批/安全卡暂停与恢复、双显卡兼容模式开关生效、下载完成 Toast 跳转目录。
- 真实账号应用内下载校验并安装退出升级体验（`v0.9.0` → 后续版本）。
- 历史视频惰性占位只读恢复策略、真实代理出口 / `407`、物理双设备工作数据迁移、以及代码签名与 MSI/NSIS 实机安装升级验收。
