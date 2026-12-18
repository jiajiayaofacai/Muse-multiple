# 后台批量账号探测（`--probe-all`）验证记录

日期：2026-12-16　分支：`feat/local-completion`　首轮提交：`3b2c1ae`，最新实测：`f436a3c`
计划：[PLAN-2026-12-16-background-probe.md](../plans/PLAN-2026-12-16-background-probe.md)

> 证据范围（2026-12-17 更正）：以下后台探测不加载工作台前端，不能证明独立程序可启动，见[独立 EXE 验收](../bugs/BUG-2026-12-17T220543-release-shell.md)。各轮“名称头像”统计指资料状态 `available`，可以只有一项；报告没有分别记录名称与头像是否齐全。

## 1. 能力

- 入口：`muse-multiple.exe --probe-all`（Release 与 Debug 均可用；非 Windows 直接退出码 2）。
- 行为：解析参数后用「静默认领」单实例；只创建一个**无 WebView 的隐藏窗口**作为子视图容器，
  不加载前端、不建托盘、不监听唤醒、从不 `show()`。
- 逐账号串行：隐藏视图（离屏 1280×800，保持不可见）→ 等待页面就绪 → 会话探测 → 资料探测并等待资料写入
  → 额度探测 → 关闭视图 → 下一个账号。任一账号失败继续下一个；只有会话确认 401 才跳过后两项。
- 输出：数据根目录 `background-probe-report.json`，仅含 `index / session / workspace / vm / profile /
  quota / quotaRemainingPercent / sessionMessage / profileMessage / quotaMessage / ok / failure`。
- 退出码：全部账号成功 0；有失败 1；已有工作台运行或初始化失败 2。

## 2. 代码门禁（`3b2c1ae`）

- `cargo fmt --check` 通过；`cargo clippy --all-targets -- -D warnings` 通过；`cargo test --lib` 124 通过。
- 站点测试 68 通过（账号探测 26，含新增 4 条：设置入口 `更多`、设置快捷键、hydration 容器、无容器唯一控件）。
- 本轮未改 TypeScript，未重跑 Vitest / lint / build / Edge / 连接器。

## 3. scratch 合成验证（Debug + 全新 scratch 档案 + 离线死代理）

- 无可见界面窗口、无托盘、未监听 9224、本进程从未成为前台窗口（`FOREGROUND_FROM_OUR_PID 0`）。
- 2 个合成账号串行创建各自 Profile 目录，运行结束后无残留 `msedgewebview2.exe`。
- 隐藏视图内探测脚本确实执行并回执（离线代理下会话返回 `error`、资料 `unavailable`、额度 `unknown`）。
- 报告只含序号与状态，不含账号 ID、名称或头像。
- 退出码：全部失败时为 1；已有工作台运行时为 2，且**不唤醒**现有窗口（最小化状态保持、前台不变）。

## 4. 真实账号（默认资料，6 个账号）

四次运行（`e39d71c`、`8cfe16e`、`3b2c1ae` 等），每次运行前均已备份 `accounts.json`：

- 运行指标一致：可见界面窗口 0、无 CDP、本进程从未成为前台、无残留 WebView2、进程正常退出。
  轮询中出现的唯一「可见窗口」是 tao 内部 0×0、分层透明、禁止激活的 `Tao Thread Event Target` 消息窗口。
- **会话：6/6 全部 `confirmed`，工作区 `assigned`**（`/api/session`）。这是「切换后保留有效登录态」的真实证据。
- 资料：6/6 `missing`（`profile-missing`：接口与页面控件都没有找到可归属的当前智能体名称/头像）。
- 额度：6/6 `unknown`（`unsupported`：设置面板未能打开，RSC 动作也未识别）。
- 因此 `ok=false`，退出码 1。**未达成「全部 100% 成功」。**

## 5. 未解决与下一步

- 资料与额度读取器与当前 Muse 页面结构不匹配；参考项目（Muse Panel v0.3.7 / Muse2API v1.6.15）也未实现
  智能体资料读取，额度读取依赖设置面板 DOM（入口 `aria-label="更多"`、`⌘,` 快捷键、hydration 标记）。
  本轮已按调研补齐这些入口并重测，结果仍未识别。
- 继续盲改不可靠。下一步需要**结构化诊断**（只返回计数、布尔与接口 JSON 的顶层键名，不含任何页面内容、
  账号标识或聊天内容），据此再改读取器；或由用户在可见界面下确认一次面板与控件的实际结构。
- 会话探测不依赖上述读取器，其结论不受影响。

## 6. 账号名称与头像（第二轮）

参考项目方案（只读调研）：

