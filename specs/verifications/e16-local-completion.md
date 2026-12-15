---
type: verification
context: E16 follow-up in the isolated current worktree; account credentials are not used by synthetic verification.
---
# e16 · 本机能力补全与剩余缺口

## 结论

当前E16本机能力中，原任务只读恢复、设备工作数据迁移、逐成员协作及任务/页面离页保护已接入。**完整跨设备登录资料迁移未实现**；本轮没有接入Cookie、Web Storage、IndexedDB或Profile的提取/导入/重放代码。退出后任务执行按用户选择仅运行期。真实Muse认证、物理双设备和MSI安装升级仍未验收。

功能分支 `feat/local-completion`，产品提交 `25e3f549406cbbeaeb6014251ecffc5b97de989b` 已恢复 Windows 同资料再次启动唤醒。独立 Release 的构建/打开记录见下方 2026-12-14 小节；此前验证仍按原提交保留。

功能分支 `feat/local-completion`，产品提交 `b78df9ac4a003962d7e80d88ffaadb1f8a07a339`。该提交相对 `a1ad66e` 的应用改动仅为托盘恢复查找方式。独立Release已从干净提交重建；它是历史版本，不是当前唤醒修复版。

## 按产品提交核对（2026-12-13）

| 产品提交 | 验证对象 | 合成验证结果 |
| --- | --- | --- |
| `72bab50` | 离页、迟到回执和原任务只读恢复 | 目标模块 144/144，完整 Vitest 323/323（语句 88.13%、分支 82.30%）；站点 46、连接器 4、Edge 11、Rust 98、隔离 WebView2 23、同机双空档案工作数据 5 项通过。 |
| `70d9b31` | 账号、名称、备注分别保存；所属智能体名称和头像写回 | Vitest 330/330（语句 88.28%、分支 82.65%），站点 55（含探测 13）、连接器 4、Edge 11、Rust 106、隔离 WebView2 23 项通过。typecheck、lint、生产前端构建、fmt、Clippy 和 Debug 构建均通过。 |
| `9842af1` | 探测回执不能覆盖探测期间保存的手工改名 | `21e70fa` 在旧实现上读回“探测名称”，期望“手工名称”。同一测试在修复后通过，并从磁盘读回手工标识、名称、备注和新头像。Rust 107/107，账号探测 13/13，相关界面 76/76；fmt、Clippy 和 Debug 构建通过。未在此提交重跑完整前端覆盖率或 WebView2 矩阵。 |
| `c5c13fb` | 仅账号必填、侧栏四项；按所属控件读取资料，独立报告失败原因 | Vitest 332（语句88.34%、分支82.59%）、站点59、连接器4、Edge11、Rust113、隔离WebView2 23、同机双空档案工作数据5项通过。 |
| `8cdaf8d` | 同一所属控件的迟到头像；无名称账号的确认标签 | `fdbae32` 复现RED。Vitest333（语句88.39%、分支82.77%）、站点61、连接器4、Edge11、Rust113、隔离WebView2 23；typecheck/lint/build/fmt/Clippy/Debug通过。未在此SHA重跑工作数据5项。 |
| `a1ad66e` | 不显示无效额度/字段标签，显示完整邮箱 | `9158c06` 两个RED；335 Vitest（语句88.44%、分支82.86%）、站点61、连接器4、Edge11通过。隔离原生探测23及合成Profile跨EXE目录退出重启两阶段通过。 |
| `b78df9a` | 多WebView托盘恢复，独立产品Release | `get_webview_window`场景RED；改用顶层窗口查找后同一临时测试恢复可见，退出结束进程。Rust113、fmt、Clippy、Debug、Release通过；同一临时应用还显示旧EXE正常退出后，新EXE同默认Profile启动。 |
`b78df9a` Release：`app/src-tauri/target/release/b78df9a/muse-multiple.exe`，13,249,536字节，SHA-256 `C748120FED4C239A15F304EFC2A17A4FF40A6244F3476916F4E7EC0B7249D39C`。默认资料启动，PID25212窗口可见且响应，9224未监听；旧 `a1ad66e` EXE完整保留，SHA-256 `8A5A864B5555A74FC385EDE0857400358DC0DB5DDB6F3FA66102AEA738101CA5`。未生成或安装MSI。
默认 `app_data_dir/m0-verification/profiles/UUID`、Tauri identifier在两个发布版相同。为区分二进制所在目录，已用同一二进制的逐字节副本、同一空白scratch根完成write→正常退出→不同EXE目录重启→read两阶段合成测试；Cookie（Max-Age）、localStorage及IndexedDB均按相同A/B UUID读回且相互隔离。未读取用户Profile或认证资料；该测试只证实浏览器存储目录映射，不证实Muse实际登录会话仍有效。



