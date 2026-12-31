# 开发计划：`v0.8.0` 性能与内存治理、快捷命令面板及自动化发版流水线

- **日期**：`2026-12-30`
- **目标版本**：`v0.8.0`
- **基线提交**：`main@5eda547`（`v0.7.0`，PR #16 / #17，已发布 GitHub Release `v0.7.0`）
- **拟议功能分支**：`feat/v080-perf-palette-and-release-ci`（待用户确认决策点后创建）
- **状态**：**已按三项方案 A 完成代码实现与本地全量验证**（分支 `feat/v080-perf-palette-and-release-ci`，待 `v0.8.0` PR 合入 `main` 并通过 GitHub Actions Release CI 实测；验证记录见 `specs/verifications/v080-release-verification.md`）

---

## 一、目标定位与范围边界

`v0.8.0` 聚焦用户选定的两个方向，并按两条独立轨道组织交付：

### 轨道 A（方向一）：性能优化、内存治理与桌面级快捷交互
- **A1｜账号内存占用可视化与高占用休眠治理**：按需采样运行中 WebView2 账号进程树的内存占用，联动仪表盘「一键体检」，对超过阈值且非当前激活的空闲账号提供一键休眠建议。
- **A2｜冷加载慢提示与 CLI 可配加载超时**：运行时区分弱网/代理冷加载慢与登录失效，并在后台 CLI 中开放有界 `--load-wait-secs` 参数及更细粒度的脱敏失败分类。
- **A3｜全局 `Ctrl+K` 命令面板**：将现有仅聚焦 `.account-search` 的快捷键升级为独立 `<dialog class="command-palette">` 模糊检索面板，覆盖账号、群聊、路由页面与快捷动作，严格避让原生 WebView2 层级。
- **A4｜群聊「Markdown + 缓存图片」打包导出**：在保留现有纯文本 Markdown 导出兼容的前提下，支持将本机已缓存的 `mediaPreviews` 与 `chat.md` 一并导出到受信任下载目录。

### 轨道 B（方向四）：自动化发版流水线 CI/CD 与应用内更新体验
- **B1｜补全 `.github/workflows/verify.yml`**：补齐目前遗漏的 `ui-theme.test.cjs` 与 `ui-routes.test.cjs` 两组 Edge E2E 测试。
- **B2｜新增 `.github/workflows/release.yml`**：支持 `v*` 标签自动发布与 `workflow_dispatch` 演练模式；执行最小权限、版本号四方一致性门禁、Windows MSI/NSIS 打包、Windows Installer COM 只读核验、`SHA256SUMS.txt` 生成、显式上传与发布后 `gh release view --json assets` 资产完整性复核，根治 `v0.7.0` 发布时曾出现的空资产问题。
- **B3｜应用内更新检查体验升级**：在 `app/src/features/update.ts` 新增结构化结果接口 `checkLatestReleaseInfo()`，展示目标版本号、发布时间、脱敏纯文本更新亮点与校验文件可用状态，保持只读无凭据网络边界与固定安全发布页跳转。

### 明确不做与硬性红线（Out of Scope / Red Lines）
- **维持 `#![forbid(unsafe_code)]`**：`app/src-tauri/src/lib.rs` 顶行声明保持不变，不引入 `unsafe` 或未经批准的外部二进制/驱动。
- **隔离与隐私红线**：不读取、覆盖或清理用户真实 `%APPDATA%` 浏览资料；不对真实账号启用 CDP；不采集或向前端暴露 Cookie、令牌、密码、本机绝对路径、进程原始命令行或无关系统进程 PID。
- **暂缓项（不纳入 `v0.8.0`）**：
  - 方向二：批量创意生成矩阵与提示词变量模板。
  - 方向三：WebDAV / 云端非敏感配置同步。
  - macOS / Linux 跨平台支持与验证。
  - 进程退出后的后台定时任务或 Windows 调度任务 / 常驻服务。
  - 外部供应商 / 多供应商 / A2A / 外部 Agent。
  - 完整跨设备 Profile / Cookie 登录态迁移。
  - 代码签名证书采购与强制启用（仅在 `release.yml` 预留可选签名钩子位，不阻塞 `v0.8.0`）。

---

## 二、现状源码事实与分项详细设计

