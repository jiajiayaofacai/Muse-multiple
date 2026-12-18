---
type: bug
context: 用户三张截图显示账号换行、收起侧栏仍有三点按钮，以及仪表盘额度查询超时
bug_id: BUG-2026-12-17T223712
status: partially-fixed
severity: medium
scope: sidebar-quota
---

# 账号两行布局、纯图标侧栏与额度刷新超时

## 问题

1. 侧栏账号把长邮箱换成两行，名称与额度又各占一行，与要求不符。
2. 收起侧栏后，每个账号旁仍显示三点操作按钮，搜索框也仍显示为文字块。
3. 从首页或仪表盘点击“刷新额度”后，六个账号都显示“未知额度查询超时”。

变更范围：侧栏样式、账号行布局及既有额度读取的时序。未新增凭据或聊天读取、导出，也未更改账号 UUID 或浏览资料目录。

## 已修复：第 1、2 项

- **账号行**：账号标识一行显示，显示不全用省略号，完整文本仍在 DOM 和悬浮提示中；第二行依次显示探测到的名称和额度，名称在前。没有独立账号标识的旧档案把旧名称显示在第一行，不重复。
- **收起侧栏**：隐藏每行的三点操作按钮和文字搜索框，只保留头像与导航图标；展开后恢复。

提交：`cfbeb8f`（RED）、`a16270b`（GREEN）、`1a40bf8`（RED）、`54d381a`（GREEN）。

证据：

- 生产构建 Edge 用例“account rows stay on one line and compact navigation keeps only icons”通过：计算样式为 `nowrap/hidden/ellipsis`，标识高度不超过一行且内容被截断，第二行名称在额度左侧，收起后菜单按钮与搜索框不可见、头像可见，展开后恢复。
- 侧栏修复及最终回归：Vitest 344 项通过，语句 88.61%、分支 83.51%；站点 74、连接器 4、设置 Edge 1、studio Edge 1 通过。下方单独记录 0.2.0 最终回归。
- 正式包窗口截图显示邮箱单行省略。真实窗口的收起态未自动点击验证。

## 额度超时：后备读取及时启动并隔离迟到回执，真实刷新待验收

旧读取器等设置面板探测结束后才启动 RSC Action 后备读取。找不到 Usage 面板时，设置流程可耗掉大部分 20 秒页面截止时间，后备读取只剩约 3 秒。合成页面能复现这一问题；历史后台记录缺少失败码，无法据此确认真实超时的根因。

现在先给面板最多 2.5 秒的优先窗口，保留正常设置快捷键路径；没有读到额度时立即启动现有 RSC Action 后备读取。面板和后备读取随后并行收敛，以首个已知额度结束，整体页面 20 秒及原生 25 秒截止时间不变。两路都未知时仍返回未知，且不据此判定账号退出。

RED `0ef8b87` 的应用路由合成回归在旧代码上返回 `unknown/timeout`；GREEN `3c3e09f` 使延迟的合成后备读取在设置面板等待耗尽前返回。后续 `f835940` 将优先窗口设为 2.5 秒，保留无设置入口时的键盘快捷键路径。相关脚本 32/32 通过；完整前端门禁和生产 Edge 回归见[0.2.0 验证记录](../verifications/quota-refresh-v020.md)。
另外，确认 `reauthRequired` 时会移除该账号正在进行的额度 nonce；迟到额度回执被忽略，不会把失效会话恢复成已知额度。RED `0ad0279` 复现该交错顺序，GREEN `2f12f8f` 修复，Rust 回归通过。

### 已排除的错误假设

曾假设隐藏账号 WebView 的定时器限制造成超时，并为普通账号视图增加防节流参数（`dcfee0d`、`f0297d7`）。在新 scratch 资料和合成 Muse 页面上的 A/B 测量显示，修复前与加参数后 `document.hidden` 均为 false，250ms 定时器约 254–266ms 触发，额度约 444–455ms 返回 37%。无效改动已撤回（`12246ae`、`60bb69c`）。

### 真实账号边界

本轮未打开或探测任何真实 Muse 账号。历史后台结果是会话 6/6、资料 `available` 5/6、额度 5/6；`available` 不代表名称和头像均完整。历史 `/thread/new` 额度读取为 0/6，但没有失败码。

请在 0.2.0 Release 中，用同一账号分别在首页和 `https://muse.ai/thread/new` 手动刷新额度。每次只反馈界面状态文案，无需账号标识、截图、凭据或开发者工具日志。

## 0.2.0 本地候选 EXE

通过 Tauri CLI 生产构建，新的候选产物位于 `app/src-tauri/target/release/0.2.0-reauth-fix/muse-multiple.exe`；产品版本 `0.2.0`，13,358,080 字节，SHA-256 `506D4F032E1D909A0DB7BA807E11E453D0C03595C05DBA3C102C5851B2691CEB`，内嵌 `index-sq_5mSZW.js`。全新 scratch 资料启动时进程保持 13 秒，1420/9224 未监听；桌面驱动不可用，未声称窗口级 AX 检查。旧 `0.2.0-production` 包未覆盖。包为未签名、未捆绑安装器的 EXE；未执行 MSI 安装升级，也未上传 GitHub Release。

verify: 在 `app/` 运行 `npm.cmd run tauri -- build --no-bundle --ci -- --locked`；运行前端 typecheck/lint/coverage/sites/connectors、生产 Edge 用例，以及在 `app/src-tauri` 运行 `cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked -j 1`。