托盘复现边界：独立scratch WebView2里“退出”菜单能正常终止测试进程。用户报告的旧版本“退出无效”未以用户点击场景复现；仅确认“显示工作台”问题及修复，不夸称两个用户报告均在旧版一一复现。
本机实测：空档案中从菜单探测 B，核对其名称、40px 可解码头像及磁盘记录；账号和备注保留，A 的整条记录不变。模拟 401 后，额度变为未知，已存资料不变。对同名但不同控件，不补用头像。

真实登录仍待用户现场核验：对用户打开登录框的现象，尚不能区分服务端会话失效/撤销、认证Cookie跨重启状态、旧进程强制终止时未写完，或其他服务端安全挑战。本轮不读取真实浏览资料、Cookie或网络历史，不向真实账号开启CDP，也不要求重置档案。

最终产品提交 `b78df9ac4a003962d7e80d88ffaadb1f8a07a339` 已快进推送，`git ls-remote`精确回读。纯文档同步后分支头为 `67c246283e67f4d810c87e144e6573cb23d10611`，产品源码树与b78df9a相同；本次更新仍需单独同步。

本轮未实现并明确保留的边界：完整跨设备登录资料迁移；读取/传输/重放 Cookie、Web Storage、IndexedDB 或 Profile；真实 Muse A/B 登录验收。参考源码已只读核查，但其中的快照机制、明文 JSON 导出或服务端 Cookie 重放均不等于完整、可支持的 Muse 登录迁移合同。

## 能力矩阵