以下每项均严格区分**源码事实**、**目标设计**、**安全与隐私边界**与**预计涉及文件**。

### A1｜WebView2 账号内存占用可视化与高占用休眠治理

- **源码事实**：
  - `app/src-tauri/src/lib.rs` 声明 `#![forbid(unsafe_code)]`，直接调用 COM `ICoreWebView2::BrowserProcessId()` 需要 `unsafe`，与现有仓库安全约束冲突。
  - 每个账号使用独立持久化 WebView2 用户数据目录（`profiles/<uuid>`），因此可在安全 Rust 边界内依据子进程归属与用户数据目录标识做只读汇总归因。
  - 仪表盘已有「一键体检」及账号休眠动作，但缺乏单账号与总内存的量化读数，无法判断多账号并发运行时的内存压力。
- **目标设计**：
  - 在 Rust 端新增受信任命令 `browser::memory_metrics_snapshot`，经 `authorize(&webview)?` + `tauri::async_runtime::spawn_blocking` 执行；**仅在用户主动点击「一键体检」或「刷新内存」时按需采样，禁止后台定时轮询**。
  - 返回结构仅包含最小汇总指标（字段示意）：
    - `sampledAt: number`
    - `totalPrivateMiB: number`
    - `totalWorkingSetMiB: number`
    - `accounts: Array<{ accountId: string; processCount: number; privateMiB: number; workingSetMiB: number; isActive: boolean }>`
  - 前端仪表盘展示总内存汇总与各运行中账号内存条；对单账号超过建议阈值（默认 `>= 450 MiB`）且 `!isActive`（非当前激活工作区）的账号标注「高占用空闲」，并提供「一键休眠高占用空闲账号」按钮（仅释放视图进程资源，绝不删除账号数据或登录资料）。
  - **两种采集实现路径对照**（提交决策点 1 拍板）：
    - **方案 A（零新增 Cargo 依赖，推荐）**：在 Windows 上通过参数化、带 `CREATE_NO_WINDOW` 标志与 `3s` 超时的有界只读命令查询当前应用进程树内的 `msedgewebview2.exe` 进程，按 `profiles\<uuid>` 匹配归因并仅输出汇总 MiB 与进程数。
    - **方案 B（新增安全纯 Rust 依赖）**：引入 `sysinfo`（`default-features = false`，仅启用进程与命令行所需特性），在进程内完成只读采样。
- **安全与隐私边界**：
  - 绝不向前端返回原始命令行字符串、本机磁盘绝对路径、环境变量或任何非本应用进程树的 PID / 进程名。
  - 采样超时或权限受限时返回安全降级提示，不影响工作台正常使用。
- **预计涉及文件**：
  - `app/contracts/workspace.ts`
  - `app/src-tauri/src/lib.rs`、`app/src-tauri/src/browser/mod.rs`、新增内存采样小模块（如 `app/src-tauri/src/browser/memory.rs`）
  - `app/src/bridge/native.ts`、`app/src/features/pages.ts`、`app/src/shell/workspace.ts`、`app/src/styles/`（对应仪表盘样式）
  - 单测：Rust 归因解析与边界单测（仅用合成数据，不扫描敏感真实信息）、前端内存展示与阈值休眠建议单测。

### A2｜冷加载慢提示与 CLI 可配加载超时

- **源码事实**：
  - `app/src-tauri/src/browser/model.rs` 中 `LoadState` 仅有 `Loading | Ready | Error`，`Tab` 结构体没有加载起始时间戳，前端无法区分「刚发起加载」与「冷加载持续过久」。
  - `app/src-tauri/src/browser/background.rs` 第 46 行硬编码 `const LOAD_WAIT: Duration = Duration::from_secs(45);`。
  - `v0.7.0` 真实账号只读轮换探测中，`#4↔#5` 冷加载首次访问曾返回 `page_not_ready`，后续重试通过，说明有必要将冷加载慢等待与导航错误 / 登录失效区分开。
