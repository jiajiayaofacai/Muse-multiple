# Muse 多账号工作台技术对比报告

本报告说明为什么选用独立浏览资料，而不是在同一资料里覆盖 Cookie。参考项目及其 CodeGraph 索引不随本仓库分发；下文的引用路径按相应参考项目的源码根目录定位。参考设计不是工作台的验收结果。

截至 **2026-12-30**，产品正式版基线为 **`v0.7.0`**（`main@472f187`，PR #16，标签 `v0.7.0`，整合 `v0.6.0` P1 与 Muse-multiple 2.0 三栏桌面工作台 UI 全面重构；`v0.5.0` P0 为 `main@99ef5b4` / PR #15）。本报告覆盖 **7 个参考项目**（6 个 Muse 相关项目与 `rust-anything` Rust 工程参考）。产品概览见 [README.md](README.md)，开发与安装包校验见 [app/README.md](app/README.md)，`v0.7.0` 全量验证见 [v070 验证报告](specs/verifications/v070-release-verification.md)，参考项目早期核对见 [v2 升级计划](specs/plans/PLAN-2026-12-26-probe-and-creative-upgrade.md)，原生群聊方案见 [`v0.4.0` 群聊方案](specs/plans/PLAN-2026-12-27-native-group-chat-room.md)，P0/P1 历史规划见 [`v0.5.0`（P0）开发计划](specs/plans/PLAN-2026-12-28-v050-group-chat-2-and-hardening.md) 与 [`v0.6.0`（P1）规划方案](specs/plans/PLAN-2026-12-28-v060-slim-rail-health-audit-and-history.md)；历史 `v0.3.0` 自动化门禁与脱敏实测见 [probe-creative-v2 验证报告](specs/verifications/probe-creative-v2.md)，更早阶段证据保留在 [e16 验证矩阵](specs/verifications/e16-local-completion.md)。已实现的是签名加密非敏感工作数据迁移与可选 `.musecred` 口令加密凭证备份，不是完整跨设备 Profile 登录态迁移；定时队列也不在工作台退出后执行。

## 选型结论

**以 Muse Panel 为架构主参考，在 `v0.3.0` 中按最小权限原则吸收其余参考项目的探测、创意工作台与画布能力。** 用户在各自的 WebView 内按 Muse for Meta（`muse.ai`）流程登录。Rust 将稳定账号 ID 映射到独立持久化资料；TypeScript 管理列表、选择和布局。切换显示的视图、释放页面均不清除资料。这样避免了工作台主动丢弃会话，但不能保证重启后仍登录；服务端仍可要求重新认证。