| 目标 | 本轮实现与操作 | 边界 / 验收 |
| --- | --- | --- |
| 单标签关闭与未完成工作保护 | 关闭前提示可能丢失草稿、上传和生成；取消不分派关闭。账号菜单可“保持活动/解除保持活动” | 不自动保存网页草稿；用户明确关闭仍可能丢失内容 |
| 智能活动 / 休眠 | 只读采样，2 秒总预算，仅回传已知、草稿/附件、活动布尔状态；原生复核账号、标签集合和导航版本。unknown、活动、认证和手动 pin 不休眠 | DOM 不可识别时保守拒绝；不是所有 Muse 页面活动均已实测 |
| 协作组逐成员投递 | `@{账号名}` 或勾选成员生成完整预览；“确认后投递一次”绑定账号、当前标签、原生导航版本和内容。准备后才确认，逐个发送 | `dispatched` 只表示原页面发送操作已执行，不等于服务端接收或生成成功。已尝试/结果未知不自动重发；本机审计不含提示内容。非群发、非外部供应商 |
| 原任务跨重启只读恢复 | 持久化原账号与受限 Muse thread 标识；任务历史可手动定位原 thread，只读其唯一用户气泡后的唯一 agent 附件 | 缺标识、歧义、导航、来源或媒体验证失败保持 unknown。不会点击发送、创建替代任务、遍历聊天历史或换号重发；真实 Muse DOM 兼容性待验收 |
| 逐任务本机预授权 | 新计划先待批准；绑定账号 UUID、类型、完整提示词、规格和时间，批准/拒绝/撤销及领取写入脱敏审计；领取和审计同一 IndexedDB 事务 | 只批准这一项本机计划，不代点网站/OAuth/验证码。任务被改动则原批准失效；固定账号不可用不改随机账号 |
| 一次性队列 | 最多 20 项、未来 30 天；运行时逐项授权执行；本次定时器晚到超过 60 秒转 missed 并清除批准；准时 busy 重试保留授权 | **应用退出后执行未实现**；不安装后台服务或计划任务、不冷启动补跑；未知不重发，移除记录不取消远端任务 |
| WebView 预热与容量 | 用户主动在菜单预热固定账号空白视图；最多两个未使用槽；首次打开复用同账号/标签 ID | 只回收原生 URL 确认为 `about:blank` 且无保护的未使用槽；普通/认证页面不受这个上限驱逐。见[资源测量](e16-webview2-prewarm.md) |
| 加密工作数据迁移 | 本机设备签名密钥加密保存；双向配对、手工指纹核对、撤销；所选账号组织信息和可选协作组/本机收藏的签名加密包；预览后逐账号映射、合并后 commit | 不是实时同步；不含 Profile、Cookie、localStorage/IndexedDB 登录态、聊天历史或代理凭据。只接受当前设备已知账号；重启重试采用本包稳定派生的本机条目 ID，commit 后拒绝重放 |
| 加密登录资料迁移 | **尚未实现**，页面明确提示不可用，旧 Cookie-only 草稿、命令和权限已删除 | 不能用加密工作数据包、Cookie 存在或同机 Profile 测试替代跨设备登录恢复。新设备仍在原页手动登录和验证 |
| 外部供应商 / A2A / 外部 Agent | 继续按用户此前决定暂缓 | 不计本版本交付阻塞，不要求用户现在提供密钥 |

## 工作数据迁移步骤

1. 两端各打开“本机工具 → 设备迁移”，创建/解锁设备口令（至少 12 字符）。关闭页面会清掉 UI 中的解锁口令，需要重新输入；忘记口令没有恢复明文私钥的功能。
2. 两端通过独立可信渠道交换页面显示的配对码，各粘贴对端码。比较并手动输入两端一致的 32 位指纹，逐端确认配对。每次解锁的挑战可变，但设备 ID/公钥指纹不变。
3. 来源端选择至少一个本机账号、已配对目标设备；可选包含完全属于所选账号的协作组、以及本机收藏。输入并确认迁移口令，阅读范围后生成密文。密文和口令通过独立渠道交给目标端。
4. 目标端验证并预览，逐个映射到已存在的本机账号或跳过。阅读来源、映射和条目数量后确认。账号组织字段按已确认映射更新；收藏/协作组合并，不清空原库。
5. 导入分跨存储步骤，不提供全库原子回滚。中途失败可能已有部分写入；保持同一包/相同映射重试，条目 ID 稳定。全部写入后 commit，同包再次导入会拒绝。不应在重试前手工改动本包已导入条目。
6. “撤销”只阻止本机接受该来源的新包并清掉其待导入内容；不能删除对端已解密/导入数据、远程撤回文件或注销 Muse 服务端会话。两端都要分别撤销；泄露后仍须人工处理原服务会话。

包使用 AES-256-GCM、随机 16 字节盐/12 字节 nonce、PBKDF2-SHA256 600000 次，外层 Ed25519 签名绑定已配对公钥。设备私钥同样按口令加密保存。已选工作数据明文 JSON 上限 12 MiB（包含媒体 Base64 和元数据开销），包内层密文上限 16 MiB，最长七天有效；大素材可能无法装入。工作数据可能含用户自填的敏感提示词，仍须由用户确认范围。原普通账号备份不改为认证备份。

口令不落日志或普通配置。前端字符串和 ring 内部密钥对象不能承诺全部内存擦除；Rust 自有临时缓冲使用 Zeroizing。没有公网传输端点或云存储。

## 历史本机子集实测（111ffef 周期）