- **目标设计**：
  1. `Tab`（Rust `model.rs`）新增非持久化运行时字段 `load_started_at: Option<u64>`，标注 `#[serde(default, skip_serializing_if = "Option::is_none")]`；前端 `TabDto` 同步声明 `loadStartedAt?: number`。进入 `LoadState::Loading` 时写入当前毫秒时间戳，转入 `Ready` / `Error` 时清空。
  2. 工作台顶部状态条 / 非阻塞轻提示：
     - 激活标签处于 `Loading` 超过 `15s`：显示柔和提示「页面仍在冷加载，可能受网络或代理影响，不代表账号掉线」。
     - 激活标签处于 `Loading` 超过 `45s`：在同一提示栏提供快捷按钮「重新加载」与「检查代理」，全程不清除或覆盖登录资料。
  3. 后台 CLI `background.rs` 增加有界参数 `--load-wait-secs <15..=120>`（默认 `60`）；参数缺失、非数字或超出 `[15, 120]` 范围时立即以非零退出码结束并打印明确中文提示。
  4. `AccountReport.failure` 区分 `slow_load_timeout` 与 `navigation_error`，保持报告 100% 脱敏（不含邮箱、昵称、Cookie、查询参数或路径）。
- **安全与隐私边界**：
  - 不为「加快加载」自动重放 POST、自动刷新 Cookie 或绕过服务端安全验证。
  - `load_started_at` 仅为运行时内存字段，不写入磁盘配置。
- **预计涉及文件**：
  - `app/contracts/workspace.ts`
  - `app/src-tauri/src/browser/model.rs`、`app/src-tauri/src/browser/views.rs`（或状态更新位置）、`app/src-tauri/src/browser/background.rs`
  - `app/src/shell/workspace.ts`、`app/src/styles/`
  - 单测：`background.rs` CLI 参数边界与失败分类单测、前端冷加载 `15s` / `45s` 阈值提示单测。

### A3｜全局 `Ctrl+K` 命令面板

- **源码事实**：
  - `app/src/shell/workspace.ts` 第 1756–1770 行已有 `globalKeyHandler`，按下 `Ctrl+K`（或 `Cmd+K`）时在 `!snapshot?.accounts.length` 的情况下直接 `return` 无动作；有账号时仅展开侧栏并聚焦 `.account-search`。
  - 桌面端已重构为三栏工作台并包含大量页面与工具入口，缺乏统一键盘跳转与快捷操作入口。
- **目标设计**：
  - 新增独立前端模块 `app/src/shell/command-palette.ts`，配合 `app/src/styles/` 适配浅色 D 与深曜 B 双主题。
  - **触发与兼容**：全局 `Ctrl+K` 打开 `<dialog class="command-palette">`，即使账号列表为空也能正常检索页面与动作；保留侧栏 `.account-search` 原地过滤能力不被破坏。当当前已有原生模态框（如确认框、设置弹层）打开时，不重复嵌套开启命令面板。
  - **WebView2 原生层级避让（关键约束）**：打开命令面板前**必须先执行 `await layout.setVisible(false)`**；关闭面板（`Esc`、点击遮罩或回车执行条目）后精确恢复原生视图的原始可见性与 `bounds`，避免 WebView2 原生 HWND 盖住 HTML `<dialog>`。
  - **键盘交互**：支持中文 / 字母 / 子串模糊匹配，`↑` / `↓` 切换高亮、`Enter` 执行、`Esc` 关闭；空查询时按分组展示常用项。
  - **4 个检索分组**：
    1. **账号**：跳转打开对应账号工作区（显示名称、脱敏标识与额度状态点）。
    2. **群聊**：跳转进入对应微信群单流群聊。
    3. **页面**：首页、仪表盘、图片工作台、视频工作台、视频画布、协作组、代理池、账号整理、任务历史、创意素材库、本机定时队列、设备迁移、设置。
    4. **快捷动作**：切换浅色 D / 深曜 B 主题、展开/收起极简侧栏、打开/关闭控制台、一键体检、批量巡检已打开账号、刷新全部额度、一键休眠高占用空闲账号、新增账号、新建分组。
- **安全与隐私边界**：
  - 命令面板仅触发工作台已有受信任 UI 动作，不执行任意字符串脚本，不使用未转义 `innerHTML` 插入用户输入或账号数据。
- **预计涉及文件**：
  - 新增 `app/src/shell/command-palette.ts`
  - `app/src/shell/workspace.ts`、`app/src/styles/`（命令面板与双主题 token）
  - 测试：`app/src/shell/command-palette.test.ts`（检索、分组、空账号、键盘导航、遮挡回调）及新增或扩展 Edge E2E（`app/tests/e2e/command-palette.test.cjs` 或并入 `ui-routes.test.cjs`）。

