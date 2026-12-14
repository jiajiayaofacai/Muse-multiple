---
type: bug
context: User reports unwanted sidebar labels, an apparently changed QQ email and login prompts after opening the delivered Release
bug_id: BUG-2026-12-13T222924
status: sidebar-tray-and-live-singleton-wake-fixed-real-full-restart-login-unverified
severity: medium
scope: sidebar-and-profile-identity
---

# 侧栏只显示已知值，保留邮箱与浏览资料身份

## Reproduce

用户截图中的账号行仍含“账号：”“额度：尚未查询”，不符合本轮明确要求。邮箱在窄侧栏被省略号截断，用户认为 QQ 邮箱账号被改；打开新程序后还出现需要登录的问题。

`9158c06` 新增两个回归，旧实现均失败：`账号：local-A` 不等于 `local-A`；旧 QQ 邮箱行也含额外前缀。回归覆盖未查、查询中、失败、过期、未来时间、缺值、37%、0% 与无限额度。

## Isolate / Hypothesize / Verify

### 显示问题（已确认）

- `workspace.ts::accountRowsMarkup` 无条件拼接字段标签及 quotaBalance 的未知状态文本；`workspace.css` 对标识使用 nowrap/ellipsis。
- 最小修复：账号行只渲染已知值；只有有效且未过期的数字或无限额度才生成该节点。详细状态保留在独立反馈和仪表盘，不把未知当零。完整标识自然换行，不更改存储内容。

### QQ 邮箱（只读事实，不推断历史）

2026-12-13 本轮仅解析默认 `accounts.json` 的非敏感结构和字段类别，没有输出邮箱或 UUID。默认目录内有6条旧格式记录，其中1条旧名称字段为 QQ 邮箱；六个 UUID 对应的 Profile 目录均存在。记录未被本轮修改。不能凭截图省略号推断邮箱已经被替换。

探测保存逻辑仅更新可归属的智能体名称和头像；覆盖旧邮箱名称前，若没有独立标识字段，会先把原邮箱保存到该字段。点击账号只发送 activateAccount+原 UUID，不发起改名。完整邮箱显示和不发生 updateAccount 的行为回归已加入。

### 重新登录（仍待区分来源）

- 源码事实：默认根目录是 app_data_dir/m0-verification，浏览资料是 profiles/UUID；此规则和 Tauri identifier 从原生基线至本版未改。Release 不采用调试资料目录覆盖，启动环境相关覆盖变量均未设。
- 六个已存 Profile 目录存在，不等于网站会话仍有效，也不能证明原网页是否真的要求登录。
- 用户进一步确认：是 Muse 原网页出现登录框，不是工作台说明。尚无证据区分会话型认证不跨重启、服务端失效/撤销、退出或其他来源；不猜测具体原因。用户已保存未完成内容并允许正常退出旧版、打开修复版。
- 自动化只允许新建 scratch 档案和合成站；不读取日常 Profile、Cookie/token、聊天或网络记录，不向真实账号启用 CDP，不复制/重置/覆盖真实登录数据。

## Completion criteria

1. 账号行无字段标签；未查、失败、查询中和失效额度不显示占位。实际 0% 和无限必须正常显示。
2. 旧 QQ 邮箱完整显示一次，点击仍用原 UUID，不修改标识或本地资料。
3. 所有相关前端与隔离原生回归通过；构建独立 Release，保留旧包。
4. 真实重新登录的原因必须与用户观察或可验证证据对应；不能用合成测试宣称真实会话已恢复。

## 本轮验证

- UI/脚本：335 Vitest，语句 88.44%、分支 82.86%，80% 门槛未变；typecheck、lint、生产构建、61站点、4连接器和11项Edge检查通过。900px生产壳中合成长QQ邮箱完整换行，无水平溢出；未知额度无节点。
- 原生：23项专用空白WebView2检查通过，已知37%显示为纯值，401后额度节点消失；B资料落盘且A不变。未修改Rust，本轮没有重跑Rust门禁，原生探针使用已核对的Debug本体和最新Vite界面。
- 重启：另建空白scratch两账号，先写合成持久Cookie（带Max-Age）、localStorage及IndexedDB，再正常关闭应用并重开同一scratch。账号UUID不变，A/B值独立且A→B→A正确；退出和重新打开两阶段都通过。没有证明会话型Cookie或真实Muse认证能恢复。
- 全部自动化子进程退出后，1420/4317/4318/9224均释放；日常Release进程仍在，未操作其网页。未改账号保存、标识、Profile路径或登录逻辑。

## 最新核查（同一 EXE 路径与托盘窗口）

