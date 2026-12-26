# `probe-creative-v2` 综合验证报告

- **分支**：`feat/probe-creative-v2`（基于 `main@9c4444a`）
- **隔离工作树**：`app/src-tauri/target/worktrees/probe-creative-v2`
- **日期**：`2026-12-26`
- **参考源码边界**：6 个参考项目（`muse-launcher-main`、`muse-panel-main`、`muse-switcher-main`、`multi-agent-account-manager-main`、`muse2api-main`、`museAPI-video-main`）仅作设计理解，未上传、未修改。

## 1. 提交清单

| 阶段 | Commit | 内容 |
| --- | --- | --- |
| Phase 0 | `1e6b3e6` | 升级计划文档、`specs/state.yaml`、`.gitignore` 排除参考目录、冻结 `contracts/*.ts` |
| Phase 1 | `505d59f` | 账号探测增强（三路径额度、Turbopack hook、休眠组、视频冷却 7d/24h/12h、`.musecred` PBKDF2/AES-256-GCM 凭据库、本机代理认证中继、`--probe-account <N>`） |
| Phase 2 | `190370c` | 定时巡检调度器、双层额度卡、休眠组 UI、凭据导入导出与代理认证中继表单 |
| Phase 3 | `5be1fe5` | Muse Video 2 / Image 2 引擎、多参考素材（图/视频/音频）、冷却自动换号、快速失败检测、惰性视频与高分图片提取、`creative_cancel_task` |
| Phase 4 | `a513535` | 快捷创意工作台升级、灵感模板库、7 MiB 图片预压缩、项目分组、策略与 Brief、灯箱/复用/收藏、任务历史恢复自动轮询、定时队列单条锁与时长 |
| Phase 5 | `25022c6` | 创意无限画布 v2（`v1→v2` 无损迁移、多画布管理、Select `V`/Hand `H`、光标中心缩放、Shift 多选、内联文字编辑、SVG 小地图、50 步 Undo/Redo、图片+视频生成、DAG 上游聚合、只读恢复） |
| Phase 6（文档） | `7338393` | 初始全量门禁与 1 号账号脱敏探测记录 |
| Phase 7（本轮） | 当前提交 | `composer.js` 真实 Muse 发送/滚底修补、`recovery.js` 只读滚底、CLI-only 脱敏真机联调入口（`--verify-switch`/`--verify-creative`/`--verify-recover`）及 6 账号实测报告 |

## 2. 合成与本机自动化验证结果

### 前端与站点 / 连接器 / E2E
- `npm run typecheck`、`npm run lint`、`npm run build`（vite 265ms）：通过（`dist/index.html`、`index-CUGFL0h8.js` 241.86 kB、`index-CBQ1HANF.css` 65.65 kB）
- `npm run test:coverage`（于 `25022c6` 运行，本轮未改动前端 TS）：**27 test files / 377 tests passed**
  - Statements：**86.51%**（门槛 ≥ 80%）
  - Branches：**80.42%**（门槛 ≥ 80%）
  - Functions：**89.76%**
  - Lines：**92.41%**
- `npm run test:sites`：**82/82 passed**（含 `creative-composer.test.cjs` + `creative-recovery.test.cjs` **26/26 passed**）
- `npm run test:connectors`（于 `25022c6` 沙盒外 Edge）：**4/4 passed**
- Edge E2E（于 `25022c6` 沙盒外 `settings-menu`、`studio-composer`、`ui-routes`、`ui-theme`）：**12/12 passed**

### Rust 与最终独立 Release 产物
- `cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`：通过（零代码警告）
- 最终 `cargo test --locked -j 1`（沙盒内）：**136/137 passed**（`downloads::tests::validates_staged_completion_and_never_clobbers` 沙盒外 **1/1 passed**，合计 **137/137 passed**）
- 最终独立 Release 产物（`--locked --release`，`CARGO_TARGET_DIR=app/src-tauri/target/scratch-v2`）：
  - 产物路径：`app/src-tauri/target/release/0.3.0-probe-creative/muse-multiple.exe`（未覆盖旧 `0.2.0` 候选）
  - 大小：`13,933,568` bytes
  - SHA-256：`5F38A1CC7836684D64762AE16E88E142660D6B7128D3EA690E1FBDB23907FFDF`

## 3. 真实 Muse 全链路轮换验证结果

- **安全与隐私边界**：全程无 UI、无托盘、无 CDP；未读取/打印/提交邮箱、姓名、头像、Cookie 或 UUID；测试前已只读备份默认 `accounts.json`（账号数 `6`，`26199` bytes）；测试结束后核对 `accounts.json` 账号数仍为 **`6`**，`video-cooldowns.json` 中 `HAS_SYNTHETIC_COOLDOWN=false`（无残留测试冷却）。

### 3.1 全部 6 个真实账号轮换脱敏探测（`#1–#6`）

