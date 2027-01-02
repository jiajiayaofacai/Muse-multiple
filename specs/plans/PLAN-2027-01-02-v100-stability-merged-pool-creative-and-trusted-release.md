# Muse-multiple `v1.0.0` 开发文档（傻瓜版 + 技术落地版）

> **版本目标**：从 `v0.9.0` 迈向 **`v1.0.0` 正式稳定里程碑**。
> **文档状态**：**已确认（全部 4 项决策已锁定为方案 A，当前按用户要求仅归档文档，暂不开发）**。
> **适用平台**：Windows 10 / 11 x64（Rust + Tauri 2.11.5 + TypeScript + Vite）。

---

## 1. 一页纸看懂 `v1.0.0` 要做什么

如果把 `Muse-multiple` 比作一辆多账号工作台“汽车”，`v0.9.0` 已经把导航、收件箱、群聊 3.0 和自动更新都装上了；**`v1.0.0` 的核心就是把这辆车做到：后台不断流、代理不漏 IP、多号像一个大号一样丝滑切换、做图做视频更聪明、发版更新更可信。**

### 四大方向总览

| 方向 | 优先级 | 一句话大白话 | 主要参考来源 |
| --- | --- | --- | --- |
| **方向一：深度防断连 + 代理防泄露 + 云浏览器兼容 + CLI 兜底** | **P0** | 切到后台也不卡死、走代理不漏真实 IP、接管云浏览器不转圈、命令行参数写错立刻提示 | `muse-switcher` (`#62`/`#65`)、`muse-launcher v1.8.1`、`ldjx7 v0.10.1` |
| **方向二：联合工作组（`×N`）与带草稿一键换号** | **P0** | 把多个小号打包成一个“虚拟大号”，没额度或视频冷却时一键切到最有余额的号，草稿还能顺手带过去 | `muse-launcher-windows v1.3`、`muse-switcher v1.9.13` |
| **方向三：8 MiB 多图预算 / 视频首尾帧 + 群聊防跳动与游标遥测** | **P1** | 一次发多张大图自动压缩不报错、多参考图不会下错原图、视频能填首帧+尾帧、群聊滚动不乱跳 | `muse2api v1.6.20`、`muse-switcher` (`#67`)、`MuseConnect v0.11.8` |
| **方向四：Ed25519 更新验签 + 一键脱敏诊断包 + 中英双语** | **P1** | 更新包支持数字签名防篡改、遇到问题一键导出不含隐私的排障包、支持中文/英文切换 | `MuseLink v0.8.0` |

### 升级后的界面变化（ASCII 示意图）

```text
+------------------------------------------------------------------------+
| [Dock] | [账号与群聊栏]          | [主画布]                             |
|        |                         |                                      |
|  首页  | ▾ 联合工作组            | 顶部提示条（仅受限时亮起）：         |
|  仪表  |   [⚡ 主力视频池 ×3 98%]| [视频冷却中 → 切可用视频号 · 账号B]  |
|  群聊  |     ├ 账号A (冷却中)    |                                      |
|  创意  |     ├ 账号B (98%)       | 视频工作台：                         |
|  收件箱|     └ 账号C (85%)       |   [ 首帧图片 ]  +  [ 尾帧图片 ]      |
|        |                         |   [已自动压缩：14.2 -> 6.8 / 8 MiB]  |
|  设置  | ▾ 对话                  |                                      |
|        |   账号D / 账号E         | 设置 -> 更新与维护：                 |
|  [中/E]|                         |   语言：[简体中文 / English]         |
|        |                         |   [导出脱敏诊断包]  [下载并验签更新] |
+------------------------------------------------------------------------+
```

### 我们坚守的 4 条安全与架构红线

1. **不做逆向私有协议（Noise-XX / 熄屏后台协议直连）**：只通过官方网页与隔离 WebView2 交互，避免上游一改版全崩。
2. **绝不混用 Cookie 或登录资料**：联合工作组只是“调度层折叠入口”，每个账号依然有独立 UUID 和独立浏览资料目录。
3. **自有 Rust 代码零 `unsafe`**：继续保持 `[lints.rust] unsafe_code = "forbid"`。
4. **零新增 Cargo 依赖**：Ed25519 验签直接复用项目已有的 `ring` crate。

---

## 2. 现状源码事实核查（不是猜测，已对照当前代码）