| 项目 | 管理与切换方式 | 会话/隔离模型及限制 | 对 Rust + Tauri + TypeScript 的参考价值 |
| --- | --- | --- | --- |
| **Muse Panel**（`xiezhaoye/muse-panel`） | Electron 桌面版支持分组、多列并排、隐藏与休眠；Swift iOS 版提供单页切换、预热与回收；`v0.4.0+` 补充三路额度读取与低频保活 | 桌面版按账号 ID 绑定持久化 partition；休眠卸载视图，再用同一 partition 重载。服务端仍可能要求重新认证 | **高。** 参考稳定账号绑定、视图生命周期、账号删除边界、三路额度读取（含 `__reactFiber$` 直读）及 6h 低频保活；Electron partition 不等于 Tauri API |
| **Muse Launcher**（`seekstars306/muse-launcher`） | 桌面多账号启动器，含双层额度与附加词元显示、休眠组、本地代理中继及加密凭证备份 | 参考其共享 `fetchSubscriptionAction` ID、带账密本地代理中继与 `.musecred` 口令加密备份；不替代本机独立 WebView2 资料 | **高。** 吸收共享 Action ID、周额+重置日+附加词元（`xxxB`）、休眠组、代理 407 诊断及 `PBKDF2 + AES-256-GCM` `.musecred` 备份 |
| **Multi-Agent Account Manager**（`ldjx7/multi-agent-account-manager`） | 多智能体账号管理面板，强调健康态可视化与错峰巡检 | 仅参考其前端状态模型与调度节奏；不照搬第三方平台或服务端凭据托管 | **中高。** 吸收五态健康指示点、紧凑双层额度卡、1.2s 错峰定时巡检、同代理防限流低频保活与脱敏页面报错日志 |
| **Muse Account Switcher**（`lucaisgrowing/muse-switcher`） | Chromium 扩展保存 Cookie/Web Storage 快照，切换时清理目标存储、恢复快照并重载标签；`v1.9.8` 含视频上限探测与附件超限检测 | 属于同一浏览器资料内的覆盖式切换，多标签共享同一环境；IndexedDB 是可选实验，Web Storage 依赖目标 origin 和当前标签 | **中。** 了解存储域与失败场景，并吸收 7 天视频上限探测、7 MiB 大图预压缩与 `ATTACH_REJECT_RE` 超限快速检测；不用于同窗并行独立账号 |
| **muse2api**（`czg86389-hub/muse2api`） | Python/FastAPI 服务把 Muse 网页能力封装成 API，含服务端账号池、调度与 Chromium/CDP 驱动；`v1.6.18` 适配 Muse Video 2 / Image 2 | Store 将账号 Cookie 写入服务端 JSON；Engine 为生成操作创建并销毁 CDP BrowserContext，非桌面长期可见 Profile | **局部参考。** 吸收懒加载视频查看器提取、`#62` 图片查看器升级、独立视频冷却与换号重试、同源 `blob:` 缩略图观察与失败回归测试；不照搬服务端持有 Cookie |
| **museAPI-video**（`LIUFelix2004/museAPI-video`） | 面向创意视频生产的前端工作台与无限画布交互参考 | 纯界面与交互参考，不提供账号隔离或原生桌面存储能力 | **中高（交互）。** 吸收项目分组栏、账号池摘要胶囊、灵感模板库、镜头简报公式、多素材槽及无限画布（多画布、Select/Hand、光标缩放、Shift 多选、小地图、DAG 上游聚合） |
| **rust-anything** | Rust 迁移工具执行分析、桥接、记录、回放、差异比较和门槛检查；`enable/disable` 指实现切换 | 不提供 Muse 账号管理、WebView 会话隔离或登录恢复能力 | **Rust 工程实践参考。** 借鉴职责拆分、错误边界、先写回归测试、有界外部进程和 `fmt`/Clippy/`test` 验证 |

本报告早期章节基于 Muse Panel、Muse Account Switcher、muse2api 与 rust-anything 的本地源码分析及 CodeGraph 0.9.7 索引（`muse2api-main/muse2api-main/`：53 个文件、1,587 节点、3,365 边，索引位于被忽略的 `.codegraph/`）。`v0.3.0` 新增的三项参考项目及其最新版本差异见下方专题章节与 [v2 升级计划](specs/plans/PLAN-2026-12-26-probe-and-creative-upgrade.md)。查询结果用于源码导航，不代表参考服务已运行或认证已实测。

下文将项目文档声明、当前源码事实和待实测假设分开。Muse最新登录链路、服务端会话寿命及Windows真实账号恢复仍未通过本次CodeGraph或静态阅读验证。目标平台以当前Windows作为首个验证环境。

2026-11-23，用户说明普通登录的电话/邮箱、验证码和可选两步验证都在原网页完成；代理未实测完整流程，见[网页登录基线](specs/verifications/MUSE-LOGIN-BASELINE.md)。后续批准的来源账号连接器有历史原生合成证据：正式接入首轮 13 项，扩充后 15 项，加入空白标签回归后 16 项，见[正式接入结果](specs/verifications/CONNECTOR-PRODUCTION-RESULTS.md)。这不是第三方服务或真实登录验收。

## Muse Panel：每个账号拥有自己的浏览资料

**桌面版。** 本地账号 ID 与 `persist:muse-<id>` 绑定，显示名、分组和排序另外保存在 `config.json`。热切换保留组件与页面，手动或分组自动休眠后卸载视图；重建时复用原 partition，但不保证保留进程内表单或服务端登录。删除分组会迁移账号，删除账号则请求清除该账号的浏览数据。

