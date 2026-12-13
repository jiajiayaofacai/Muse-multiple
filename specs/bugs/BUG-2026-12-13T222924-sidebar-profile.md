---
type: bug
context: User reports unwanted sidebar labels, an apparently changed QQ email and login prompts after opening the delivered Release
bug_id: BUG-2026-12-13T222924
status: tray-and-sidebar-fixed-real-login-unverified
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