- **Muse Switcher（最新，macOS `MuseScripts.swift`）**：唯一实现账号身份识别的参考项目。
  - 在页面内包装 `window.fetch`，读取同源 `/api/*` 的 JSON 响应（排除登出、检查点、falco、marketing 与聊天类路径）。
  - 递归遍历 JSON（深度 ≤ 10），跳过消息/会话/集成/邮箱等子树；只认「像账号」的节点
    （含 `user_id` / `viewer_id` / `subscription` / `is_authenticated` 等键）。
  - 从这类节点取名称（`display_name` / `displayName` / `full_name` / `username` / `preferred_username`）
    与头像（`avatar_url` / `picture`）。
  - 主动调用 `POST /api/auth/check`，必要时通过 Turbopack 运行时调用资料类 Server Action。
  - DOM 头像兜底：`[data-hatch-media-owner="avatar-layer"]`、`[data-hatch-avatar-host] …` 等选择器。
- **Muse Panel / Muse2API**：不读取账号名称与头像（Panel 用本地别名，iOS 徽标用本地首字母）；
  额度走设置面板 DOM，Muse2API 另读 `/api/session` 的 `status` / `vm_state`。

本项目已按该方案实现（`account-probe.js` + `account-identity.js`）：

- 探测视图在页面脚本之前注入 `account-identity.js`，记录页面自身 API 响应里的账号名称与头像；
- 资料探测另外读取 `/api/session`、`/api/auth/check`，并在探测窗口内继续监听同源 `/api/*` 响应；
- 只接受「像账号」的节点，跳过聊天回合、成员、已保存账号与第三方集成；不读取凭据或消息内容；
- API 身份只补齐可归属记录缺失的字段，不覆盖已有的当前智能体记录。

验证：`cargo fmt --check` / `cargo clippy --all-targets -- -D warnings` / `cargo test`（124）通过；
站点测试 72 通过（账号探测 30，本轮新增 4 条）。

真实账号结果（Release `2d6eca0`，6 个账号）：会话 6/6 confirmed；**名称与头像仍为 `missing`**，额度仍为 `unknown`。
即：当前 Muse 页面在隐藏视图下没有产生包含账号节点的同源 `/api/*` JSON 响应，或其字段名不在参考项目的键集合内。

下一步（需用户确认）：加一个**结构化诊断**——只记录页面实际请求的 `/api/*` 路径名与 JSON 顶层键名
（不含任何值、账号标识或聊天内容），据此确定真实字段后再改读取器。

## 7. 结构化诊断结果（第三轮，Release `82a567d`）

- 注入钩子确认生效（`identityHook: true`），但页面自身在隐藏视图下**没有发起任何同源 `/api/*` 请求**；
  记录到的两个路径都是探测自己发的：`/api/session`、`/api/auth/check`。
- `/api/session` 顶层键：`status, cvm_eligibility, vm_selection, vm_id, endpoint_url, vm_name, vm_state,
  vm_type, replaced_vm_id, migration_state, replace_attempt_id, vm_state_source, vms`。
- `/api/auth/check` 顶层键：`ok, access_token, session_binding_id, viewer_id, outcome`。
- 两个响应都不含名称或头像字段；`viewer_id` 只是账号标识（`access_token` 仅记录键名，未读取值）。
- 参考项目的 DOM 头像选择器（`[data-hatch-media-owner="avatar-layer"]`、`[data-hatch-avatar-host] img/video`、
  `[class*="hatch-avatar"]`、`[data-testid*="avatar"]`、`header/nav [class*="avatar"]`、
  `button[aria-label*=Profile|Account] img`）在真实页面上没有唯一候选。
- 结论：当前 Muse 页面在后台隐藏视图下既不请求账号资料，也没有可归属的头像控件，
  因此**名称与头像无法从页面侧取得**；会话探测结论不受影响（6/6 confirmed）。

下一步可选：把诊断扩展为记录任意来源的请求 URL（只记录 origin + 路径名）并统计页面中带 avatar 类名/属性的元素数量，
以判断资料是否来自其他域、或需要用户交互后才加载。

## 8. 让探测视图在隐藏窗口内保持可见（第四轮）

- 改动：探测视图不再 `hide()`，改为在**隐藏的父窗口内**保持可见并置于 (0,0) 1280×800；
  `apply_layout` 不再触碰后台探测标签。父窗口始终不显示，屏幕上看不到任何界面。
- 结果（同一份代码的两次真实运行，6 个账号）：
  - Release `06d8904`：会话 6/6 confirmed；**额度 6/6 available**（剩余 98/98/100/100/93/100）；
    账号 #2 的**名称与头像 available（ok=true）**，其余 5 个 `missing`。
  - Release `e0c0b38`（加大等待与头像候选策略后）：会话 6/6；额度 4/6 available；名称头像 0/6。
- 结论：隐藏视图下应用不渲染是此前全部失败的根因；可见后额度与名称头像都能读到，
  但结果对页面渲染时机敏感，需要后续加入**失败重试与自适应等待**才能稳定 6/6。
- 运行指标保持不变：无界面窗口、无 CDP、本进程从未成为前台、无残留 WebView2、进程正常退出。

## 9. 失败重试（第五轮，Release `557d312`）

