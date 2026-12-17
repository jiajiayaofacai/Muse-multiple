---
type: bug
context: Windows 独立 EXE 在没有 Vite 的机器上必须显示工作台
bug_id: BUG-2026-12-17T220543
status: reproduced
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