下表是 `111ffef` 周期的历史执行记录；命令从 `app` 或 `app/src-tauri` 运行，资料为合成输入。后续 `72bab50`、`70d9b31`、`9842af1` 的实际复测范围分别见本文开头。

| 检查 | 命令 | 111ffef 周期结果 |
| --- | --- | --- |
| 前端 | `npm run typecheck`、`npm run lint`、`npm run build` | 通过 |
| 覆盖率 | `npm run test:coverage` | 266 项通过；语句 87.27%、分支 80.50%，原门槛各 80% 未降低；删除未接线 TypeScript 加密试验及其 54 项测试，正式加密仍由 Rust 和原生集成测试覆盖 |
| 站点脚本 | `npm run test:sites` | 46 项通过，包含活动、投递及只读恢复 |
| 连接器 | `npm run test:connectors` | 4 项通过 |
| Edge 壳 | `node --test tests/e2e/studio-composer.test.cjs tests/e2e/settings-menu.test.cjs` | 2 项通过 |
| Rust | `cargo fmt --check`、`cargo clippy --offline --locked --all-targets -- -D warnings`、`cargo test --offline --locked` | 98 项通过；包含设备签名、私钥包裹、稳定配对指纹、导入重启幂等性、防重放/撤销；另有非致命 linker 提示 |
| Windows Debug | `cargo build --offline --locked` | 通过；未替换旧交付程序 |
| 原生隔离回归 | `node tests/e2e/native-probe.cjs` | 全新 scratch 资料 23 项通过：A/B 合成存储、来源子窗口、远程权限拒绝、活动休眠、逐次投递/防重放/导航/草稿保护、探测资料归属 |
| 原生工作数据 | `node tests/e2e/native-workdata-probe.cjs` | 同机两个新 scratch 档案、顺序重启，5 项通过；实际 UI 取消/确认后核对收藏、协作组、组织落盘；篡改/错误口令/错误映射拒绝，成功 commit 防重放，撤销阻止新包 |
| 原生预热 | `node tests/e2e/native-pool-probe.cjs` | 0/2/5/10 合成账号测量及保护容量/同账号复用通过；私有内存 233.6/541.5/997.5/1752.0 MiB，切换 IPC 31/31/33 ms，不是 Muse 绘制耗时 |

原生探针必须显式指定新 scratch 根、`MUSE_M0_ALLOW_TEST_WRITES=1`、仅本机 CDP；工作数据探针还要求 `MUSE_M0_NATIVE_EXE` 指向 Debug EXE 和 `PI_SCRATCH_DIR`。原生探针只接本轮实例，测试后停止自己启动的进程，不读取日常浏览器或真实账号 Profile。

`verify:` 上表质量命令；开发/夹具启动见 `app/README.md`。原生探针的前置环境不齐全时不计通过。

## 历史本机子集审查与收敛（111ffef）

- 一次只读独立审查发现两项 P2，主代理均补测试确认旧实现失败后修复：只有原生在创建任务前返回的 `creative_busy` 保留原授权、固定账号并延后；超时和网络不确定错误仍 unknown，不自动重发。新增脱敏“账号忙碌，尚未提交”审计。
- 收藏迁移改按 UTF-8 JSON/Base64 后大小预算，面板还检查完整包，超限在调用原生前明确提示。8 MiB 图片可导出、10 MiB 视频编码后拒绝，覆盖率运行的大媒体用例仅本项时限 30 秒。Rust 仍独立校验上限，没有放宽。
- 新增定向回归与最终前端全套门禁通过。删除未使用的 Cookie-only 草案、旧 TS 加密试验和一次性验证脚本，避免将未接线能力计入交付。未开启第二轮广泛审查。

## 仍未实现 / 未验证及下一步

