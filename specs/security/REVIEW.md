---
type: security-review
context: origin/main..HEAD quota fallback, probe lifecycle and settings validation
base: de667727b5f11da203e7de2027981f0a217097a6
head: 7fe080c
---

# 定向安全审查

日期：2026-12-18。范围是本分支相对 `origin/main` 的额度探测、账号探测生命周期、设置代理解析和相关测试夹具。不是对全部历史代码或真实 Muse 认证流程的全面审计。

## 结论

**PASS：未发现置信度达到 8/10 的未处理 HIGH 安全问题。** 本次审查没有新增凭据、Cookie、token、Profile 导出、聊天内容读取、远程命令入口或依赖。

## 检查结果

- **同源与认证边界：通过。** `account-probe.js` 仍限制 `https://muse.ai`，请求使用 `same-origin`、禁止重定向；RSC 资源路径和回执字段仍经过既有白名单校验。
- **迟到回执与账号归属：通过。** 会话确认 `reauthRequired` 时移除该账号的 pending quota nonce；迟到额度回执不能恢复已失效额度。回归测试覆盖该交错顺序。
- **代理输入：通过。** 完整代理地址拒绝用户名、密码、路径、查询参数和片段；启用代理但主机/端口为空时前端拒绝保存，Rust 端仍二次校验。测试使用 `example.test` 保留域名，不连接外部服务商。
- **敏感数据暴露：通过。** 回执只传状态、余量和固定安全文案；日志与验证文档不含真实账号凭据、Cookie、token、聊天或开发者工具输出。
- **供应链与代码注入：通过。** 本轮未新增依赖；未新增 `eval`、shell 拼接或不受限 URL 入口。`git diff` 的敏感模式扫描未发现可提交的密钥材料。

## 证据

- 前端 typecheck、lint、23 个 Vitest 文件共 344 项（语句 88.61%、分支 83.51%）、74 个站点测试、4 个连接器测试通过。
- 生产 Edge 设置页和 studio 回归各 1 项通过。
- `cargo fmt --check`, Clippy and `cargo test --locked -j 1` all passed with the isolated scratch target; 125 Rust tests passed. The shared Cargo target had transient Windows DLL-lock/dependency-cache failures and was not used for the accepted result.
- 真实 Muse 账号未打开或探测；合成测试不证明线上页面结构、真实回执或登录会话有效性。

## 未覆盖与处置

- 面板探测在后备读取启动后仍可能自然结束，但请求由既有页面截止和 `sent` 守卫限制；本轮未扩大为 UI 取消协议改造。
- 真实 Muse 的额度刷新、A/B 切换、退出重认证和应用重启恢复仍需用户在 Release 中手动验收，不得以本报告替代。