### A4｜群聊「Markdown + 缓存图片」打包导出

- **源码事实**：
  - `app/src/features/group-room.ts` 第 270–296 行的 `formatGroupHistoryMarkdown()` 目前仅导出纯文本 Markdown（附件以 `附件 ×N` 文本占位），未导出本机已缓存的 `mediaPreviews`。
  - 工程中已有受信任的下载位置打开能力 `browser::product_store::open_download_location` 与受信任文件路径生成规范。
- **目标设计**：
  - 保留现有「导出 Markdown（纯文本）」按钮与下载行为完全不变。
  - 新增「导出 Markdown + 缓存图片」操作，调用新增受信任 Tauri 命令（如 `feature_store::group_history_export_bundle`），经 `authorize(&webview)?` + `spawn_blocking` 执行：
    - 在受信任下载目录下创建带安全群名 slug 与时间戳的独立子目录：`<downloads>/muse-group-<safeSlug>-<timestamp>/`，内含 `chat.md` 与 `assets/img-01.<ext>`（`chat.md` 使用相对路径引用 `![附件 1](assets/img-01.png)`）。
    - 目录与文件名完全由 Rust 端生成并做路径穿越/非法字符净化，绝不接受前端传入任意目标路径。
    - 返回导出摘要（不含敏感信息），并在前端提供快捷按钮调用现有 `open_download_location` 打开目录。
  - **两种交付形态对照**（提交决策点 2 拍板）：
    - **方案 A（推荐）**：直接生成独立文件夹（`chat.md` + `assets/`），零新增压缩依赖。
    - **方案 B**：打包为单个 `.zip` 文件（需新增最小纯 Rust zip 依赖）。
- **安全与隐私边界**：
  - 严格校验图片 MIME 白名单（`image/png`、`image/jpeg`、`image/webp`）、扩展名与单张/总导出字节上限（例如单张 `<= 8 MiB`、单次导出 `<= 64 MiB`、图片总数设合理上限）。
  - 剔除任何 Cookie、令牌、密码、账号凭据与本机绝对路径；若某消息图片未缓存或超出限制，在 `chat.md` 中保留安全文字说明而不报错中断整份文本导出。
- **预计涉及文件**：
  - `app/contracts/feature-expansion.ts`
  - `app/src-tauri/src/lib.rs`、`app/src-tauri/src/feature_store/`（新增或扩展群聊导出子模块）
  - `app/src/bridge/native.ts`、`app/src/features/group-room.ts`
  - 测试：Rust 路径净化、MIME 白名单、字节上限与相对引用单测；前端 `group-room.test.ts` Markdown 导出兼容与带图引用单测。

### B1 + B2｜CI 门禁补全与 Release 自动化流水线

- **源码事实**：
  - `.github/workflows/verify.yml` 当前运行 `frontend`（含 `typecheck`、`lint`、`test:coverage`、`test:sites`、`test:connectors`、`studio-composer.test.cjs`、`build`、`settings-menu.test.cjs`）与 `rust`（`fmt`、`clippy --locked`、`test --locked -j 1`、`build --locked -j 1`），但**目前缺失 `ui-theme.test.cjs` 与 `ui-routes.test.cjs`**。
  - 仓库尚无 `.github/workflows/release.yml`；历史 `v0.7.0` 发布中曾遇到 `gh release create` 后 GitHub `assets` 为空的问题，需要显式 `gh release upload --clobber` 与上传后复核才能确保资产完整。