用户确认：此前的旧版入口也是 Muse-multiple，账号切换与完全退出重开两种情况都曾免重新登录。本次 Muse 网页出现登录框。旧版托盘“显示工作台”和“退出”均无效，用户最后从任务管理器结束旧进程；用户已保存工作并允许正常替换。
- 确认“显示工作台”缺陷：有原生账号子 WebView 时，Tauri `get_webview_window("shell")` 不返回包含多个 WebView 的顶层窗口；隐藏到托盘后 `restore_window` 静默不执行。改为 `get_window("shell")`，取得原生顶层窗口。
隔离多WebView原生托盘测试：修复前“关闭到托盘”成功、“显示工作台”后窗口仍隐藏（RED）。改为`get_window("shell")`后同一临时实例窗口恢复（GREEN）；退出菜单ID正常结束临时进程。用户报告的旧版“退出失效”在原始旧版本和用户点击场景中未直接复现，不宣称该现象已完全诊断。未操作日常窗口。
- 核验默认资料：根目录基于 Tauri application identifier 下的 app_data_dir/m0-verification，Profile 按 UUID；默认根、identifier 未变，六个已有 Profile 目录存在。隔离空档案两阶段测试将相同 EXE 复制到不同目录，为独立 A/B UUID 写入 synthetic persistent Cookie、localStorage 和 IndexedDB，正常关闭后换路径重启，均按原 UUID 读回，A→B→A 正确。未读取真实认证资料、Cookie或token。
- `8cdaf8d..b78df9a` 产品差异仅一行托盘主窗口查找；更新后的独立 Release 已验证。真实 Muse 登录框原因仍未归因：资料路径相同及合成跨路径持久数据不能证明真实服务端会话有效；无法区分会话Cookie生命周期、服务器失效/撤销或其他真实因素，不能称已修复真实登录。
- 若继续定位真实登录复用，只需确认登录后“退出并重开”是否立刻显示登录框，或只在“切换账号”出现；这有助区分重启会话与逐账号 Profile 问题。请勿发送密码、验证码、Cookie、token或聊天内容。

## 单实例再次启动唤醒（2026-12-14）

### Reproduce

使用全新临时资料启动 Windows Debug。在首次显示时最小化，重复启动同一 EXE。第二个进程向原进程发送信号并退出。原进程记录 `wake received`，但原生窗口没有恢复。

### Isolate / Hypothesize / Verify

- `04f0abf` 实现过再次启动唤醒。它与当前分支的共同祖先是 `068f83a`，并未合入本分支。修复前的 `instance.lock` 只能拒绝第二个写入者。
- 早期测试中，窗口操作返回成功，但原窗口已经失效。直接核对 Win32 `IsWindow` 和 PID，首次可见即最小化时，原句柄在第二次启动**之前**就已失效，进程仍存活。窗口稳定后再最小化则可恢复。启动 Vite 与否均能复现差异。
- `ShowWindowAsync` 与系统菜单消息都曾触发超时，切到主线程执行恢复同样未解决。没有证据将问题归因于某种最小化消息或线程派发。此前 Windows PowerShell 5.1 的 `Start-Process` 还返回过空退出码，单凭它不能判定交接失败。
- 改用 `Process.Start` 持有进程句柄。保留首次可见即最小化、同一 PID 和 HWND、可见、非最小化、重复进程退出码为零的断言。托盘模式还要求隐藏时窗口和进程都存活。

### TDD Fix Plan

1. **RED**：针对上一版二进制运行同一份脚本。检查第一次启动的窗口和托盘恢复，避免用固定延时跳过初始化阶段。
2. **GREEN**：首次显示前完成浏览模块、托盘及唤醒监听初始化。按资料根隔离 Windows 事件，重复启动只发送唤醒信号。保留原资料锁。
3. **verify**：`powershell.exe -NoLogo -NoProfile -NonInteractive -File app/tests/e2e/single-instance.ps1 -Binary <debug-exe>`；最小化与托盘隐藏均恢复同一窗口，临时进程树清理，1420/9224 释放，日常进程不变。

风险：中。事件名作用域错误可能误唤醒日常窗口；使用 `Local\` 会话作用域、正式 identifier 与 Debug scratch 哈希隔离，并只清理测试记录的 scratch PID。完整退出后的真实 Muse 服务端会话是否仍有效，仍待用户在原页确认。

## Resolution（2026-12-15）

**Fixed:** 侧栏纯值显示、旧邮箱兼容、资料归属与托盘顶层窗口恢复；另恢复 Windows 同资料再次启动唤醒。

**Root cause confirmed:** 当前分支缺少 `04f0abf` 的单实例通知实现；早期启动即操作时，Tauri shell 在初始化完成前暴露，后续操作未稳定保留。不是从已退出进程提取登录凭据。

**Fix applied:** `25e3f54` 使用按资料根隔离的 Windows 事件，重复启动通知存活 owner 后退出；Debug scratch 键与正式 identifier 分离。浏览模块、托盘和监听准备完成后才显示 shell。

**Hardening added:** `976569f` 固定 Windows PowerShell 5.1 的原 PID/HWND、可见、非最小化、重复进程退出码 0 及临时进程树清理回归；Rust 测试覆盖提前唤醒、不同 scratch 不串扰和退出后重新领取。

**Evidence:** Rust 115、fmt、Clippy、三轮 Windows 回归、双 WebView 句柄保持、专用 WebView2 23、Vitest 335（88.44%/82.86%）、站点 61、连接器 4（首次点击失败后单独复跑两轮通过）、Edge 11 均通过。独立 Release `25e3f54` 已从干净提交构建，13,201,408 字节，SHA-256 `EF418703464D82E620B7B4CA83F1209416FEBC2419A1CE951B1B5454EDBEE94E`；默认资料下打开、响应、原窗口唤醒、9224 未监听通过。诊断进程已主动结束，之前一次启动后进程退出原因未确认，不宣称它仍运行。

**Commit:** `fix(desktop): wake the running workspace on a second Windows launch`

**仍未验证:** 完整退出后真实 Muse 会话是否自动恢复。窗口唤醒、目录存在和合成 Cookie 均不能替代用户在原页的观察；不需要提供密码、验证码、Cookie 或 token。