1. **`app/src-tauri/src/browser/logic.rs`**：`BACKGROUND_PROBE_ARGS` 已定义 `--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`，但目前只挂在后台隐藏探针视图上，**没有挂给普通/群聊账号视图**；`browser_args()` 目前也没有附加 WebRTC 防泄露参数。
2. **`app/src-tauri/src/browser/background.rs`**：真实的切换探针参数是 **`--verify-switch <A> <B>`**（不是 `--probe-switch 2,6`），而且遇到未知的 `--probe-*` / `--verify-*` 参数时，当前会静默启动 GUI 而不是报错退出码 `2`——这正是 `v0.9.0` 实测时 `--probe-switch 2,6` 像“卡住超时”的真实根因。
3. **`app/src-tauri/src/updater.rs`**：项目已经引入 `ring`，可直接复用 `ring::signature::ED25519` 做更新清单数字签名校验，不需要新增任何依赖。
4. **`app/src/features/media-preprocess.ts` & `creative-workbench.ts`**：目前只做了**单张图 7 MiB 预压缩**，视频工作台只有**首帧单槽位**，尚未实现多图合计 8 MiB 预算压缩与尾帧槽位。
5. **`app/src/shell/account-folders.ts`**：已经有侧栏文件夹元数据（`FOLDERS_STORAGE_KEY`），可以在不改动账号 UUID/Profile 目录的前提下新增「联合工作组（Merged Pool）」。

---

## 3. 方向一：WebView2 深度防断连 + 代理防泄露 + 云浏览器兼容 + CLI 兜底（P0）

### 1.1 后台不断流（禁用 WebView2 后台节流 + 前台恢复轻推）
- **痛点**：账号切到后台或群聊同时跑多个号时，Windows WebView2 会自动降频挂起后台页面的定时器，导致生成变慢、状态不刷新，切回来偶尔像“断线”。
- **改完什么效果**：默认情况下，非休眠账号切到后台也保持正常心跳，群聊回流更跟手；如果你的电脑内存/电量吃紧，可以在设置里打开「后台省电模式」恢复默认节流。切回窗口发现加载卡住时，提示条会温和提醒一键重连。
- **技术怎么做**：
  - `app/src-tauri/src/browser/model.rs`：新增 `Settings.background_power_save: bool`（默认 `false`，即默认防节流）。
  - `app/src-tauri/src/browser/logic.rs`：新增 `with_background_keep_active(base, keep_active)`，把现有的 `BACKGROUND_PROBE_ARGS` 复用给普通/群聊非休眠视图。
  - `app/src-tauri/src/browser/views.rs`：创建账号 WebView2 时接入 `with_background_keep_active`。
  - `app/src/shell/workspace.ts`：监听窗口 `focus` / `visibilitychange`，仅刷新当前页卡死态诊断条（不自动刷新网页、不破坏草稿）。
- **怎么算合格**：单测覆盖 `keep_active=true/false` 参数拼接；设置页开关持久化通过；`native-probe` 与 `native-group-room-probe` 全绿。

### 1.2 单号代理防真实 IP 泄露（禁 WebRTC）+ Windows TUN 冲突体检
- **痛点**：给账号绑了代理，但 WebRTC 可能绕过代理暴露真实 UDP IP；此外很多用户开了 Clash/Mihomo 的 TUN 模式又配了端口代理，容易冲突报错。
- **改完什么效果**：只要某账号或全局启用了代理，就强制关闭 WebRTC 非代理 UDP 直连；在仪表盘「一键体检」和代理池页面，如果检测到系统代理与常见 TUN 虚拟网卡并存，会用大白话提示“检测到可能存在 TUN 模式与端口代理冲突”。
- **技术怎么做**：
  - `app/src-tauri/src/browser/logic.rs`：当启用代理时追加 `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`。
  - `app/src-tauri/src/feature_store.rs`：扩展 `proxy_env_diagnostics`，增加只读检测 Windows 注册表 WinINet `ProxyEnable`/`ProxyServer` 与常见虚拟网卡名称提示（不修改用户任何网络设置）。
  - `app/src/features/account-audit.ts` & `proxy-pool-page.ts`：把检测结果渲染成温和的提示条。
- **怎么算合格**：Rust 单测验证启用/禁用代理时 WebRTC 参数严格匹配；无代理时不强加该参数。