- 资料与额度探测各重试最多 3 次，间隔 4 秒；任一次读到可接受结果即停止。
- 结果（6 个账号）：会话 6/6 confirmed；**额度 5/6 available**（#2 98、#3 100、#4 100、#5 93、#6 100；
  #1 三次重试后仍为 unknown）；名称与头像 0/6 `missing`。
- 累计观察：额度在可见视图下已稳定可读（不同构建 4/6～6/6，#1 始终失败）；
  名称与头像只在个别运行中成功过（曾有 1/6），说明账号控件/头像需要页面进入特定状态（例如打开账号菜单或设置面板）
  才会渲染。
- 下一步方向：让资料探测在读取前**主动打开设置面板或账号菜单**（额度探测已经能打开设置面板），
  再从该面板中读取可归属的名称与头像。

## 10. 从打开的面板里读取账号身份（第六轮，Release `f71359f`）

- 改动：资料探测在没有身份时主动打开设置面板（入口或 `⌘,` 快捷键），在面板内按选择器优先级寻找
  **唯一**的已加载头像，并取其控件的可访问名称作为账号名，读完即关闭面板；资料页面期限 12s → 18s。
- 结果（6 个账号）：会话 6/6 confirmed；**额度 5/6**（#2 98、#3 100、#4 100、#5 93、#6 100，#1 仍 unknown）；
  **名称与头像 3/6 available**（#2、#4、#6，`ok=true`）；#1、#3、#5 仍为 `missing`。
- 说明：面板内读取确实有效（此前 0/6 → 3/6）；剩余失败账号需要进一步定位面板中账号信息的具体结构，
  或在面板内点击账号区域后再读取。

## 11. 头像候选规则与结果波动（第七轮，Release `9e16e3c`）

- 改动：头像候选改为全局收集，优先取**带可访问名称**的控件；仍有多个带名称候选时拒绝（不猜）。
- 结果（6 个账号）：会话 6/6 confirmed；额度 5/6（#1 仍 unknown）；名称与头像 2/6（#2、#5 `ok=true`）。
- 与上一构建（`f71359f`，3/6：#2、#4、#6）对比可见：**成功账号每次运行不同**，说明读取依赖页面当时的渲染状态，
  而不是账号本身缺少资料；#1 是唯一每次都失败的账号（额度与资料都读不到）。
- 累计结论：额度已稳定 5/6；名称头像在 2～3/6 之间波动，需要在面板内进一步定位账号区域（例如点击面板中的账号条目）
  并延长等待，才能稳定 6/6。

## 12. 面板内轮询与累计结果（第八轮，Release `2d0c7bb`）

- 改动：打开面板后在面板内轮询账号头像（最多 8 次 × 300ms），同时复查页面账号控件。
- 本轮结果：会话 6/6；额度 4/6（#2 98、#3 100、#4 100、#5 93；#1、#6 unknown）；名称与头像 3/6（#2、#3、#4）。
- 最近五次运行的累计情况：会话恒为 6/6；额度 4～6/6（多数为 5/6）；名称头像 2～3/6，且**成功账号每次不同**；
  **#1 是唯一每次都失败的账号**（额度与资料都读不到）。
- 判断：读取本身已可行，波动来自页面在面板打开后的渲染时机；下一步应让读取确定化
  （等待头像图片真正加载完成、必要时点击面板中的账号条目），并单独排查 #1。

## 13. 根路径读额度、应用路由读资料（第九轮，Release `3f8d6e5`）

- 诊断线索：成功账号的页面会请求 `/api/hatch/token`（应用外壳），失败账号只出现营销/推广接口（落地页）。
- 改动：先在根路径读资料与额度；**资料缺失时导航到 `https://muse.ai/thread/new`（参考项目 Muse2API 使用的应用路由）再读一次**。
  单独把起始地址改成该路由会让额度全部读不到，因此采用自适应两段式。
- 结果（6 个账号）：会话 6/6 confirmed；**额度 5/6**（#2 98、#3 100、#4 100、#5 93、#6 100；#1 unknown）；
  **资料 5/6 available**（#1～#5；#6 missing）；报告 `ok=true` 4/6。
- 剩余缺口：#1 的额度、#6 的名称头像。

## 14. 任一读取缺失即切应用路由（第十轮，Release `f436a3c`）

- 改动：第二段触发条件从“仅资料缺失”改为“资料或额度任一缺失”。
- 结果（6 个账号）：会话 6/6 confirmed；额度 5/6（#2 98、#3 100、#4 100、#5 93、#6 100）；
  资料 5/6 available（#2～#6），报告 `ok=true` 5/6。本轮 #6 的资料从 missing 变为 available，#1 仍未读到额度和资料。

## 15. #1 的原因尚未确认

#1 的诊断记录包含 `needs_cookie_consent`、`nda_signed` 键名，未见 `/api/hatch/token`。没有键值或可见弹窗证据，不能据此断言同意或 NDA 流程阻塞，也不能保证确认后即可读到资料。仅在页面确实提示时，由用户自行决定是否同意。
