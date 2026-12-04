---
type: impact-assessment
context: User-approved formal integration of pinned Windows connector-tab runtime patches
---

# 正式连接器标签接入影响

## Target

用户已在故障验证报告后明确批准接入正式工程。普通Muse登录仍在原页；外部应用授权使用来源账号内的新标签，保留真实opener、回调与原生自关闭。不自动发布，不读取或迁移真实资料。

## Dependents

- `app/src-tauri/src/browser/views.rs`：所有账号视图创建、导航、新窗口、关闭、原生布局。
- `app/src-tauri/src/browser/registry.rs`：来源校验、标签增删、迟到事件、账号隔离和脱敏诊断；`actions.rs`为既有调用方。
- `app/src/features/`、`app/src/shell/`：账号标签、通知、原页登录与外部授权说明。
- `app/contracts/workspace.ts`：保持现有结构及normal/authentication枚举；普通新窗口不推断为认证。
- `app/src-tauri/Cargo.toml`、`Cargo.lock`：固定四个必要crate本地补丁，保持原版本；Tauri2.11.5/runtime2.11.3/runtime-wry2.11.4/Wry0.55.1。
- 新增`app/src-tauri/vendor/`：仅四个必要crate约2.6MB及原许可证，不保存整个依赖树。保留上游归属与源码哈希清单，Cargo原生path patch，无构建期下载或补丁脚本。
- `app/tests/e2e/native-probe.cjs`及新连接器原生探测：原Deny断言需与正式行为区分；原生资料只能使用scratch合成目录。

## Affected Stories

属于已批准执行计划M0原生技术闸门，并关联M2来源标签语义。没有新的发布或M1—M6完成承诺。先前scratch成功不替代本轮生产验证。

## Test Coverage

- 现有Rust15测试：账号存储、来源诊断、状态与布局；补标签创建/关闭及迟到事件测试。
- 现有TS48测试及类型/lint/build：账号通知、HTML转义、快照和布局。
- HTTP夹具与普通Edge回调：成功回调/仅关闭/错误来源严格区分。
- 正式原生矩阵：A/B隔离、同账号共享、远程权限拒绝、真实WindowProxy与跨来源回调、自关闭清理、后台账号归属、nested/about:blank、来源先关闭、最后标签不复活。
- runtime调度辅助测试：任务保留、顺序、重入和销毁丢弃；移除所有故障注入/实验命令/日志。
- 未验证边界：真实Muse登录及第三方成功、HTTPS/COOP、永久COM失败、长期泄漏与重启会话。真实认证仅由用户操作。

## Risk: High

涉及COM已有unsafe函数内的所有权和运行时事件循环。自有应用仍禁止unsafe。使用精确window_id+不可复用UUID标签，拒绝缺失来源，不复制URL，不在COM回调内销毁controller；关闭/ready/接管结果均不合成登录或连接成功。

## Recommended action

固定方案选择仅vendoring四个必要crate，避免网络bootstrap复杂性；父代理负责依赖配置、锁文件、契约、文档及Git。三代理独立写入vendor、browser后端、features/shell前端。合并后跑全部生产质量检查与合成原生矩阵；不覆盖旧实验报告，不把历史结果冒充本轮证据。回退通过移除四项path patch和对应应用API调用，不能保留半接入状态。

## 当前获批四项功能影响（2026-12-02）

### 目标与依赖面

本次新增范围为用户手动触发的额度优先切号、账号级代理池、共享知识/角色提示组、API Video 风格本地视频画布。实现落在：

- `app/contracts/feature-expansion.ts` 与 `workspace.ts`：新增额度、代理路由、协作组、画布文档 DTO；前后端字段必须同步。
- `app/src-tauri/src/browser/{quota,registry,views,studio,actions}.rs` 与 `feature_store.rs`：账号运行态、额度回调、代理选路、共享本机存储、命令边界和视图生命周期。
- `app/src-tauri/src/{creative.rs,creative/media.rs,lib.rs,build.rs}`、permissions/capabilities/CSP 与 `Cargo.toml`/`Cargo.lock`：本机创意任务、媒体读取/保存、权限和依赖注册。
- `app/src/features/{pages,proxy-pool-page,group-collaboration,video-canvas}.ts`、CSS、`app/src/shell/workspace.ts`、`app/src/bridge/native.ts`：交互、路由、桥接和本机持久化。
- 已新增额度解析/新鲜度、迟到回调归属、代理节点/轮转/本机协议握手、协作提及及画布持久化/任务/媒体行为合成回归；原 CI 覆盖率门禁最终 201 项通过，语句 90.58%、分支 83.42%（阈值各 80%）。

### 风险与并行边界

- 额度接口是未公开的页面接口，变更时只能显示 unknown；额度并不代表登录状态或服务承诺。
- 代理隧道握手的连接/读写共享 1.2 秒截止时间；系统 DNS 解析仍由操作系统同步执行、不可由当前实现取消，因此整体耗时不保证 1.2 秒。隧道成功只说明代理接受了连接，不证明最终出口或 Muse 认证。`workspace_action` 的原生 dispatch 已移到 blocking pool，避免创建网页时的同步代理探测占用 async worker；多节点/多账号累计延迟及真实代理出口仍待人工评估。手动网络测试也通过 blocking worker 执行。
- 协作组只生成各成员的本地提示预览；当前用户需手动复制、切换到账号并在原 Muse 对话发送。不读取聊天历史、不向多个账号自动广播。
- 画布数据与媒体保存在当前用户的本机 IndexedDB；任务状态未知时只查询，不重发。IndexedDB/WebView2 真实生命周期及视频缓存容量需实测。
- 代理和协作后端共用 `feature_store.rs`，命令注册、浏览器状态锁、workspace wiring 与依赖锁文件由主代理独占；这些部分不能由两个子代理并行写。
- 契约冻结后，额度 UI、代理页面 UI、协作 UI、画布 UI 可分别在不重叠文件中并行；普通/创意 WebView 共享代理路由和 feature-store 后端须串行集成。本轮 UI 子代理实际因路径写权限失败、零文件变更，因此实现由主代理串行完成。

### 状态与验证门槛

统一合成检查：npm typecheck/lint 与原 CI `test:coverage`（Vitest 201 项；90.58% statements、83.42% branches，80% 阈值通过）、HTTP 站点 8 项、connector fixture 4 项、Vite build、cargo fmt check、cargo clippy `-D warnings`、Rust 54 项测试、Windows debug build 均通过。最终 debug 壳在新 scratch profile 上另有 19 项既有原生生命周期探针通过。覆盖率最初测得 57.32%/55.06% 未达阈值；恢复并补齐行为测试后，原门禁通过。19 项原生探针只验证既有生命周期/隔离，不代替真实 Muse、代理、生成/恢复或 MSI 安装/启动验收。PR #6 为 draft，未合入或发布；外部 CI 检查尚未返回。
