# 计划：后台批量账号探测（`--probe-all`）

日期：2026-12-16　分支：`feat/local-completion`　基线：`c22de92`

## 1. 目标

- 在不显示界面、不抢前台、不移动鼠标、不开 CDP 的前提下，按账号顺序逐个执行
  **会话 / 资料 / 额度** 三类探测，输出只含账号序号与脱敏状态。
- 让“逐个探测真实账号直到全部成功”不再依赖任何界面点击或坐标投递。

## 2. 现状与根因

- 探测命令（`CheckAccountSession` / `DetectAccountProfile` / `RefreshQuota`）只能由侧栏账号菜单经
  `workspace_action` 触发，需要可见外壳窗口 + 已打开的账号视图 + 真实鼠标点击。
- 账号菜单按钮不支持 UIA `InvokePattern`，后台 `PostMessage` 被 Chromium 忽略；真实点击已两次误触
  用户 Edge 窗口。
- 探测脚本 `account-probe.js` 本身只依赖账号 WebView 的页面状态，**不需要界面可见**；缺的是原生入口。

## 3. 范围

改动：

- `app/src-tauri/src/browser/background.rs`（新增）：参数识别、串行状态机、脱敏报告。
- `app/src-tauri/src/browser/views.rs`：新增后台视图构建入口（隐藏、离屏大视口、后台节流开关）。
- `app/src-tauri/src/browser/logic.rs`：新增后台探测浏览器参数拼接（纯函数）。
- `app/src-tauri/src/browser/registry.rs`：暴露三类探测 pending 与资料保存 pending 的只读查询。
- `app/src-tauri/src/browser/mod.rs`：注册模块。
- `app/src-tauri/src/single_instance.rs`：新增“只认领、不唤醒”的单实例路径。
- `app/src-tauri/src/lib.rs`：解析参数、后台模式构建无前端隐藏窗口、跳过托盘/唤醒/显示、结束后退出。

不做：

- 不自动登录、不处理验证码/两步验证/安全挑战、不自动 OAuth。
- 不读取或导出 Profile、Cookie、token、聊天内容；报告不含账号 ID、名称、头像。
- 不启用 CDP（Release）；不安装后台服务或计划任务；不改前端。

## 4. 设计

1. 启动参数 `--probe-all`（精确匹配）进入后台模式。
2. 单实例：后台模式使用静默认领；已有工作台运行时**直接退出（退出码 2）且不唤醒现有窗口**。
3. 后台模式只创建 `label = shell` 的**无 WebView 隐藏窗口**作为子视图容器：
   不加载前端、不建托盘、不监听唤醒、从不 `show()`，因此不存在界面与 IPC 误触。
4. 逐账号串行：创建专用 purpose 的隐藏视图 → 等待页面就绪 → 会话探测 → 资料探测并等待资料保存
   → 额度探测 → 关闭视图 → 下一个账号。任一账号失败继续下一个；只有会话确认 401 才跳过后两项。
5. 后台视图使用离屏 1280×800 视口（保持隐藏），并追加
   `--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`，
   避免隐藏状态下的定时器与渲染节流。
6. 报告写入数据根目录 `background-probe-report.json`：仅 `index / session / workspace / vm / profile /
   quota / quotaRemainingPercent / ok / failure`。
7. 退出码：全部账号成功 0；有失败 1；已有工作台运行或初始化失败 2。

## 5. 完成条件（可验证）

- 单元测试：参数精确匹配、静默认领不唤醒、401 停止后两项、成功判定、报告脱敏。
- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test` 全绿。
- scratch 合成验证：无可见窗口、无托盘图标、串行、失败继续、报告不含账号标识、进程按退出码结束、
  与已运行工作台并发时被拒绝且现有窗口不被唤醒。
- 真实账号：6 个账号逐个记录会话/资料/额度状态；未取得三类明确结果前不宣称“全部成功”。

## 6. 风险与回滚

- 隐藏视图下真实 Muse SPA 是否完整渲染未验证；先在真实账号上实测，必要时再调整视口或开关。
- 后台模式与正式工作台共用数据根目录，靠单实例事件 + `instance.lock` 双重保护。
- 回滚：移除 `--probe-all` 分支与 `browser/background.rs` 即可，不影响现有前台路径。
