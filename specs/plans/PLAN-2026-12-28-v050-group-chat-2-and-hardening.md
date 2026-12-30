# 开发计划：`v0.5.0` 群聊 2.0、连接器加固与保活防抖（P0）

- **日期**：`2026-12-28`
- **目标版本**：`v0.5.0`
- **基线提交**：`main@dc36fa7`（PR #13，标签 `v0.4.0`）
- **分支**：`feat/v050-group-chat-2-hardening`（基于 `main@9441c19`）
- **状态**：**已完成并经 PR #15 合入 `main@99ef5b4`（标签 `v0.5.0`，2026-12-28）**；实现提交 `37a55b6`、E2E 修复 `1e58c36`、版本号提交 `5b998b5`。独立安装包同步补传至 GitHub Release `v0.5.0`。

## 一、六个参考项目 GitHub 最新核对（2026-12-28）

| 参考项目 | 最新 Release / HEAD | 与 `v0.5.0`（P0）相关的关键源码与演进 |
| --- | --- | --- |
| `seekstars306/muse-launcher` | `v1.8.0-rc.1` / `6c110c2` | 多账号系统通知提醒（`7d93522`）、云浏览器 H.264 解码检测防卡顿修复（`16f528b`） |
| `xiezhaoye/muse-panel` | `v1.0.0` / `ee23b0f` | 6h 定时调 `POST /api/auth/check` 主动续刷 `hatch_sess`/`hatch_gw`（`33aaf93`）；额外永久额度刷新丢失时英文兼容 + `balance` 兜底 + 缓存回退（`a903a7c`） |
| `lucaisgrowing/muse-switcher` | `v1.9.10` / `e40fde1` | 多图接力（最多 4 张）；Windows WebView2 `--proxy-server` 参数与 `:80` 端口代理边界（`6ed02fc`、`37bc0ec`，后续 `v0.6.0` P1 重点吸收） |
| `ldjx7/multi-agent-account-manager` | `v0.9.18` / `58ac3cf` | 修复 Muse 连接 GitHub 授权拦截（`58ac3cf`）；桌面代理测速与 TUN 旁路诊断（`d71eb80`，纳入 `v0.6.0` P1） |
| `czg86389-hub/muse2api` | `v1.6.20` / `05343ed` | 多图引用灯箱隔离（`#100`）、单图 `[图1]`/`@Image1` 直生、参考图预压缩与周额度轮换加固 |
| `LIUFelix2004/museAPI-video` | `3105224` | 主体工作台与画布能力已在 `v0.3.0` 吸收 |

## 二、设计目标与不照搬红线

### 目标（仅限 P0 四项）
1. **P0-1**：群聊系统桌面通知与未读角标。
2. **P0-2**：群聊发图（最多 4 张，复用 7 MiB 预压缩）与时间线媒体缩略图直览/保存。
3. **P0-3**：连接器 OAuth 授权白名单与真实回归加固（GitHub / Google / Notion 等）。
4. **P0-4**：6h 会话保活主动续刷 `POST /api/auth/check` 与额外词元额度读数防抖。

### 硬性红线（保持不变）
- 不照搬 `muse2api` 服务端明文 Cookie 账号池 / 无头 API 网关，坚持独立 WebView2 Profile。
- 不照搬 `multi-agent-account-manager` 逆向 Noise 私有协议直连；审批卡、安全卡与连接器继续在原生 WebView2 抽屉中完成。
- 不默认开启高危自动审批，不绕过 2FA / 验证码，不在进程退出后驻留后台任务。
- 不读取、截图或上传真实账号凭据、Cookie 或聊天隐私；真实账号回归仍需轮换使用并零 CDP。

---

## 三、分项详细设计

### P0-1｜群聊系统桌面通知与未读角标

**现状事实**：
- `app/src/features/group-room.ts` 已能识别 `interactiveCard`（`approval` / `security` / `connector`）、`hasPopup` 及回复完成状态，但仅在当前打开该群时渲染在 `.wechat-timeline` 与 `.group-member-pill`；用户切到其他账号、首页或仪表盘时没有任何未读提醒或桌面通知。