- **完整登录资料迁移**：用户授权已记录，但本轮未完成。固定 Tauri 2.11.5 的公开数据目录/单 Cookie API 不等于可移植完整 Profile。WebView2 [UDF 文档](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder)要求移动前结束全部会话，未承诺跨设备认证恢复。[DPAPI 文档](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)说明受保护数据通常绑定相同登录凭据和原机器；这不证明 WebView2 所有存储的实现细节，但禁止据此假定复制 Profile 可迁移。sessionStorage、其他认证来源域和服务端设备绑定也未验证。需要可支持的数据合同及双设备验证，不能试搬真实登录资料或上线 Cookie-only 替代品。
- **真实用户验收**：A/B 独立登录、A→B→A、视图销毁后重建、应用重启、单账号退出/删除、失效会话重新验证；真实 Muse DOM 投递/原任务恢复/上传下载、额度、代理最终出口和长时资源。首次登录及所有验证码、两步验证由用户操作。
- **物理双设备**：本轮仅同机两个空档案，没有第二台设备；跨设备口令交换、撤销和目标存储差异须另验收。
- **退出后运行**：未实现，当前明确不安装 Windows 服务；若需要后台执行，须另行明确 Windows 登录/锁屏/休眠、启动权限、去重和人工停止要求，不能把“不冷启动补发”改成自动补跑。
- **安装升级**：`111ffef` 只完成 Release/MSI 构建与只读核对，没有安装/升级，当时未发现 Windows Sandbox。后续打开的缓存 Release 仅证实窗口可用，来源提交未核对，也不证明安装升级成功。最新 UI/队列源码尚未重新打包；不在日常环境自动安装或替换旧包。

本轮只交付已实现本机子集及准确文档，剩余项不从目标中删除、不标成已完成。

## 历史 MSI 构建与同步进展

- 本机产品提交 `111ffef`：85 个已核对文件；Conventional Commit 和 GitHub noreply 身份。常见凭据模式/受限文件路径/暂存空白检查通过。原生成权限文件只有行尾/stat 差异，经与 HEAD 规范化 hash 相等后恢复；没有覆盖主工作区修改。
- 历史推送曾因 connection reset 和 GitHub 443 无法连接而失败。随后 `7295472`、`702c4da` 均普通推送成功，最后一次产品推送后回读远端为 `702c4da`。这是产品提交的历史记录，不代表以后的纯文档分支头。未强推、合并或发布；PR/CI 当前状态未重查。
- 从干净 `111ffef` 归档到新 scratch 构建根，`npm ci --include=dev` 后执行 `npm run tauri -- build --ci --bundles msi -- --offline --locked -j 2`：前端和 Release 编译通过。首次 WiX light 因新 EXE 暂时被占用失败；确认无运行该 EXE 的进程且独占只读可打开后，执行 `npm run tauri -- bundle --ci --bundles msi`，退出码 0、`Finished 1 bundle`。
- 重试出现 `__TAURI_BUNDLE_TYPE variable not found` 的包类型标记警告，影响未验收；不因此升级固定依赖，也不宣称自动更新或安装升级可用。包未签名（NotSigned）。
- Windows Installer COM 只读核对：ProductName `Muse-multiple`，ProductVersion `0.1.0`，Template `x64;0`，File 表主程序 `13210624` 字节、版本 `0.1.0.0`，内嵌 `#app.cab`。MSI `4804608` 字节，SHA-256 `B508F346E5E017B74DEB4CC358F6164A478401939090EDA2D1C6CC99E0241657`。
- 副本保存到当前工作树被忽略的新路径 `app/src-tauri/target/msi/111ffef/Muse-multiple_0.1.0_x64_en-US.msi`，与 scratch 源包哈希一致，未替换旧包。此包只是未安装/未签名测试产物，不表示整个目标完成。

下一步保留原目标：完整认证迁移仍需可支持的数据/平台方案及物理双设备；退出后调度需先明确启用、停止和生命周期合同。已实现功能可先独立验收；用户操作真实账号/验证码，在可回滚环境验收 MSI。不能通过移除未完成标准宣布全部完成。


## 本机工作台视觉统一（7295472）