### 1.3 云浏览器「接管浏览器」H.264 兼容补丁
- **痛点**：部分 Windows 显卡驱动在云浏览器「接管浏览器」时，H.264 硬解探测异常，画面一直卡在“连接中”。
- **改完什么效果**：设置页新增「云浏览器 H.264 兼容模式」开关（默认关闭）。遇到接管云浏览器卡死时打开并重启即可绕过异常硬解探测。
- **技术怎么做**：
  - `app/src-tauri/src/browser/model.rs` & `app/contracts/workspace.ts`：新增 `cloud_browser_h264_compat: bool`（默认 `false`）。
  - `app/src-tauri/src/browser/views.rs`：仅在开关打开且来源为 `https://muse.ai` 时注入轻量初始化脚本，拦截 `VideoDecoder.isConfigSupported` 对 `avc1.*` / `avc3.*` 返回 `{ supported: false, config }`。
- **怎么算合格**：单测验证开关关闭时不注入脚本；开关开启时仅对目标域生效。

### 1.4 CLI 探测参数严格校验与有界超时（根治 `v0.9.0` 误超时）
- **痛点**：写错 `--probe-switch 2,6`（实际应为 `--verify-switch 2 6`）会静默打开 GUI 窗口，让命令行一直等不到退出。
- **改完什么效果**：
  1. 兼容 `--probe-switch A,B` 写法（自动等价映射到 `--verify-switch A B`）；
  2. 任何不认识的 `--probe-*` / `--verify-*` 参数立刻打印中文用法说明并返回退出码 `2`，绝不弹出 GUI；
  3. 切换探测增加单步硬超时，保证永远有界退出。
- **技术怎么做**：`app/src-tauri/src/browser/background.rs` 中增强 `parse_mode()`，新增 `validate_unknown_probe_flag()` 并在 `lib.rs` 启动分支调用。
- **怎么算合格**：Rust 单测覆盖未知参数返回 `Err`（退出码 `2`）、`--probe-switch 2,6` 正确解析为 `ProbeTarget::Switch(2, 6)`；真实 Release 包再跑一次切换探测验证有界返回。

---

## 4. 方向二：联合工作组（Merged Pool `×N`）与带草稿一键换号（P0）

### 2.1 联合工作组（`×N` 折叠聚合入口）
- **痛点**：如果你有 3 个同用途账号，用“文件夹”只是把它们收进抽屉，每次还是得自己一个个点开看哪个还有额度。
- **改完什么效果**：可以把 2 个及以上账号打包成一个 **「联合工作组」**（侧栏显示 `主力视频池 ×3 · 98%`）。点它会自动挑“当前可用且额度最高”的那个账号打开；展开可以看到每个成员的实时状态、增删成员或随时解散（解散只移除组合关系，绝不删账号和登录态）。
- **技术怎么做**：
  - `app/contracts/workspace.ts`：新增 `MergedPoolDto { id, name, memberIds, strategy: 'highestQuota' | 'videoReady' }`。
  - `app/src-tauri/src/feature_store.rs`：新增持久化 `merged_pools`（沿用原子写入与 UUID 校验）。
  - `app/src/features/merged-pools.ts` & `app/src/shell/workspace.ts`：实现「选最优可用成员」纯函数（复用 `workspace-state.ts` 排序逻辑）、侧栏 `×N` 卡片渲染、创建/编辑/解散弹窗。
- **怎么算合格**：Vitest 覆盖建组、成员去重、冷却/掉线自动跳过、解散不删号；Rust 单测覆盖持久化与非法 UUID 拒绝。

### 2.2 视频受限亮「切可用视频号」+ 带草稿切号
- **痛点**：写了一大段提示词准备生成视频，点下去发现这个号冷却了；切到另一个号又要重新打字。
- **改完什么效果**：当前账号视频冷却或额度耗尽时，顶栏自动亮起 **「切可用视频号 · <账号名>」**。点击后会自动把未发送的草稿带到剪贴板（或按你的选择填进目标页输入框，绝不自动点发送）。
- **技术怎么做**：
  - `app/src/features/workspace-state.ts`：新增 `pickBestVideoAccount(snapshot, excludeId)`（排除冷却中与需重登账号）。
  - `app/src/shell/workspace.ts`：顶栏推荐按钮按当前账号状态动态显示「切可用视频号」或「切可用号」；切号前执行只读草稿提取（依据用户在第 8 节决策 2 的选择）。
- **怎么算合格**：单测覆盖冷却过滤、空候选隐藏按钮、无草稿不弹复制提示。

---

## 5. 方向三：8 MiB 多图预算 / 首尾帧 + 群聊防跳动与游标遥测（P1）