源码：`src/renderer/src/App.tsx:165`（增删和休眠）、`src/renderer/src/components/AccountColumn.tsx:116`（创建视图）。接口见 [Electron Session](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)。

**参考项目的新窗口支持。** Electron 主进程让列出的 Muse/Meta 站点沿用来源账号 partition 打开弹窗，其他弹窗交系统浏览器（`src/main/index.ts:66`；清理见 `:153`）。这不是工作台的外链策略，也不证明普通登录需要弹窗。只有实际出现新窗口时，才分别验证来源账号、opener 和回调。

**iOS 版。** 每个 UUID 对应一个 `WKWebsiteDataStore(forIdentifier:)`。自动池上限为 2（含当前页），手动常驻另有策略；内存回收或挂起后可在原存储中重建。冷切换截图只改善显示。Cookie 和页面标记仅表明曾登录；未登录即切出的草稿还可能丢弃。删除账号会释放视图并尝试移除其存储。

源码位于 `ios/MusePanel/`：`WebViewPool.swift:43`、`:121`（复用、存储），`AppModel.swift:68`（切换、挂起、删除），`AccountStore.swift:95`（登录标记）。

**何时仍需登录。** 首次添加、资料清除或移位、会话型状态无法恢复、退出、服务端撤销或要求再次验证时，都可能需要重新登录。参考项目的 `README.md:24` 将重启后保持登录列为预期；应以重启后原页显示的身份及可用性验收。

## Muse Account Switcher：同一浏览器资料中的快照切换

**账号管理。** 用户自行登录，主动保存、命名或更新档案。默认采集 Muse 域下可读 Cookie（含 HttpOnly）和所选标签当前来源的 Web Storage；可选 Meta 域需额外权限。IndexedDB 快照与切换时清除是两个独立选项，均默认关闭。见 `README.md:36`、`background.js:322`。

**切换与保留。** 扩展清除目标域原状态、恢复快照并重载一个标签。同一资料的其他标签共享 Cookie；切换前不自动保存离开的账号，也不确认恢复后的认证结果。续期后的状态需手动更新。没有 Muse 标签时，新建标签后提前返回，仅已恢复的 Cookie 可用。

保存时记录来源，恢复 Web Storage 时未核对来源；`muse.ai` 与 `auth.muse.ai` 不可互换。默认不清除 IndexedDB 可能留下旧账号数据；启用快照也不保证无损还原 Blob/File。见 `background.js:284`、`:441`。

**何时仍需登录。** 快照不完整、存储恢复失败或站点要求验证时，应回原页正常登录。`README.md:62` 将设备绑定列为可能解释，不是已核实的服务端规则；快照恢复不等于认证成功。

## rust-anything：Rust工程实践参考

该仓库是Rust编写的迁移工具，不是Muse账号/WebView项目。源码与规范显示可参考的做法是：按职责组织模块（`src/lib.rs:10-72`）；小改动先写旧实现会失败的回归测试，并按单元、循环/桥接、原生和全应用分层（`CONTRIBUTING.md:55-69`）；新增或收尾时运行`cargo fmt`、`cargo clippy --all-targets -- -D warnings`、`cargo test`，有行为变化时更新状态说明（`CLAUDE.md:5-7`、`CONTRIBUTING.md:110-126`）；以`Result`/上下文报告失败并给外部命令设超时、关闭stdin、限定输出（`src/process.rs:31-50,58-90`）；区分fixture测试、真实项目验证、跳过和未测试（`docs/STATUS.md:3-8`）。

`DECISIONS.md`记录设计理由和可复审取舍；`docs/pitfalls.md`记录真实踩坑，例如测试覆盖遗漏、外部命令超时及路径相对工作目录的问题。工作台应将这些转化为本地可执行测试、受信任账号ID/路径边界、明确错误和有界原生操作。rust-anything自身也有大量FFI/codegen/桥接实现；它们服务于代码迁移产品，**不是**工作台所需能力，不能因为参考工程包含就增加依赖或`unsafe`。