| 账号 | `session` | `workspace` | `vm` | `profile` | `quota` | 余量 | 套餐 / 附加 | `identityHook` | `pageHealth` | `videoCooldown` | `ok` / `failure` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `#1` | `confirmed` | `assigned` | `unknown` | `available` | `available` | `100%` | Muse 免费版 / `31B` | `true` | `null` | `null` | `true` |
| `#2` | `confirmed` | `assigned` | `unknown` | `available` | `available` | `100%` | Muse 免费版 / `31B` | `true` | `null` | `null` | `true` |
| `#3` | `confirmed` | `assigned` | `unknown` | `missing` | `available` | `99%` | Muse 免费版 / `31B` | `true` | `null` | `null` | `false` (`profile_unavailable`) |
| `#4` | `confirmed` | `assigned` | `unknown` | `available` | `available` | `100%` | Muse 免费版 / `31B` | `true` | `null` | `null` | `true` |
| `#5` | `confirmed` | `assigned` | `unknown` | `available` | `available` | `95%` | Muse 免费版 / `31B` | `true` | `null` | `null` | `true` |
| `#6` | `confirmed` | `assigned` | `unknown` | `available` | `available` | `97%` | Muse 免费版 / `4B` | `true` | `null` | `null` | `true` |

汇总：**6/6 会话有效、6/6 工作区已分配、6/6 双层额度准确可读、6/6 `identityHook=true`、5/6 资料可用（`#3` 为 `profile=missing`）**。

### 3.2 同进程 A/B 切换与隔离（`--verify-switch 2 6`）

- 路径：`#2 → #6 → #2`，`EXIT_CODE=0`，`ok=true`
- `stepA1 (#2)`：`session=confirmed`、`quotaRemainingPercent=100`、`extraLabel="31B"`、`profile=missing`
- `stepB (#6)`：`session=confirmed`、`quotaRemainingPercent=97`、`extraLabel="4B"`、`profile=missing`
- `stepA2 (#2)`：`session=confirmed`、`quotaRemainingPercent=100`、`extraLabel="31B"`、`profile=missing`
- 说明：因三步均 `profile=missing`，`distinctProfileHash=null`；但两账号不同的余量（`100%` vs `97%`）与附加包（`31B` vs `4B`）在切换与切回后严格互不串扰。

### 3.3 真实 Muse 生成、多参考、冷却跳过与视频

| 测试项 | 命令 / 轮换账号 | 结果 | 耗时 | 脱敏细节 |
| --- | --- | --- | --- | --- |
| 图片生成（修补前） | `--verify-creative image 4`（`#4`） | 超时（`EXIT_CODE=1`） | `180.6s` | `stage=generating`、`threadCaptured=false`、`live_verify_timeout`（未重试 `#4`） |
| 图片生成（修补后） | `--verify-creative image 5`（`#5`） | **通过（`EXIT_CODE=0`）** | `22.7s` | `composer.js` 补 `focus` + `input`/`change` + 多语言发送按钮兜底 + 聊天滚动容器滚底后一次直通；`threadCaptured=true`、`mediaBytes=10842`、`taskId=568b6968-5952-4823-9873-87e5635e9163` |
| 多参考上传 + 图片生成 | `--verify-creative image 1 --multi-ref`（`#1`） | **通过（`EXIT_CODE=0`）** | `26.7s` | 两张 32×32 合法 PNG（`@Image1`/`@Image2`）；`threadCaptured=true`、`mediaBytes=10030`、`taskId=f216b4d7-0f52-41d9-956d-ee54eb498709` |
| 冷却自动跳过 + 视频生成 | `--verify-creative video 3 --cool-skip 2` | **通过（`EXIT_CODE=0`）** | `74.8s` | 临时给 `#2` 挂 `weekly` 冷却成功跳过，`coolSkipCleared=true`；`videoReady` 自动按未冷却最高额度选中 `#1`（如实注明：因策略自动选号与上轮同为 `#1`）；`threadCaptured=true`、`mediaBytes=4116858`（约 3.93 MiB 真实 MP4）、`taskId=babc1db1-5b18-4897-9b86-006c1880154e` |
| 冷启动收尾探测 | `--probe-account 4`（`#4`） | 会话/额度通过（`profile=missing`） | — | `session=confirmed`、`workspace=assigned`、`quotaRemainingPercent=100`、`extraLabel="31B"`、`videoCooldown=null` |

## 4. 未通过与尚未验收项

- **跨进程原任务只读恢复（未通过，严格 fail-closed 未重发）**：
  - `#1` 任务 `f216b4d7-0f52-41d9-956d-ee54eb498709`（滚底前）：60.6s 超时停在 `waiting`；`diag`: `pathKind="thread", userBubbles=1, agentBubbles=4, imgAtts=0, imgInsideAgent=0, imgProto="none", vidAtts=0, vidWrappers=0, pollVal="waiting"`。
  - `#5` 任务 `568b6968-5952-4823-9873-87e5635e9163`（`recovery.js` 加入只读滚底后）：60.7s 超时停在 `waiting`；`diag`: `pathKind="thread", userBubbles=1, agentBubbles=2, imgAtts=0, imgInsideAgent=0, imgProto="none", anyAtts=1, agentImgs=0, anyImgProto="none", vidAtts=0, vidWrappers=0, pollVal="waiting"`。
  - **结论**：冷启动历史线程已出现 1 个 `[data-testid^="hatch-chat-attachment-presentation-"]` 容器（`anyAtts=1`），但不是精确的 `presentation-image` 内嵌 `<img>`；需后续对历史线程新附件容器结构做专项适配。
- **真实会话过期重登**：6 个真实账号当前全部 `confirmed`，为保护已登录真实账号未人为退出或清除 Cookie；需在会话自然过期或由用户手动退出后，在原页手工完成验证码/两步验证重登验收。
- **其他未验收项**：真实代理出口、`.musecred` 跨设备物理迁移、MSI 安装升级与代码签名；进程退出后任务执行与外部供应商/A2A 按用户决定不在本次范围。
