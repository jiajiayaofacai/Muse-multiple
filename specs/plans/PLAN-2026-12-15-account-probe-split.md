---
type: plan
context: Reference implementations re-read on 2026-12-15; account probe split into independent session, quota and profile results
status: implemented-synthetic-verified-real-muse-pending
---

# 账号探测拆分方案（会话 / 额度 / 资料）

## 1. 背景与问题

`25e3f54` 的 `account-probe.js` 在一次页面脚本里并行做三件事，并由一个 12 秒总计时器统一回执：

- 会话：`GET /api/session`；资料：`/api/session` 与 `/api/auth/check` 的当前智能体字段 + 页面“你的 Muse”控件；额度：扫描 Next.js 资源找 `fetchSubscriptionAction` 的 Action ID 后发 RSC POST。
- `Registry::begin_session_probe` 同时把会话置为 checking、额度置为 checking、运行态资料清空；`complete_session_probe` 一次写回三类结果。
- `/api/auth/check` 返回 `ok:true` 且带当前智能体时，旧代码会把会话改判为 `confirmed`，即“资料证据反推会话”。

后果：任一环节慢或失败都会连累另外两类结论；额度主路径依赖易变的 Action ID；真实账号上出现“探测失败”却无法区分是会话、资料还是额度。

## 2. 参考项目实现方案（只读调研，2026-12-15）

| 参考 | 版本 / 提交 | 可借鉴 | 不采用 |
| --- | --- | --- | --- |
| Muse Panel | v0.3.7 `a42bce9` | `src/shared/usage-read.ts`：在当前账号页面打开“设置 → 通用 → 使用情况”，取该区块第一个 `[role="progressbar"]` 的 `aria-valuenow`（每周额度），文字兜底；面板本来是用户开的就不替用户关；读取失败保留旧值只记错误（`src/main/usage.ts::saveUsage`）。 | 读 React fiber props、离屏新窗口、往页面注入遮罩样式、`⌘,` 之外的平台假设。 |
| Muse2API | v1.6.15 `b02b5eb` | `engine.py::quota`：点 `[data-testid="hatch-dock-more"]` 或 aria-label 为 Settings/設定/设置 的按钮 → 点 `[role=menuitem]` 的“设置” → 读 `[role=dialog],[aria-modal=true]` 文本；`_parse_quota` 先 NFKC，按 usage/用量/使用量 与 language/语言 截段，只认“额外令牌”之前的百分比，套餐名不算成功，失败不覆盖旧缓存。 | 每次读额度销毁并新建 BrowserContext（服务端持有 Cookie）；`_renew_one_tap_with_proxy` 自动 One-Tap 续签属自动认证，违反本项目“验证码与安全挑战保持手动”。 |
| Muse Switcher（最新同名桌面项目） | v1.7.12 `84771e6` | 仅确认其身份字段来源与本项目不同。 | 持续拦截 `fetch/XHR` 提取邮箱、显示名、头像：侵入性高、误归属风险大。 |
| Winter Switcher | v0.1.0 `a940d20` | 固定 Action ID 的 RSC 读取只证明该路径脆弱。 | 作为主路径；仅保留本项目已有的“扫描 Action ID”作隔离后备。 |

## 3. 本项目实现方案

### 3.1 三类探测各自独立

| 探测 | 动作 | 回执协议 | 页面脚本模式 | JS 截止 | Rust 兜底超时 |
| --- | --- | --- | --- | --- | --- |
| 会话 | `checkAccountSession` | `muse-status://result/<nonce>?auth&workspace&vm&detail`（4 字段） | `session` | 10 s | 15 s |
| 资料 | `detectAccountProfile`（新增） | `muse-profile://result/<nonce>?detail&name&avatar&agentName&agentAvatar`（5 字段） | `profile` | 12 s | 20 s |
| 额度 | `refreshQuota` | `muse-quota://result/<nonce>?state&remaining&code`（3 字段，不变） | `quota` | 20 s | 25 s |

- 每个回执绑定本地账号、标签与一次性 nonce；未知、重复、缺字段一律拒绝；旧 8/9 字段合并回执不再接受（同一二进制内脚本与解析器同时发布，不存在版本错配）。
- 三类 pending 表分开；同类探测进行中才拒绝同类新请求，不同类互不阻塞。
- 失败只写自己的状态：会话失败不动额度与资料；资料失败不覆盖旧资料；额度失败保留上一次已知读数并只更新 `safeMessage`。

### 3.2 会话只认 `/api/session`

- `redirect: 'error'`、`credentials: 'same-origin'`、`cache: 'no-store'`。
- 仅 `401` → `reauthRequired`；`403` → 访问限制、`429` → 限流、其他非 2xx 与非 JSON → 不可用；`status !== 'assigned'` → 未分配工作区；网络/重定向错误 → `error`。登录页或安全验证页不请求，直接报 `login-surface`。
- 不再用 `/api/auth/check` 或页面资料反推会话。
- 会话确认 401 时，已知额度不再可信，置为 `unknown(reauth)`；已保存的账号名称、头像、标识、备注不动。403/429/5xx/超时/网络错误不清额度。