### 3.1 多图 8 MiB 总内联预算动态压缩
- **痛点**：现在只管“单张图不超过 7 MiB”，一次传 3 张 4 MiB 的图加起来 12 MiB，还是会被 Muse 网页端拒收。
- **改完什么效果**：一次选 2–4 张图时，如果总大小超过 8 MiB，工作台会自动按比例一起压进 8 MiB 以内，并在附件栏显示 `已自动压缩：12.0 MiB → 6.9 MiB / 8 MiB`。创意工作台和群聊发图共用这套逻辑。
- **技术怎么做**：在 `app/src/features/media-preprocess.ts` 新增 `preprocessImagesWithBudget(files, maxTotalBytes = 8 * 1024 * 1024)`，并在 `creative-controller.ts` 与 `group-room.ts` 调用。
- **怎么算合格**：单测覆盖总大小未超限不压缩、超限后按预算分摊压缩、单张损坏时安全回退。

### 3.2 多参考图结果抓取隔离防误抓原图
- **痛点**：传多张参考图生成新图时，如果页面弹窗大图还没加载完，旧逻辑可能误把刚才上传的参考图当成品下回来。
- **改完什么效果**：严格只在最新助手回复气泡/结果弹窗容器内提取成品图片，并自动排除本轮上传参考图的特征指纹。
- **技术怎么做**：加强 `app/src-tauri/src/creative/` 对应提取 JS 与 Rust 校验逻辑，并补齐站点测试。
- **怎么算合格**：`test:sites` 新增多参考图场景回归用例，确认绝不返回参考图。

### 3.3 视频首尾帧双槽位（Start Frame + End Frame）
- **痛点**：现在视频工作台只能放“首帧图片”，做转场/首尾衔接视频不方便。
- **改完什么效果**：视频工作台与无限画布增加 **「尾帧图片」** 上传槽位，和首帧并排显示；只传首帧时行为与原来完全一致，同时传首帧+尾帧时自动按 `@Image1`（首帧）、`@Image2`（尾帧）顺序提交。
- **技术怎么做**：扩展 `app/src/features/creative-workbench.ts`、`creative-controller.ts`、`video-canvas.ts` 与 `app/contracts/creative.ts`（可选字段 `endFrameImage`）。
- **怎么算合格**：单测覆盖仅首帧、首帧+尾帧双槽位草稿独立保留与移除。

### 3.4 群聊流式滚动锚点防跳动 + 成员游标遥测条
- **痛点**：你在群聊里往上翻看历史消息时，下面有成员流式输出新字，滚动条偶尔会跳一下；另外某个成员卡住了不太容易一眼看出是谁。
- **改完什么效果**：向上翻看历史时位置稳如泰山；在群聊成员抽屉/状态栏可看到每个成员的「已回流条数 / 最近耗时 / 超时或跳过次数」。
- **技术怎么做**：`app/src/features/group-room.ts` 中记录 `prevScrollHeight - prevScrollTop` 锚点并在重绘后精准补偿；新增轻量内存态 `memberTelemetry` Map 渲染遥测摘要。
- **怎么算合格**：Vitest 覆盖锚点补偿计算与遥测计数更新。

---

## 6. 方向四：Ed25519 更新验签 + 一键脱敏诊断包 + 中英双语（P1）

### 4.1 应用内更新升级为 Ed25519 数字签名验签（零新增依赖）
- **痛点**：目前只校验同源 `SHA256SUMS.txt` 的哈希；如果远端文件被意外篡改，哈希也可能被同时替换。
- **改完什么效果**：支持用内置的 Ed25519 公钥先验证 `SHA256SUMS.txt.sig` 数字签名，再验证安装包 SHA-256；设置页会明确显示当前是「Ed25519 + SHA-256 双重验签」还是「SHA-256 校验」。
- **技术怎么做**：
  - `app/src-tauri/src/updater.rs`：复用 `ring::signature::UnparsedPublicKey::new(&ED25519, PUBKEY)`，新增 `verify_checksums_signature()`；若配置公钥且发现签名文件则强制验签（失败立即删除临时文件并拒绝安装）。
  - `.github/workflows/release.yml`：检测到 `MUSE_UPDATER_ED25519_PRIVATE_KEY` Secret 时自动签出 `SHA256SUMS.txt.sig` 并随 Release 上传。
- **怎么算合格**：Rust 单测覆盖正确签名通过、篡改 1 字节拒验、错误公钥拒验。

