# 后台批量账号探测（`--probe-all`）验证记录

日期：2026-12-16　分支：`feat/local-completion`　产品提交：`3b2c1ae`
计划：[PLAN-2026-12-16-background-probe.md](../plans/PLAN-2026-12-16-background-probe.md)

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
