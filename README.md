# Muse-multiple Muse多账号管理工作台

使用 **Rust + Tauri + TypeScript** 开发的 Windows 优先 Muse 多账号工作台。项目为独立第三方工作台，不代表 Muse 或 Meta 官方产品。

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

本仓库自有代码与文档采用 [MITNC-1.0](LICENSE)。该协议是 **source-available**，不是 OSI/FSF 认可的开源许可证；条款排除 Anthropic, PBC、其关联方及代表其运行的系统。vendored 依赖及其他第三方内容继续适用各自原许可证。

## 当前状态

文档更新：**2026-12-18**。`0.2.0` 已通过额度慢面板回退、重认证迟到回执及代理空值等合成回归；真实 Muse 额度刷新仍待手动验收。

**尚未全部完成，不是只差用户验收。** 已实现的本机功能、尚未实现的目标和真实环境验收须分开看：

| 类别 | 状态 |
| --- | --- |
| 已实现的本机功能 | 独立账号资料、标签和生命周期、活动/草稿保护、账号整理、任务历史、收藏、代理池、额度探测、协作逐成员确认投递、原任务只读恢复、视频画布、逐任务审批、双空白槽预热 |
| 加密工作数据迁移 | 已实现配对、撤销、加密包、预览映射和导入；只含所选组织信息及收藏/协作组，不含登录态 |
| UI 与本机修复 | `7295472` 统一主题、`702c4da` 阻止超时队列自动提交；`0.2.0` 修复额度后备读取预算、重认证回执竞态和代理空值，侧栏账号单行省略、收起纯图标 |
| 尚未实现 | **应用进程退出后执行任务；完整跨设备登录资料迁移** |
| 尚未验收 | 真实 Muse A/B 登录切换与重建/重启恢复、真实额度刷新（`0.2.0` 未用真实账号复测）、真实投递与任务恢复、代理出口、物理双设备、MSI 安装升级 |
| 用户暂缓 | 外部供应商、多供应商/A2A/外部 Agent，不计当前交付阻塞 |

详细操作和证据见[能力与验证记录](specs/verifications/e16-local-completion.md)。新设备仍须在 Muse 原页手动登录；不得用 Cookie 存在、复制 Profile 或工作数据导入成功证明登录恢复。

## 程序界面

以下截图来自工作台前端，使用演示账号和状态数据。账号工作区展示未打开网页的状态；四张图均不含真实 Muse 页面或登录信息。

| 首页 | 仪表盘 |
| --- | --- |
| ![工作台首页](docs/screenshots/home.png) | ![账号仪表盘](docs/screenshots/dashboard.png) |

| 账号工作区 | 设置 |
| --- | --- |
| ![账号工作区未打开标签页的状态](docs/screenshots/account-workspace.png) | ![工作台设置](docs/screenshots/settings.png) |

## 日常打开与登录

- 日常用 **Release 程序或已安装入口**。窗口已打开就直接切回，不必重启。不要用 Debug、Vite 或 scratch 测试资料代替日常账号。
- 默认打开首页，选择原有账号档案后，在 Muse 页面自行完成登录和安全验证。密码、验证码不发给助手，不写入日志或文档。
- 日常启动不设置测试资料目录或 WebView2 调试参数。看不到旧账号时先检查版本、Windows 用户和启动入口；不要重建或删除旧资料。
- Release 不需要本机 `1420` 页面服务。版本号 `0.2.0` 本身不能证明二进制包含最新源码；正式包必须按当前提交重新构建并验收。

开发、打包和故障排查见[应用使用说明](app/README.md)。已有 `111ffef` MSI 不含后续 UI 和队列修复，未签名、未安装升级验收；没有替换日常安装包。

## 验证快照

