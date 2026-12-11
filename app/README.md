# Muse-multiple 桌面工作台

Windows 优先的 Muse 多账号工作台。使用 Rust、Tauri 2.11.5、TypeScript 和 Vite；所有依赖以锁文件固定。普通登录在对应账号的 Muse 页面中完成，工作台不收集密码或验证码。不同账号使用稳定 UUID 对应独立 WebView2 资料目录。

## 开发启动

需要 Rust MSVC 工具链、VS Build Tools、Windows SDK、WebView2 Runtime 和 Node/npm。

```powershell
npm --prefix app ci
npm --prefix app run dev
```

然后在另一个终端启动桌面壳：

```powershell
Set-Location app/src-tauri
cargo run --locked
```

开发版必须保持 Vite 在 `127.0.0.1:1420` 运行。若此端口不可达，窗口会显示本地连接错误。Debug 构建可能同时显示控制台窗口。

冷启动进入首页，不自动打开所有账号页面。点击账号时，首次启动该账号的 Muse 页面；之后使用该账号的原生页面和标签。账号名称仅用于本机辨认；改名或备注不改变 UUID/profile 路径。

## Windows 安装包

本项目只生成 Windows MSI 安装包。构建需在 Windows 上使用已配置 Rust/Cargo 工具链：

```powershell
npm --prefix app ci
Push-Location app
npm run tauri -- build --bundles msi
Pop-Location
```

生成的 MSI 位置与构建成功与否以命令输出为准。MSI 已能构建；实际安装和启动仍须验收。

## 当前功能

- 创建本地账号档案；支持改名、备注、名称/备注搜索。
- 每账号独立原生网页标签；新建、单个关闭、关闭该账号全部标签、地址导航、后退/前进、刷新与停止。
- 仪表盘与独立诊断控制台；诊断不记录网页输入、凭据或聊天内容。
- 本机偏好保存：主题、界面/网页缩放、关闭行为、后台自动休眠、账号网页 HTTP CONNECT / HTTPS（TLS代理）/ SOCKS5 代理，以及启动和手动检查 GitHub 正式版更新。
- 代理可粘贴完整 `http://`、`https://` 或 `socks5://` 地址；HTTPS 表示到代理服务器使用 TLS，不等于目标网站的 HTTPS。拒绝含用户名/密码或路径的代理 URL。代理仅用于重启后新建 WebView2 环境，不修改系统代理，不保存代理凭据。
- 账号菜单可由用户显式请求检查当前 Muse 主站标签的 `/api/session`，显示状态、工作区和 VM 字段。该端点来自参考项目，非 Meta/Muse 官方公开 API；检查前会确认，并通过该账号 WebView 的现有会话发送请求，不读取或导出 Cookie。真实账号下接口可用性和响应兼容性尚未验收；失败/限流只显示无法判断，不会标成未登录。
- 固定 GitHub/使用文档/发布页链接由本地壳通过 Windows 固定系统 URL 处理器打开，不接受远程网页提供的任意 URL；进程启动成功不代表浏览器导航已完成。


关闭行为默认退出；选择托盘后隐藏主窗，可从托盘恢复或退出。若托盘初始化失败，本次运行回退为关闭退出并记录诊断。托盘点击/恢复仍需在目标 Windows 桌面环境验收。

自动休眠默认 15 分钟：只对后台账号执行两秒预算的只读活动检查；原生复核账号、标签和导航。草稿/附件/活动、认证、未知页面、创意 lease 或手动“保持活动”均拒绝/跳过休眠。手动休眠同样受保护，不删除浏览资料。单标签关闭先确认；不保证自动保存网页内容。账号菜单可主动预热空白浏览器，最多两个未使用预热槽，不驱逐普通或认证页。


账号删除按单个 UUID 执行：先关闭其标签，再暂存并清理该 profile；元数据保存失败时恢复暂存目录。文件占用导致清理失败时保留待清理资料，在设置页可按提交后的账号元数据重试，后续启动也会重试。请勿手动删除 WebView2 资料目录。

