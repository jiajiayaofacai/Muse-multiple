# `v0.8.0` 全量验证与发布报告

- **日期**：`2026-12-31`
- **版本**：`v0.8.0`（基于 `v0.7.0` / `main@5eda547`）
- **功能分支**：`feat/v080-perf-palette-and-release-ci`
- **设计计划**：[PLAN-2026-12-30-v080-perf-command-palette-and-release-ci.md](../plans/PLAN-2026-12-30-v080-perf-command-palette-and-release-ci.md)

## 一、本版新增能力（三项设计决策均采用方案 A）

1. **WebView2 内存占用可视化与高占用休眠治理（A1）**：
   - 新增 `app/src-tauri/src/browser/memory.rs`，保持 `#![forbid(unsafe_code)]` 与零新增 Cargo 依赖。
   - 仅在用户点击「刷新内存」或「一键体检」时按需采样当前应用进程树（Windows `CREATE_NO_WINDOW`、`3s` 超时），按 `profiles\<uuid>` 归因并仅返回汇总 `privateMiB` / `workingSetMiB` / 进程数，绝不暴露原始命令行、路径或无关进程信息。
   - 仪表盘展示总内存与各运行中账号内存条，对高占用（默认 `>= 450 MiB`）且非当前激活的空闲账号提供一键休眠释放建议（仅释放网页进程资源，保留登录资料）。
2. **冷加载慢提示与后台 CLI 可配加载超时（A2）**：
   - `Tab` 新增非持久化运行时字段 `loadStartedAt`。
   - 工作台工具栏下方增加 `.slow-load-banner`：`15s` 非阻塞提示、`45s` 提供「重新加载」与「检查代理」入口，明确提示不代表账号掉线。
   - 后台 CLI 新增有界参数 `--load-wait-secs <15..=120>`（默认 `60s`，越界退出码 `2`），并区分脱敏失败分类 `slow_load_timeout` 与 `navigation_error`。
3. **全局 `Ctrl+K` 命令面板（A3）**：
   - 新增 `app/src/shell/command-palette.ts` 与浅色 D / 深曜 B 双主题样式。
   - 支持账号、群聊、路由页面与快捷动作模糊检索与键盘操作（`↑` / `↓` / `Enter` / `Esc`），空账号状态下同样可用。
   - 打开前强制执行 `layout.setVisible(false)` 避让原生 WebView2 层级，关闭后恢复原视图布局。
4. **群聊「Markdown + 缓存图片」图文目录导出（A4）**：
   - 保留现有纯文本 Markdown 导出兼容；新增 `group_history_export_bundle` 与 `group_history_open_export` 受信任命令。
   - 在受信任下载目录下生成独立子目录 `muse-group-<safeSlug>-<timestamp>/chat.md` + `assets/img-01.<ext>`（白名单 MIME、二进制魔数校验、单张 `<= 8 MiB` / 总量 `<= 64 MiB`、路径净化与绝对路径脱敏）。
5. **CI/CD 自动化发版流水线与结构化更新摘要（B1–B3）**：
   - `.github/workflows/verify.yml` 补齐 `ui-theme.test.cjs`、`ui-routes.test.cjs` 与 `command-palette.test.cjs`。
   - 新增 `.github/workflows/release.yml`、`scripts/verify-release-version.ps1` 与 `scripts/verify-msi-readonly.ps1`：最小权限、`v*` 标签自动发布 + `workflow_dispatch` 默认演练模式、版本四方一致性校验、MSI COM 只读核验、`SHA256SUMS.txt` 生成、显式 `gh release upload --clobber` 以及上传后逐文件字节数强校验（预留可选签名占位步骤）。
   - `app/src/features/update.ts` 新增 `checkLatestReleaseInfo()`（保留 `checkLatestRelease()` 兼容），设置页通过 `renderUpdateDetails()` 局部更新发布日期、`SHA256SUMS.txt` 标记与经 `escapeHtml` 转义的纯文本更新要点，避免异步检查完成时整页重建清空输入。

## 二、本地自动化门禁与原生隔离探针

