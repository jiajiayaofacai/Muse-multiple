# Muse-multiple 桌面工作台

Windows 优先的 Muse 多账号工作台。使用 Rust、Tauri 2.11.5、TypeScript 和 Vite；所有依赖以锁文件固定。普通登录在对应账号的 Muse 页面中完成，工作台不收集密码或验证码。不同账号使用稳定 UUID 对应独立 WebView2 资料目录。

## 日常使用：Release 与原有账号

使用已验收的独立 EXE 或已安装的正式版；若日常窗口已经打开，直接切回。不从 Cargo 共享构建缓存判断交付版本。选择左侧原有账号档案，在 Muse 原页自行完成验证码及适用的两步验证。

Release 使用默认资料位置，不依赖 `127.0.0.1:1420` 或 Vite。不要设置 `MUSE_MULTIPLE_M0_DEBUG`、`MUSE_MULTIPLE_M0_DATA_DIR`、`WEBVIEW2_USER_DATA_FOLDER` 或调试用的 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`。修改仅限启动进程的环境，不修改系统环境。

如果账号列表为空，先检查是否误开了 scratch 测试窗口、不同版本或不同 Windows 用户；不要通过复制 Profile、清理目录或重新创建同名账号来猜测恢复。显示名相同不等于 UUID 相同。

## 0.9.0 正式版本（2027-01-01）

在 `v0.8.0` 基础上新增 **诊断与稳定性增强**（认证/挑战页路径守卫、3 阶段慢加载条、不删资料重新连接/清空代理直连、额度单调时间戳保护、下载完成 Toast 与 `explorer_select_path` 剥离 `\\?\`、双显卡兼容模式）、**任务收件箱抽屉**（`150` 条有界存储、未读角标与 `Ctrl+K` 联动）、**群聊 3.0**（顺序接力遇原生卡片自动暂停与 4 按钮控制、主持人汇总栏、`thread_mismatch` 防串发守卫、`90s`/`180s` 停滞自愈）以及 **应用内已校验更新**（`curl.exe` + GitHub 域名白名单 + `ring` SHA-256 校验）。

正式产物通过 `.github/workflows/release.yml` 自动构建、核验并发布至 [GitHub Releases（v0.9.0）](https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.9.0)。完整验证记录见 [v0.9.0 验证报告](../specs/verifications/v090-release-verification.md)。

## 0.8.0 正式版本（2026-12-31）

在 `v0.7.0` 基础上新增 **WebView2 内存占用按需可视化与高占用空闲一键休眠**、**冷加载慢提示与 CLI `--load-wait-secs <15..=120>`**、**全局 `Ctrl+K` 命令面板**（避让原生 WebView2 层级）、**群聊「Markdown + 缓存图片」图文目录导出**、**设置页结构化更新摘要**以及 **GitHub Actions 自动化 Verify/Release 流水线**（含版本四方一致性检查、MSI COM 只读核验、`SHA256SUMS.txt` 与上传后资产字节数复核）。

正式产物通过 `.github/workflows/release.yml` 自动构建、核验并发布至 [GitHub Releases（v0.8.0）](https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.8.0)：`muse-multiple.exe`、`Muse-multiple_0.8.0_x64-setup.exe`、`Muse-multiple_0.8.0_x64_en-US.msi` 与 `SHA256SUMS.txt`（未签名、未执行实机安装升级）。完整验证记录见 [v0.8.0 验证报告](../specs/verifications/v080-release-verification.md)。

## 0.7.0 正式版本（2026-12-29）

在 `v0.5.0`（P0 群聊通知、图片预览/中继、OAuth 加固与保活防抖）基础上，整合 **`v0.6.0` P1**（极简侧栏额度环、一键账号体检与代理测速诊断、Rust 群聊历史持久化/搜索/导出）与 **Muse-multiple 2.0 三栏桌面工作台 UI 全面重构**（App Dock + 独立账号栏 + 悬浮画布、浅色 D / 深曜 B 双主题、`.ui-switch` 开关、可视化芯片与双栏页面布局）。`v0.6.0` 未单独发布安装包，已随 `v0.7.0` 统一交付。

基于干净标签 `v0.7.0`（`main@472f187`，PR #16）在独立 scratch 目录完成 Release 构建与打包，可通过 [GitHub Releases](https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.7.0) 获取：

| 文件 | 类型 | 大小（字节） | 签名状态 | SHA-256 |
| --- | --- | ---: | --- | --- |
| `muse-multiple.exe` | 独立便携版 EXE（`ProductVersion=0.7.0`） | `15,236,608` | `NotSigned` | `46D4D87B98ADBA818FFABF1363BD53B2D9780C2B4A54392C58E93A8C9B1F90C6` |
| `Muse-multiple_0.7.0_x64-setup.exe` | NSIS 安装版 EXE（`ProductVersion=0.7.0`） | `3,831,383` | `NotSigned` | `81699CBEB6CB37A52E5AAA357A67DDF141D1F49932A685D5ED85A9F038D3E1C0` |
| `Muse-multiple_0.7.0_x64_en-US.msi` | Windows Installer MSI | `5,431,296` | `NotSigned` | `CD0B46A068711B304101FDC60A53D204CE2C139BFA5C09C0A3B9B2F7A90A25EB` |
| `SHA256SUMS.txt` | 校验清单 | `287` | — | `231B5CBDC436D891DD49AA9EA796004BB2D66ABEF3E98BB9A581FAD1EC20848D` |

MSI 已通过 Windows Installer COM 只读核验：`Summary.Template=x64;0`、`ProductName=Muse-multiple`、`ProductVersion=0.7.0`、`File=muse-multiple.exe (15236608 B)`、`Media=#app.cab`。三份产物均未签名、尚未执行实机安装升级验收。全量验证结果详见 [v0.7.0 验证报告](../specs/verifications/v070-release-verification.md)；历史 `0.3.0` 综合验证数据见 [probe-creative-v2 验证报告](../specs/verifications/probe-creative-v2.md)；`0.2.0` 记录保留在 [quota-refresh-v020.md](../specs/verifications/quota-refresh-v020.md)。