**改造设计**：
- **通知通道**：优先验证本地壳内的 Web `Notification` API（遵循 WebView2 权限与点击回调）；若在目标 Windows 桌面/最小化托盘下不可靠，则仅引入最小无 `unsafe` 原生 Toast 方案或 `tauri-plugin-notification`（需先经用户确认新增依赖）。
- **未读计数与红点**：在 `workspace.ts` 维护按 `groupId` 的内存态未读计数与告警标记（`reply` 普通未读、`card` 高优先级待处理）；当群处于非激活状态或主窗失焦时累加，进入群聊或展开对应成员抽屉时清零。
- **点击跳转与聚焦**：点击通知时唤醒/聚焦主窗口，切换至对应 `groupId` 群聊；若来源为审批卡/安全卡/连接器，直接打开该成员右侧原生抽屉。
- **设置开关与节流**：在 `SettingsDto`（`#[serde(default)]`）新增 `groupNotificationsEnabled: boolean`（默认 `true`），同一群同一事件 `cardKey` 去重、普通回复按 `5s` 合并节流，防止 `@全体` 连续弹屏。
- **脱敏要求**：桌面通知正文仅显示固定脱敏文案（如「某群有成员完成回复」或「某群有成员等待处理安全卡片/审批卡/授权」），**绝不包含密码、OTP 或完整聊天原文**。

**预计改动文件**：
- `app/contracts/workspace.ts`、`app/src-tauri/src/browser/model.rs`、`app/src-tauri/src/browser/logic.rs`
- `app/src/features/group-room.ts`、`app/src/features/pages.ts`、`app/src/shell/workspace.ts`、`app/src/shell/workspace.css`
- 单测：`app/src/features/group-room.test.ts`、`app/src/shell/workspace.test.ts`、`app/src/features/pages.test.ts`

### P0-2｜群聊发图与时间线媒体缩略图直览/保存

**现状事实**：
- `app/src-tauri/src/browser/group-room-send.js` 当前仅接收 `{ nonce, prompt, expiresAt }` 并注入 `textarea`，遇到已有附件直接返回 `draft_exists`。
- `app/src-tauri/src/browser/group-room-observe.js` 当前仅统计 `mediaCount` 与 `mediaKinds`，回复中的图片/视频在时间线只显示「包含图片附件 × N（展开原页查看高清媒体）」。

**改造设计**：
- **发图输入与预处理**：
  - 群聊输入区支持粘贴图片、拖入图片与点击「图片」按钮选择文件（仅限 `PNG` / `JPEG` / `WebP`，单次最多 **4** 张）。
  - 复用现有 `app/src/features/media-preprocess.ts`（超过 `7 MiB` 自动预压缩），展示可移除缩略图预览栏；若当前消息无文字但有图片，允许发送。
- **安全附件注入**：
  - 扩展 `group-room-send.js` / `collaboration.rs` / `native.ts`：沿用单次发送、不覆盖现有草稿、遇审批/安全弹窗立即阻断 (`busy_or_modal`)、绝不双击的原则；仅向目标群成员独立标签的干净输入框注入经校验的图片字节（`DataTransfer` / `file input`）。
  - 复用创意通道的 `ATTACH_REJECT_RE` 快速失败检测：页面提示附件超限/不支持格式时立即返回明确错误状态，不盲等超时。
  - Rust 命令层强制限制 MIME 白名单、单张大小、总大小与最多 4 张上限。
- **时间线缩略图只读提取与保存**：
  - 扩展 `group-room-observe.js`：从最后一个可见 agent 气泡中仅只读提取**严格同源 `blob:https://muse.ai/`** 或受信任 HTTPS 媒体域（沿用 `recovery.js` 域名约束）的图片缩略图，限制数量（最多 4 张）与编码字节上限，**不读取用户输入框或无关聊天历史**。
  - 缩略图在时间线内点击可放大灯箱预览，并提供「保存到本地」按钮（走现有受信任下载/保存通道，不向远程网页暴露任意磁盘路径）。
  - 视频附件若仍为惰性占位 `[data-hatch-video-wrapper]`，继续遵守零点击只读红线，提示用户展开原页查看。