- **目标设计**：
  1. **补全 `.github/workflows/verify.yml`**：在 `npm --prefix app run build` 之后补充执行：
     - `node --test app/tests/e2e/ui-theme.test.cjs`
     - `node --test app/tests/e2e/ui-routes.test.cjs`
     - 若 Phase 3 新增 `command-palette.test.cjs`，一并纳入。
  2. **新增 `.github/workflows/release.yml`**：
     - **触发器**：`push: tags: ['v*']` 与 `workflow_dispatch`（提供 `dry_run` 布尔入参，默认 `true`，仅跑验证与打包并上传 Workflow Artifact，不创建或修改公开 Release）。
     - **最小权限模型**：workflow 顶层 `permissions: contents: read`；仅 `publish-release` job 单独声明 `permissions: contents: write`。
     - **Job 1 `verify`**：完整前端检查 + 全部 Edge E2E + Rust `fmt` / `clippy --locked --all-targets -- -D warnings` / `test --locked -j 1`。
     - **Job 2 `build-windows`（`needs: verify`, `runs-on: windows-latest`）**：
       - **版本号四方一致性 fail-fast 校验**：tag 触发时校验 `vX.Y.Z` 与 `app/package.json`、`app/src-tauri/Cargo.toml`、`app/src-tauri/tauri.conf.json` 完全一致；不一致直接失败退出。
       - 执行 `npm ci --prefix app --include=dev` 与 `npx --prefix app tauri build --ci --bundles msi,nsis -- --locked`。
       - **Windows Installer COM 只读核验**：复用现有验证逻辑，校验 MSI 的 `Template=x64;0`、`ProductName`、`ProductVersion`、`File` 表与 `#app.cab` 流。
       - 预留可选签名 step 位（当前默认跳过，不阻塞构建；后续配置证书与 Secrets 后可启用）。
       - 收集 3 个正式产物（`muse-multiple.exe`、`Muse-multiple_<ver>_x64-setup.exe`、`Muse-multiple_<ver>_x64_en-US.msi`）并生成 `SHA256SUMS.txt`（共 4 个文件），上传 Workflow Artifact。
     - **Job 3 `publish-release`（`needs: build-windows`，仅 `startsWith(github.ref, 'refs/tags/v')` 时执行）**：
       - 若对应 tag 的 Release 不存在则运行 `gh release create <tag> --title <tag> --generate-notes`（若已存在则复用）。
       - 显式运行 `gh release upload <tag> <4 files> --clobber`。
       - **发布后强校验**：调用 `gh release view <tag> --json assets` 断言 4 个文件名全部存在、`state == "uploaded"` 且字节数与本地构建产物完全一致；任一校验失败则令 job 失败并报错。
- **安全与隐私边界**：
  - 所有第三方 GitHub Actions 固定版本并在 PR 中审阅；`workflow_dispatch` 默认 `dry_run: true`，防止误发正式版本；不向 CI 写入任何真实账号凭据或本地测试档案。
- **预计涉及文件**：
  - `.github/workflows/verify.yml`
  - 新增 `.github/workflows/release.yml`
  - 可选新增纯 PowerShell/Node 校验脚本（如 `scripts/verify-release-version.ps1` / `scripts/verify-msi-readonly.ps1`），便于本地与 CI 复用。

### B3｜应用内更新检查体验升级

- **源码事实**：
  - `app/src/features/update.ts` 仅导出 `checkLatestRelease(): Promise<string>`，只返回单行状态文本，缺少发布时间、更新亮点与 `SHA256SUMS.txt` 可用状态。
  - 已有请求严格配置 `credentials: 'omit'`、`redirect: 'error'`、`referrerPolicy: 'no-referrer'`、`cache: 'no-store'` 与 `10s` 超时。
- **目标设计**：
  - 新增导出类型 `ReleaseCheckResult` 与函数 `checkLatestReleaseInfo(): Promise<ReleaseCheckResult>`；同时保留 `checkLatestRelease(): Promise<string>` 直接委托返回 `result.summary`，保证既有调用方与测试零破坏。
  - `ReleaseCheckResult` 字段：
    - `status: 'up-to-date' | 'update-available' | 'ahead' | 'unavailable'`
    - `currentVersion: string`
    - `latestTag?: string`
    - `publishedAt?: string`
    - `highlights: string[]`（从 `release.body` 按行提取简洁纯文本要点，去掉 Markdown 危险/装饰符号，限制条数与单条长度）
    - `hasChecksums: boolean`（检查 `release.assets` 中是否存在 `SHA256SUMS.txt`）
    - `summary: string`
  - 设置 / 关于页更新卡片渲染版本号、发布时间、`SHA256SUMS.txt` 校验文件标记与要点列表；所有远端文本**严格经过 `escapeHtml` 转义渲染，严禁直接拼接未转义 Markdown 或 HTML**。
  - 点击「前往发布页」继续复用受信任固定外链打开机制，绝不接受 API 返回的任意外部下载 URL，也不自动下载或静默执行未签名二进制。