## muse2api：服务端API与账号池，不是桌面账号工作台

本地项目源码以Python为主，另含JavaScript扩展、HTML管理面板及Docker/systemd部署；没有Rust crate。README自述将muse.ai网页端对话、生图、生视频包装为OpenAI兼容API，并提供管理页、账号池和扩展（`muse2api-main/muse2api-main/README.md:58-94`）；这是项目文档描述，本轮没有启动服务或接入Muse验证。

- **入口与层次。** FastAPI入口`app.py`组装`Config`、`Store`和`MuseEngine`，定义API及管理路由（`app.py:51-92,1629-1630,1954-2037`）。Engine经CDP控制无头Chromium（`engine.py:313-327,364-416`）。
- **账号与并发。** Store将账号和任务JSON持久化，并原子替换文件；公共账号视图省略Cookie和代理秘密（`store.py:76-96,110-147`）。账号池管理器管理总并发槽位和每账号租约，避免同账号并发互相踩踏（`app.py:95-188`）。`_account_operation`在维护时加租约、快照账号配置，最终关闭页面、清本地代理快照并释放租约；CodeGraph显示其调用方包括代理检测、会话探测与重登（`app.py:194-234`）。可借鉴租约、资源释放和请求快照的回归测试，不直接复用全局调度实现。
- **隔离语义。** Store写入上游Cookie（`store.py:110-131`）；Engine通过`Target.createBrowserContext`创建上下文、`Target.createTarget`新建页面，操作结束调用`Target.disposeBrowserContext`（`engine.py:465-538`）。这是服务端生成操作的短生命周期隔离，不是每个用户账号持有、跨销毁/重启复用的桌面浏览资料。不得把BrowserContext隔离当作工作台稳定资料/真实登录恢复证据。
- **测试与安全提示。** 项目有代理路由、并发、会话健康、Cookie要求及媒体等Python/Node测试；例如代理测试断言秘密不进入公开响应、忙账号不能修改配置、代理失败不假报会话成功（`tests/test_account_proxy_routing.py:20-49,75-105,120-134`）。测试以隔离临时目录和合成数据为例，值得参考其“副作用不泄漏到账号状态”的断言。Cookie导入、服务器JSON存储、无头自动化、代理/云端保活和在线升级都不直接符合本工作台的最小权限与用户本地可见浏览资料模型。

## v0.3.0 新增三项参考项目对比

以下三个项目在 `v0.3.0` 升级中补充纳入只读对照（详见 [v2 升级计划](specs/plans/PLAN-2026-12-26-probe-and-creative-upgrade.md)），仅吸收与本机隔离、最小权限原则兼容的设计：

- **Muse Launcher（`seekstars306/muse-launcher`，本地 `v1.5.1` / GitHub `v1.8.0-rc.1`、`v1.7.1`）**
  - **已吸收**：跨账号共享 `fetchSubscriptionAction` ID、双层额度展示（周额 + 重置日 + 附加词元 `xxxB`）、休眠组、带账密本地代理中继与 HTTP 407 诊断、以及 `.musecred`（`PBKDF2 + AES-256-GCM`）口令加密凭证备份。
  - **不照搬**：不将凭据明文写入普通配置或日志，不自动在多设备间静默同步会话。
- **Multi-Agent Account Manager（`ldjx7/multi-agent-account-manager`，本地 `v0.4.0` / GitHub `v0.9.14`）**
  - **已吸收**：五态健康指示点、紧凑双层额度卡、1.2s 错峰定时巡检、同代理防限流低频保活与脱敏页面报错日志。
  - **不照搬**：不默认开启无限制后台自动审批，也不引入与 Muse 无关的多供应商托管逻辑。
- **museAPI-video（`LIUFelix2004/museAPI-video`，本地 `4267e2b` / GitHub `3105224`）**
  - **已吸收**：快捷创意台的项目分组栏、账号池摘要胶囊、灵感模板库、镜头简报公式与多素材槽，以及无限画布 v2 的多画布管理、Select（`V`）/ Hand（`H`）、光标中心缩放、Shift 多选、内联编辑、小地图与 DAG 上游聚合。
  - **不照搬**：不将远端代理服务当作本机必备依赖，不放弃本机 IndexedDB 无损迁移与任务未知不重发约束。

