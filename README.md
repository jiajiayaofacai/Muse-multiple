# Muse-multiple

**简体中文** · [English](README_EN.md)

使用 **Rust + Tauri + TypeScript** 开发的 Windows 多账号 **Muse for Meta（muse.ai）** 桌面工作台。独立第三方工具，不代表 Muse 或 Meta 官方产品。

[![Release](https://img.shields.io/github/v/release/jiajiayaofacai/Muse-multiple?label=Release)](https://github.com/jiajiayaofacai/Muse-multiple/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](#下载与安装windows)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Privacy](https://img.shields.io/badge/Privacy-PRIVACY.md-blue.svg)](PRIVACY.md)

## 核心特性

- **可靠性诊断、任务收件箱、群聊 3.0 与应用内已校验更新（`v0.9.0`）**：新增认证/挑战页路径守卫、3 阶段慢加载诊断条与「重新连接 / 清空代理直连」（不删登录资料）、三点菜单「重新连接」、额度单调时间戳保护、下载完成 Toast 与 `explorer_select_path` 修复、双显卡/防黑屏兼容模式；新增 **任务收件箱抽屉**（`150` 条有界存储、未读角标与 `Ctrl+K` 联动）；**群聊 3.0** 支持顺序接力与遇原生卡片自动暂停（展开原页处理 / 继续 / 跳过 / 中止）、主持人汇总栏、`thread_mismatch` 防串发守卫与 `90s`/`180s` 停滞自愈；新增 **应用内已校验更新**（`curl.exe` + GitHub 域名逐跳白名单 + `ring` SHA-256 校验，安装前优雅关页并释放托盘与中继）；新增 [PRIVACY.md](PRIVACY.md)。
- **性能治理、快捷交互与自动化发版（`v0.8.0`）**：仪表盘按需采集当前应用进程树 WebView2 内存占用（严守 `#![forbid(unsafe_code)]`、零新增依赖），支持高占用空闲账号一键休眠建议；冷加载慢提示区分弱网/代理慢加载与登录失效，后台 CLI 支持 `--load-wait-secs <15..=120>`；全局 **`Ctrl+K` 命令面板**支持账号 / 群聊 / 页面 / 快捷动作检索并自动避让原生 WebView2 层级；群聊新增 **「导出图文目录」**（`chat.md` + `assets/` 缓存图片）；设置页支持结构化更新摘要（发布日期、要点与 `SHA256SUMS.txt` 标记）；GitHub Actions 自动完成验证、打包、MSI COM 只读核验与资产上传复核。
- **三栏桌面工作台 UI 2.0（`v0.7.0`）**：全新 **68px 左侧 App Dock** + **`256px` / `64px` 独立账号与群聊栏** + **全高圆角悬浮主画布**；内置 **浅色 D（Arc 柔雾悬浮 + 钴蓝渐变）** 与 **深曜 B（Obsidian 分层暗色 + 靛青/青蓝发光）** 双主题与底部一键日夜切换；渐变主按钮、macOS `.ui-switch` 拨动开关、可视化比例/时长芯片、Bento 首页、驾驶舱仪表盘、Master-Detail 双栏代理池 / 定时队列 / 协作组与 macOS 双栏设置页。
- **极简侧栏（Slim Rail）、一键体检与群聊持久化（`v0.6.0`–`v0.7.0`）**：支持一键收起为 `64px` 头像轨（圆形 SVG 额度环 + 五态健康点）；仪表盘「一键体检」聚合会话失效、资料缺失、冷却、页面异常、同代理冲突、代理延迟测速（区分超时/`407`）与环境变量诊断；群聊历史迁入 Rust 按群分片原子持久化（最多 2,000 条），支持搜索/成员筛选/高亮、导出 Markdown 及工作数据迁移中默认关闭的可选导出。
- **多账号独立隔离**：每个账号档案拥有稳定 UUID 与独立的持久化 WebView2 浏览资料目录。切换、隐藏、休眠或关闭标签均不串号，也不会清除登录资料。
- **微信群式单流群聊（`v0.4.0`–`v0.5.0`）**：支持将多个 Muse 账号拉入同一群聊，共享群聊上下文；普通消息记入上下文，`@成员` / `@全体` 按需并发触发并保留 `@` 前缀。`@` 候选弹窗按「加粗名称在前、普通账号在后」展示；支持桌面未读通知、群聊发图（最多 4 张，复用 7 MiB 预压缩）与缩略图直览/保存；遇到原生审批卡、安全卡片或连接器 OAuth 授权时，自动滑出右侧原生 WebView2 抽屉供本人直接填写。
- **Chrome 书签式侧栏管理**：左侧「对话」栏集成「新建分组」与「新增账号」；支持账号自由拖拽排序与 `Alt + ↑ / ↓` 键盘排序（无置顶硬墙，跨区自动跟随切换置顶），点击或重绘时保持侧栏滚动位置；支持文件夹式分组（未分组账号直接留在顶层，支持新建空文件夹、折叠/展开、重命名、上下移序、非破坏性解散与跨文件夹拖入拖出）。
- **并行巡检与双层额度探测**：仪表盘「批量巡检已打开账号」与「刷新全部额度」支持多账号并行派发（同账号内保持顺序，定时巡检跨代理并发、同代理 `1.2s` 错峰）；三点菜单合并为单一「探测账号」（会话、停止态自动唤醒 VM、名称/头像与额度），并过滤「虚拟形象」等通用占位名；提供紧凑双层额度卡（周额、重置日与附加词元）、五态健康指示点、休眠组及视频独立冷却（7 天 / 24 小时 / 地区）。
- **创意工作台与无限画布 v2**：支持 Muse Video 2 / Image 2、多参考素材上传（图 / 视频 / 音频）、7 MiB 大图预压缩、灵感模板与镜头简报、冷却自动换号、快速失败检测、历史图片跨进程只读恢复；无限画布支持多画布管理、Select（`V`）/ Hand（`H`）、光标中心缩放、Shift 多选、内联编辑、小地图、50 步撤销重做与 DAG 上游聚合。
- **代理与本机安全工具**：支持账号级 HTTP / HTTPS / SOCKS5 代理池与带账密本地代理中继、`.musecred` 口令加密凭据备份（`PBKDF2 + AES-256-GCM`）、签名加密的非敏感工作数据迁移、协作组逐成员确认投递、创意素材库及应用运行期间的一次性定时队列。

## 界面预览

以下截图使用合成演示账号与状态数据，不含任何真实 Muse 页面或登录信息。

| 首页（浅色 D） | 仪表盘（浅色 D） |
| --- | --- |
| ![工作台首页](docs/screenshots/home.png) | ![账号仪表盘](docs/screenshots/dashboard.png) |

| 群聊与极简头像轨（深曜 B） | 设置（macOS 双栏） |
| --- | --- |
| ![群聊与极简头像轨](docs/screenshots/account-workspace.png) | ![工作台设置](docs/screenshots/settings.png) |

## 下载与安装（Windows）

**系统要求**：Windows 10 / 11（x64），已安装 Microsoft Edge WebView2 Runtime。

前往 **[GitHub Releases（v0.9.0）](https://github.com/jiajiayaofacai/Muse-multiple/releases/latest)** 下载：

| 文件 | 说明 | 适用场景 |
| --- | --- | --- |
| `muse-multiple.exe` | 独立便携版可执行文件 | 免安装，下载即用 |
| `Muse-multiple_0.9.0_x64-setup.exe` | NSIS 安装版 | 向导式安装与卸载 |
| `Muse-multiple_0.9.0_x64_en-US.msi` | Windows Installer 安装包 | 标准 MSI 安装部署 |
| `SHA256SUMS.txt` | 完整性校验清单 | 核对下载文件 SHA-256 |

- **版本说明**：`v0.9.0` 通过 GitHub Actions 自动化流水线完成验证、打包、MSI COM 核验并发布 4 份产物。历史版本见 [v0.8.0 Release](https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.8.0)、[v0.7.0 Release](https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.7.0) 与 [v0.5.0 Release](https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.5.0)（`v0.6.0` 已并入 `v0.7.0`）。

> **安全提示**：当前发布包**未进行代码签名**，首次运行时 Windows SmartScreen 可能弹出警告。请在下载后核对 `SHA256SUMS.txt` 再决定是否运行。

## 使用说明与已知边界

- **手动登录与隐私保护**：所有登录、验证码与两步验证均在对应账号的 Muse 官方网页内由用户本人完成；工作台不收集、存储或上报密码与验证码。
- **仅运行期间执行队列**：本机定时队列仅在工作台进程运行时触发；退出应用后不会在后台执行或安装系统计划任务，冷启动不补跑，结果未知绝不自动重发。
- **无完整跨设备登录态迁移**：工作数据迁移仅包含所选账号组织信息、收藏与协作组，不包含 WebView2 Profile 或登录状态；新设备仍需在 Muse 原页手动登录。`.musecred` 为用户主动触发的口令加密凭证备份，需自行妥善保管口令。
- **历史视频只读恢复**：历史图片已支持跨进程只读恢复；历史视频在当前网页端呈惰性占位，为严格遵守零点击只读边界，暂不自动打开预览弹窗。
- **平台支持**：Windows x64 为当前唯一验证平台；macOS / Linux 尚未验证。
- **外部供应商 / A2A**：暂未纳入当前版本范围。

## 从源码构建

前置依赖：Windows 10 / 11、Node.js、Rust（MSVC 工具链）、Visual Studio C++ Build Tools 与 Windows SDK。

```powershell
# 1. 安装前端依赖
npm --prefix app ci --include=dev

# 2. 开发调试（需另行设置隔离临时资料目录，详见 app/README.md）
npm --prefix app run dev

# 3. 构建正式版（便携 EXE + NSIS + MSI）
Push-Location app
npm.cmd run tauri -- build --ci --bundles msi,nsis -- --locked
Pop-Location
```

完整的开发环境变量、测试命令与排查方法见 [app/README.md](app/README.md)。

## 相关文档

- [应用开发与打包指南](app/README.md)
- [`v0.9.0` 全量验证与发布报告](specs/verifications/v090-release-verification.md)
- [`v0.9.0` 开发计划：诊断与稳定性、任务收件箱、群聊 3.0 与应用内已校验更新](specs/plans/PLAN-2026-12-31-v090-diagnostics-group3-and-inapp-updater.md)
- [`v0.8.0` 全量验证与发布报告](specs/verifications/v080-release-verification.md)
- [`v0.8.0` 开发计划：性能与内存治理、`Ctrl+K` 命令面板与自动化发版](specs/plans/PLAN-2026-12-30-v080-perf-command-palette-and-release-ci.md)
- [`v0.7.0` 全量验证与发布报告](specs/verifications/v070-release-verification.md)
- [`v0.4.0` 原生群聊室方案](specs/plans/PLAN-2026-12-27-native-group-chat-room.md)
- [`v0.5.0`（P0）开发计划：群聊 2.0、连接器加固与保活防抖](specs/plans/PLAN-2026-12-28-v050-group-chat-2-and-hardening.md)
- [`v0.6.0`（P1）规划方案：极简侧栏、账号体检测速与群聊历史持久化](specs/plans/PLAN-2026-12-28-v060-slim-rail-health-audit-and-history.md)
- [`v0.3.0` 综合验证报告](specs/verifications/probe-creative-v2.md)
- [架构与技术对比报告](Muse-多账号工作台技术对比报告.md)
- [项目执行计划](specs/EXECUTION_PLAN.md) / [项目状态](specs/state.yaml)
- [交互原型说明](prototype/README.md)（仅静态 UI 演示，不含真实登录）

## 许可证

本仓库自有代码与文档采用 [MITNC-1.0](LICENSE)（基于上游 `the-shop/mitnc@c60939f0d38bcd3368c16680de33d2cf96adb87a`）。该协议为 **source-available**（非 OSI / FSF 开源许可证），条款排除 Anthropic, PBC、其关联方及代表其运行的系统，不等同于“禁止商业用途”，具体请以 [LICENSE](LICENSE) 全文为准。

`app/src-tauri/vendor/` 下的第三方依赖补丁及其他第三方内容继续适用各自原许可证。
