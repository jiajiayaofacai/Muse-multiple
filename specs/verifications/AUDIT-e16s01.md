---
type: code-audit
context: e16 local capability subset, self-review followed by one independent readonly review; full objective is not complete
---
# e16 · 提交前自检

## 历史本机子集检查（111ffef 周期）

下表保留该轮审查与验证，不代表最新 UI/队列修复后重跑 Rust 或原生测试。最新产品基线为 `702c4da`，见下方补充和[完整能力记录](e16-local-completion.md)。

| 项目 | 结论与实际证据 |
| --- | --- |
| ✓ 正确性 | typecheck/lint/build、266 Vitest（87.27% statements / 80.50% branches，原阈值各 80%）、46 站点、4 connector、2 Edge；Rust fmt/Clippy/98 tests/Debug build 均通过 |
| ✓ 归属与权限 | 新空 scratch 原生 23 项通过；A/B 存储隔离、来源子窗口、远程管理拒绝、未知/草稿/附件/pin 休眠保护、逐成员投递取消/导航/重放保护；不作为真实 Muse 登录证据 |
| ✓ 工作数据迁移 | 111ffef 周期同机双空档案原生 5 项通过；UI 取消/确认、账号映射、收藏/协作组/组织落盘、重启身份、篡改拒绝、防重放及撤销。未读取真实 Profile，不是物理双设备验收 |
| ✓ 范围与清理 | 旧 Cookie-only 草稿、命令/权限/类型和未接线的 TS 加密试验已移除；正式加密/签名在 Rust。未改参考项目、旧安装包、用户资料或主工作区已有源码 |
| ✓ 依赖 | 仅新增固定 ring 0.17.14 / zeroize 1.8.2，及其锁定依赖。OSV querybatch 对 ring 0.17.14、zeroize 1.8.2、untrusted 0.9.0 返回空公告列表；这是版本公告查询，不是全依赖/全库漏洞扫描 |
| ✓ 敏感信息 | 83 个候选本轮文件检查：浏览资料/数据库/日志/构建产物等路径 0 命中；常见 API token、私钥头、长 Bearer 字面量 0 命中；未把真实凭据放入夹具。四个参考目录继续被 gitignore 命中。提交后再次核对暂存清单 |
| ✓ 性能与容量 | 0/2/5/10 合成 WebView2 资源测量与双空白预热容量/保护/同账号复用通过；不宣称真实 Muse 渲染或长期资源目标通过。迁移在 blocking pool 做加密和 I/O，大小受限 |
| ✓ 一次独立审查 | 仅一轮只读审查。两项 P2 均有旧实现红灯和修复绿灯：原生命令在创建前明确 creative_busy 才延后并保留原授权；其他错误仍 unknown 不重发。迁移导出按 UTF-8 JSON/Base64 后预算检查，超限在原生调用前给固定提示 |
| ✓ 文档 | README、执行计划、状态、任务记录及能力矩阵区分源码实现、合成证据和真实待验收项，保留原未完成目标 |
| 未覆盖 | 无 gitleaks/全库 SAST 工具运行证据；常见模式检查不等于零秘密保证。设备密钥包装不承诺全部 JS/ring 内存可擦除，用户自填工作数据仍可能敏感 |
| 未完成 | 完整登录资料迁移没有实现；真实 Muse、物理双设备及 MSI 安装升级未验收。运行期队列没有退出后执行，不安装 Windows 服务。story 与整个目标不标完成 |

## 审查范围与例外

按近期改动频次先核对 workspace、browser registry/views/actions，再核对高风险新模块；桥接、命令注册、ACL 和锁文件已逐项查看。项目无 CONVENTIONS.md；沿用 AGENTS.md 和既有风格。通用“每函数 20 行/每文件 300 行”建议没有作为本项目硬门槛，为此进行跨模块重构会超出本轮需求，未改无关既有模块。

没有以“测试绿了”跳过真实验收或把 Cookie-only 重新命名为完整迁移。敏感操作仍需要来源/目标明确确认；验证码、两步验证与第三方安全挑战保持手动。

## UI 与队列后续检查（7295472 / 702c4da）

- UI/队列/登录迁移曾并行只读盘点。UI 审查首轮因无 Git 工具未读取差异，随后提供 diff 文本后继续；不把首次结束或只读报告记为代码交付。产品修复由主代理完成。
- 五个实际生产路由场景先失败后通过：导航对比度、素材库滚动区、暗色账号字段、迁移取消按钮悬停、实际主按钮。九模块静态主题检查另行保留；非整站无障碍或原生视觉认证。
- 队列模拟十分钟晚到，旧实现提交；修复后转 missed 并清除批准，取消不发送，再确认仅向原账号发送一次。定向 17 项通过，未知不重发。
- 最终前端 267 Vitest、87.26%/80.58%（原门槛各 80%）、46 站点、4 连接器、Edge 9 个具体场景（含父测试 10/10），lint/build（含 typecheck）通过。本次文档同步未重跑这些测试。
- UI 16 个候选文件、队列 4 个候选文件分别经路径、常见凭据模式与空白检查后提交；`702c4da` 普通推送与远端回读一致。无合并/发布；模式扫描不等于全库无秘密保证。
- 日常 Release 只验证窗口可用和 9224 未监听；来源提交未核对，未查看账号或验证码。退出后任务、完整登录迁移仍未实现，真实 Muse、物理双设备与 MSI 安装升级仍未验收。

`verify:` 从 `app` 运行 package.json 中 typecheck、lint、test:coverage、test:sites、test:connectors、build；从 `app/src-tauri` 运行 cargo fmt --check、cargo clippy --offline --locked --all-targets -- -D warnings、cargo test --offline --locked。原生探针需独立 scratch / Vite / 双源夹具，见 [能力矩阵](e16-local-completion.md)。