用户已报告在 Muse 原页输入邮箱和验证码后看到登录成功；该报告记为单账号登录的人工观察，不代表代理读取或验证了网页内容。A/B 独立登录、A→B→A、账号视图重建/应用重启后的恢复、失效会话重新认证仍需分项验收。网页显示、标题、HTTP 页面就绪或凭据存在均不能替代实际登录状态。

第三方应用授权与普通登录是两条流程。授权弹窗如果实际由来源网页打开，才由来源账号原生窗口接管；弹窗关闭或页面就绪都不代表授权成功，最终结果以 Muse 原页面为准。真实第三方服务仍待用户验收。

### 探测账号

打开要查询的账号，让该账号的当前标签停在 Muse 主站。点击侧栏账号右侧的 `⋯` → **探测账号** → 确认。结果出现在该账号行和仪表盘，切换到其他账号不会改变结果归属。仪表盘的「刷新额度」仍可单独使用，不查询名字和头像。

- **余额**是订阅剩余额度的百分比，不是充值金额。用尽显示 `0%`，无限额度显示「无限」，接口不返回可识别的数值则显示「未知」；超过五分钟的结果标为「已过期」。网络错误不表示退出登录。
- **Muse 名字和头像**来自该账号页面能提供的当前用户资料，不替换本机别名。字段可独立缺失；头像不可用时显示别名首字。`/api/session` 返回 `401` 后清除本次资料和旧余额，需在该账号的 Muse 页面手动重新登录。
- 探测结果只留在本次运行内，不写入账号备份。无需粘贴 Cookie、令牌、密码或验证码。Muse 的页面接口未公开，真实账号是否提供这些字段仍待实测。

### 先前四项功能（draft PR #6，真实环境待验收）

- 配额驱动切号：仅在用户手动刷新且数据新鲜时显示额度；切号仍是用户主动操作，不会自动重发生成任务。Muse 页面额度接口未公开，异常只显示未知。
- 代理池：账号级 HTTP/SOCKS5 线路；新视图创建时绑定且 fail-closed，不静默直连；隧道握手成功不代表最终出口或 Muse 登录。
- 共享知识与角色：本机协作组、`@{账号名}` 定向和逐成员预览；可复制后手动发送，或逐个确认原账号/当前标签/完整内容后投递一次。`dispatched` 不等于 Muse 服务端成功；未知不自动重发，非自动群发。
- 视频画布：本机 IndexedDB 节点/素材/任务状态；只手动查询未知任务，不自动重发。真实 WebView2 媒体缓存生命周期仍待测量。

### 累计本机功能子集（本轮）

- 任务历史：WebView 下载和创意任务保存到本机；中断/重启后未确认状态显示未知；只允许按保存记录 ID 打开当前可信下载目录内的文件。有持久化原账号/thread 标识时可手动只读恢复原任务附件；缺标识/歧义仍未知，不发送或遍历聊天，真实 Muse DOM 兼容性待验收。
- 账号整理：标签、分组、置顶、顺序以 UUID 关联本机账号；侧栏排序/搜索同步显示；非敏感 JSON 备份严格白名单、256 KiB 上限、预览/确认、只合并已知账号。
- 创意收藏库：本机收藏提示词与用户手动选择的 PNG/JPEG/WebP/MP4；可编辑、复制、筛选、预览、删除，并手动填回创意表单；不读 Muse 聊天、不自动生成或发送。
- 本机一次性队列：未来 30 天内、最多 20 项，新增先待批准，逐项绑定固定账号、类型、内容、规格及时间，可批准/拒绝/撤销；领取和脱敏审计同事务。仅桌面运行期间执行，退出后执行未实现；冷启动不补跑，未知不重发。错过计划须人工确认；移除本机记录不取消远端任务。
- 随机创意分配会过滤近期明确 `reauthRequired`、已占用和无可用代理路线的账号；未知/过期状态不永久禁用。休眠会跳过/拒绝仍有创意 lease 的账号。