## 开发启动（仅隔离测试）

需要 Rust MSVC 工具链、VS Build Tools、Windows SDK、WebView2 Runtime 和 Node/npm。

```powershell
npm --prefix app ci --include=dev
npm --prefix app run dev
```

然后在另一个终端启动桌面壳：

```powershell
# 在仓库根目录；新资料不得指向日常账号目录
if (-not $env:PI_SCRATCH_DIR) { throw '请先指定专用临时资料根目录' }
$env:MUSE_MULTIPLE_M0_DATA_DIR = Join-Path $env:PI_SCRATCH_DIR ('muse-dev-' + [guid]::NewGuid().ToString('N'))
$env:MUSE_MULTIPLE_M0_DEBUG = '1'
Push-Location app/src-tauri
cargo run --locked
Pop-Location
```

开发版必须保持 Vite 在 `127.0.0.1:1420` 运行。若此端口不可达，窗口会显示本地连接错误。Debug 构建可能同时显示控制台窗口。

以上显式 Debug 开关还用于隔离 shell 资料，并开启本机 9224 调试端口；运行前须确认端口空闲。只允许合成空账号，不在此模式登录日常账号。需要真实登录时退出这份实例，使用 Release 默认资料。

冷启动进入首页，不自动打开所有账号页面。点击账号时，首次启动该账号的 Muse 页面；之后使用该账号的原生页面和标签。账号名称仅用于本机辨认；改名或备注不改变 UUID/profile 路径。

## Windows 独立 EXE（无需 Vite）

在已安装开发依赖的干净工作树中，从 `app/` 执行：

```powershell
npm.cmd run tauri -- build --no-bundle --ci -- --locked
if ($LASTEXITCODE -ne 0) { throw '构建失败，禁止交付缓存中的旧文件' }
```

Tauri CLI 会先构建前端，再启用 `custom-protocol` 内嵌 `dist`。不要只运行 `cargo build --release`：优化配置不能保证启用生产协议，程序仍可能访问 `127.0.0.1:1420`。

以本次 `Built application at:` 输出为准，另存至新目录并记录源码提交和 SHA-256。执行[前端入口预检与独立启动验收](../specs/bugs/BUG-2026-12-17T220543-release-shell.md)：关闭开发服务、排除旧实例后，确认工作台按钮可见且已启用至少 30 秒。不要只检查窗口标题、版本号或后台探测退出码。

## Windows 安装包