| 基线 | 已执行结果 | 边界 |
| --- | --- | --- |
| `0.2.0` 本地候选 | typecheck、lint、344 Vitest（语句 88.61%、分支 83.51%）、76 站点、4 连接器；完整 12 项生产 Edge 门禁为较早轮次结果，最后设置菜单与 studio 各重跑 1 项通过；fmt、Clippy、125 Rust 测试及 Tauri CLI 生产构建通过 | 独立 EXE，未签名，未安装升级，未发布 GitHub Release |
| `702c4da` 前端 | lint、build（含 typecheck）、267 Vitest；语句 87.26%、分支 80.58%，门槛各 80%；站点 46、连接器 4；Edge 9 个具体场景，含父测试统计 10/10 | 模拟 IPC、合成站点及隔离 Edge，不是 Muse 登录验收 |
| `111ffef` 原生周期 | fmt/Clippy、98 Rust 测试、Debug 构建；scratch 原生 23 项、同机双空档案工作数据 5 项；0/2/5/10 账号资源测量 | 历史原生证据，UI/队列修复后未重跑；不是物理双设备认证证据 |
| `111ffef` MSI | Release/MSI 构建和 Installer COM 只读核对完成 | 未签名，包类型标记警告影响未验收，未安装升级 |

详见 [0.2.0 额度与构建验证](specs/verifications/quota-refresh-v020.md)及[项目验证记录](specs/verifications/e16-local-completion.md)。完整命令见[应用检查清单](app/README.md#合成站点与统一验证)。

## 文档导航

### 当前使用、计划和状态

- [应用使用说明](app/README.md)：日常 Release、隔离开发、功能及检查命令。
- [项目状态](specs/state.yaml)：当前产品基线、分层证据和交接；历史区块不代表当前状态。
- [执行计划](specs/EXECUTION_PLAN.md)：批准范围、历史阶段、当前缺口与下一步。
- [e16 需求](specs/epics/e16-local-completion/e16s01.md) / [任务状态](specs/epics/e16-local-completion/e16s01-tasks.yaml)：本机能力补全仍未全部完成。
- [能力与验证记录](specs/verifications/e16-local-completion.md) / [提交前检查](specs/verifications/AUDIT-e16s01.md)：各轮实际结果、失败与剩余验收。
- [预热测量](specs/verifications/e16-webview2-prewarm.md)：只限制两个未使用空白槽，不驱逐已有普通/认证页面。
- [开发约定](AGENTS.md) / [变更影响记录](specs/IMPACT_LATEST.md)：安全、隔离、验证与协作规则。
- [技术对比报告](Muse-多账号工作台技术对比报告.md)：参考源码的价值与限制，不是产品能力证明。

### 登录、原生和历史验证

以下文档保留原轮次的结果、数量和失败记录，不能替代最新能力矩阵。

- [Muse 登录基线](specs/verifications/MUSE-LOGIN-BASELINE.md)：历史公开入口观察、用户报告及当前手动验收规则。
- [M0 手工验收](specs/verifications/M0-MANUAL.md) / [M0 结果](specs/verifications/M0-RESULTS.md)。
- [原生技术闸门](app/src-tauri/src/browser/GATE.md)。
- [连接器流程](specs/verifications/CONNECTOR-FLOW-RESULTS.md)、[异常恢复](specs/verifications/CONNECTOR-FAULT-RESULTS.md)、[正式接入](specs/verifications/CONNECTOR-PRODUCTION-RESULTS.md)。
- [连接器安全自检](specs/security/CONNECTOR-INTEGRATION-REVIEW.md)、[固定依赖补丁维护](app/src-tauri/vendor/README.md)。
- [文件上传下载证据](app/tests/e2e/file-transfer-evidence.md)。
- [原生子窗口实验](specs/archive/spikes/SPIKE-m0-child-auth.md)、[隔离 Tauri 实验](specs/archive/spikes/SPIKE-tauri-connector.md)。
- [交互原型说明](prototype/README.md) / [原型页面](prototype/index.html)：仅模拟设计，不用于日常账号登录。

## 许可证来源

本仓库的 MITNC-1.0 文本基于上游 `the-shop/mitnc@c60939f0d38bcd3368c16680de33d2cf96adb87a`（2026-12-19）。这是排除 Anthropic/Claude 的 source-available 协议，不等同于“禁止商业用途”；请以 [完整条款](LICENSE) 为准。

## 版本与文档管理

公开仓库：<https://github.com/jiajiayaofacai/Muse-multiple>。每轮改动验证后提交功能分支、普通推送并回读 SHA；不直接提交 `main`，不自动合并或发布。本轮主工作区已有修改保持不动。

本索引覆盖仓库自有 README、开发约定、技术报告、计划、状态与验证记录。历史结果按当时的代码和测试条件阅读。第三方 crate 的原始文档与许可证、本地参考源码和用户浏览资料不在维护范围。