| 检查项 | 结果 |
| --- | --- |
| `scripts/verify-release-version.ps1 -Tag v0.8.0` | 通过（`package.json` / `Cargo.toml` / `tauri.conf.json` / Tag 四方一致） |
| `scripts/verify-msi-readonly.ps1`（对 `v0.7.0` MSI 脚本回归） | `MSI_VERIFY_OK template=x64;0 product=Muse-multiple version=0.7.0 files=1 cab=True` |
| 前端 `typecheck` / `lint` / `build` | 全部通过 |
| Vitest 单元与覆盖率 | **32 文件、440/440 PASS**（语句 `86.01%`、分支 `80.03%`、函数 `87.6%`、行 `91.3%`，门槛各 `80%`） |
| `test:sites` / `test:connectors` | **99/99 PASS** / **4/4 PASS** |
| Edge E2E（5 组，零控制台错误） | `studio-composer` **1/1**、`settings-menu` **1/1**、`ui-theme` **2/2**、`ui-routes` **8/8**、`command-palette` **2/2** |
| Rust `fmt` / `clippy --locked -j 1 --all-targets -- -D warnings` / `test --locked -j 1` | 零警告、**153/153 PASS**（保持 `#![forbid(unsafe_code)]`） |
| WebView2 原生隔离探针（全新 scratch + 空闲 CDP `9224`） | `native-probe` **23/23 PASS**、`native-group-room-probe` **8/8 PASS**、`native-workdata-probe` **5/5 PASS** |
| 真实 Tauri IPC ACL 放行冒烟（全新 scratch + 空闲 CDP `9224`） | `memory_metrics_snapshot` 返回 `available: true`（`6` 进程、`242 MiB` / `420 MiB`）；`group_history_export_bundle` 成功落盘；`group_history_open_export` 传 `../escape` 安全拒绝（`group_export_invalid_folder`） |

## 三、候选 Release 真实账号轮换只读探测（零 UI / 零 CDP / 零 PII）

使用 `feat/v080-perf-palette-and-release-ci` 构建的候选 Release 二进制（`14,837,248` B）执行只读轮换验证，未触碰调试端口、未读取 Cookie/Profile 文件：

| 轮次 / 参数 | 退出码 | 耗时 | 脱敏结论 |
| --- | :---: | :---: | --- |
| `--probe-account 2 --load-wait-secs 10` | `2` | — | 越界拒绝，提示允许范围 `15..=120` 秒 |
| `#2`（`--load-wait-secs 90`） | `0` | `36s` | `session=confirmed`、`workspace=assigned`、`profile=available`、`quota=available`、`100%`、`31B`、`Muse 免费版`、`ok=true` |
| `#5 ↔ #4`（`--load-wait-secs 90`） | `0` | `3m28s` | `ok=true`，三步全部无冷加载超时（较 `v0.7.0` 固定 `45s` 时出现的 `page_not_ready` 明显改善）；`#5` 为 `session=confirmed`、`vm=DISABLED`、`profile=missing`、`98%`、`31B`；`#4` 为 `session=confirmed`、`profile=available`、`99%`、`31B`、`ok=true` |
| `#3`（`--load-wait-secs 90`） | `0` | `29s` | `session=confirmed`、`workspace=assigned`、`profile=available`、`quota=available`、`100%`、`31B`、`Muse 免费版`、`ok=true` |

## 四、已知边界与待人工实机验收项

- 以下交互因「零 CDP / 不触碰真实日常 Profile」安全红线，保留给用户在正式版桌面窗口中手测确认：
  1. 多账号打开时仪表盘 **WebView2 内存条** 读数与 **一键休眠高占用空闲账号**（确认释放后登录态保留）。
  2. 真实 Muse 网页激活状态下按 **`Ctrl+K`**，确认命令面板不被原生 WebView2 遮挡且关闭后页面完整恢复。
  3. 含真实缓存图片的群聊中执行 **导出图文目录** 与 **打开位置**。
- 延续的已知边界：当前发布包未进行代码签名；真实代理出口/`407`、物理双设备工作数据迁移、历史视频惰性占位恢复策略以及 MSI/NSIS 实机安装升级仍待外部环境验收。
- **未实现 / 暂缓**：进程退出后任务调度、完整跨设备 Profile 登录态迁移、外部供应商 / A2A、WebDAV 云同步、批量创意矩阵及 macOS / Linux 跨平台支持。