支持同时生成 Windows MSI 与 NSIS Setup EXE 安装包。构建需在 Windows 上使用已配置 Rust/Cargo（MSVC）工具链：

```powershell
npm --prefix app ci --include=dev
Push-Location app
npm.cmd run tauri -- build --ci --bundles msi,nsis -- --locked -j 2
Pop-Location
```

仅从已核对的干净提交在独立 scratch `CARGO_TARGET_DIR` 构建，并用 Windows Installer COM 只读核对 MSI 版本、`File` 表与 `#app.cab` 及副本 SHA-256；不要覆盖日常运行程序或未经确认自动安装。`v0.7.0` 的便携 EXE、MSI 与 NSIS Setup EXE 均已构建、上传至 GitHub Releases 并完成只读核验（未签名、未实机安装升级验收）。

## 当前功能

- 在侧栏账号菜单选择“编辑账号、名称和备注”。账号是可选的本机标识（例如邮箱），名称必填，备注可选；修改这些字段不改变 UUID、浏览资料目录或登录状态。可按账号、名称或备注搜索。
- 每账号独立原生网页标签；新建、单个关闭、关闭该账号全部标签、地址导航、后退/前进、刷新与停止。
- 仪表盘与独立诊断控制台；诊断不记录网页输入、凭据或聊天内容。
- 本机偏好保存：主题、界面/网页缩放、关闭行为、后台自动休眠、账号网页 HTTP CONNECT / HTTPS（TLS代理）/ SOCKS5 代理，以及启动和手动检查 GitHub 正式版更新。
- 代理可粘贴完整 `http://`、`https://` 或 `socks5://` 地址；HTTPS 表示到代理服务器使用 TLS，不等于目标网站的 HTTPS。拒绝含用户名/密码或路径的代理 URL。代理仅用于重启后新建 WebView2 环境，不修改系统代理，不保存代理凭据。
- 账号菜单“探测账号”依次发起三项独立探测：会话只读 `/api/session`；资料只读取可归属的当前智能体名称与头像；额度先读页面“设置 → 通用 → 使用情况”，读不到时退回既有的 RSC 路径，失败保留上一次读数。任一结果失败不影响另外两类；会话确认 401 时清除已知额度并停止后两项。这些端点与页面结构来自参考项目，不是 Meta/Muse 官方公开契约；只通过该账号 WebView 的现有会话读取，不读取或导出 Cookie。真实账号下的可用性尚未验收；403、限流、超时和网络错误只显示无法判断，不会标成未登录。
- 固定 GitHub/使用文档/发布页链接由本地壳通过 Windows 固定系统 URL 处理器打开，不接受远程网页提供的任意 URL；进程启动成功不代表浏览器导航已完成。


关闭行为默认退出；选择托盘后隐藏主窗，可从托盘恢复或退出。若托盘初始化失败，本次运行回退为关闭退出并记录诊断。托盘点击/恢复仍需在目标 Windows 桌面环境验收。

自动休眠默认 15 分钟：只对后台账号执行两秒预算的只读活动检查；原生复核账号、标签和导航。草稿/附件/活动、认证、未知页面、创意 lease 或手动“保持活动”均拒绝/跳过休眠。手动休眠同样受保护，不删除浏览资料。单标签关闭先确认；不保证自动保存网页内容。账号菜单可主动预热空白浏览器，最多两个未使用预热槽，不驱逐普通或认证页。


账号删除按单个 UUID 执行：先关闭其标签，再暂存并清理该 profile；元数据保存失败时恢复暂存目录。文件占用导致清理失败时保留待清理资料，在设置页可按提交后的账号元数据重试，后续启动也会重试。请勿手动删除 WebView2 资料目录。

用户已报告在 Muse 原页输入邮箱和验证码后看到登录成功；该报告记为单账号登录的人工观察，不代表代理读取或验证了网页内容。A/B 独立登录、A→B→A、账号视图重建/应用重启后的恢复、失效会话重新认证仍需分项验收。网页显示、标题、HTTP 页面就绪或凭据存在均不能替代实际登录状态。

第三方应用授权与普通登录是两条流程。授权弹窗如果实际由来源网页打开，才由来源账号原生窗口接管；弹窗关闭或页面就绪都不代表授权成功，最终结果以 Muse 原页面为准。真实第三方服务仍待用户验收。