- 壳、本机功能页、设备/工作数据迁移确认框和视频画布统一使用语义化亮/暗色 token；卡片、表单、按钮、状态和可见焦点样式统一。保留画布的节点几何/拖拽目标和本机页面的布局断点；Muse 远程 WebView 不接收本机 CSS。
- `ui-theme.test.cjs` 用合成 DOM 检查 9 个模块的表面样式和两类弹窗。另用 `ui-routes.test.cjs` 在本机 Edge 加载当次生产构建，模拟原生 IPC、拦截外站请求。后者操作实际路由，检查的是 `.page-view` 滚动容器，而非文档根节点。
- 修复前五个生产场景全部失败：顶栏文字对比度 3.63:1；迁移确认框的取消按钮悬停时为 1.19:1；390px 窗口中素材库内容宽 294px、可用宽 230px；暗色账号输入框仍是浅底；收藏主按钮仍是白底。修复后同五个场景全部通过，同时验证账号框焦点和 Esc、取消迁移、无账号时队列按钮禁用、账号整理按钮悬停反馈。
- 最终运行 `npm run lint`、`npm run test:coverage`、`npm run test:sites`、`npm run test:connectors`、`npm run build`（含 typecheck）均通过。Vitest 266 项，语句 87.27%、分支 80.50%；站点 46 项、连接器 4 项。四个 Edge 测试文件合跑：9 个具体场景通过，Node 连同父测试报告 10/10。没有访问真实 Muse、重跑 Rust 或验证 MSI 安装；旧 MSI 不含本次 UI。

## 退出后调度与登录资料迁移

- 队列仍由工作台内的 IndexedDB 和定时器驱动。托盘隐藏与进程退出不同；普通冷启动将逾期计划标为错过，已提交或结果不确定的项不自动重发。未注册 Windows 计划任务。引入退出后执行前，需单独批准唤醒范围，并定义逐项授权、撤销与领取竞争、锁屏/注销/休眠、人工停止以及崩溃后不重发的合同。
- 配对、签名和加密保护的是账号组织信息及所选收藏/协作组。稳定 UUID 和独立 WebView2 数据目录不能证明登录态能跨设备恢复；本次源码盘点没有找到 Muse 支持的会话移交接口。可用流程仍是先迁移工作数据，再在目标设备原页手动登录。完整登录资料迁移未实现，物理双设备与真实账号仍待验收。

### 运行期定时器迟到保护

模拟时钟向前跳 10 分钟：旧实现仍领取任务并调用合成生成接口。修复后，同一计划保留为 `missed`，清掉原批准；自动提交 0 次，用户取消后仍为 0 次，重新确认后只向原账号提交 1 次。超过 60 秒按**本次定时器预期触发时间**计算，不以任务已等待的总时长判定账号忙碌重试是否过期。该测试模拟回调延迟，没有让真实设备进入睡眠。

队列测试 17/17。最终 `npm run lint`、`npm run test:coverage`、`npm run test:sites`、`npm run test:connectors`、`npm run build`（含 typecheck）均通过：Vitest 267 项，语句 87.26%、分支 80.58%，原阈值各 80%；站点 46 项、连接器 4 项。四个 Edge 文件合跑，9 个具体场景通过（含父测试计 10/10）。此修复不增加 Windows 唤醒、后台服务或机外登录迁移能力。

## 日常 Release 打开记录（2026-12-12）

- 用户明确要求不用 Debug、要登录日常账号。已停止预览服务，随后用现有 Release 程序、不传测试目录、移除子进程调试环境启动；仅核对窗口响应、“添加 Muse 账号”可见和 9224 未监听，未读取账号或认证内容。
- 该程序位于本机缓存位置，版本号 `0.1.0`，来源提交未核对；不能将其认定为最新 `702c4da` 构建、安装版或已通过登录恢复验收。新包需从干净产品提交重新构建并记录哈希。
- 先前 Debug 尝试曾只确认窗口存在而未核对页面，后续观察进程已退出；再次尝试还因 PowerShell `$HOME` 只读变量冲突在启动前失败。改名后曾确认隔离首页与原生连接；用户随后要求改用 Release。这里保留失败，不将重试描述为首次成功。
- 打开窗口不等于用户已经登录；真实 A/B、重启恢复、额度/代理出口、物理双设备及安装升级仍未验收。当前文档同步不运行应用探针、不改变日常资料。