**累计功能的历史验证（`1a3f4aa`）**：Vitest 231 项通过，语句覆盖率 88.64%、分支覆盖率 81.44%（原门槛均为 80%）。HTTP 8 项、连接器 4 项、Edge studio/settings 各 1 项通过；typecheck、lint、Vite build、Rust fmt、Clippy、62 项 Rust 测试及 Windows debug build 通过。该记录不代替上方账号探测改动的验证。

**当前范围**：按用户最新决定，外部供应商、多供应商/A2A/外部 Agent 暂不做，保留当前本机功能；这些暂缓项目不再阻塞当前版本，也不要求现在提供供应商或密钥。

**本轮补全（e16）**：活动/草稿保护、逐成员确认投递、持久化只读恢复、本机任务审批、测量后的双槽预热及设备配对/签名加密工作数据迁移已接入。工作数据限所选账号组织信息与可选协作组/收藏，先预览逐账号映射后合并；不含登录资料。操作方法、命令、最新证据见[本轮能力与验证矩阵](../specs/verifications/e16-local-completion.md)。

**本轮 UI 视觉统一**：本机页面采用共用亮/暗主题 token，包含卡片、表单、按钮、状态色与 body 级迁移确认框。`node --test app/tests/e2e/ui-theme.test.cjs` 使用 Edge 合成 DOM 检查 9 个页面表面和窄屏；不访问 Muse，也不代替原生窗口截图验收。

**尚未完成/验收**：完整 Cookie/CDP/Profile/登录存储跨设备迁移未实现，旧 Cookie-only 草稿未接入且已移除；验证码、两步验证仍由用户手动完成。真实 Muse A/B 登录、重启/原任务恢复、代理出口、物理双设备与 MSI 安装升级未验收。本轮分支为 `feat/local-completion`，不自动合并、发布或替换旧包。

## 合成站点与统一验证

以下清单是本轮完成后要求重跑的完整检查；命令单独运行时不代表尚未执行的检查已通过。Windows debug、Edge E2E 与 MSI 安装/启动仍需分别记录；真实 Muse 双账号验收未完成。
```powershell
npm --prefix app run typecheck
npm --prefix app run lint
npm --prefix app run test
npm --prefix app run test:coverage
npm --prefix app run test:sites
npm --prefix app run test:connectors
npm --prefix app run build
node --test app/tests/e2e/studio-composer.test.cjs
node --test app/tests/e2e/settings-menu.test.cjs
Push-Location app/src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked -j 1
cargo build --locked -j 1
Pop-Location
```

本地 HTTP 合成站点通过 `npm --prefix app run test:sites:start` 启动，父站为 `http://127.0.0.1:4317/parent`，第二来源为 `http://127.0.0.1:4318/popup`。Edge 交互测试是合成测试，不证明 WebView2 原生行为或真实 Muse 授权。

专用 `tests/e2e/native-probe.cjs` 会创建合成 A/B 账号、写入合成存储并关闭标签，只能连接新建的 scratch profile 与明确启用的专用 Debug/CDP 进程；绝不连接真实日常 profile。

## 已知限制

- Windows 是首发验证平台；macOS/Linux 尚未验证。
- 窗口托盘、关闭策略、休眠、删除恢复及固定外链的实际桌面行为需在统一验收中验证。
- Debug/Release 编译与 MSI 生成曾通过；本轮改动的 MSI 需重新构建。真实安装启动、真实 Muse 双账号隔离、重启恢复、注销/删除影响及第三方授权仍需用户手动验收。
- 四个 Windows 同窗连接器依赖的固定版本本地 Cargo 补丁、许可证、来源哈希和回滚方式见 [vendor 维护说明](src-tauri/vendor/README.md)。