### 探测账号

打开目标账号的 Muse 页面，等页面加载完成，在该账号右侧选择 `⋯` → **探测账号**并确认。Muse 主站内的子页面也可探测。结果只属于发起探测的账号；仪表盘的“刷新额度”不会改动名称或头像。

- **余额**是订阅剩余额度的百分比，不是充值金额。用尽显示 `0%`，无限额度显示「无限」，接口不返回可识别的数值则显示「未知」；超过五分钟的结果标为「已过期」。网络错误不表示退出登录。
- **名称和头像**：探测到明确属于当前 Muse 智能体的资料时，名称更新为智能体名称，头像保存为本机 PNG 缩略图。两项分别更新；缺少一项就保留原值。旧档案以邮箱作名称时，自动改名前会将可识别的邮箱保留到“账号”栏。不会用登录用户昵称、聊天对象或其他成员的资料自动改名。
- 探测失败、图片不可用或会话失效，不会清空已保存的账号资料。`401` 提示在原页重新登录；保留的名称和头像不代表会话仍有效。没有可用头像时显示名称首字。验证使用隔离合成账号，真实 Muse 页面是否返回可识别的智能体资料仍须实测。

### 已集成的四项功能（原 PR #6 阶段，当前 PR 状态未重查）

- 配额驱动切号：仅在用户手动刷新且数据新鲜时显示额度；切号仍是用户主动操作，不会自动重发生成任务。Muse 页面额度接口未公开，异常只显示未知。
- 代理池：账号级 HTTP/SOCKS5 线路；新视图创建时绑定且 fail-closed，不静默直连；隧道握手成功不代表最终出口或 Muse 登录。
- 共享知识与角色：本机协作组、`@{账号名}` 定向和逐成员预览；可复制后手动发送，或逐个确认原账号/当前标签/完整内容后投递一次。`dispatched` 不等于 Muse 服务端成功；未知不自动重发，非自动群发。
- 视频画布：本机 IndexedDB 节点/素材/任务状态；只手动查询未知任务，不自动重发。真实 WebView2 媒体缓存生命周期仍待测量。

### 累计本机功能

- 任务历史：WebView 下载和创意任务保存到本机；中断/重启后未确认状态显示未知；只允许按保存记录 ID 打开当前可信下载目录内的文件。有持久化原账号/thread 标识时可手动只读恢复原任务附件；缺标识/歧义仍未知，不发送或遍历聊天，真实 Muse DOM 兼容性待验收。
- 账号整理：标签、分组、置顶、顺序以 UUID 关联本机账号；侧栏排序/搜索同步显示；非敏感 JSON 备份严格白名单、256 KiB 上限、预览/确认、只合并已知账号。
- 创意收藏库：本机收藏提示词与用户手动选择的 PNG/JPEG/WebP/MP4；可编辑、复制、筛选、预览、删除，并手动填回创意表单；不读 Muse 聊天、不自动生成或发送。
- 本机一次性队列：最多 20 项，计划时间限未来 30 天；授权绑定固定账号、类型、内容、规格和时间，可批准、拒绝或撤销。仅工作台进程运行时执行。本次定时器晚到超过 1 分钟时转为「错过时间，需确认」，清除授权；继续执行需再次确认。准时触发的账号忙碌重试保留原授权。退出后不执行，冷启动不补跑，未知不重发；移除记录不取消远端任务。
- 随机创意分配会过滤近期明确 `reauthRequired`、已占用和无可用代理路线的账号；未知/过期状态不永久禁用。休眠会跳过/拒绝仍有创意 lease 的账号。

**累计功能的历史验证（`1a3f4aa`）**：Vitest 231 项通过，语句覆盖率 88.64%、分支覆盖率 81.44%（原门槛均为 80%）。HTTP 8 项、连接器 4 项、Edge studio/settings 各 1 项通过；typecheck、lint、Vite build、Rust fmt、Clippy、62 项 Rust 测试及 Windows debug build 通过。该记录不代替上方账号探测改动的验证。

**当前范围**：按用户最新决定，外部供应商、多供应商/A2A/外部 Agent 暂不做，保留当前本机功能；这些暂缓项目不再阻塞当前版本，也不要求现在提供供应商或密钥。