**预计改动文件**：
- `app/contracts/feature-expansion.ts`
- `app/src-tauri/src/browser/group-room-send.js`、`app/src-tauri/src/browser/group-room-observe.js`、`app/src-tauri/src/browser/collaboration.rs`、`app/src-tauri/src/browser/collaboration_tests.rs`
- `app/src/bridge/native.ts`、`app/src/features/group-room.ts`、`app/src/shell/workspace.css`
- 测试：`app/tests/sites/group-room-send.test.cjs`、`app/tests/sites/group-room-observe.test.cjs`、`app/src/features/group-room.test.ts`

### P0-3｜连接器 OAuth 授权白名单与真实回归加固

**现状事实**：
- `app/src-tauri/src/browser/views.rs::connector_child` 对 `target` 调用 `logic::url(target.as_str())`，并创建 `about:blank` 子 WebView 接管 `on_new_window`；`on_navigation` 同样用 `logic::url` 过滤导航并拒绝含用户名/密码或不允许协议的 URL。
- `multi-agent-account-manager v0.9.18`（`58ac3cf`）今日刚修复「Muse 连接 GitHub 授权被拦截」；我们需要在自有代码中系统审计是否存在类似拦截点。

**改造设计**：
- 审计 `views.rs::connector_child`、`on_navigation`、`logic::url`、`registry::register_popup` 与 `active_popup_for_opener`：
  1. 核查 `about:blank` 开窗后立即重定向到长 OAuth URL（含 `code_challenge`、`state`、`scope`、复杂编码 query）是否被长度/字符规则误拒。
  2. 核查常见连接器回调域名与嵌套二次弹窗（如 GitHub / Google / Notion OAuth 中转）在「对话」标签与「群聊抽屉」中的 opener 归属、布局切换与自关闭回退。
  3. 确认非 HTTP/HTTPS 危险协议（如 `javascript:`、`file:`、`data:`）与含凭据 URL 继续被严格拒绝。
  4. 为 `new_window_blocked` / `navigation_denied` 增加脱敏结构诊断（仅记录失败分类与域名主机名，绝不记录 query 参数、code、state 或 token），方便真实账号排查误拦截。
- **回归测试**：在 `app/tests/sites/` 增补模拟 OAuth 多跳与长 query 回调夹具，并补全 Rust `logic.rs` / `registry.rs` 嵌套弹窗与自关闭回退单测。

**预计改动文件**：
- `app/src-tauri/src/browser/views.rs`、`app/src-tauri/src/browser/logic.rs`、`app/src-tauri/src/browser/registry.rs`
- 测试：`app/src-tauri/src/browser/logic.rs`、`app/src-tauri/src/browser/registry.rs`、`app/tests/sites/`（OAuth 回归夹具）

### P0-4｜会话保活与额度读数防抖

**现状事实**：
- `app/src-tauri/src/browser/account-probe.js` 的 `readSession()` 当前仅执行 `GET /api/session`；`probe-scheduler.ts` 的 6h 低频保活调用 `runSession`。
- `app/src-tauri/src/browser/registry.rs::settle_quota` 当前仅在 `next.state == "unknown"` 时保留上一次已知额度；如果新一次读取成功拿到周额（`state == "available"`）但因英文文案变化或 DOM 尚未完整渲染导致 `extra_label` 为 `None`，会覆盖并丢失之前已读到的附加词元（如 `31B`）。

**改造设计**：
- **6h 会话保活增强**：
  - 在 `account-probe.js` 与 `probe.rs` 中新增 `keepalive` 模式：先调用 `GET /api/session`，若未返回 `401` 且在主站，再补充一次 `POST /api/auth/check`（与 `muse-panel 33aaf93` 对齐）主动续刷 `hatch_sess` / `hatch_gw`；仍严格保持「仅 `401` 判 `reauthRequired`，`403`/`429`/`5xx`/网络错不误杀」。
  - `probe-scheduler.ts` 的 6h 定时任务改用 `keepalive` 模式（保留同代理 `1.2s` 错峰、跨代理并发）。
