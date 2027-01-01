# AGENTS.md

## 用途与适用范围

为在本工作区工作的 AI 编码助手提供项目级约定。适用于当前目录及其子目录；修改子项目时，同时遵守该子项目更具体的开发约定。

使用中文沟通。先阅读相关源码和约定，再提出方案或修改；结论应区分源码事实、设计建议和待验证假设。

## 项目目标与当前状态

- 目标：使用 **Rust + Tauri + TypeScript** 开发图形化工作台，在同一个工作台中管理多个 **Muse for Meta（muse.ai）** 账号。
- 核心需求：账号相互隔离，切换后保留各自有效的登录状态，减少重复输入验证码和重新登录。
- 正式工程在 `app/`，原型在 `prototype/`；参考源码只用于理解，不作为产品验收证据。M1–M6 与后续本机功能已有合成门禁；真实 Muse 账号隔离、会话恢复和安装升级仍待验收。
- 当前开发环境为 Windows。其他平台的支持范围需明确后再实施，不假设已有跨平台兼容性。
- 未经明确要求，不修改参考项目，不创建额外应用骨架，不搬运整套依赖和架构。

### 当前产品状态（2027-01-01，`v0.9.0`）

- 本轮发布版本为 **`v0.9.0`**（基于 `v0.8.0` `main@6ba1f20`，PR #20），完整验证与边界记录见 `specs/verifications/v090-release-verification.md`。
- 本版新增（`v0.9.0`）：诊断与稳定性增强（认证/挑战页路径守卫、3 阶段慢加载诊断条与不删资料「重新连接 / 清空代理直连」、账号菜单「重新连接」、额度单调时间戳与非降级保护、下载完成 Toast 与 `explorer_select_path` 剥离 `\\?\`、双显卡兼容模式）、任务收件箱抽屉（`150` 条有界存储、未读角标与 `Ctrl+K` 联动）、群聊 3.0（顺序接力遇原生卡片暂停与 4 按钮控制、主持人汇总栏、`thread_mismatch` 防串发守卫、`90s`/`180s` 停滞自愈）、应用内已校验更新（`updater.rs`，零新增 Cargo 依赖、`curl.exe` + GitHub 域名白名单 + `ring` SHA-256 校验），以及 [PRIVACY.md](PRIVACY.md)。
- `v0.9.0` 自动化门禁：前端 `typecheck`/`lint`/`build`、**456 Vitest**（33 文件，语句 `85.99%`、分支 `80.00%`、函数 `89.27%`、行 `90.97%`）、**100 站点**、**4 连接器**、**5 组 Edge E2E（14/14）**、Rust `fmt`/`clippy --locked -D warnings`/**159 测试**、Windows WebView2 隔离探针 `native-probe` **23/23**、`native-group-room-probe` **8/8**、`native-workdata-probe` **5/5** 以及真实 Tauri IPC ACL 冒烟（`updater_download_verified` / `updater_install_and_exit` 均放行并进入业务校验）均已通过。
- `v0.9.0` 本地 Release 真实账号只读轮换 CLI 探测（零 UI/CDP/PII）：`--load-wait-secs 10` 越界拒绝（退出码 `2`）；`#6` 通过（退出码 `0`，`session=confirmed`、`workspace=assigned`、`profile=available`、`quota=available`、`remaining=99`、`ok=true`）；`#2,#6` 切换探测在本机超过 300s 未返回（已终止清理，无资料写入），待人工在正式版 GUI 中确认。

### 历史版本状态（2026-12-31，`v0.8.0`）