### 4.2 一键导出脱敏诊断包
- **痛点**：遇到代理不通、黑屏或卡死想反馈问题时，手动截日志既麻烦又担心不小心漏出邮箱或账号信息。
- **改完什么效果**：设置页「更新与维护」新增 **「导出脱敏诊断包」** 按钮，一键在下载目录生成 JSON 文件并自动打开文件夹高亮它，内容只含版本号、系统信息、脱敏配置、最近诊断码与代理状态，**绝不含邮箱、昵称、Cookie、密码或 URL 参数**。
- **技术怎么做**：新增受限 Tauri 命令 `export_redacted_diagnostics`（加入 `build.rs` 与 `permissions/workspace.toml`），复用 `explorer_select_path` 定位。
- **怎么算合格**：Rust 单测断言导出 JSON 不包含合成测试中的邮箱、密码与 query string；IPC ACL 冒烟验证命令放行。

### 4.3 中 / 英双语界面 + `README_EN.md`
- **痛点**：项目开源在 GitHub 上，目前只有中文界面和中文 README，海外用户上手门槛高。
- **改完什么效果**：设置页新增「界面语言（简体中文 / English）」切换开关，即时切换核心导航、首页、仪表盘、设置、群聊与创意台文案；仓库根目录新增 `README_EN.md` 并在 `README.md` 顶部互链。
- **技术怎么做**：新增极简词典 `app/src/i18n/index.ts`（`t(key, lang)`，零新增 npm 依赖），`Settings.language: 'zh-CN' | 'en-US'` 默认 `'zh-CN'`。
- **怎么算合格**：Vitest 覆盖双语 key 完整性校验与切换逻辑；Edge E2E 验证无控制台报错。

---

## 7. 实施排期与验收门禁（分 4 个独立阶段）

| 阶段 | 包含内容 | 主要验证命令 / 门禁 |
| --- | --- | --- |
| **Phase 1（P0 底座）** | 方向一全部（防节流、WebRTC/TUN 体检、H.264 兼容开关、CLI 参数兜底） | `cargo fmt/clippy/test` + CLI 未知参数退出码 `2` 单测 |
| **Phase 2（P0 调度）** | 方向二全部（联合工作组 `×N`、切可用视频号、带草稿切号） | Vitest 覆盖率 >= `80%` + Rust 持久化单测 |
| **Phase 3（P1 体验）** | 方向三全部（8 MiB 多图预算、防误抓、视频首尾帧、群聊锚点/遥测） | `test:sites` + `test:connectors` + Vitest + Edge E2E |
| **Phase 4（P1 发布）** | 方向四全部（Ed25519 验签、脱敏诊断包、中英双语 + `README_EN.md`） | 3 项 WebView2 隔离探针 + 新 IPC ACL 冒烟 + 真实账号只读轮换 CLI（含 `--verify-switch`）+ GitHub Release `v1.0.0` |

---

## 8. 已锁定的 4 项决策（全部选定方案 A）

> 用户已于 `2027-01-02` 拍板：**`1A 2A 3A 4A`**（全部选择方案 A，仅更新文档、暂不开发）。

1. **决策 1（Ed25519 更新签名密钥策略）— 已选定：方案 A**
   - **方案 A（已选定）**：代码先把验签逻辑写好；CI 有私钥 Secret 时自动做 **Ed25519 + SHA-256 双重验签**，没配 Secret 时平滑回退 **SHA-256 校验**，不阻塞 `v1.0.0` 发版。
   - ~~方案 B~~：现在就生成密钥对并由用户手动配置 GitHub Secret，`v1.0.0` 强制开启 Ed25519（无签名直接拒装）。

2. **决策 2（切号时“带草稿”的方式）— 已选定：方案 A**
   - **方案 A（已选定）**：点「切可用号 / 切可用视频号」时，只读提取未发草稿并**自动复制到剪贴板 + 轻提示 Ctrl+V 粘贴**，绝不自动写入或发送（最稳、零误发风险）。
   - ~~方案 B~~：切到新账号就绪后，自动把草稿填进新账号输入框（仍不自动点发送）。

3. **决策 3（WebView2 后台防节流默认开不开）— 已选定：方案 A**
   - **方案 A（已选定）**：**默认开启防节流**（群聊和后台生成最稳），设置页提供「后台省电模式」开关给低配电脑按需开启。
   - ~~方案 B~~：默认关闭防节流，需要时自己去设置页打开。

4. **决策 4（中英双语的覆盖范围）— 已选定：方案 A**
   - **方案 A（已选定）**：`v1.0.0` 先覆盖**核心界面**（侧栏、首页、仪表盘、设置、群聊、创意台主按钮/标题）+ `README_EN.md`，长段说明后续再补。
   - ~~方案 B~~：一次性把全部界面、报错提示、二级弹窗与说明文案 100% 翻译成英文（会拉长 `v1.0.0` 周期）。
