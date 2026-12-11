---
type: code-audit
context: e16 local capability subset, self-review followed by one independent readonly review; full objective is not complete
---
# e16 · 提交前自检

## 检查结果

| 项目 | 结论与实际证据 |
| --- | --- |
| ✓ 正确性 | typecheck/lint/build、266 Vitest（87.27% statements / 80.50% branches，原阈值各 80%）、46 站点、4 connector、2 Edge；Rust fmt/Clippy/98 tests/Debug build 均通过 |
| ✓ 归属与权限 | 新空 scratch 原生 23 项通过；A/B 存储隔离、来源子窗口、远程管理拒绝、未知/草稿/附件/pin 休眠保护、逐成员投递取消/导航/重放保护；不作为真实 Muse 登录证据 |
| ✓ 工作数据迁移 | 当前代码的同机双空档案原生 5 项通过；实际 UI 取消/确认、明确账号映射、收藏/协作组/组织落盘、重启设备身份、篡改拒绝、commit 防重放及单设备撤销。未打开账号网页、不读取用户真实 Profile |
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

- ✓ UI 回归：`node --test tests/e2e/ui-theme.test.cjs`（本机 Edge、合成 DOM）；检查 9 个页面表面、亮暗主题、body 级迁移确认框及 390px 窄屏；不访问 Muse，不代替原生窗口/截图验收。

`verify:` 从 `app` 运行 package.json 中 typecheck、lint、test:coverage、test:sites、test:connectors、build；从 `app/src-tauri` 运行 cargo fmt --check、cargo clippy --offline --locked --all-targets -- -D warnings、cargo test --offline --locked。原生探针需独立 scratch / Vite / 双源夹具，见 [能力矩阵](e16-local-completion.md)。
