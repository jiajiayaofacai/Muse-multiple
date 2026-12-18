---
type: security-review
context: origin/main..HEAD quota fallback, probe lifecycle and settings validation
base: de667727b5f11da203e7de2027981f0a217097a6
head: a58ac88
---

# 定向安全审查

日期：2026-12-18。范围是本分支相对 `origin/main` 的额度探测、账号探测生命周期、设置代理解析和相关测试。不是对全部历史代码或真实 Muse 认证流程的全面审计。

## 结论

**PASS：在本次定向审查范围内，未发现置信度达到 8/10 的未处理 HIGH 安全问题。** 本轮未新增凭据、Cookie、token、Profile 导出、聊天内容读取、远程命令入口或依赖。

## 检查结果

- **同源与认证边界：通过。** `account-probe.js` 限制 `https://muse.ai`，请求使用 `same-origin` 并禁止重定向；RSC 资源路径和回执字段经过既有白名单校验。
- **迟到回执与账号归属：通过。** 原生确认 `reauthRequired` 时移除该账号的 pending quota nonce；迟到额度回执不能恢复失效额度，也不影响其他账号的在途探测。
- **异常与迟到交互：通过。** 设置面板同步/异步异常归一为无结果，既有 same-origin fallback 仍会运行；等待返回后及清理前检查 `sent`。回执发出后不会再点击迟到面板控件或关闭面板。若 fallback 先返回，已打开的面板可能保留；本轮未扩大为 UI 所有权/取消协议改造。
- **代理输入：通过。** 代理解析拒绝凭据和不支持的 URL 部分；启用代理但主机/端口为空时拒绝保存，Rust 端仍执行参数校验。测试使用 `proxy-fixture.example.test` 保留域名，不连接外部服务商。
- **敏感数据暴露：通过。** 回执仅传状态、余量和固定安全文案；本轮未读取或探测真实 Muse 账号，不把 Cookie、token、密码、验证码或聊天写入日志/文档。
- **供应链与代码注入：通过。** 本轮未新增依赖；未新增 `eval`、shell 拼接或不受限 URL 入口。此结论限于上述定向差异范围。

## 验证证据

- 前端 typecheck、lint、23 个 Vitest 文件共 344 项（语句 88.61%、分支 83.51%）通过；站点 76 项、连接器 4 项通过。
- 完整 12 项生产 Edge 门禁为较早轮次证据；最后的设置菜单与 studio Edge 用例各重跑 1 项并通过。
- `cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings` 及 `cargo test --locked -j 1` 通过，125 个 Rust 测试通过。
- Tauri CLI 构建的未签名 0.2.0 候选 SHA-256 为 `5164D9A26F5E9569D123C7A0F7C22DC94D060595EB5DE97BEC9A0534DFDD26F2`；scratch 资料进程存活 13 秒，1420/9224 无监听。桌面 UI 驱动不可用，未声称窗口级检查。

## 未覆盖与处置

- 合成测试不证明线上 Muse 页面结构、真实回执、额度可用性或登录会话有效性；真实 Muse 额度、A/B 隔离和重启恢复仍未验收。
- 本候选未签名、未捆绑；MSI 安装/升级及 GitHub Release 未执行。
- 本文是额度探测、代理设置及相关差异的定向自审，不替代全仓库安全审计或独立真实账号验收。详细回归与产物证据见[0.2.0 验证记录](../verifications/quota-refresh-v020.md)。
