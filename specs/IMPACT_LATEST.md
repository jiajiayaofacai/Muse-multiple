---
type: impact-assessment
context: v0.7.0 release (main@472f187, PR #16) combining v0.6.0 P1 and 3-pane desktop workbench UI v2.0, plus v0.5.0 P0 (main@99ef5b4, PR #15); earlier assessments are historical
---

# Muse-multiple 变更影响记录


## 最新影响：v0.5.0 P0、v0.6.0 P1 与 v0.7.0 三栏桌面工作台 UI 2.0（2026-12-29）

- Target：
  - `v0.5.0`（PR #15，`main@99ef5b4`，`37a55b6`）：群聊桌面未读通知、群聊发图与缩略图直览/保存、连接器 OAuth 长 query 与嵌套弹窗加固、6h `POST /api/auth/check` 保活与额外词元防抖缓存。
  - `v0.6.0` P1（`5842ea2`）：`feature_store.rs` 按 `groupId` 分片群聊历史持久化/搜索/Markdown 导出、`workdata_transfer.rs` 可选「群聊文本记录」迁移、`account-audit.ts` 仪表盘一键体检与 `proxy_env_diagnostics`、`64px` 极简侧栏与 SVG 额度环。
  - `v0.7.0` UI 2.0（PR #16，`main@472f187`，`e5b972f` → `4fa9d8d`）：新增 `app/src/ui/system/{tokens,primitives,shell,pages}.css` 与 `primitives.ts`，移除旧顶部横栏与 7 个旧 CSS 文件，改为 `68px` App Dock + 独立账号栏 + 全高圆角悬浮画布、浅色 D / 深曜 B 双主题、触感渐变主按钮、macOS `.ui-switch`、对称比例芯片与 Master-Detail 双栏布局。
- Dependents：无新增 Rust IPC 破坏性变更；前端路由与壳层选择器已同步更新至 `.app-dock` / `.roster-header`（含 `native-probe.cjs` 与 `native-group-room-probe.cjs`）。
- Test Coverage：Rust `fmt`/`clippy --locked`/**148/148**、前端 `typecheck`/`lint`/`build`、**31 文件 / 429 Vitest**（语句 `86.8%` / 分支 `80.67%` / 函数 `88.08%` / 行 `92.27%`）、**99 站点**、**4 连接器**、**12 Edge E2E**、Windows WebView2 原生隔离探针 `native-probe` **23/23**、`native-group-room-probe` **8/8**、`native-workdata-probe` **5/5**。
- Risk: Low-Medium — `#1` 实测自然过期（`401 reauthRequired`）正确清额度并保留原资料，待原页手动重登；历史视频惰性占位仍维持零点击 fail-closed；安装包均 `NotSigned` 且未执行实机安装升级。详见 [v0.7.0 验证报告](verifications/v070-release-verification.md)。

## 历史影响：v0.3.0 探测增强、创意台/画布 v2、书签式侧栏与 recovery.js 修复（2026-12-26）

- Target：`feat/probe-creative-v2`（Phase 0–8，最终合并为 `main@70106bd`，版本号源码 `e79db66`，标签 `v0.3.0`）。涉及：
  - 探测与安全后端：`browser/{account-probe.js,account-identity.js,auto-approve.js,background.rs,credential_vault.rs,proxy_relay.rs,quota.rs,video_cooldown.rs,probe.rs,registry.rs,actions.rs,views.rs}`
  - 创意与恢复：`creative.rs`、`creative/{composer.js,media.rs,recovery.js,recovery.rs,worker.rs}`、`features/{creative-controller.ts,creative-workbench.ts,creative-inspirations.ts,media-preprocess.ts,video-canvas.ts,probe-scheduler.ts,task-history.ts,local-task-queue.ts}`
  - 侧栏排序与分组：`shell/{account-folders.ts,account-drag.ts,account-menu.ts,workspace.ts,workspace.css}`、`ui/markup.ts`
- Dependents：契约 `app/contracts/{workspace.ts,creative.ts,feature-expansion.ts}` 与权限清单（新增 `creative_cancel_task`、`account_import_cookies`、`credential_export_encrypted`、`credential_import_encrypted`、`proxy_configure_auth`）；侧栏排序与分组复用现有 `update_account_organization`，零新增 Tauri 命令。
- Affected Stories：E17（`v0.3.0` 探测增强、创意台/无限画布 v2、Chrome 书签式侧栏与 `recovery.js` 历史图片恢复修复）。不改变账号稳定 UUID 与独立 WebView2 Profile 映射。
- Test Coverage：前端 `typecheck`/`lint`/`build`、**29 文件 / 390 Vitest**（语句 `86.9%`、分支 `80.4%`）、**84 站点**（含 `creative-recovery.test.cjs` 24 项）、Edge E2E（`ui-theme` + `ui-routes`）**10/10**；Rust `fmt`/`clippy --locked`/**137 测试**（沙盒内 136 + 沙盒外 `downloads` 1/1）。真机 6 账号轮换实测（零 CDP）：探测 6/6 会话与双层额度、`#2↔#6` 切换、生图/多参考/冷却跳过/视频及 `#5`/`#1` 历史图片跨进程只读恢复全部通过。
- Risk: Medium — 历史视频因惰性占位 `[data-hatch-video-wrapper]` 在严格零点击红线下保持 fail-closed；`v0.3.0` 三份产物（便携 EXE、NSIS Setup EXE、MSI）均 `NotSigned` 且未执行实机安装升级；真实会话过期重登、真实代理出口与 `.musecred` 物理双设备迁移仍待验收。详见 [probe-creative-v2 验证报告](verifications/probe-creative-v2.md)。

## 历史影响：账号探测拆分为会话 / 额度 / 资料（2026-12-15）

- Target：`app/src-tauri/src/browser/account-probe.js`（三种模式、各自截止时间）、新增 `probe.rs`（分发与三类回执解析）、`logic.rs`（会话 4 字段与资料 5 字段回执）、`registry.rs`（三套 pending 与只写自身状态）、`model.rs`（`profileStatus/profileMessage`、新动作 `DetectAccountProfile`）、`views.rs`（`muse-profile` 回执与资料保存）、`actions.rs`；契约 `app/contracts/workspace.ts`、`src/shell/account-menu.ts`、`src/shell/workspace.ts`、`src/features/workspace-state.ts` 及对应测试。方案见[探测拆分方案](plans/PLAN-2026-12-15-account-probe-split.md)。
- Dependents：账号菜单“探测账号”改为依次发三条命令；仪表盘“刷新额度”只发额度；`save_agent_profile` 仍按探测发起时的名称比较，保护手工改名；`cancel_probes`、账号删除与标签关闭需覆盖三类 pending。
- Affected Stories：E16 账号探测缺陷（`BUG-2026-12-13T193135`）的后续修复；不改 UUID、Profile 映射、队列、协作、工作数据迁移、单实例唤醒与权限。
- Test Coverage：RED（`b63a895`）在旧实现上失败：站点脚本仍返回合并回执并在 12 秒超时，Rust 测试缺少资料探测 API 而无法编译，前端只发一条命令。GREEN（`0d79376`、`e75e5c2`、`aa61601`）：typecheck、lint、Vitest 22 个文件（语句 88.47%、分支 82.84%，门槛各 80%）、站点脚本、连接器 4、Edge 11、Rust fmt/Clippy/118、专用 scratch WebView2 23 通过。原生探针先在 `0d79376` 上复现隐藏面板缺陷（20 项通过后失败），`aa61601` 修复后 23/23。
- Risk: High — 额度面板读取会短暂打开并关闭远端设置面板；身份字段误归属会改错账号名称/头像；会话 401 清额度是唯一的跨类影响且仅在确认登出时发生。真实 Muse 面板结构、Action ID 与身份字段仍待用户在原页复测。
## 最新影响：Windows 同资料再次启动唤醒（2026-12-14）

- Target：`app/src-tauri/src/lib.rs`、新增 `single_instance.rs`、固定版本 `winsafe` 及 `app/tests/e2e/single-instance.ps1`。同资料重复启动只唤醒存活owner，不创建第二套WebView，不触及登录存储。
- Dependents：`run/setup` 负责先建隐藏shell、安装浏览模块/托盘/监听再显示；托盘“显示工作台”与重复启动共用 `restore_window`；Windows事件线程只持有AppHandle和唤醒事件。正式identifier与Debug scratch路径哈希隔离，原资料锁保留。
- Affected Stories：E16 本机补全的账号/页面生命周期与交付；不改前端契约、账号UUID、Profile路径、工作数据迁移或队列调度。
- Test Coverage：旧 `b78df9a` 源码构建RED（重复启动不交接）；最终测试连续三轮通过原PID/HWND、可见且非最小化、退出码0和托盘隐藏恢复。两个WebView句柄在唤醒前后不变，托盘显示/退出有效；Rust115、fmt、Clippy、WebView2 23、Vitest335、站点61、连接器4、Edge11通过。连接器首次点击失败后未改代码，单独复跑两轮通过。
- Risk: Medium — 事件作用域或启动竞态错误可能误唤醒日常窗口或丢失首次操作。已用 `Local\`、Debug路径哈希、启动前注册监听和延迟首次显示控制；无新增网络、凭据或远程IPC权限。独立Release与真实Muse完整退出重开仍须分别核对，不能互相替代。

## 最新影响：纯值侧栏、旧邮箱和托盘恢复（2026-12-13）

- Target：侧栏只显示头像、账号、名称、额度；创建/编辑统一账号必填、名称/备注可空。保留 UUID、Profile、其他账号和用户已有资料。

- Target：窄侧栏仅显示实际标识、名称、已确认的有效额度；未知/缺失不显示占位。完整QQ邮箱换行。托盘“显示工作台”在多个子WebView共存时仍恢复shell。
- 用户确认Muse网页本身出现登录框，且旧版账号切换和重启后均曾免登录。默认UUID Profile路径未变化；合成持久状态跨路径重启通过，但不证明服务端会话有效。
- 验证：`9158c06` 两个RED UI复现；`a1ad66e` GREEN；`b78df9a` 托盘多WebView原生测试修复前RED、修复后GREEN，退出菜单仍能正常退出。335 Vitest、61站点、4连接器、11 Edge、113 Rust通过；独立Release已构建并运行。真实Muse登录原因未归因。详见[本轮缺陷记录](bugs/BUG-2026-12-13T222924-sidebar-profile.md)。
- Dependents：前端 workspace/state/pages，create/update action DTO，Rust actions/logic/storage；显示名称可空须和智能体资料校验区分，不让空字段清除既有探测资料。
- Risk: High — 身份来源或归属判断错误会改错账号；参考项目与合成字段不能当作官网契约。只使用有证据的自身资料结构，不遍历聊天或浏览真实认证存储，不放开远程权限。
验证：`a1ad66e` 的RED-GREEN回归覆盖未知/失效额度无占位、纯值显示、完整QQ邮箱换行及不修改账号的选择行为；335 Vitest、61站点、4连接器、11 Edge通过。`b78df9a` 托盘恢复修复在多WebView临时应用上RED-GREEN。Rust 113测试、fmt、Clippy及Debug/Release构建通过。同默认资料映射跨EXE目录合成重启通过；真实Muse登录框仍未归因。详见[本轮缺陷记录](bugs/BUG-2026-12-13T222924-sidebar-profile.md)。

## 最新影响：账号探测与独立编辑（e16s01）

- Target：`70d9b31` 将本机账号标识、名称和备注分开。探测仅将已确认且可归属的智能体名称及受限 PNG 缩略图写回原账号。普通页面昵称不替换本机名称。
- Dependents：`quota.rs` 发起检查，`views.rs` 调用 `registry.rs` 接收和保存；`actions.rs` 也可在等待期间保存编辑。侧栏、首页和仪表盘读取账号档案，UUID 和 Profile 映射不变。
- Risk: Medium — 回执与手工改名是同一个字段的两次写入。账号标识和备注须保留，头像更新不能依赖名称是否可改。既有磁盘读回测试未覆盖回执前的编辑。
- 验证：`21e70fa` 在旧实现上复现回执覆盖手工名称；`9842af1` 改为在探测发起时记录名称，保存时比较。同一用例从磁盘读回手工三字段和新头像；Rust 107/107、探测脚本 13/13、相关界面 76/76 通过。无新增依赖或权限。

## E16 页面生命周期与异步回执（`72bab50`）

- Target：固定队列的手动查询/只读恢复、任务历史、非敏感工作数据迁移、协作预览及设备页离开/重入。只在已有原生调用周围增加请求有效性检查和状态清理；未加 IPC、权限或依赖。
- Dependents：`workspace.ts`、队列/历史/设备页/协作页。离页只取消当前手动查询 UI 状态，不取消已批准的运行期定时器；已发起的原生持久写入不声称可回滚。已尝试或结果未知的协作投递仍不可重发。
- Risk: High — 迟到调用可能跨页面复活、错配账号或使用户重复保存/投递。旧结果须按页面请求、账号、任务和预览目标验证后才允许显示或继续。
- Test Coverage：`72bab50` 完整 Vitest 323/323（语句 88.13%、分支 82.30%），目标回归 144/144，站点 46、连接器 4、Edge 11、Rust 98。typecheck/lint/build、fmt/Clippy/Debug、隔离 WebView2 23 项和同机双空档案工作数据 5 项通过。见[验证记录](verifications/e16-local-completion.md)。
- 登录资料快照实验不在产品树，本轮未采集/导入/重放认证材料；完整迁移仍未实现。真实 Muse、物理双设备及 MSI 安装升级待验收。

## 历史影响（702c4da，文档同步 2026-12-12）

- Target：`7295472` 的共用主题与生产路由样式、`702c4da` 的队列迟到触发保护。仅前端行为与文档变动，未改 Rust、依赖、权限或 Profile 映射。
- Dependents：九个 CSS、`creative-library.ts`/`local-task-queue.ts` 的主按钮、队列定时器与 `workspace.ts` 内挂载路径；相关测试 `ui-theme.test.cjs`、`ui-routes.test.cjs`、`local-task-queue.test.ts`。
- Affected story：e16s01。自动领取前检查本次 timer 的预期触发时间，晚到超过 60 秒时保留 missed 并清除授权；准时 busy 重试不变，未知任务不重发。
- Test Coverage：五个实际路由场景与十分钟迟到场景先失败后通过。最终 267 Vitest（87.26%/80.58%，原门槛各 80%）、46 站点、4 连接器、9 个具体 Edge 场景；lint/build（含 typecheck）通过。
- Risk: High — 队列授权与自动发送须保守；模拟时钟不等于真实系统休眠验收。主题测试不等于全部原生可访问性验证。历史 Rust 98/原生 23/工作数据 5 属于 111ffef 周期，未因前端改动重跑。
- Remaining：退出后执行与完整登录迁移未实现；真实 Muse、物理双设备和安装升级待验收。日常用户用 Release 默认资料；缓存 Release 提交未核对，旧 111ffef MSI 不含最新修复。

下文为历史影响分析，原轮次的“当前”“待实现”与测试数字只在该阶段成立；最新能力以[验证记录](verifications/e16-local-completion.md)及 `state.yaml` 为准。

## 历史：正式连接器标签接入影响

## Target

用户已在故障验证报告后明确批准接入正式工程。普通Muse登录仍在原页；外部应用授权使用来源账号内的新标签，保留真实opener、回调与原生自关闭。不自动发布，不读取或迁移真实资料。

## Dependents

- `app/src-tauri/src/browser/views.rs`：所有账号视图创建、导航、新窗口、关闭、原生布局。
- `app/src-tauri/src/browser/registry.rs`：来源校验、标签增删、迟到事件、账号隔离和脱敏诊断；`actions.rs`为既有调用方。
- `app/src/features/`、`app/src/shell/`：账号标签、通知、原页登录与外部授权说明。
- `app/contracts/workspace.ts`：保持现有结构及normal/authentication枚举；普通新窗口不推断为认证。
- `app/src-tauri/Cargo.toml`、`Cargo.lock`：固定四个必要crate本地补丁，保持原版本；Tauri2.11.5/runtime2.11.3/runtime-wry2.11.4/Wry0.55.1。
- 新增`app/src-tauri/vendor/`：仅四个必要crate约2.6MB及原许可证，不保存整个依赖树。保留上游归属与源码哈希清单，Cargo原生path patch，无构建期下载或补丁脚本。
- `app/tests/e2e/native-probe.cjs`及新连接器原生探测：原Deny断言需与正式行为区分；原生资料只能使用scratch合成目录。

## Affected Stories

属于已批准执行计划M0原生技术闸门，并关联M2来源标签语义。没有新的发布或M1—M6完成承诺。先前scratch成功不替代本轮生产验证。

## Test Coverage

- 现有Rust15测试：账号存储、来源诊断、状态与布局；补标签创建/关闭及迟到事件测试。
- 现有TS48测试及类型/lint/build：账号通知、HTML转义、快照和布局。
- HTTP夹具与普通Edge回调：成功回调/仅关闭/错误来源严格区分。
- 正式原生矩阵：A/B隔离、同账号共享、远程权限拒绝、真实WindowProxy与跨来源回调、自关闭清理、后台账号归属、nested/about:blank、来源先关闭、最后标签不复活。
- runtime调度辅助测试：任务保留、顺序、重入和销毁丢弃；移除所有故障注入/实验命令/日志。
- 未验证边界：真实Muse登录及第三方成功、HTTPS/COOP、永久COM失败、长期泄漏与重启会话。真实认证仅由用户操作。

## Risk: High

涉及COM已有unsafe函数内的所有权和运行时事件循环。自有应用仍禁止unsafe。使用精确window_id+不可复用UUID标签，拒绝缺失来源，不复制URL，不在COM回调内销毁controller；关闭/ready/接管结果均不合成登录或连接成功。

## Recommended action

固定方案选择仅vendoring四个必要crate，避免网络bootstrap复杂性；父代理负责依赖配置、锁文件、契约、文档及Git。三代理独立写入vendor、browser后端、features/shell前端。合并后跑全部生产质量检查与合成原生矩阵；不覆盖旧实验报告，不把历史结果冒充本轮证据。回退通过移除四项path patch和对应应用API调用，不能保留半接入状态。

## 当前获批四项功能影响（2026-12-02）

### 目标与依赖面

本次新增范围为用户手动触发的额度优先切号、账号级代理池、共享知识/角色提示组、API Video 风格本地视频画布。实现落在：

- `app/contracts/feature-expansion.ts` 与 `workspace.ts`：新增额度、代理路由、协作组、画布文档 DTO；前后端字段必须同步。
- `app/src-tauri/src/browser/{quota,registry,views,studio,actions}.rs` 与 `feature_store.rs`：账号运行态、额度回调、代理选路、共享本机存储、命令边界和视图生命周期。
- `app/src-tauri/src/{creative.rs,creative/media.rs,lib.rs,build.rs}`、permissions/capabilities/CSP 与 `Cargo.toml`/`Cargo.lock`：本机创意任务、媒体读取/保存、权限和依赖注册。
- `app/src/features/{pages,proxy-pool-page,group-collaboration,video-canvas}.ts`、CSS、`app/src/shell/workspace.ts`、`app/src/bridge/native.ts`：交互、路由、桥接和本机持久化。
- 已新增额度解析/新鲜度、迟到回调归属、代理节点/轮转/本机协议握手、协作提及及画布持久化/任务/媒体行为合成回归；原 CI 覆盖率门禁最终 201 项通过，语句 90.58%、分支 83.42%（阈值各 80%）。

### 风险与并行边界

- 额度接口是未公开的页面接口，变更时只能显示 unknown；额度并不代表登录状态或服务承诺。
- 代理隧道握手的连接/读写共享 1.2 秒截止时间；系统 DNS 解析仍由操作系统同步执行、不可由当前实现取消，因此整体耗时不保证 1.2 秒。隧道成功只说明代理接受了连接，不证明最终出口或 Muse 认证。`workspace_action` 的原生 dispatch 已移到 blocking pool，避免创建网页时的同步代理探测占用 async worker；多节点/多账号累计延迟及真实代理出口仍待人工评估。手动网络测试也通过 blocking worker 执行。
- 协作组只生成各成员的本地提示预览；当前用户需手动复制、切换到账号并在原 Muse 对话发送。不读取聊天历史、不向多个账号自动广播。
- 画布数据与媒体保存在当前用户的本机 IndexedDB；任务状态未知时只查询，不重发。IndexedDB/WebView2 真实生命周期及视频缓存容量需实测。
- 代理和协作后端共用 `feature_store.rs`，命令注册、浏览器状态锁、workspace wiring 与依赖锁文件由主代理独占；这些部分不能由两个子代理并行写。
- 契约冻结后，额度 UI、代理页面 UI、协作 UI、画布 UI 可分别在不重叠文件中并行；普通/创意 WebView 共享代理路由和 feature-store 后端须串行集成。本轮 UI 子代理实际因路径写权限失败、零文件变更，因此实现由主代理串行完成。

### 状态与验证门槛

统一合成检查：npm typecheck/lint 与原 CI `test:coverage`（Vitest 201 项；90.58% statements、83.42% branches，80% 阈值通过）、HTTP 站点 8 项、connector fixture 4 项、Vite build、cargo fmt check、cargo clippy `-D warnings`、Rust 54 项测试、Windows debug build 均通过。最终 debug 壳在新 scratch profile 上另有 19 项既有原生生命周期探针通过。覆盖率最初测得 57.32%/55.06% 未达阈值；恢复并补齐行为测试后，原门禁通过。19 项原生探针只验证既有生命周期/隔离，不代替真实 Muse、代理、生成/恢复或 MSI 安装/启动验收。PR #6 为 draft，未合入或发布；外部 CI 检查尚未返回。

## 本轮累计功能补齐影响（2026-12-02，未替代真实验收）

### 变更面

- `app/src-tauri/src/browser/{actions,downloads,mod,model,product_store,registry,storage}.rs` 与 `creative.rs`：账号组织字段、下载/创意历史、启动中状态保守恢复、本机已保存文件位置、安全的账号清理关联、随机分配前显式失效筛选、活动创意任务休眠保护。
- `app/contracts/{account-organization,task-history,workspace}.ts`、`app/src/bridge/native.ts`、`src-tauri/{build.rs,lib.rs,permissions/workspace.toml}`：原生命令契约、ACL/命令接线与 UI adapter。
- `app/src/features/{account-organizer,task-history,creative-library,local-task-queue}.{ts,css,test.ts}` 与 `app/src/shell/workspace.ts`：账号整理与白名单备份、任务历史、创意收藏、一次性队列及侧栏入口。素材文件以 ArrayBuffer 保存，队列在独立 IndexedDB store 保存任务记录。
- `specs/EXECUTION_PLAN.md` §15、`specs/IMPACT_LATEST.md`、`specs/state.yaml`、本 README：累计状态与验证/未实现边界。

### 风险与缓解

- 导入数据只接受精确白名单键，ID 必须属于当前账号，部分导入只覆盖输入 ID；Rust 再校验组织字段。Profile、Cookie/token、代理凭据不进入备份。
- 文件打开只传本机历史记录 ID；原生从私有 store 取路径、canonicalize，并限制在当前设置下载目录内。Saved 记录不暴露路径 DTO。
- 下载事件没有可信取消分类/进度；未知事件显示 `unknown`。创意请求 ID 是本机 UUID，不代表 Muse 服务端查询 ID；启动后只转 unknown，不伪称远端恢复、不自动重发。
- 本机队列在同一写事务内检查 20 项容量或领取原状态。事务失败、提交前关闭、两个控制器领取同一计划均不会多发请求。冷启动遇到 submitting/processing 转 unknown；missed 须人工确认。移除本机记录不取消远端任务；迟到响应只关联原请求，不重建已移除的记录。
- 自动/手动休眠不得关闭仍有创意 lease 的账号。认证状态未知或超出五分钟不用于永久过滤；预筛并非真实会话证明。
- 素材库仅接收用户选择文件并检查 MIME、签名、单文件大小、条目数和总容量；复用只填表，不自动提交或读取网页聊天。
- 用户最新决定暂缓外部供应商、多供应商/A2A/外部 Agent，保留当前本机功能；暂缓项不作为当前交付阻塞。本次只更新范围文档，不改代码、权限或外发行为。Cookie/CDP/会话同步、自动审批/验证码与热池的既有安全及测量边界不变。

### 验证状态

- `npm run typecheck`、`npm run lint`、`npm run build`：通过。
- `npm run test:coverage`：**231 passed**，语句覆盖率 **88.64%**、分支覆盖率 **81.44%**，原 80% 门槛未变。队列覆盖取消错过的计划、腾出名额、事务中止、关闭、并发领取和容量竞争。
- `npm run test:sites`：8 passed；`npm run test:connectors`：4 passed。
- `cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked`（**62 passed**）及 `cargo build --locked`：通过；构建含非致命 linker 信息。
- `node --test tests/e2e/studio-composer.test.cjs` 与 `settings-menu.test.cjs`：各 1 passed。以上为当前树合成/本机证据。
- 本轮实现代理因隔离路径写权限失败未交付文件；产品实现由主代理串行完成，不能将代理状态当作代码交付。
- 真实 Muse A/B 隔离与恢复、额度源、代理最终出口/DNS、真实生成/下载恢复、MSI 安装启动仍未验收；上一轮 19 项 scratch native probe 不替代这些验收。

## 账号探测：会话、余额与 Muse 资料

- 根因：账号菜单的 `checkAccountSession` 与仪表盘的 `refreshQuota` 是分开的；原先会话响应只携带登录、工作区与虚拟机状态。
- 「探测账号」现在在菜单所属账号的 Muse 标签内一次返回会话、订阅剩余额度及可用的名字/头像。仪表盘仍可单独刷新额度；余额是订阅百分比，不是货币或充值余额。两个入口使用同一份有时间戳的额度，未知和用尽分别显示。
- 回执同时绑定账号、标签和一次性请求标识；导航、关闭或超时后的旧结果不能覆盖新状态。资料仅进运行态快照，不写入别名、持久化账号数据或导入导出文件。头像只回传有大小/尺寸限制的 PNG 缩略图，不回传图片地址。未更改 IPC 权限或依赖。
- `8dc1071` 先复现旧回执不能包含资料和余额、账号行不呈现 Muse 名字。`node --test tests/sites/account-probe.test.cjs` 4/4：包括正常结果、401、无资料、超时仅报告一次、头像请求失败或输入超过 1 MiB、仅查额度时不查资料、0%/无限/未知。
- 前端：`npm run typecheck`、`npm run lint`、`npm run test:coverage`（232/232，语句 88.67%、分支 81.40%，原门槛各 80%）、`npm run test:sites`（12/12）、`npm run test:connectors`（4/4）、`npm run build` 通过。Edge settings/studio 用例 2/2 通过；settings 检查实际解码的头像、仪表盘与侧栏读数一致以及另一账号不变。
- Windows：`cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked`（65/65）、`cargo build --locked` 通过。`tests/e2e/native-probe.cjs` 在全新账号和外壳资料目录执行，21 项通过；其中两项从实际菜单验证合成 B 的 37%、昵称及解码宽度为 40 的 PNG，不覆盖 B 的别名或改动 A；再次探测遇到会话 401 后清除旧余额和资料。
- 原生测试中用于账号探测的 Muse 页面、会话、订阅和图片均由本地夹具应答。该结果不证明真实 Muse 返回这些字段，不代表真实 A/B 登录、重启恢复或安装测试已通过。

## e16 本机补全 · 影响范围

- Target：工作区标签关闭/休眠、原任务恢复、协作确认投递和加密设备迁移。
- Dependents：workspace.ts 的菜单与标签栏、account-menu.ts、native.ts、model/actions/registry/views、creative worker/历史/队列/画布、feature_store、原生命令注册和最小权限。
- Test Coverage：workspace.test.ts、registry/actions/creative tests、站点脚本测试、Edge shell、scratch WebView2。基线 232/232，88.67%/81.40%；新增项必须单独复测。
- Risk: High — 账号归属、页面销毁和认证资料跨设备边界不可由 UI 隐藏代替原生校验。先取消/拒绝/错误用例，再实现；敏感内容不进日志/夹具，默认关闭。
- 用户补充授权：加密登录资料迁移；验证码手动输入，自动批准仅限明确预授权的本机任务。配对撤销不等于远端退出登录。
- 原 Bash 通道 host RPC 超时，备用 Windows CLI 仅允许项目内路径，因此从 c6e0e34 新建 target/worktrees/local-completion，保留原树与运行中的界面。
- 本轮结果：已接入关闭/活动保护、保持活动、逐任务预授权、单成员确认投递、持久化只读原任务恢复、双槽预热及签名加密工作数据迁移。Cookie-only 草稿未接线且已移除；完整跨设备认证迁移仍未实现，验证码手动。运行期队列不改为后台服务。
- 最终合成门禁：266 Vitest（87.27%/80.50%，原门槛各 80%）、46 站点、4 连接器、2 Edge、98 Rust、fmt/Clippy/typecheck/lint/build/Debug；原生 scratch 23、工作数据同机双档案 5 以及 0/2/5/10 预热复测通过。移除只被自身测试引用的 TypeScript 加密试验；正式加密在 Rust。一轮只读审查的两项 P2 均先红灯复现、修复后全套复测。详见 `specs/verifications/e16-local-completion.md`。

## 本轮影响：本机操作审计与探测结果持久化（2026-12-18）

- Target：新增受限 action-audit store 与 `audit_user_action` / `audit_snapshot` / `audit_clear` 命令；前端 `NativeBridge`、工作台事件委托和控制台；记录窗口关闭/托盘退出用户请求；会话/资料/额度探测回执与超时；批量额度刷新等待单个回执后再继续。
- Dependents：`BrowserState` 初始化和存储目录，`storage::save_atomic` 路径安全，Tauri shell authorization，所有 `NativeBridge` 命令使用方、窗口关闭回调及控制台事件展示。`accounts.json`、Profile、Cookie/token 迁移与网页登录逻辑不变。
- Audit fields：动作静态代码、阶段/结果、单调序号、时间戳、受限错误码。禁止记录动作参数、控件值、账号标识/名称、URL、提示词/消息、路径、响应内容和认证材料。按容量上限保留最近记录，损坏文件不覆盖；控制台隐藏仅影响显示，确认删除仅重置 action-audit 文件并保留删除结果记录。
- Probe changes：持久记录发起、成功回执、页面 timeout/unsupported/network/reauth，以及区分页面超时与原生 quota 25 秒 deadline 的错误码；批量额度请求按账号串行等待结果并在失败后继续。unknown 不推断会话失效，也不自动切号或重试网页请求。
- Risk: High — 审计覆盖面和敏感数据泄露风险跨越所有 UI/native command；探测回执 nonce 和延迟结果关联账号/tab。先验证拒绝日志值/密钥、磁盘损坏保留、滚动上限、重复/迟到回执与账号/标签归属。
- Verification：Rust 存储和回执单元测试；TS bridge/UI 事件、审计错误可见、控制台回读；覆盖成功、超时、部分失败与串行批量探测的合成页面；全量前端及 Rust 门禁和 Release 构建。