- **额外词元读数防抖**：
  - 在 `registry.rs::settle_quota` 中，当 `next` 为有效周额（`available` / `depleted`）但 `next.extra_label`、`next.extra_balance` 与 `next.extra_state` 全部为空，且 `next.extra_state != Some("depleted")` 时，保留 `previous` 的最近有效额外词元字段，并将新字段 `extra_stale: true`（`#[serde(default)]`）置位。
  - `app/contracts/workspace.ts` 新增 `extraStale?: boolean`；`app/src/features/workspace-state.ts` 与额度卡 UI 对 `extraStale === true` 的附加词元显示「缓存」标记，避免把已知 `xxxB` 瞬间刷空。
  - 同时补齐 `account-probe.js` 英文额外额度文案兼容与 `balance` 数值兜底回归用例。

**预计改动文件**：
- `app/contracts/workspace.ts`
- `app/src-tauri/src/browser/account-probe.js`、`app/src-tauri/src/browser/probe.rs`、`app/src-tauri/src/browser/registry.rs`、`app/src-tauri/src/browser/model.rs`、`app/src-tauri/src/browser/quota.rs`
- `app/src/features/probe-scheduler.ts`、`app/src/features/workspace-state.ts`、`app/src/features/pages.ts`
- 测试：`app/tests/sites/account-probe.test.cjs`、`app/src/features/probe-scheduler.test.ts`、`app/src/features/workspace-state.test.ts`、Rust `registry.rs` / `quota.rs` 单测

---

## 四、分阶段执行顺序（Phase 0–5）

1. **Phase 0（基线与契约冻结）**：从 `main@dc36fa7` 新建 `feat/v050-group-chat-2-hardening`；冻结 `workspace.ts`、`feature-expansion.ts` 与 Rust `#[serde(default)]` 字段（`groupNotificationsEnabled`、`extraStale`、群聊附件与缩略图 DTO）。
2. **Phase 1（P0-4 保活与额度防抖）**：最小改动面，先落地并跑通 Rust/前端/站点回归。
3. **Phase 2（P0-3 连接器 OAuth 审计加固）**：审计放行规则与诊断脱敏，补齐多跳/长 query/嵌套弹窗回归测试。
4. **Phase 3（P0-1 群聊桌面通知与未读角标）**：实现通知去重、节流、侧栏红点、点击定位与设置开关。
5. **Phase 4（P0-2 群聊发图与缩略图直览/保存）**：完成附件预压缩安全注入、`ATTACH_REJECT_RE` 快速失败、时间线同源缩略图提取、灯箱预览与本地保存。
6. **Phase 5（门禁验收与发版）**：全量自动化门禁 + scratch WebView2 探针 + 候选 Release 实机手测（含真实账号轮换与 GitHub/Google 连接器授权验证）→ PR 合入 `main` 并打包 `v0.5.0`。

## 五、验收门禁清单

- **自动化**：`typecheck`、`lint`、`build`、Vitest 覆盖率（语句与分支各 ≥ `80%`）、`npm --prefix app run test:sites`、`cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked -j 1`、`native-group-room-probe.cjs`（扩展发图与通知断言）。
- **实机手测（用户确认）**：
  - 后台群回复完成及弹出审批/安全/连接器卡片时，Windows 通知与侧栏角标正确触发且点击可定位。
  - 群聊发送单张/多张图片及大图预压缩成功，回复图片缩略图直览与保存正常，不覆盖原有草稿。
  - 真实账号在「对话」与「群聊抽屉」连接至少 1 个第三方连接器（如 GitHub）授权回跳正常。
  - 6h 保活触发 `POST /api/auth/check` 且未影响正常会话；偶发缺额外词元字段时保留缓存并标「缓存」。
