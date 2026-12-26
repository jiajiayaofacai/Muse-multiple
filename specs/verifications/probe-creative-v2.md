# `probe-creative-v2` 综合验证报告

- **分支**：`feat/probe-creative-v2`（基于 `main@9c4444a`）
- **隔离工作树**：`app/src-tauri/target/worktrees/probe-creative-v2`
- **日期**：`2026-12-26`
- **参考源码边界**：6 个参考项目（`muse-launcher-main`、`muse-panel-main`、`muse-switcher-main`、`multi-agent-account-manager-main`、`muse2api-main`、`museAPI-video-main`）仅作设计理解，未上传、未修改。

## 1. 提交清单

| 阶段 | Commit | 内容 |
| --- | --- | --- |
| Phase 0 | `1e6b3e6` | 升级计划文档、`specs/state.yaml`、`.gitignore` 排除参考目录、冻结 `contracts/*.ts` |
| Phase 1 | `505d59f` | 账号探测增强（3 路径额度、Turbopack hook、休眠组、视频冷却 7d/24h/12h、`.musecred` PBKDF2/AES-256-GCM 凭据库、本机代理认证中继、`--probe-account <N>`） |
| Phase 2 | `190370c` | 巡检调度器、双层额度卡、休眠组 UI、凭据导入导出与代理认证中继表单 |
| Phase 3 | `5be1fe5` | Muse Video 2 / Image 2 引擎、多参考素材（图/视频/音频）、冷却自动换号、快速失败检测、惰性视频与高分图片提取、`creative_cancel_task` |
| Phase 4 | `a513535` | 快捷创意工作台升级、灵感模板库、7 MiB 图片预压缩、项目分组、策略与 Brief、灯箱/复用/收藏、任务历史恢复自动轮询、定时队列单条锁与时长 |
| Phase 5 | `25022c6` | 创意无限画布 v2（`v1→v2` 无损迁移、多画布管理、Select `V`/Hand `H`、光标中心缩放、Shift 多选、内联文字编辑、SVG 小地图、50 步 Undo/Redo、图片+视频生成、DAG 上游聚合、只读恢复） |

## 2. 合成与本机自动化验证结果

### 前端与站点 / 连接器 / E2E
- `npm run typecheck`：通过
- `npm run lint`：通过
- `npm run test:coverage`：**27 test files / 377 tests passed**
  - Statements：**86.51%**（门槛 ≥ 80%）
  - Branches：**80.42%**（门槛 ≥ 80%）
  - Functions：**89.76%**
  - Lines：**92.41%**
- `npm run test:sites`：**82/82 passed**（含 `creative-composer.test.cjs`、`creative-recovery.test.cjs`、`account-probe.test.cjs`）
- `npm run test:connectors`（沙盒外 Edge）：**4/4 passed**
- Edge E2E（沙盒外 `settings-menu`、`studio-composer`、`ui-routes`、`ui-theme`）：**12/12 passed**
- `npm run build`：通过（vite 265ms；`dist/index.html`、`index-CUGFL0h8.js` 241.86 kB、`index-CBQ1HANF.css` 65.65 kB）

### Rust 与 Release 构建
- `cargo fmt --check`：通过
- `cargo clippy --locked --all-targets -- -D warnings`：通过（零代码警告）
- `cargo test --locked -j 1`（沙盒内）：**136/137 passed**（`browser::downloads::tests::validates_staged_completion_and_never_clobbers` 因 AppContainer Temp `hard_link` 限制在沙盒内失败）
- `cargo test --locked -- downloads::tests::validates_staged_completion_and_never_clobbers`（沙盒外）：**1/1 passed**
- 合计 Rust 单元/集成测试：**137/137 passed**
- 独立 Release 构建（`--locked --release`，`CARGO_TARGET_DIR=app/src-tauri/target/scratch-v2`）：通过（4m 06s，零代码警告）
  - 产物路径：`app/src-tauri/target/release/0.3.0-probe-creative/muse-multiple.exe`（未覆盖旧 `0.2.0` 候选）
  - 大小：`13,776,384` bytes
  - SHA-256：`7A33F7E5918759E58B131F2B284BF41E72F7CF4BEF0719BC14DF77F4BDDF1BE7`

## 3. 真实 Muse 账号轮换脱敏探测（#1）

- **保护措施**：运行前确认无 `muse-multiple.exe` 桌面进程；已将默认 `accounts.json` 只读备份至会话 scratch 目录（账号数 `6`，`26199` bytes）；未启用 CDP；未读取/打印/提交邮箱、姓名、头像、Cookie 或 UUID。
- **执行命令**：`0.3.0-probe-creative/muse-multiple.exe --probe-account 1`（仅探测 1 号账号）
- **退出码与耗时**：`EXIT_CODE=0`（21s）
- **脱敏摘要（来自 `background-probe-report.json`）**：
  - `total`: `1`, `succeeded`: `1`, `ok`: `true`, `failure`: `null`
  - `session`: `confirmed`（`Muse /api/session 报告会话有效并已分配工作区。`）
  - `workspace`: `assigned`
  - `vm`: `unknown`
  - `profile`: `available`（`只读取到部分智能体资料；缺失字段保持原值。`）
  - `quota`: `available`（`quotaRemainingPercent: 100`，`planLabel: "Muse 免费版"`，`extraLabel: "31B"`）
  - `pageHealth`: `null`（无拦截/错误）
  - `videoCooldown`: `null`
  - `identityHook`: `true`
  - 探测后默认 `accounts.json` 账号数核对：仍为 `6`。

## 4. 尚未验收项（不得宣称已通过）

- 其余真实 Muse 账号（`#2`–`#6`）尚未按轮换规则探测；真实 A/B 账号切换、重启恢复、会话过期重登仍待实测。
- 真实 Muse 视频/图片生成、多参考素材上传、冷却自动换号与原任务只读恢复尚未实测。
- 真实代理出口、`.musecred` 跨设备物理迁移、MSI 安装升级与代码签名尚未验收。
- 后台常驻调度（进程退出后执行）与外部供应商/A2A 按用户决定不在本次范围。
