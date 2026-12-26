# 开发计划：账号探测增强 + 快捷创意工作台升级 + 创意无限画布升级（v2）

- 日期：2026-12-26
- 状态：**已完成并合入 `main@70106bd`（标签 `v0.3.0`，版本号源码 `e79db66`）**；原隔离工作树 `probe-creative-v2` 与临时缓存 `scratch-v2` 已于发版后清理，验证记录见 [`specs/verifications/probe-creative-v2.md`](../verifications/probe-creative-v2.md)
- 原开发分支：`feat/probe-creative-v2`（基于 `main@9c4444a`）

## 一、六个参考项目 GitHub 最新版核对（2026-12-26）

| 参考项目 | 本地副本 | GitHub 最新版 | 吸收的关键事实 |
| --- | --- | --- | --- |
| `seekstars306/muse-launcher`（含 Windows 版） | `v1.5.1` | `v1.8.0-rc.1` / `v1.7.1`（Win `v1.4.0`） | 跨账号共享 `fetchSubscriptionAction` ID、周额+重置日+额外词元 `xxxB`、手动同步角色头像/自定义名、休眠组、带账密本地代理中继与 407 诊断、`.musecred` 加密凭证备份 |
| `xiezhaoye/muse-panel` | `v0.3.0` | `v0.4.0+`（`67f53f5`） | 三路额度读取（无闪烁隐形遮罩 + `__reactFiber$` 直读 `monthlyUsage`/`purchasedUsage`/`subtext`、Server Action 直调、离屏兜底）、重置日期滚动校准、6h 低频保活 |
| `lucaisgrowing/muse-switcher` | `v0.1.0` | `v1.9.8`（`4c6d471`） | 7 天周视频上限探测 & Video-Ready 切换器、7 MiB 多图预压缩 + 附件超限快速检测（`ATTACH_REJECT_RE`）、Cookie 导入与加密同步 |
| `ldjx7/multi-agent-account-manager` | `v0.4.0` | `v0.9.14`（`f06b40e`） | 五态健康度指示点、紧凑双层额度卡、1.2s 错峰刷新、同代理防限流保活、可配置定时巡检、脱敏页面报错日志 |
| `czg86389-hub/muse2api` | `v1.6.12` | `v1.6.18` | Muse Video 2 / Image 2（4–30s、6 画幅、`@Image1`/`@Video1`/`@Audio1`、`video_mode: edit/extend`）、`data-hatch-video-wrapper` 懒加载视频查看器提取、#62 生图查看器取原图、内置通道按钮自动确认、延迟卡片与分段回复等待、7 天/24h/地区视频独立冷却与换号重试、One-Tap 续签 |
| `LIUFelix2004/museAPI-video` | `4267e2b` | `3105224` | 项目分组栏、账号池摘要胶囊、灵感库与镜头简报公式、多素材槽、无限画布工具模式/光标缩放/Shift 多选/小地图 |

## 二、真实 6 账号保护与轮流测试红线

1. **物理隔离**：全部开发、单测、集成测试、Edge E2E 与 scratch WebView2 探针均使用全新临时目录，严禁触碰默认用户数据目录。
2. **数据无损兼容**：`Account`、`Settings`、`ProductHistory` 等新增字段均带 `#[serde(default)]`；IndexedDB 画布 `v1 → v2` 原地无损迁移，失败绝不覆盖原记录。
3. **真实账号轮流实测**：支持 `--probe-account <N>` 单账号脱敏探测；每轮实测严格按 `#1 → #2 → #3 → …` 轮流切换账号，绝不连续压测同一账号；不向真实账号启用 CDP，报告绝不包含邮箱/名称/头像/Cookie/聊天内容。
4. **安全默认值**：自动工具审批默认 `L0` 关闭且硬拦截危险关键词；One-Tap 续签默认关闭；Cookie 导入仅针对用户明确选择的新建/目标账号；`.musecred` 导出强制 `PBKDF2-HMAC-SHA256 + AES-256-GCM` 口令加密；未知提交结果绝不自动盲目重发。

## 三、分阶段实施（Phase 0–6）

- **Phase 0**：隔离 worktree、`.gitignore` 排除新增参考目录、落盘计划与状态、冻结三份契约（`workspace.ts`、`creative.ts`、`feature-expansion.ts`）。
- **Phase 1**：账号探测内核（`TURBOPACK.push` + 共享 `subscriptionActionId`、无闪烁遮罩 + React Fiber + 三语 DOM/RSC 双路解析 + 面板所有权清理、`blocked/error/notAssigned`、VM 唤醒、角色同步、可选 One-Tap）、7 天/24h/地区视频独立冷却、休眠组、脱敏页面报错日志、`--probe-account <N>`、可选 L0–L3 自动审批、带账密本地代理中继、Cookie 导入与 `.musecred` 加密凭证库。
- **Phase 2**：五态健康度指示点、紧凑双层额度卡、冷却徽标与解除冷却、休眠组折叠区、1.2s 错峰定时巡检与 6h 低频保活调度器、补齐批量探测审计、设置页开关与 `.musecred` 入口、全站统一 `accountLabel()`。
- **Phase 3**：创意内核升级（`data-hatch-video-wrapper` 视频查看器提取、#62 图片查看器原图、内置通道确认、延迟分段回复等待、拒答/7天/24h/附件超限快速检测、Muse Video 2 / Image 2 4–30s、6/7 画幅、`edit/extend`、`@ImageN/@VideoN/@AudioN`、多素材 SHA-256 防回显、MP4/WebM 时长校验、Video-Ready 调度与可选换号重试、取消任务、扩容缓存至 24 条、修复 48 KiB 展开与 `recovery.js` `blob:` 对称性）。
- **Phase 4**：快捷创意工作台（项目分组真过滤、账号池摘要胶囊、灵感库与镜头简报公式、选号策略、4–30s 时长与 `edit/extend`、多素材拖拽与 7 MiB 大图预压缩、阶段进度/取消/灯箱预览/复用参数/收藏素材库）、历史自动轮询恢复、队列细粒度任务锁与参考图。
- **Phase 5**：创意无限画布 `v2`（多画布、选择 `V`/抓手 `H`、光标中心缩放、Shift 多选、内联编辑、真实可视化小地图、Undo/Redo、生图+生视频、连线数据流求值、打通素材库/历史/恢复）。
- **Phase 6**：全量前端/Rust/站点/连接器/Edge/scratch 原生门禁，构建独立 Release 候选 EXE（`0.3.0-probe-creative`），按轮流规则执行真实账号脱敏探测，落盘验证报告并推送功能分支。