### 3.3 额度：先读设置面板，再退回 RSC

1. 面板本来已显示“使用情况”区块：直接读，不关。
2. 否则点可见的 `hatch-dock-more` 或 aria-label/title 为 设置/Settings/設定 的按钮 → 若出现 `[role=menuitem]`“设置”则点它 → 若有 通用/一般/General 导航项则点它 → 等“使用情况/用量/使用量/Usage”标题出现。
3. 从标题向上最多 6 层找第一个含 `[role="progressbar"]` 的容器：第一个进度条的 `aria-valuenow` 为每周已用百分比；没有数值时按 NFKC 文本匹配 `已用/已使用 N%` 或 `N% used`；显式“无限/Unlimited”记为无限。
4. 读取后仅当面板是本次打开的，才点带 关闭/Close 标签的按钮或派发一次 Escape；不导航、不注入样式。
5. 面板读不到有效值时，退回既有的“扫描 Action ID + RSC POST”路径；两者都无 → `unknown(unsupported)`。

### 3.4 资料：保守、可归属

- 只接受 `/api/session`（或 `/api/auth/check`）中明确的当前智能体记录，或页面里带“你的 Muse”标签/账号菜单 testid 的唯一可见控件；聊天、成员列表、登录人资料一律不取。
- 名称与头像分开归属：只有名称未在探测期间被手工修改且无冲突时才写名称；头像可独立更新。
- `detail`：`complete`、`profile-partial`、`profile-missing`、`site-only`、`avatar-unreadable`、`login-surface`、`profile-unauthorized`、`profile-network`、`profile-timeout`；后五类必须为空字段。
- 运行态新增 `profileStatus`（`unknown|checking|available|missing|unavailable`）与 `profileMessage`。

### 3.5 界面

- 账号菜单“探测账号”仍是一个入口，确认后依次发 `checkAccountSession` → `detectAccountProfile` → `refreshQuota`；任一命令失败继续其余两项。
- 反馈区按三段独立描述：会话结论、资料结论、额度结论；菜单项在任一类查询进行中时禁用并显示“查询进行中”。
- 仪表盘“刷新额度”只发 `refreshQuota`，不读会话和资料。

## 4. 实施步骤（TDD）

1. RED：Rust（会话 4 字段回执、会话不动额度/资料、异类探测互不阻塞、额度失败保留旧值、401 清额度、资料回执归属）与站点脚本（三种模式、403/429/5xx、非 JSON、面板读取与清理、Action ID 改变、额度慢于 12 秒、迟到/错归）与前端（菜单禁用、三动作顺序、独立文案）先失败。
2. GREEN：重写 `account-probe.js`；新增 `probe.rs`（分发与回执解析）、`logic.rs`（会话/资料回执）、`registry.rs`（三套 pending 与状态写入）、`model.rs`（`profileStatus/profileMessage`、新动作）、`views.rs`（`muse-profile` 导航与保存）、`actions.rs`；更新契约、菜单、工作区与反馈文案。
3. 门禁：见第 5 节；随后更新本计划、影响、状态与验证记录，提交并推送功能分支，构建独立新版 Release。

## 5. 验证命令

```powershell
npm --prefix app run typecheck
npm --prefix app run lint
npm --prefix app run test:coverage
npm --prefix app run test:sites
npm --prefix app run test:connectors
npm --prefix app run build
node --test app/tests/e2e/studio-composer.test.cjs app/tests/e2e/settings-menu.test.cjs app/tests/e2e/ui-theme.test.cjs app/tests/e2e/ui-routes.test.cjs
Push-Location .\app\src-tauri
cargo fmt --check
cargo clippy --offline --locked --all-targets -- -D warnings
cargo test --offline --locked
Pop-Location
```

## 6. 边界

- 面板读取、Action ID 与身份字段都不是 Muse 官方契约；真实账号上的可用性只能由用户在原页复测，合成站点不能替代。
- 不提取、导入或重放 Cookie、Web Storage、IndexedDB、Profile；不自动续签、不代填验证码；不向真实账号开启 CDP。
- “闪退”没有崩溃记录、dump 或错误日志，仍单独立项，不与探测失败混为一谈。
- 真实 Muse A/B 登录、切换、重建、重启恢复与 MSI 安装升级仍未验收。

## 7. 实施结果（2026-12-15）

- 提交：`0d79376`（实现）、`e75e5c2`（Edge 断言）、`aa61601`（可见性修复）。
- 与方案的偏差：账号菜单在会话确认 401 后不再发起资料与额度探测（命令被拒绝时仍继续其余两项）；资料探测中 `/api/auth/check` 限时 3 秒，慢响应不会丢弃已归属的字段；资料超时不再携带已读字段。
- 原生探针发现的缺陷：隐藏的“使用情况”标题曾被当作已打开的面板，导致既不打开也不关闭；`aa61601` 只认可见标题，站点夹具同步加入打开/关闭计数。
- 门禁结果见[验证记录](../verifications/e16-local-completion.md)的“账号探测拆分”一节。真实 Muse 面板结构、Action ID、身份字段与登录恢复仍未验收。