- **安全与隐私边界**：
  - 严格维持 `credentials: 'omit'`、`redirect: 'error'`、`referrerPolicy: 'no-referrer'`、`cache: 'no-store'`、`AbortSignal.timeout(10_000)`。
- **预计涉及文件**：
  - `app/src/features/update.ts`、`app/src/features/update.test.ts`
  - `app/src/features/pages.ts`、`app/src/features/pages.test.ts`（或设置页更新区块所在模块）

---

## 三、需要用户拍板的 3 个设计决策点

| # | 决策点 | 方案 A（推荐） | 方案 B（备选） | 核心取舍 |
| --- | --- | --- | --- | --- |
| **1** | 账号内存采集实现方案（A1） | **零新增 Cargo 依赖**：仅在用户主动触发时执行有界只读 Windows 进程树查询（`CREATE_NO_WINDOW`、3s 超时），按 `profiles\<uuid>` 归因并仅返回汇总 MiB 与进程数 | 引入最小纯 Rust 安全依赖 `sysinfo`（`default-features = false`，仅启用进程与命令行特性） | 方案 A 依赖面零膨胀、完全遵守 `#![forbid(unsafe_code)]`，手动点击耗时约 150–400ms；方案 B 采样更快（<50ms），但新增第三方 crate 依赖与编译体积 |
| **2** | 群聊「Markdown + 缓存图片」导出形态（A4） | **独立文件夹直出**：在受信任下载目录下生成 `<群名>-<时间>/chat.md` + `assets/*.png` | **单个 `.zip` 压缩包**：新增最小纯 Rust zip 依赖，打包为单一压缩文件 | 方案 A 零新增压缩依赖、双击即可浏览、与现有 `open_download_location` 自然衔接；方案 B 单文件更便于直接转发给他人 |
| **3** | Release CI 签名与触发策略（B2） | **`NotSigned` + `v*` 自动发布 + `workflow_dispatch` 演练**：在 `release.yml` 预留可选签名 step 位，后续拿到证书后再启用 | **Draft Release 人工确认**：所有 tag 构建先生成 Draft Release，人工核对后再点击公开 | 方案 A 闭环效率最高且有上传后强校验保底；方案 B 多一道人工公开发布闸门，适合更保守的发布节奏 |

---

## 四、分阶段实施路线图（Phase 0 – Phase 6）

1. **Phase 0｜契约冻结与文档对齐**
   - 用户确认上述 3 个决策点后，基于 `main` 新建 `feat/v080-perf-palette-and-release-ci`。
   - 同步更新 `specs/state.yaml`、`specs/EXECUTION_PLAN.md` 与契约文件（`app/contracts/workspace.ts`、`app/contracts/feature-expansion.ts`）。
2. **Phase 1｜A2 冷加载慢提示与 CLI 可配超时**
   - 落地 `Tab.load_started_at`、前端 `15s`/`45s` 慢加载非阻塞提示与快捷按钮、`background.rs` `--load-wait-secs <15..=120>` 与失败分类拆分；补齐单元与回归测试。
3. **Phase 2｜A1 账号内存采集与高占用休眠治理**
   - 按决策点 1 选定方案实现 `memory_metrics_snapshot`；在仪表盘接入「刷新内存」/「一键体检」联动展示与「一键休眠高占用空闲账号」；补齐 Rust 与前端单测。
4. **Phase 3｜A3 全局 `Ctrl+K` 命令面板**
   - 实现 `app/src/shell/command-palette.ts` 与浅色 D / 深曜 B 双主题样式，打通 `layout.setVisible(false)` / 恢复逻辑；补齐单测与 Edge E2E 测试。
5. **Phase 4｜A4 群聊「Markdown + 缓存图片」打包导出**
   - 按决策点 2 选定方案实现 `group_history_export_bundle` 及前端导出入口；补齐路径净化、MIME 白名单、字节上限与相对引用测试。
6. **Phase 5｜B3 应用内更新升级 + B1/B2 CI/Release 工作流**
   - 实现 `checkLatestReleaseInfo()` 与转义安全更新卡片；补全 `verify.yml` 并新增 `release.yml`（含版本四方校验、MSI COM 核验、`SHA256SUMS.txt` 与资产上传复核）。
