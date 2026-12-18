# Windows 文件传输验证

本报告记录 PR5 阶段的合成文件传输，不是最新 Release 安装验收，也不是跨设备工作数据包测试。后者的证据另见[当前验证矩阵](../../../specs/verifications/e16-local-completion.md)。下方哈希属于当时的文件和 Debug 二进制，本次文档更新未重跑探针。

## 已验证：本地站点上传

在 Windows 上使用普通有界面的 Edge 和 PR5 调试构建创建的 Tauri 账号标签页，分别点击同一个回环 HTTP 站点的文件控件。Playwright 接收 `filechooser` 事件后，两次选择磁盘上同一个 `synthetic-pixel.png`；由网页按 `multipart/form-data` 提交，不模拟上传响应。下表是服务端解析文件字段后返回的结果。

| 客户端 | 文件名 | MIME | 字节数 | SHA-256 |
| --- | --- | --- | ---: | --- |
| Edge 157.0.4341.60 | `synthetic-pixel.png` | `image/png` | 68 | `5e3d382db4dd83d59aa5742793ad6b7903409e865c83bcbc54835049f043bc15` |
| WebView2 144.0.3719.104 | `synthetic-pixel.png` | `image/png` | 68 | `5e3d382db4dd83d59aa5742793ad6b7903409e865c83bcbc54835049f043bc15` |

两份回执的所有字段均与源文件相符。账号元数据、WebView2 用户资料、Edge 用户资料和源文件均为用后删除的临时数据。此探针只使用一个合成账号，不验证账号间隔离，也不覆盖手动操作系统文件对话框、拖放、粘贴或大文件分片。

## 已验证：原生标签下载

在工作台设置页把“网页下载位置”从“系统下载文件夹”改为“系统文档文件夹”并保存，核对 Rust 快照后，在同一原生账号标签依次两次点击同一附件链接。服务器收到了两次 GET，每次返回带 `Content-Disposition: attachment` 的相同 PNG。未使用 Playwright 的 `download.saveAs()` 或改写 CDP 下载行为。

工作台为该账号分别报告两个不同 ID 的 `download_saved`。第二次完成后，`<MUSE_MULTIPLE_M0_DATA_DIR>/fixture-documents/` 中只有 `synthetic-pixel.png` 和 `synthetic-pixel (1).png`，第一份仍在，没有覆盖或留下临时文件。重新读取两份文件，各 68 字节，均与响应体逐字节相同，SHA-256 均为 `5e3d382db4dd83d59aa5742793ad6b7903409e865c83bcbc54835049f043bc15`。临时备用目录为空，未使用真实系统下载或文档文件夹。实测调试二进制 SHA-256：`7b9e282e1e6791c926b8019b6533c0a7a84b0dbc9db026841171db18803879e5`。

## 在独立测试资料中复现（非日常启动）

Windows、已安装的 Edge 与 WebView2 Runtime、项目的 Node/Rust 依赖；端口 `127.0.0.1:1420` 必须空闲。在 `app/` 下运行：

```powershell
npm run build
cargo build --manifest-path src-tauri/Cargo.toml --locked --bin muse-multiple
node tests/e2e/file-transfer-probe.cjs .\src-tauri\target\debug\muse-multiple.exe
```

如配置了 `CARGO_TARGET_DIR`，请传入其 `debug/muse-multiple.exe` 的实际路径。不要使用发行构建；发行版不接受测试资料根。探针从本次创建的资料目录读取动态 CDP 端口，并在操作前核对账号 ID，不连接已有浏览器。

## 尚未验证

- **发行版系统目录**：为避免写入真实用户目录，未测试系统已知文件夹重定向、权限或发行版安装后的实际落点。
- **真实 Muse**：没有访问真实站点、登录或上传。需由用户在普通 Edge 和工作台中分别完成官方登录和必要验证，进入同一有上传权限的工作区，选择相同的非敏感文件。应分别检查附件是否出现在目标条目且重新打开后仍可用，不能以出现文件框或进度条作为服务端成功证据。另需实际点击有下载权限的文件，将保存结果与服务端原文件作完整字节比较；若产品转码或导出，需改与同一导出响应比较。不要提供认证值、验证码或含签名的 URL。
