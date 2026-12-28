# 开发计划：微信群式原生群聊室与并行探测（`v0.4.0`）

- **日期**：`2026-12-27`
- **分支**：`feat/native-group-chat-room`（基于 `main@5d1e65a`，标签 `v0.3.2`）
- **状态**：**已完成并经 PR #13 合入 `main@dc36fa7`（标签 `v0.4.0`，2026-12-27）**；功能提交 `754caa5`、版本号提交 `b9c24f8`、本地功能分支已清理。后续增强见 [`PLAN-2026-12-28-v050-group-chat-2-and-hardening.md`](PLAN-2026-12-28-v050-group-chat-2-and-hardening.md)。

## 一、六个参考项目 GitHub 最新代码调研事实（2026-12-27）

| 参考项目（GitHub 最新状态） | 群聊 / 多账号协作实现方式 | 对 Muse 原生审批卡 / 安全卡片 / 连接器的支持 |
| --- | --- | --- |
| `ldjx7/multi-agent-account-manager`（`v0.9.15`，`f06b40e`） | 自绘单流群聊（`group_orchestrator.rs` + `protocol_muse.rs` 逆向 Noise WS + 隐藏 WebView 兜底），支持 `@成员` / `@全体` 与 `resolve_group_approval` | 仅部分支持（简单允许/拒绝按钮），**无法在自绘消息流中直接填写原生安全卡片与连接器 OAuth 表单** |
| `lucaisgrowing/muse-switcher`（`v1.9.9`，`6fd1115`） | 自绘群聊面板（`group_engine.rs` / `group-engine.ts`）+ 接力，支持 `@all` / `@全体` / `@成员` 与最多 4 图接力 | 不支持原生安全卡 / 连接器填写 |
| `xiezhaoye/muse-panel`（`67f53f5`） | 双模式：① 同窗多列并排真实 Muse WebView（`AccountColumn.tsx`）；② 可选轻量 Noise 聊天列（`ChatColumn.tsx`） | 原生多列 100% 完整支持；自绘轻量列显式提示 `复杂交互卡片 · 应用内仅展示摘要，请在官方网页查看` / `等待审批 · 请在 muse.ai 官方网页处理` |
| `seekstars306/muse-launcher` / `muse-launcher-windows`（`v1.8.0-rc.1` / Win `v1.5.0-rc.1`） | `MuseTextChannelRouter` 独立旁聊纯文字快速通道（强制 `/thread/new` 隔离主对话） | 仅纯文字 |
| `czg86389-hub/muse2api`（`v1.6.20`） | 无头 Chrome 封装 OpenAI 接口 | 无桌面群聊 UI |
| `LIUFelix2004/museAPI-video`（`3105224`） | 视频创作站与画布 | 无多账号群聊 |

## 二、已确认的用户决策

1. **群聊形态（方案 A）**：原生多视图群聊室（同窗并排真实独立 `https://muse.ai` WebView2 + 底部统一 `@` 输入框，审批卡、安全卡片、连接器 100% 原生直接填写）。
2. **对话上下文**：每个群为成员自动使用独立旁聊线程（`/thread/new` → 自动记录跳转后的 `/thread/<id>`），不污染各账号日常主对话（`/`），并支持单列手动切换 `旁聊/主聊` 与 `新话题`。
3. **窗口排布**：同屏 2～3 列并排 + 翻页/成员胶囊切换（被切出视野的成员仅 `hide()` 保活不重载），每列支持一键放大全屏与恢复。

## 三、架构与安全边界

- **向后兼容**：`CollaborationGroup` 新增 `#[serde(default)] member_threads` 与 `columns`（默认 `2`）；`Tab` 新增 `#[serde(default)] group_id`；`ContentBounds` 新增 `#[serde(default)] slots`。既有单账号布局与原“协作组”共享背景功能保持完整可用。
- **WebView2 整列对齐**：避免依赖无效的 CSS `overflow-x` 裁剪原生子窗口，统一由 `NativeLayout` 按视口交集计算合法非重叠矩形槽位。
- **连接器 OAuth 弹窗归属**：当群聊标签派生连接器弹窗时，弹窗继承 `group_id`，且 `apply_layout` 将该槽位矩形改路由至最新活动子弹窗，授权关闭后自动回到群聊原页；不篡改单账号视图 `runtime.active_tab_id`。
- **单次安全投递**：`group-room-send.js` 兼容新版 `muse.ai` 无 `<form>` 与动态挂载发送按钮；遇审批/安全弹窗、密码/验证码框、生成中、已有草稿或附件时严格跳过并返回具体状态，绝不覆盖或双击重发。
- **休眠保护**：打开群聊室绝不自动唤醒 `hibernated` 账号，仅显示占位与手动「唤醒」按钮。

## 四、分阶段实施与验证

1. 契约与持久化（`workspace.ts`、`feature-expansion.ts`、`feature_store.rs`）。
2. 多槽位布局、群聊标签隔离与弹窗归属槽位（`model.rs`、`logic.rs`、`registry.rs`、`mod.rs`、`views.rs`、`actions.rs`）。
3. 群聊并发安全投递（`group-room-send.js`、`collaboration.rs`、`lib.rs`、`build.rs`、`workspace.toml`、`native.ts`）。
4. 前端多槽位布局器与群聊室 UI（`layout.ts`、`group-room.ts`、`browser-content.ts`、`workspace.ts`、`workspace.css`）。
5. 自动化测试门禁：`typecheck` / `lint` / `test:coverage`（语句与分支 ≥ 80%）/ `test:sites` / `build` / `cargo fmt --check` / `cargo clippy --locked --all-targets -- -D warnings` / `cargo test --locked -j 1`。
6. 真实多账号并排内存占用、连接器 OAuth 弹窗归属与安全卡片填写待打包后实机验收。

## 五、最终交付变更与验证结果（`v0.4.0`）

- **形态演进**：按用户决策由多列并排切换为**微信群式单流时间线 + 右侧按需滑出原生 WebView2 抽屉**；成员后台页面离屏保活，通过只读 `group-room-observe.js` 实时回流消息与审批卡/安全卡片/连接器提示。
- **消息与 `@` 交互**：共享群聊上下文默认全员可见；无 `@` 普通消息仅记入共享上下文不触发回复；`@成员` / `@全体` 按需并发触发并保留 `@` 前缀；`@` 候选弹窗按「加粗名称在前、普通账号在后」展示。
- **协同修复与体验增强**：将「新增账号」移至「对话」栏与「新建分组」并排；修复群聊自动 `/api/session` 检查与单视图 `opened` 隔离缺陷；仪表盘批量巡检与刷新全部额度改为多账号并行派发；三点菜单合并为单一「探测账号」（含停止态自动唤醒 VM）；修复 `account-probe.js` 误把「虚拟形象」探测为名称的问题。
- **验证门禁**：前端 `typecheck`/`lint`/`build`、**411 Vitest**（30 文件，语句 `86.9%` / 分支 `80.41%` / 函数 `89.09%` / 行 `92.54%`）、**96 站点测试**（含 `group-room-observe.test.cjs` 4 项、`group-room-send.test.cjs` 5 项及「虚拟形象」占位名过滤回归）、Rust `fmt`/`clippy --locked`/**142 测试**、以及 Windows WebView2 隔离探针 `native-group-room-probe.cjs` **8/8 PASS**。
