# `v0.7.0` 全量验证与发布报告

- **日期**：`2026-12-29`
- **目标版本**：`v0.7.0`（整合 `v0.6.0` P1 三项功能 + **Muse-multiple 2.0 三栏桌面工作台 UI 全面重构**）
- **开发分支**：`feat/v060-slim-rail-health-history`（基于 `main@99ef5b4` / `v0.5.0` PR #15）
- **源码边界**：Zero Rust IPC breaking changes；未改动参考项目、`%APPDATA%` 真实浏览资料或未跟踪目录（`.omx/`、`.pi/`）。

## 一、本版本范围

1. **`v0.6.0` P1（`5842ea2`）**：
   - **P1-1 极简侧栏折叠模式（Slim Rail）与头像额度环**：`64px` 窄轨头像条、圆形 SVG 额度环与五态健康点、折叠偏好本地持久化与 `NativeLayout.schedule()` 实时重算。
   - **P1-2 仪表盘「一键账号体检」+ 代理测速与环境变量诊断**：聚合会话失效/超时、资料缺失、视频冷却、页面异常、同代理冲突、代理握手测速（区分握手成功/超时/`407`）与 `HTTP_PROXY`/`:80` 边界提醒。
   - **P1-3 群聊历史迁入 Rust 本机持久化 + 搜索/导出 + 工作数据迁移**：按 `groupId` 分片原子存储（最多 2,000 条）、首次无损迁移 `localStorage`、搜索/成员筛选/高亮与 Markdown 导出；工作数据迁移新增默认关闭的「群聊文本记录」可选项。
2. **Muse-multiple 2.0 三栏桌面工作台 UI 重构（`e5b972f` → `4fa9d8d`）**：
   - 移除旧版顶部横栏，重构为固定 `68px` 左侧 **App Dock** + `256px`/`64px` 独立**账号与群聊栏** + 右侧**全高圆角悬浮主画布**。
   - 完整落地 **浅色 D（Arc 柔雾悬浮 + 钴蓝渐变）** 与 **深曜 B（Obsidian 分层暗色 + 靛青/青蓝发光）**，Dock 底部快捷日夜切换与设置页 3 张可视化主题预览卡双向同步。
   - 控件与布局全面重设计：触感渐变主按钮、macOS 动效 `.ui-switch` 拨动开关、`2×3` 对称比例芯片网格、时长/策略胶囊、Bento 非对称首页、驾驶舱仪表盘、双栏创意工坊、画廊式素材库、无缝账号整理、Master-Detail 双栏代理池 / 定时队列 / 协作组、macOS 双栏设置页与毛玻璃吸底保存栏。
3. **本轮收尾修复**：
   - `.card-group-chip` 补充 `white-space: nowrap` 避免仪表盘窄列折行。
   - 更新原生探针选择器以匹配新三栏壳层：`native-probe.cjs` 两处 `[data-action="select-account"]`、`native-group-room-probe.cjs` `.roster-header` 校验与 `.browser-view` 显式等待 `visible`。
   - 版本号同步升级至 `0.7.0`（`app/package.json`、`app/package-lock.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml`、`app/src-tauri/Cargo.lock`）。

## 二、全量自动化门禁结果

| 检查项 | 命令 / 工具 | 结果 |
| --- | --- | --- |
| Rust 格式 | `cargo fmt --check` | **PASS** |
| Rust Clippy | `cargo clippy --locked --all-targets -- -D warnings` | **PASS** |
| Rust 单元/集成测试 | `cargo test --locked -j 1` | **148/148 PASS**（0 失败，0 忽略） |
| 前端类型 / Lint | `npm --prefix app run typecheck && lint` | **0 错误** |
| Vitest 覆盖率 | `npm --prefix app run test:coverage` | **31/31 文件、429/429 用例 PASS**（Stmts `86.8%` / Branch `80.67%` / Funcs `88.08%` / Lines `92.27%`，门槛各 `80%`） |
| 站点脚本测试 | `npm --prefix app run test:sites` | **99/99 PASS** |
| 连接器 E2E | `npm --prefix app run test:connectors` | **4/4 PASS** |
| Edge UI E2E | `studio-composer` / `settings-menu` / `ui-theme` / `ui-routes` | **12/12 PASS** |
| 前端生产构建 | `npm --prefix app run build` | **PASS**（`index-DPTR-IEV.css 99.78 kB`、`index-CMwKnMQ3.js 330.62 kB`） |
| 视觉截图审核（v2.0） | 10 视图 `1280×800` 合成数据截图 | **10/10 零溢出、零 `pageerror`** |

## 三、Windows 原生 WebView2 隔离探针（全新 scratch 档案 + CDP `9224`）