## 2026-12-28 六参考项目最新动态与 `v0.4.0`–`v0.6.0` 取舍

| 参考项目 | 2026-12-28 GitHub 最新 | 关键新增事实 | 本项目对应版本 |
| --- | --- | --- | --- |
| `seekstars306/muse-launcher` | `v1.8.0-rc.1` / `6c110c2` | 独立旁聊通道、多账号系统通知提醒、云浏览器 H.264 检测防卡顿 | `v0.4.0` 已参考旁聊隔离；`v0.5.0` P0-1 吸收桌面通知提醒 |
| `xiezhaoye/muse-panel` | `v1.0.0` / `ee23b0f` | Electron 轻量版冻结、原生版对外；6h `POST /api/auth/check` 保活；额外永久额度缓存回退 | `v0.5.0` P0-4 吸收主动保活与额外词元防抖 |
| `lucaisgrowing/muse-switcher` | `v1.9.10` / `e40fde1` | 多图接力、极简窄侧栏（头像额度环）、账号安全体检、WebView2 `:80`/TUN 代理边界 | `v0.5.0` P0-2 吸收多图接力；`v0.6.0` P1-1/P1-2 吸收窄侧栏与代理体检 |
| `ldjx7/multi-agent-account-manager` | `v0.9.18` / `58ac3cf` | 修复 Muse 连接 GitHub 授权拦截、桌面代理测速与 TUN 旁路诊断 | `v0.5.0` P0-3 加固连接器 OAuth；`v0.6.0` P1-2 吸收代理测速 |
| `czg86389-hub/muse2api` | `v1.6.20` / `05343ed` | 多图引用灯箱隔离、`@Image1` 直生、周额度轮换加固 | 持续参考其失败回归断言，不照搬服务端明文 Cookie 池 |
| `LIUFelix2004/museAPI-video` | `3105224` | 无新功能提交 | 主体能力已在 `v0.3.0` 吸收 |

- **`v0.4.0` 群聊形态取舍**：弃用早期多列并排方案，采用「微信群式单流时间线 + 右侧按需滑出原生 WebView2 抽屉」——既保留多成员共享上下文与 `@成员`/`@全体` 并发发信体验，又让审批卡、安全卡片与连接器 OAuth 100% 在真实原生页面中完成，避免逆向 Noise 私有协议的脆弱性。

## CodeGraph索引与源码查询

已实际使用CodeGraph 0.9.7为`muse2api-main/muse2api-main/`初始化并索引：53个扫描文件、1,587节点、3,365边；数据库3,334,144字节，`pendingChanges=0`。项目含Python、JavaScript和YAML，索引留在本地且被根`.gitignore`排除。查询`MuseEngine`定位`engine.py:313`、`chat_completions`定位`app.py:1629`；查询`_account_operation`得到5个调用点及5类被调资源。CodeGraph关系图用于定位与导航，结论再对照源码阅读；它不运行服务、不证明Muse登录/授权，也不自动验证行为。

仅在另有本地参考源码和索引时，在含下列目录的工作区运行；普通克隆无需执行：

```powershell
codegraph status --json .\muse2api-main\muse2api-main
codegraph query MuseEngine --path .\muse2api-main\muse2api-main --limit 12
codegraph callers _account_operation --path .\muse2api-main\muse2api-main --limit 20
codegraph callees _account_operation --path .\muse2api-main\muse2api-main --limit 20
codegraph files --path .\muse2api-main\muse2api-main --filter tests --format grouped
```

## Tauri 工作台的实现取舍

