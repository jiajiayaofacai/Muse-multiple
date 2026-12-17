---
type: bug
context: Windows 独立 EXE 在没有 Vite 的机器上必须显示工作台
bug_id: BUG-2026-12-17T220543
status: fixed
severity: high
scope: release-shell
---

# 独立程序显示「127.0.0.1 拒绝连接」

## 复现与根因

用户启动 `f436a3c` 目录中的 EXE，1420 没有监听，窗口有响应但显示连接错误。此前仅核对进程和窗口标题的成功结论作废。无需改代理、重置账号或启动开发服务器。

`cargo build --release` 选中了优化配置，却没有启用 Tauri 的 `custom-protocol`。在本项目锁定的 Tauri 2.11.5 中，`build.rs` 据此选择 `dev`，`src/manager/mod.rs` 在开发模式下优先用 `devUrl`（`http://127.0.0.1:1420`）。即使 `dist` 已生成，也不表示 EXE 会加载它。`--probe-all` 不加载工作台前端，不能替代启动验收。

## 回归检查

在 `app/` 下将 `$exe` 设为待验程序的完整路径，保留本次构建生成的 `dist`。以下预检仅适用当前 Vite 和 Tauri 产物格式，不启动程序。缺失入口文件名时停止交付并核对构建，命中也不代表页面已经运行。

```powershell
$entry = @(Get-ChildItem -LiteralPath .\dist\assets -Filter 'index-*.js' -File -ErrorAction Stop)
if ($entry.Count -ne 1) { throw '无法唯一确定前端入口' }
$binary = [IO.File]::ReadAllBytes((Get-Item -LiteralPath $exe -ErrorAction Stop).FullName)
if (-not [Text.Encoding]::ASCII.GetString($binary).Contains($entry[0].Name)) {
    throw '独立程序缺少本轮前端入口文件名'
}
```

1. 拒绝旧实例复用：启动前确认无其他实例，1420、9224 均未监听。正常启动候选 EXE，不带探测参数，核对实际进程路径、启动时间和文件哈希。
2. 按进程、窗口类 `Tauri Window` 和标题 `Muse-multiple` 选择窗口；不要把 `Tao Thread Event Target` 或最小化窗口当成工作台。
3. 等界面就绪后连续观察至少 30 秒。窗口须可见且有响应，「添加 Muse 账号」「仪表盘」「控制台」均可见且启用，无连接错误，两端口保持关闭。检查命令结束后独立复查同一实例。只读检查，不点击账号。

verify: 在相同 `dist` 下对比旧包和生产包的预检结果，再执行上述无开发服务器的窗口验收。

## Resolution · 2026-12-17

本轮修正打包和交付方式，不改应用源码。干净提交 `9c9b6b8b968e6d45fb16b3eefcfc009c40e45502` 与 `f436a3c` 的 `app/` 内容相同。执行[独立 EXE 构建命令](../../app/README.md#windows-独立-exe无需-vite)，Tauri CLI 先完成 typecheck 和 Vite 生产构建，再生成内嵌前端的可执行文件。按 `Built application at:` 取出本次产物，旧包未覆盖。

| 产物（相对于 `app/src-tauri/target/release/`） | 字节 | SHA-256 | 入口预检 `index-B8i009gO.js` |
| --- | ---: | --- | --- |
| `f436a3c/muse-multiple.exe` | 12841472 | `A40B99BC8DD55E2353384E426A7F27336D176A243D780CD1350F6D55F5C63B8C` | 不通过，不再交付 |
| `9c9b6b8-production/muse-multiple.exe` | 13360128 | `267B2625983EE3E74C7580877A1DA13A9983F67CD6E431BD878B62DB38C588C8` | 通过 |

- 启动前无旧实例。最初取到内部事件窗口；还原真正的工作台后，首次采样未找到添加按钮。两次均不计入通过记录。界面就绪后，22:10:03 至 22:10:35（UTC+8）16 次采样跨 32.14 秒，三个按钮始终可见、启用，窗口响应正常，未见拒绝连接提示，1420 和 9224 均无监听。22:10:55 独立复查同一路径、哈希、进程和窗口通过。
- 同类排查：在 `9c9b6b8` 的 130 个自有源码、脚本、配置和文档文件中搜索 Cargo 优化构建及 Tauri 构建调用，`match_count=5`（4 处 Tauri 命令、1 处文字），未发现其他把 Cargo 优化输出当正式包的脚本。仓库无通用扫描脚本，使用 Git 文件清单与 PowerShell 检索。
- 本轮通过：typecheck、lint、Vitest 336（语句 88.47%、分支 82.84%）、站点 73、连接器 4、Edge 11、fmt、Clippy、Rust 125。未重跑专用 Debug WebView2、真实账号探测或 MSI 安装升级。启动验收不等于登录或资料验收。

verify: 下次交付时在 `app/` 运行 `npm.cmd run tauri -- build --no-bundle --ci -- --locked`，退出码为 0 后执行上方回归检查。