| 探针脚本 | 结果 | 关键覆盖与备注 |
| --- | --- | --- |
| `app/tests/e2e/native-probe.cjs` | **23/23 PASS** | A/B Cookie/localStorage/IndexedDB 隔离、嵌套 OAuth 弹窗、远程管理拒绝、控制台留存、休眠/唤醒/按 UUID 删除、组投递与 `401` 清除旧额度 |
| `app/tests/e2e/native-group-room-probe.cjs` | **8/8 PASS** | 新三栏 `.roster-header`、微信单流、`@全体` 并发并保留 `@` 前缀、安全卡/真实跨域 OAuth 弹窗右侧抽屉、切回 B 普通标签；内存 `baseline_shell_only` `280.2 MiB`、`wechat_group_2_offscreen_members` `766.9 MiB` |
| `app/tests/e2e/native-workdata-probe.cjs` | **5/5 PASS** | 签名配对指纹、导出脱敏、取消无写入、确认合并、防重放与配对撤销（`scope`: 单机双 scratch 档案顺序重启，`loginTransfer: not-implemented`） |

探针结束后已确认 `1420 / 4317 / 4318 / 9224` 全部释放，临时 scratch 档案目录已删除。

## 四、真实账号只读轮换脱敏 CLI 探测（零 UI、零 CDP、零 PII）

使用 `v0.7.0` 独立 Release 可执行文件在默认正式资料目录执行，未开启 Debug / CDP，未读取或输出邮箱、姓名、头像、Cookie 或 UUID：

| 命令 / 轮换账号 | 退出码 | 结果摘要（脱敏） |
| --- | --- | --- |
| `--probe-account 3` | `0` | `#3 session=confirmed workspace=assigned vm=unknown profile=available quota=available remaining=98 plan="Muse 免费版" extra="31B" identityHook=true ok=true`（较 `v0.3.0` 时 `profile=missing` 已恢复为 `available`） |
| `--verify-switch 4 5` | `1` | `stepA1 (#4)` 与 `stepB (#5)` 在 45s 冷加载窗口内返回 `page_not_ready`（均已发起 `/api/hatch/token`、`/api/consent/status`、`/api/auth/save-account`，显示重启前缓存额度 `99%` / `100%`）；`stepA2 (#4)` 热加载通过：`session=confirmed workspace=assigned profile=available quota=available remaining=99 extra="31B" identityHook=true ok=true` |
| `--verify-switch 1 6` | `1` | `stepB (#6)` 通过：`session=confirmed workspace=assigned profile=available quota=available remaining=100 extra="4B" identityHook=true ok=true`；`stepA1 (#1)` `session=error`、`stepA2 (#1)` 实测返回 **`reauthRequired`（401）**，自动清除旧额度为 `unknown` 并保留原资料未修改，且未影响 `#6`（提示用户后续在 `#1` 原页手动重新登录） |

## 五、仍需人工/外部环境验收的边界

- **`#1` 真实会话重新登录**：`--verify-switch 1 6` 发现 `#1` 已自然过期（`401`）；请在 Release 工作台打开 `#1` 原页手动完成验证码 / 两步验证重登验收。
- **历史视频只读恢复**：因网页端 `[data-hatch-video-wrapper]` 惰性占位，在零点击只读红线下维持 fail-closed，不自动点击或重发。
- **真实代理出口与 `407` 认证中继**：尚未连接真实外部付费代理出口验收。
- **物理双设备迁移**：`.musecred` 与签名工作数据仅完成单机双 scratch 档案验收，未在物理双设备验收；不实现完整 Profile/Cookie 静默同步。
- **代码签名与实机安装升级**：交付产物为 `NotSigned`，未在系统上执行 MSI / NSIS 覆盖安装升级测试；安装包仅完成 Windows Installer COM 只读校验与 SHA-256 核对。

## 六、正式发布与安装包校验（`v0.7.0`）

- **合并提交**：`main@472f18752af1874c3345d0bb1a791f3a481d6069`（PR #16）
- **标签与 Release**：`https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.7.0`
- **版本说明**：`v0.6.0` 未单独发版，已与 Muse-multiple 2.0 UI 重构一并交付为 `v0.7.0`；`v0.5.0` 独立安装包发布于 `https://github.com/jiajiayaofacai/Muse-multiple/releases/tag/v0.5.0`。
- **MSI Windows Installer COM 只读核验**：`Template=x64;0`、`ProductName=Muse-multiple`、`ProductVersion=0.7.0`、`File=muse-multiple.exe (15236608 B)`、`Media=#app.cab`。

| 文件 | 类型 | 大小（字节） | 签名状态 | SHA-256 |
| --- | --- | ---: | --- | --- |
| `muse-multiple.exe` | 独立便携版 EXE | `15,236,608` | `NotSigned` | `46D4D87B98ADBA818FFABF1363BD53B2D9780C2B4A54392C58E93A8C9B1F90C6` |
| `Muse-multiple_0.7.0_x64-setup.exe` | NSIS 安装版 EXE | `3,831,383` | `NotSigned` | `81699CBEB6CB37A52E5AAA357A67DDF141D1F49932A685D5ED85A9F038D3E1C0` |
| `Muse-multiple_0.7.0_x64_en-US.msi` | Windows Installer MSI | `5,431,296` | `NotSigned` | `CD0B46A068711B304101FDC60A53D204CE2C139BFA5C09C0A3B9B2F7A90A25EB` |
| `SHA256SUMS.txt` | 校验清单 | `287` | — | `231B5CBDC436D891DD49AA9EA796004BB2D66ABEF3E98BB9A581FAD1EC20848D` |