## Windows 同资料再次启动唤醒（2026-12-14）

### 历史与范围

- `04f0abf` 的 `single_instance::claim/listen` 曾让第二个进程通知仍在运行的第一个进程恢复窗口，然后第二个进程退出。该提交不在当前分支祖先链，merge-base 为 `068f83a`。当前分支此前只有资料目录锁，重复启动会报已运行，但不能把托盘窗口带回前台。
- `25e3f54` 恢复的是存活进程的窗口/内存页面复用。正式版使用 Tauri identifier；Debug 且设置 `MUSE_MULTIPLE_M0_DATA_DIR` 时，规范化路径后使用独立哈希键。事件均为 `Local\` 会话作用域，owner 句柄保留至退出，重复进程在创建 WebView 或打开资料前退出。
- 未提取、导入或重放 Cookie、Web Storage、IndexedDB、Profile 或认证令牌。完整跨设备登录迁移未实现；窗口唤醒也不能证明完整退出后真实 Muse 服务端会话仍有效。

### RED / GREEN

- `b78df9a` 源码在新 scratch 构建为 Debug 后运行最终脚本：第二次启动未能正常交接，退出码 1；临时进程已清理。
- `976569f` 固定 Windows PowerShell 5.1 回归。修复前构建还在首次显示即最小化时超时；`25e3f54` 连续三轮通过：原 PID/HWND、可见、非最小化、重复进程退出码 0；正常退出释放工作台；隐藏到托盘后再次启动恢复同一窗口；1420/9224 释放。
- 新 Debug 的 SHA-256 为 `F3C058FDEEFB629C39FD04BAD1A5C5CECAB285FFECB60DCA35D5F6715A99664A`。旧 Debug 与它不同，未用旧产物代替本轮测试。

### 2026-12-14 门禁

| 检查 | 结果 |
| --- | --- |
| `cargo fmt` / `cargo fmt --check` | 通过 |
| `cargo clippy --offline --locked --all-targets -- -D warnings` | 通过 |
| `cargo test --offline --locked` | 115 通过，0 失败、0 忽略；含提前唤醒、跨 scratch 隔离和退出后重新领取测试 |
| Windows PowerShell 5.1 单实例回归 | 3 轮全部通过，临时进程和端口清理，既有进程未操作 |
| 多 WebView 临时托盘测试 | 2 个 WebView 句柄唤醒前后不变；托盘显示恢复、退出结束进程 |
| 专用 scratch WebView2 `native-probe.cjs` | 23/23；`realMuseAuthentication=not-tested`，端口全部释放 |
| `npm run lint`、`npm run test:coverage` | 335/335；语句 88.44%、分支 82.86%，80% 门槛未变 |
| `npm run test:sites` | 61/61 |
| `npm run test:connectors` | 首次点击时合成弹窗提前关闭而失败；未改代码或放宽断言，单独复跑 2 轮均 4/4 |
| `npm run build`、四文件 Node Edge 测试 | 构建通过；11/11 |

新增依赖 `winsafe =0.0.29` 固定并锁定，features 仅 `kernel`，crate 校验和与 `Cargo.lock` 一致。没有新增远程能力或放宽 capabilities。

### 边界

首次可见即最小化曾导致 HWND 在唤醒前失效；现在浏览模块、托盘和监听准备完成后才显示 shell。此前把问题单独归因于某种最小化消息或线程派发的记录已纠正，最终证据以旧版源码构建 RED 和新版原窗口 GREEN 为准。真实 Muse 登录、A/B、物理双设备及 MSI 安装升级仍未验收。

### 独立 Release 交付（25e3f54）

从干净产品提交归档，在新的 scratch 根执行 `npm ci --offline --include=dev` 与 `npm run tauri -- build --ci --no-bundle -- --locked -j 2`。产物已复制到独立目录 `app/src-tauri/target/release/25e3f54/muse-multiple.exe`，13,201,408 字节，SHA-256 `EF418703464D82E620B7B4CA83F1209416FEBC2419A1CE951B1B5454EDBEE94E`，版本 `0.1.0`。旧 `9842af1`、`8cdaf8d`、`a1ad66e`、`b78df9a` 包保留。

使用默认资料、移除调试环境启动：窗口可见且响应；最小化后再次启动同一 EXE，原 PID 16852/HWND 2623702 恢复，重复进程 18692 退出码 0，9224 未监听。随后复查发现该进程已退出，原因未确认；独立重新启动 PID 10332 仍正常响应、9224 未监听，核实后主动结束诊断进程。当前没有运行中的工作台进程。该记录不宣称用户已登录，也不宣称完整退出重开后真实 Muse 会话已恢复。

## 账号探测拆分（2026-12-15）

### 范围

`0d79376`（实现）、`e75e5c2`（Edge 断言）、`aa61601`（可见性修复）；RED 提交 `b63a895`。方案见[探测拆分方案](../plans/PLAN-2026-12-15-account-probe-split.md)。

### RED（旧实现）

- 站点脚本：返回 9 字段合并 `muse-status` 回执；额度在 12 秒被截断；`muse-profile` 不存在。
- Rust：测试无法编译（缺少 `parse_profile_probe_url`、资料探测 begin/complete/fail 与 `profileStatus`）。
- 前端：菜单只发 `checkAccountSession`；资料查询中不禁用；反馈不区分三段。

### GREEN 门禁（`aa61601`）

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck`、`npm run lint` | 通过 |
| `npm run test:coverage` | 22 个文件通过；语句 88.47%、分支 82.84%（门槛各 80%） |
| `npm run test:sites` | 通过（含账号探测 22 项） |
| `npm run test:connectors` | 4/4 |
| `npm run build` | 通过 |
| Edge 四文件 | 11/11 |
| `cargo fmt --check`、`cargo clippy --offline --locked --all-targets -- -D warnings` | 通过 |
| `cargo test --offline --locked` | 118 通过 |
| 专用 scratch WebView2 `native-probe.cjs` | 23/23；`realMuseAuthentication=not-tested`，端口释放 |