**本轮补全（e16）**：活动/草稿保护、逐成员确认投递、持久化只读恢复、本机任务审批、测量后的双槽预热及设备配对/签名加密工作数据迁移已接入。工作数据限所选账号组织信息与可选协作组/收藏，先预览逐账号映射后合并；不含登录资料。操作方法、命令、最新证据见[本轮能力与验证矩阵](../specs/verifications/e16-local-completion.md)。

**UI 视觉统一**：共用亮/暗主题 token，覆盖卡片、表单、按钮、状态和两类弹窗。`ui-theme.test.cjs` 检查 9 个模块；`ui-routes.test.cjs` 操作生产构建的实际页面，验证对比度、内部窄屏溢出、焦点、取消及禁用状态。它们使用模拟 IPC，不访问真实 Muse。

- **三栏桌面工作台 UI 2.0（`v0.7.0`）**：全新 `68px` 左侧 App Dock、`256px`/`64px` 独立账号与群聊栏、全高圆角悬浮主画布，浅色 D / 深曜 B 双主题与底部日夜快捷切换，渐变主按钮、`.ui-switch` 拨动开关、可视化芯片与 Master-Detail 双栏布局。
- **极简侧栏、一键体检与群聊持久化（`v0.6.0`–`v0.7.0`）**：`64px` 窄轨头像条与 SVG 额度环；仪表盘「一键体检」聚合会话失效、资料缺失、冷却、页面异常、同代理冲突、代理延迟测速（区分超时/`407`）与环境变量诊断；群聊历史迁入 Rust 按群分片原子持久化（最多 2,000 条），支持搜索/成员筛选/高亮、导出 Markdown 与工作数据迁移中默认关闭的可选导出。
- **群聊 2.0、OAuth 加固与保活防抖（`v0.5.0`）**：群聊桌面未读通知、发图（最多 4 张，复用 7 MiB 预压缩）与缩略图直览/保存、OAuth 长 query 与嵌套弹窗加固、6h `POST /api/auth/check` 保活与额外词元防抖缓存。
- **微信群式单流群聊与原生抽屉（`v0.4.0`）**：共享群聊上下文，普通消息记入上下文、`@成员` / `@全体` 按需并发触发并保留 `@` 前缀；`@` 候选弹窗按「加粗名称在前、普通账号在后」展示；审批卡、安全卡片与连接器 OAuth 授权自动滑出右侧原生 WebView2 抽屉供本人直接填写；群聊标签自动触发会话检查且不污染单视图 `opened` 状态。
- **并行巡检与精简账号菜单（`v0.4.0`）**：仪表盘批量巡检与刷新全部额度支持多账号并行派发（同账号内保持顺序，定时巡检跨代理并发、同代理 `1.2s` 错峰）；三点菜单将「同步智能体头像与名称」和「唤醒工作区 VM」合并进单一「探测账号」（`vmState === STOPPED` 时自动唤醒），并修复 `account-probe.js` 将「虚拟形象」等通用占位名误探测为账号名的问题。
- **侧栏滚动保持与按钮布局（`v0.3.2`–`v0.4.0`）**：点击底部账号、收到快照或折叠分组时保持侧栏滚动位置；「新增账号」移至左侧「对话」栏，与「新建分组」并排展示。
- **Chrome 书签式侧栏账号排序与分组（`v0.3.0`）**：支持 Pointer Events 自由拖拽排序（5px 防误触阈值、`Escape` 取消、`Alt + ↑/↓` 键盘排序，无置顶硬墙、跨边界自动切换 `pinned`）；支持文件夹式分组（未分组账号直接留在顶层，新建空文件夹、折叠/展开、重命名、上下移序、非破坏性解散、菜单“移至分组…”及跨文件夹拖入/拖出）。空文件夹、显示顺序与折叠态保存于本机 `localStorage`；账号 `groupName`/`pinned`/`sortOrder` 原子持久化在 Rust `accounts.json`，不改变稳定 UUID 与登录资料。
- **探测增强、巡检与凭据/代理中继（`v0.3.0`）**：三路额度读取与双层额度卡（周额+重置日+附加词元 `xxxB`）、五态健康指示点、1.2s 错峰定时巡检与低频保活、休眠组、视频独立冷却（7d/24h/地区）、`.musecred` 口令加密凭证导入导出（PBKDF2 + AES-256-GCM）、带账密本地代理中继与 407 诊断。
- **快捷创意台与无限画布 v2（`v0.3.0`）**：支持 Muse Video 2 / Image 2（4–30s、多参考图/视频/音频、冷却自动换号、快速失败检测、任务取消、7 MiB 大图预压缩、灵感模板与镜头简报）；无限画布支持 `v1→v2` 无损迁移、多画布、Select `V`/Hand `H`、光标中心缩放、Shift 多选、内联编辑、SVG 小地图、50 步 Undo/Redo 与 DAG 上游聚合。
- **原任务只读恢复（`v0.3.0`）**：历史图片跨进程只读恢复已通过 `#5`（`303506` B）与 `#1`（`10030` B）实测（适配新版 `hatch-chat-groupable-bubble` 与同源 `blob:https://muse.ai/`）；历史视频因惰性占位 `[data-hatch-video-wrapper]` 在严格零点击红线下维持 fail-closed。
- **尚未完成/验收**：完整 Cookie/CDP/Profile/登录存储跨设备迁移未实现；进程退出后任务执行不在当前范围；验证码、两步验证仍由用户手动完成。真实会话过期重登、真实代理出口、`.musecred` 物理双设备迁移及 MSI/NSIS 实机安装升级尚未验收。