- 本轮发布版本为 **`v0.8.0`**（基于 `v0.7.0` `main@5eda547`，合入方向一与方向四全部方案 A 能力），完整验证与边界记录见 `specs/verifications/v080-release-verification.md`。
- 本版新增（`v0.8.0`）：WebView2 按需只读内存采样（`memory.rs`，`#![forbid(unsafe_code)]`、零新增依赖）与仪表盘高占用空闲一键休眠建议、`Tab.loadStartedAt` 冷加载慢提示（`15s`/`45s`）与 CLI `--load-wait-secs <15..=120>`、全局 `Ctrl+K` 命令面板（打开前 `layout.setVisible(false)` 避让原生 WebView2）、群聊「Markdown + 缓存图片」图文目录导出（`group_history_export_bundle` / `group_history_open_export`）、结构化更新摘要（`renderUpdateDetails()` 局部更新不清空表单），以及 `.github/workflows/verify.yml` 补全与 `.github/workflows/release.yml` 自动发版核验流水线。
- `v0.8.0` 自动化门禁：前端 `typecheck`/`lint`/`build`、**440 Vitest**（32 文件，语句 `86.01%`、分支 `80.03%`、函数 `87.6%`、行 `91.3%`）、**99 站点**、**4 连接器**、**5 组 Edge E2E**（`studio-composer`、`settings-menu`、`ui-theme`、`ui-routes`、`command-palette`，零控制台错误）、Rust `fmt`/`clippy --locked`/**153 测试**、Windows WebView2 隔离探针 `native-probe` **23/23**、`native-group-room-probe` **8/8**、`native-workdata-probe` **5/5** 以及真实 Tauri IPC ACL 冒烟（3 个新命令全部放行）均已通过。
- `v0.8.0` 候选 Release 真实账号只读轮换 CLI 探测（零 UI/CDP/PII）：`--load-wait-secs 10` 越界拒绝（退出码 `2`）；`#2` 通过（`36s`、`100%`、`31B`）；`#5↔#4` 三步无冷加载超时（`ok=true`，较 `v0.7.0` 固定 `45s` 超时显著改善，`#5` `vm=DISABLED`/`profile=missing`/`98%`/`31B`，`#4` `profile=available`/`99%`/`31B`）；`#3` 通过（`29s`、`100%`、`31B`）。
- 待人工/外部验收：真实多账号内存条与休眠保留登录态、真实 Muse 页面下 `Ctrl+K` 不遮挡、真实带图群聊图文目录导出、`#1` 原页手动重登、历史视频惰性占位恢复策略、真实代理出口/`407`、物理双设备迁移及 MSI/NSIS 实机安装升级与代码签名。
- 队列最多 20 项、未来 30 天；授权绑定账号 UUID、完整内容、规格与时间，领取及审计同事务。定时器比本次预期触发晚超过 60 秒时标 missed 并清除批准；准时的已知 busy 重试保留授权。未知结果绝不重发。
- 代理只在新视图创建时绑定，失效 fail-closed；隧道成功不证明最终出口。协作 dispatched 不等于服务端成功；原任务恢复只读、不重发（历史视频因惰性占位在零点击红线下维持 fail-closed）。
- 工作数据迁移只含所选组织信息、收藏和协作组，不含 Profile、Cookie/token 或登录存储。`.musecred` 导出强制 `PBKDF2 + AES-256-GCM`。配对撤销只阻止本机后续导入，不能撤回已解密数据或注销服务端会话。
- **未实现**：进程退出后任务执行、完整跨设备 Profile 登录资料迁移。验证码、两步验证和第三方安全挑战手动。未安装 Windows 调度任务或常驻服务。
- 外部供应商、多供应商/A2A/外部 Agent 按用户决定暂缓，不计当前交付阻塞；只有用户重新要求后再规划。
- `v0.4.0` 自动化门禁：前端 `typecheck`/`lint`/`build`、**411 Vitest**（30 文件，语句 `86.9%`、分支 `80.41%`、函数 `89.09%`、行 `92.54%`，门槛各 `80%`）、**96 站点**（含 `group-room-observe.test.cjs` 4 项、`group-room-send.test.cjs` 5 项及「虚拟形象」占位名过滤回归）、Windows WebView2 隔离探针 `native-group-room-probe.cjs` **8/8 PASS**；Rust `fmt`/`clippy --locked`/**142 测试**通过。
- 历史 `v0.3.0` 真实 6 账号轮换实测（零 CDP、脱敏）：6/6 会话有效、6/6 工作区已分配、6/6 双层额度可读、5/6 资料可用（`#3` 为 `profile=missing`）；`#2→#6→#2` 切换隔离、真实生图（`#5` 22.7s）、多参考（`#1` 26.7s）、冷却跳过与真实 MP4 视频（`#1` 74.8s `4.1MB`）、`#5`（`303506` B）与 `#1`（`10030` B）历史图片只读恢复通过。真实会话过期重登、真实代理出口、`.musecred` 物理双设备迁移与 MSI/NSIS 安装升级仍未验收。
- 用户日常登录必须用 Release 与默认资料，不打开 Debug 或临时档案替代日常账号。只让用户在原页输入认证信息；不读取真实 Profile、截图认证内容或向真实账号启用 CDP。
- 正式发布产物交付至 `app/src-tauri/target/release/0.7.0/`（基于 `main@472f187` / PR #16 / 标签 `v0.7.0` 在独立 scratch 目录构建并通过 Windows Installer COM 只读核验，已上传 GitHub Release `v0.7.0`，未签名、未执行实机安装升级）：`muse-multiple.exe`（`15,236,608` B，SHA-256 `46D4D87B98ADBA818FFABF1363BD53B2D9780C2B4A54392C58E93A8C9B1F90C6`）、`Muse-multiple_0.7.0_x64-setup.exe`（`3,831,383` B，SHA-256 `81699CBEB6CB37A52E5AAA357A67DDF141D1F49932A685D5ED85A9F038D3E1C0`）、`Muse-multiple_0.7.0_x64_en-US.msi`（`5,431,296` B，SHA-256 `CD0B46A068711B304101FDC60A53D204CE2C139BFA5C09C0A3B9B2F7A90A25EB`）与 `SHA256SUMS.txt`（`287` B）。`v0.6.0` 未单独发版，已并入 `v0.7.0`；`v0.5.0` 安装包同步发布于 GitHub Release `v0.5.0`。

## 参考项目与源码边界

| 本地源码目录 | 参考目的 |
| --- | --- |
| `muse-launcher-main/` | 参考跨账号共享 `fetchSubscriptionAction` ID、双层额度与附加词元、休眠组、带账密本地代理中继与 `.musecred` 加密凭证库 |
| `muse-panel-main/muse-panel-main/` | 学习多账号工作台交互、分组与多列布局、独立持久化会话、切换、休眠与恢复；三路额度读取与 iOS 视图池参考 |
| `muse-switcher-main/muse-switcher-main/` | 学习 Muse 登录态的存储范围、账号快照切换与失败条件、视频上限探测与附件超限快速检测 |
| `multi-agent-account-manager-main/` | 参考五态健康指示点、紧凑双层额度卡、1.2s 错峰定时巡检、同代理保活与脱敏页面报错日志 |
| `muse2api-main/muse2api-main/` | 只读对照 Muse API 服务端的账号池、视频/图片查看器提取、独立冷却与换号重试、会话诊断；不照搬服务器持有 Cookie 方案 |
| `museAPI-video-main/` | 参考项目分组栏、灵感模板库、镜头简报公式、多素材槽与无限画布交互 |
| `rust-anything-main/rust-anything-main/` | 参考 Rust 模块组织、所有权、错误处理、可复现测试、外部进程超时和工程检查；其迁移/FFI/代码生成能力不是工作台需求 |

参考代码均只作理解，不是必须照搬的模板。Muse2API是Python服务，不能把其服务端按任务隔离、Cookie导入和代理行为误作本工作台已实现能力；也不要因rust-anything具有迁移、FFI或代码生成模块而为工作台引入这些能力。

参考入口：
- [技术对比报告](Muse-多账号工作台技术对比报告.md)：会话设计分析和待验证事项；若与实际源码或新验证结果冲突，应更新结论。
- Rust 开发约定：`rust-anything-main/rust-anything-main/CLAUDE.md`、`CONTRIBUTING.md`、`docs/pitfalls.md`。
- Rust 设计理由与验证记录：同项目的 `DECISIONS.md`、`docs/STATUS.md`。

## 多账号与登录态约定

- 设计基线：每个本地账号档案拥有稳定 ID 和独立的持久化 WebView 浏览资料；显示名、排序或分组变化不得改变其存储身份。
- 切换账号应切换视图及其所属浏览资料，不以在共用资料中反复覆盖 Cookie 作为默认架构。
- 隐藏、休眠、销毁 WebView 与删除账号数据是不同操作。释放页面资源不得顺带清除登录资料。
- 首次登录由用户完成。会话过期、被撤销、用户退出或服务端要求安全验证时，允许并明确提示重新登录；不得承诺永久免登录。
- 登录弹窗、重定向和回调必须归属于发起认证的账号上下文；不能误用默认资料或其他账号的会话。
- 区分页面热状态、浏览资料持久化和服务端会话有效性。页面还在、Cookie 存在或曾登录过，不足以证明当前仍已登录。
- 页面回收或重启后是否恢复登录必须实测；不要假设 sessionStorage、进程内状态或会话型 Cookie 一定跨生命周期保留。
- 删除、重置或导出账号资料必须有明确作用范围；破坏性操作需用户确认，且不得影响其他账号。
- 会话凭据不得进入源码、日志、测试夹具、报告或普通配置。默认不提供明文 Cookie 或令牌导出，不索要用户密码和验证码。

## Rust 与 Tauri 编码规范

- 用职责清晰的模块和小函数组织代码，优先标准库、平台原生能力和已有依赖；不为单一实现添加抽象层。
- 默认私有，仅公开调用方需要的接口。明确使用 `struct`、`enum`、`Option` 和 `Result` 表达数据及状态，避免靠字符串或魔法值约定行为。
- 优先借用，只有需要持有数据时才取得所有权或克隆；不为消除编译错误盲目添加 `clone()`、共享锁或全局可变状态。
- 对文件、网络、平台 API 和外部输入错误使用 `Result`、`?` 并补充操作上下文；生产路径不得用无说明的 `unwrap()`、`expect()` 或 `panic!()` 处理可恢复错误。
- 新工作台的自有 Rust 代码默认禁止 `unsafe`。确需原生互操作时先说明必要性和替代方案，不直接照搬参考项目的 FFI 代码。
- Rust 负责受信任的账号资料映射、存储与原生视图生命周期；TypeScript 负责界面和交互。Tauri command 保持边界清晰，返回可序列化的数据及错误。
- Rust 端校验前端传入的账号 ID 和操作参数。存储路径由受信任代码生成，不能直接接受任意前端文件路径。
- 远程 Muse/Meta 网页及认证弹窗默认不获得本地文件、系统命令或账号管理权限；按最小权限配置 Tauri capabilities。
- 查询与所选版本匹配的 Tauri 官方文档，核对 WebView 数据目录、数据存储标识、弹窗及多视图 API 的平台限制。
- Windows 的 WebView2 与 macOS 的 WKWebView 分别验证；Electron partition 不能直接当作 Tauri API 使用。
- 工具链与依赖版本按工作台实际兼容性确定。不要直接继承参考项目的最低 Rust 版本、依赖列表或构建参数。

## 修改与验证流程

1. 明确改动目标、涉及文件和可验证的完成条件；保留用户已有修改，不顺带重构或格式化无关文件。
2. 修复缺陷先补复现测试，并确认旧实现会失败。单元测试覆盖本地逻辑，集成测试覆盖持久化、平台边界和账号隔离。
3. 测试使用临时资料目录和合成凭据，不读取、覆盖或清理用户真实浏览资料。
4. 外部程序使用参数化调用，设置适当超时并处理退出状态；阻塞操作不得卡住界面或异步执行线程。
5. 修改 Rust 后，在实际 crate 根目录执行以下检查；检查范围不足、环境缺失或用例跳过都应明确报告：

```powershell
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

需要格式化时先运行 `cargo fmt`。修改 TypeScript 后执行实际 `package.json` 中已有的类型检查、测试和构建脚本；没有配置时明确说明，不虚构命令或通过结果。

涉及会话的改动至少验证：A/B 分别登录、A → B → A、视图销毁后重建、应用重启、单账号退出或删除，以及失效会话重新认证。未做真实账号测试时，不能声称“免重复登录已验证”。

记录重要设计取舍、平台限制和实际验证结果。完成后说明改了什么、执行了哪些检查、哪些问题仍未验证。

## Git 与 GitHub 协作

- 项目名称为 `Muse-multiple`，公开远程仓库为 `https://github.com/jiajiayaofacai/Muse-multiple`。
- 工作区根目录用 Git 管理自有代码、原型、文档与配置；本地参考源码目录只供学习，保持根 `.gitignore` 排除，不上传。第三方 vendored crate 的原始文档与许可证保持不动。
- 同步频率：每次完成一轮有明确范围的改动并运行相关检查后，立即提交并推送当前功能分支；不是每次保存文件或子代理的中间状态都推送。
- 使用 Conventional Commits；不直接在 `main` 提交，功能分支经 PR 合入。失败、跳过及尚未执行的检查必须如实说明。
- 推送前检查 `git status`、暂存文件清单和敏感信息。浏览资料、真实凭据、调试日志、索引数据库和临时文件不得提交；不能用忽略规则代替实际检查。
- 多个子代理可并行开发，但必须划分互不重叠的写入目录、先确认共享接口；根配置、契约、依赖锁文件由主代理统一维护。
- 子代理不提交、不推送、不自行合并；主代理负责整合、验证、提交和远程同步。推送失败时保留本地提交并明确报告，禁止强推或重写历史。
- 现有[执行计划](specs/EXECUTION_PLAN.md)已获批准。超出已批准范围的正式开发须先补充计划并获得用户明确批准；未通过真实认证与隔离验收，不宣称多账号已免重复登录。

## 本文档检查

在工作区根目录运行：

```powershell
Test-Path -LiteralPath .\AGENTS.md
Select-String -LiteralPath .\AGENTS.md -Pattern '^## '
```