- **Windows。** 正式工程实际锁定Tauri 2.11.5 / tauri-runtime 2.11.3 / runtime-wry 2.11.4 / Wry 0.55.1，并对四个必要crate做固定本地补丁（来源、许可证、哈希及边界见[vendor说明](app/src-tauri/vendor/README.md)）。Rust以稳定UUID映射每账号独立`data_directory`，用可见子WebView管理页面；本地合成验证已覆盖账号存储隔离和连接器child生命周期，不等于真实Muse会话跨重启已验收。WebView2也支持一个UDF内多个原生Profile；是否改用须以工作台内存/隔离测量和当前锁版本API评估，不从Electron partition直接推导。 [Tauri 2.11.5 WebviewBuilder](https://docs.rs/tauri/2.11.5/tauri/webview/struct.WebviewBuilder.html) · [WebView2 UDF](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder) · [WebView2多Profile](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/multi-profile-support)
- **macOS。** 如果需要支持 macOS，在 14 及以上用 `data_store_identifier([u8; 16])` 绑定稳定的账号标识，保持非隐私模式。WKWebView 用的是系统数据存储，Electron 的 partition 目录结构不能直接套用。更早的 macOS 和 Linux 如需纳入支持范围，应分别验证隔离与持久化，再承诺支持。 [Tauri 数据存储标识](https://docs.rs/tauri/2.12.7/tauri/webview/struct.WebviewBuilder.html#method.data_store_identifier)
- **单窗切换与弹窗。** 正式工程以原生child WebView在同一shell窗口显示/隐藏账号内标签；Windows connector child复用真实来源environment及opener，新窗口归属与自关闭已作合成原生验证。文档和系统浏览器链接仍按各自固定策略处理；不能把所有新窗口猜成认证。macOS/Linux的多视图和来源配置尚未实现或本轮验证，不据Windows结果承诺支持。 [Tauri 2.11.5 NewWindowResponse](https://docs.rs/tauri/2.11.5/tauri/webview/enum.NewWindowResponse.html) · [M0正式接入结果](specs/verifications/CONNECTOR-PRODUCTION-RESULTS.md)
- **认证归属与权限。** 本地TypeScript界面持有有限账号管理指令；远程Muse/Meta页面无本地文件、系统命令或账号管理权限。Windows connector child复用来源WebView2 environment；其他平台需按对应runtime API单独评估。 [Tauri 2.11.5权限模型](https://v2.tauri.app/security/capabilities/)
- **侧栏排序与分组（`v0.3.0`）。** 采用与 Google Chrome 网站收藏一致的交互模型：Pointer Events 自由拖拽排序（5px 防误触阈值、`Escape` 取消、`Alt + ↑ / ↓` 键盘排序），无置顶硬墙（跨置顶/普通边界自动切换 `pinned`）；文件夹式分组下未分组账号直接留在顶层（无假容器），支持新建空文件夹、折叠/展开、重命名、非破坏性解散与跨文件夹拖入拖出。账号 `groupName` / `pinned` / `sortOrder` 复用现有 `update_account_organization` 原子持久化在 Rust `accounts.json`（零新增 Tauri 命令、不改稳定 UUID/Profile）；空文件夹、显示顺序与折叠态保存于前端 `localStorage`。
- **探测、代理与凭证边界（`v0.3.0`）。** 额度探测支持页面面板、React Fiber 与 RSC 回退三路读取；带账密代理通过本机认证中继转发，不向远端网页暴露凭据；`.musecred` 强制用户口令加密导出（`PBKDF2 + AES-256-GCM`），与仅含组织信息/收藏/协作组的非敏感工作数据迁移严格区分。
- **历史线程只读恢复边界（`v0.3.0`）。** 实测确认新版 Muse 将历史图片渲染在 `DIV[data-testid="hatch-chat-attachment-presentation-image"] > ... > BUTTON.hatch-chat-groupable-bubble > IMG`，且 `currentSrc` 为同源 `blob:https://muse.ai/`。`recovery.js` 已精准放行该容器与严格同源 `blob:`（继续拒绝 `blob:null`、跨站 `blob:`、`data:`、`http:`、重定向、`USER` 气泡与游离 `bare` 节点，隔离 `group/status-avatar` 视频干扰项）。历史视频在当前网页端为惰性占位 `[data-hatch-video-wrapper]`，在严格零点击只读红线下保持 fail-closed，不自动点击展开预览弹窗。

- **`v0.5.0`–`v0.7.0` 落地演进**：`v0.5.0` 已合入桌面通知、群聊发图/缩略图预览、OAuth 加固与 6h `POST /api/auth/check` 保活防抖；`v0.6.0` P1 已实现 `64px` 极简侧栏额度环、仪表盘一键体检与代理测速/环境变量诊断、Rust 按群分片群聊历史持久化/搜索/Markdown 导出及可选工作数据迁移，并与 **Muse-multiple 2.0 三栏桌面工作台 UI 重构**（`68px` App Dock + 独立账号栏 + 圆角悬浮画布、浅色 D / 深曜 B 双主题、渐变主按钮、`.ui-switch` 开关、可视化芯片与双栏页面布局）一并发布为 `v0.7.0`。

## 验收清单

| 优先级 | 场景 | 通过标准 | 当前状态（`v0.7.0`） |
| --- | --- | --- | --- |
| P0 | 多账号独立会话与原页登录 | 各自在 Muse 原网页完成验证并进入对话，互不串号 | **部分通过**（`v0.3.0` 历史探测 6/6 会话有效；`v0.7.0` 轮换探测 `#3`/`#4` 热/`#6` 有效且 `#3` 资料恢复可用，`#1` 自然过期返回 `401` 需手动重登） |
| P0 | A → B → A 同进程切换隔离 | 切换与切回显示各自正确身份与额度，不串号 | **已通过**（`v0.3.0` `#2 ↔ #6` 隔离通过；`v0.7.0` 隔离探针 `native-probe` **23/23**、`native-group-room-probe` **8/8** 通过；`v0.7.0` 实网 `#4↔#5` 冷加载 `page_not_ready`、`#1↔#6` 中 `#6` 通过且 `#1` `401` 不影响 `#6`） |
| P0 | 真实生成、多参考与冷却换号 | 正常捕获线程并返回合法媒体字节，冷却账号被跳过 | **已通过**（`v0.3.0` 生图、双参考图、冷却跳过与真实 MP4 视频生成均通过） |
| P0 | 跨进程原任务只读恢复 | 不重发、不写输入框，仅从原线程只读取回媒体 | **图片通过 / 视频保守失败**（历史图片跨进程只读恢复通过；历史视频因惰性占位在零点击红线下维持 fail-closed） |
| P0 | 真实会话过期重登与断网区分 | 仅当前账号提示重新验证，断网单独提示可重试，不影响其他账号 | **401 清额度已实测，手动重登待验收**（`v0.7.0` `#1` 自然 `401` 正确清除旧额度并保留原资料，待用户原页手动重登） |
| P1 | 代理中继、`.musecred` 物理双设备迁移与安装包升级 | 真实出口可用、跨机解密导入、MSI/NSIS 覆盖升级保留资料 | **未验收**（`v0.7.0` 便携 EXE / NSIS / MSI 已完成构建、COM 只读核验并上传 GitHub Release，未签名且未执行实机安装升级） |
| P1 | 2、5、10 个账号的热切换、冷恢复与资源占用 | 区分内存页与持久化资料，不无故驱逐活动页面 | [Windows 合成测量](specs/verifications/e16-webview2-prewarm.md)已覆盖本地页与双空白预热槽；真实 Muse 长时容量另测 |

验收时，分别记录热切换、重建、应用重启后的真实账号身份与服务端会话是否仍有效。不要把“无需重复登录”预填为通过。下面是参考源码的静态导航命令，需另备相应源码和索引，不访问 Muse、也不验证登录。

```powershell
codegraph status --json .\muse2api-main\muse2api-main
codegraph callers _account_operation --path .\muse2api-main\muse2api-main --limit 20
codegraph query WebViewPool --path .\muse-panel-main\muse-panel-main --limit 10
codegraph query doSwitch --path .\muse-switcher-main\muse-switcher-main --limit 10
codegraph query process --path .\rust-anything-main\rust-anything-main --limit 10
```