## 合成站点与统一验证

当前 `v0.7.0` 全量门禁：前端 `typecheck`/`lint`/`build`、**429 Vitest**（31 文件，语句 `86.8%`、分支 `80.67%`、函数 `88.08%`、行 `92.27%`）、**99 站点**、**4 连接器**、**12 Edge UI E2E**、Rust `fmt`/`clippy --locked`/**148 测试**、以及三套 Windows WebView2 隔离探针（`native-probe.cjs` **23/23**、`native-group-room-probe.cjs` **8/8**、`native-workdata-probe.cjs` **5/5**）全部通过。详见 [v0.7.0 验证报告](../specs/verifications/v070-release-verification.md)。

下面命令在仓库根目录执行。先构建再运行生产路由 Edge 测试；Windows Debug、原生探针、真实 Muse 和安装升级须分别记录，不能因命令列在这里就称其本轮通过。
```powershell
npm --prefix app run typecheck
npm --prefix app run lint
npm --prefix app run test
npm --prefix app run test:coverage
npm --prefix app run test:sites
npm --prefix app run test:connectors
npm --prefix app run build
node --test app/tests/e2e/studio-composer.test.cjs app/tests/e2e/settings-menu.test.cjs app/tests/e2e/ui-theme.test.cjs app/tests/e2e/ui-routes.test.cjs
Push-Location app/src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked -j 1
cargo build --locked -j 1
Pop-Location
```

本地 HTTP 合成站点通过 `npm --prefix app run test:sites:start` 启动，父站为 `http://127.0.0.1:4317/parent`，第二来源为 `http://127.0.0.1:4318/popup`。Edge 交互测试是合成测试，不证明 WebView2 原生行为或真实 Muse 授权。

专用 `tests/e2e/native-probe.cjs` 会创建合成 A/B 账号、写入合成存储并关闭标签，只能连接新建的 scratch profile 与明确启用的专用 Debug/CDP 进程；绝不连接真实日常 profile。

开发窗口打不开时先核对本机服务、实际可执行文件和隔离资料配置，再确认首页及原生连接；仅进程或窗口标题存在不足以报告成功。Release 不应靠启动 Vite 修复。不要为排错开启真实账号的 CDP，也不要批量终止 Edge/WebView2 进程。

## 已知限制

- Windows 是首发验证平台；macOS/Linux 尚未验证。
- 窗口托盘、关闭策略、休眠、删除恢复及固定外链的实际桌面行为需在统一验收中验证。
- `v0.4.0`（`dc36fa7`）的便携版 `muse-multiple.exe`、NSIS 安装版 `Muse-multiple_0.4.0_x64-setup.exe` 与 MSI 安装包 `Muse-multiple_0.4.0_x64_en-US.msi` 均已完成 MSI 只读 COM 核验与 SHA-256 校验，均未签名且尚未执行实机安装升级验收。
- 四个 Windows 同窗连接器依赖的固定版本本地 Cargo 补丁、许可证、来源哈希和回滚方式见 [vendor 维护说明](src-tauri/vendor/README.md)。