原生探针第一次在 `0d79376` 上 20 项通过后失败：隐藏的“使用情况”标题被当作已打开面板，面板计数 0/0；`aa61601` 修复后重跑通过。专用 Debug 产物 SHA-256 `A79676755CCBA2118D49F85C9469BFDBDDBB8A2714468F682D2538C8046DC469`。

### 边界

- 合成站点与专用 scratch 档案不证明真实 Muse 的面板结构、Action ID、身份字段或登录恢复。
- 菜单在会话确认 401 后不再发起资料与额度探测；命令被拒绝时仍继续其余两项。
- 闪退仍单独立项，未与探测失败合并。

### 独立 Release（aa61601）

从工作树干净状态执行 `npm run tauri -- build --ci --no-bundle -- --locked -j 2`，产物复制到 `app/src-tauri/target/release/aa61601/muse-multiple.exe`，13,422,592 字节，SHA-256 `1D73941DCEBF7A707D86CF83A625DA76BADFA47D38F9FF05709F55B118540F30`，版本 `0.1.0`。旧 `25e3f54`、`b78df9a`、`a1ad66e`、`8cdaf8d`、`9842af1` 包哈希复核未变。

使用默认资料、移除调试环境启动：PID 2776、HWND 2034098，窗口可见、响应、未最小化，9224 未监听；检查后主动结束该进程，无残留。未操作任何账号，未读取 Profile、Cookie 或聊天内容；不宣称已登录或完整退出重开后真实 Muse 会话已恢复。
