# Muse-multiple 桌面工作台

Windows 优先的 Muse 多账号工作台。使用 Rust、Tauri 2.11.5、TypeScript 和 Vite；所有依赖以锁文件固定。普通登录在对应账号的 Muse 页面中完成，工作台不收集密码或验证码。不同账号使用稳定 UUID 对应独立 WebView2 资料目录。

## 开发启动

需要 Rust MSVC 工具链、VS Build Tools、Windows SDK、WebView2 Runtime 和 Node/npm。

```powershell
npm --prefix app ci
npm --prefix app run dev
```

然后在另一个终端启动桌面壳：

```powershell
Set-Location app/src-tauri
cargo run --locked
```

开发版必须保持 Vite 在 `127.0.0.1:1420` 运行。若此端口不可达，窗口会显示本地连接错误。Debug 构建可能同时显示控制台窗口。

冷启动进入首页，不自动打开所有账号页面。点击账号时，首次启动该账号的 Muse 页面；之后使用该账号的原生页面和标签。账号名称仅用于本机辨认；改名或备注不改变 UUID/profile 路径。

## Windows 安装包

本项目只生成 Windows MSI 安装包。构建需在 Windows 上使用已配置 Rust/Cargo 工具链：

```powershell
npm --prefix app ci
Push-Location app
npm run tauri -- build --bundles msi
Pop-Location
```

生成的 MSI 位置与构建成功与否以命令输出为准。MSI 已能构建；实际安装和启动仍须验收。

## 当前功能

- 创建本地账号档案；支持改名、备注、名称/备注搜索。
- 每账号独立原生网页标签；新建、单个关闭、关闭该账号全部标签、地址导航、后退/前进、刷新与停止。
- 仪表盘与独立诊断控制台；诊断不记录网页输入、凭据或聊天内容。
- 本机偏好保存：主题、界面/网页缩放、关闭行为、后台自动休眠、账号网页 HTTP CONNECT / HTTPS（TLS）/ SOCKS5 代理，以及启动和手动检查 GitHub 正式版更新。
- 在主机栏可粘贴完整的 `https://proxy.example:443` 等端点，地址中的协议和端口优先；不支持 URL 内嵌账号密码。HTTPS 指到代理本身的 TLS 连接。
- 代理仅用于新建账号 WebView2 环境；保存后须退出并重启工作台，不重建或关闭现有标签，不修改系统代理，不保存代理凭据。更新检查仅比较固定 GitHub Releases API 的版本号；未配置 MSI 更新签名，不自动下载或安装，发布页需用户手动查看。
- 固定 GitHub/使用文档/发布页链接由本地壳通过 Windows 固定系统 URL 处理器打开，不接受远程网页提供的任意 URL；进程启动成功不代表浏览器导航已完成。

关闭行为默认退出；选择托盘后隐藏主窗，可从托盘恢复或退出。若托盘初始化失败，本次运行回退为关闭退出并记录诊断。托盘点击/恢复仍需在目标 Windows 桌面环境验收。

自动休眠默认15分钟：仅回收后台且没有打开标签的账号；有网页、空白页、来源关联标签或加载中内容时均保留。暂不推断页面是否有草稿、生成或上传任务，不自动回收非空网页。手动休眠需先在其他账号页面，确认后关闭该后台账号全部标签。休眠不删除浏览资料。


账号删除按单个 UUID 执行：先关闭其标签，再暂存并清理该 profile；元数据保存失败时恢复暂存目录。文件占用导致清理失败时保留待清理资料，在设置页可按提交后的账号元数据重试，后续启动也会重试。请勿手动删除 WebView2 资料目录。

用户已报告在 Muse 原页输入邮箱和验证码后看到登录成功；该报告记为单账号登录的人工观察，不代表代理读取或验证了网页内容。A/B 独立登录、A→B→A、账号视图重建/应用重启后的恢复、失效会话重新认证仍需分项验收。网页显示、标题、HTTP 页面就绪或凭据存在均不能替代实际登录状态。

第三方应用授权与普通登录是两条流程。授权弹窗如果实际由来源网页打开，才由来源账号原生窗口接管；弹窗关闭或页面就绪都不代表授权成功，最终结果以 Muse 原页面为准。真实第三方服务仍待用户验收。

## 创意台

展开左侧「对话 / 账号」列表下方的「创意台」，选择「图片工作台」或「视频工作台」。右侧显示所选工作区；点击账号即可回到原来的对话标签。

1. 在左侧「添加 Muse 账号」，在账号页完成登录。创意台的账号池来自工作台本地账号列表，无需另配服务、API Key 或手动选择账号。
2. 在图片或视频工作台填写提示词、选择比例。可附一张本机 PNG、JPEG 或 WebP（最多 8 MiB）作为参考图或首帧。
3. 点击生成时，程序随机分配一个未在执行创意任务的账号，在该账号独立的生成页面提交；不会在左侧现有聊天中发送提示词。账号未登录、会话过期、服务拒绝或未取得成品时，不会自动换号重复提交。
4. 在原工作台查看任务、预览图片或播放视频，并保存成品。切换页面不会取消任务。每账号同时处理一项，全台最多同时两项；本次运行缓存六项任务，较早的已结束结果会被清理，请及时保存。单个成品上限为 32 MiB。

网页附件与创意台成品共用「设置 → 下载位置」。默认是系统下载目录，也可选系统文档目录，或选「保存时选择其他文件夹…」并在保存设置时指定本地文件夹。网页附件同名时自动编号。文件传输对照与真实 Muse 验收边界见[验证记录](tests/e2e/file-transfer-evidence.md)。

## 合成站点与统一验证

> 本轮更新、代理与账号菜单变更验证结果另行记录；此处 M1–M6 历史基线为 typecheck、lint、前端55项、HTTP8项、连接器4项、前端build通过；cargo fmt、Clippy、cargo test（31项），MSI-only bundle成功。MSI安装启动与真实Muse账号验证未声称完成。
```powershell
npm --prefix app run typecheck
npm --prefix app run lint
npm --prefix app run test
npm --prefix app run test:coverage
# 覆盖率门槛：语句和分支均为 80%。
npm --prefix app run test:sites
npm --prefix app run test:connectors
npm --prefix app run build
Push-Location app/src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked -j 1
cargo build --locked -j 1
Pop-Location
```

本地 HTTP 合成站点通过 `npm --prefix app run test:sites:start` 启动，父站为 `http://127.0.0.1:4317/parent`，第二来源为 `http://127.0.0.1:4318/popup`。Edge 交互测试是合成测试，不证明 WebView2 原生行为或真实 Muse 授权。

专用 `tests/e2e/native-probe.cjs` 会创建合成 A/B 账号、写入合成存储并关闭标签，只能连接新建的 scratch profile 与明确启用的专用 Debug/CDP 进程；绝不连接真实日常 profile。

## 已知限制

- Windows 是首发验证平台；macOS/Linux 尚未验证。
- 窗口托盘、关闭策略、休眠、删除恢复及固定外链的实际桌面行为需在统一验收中验证。
- Debug/Release 编译与 MSI 生成曾通过；本轮改动的 MSI 需重新构建。真实安装启动、真实 Muse 双账号隔离、重启恢复、注销/删除影响及第三方授权仍需用户手动验收。
- 四个 Windows 同窗连接器依赖的固定版本本地 Cargo 补丁、许可证、来源哈希和回滚方式见 [vendor 维护说明](src-tauri/vendor/README.md)。