7. **Phase 6｜全量门禁、探针验证与发版演练**
   - 运行全部本地自动化门禁与 3 套 Windows WebView2 隔离探针。
   - 推送分支并开 PR 合入 `main`，验证 `verify.yml` 全绿与 `release.yml` 的 `workflow_dispatch`（`dry_run: true`）演练通过。
   - 完成后打 `v0.8.0` 标签实测自动发布与资产复核，并同步更新公开项目文档。

---

## 五、验收门禁与验证矩阵

### 1. 自动化合成门禁（合入与发版前必过）
| 类别 | 检查项 | 通过标准 |
| --- | --- | --- |
| **前端静态与单测** | `typecheck`、`lint`、`build`、`test:coverage` | 全绿；Vitest 语句/分支/函数/行覆盖率各维度均 ≥ `80%` |
| **站点与连接器** | `test:sites`、`test:connectors` | 全量通过（含群聊观察/发送与连接器回归） |
| **Edge E2E** | `studio-composer.test.cjs`、`settings-menu.test.cjs`、`ui-theme.test.cjs`、`ui-routes.test.cjs`（以及新增命令面板 E2E） | 全部通过且无控制台错误 |
| **Rust 质量与构建** | `cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked -j 1` | 零警告、全绿，保持 `#![forbid(unsafe_code)]` |
| **WebView2 原生隔离探针** | `native-probe.cjs`、`native-group-room-probe.cjs`、`native-workdata-probe.cjs`（独立 scratch + 空闲 CDP 端口） | 全部 PASS（不触碰真实用户资料） |
| **CI 演练** | `.github/workflows/verify.yml` PR 检查 + `.github/workflows/release.yml` `workflow_dispatch` (`dry_run: true`) | 全绿，产物含 exe / NSIS / MSI（COM 核验通过）/ `SHA256SUMS.txt` |

### 2. 实机人工验收项（合入前后由用户核验）
- **A1**：多账号打开状态下点击仪表盘「刷新内存」/「一键体检」，核对读数合理且「一键休眠高占用空闲账号」仅释放视图不丢登录态。
- **A2**：弱网或慢代理场景下，冷加载超过 `15s`/`45s` 时能看到清晰非阻塞提示且不误判掉线。
- **A3**：在账号网页激活状态下按 `Ctrl+K`，确认命令面板不被原生 WebView2 遮挡，关闭后原页面完整恢复；无账号时也能打开面板跳转页面。
- **A4**：在含缓存图片的群聊执行「导出 Markdown + 缓存图片」，确认生成内容完整、图片可正常打开且不含敏感凭据或本机绝对路径。
- **B2**：首次推送 `v0.8.0` 标签时，确认 GitHub Release 自动上传 4 个资产且字节数核验一致，随后本机执行安装升级检查。
- **B3**：设置页检查更新时正确展示版本号、发布时间、纯文本要点与 `SHA256SUMS.txt` 标记。

---

## 六、风险与缓解

| 风险 | 影响 | 缓解措施 |
| --- | --- | --- |
| Windows 进程树命令行查询受安全软件或权限影响 | A1 采样偶发慢或失败 | 仅按需手动触发、加 `CREATE_NO_WINDOW` 与 `3s` 超时，失败时安全降级不阻塞主界面 |
| `Ctrl+K` 面板关闭后未正确恢复 WebView2 可见性 | 原生网页出现空白或遮挡残留 | 在打开/关闭/异常/路由切换路径上统一收敛到 `layout.setVisible(...)` 恢复逻辑，并补原生探针或 E2E 断言 |
| 群聊带图导出传入异常 MIME 或超大数据 | 磁盘占用失控或安全隐患 | Rust 端白名单校验 MIME、限制单张与总字节数、仅生成受信任下载目录下的安全相对路径 |
| Release 工作流 `gh release create` 空资产或部分上传失败 | 公开版本缺少安装包 | 显式拆分 `gh release create` + `gh release upload --clobber`，并以 `gh release view --json assets` 逐文件强校验字节数 |
| 远端 Release body 含特殊 HTML / 脚本字符 | 更新卡片 XSS 风险 | 前端仅提取纯文本要点并强制经过 `escapeHtml`，不渲染原始 HTML/Markdown |
