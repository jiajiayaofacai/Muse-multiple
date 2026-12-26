# 对话侧栏账号拖拽排序、分组方案与历史线程 `anyAtts=1` / `recovery.js` 排查修复方案

- **日期**：2026-12-26
- **原开发分支 / 基线**：`feat/probe-creative-v2` @ `def9d95` → 实现提交 `107d07d` → 发版 `e79db66` → **已合入 `main@70106bd`（标签 `v0.3.0`）**
- **状态**：已实施、合入 `main` 并随 `v0.3.0` 发布（旧隔离工作树已清理）；历史图片 `#5`/`#1` 只读恢复已实测通过，历史视频因需点击惰性 wrapper 维持只读 fail-closed
- **范围与安全约束**：
  - 所有后续实现均在隔离工作树内进行，不触碰主工作树已有修改。
  - 不改变账号稳定 UUID 与独立 WebView2 Profile 目录路径。
  - 诊断与文档严格零 PII（不记录真实邮箱、名称、头像、Cookie、token 或提示词正文），不对真实账号启用 CDP。

> 本文严格区分三类表述：**【源码事实】**（已从当前基线 `def9d95` 源码或测试直接核验）、**【设计建议】**（待批准后实施的方案）、**【待验证假设】**（需通过实测或只读诊断确认后再定案）。

---

## 目录

1. [第一部分：对话界面侧栏账号自由拖动排序方案](#第一部分对话界面侧栏账号自由拖动排序方案)
2. [第二部分：对话界面侧栏账号分组方案](#第二部分对话界面侧栏账号分组方案)
3. [第三部分：排查历史线程 `anyAtts=1` 新附件容器结构并修复 `recovery.js` 的方案](#第三部分排查历史线程-anyatts1-新附件容器结构并修复-recoveryjs-的方案)
4. [第四部分：推荐实施顺序、工期拆分与待确认决策点](#第四部分推荐实施顺序工期拆分与待确认决策点)

---

## 第一部分：对话界面侧栏账号自由拖动排序方案

### 1.1 【源码事实】

1. **后端契约与持久化已完备**：
   - 前端契约 [account-organization.ts](../../app/contracts/account-organization.ts#L1-L12) 已定义 `AccountOrganizationDto`：
     ```ts
     export interface AccountOrganizationDto {
       accountId: string;
       tags: string[];
       groupName: string | null;
       pinned: boolean;
       sortOrder: number;
     }
     ```
   - Rust 端 [actions.rs](../../app/src-tauri/src/browser/actions.rs#L454-L518) 的 `update_account_organization` 已支持全量原子写入 `accounts.json`，并执行严格校验：
     - 要求提交**完整账号清单**：`entries.len() == accounts.len()` 且 `<= 1000`（包含休眠账号），不得包含未知或重复 `accountId`。
     - `sortOrder` 合法范围为 `0..=100_000`。
     - `groupName` 去除首尾空白后最长 `64` 个字符，且不得含控制字符（空串规范化为 `None`）。
     - 只更新 `tags`、`group_name`、`pinned`、`sort_order`，**绝不改变账号稳定 ID 与 WebView2 浏览资料目录**。
   - 前端 `bridge.updateAccountOrganization(entries)` 已存在并分发 `Action::UpdateAccountOrganization`。
2. **侧栏现状**：
   - [workspace.ts](../../app/src/shell/workspace.ts#L238-L272) 的 `accountRowsMarkup()` 目前把非休眠账号按 `pinned desc -> (sortOrder ?? lastUsedAt) asc -> name asc` 排序后渲染在 `#account-list` 扁平列表中。
   - `hibernatedGroupMarkup()`（L261–L266）在 `#account-list` 外部单独渲染休眠组。
   - 账号行 `.account-row`、右侧操作菜单触发器 `.account-menu-trigger` 共同包在 `.account-item` 中。
3. **既有测试不变量（修改时必须遵守或显式评估）**：
   - [workspace.test.ts](../../app/src/shell/workspace.test.ts#L440)：单行 `.account-row` 文本禁止出现 `/账号[：:]|名称[：:]|额度[：:]|尚未查询|查询中|已过期|未知|未填写/`。
   - [workspace.test.ts](../../app/src/shell/workspace.test.ts#L452-L460)：长标识 `.account-identifier` 必须保持 `data-line="single"`；`.account-detail` 子节点保持精简（`.account-name`、`.account-probe-summary`，以及可选的 `.account-quota-extra`）。
   - [workspace.test.ts](../../app/src/shell/workspace.test.ts#L593-L596)：断言 `#account-list` 的 `textContent` 及全部 `[title]` 属性不匹配 `/合成备注|合成分组|合成标签|Muse <蓝>|合成网络错误|置顶|当前|活跃|休眠/`。
   - 侧栏收起态（`.workspace-shell.compact`）仅保留图标和头像，隐藏辅助文本与搜索框。

### 1.2 【设计建议】交互与技术方案

#### 1.2.1 采用 Pointer Events，不使用 HTML5 原生 Drag-and-Drop

- **原因**：在 Windows WebView2 中，主 shell 窗口右侧挂载了原生子 WebView（`LogicalPosition` 布局），原生 HTML5 `draggable="true"` 的幽灵拖影与 dragover/drop 容易受子 WebView 边界及系统拖放光标影响，也容易与单击切号冲突；在 `happy-dom` 与 Playwright 自动化测试中，Pointer Events 更确定、可控、易断言。
- **实现方案**：使用 `pointerdown` / `pointermove` / `pointerup` / `pointercancel` + `setPointerCapture`。

#### 1.2.2 触发方式与防误触

- 支持在整条 `.account-item`（排除 `.account-menu-trigger` 按钮本身）按下左键拖动；同时在悬停/聚焦时于行左侧显示极轻量的抓取点提示（不占额外行高，不破坏紧凑排版）。
- **5px 拖拽阈值**：指针移动距离 `< 5px` 时视为普通点击，完整保留现有 `select-account` 切号行为；`>= 5px` 时才激活拖拽态并拦截释放时的 click 派发（防止松手后误切号）。
- **视觉反馈**：
  - 被拖条目：`data-dragging="true"`，半透明显示（`opacity: .45`）+ 原位虚线边框提示。
  - 目标插入位置：在目标 `.account-item` 上设置 `data-drop-position="before" | "after"`，用 `2px` `--accent` 顶部/底部指示线清晰标示落点。
  - 随动预览：可选轻量绝对定位浮动标签（仅显示图标/短标识，`pointer-events: none`），不遮挡原生 WebView。
- **取消操作**：拖拽期间按下 `Escape`、发生 `pointercancel`、或指针离开窗口失焦（`window.blur`），立即清除视觉状态且**不发送任何保存请求**。

#### 1.2.3 置顶分区边界策略（已确认：Chrome 书签式无硬墙）

- **已拍板（策略 A）**：采用与 Google Chrome 浏览器网站收藏（书签）一致的交互，**不设置置顶硬墙**，账号可自由拖到任意位置，跨置顶/非置顶边界时自动跟随切换 `pinned` 标志——拖到哪就停在哪：
  - 将普通账号拖到置顶区内部或置顶账号之前，释放时自动将其 `pinned` 设为 `true` 并写入新 `sortOrder`。
  - 将置顶账号拖到普通区，释放时自动将其 `pinned` 设为 `false` 并写入新 `sortOrder`。
  - 优点：符合用户直觉，不会出现“松手后又弹回原处”的困惑。

#### 1.2.4 禁用保护与边界条件

以下任一状态自动禁用拖拽（指针按住不进入拖拽态）：
- 搜索框有内容（`accountSearch.trim().length > 0`），避免误改被隐藏账号的相对顺序。
- “对话”列表已折叠（`!accountsExpanded`）。
- 侧栏处于收起/紧凑模式（`.workspace-shell.compact`）。
- 原生运行时未就绪（`!ready`）或非左键按下（`event.button !== 0`）。
- 上一次组织保存请求尚未完成（`reordering === true` 并发锁）。

#### 1.2.5 键盘无障碍排序

- 焦点在 `.account-row` 上时，支持：
  - `Alt + ArrowUp`：与上一个可见账号交换顺序。
  - `Alt + ArrowDown`：与下一个可见账号交换顺序。
- 完成后保持焦点停留在被移动账号的 `.account-row` 上，并在顶部/状态提示区以简洁文本通知（不在 `#account-list` 内部塞入状态词）。

### 1.3 数据流、排序归一化与容错

1. **零新增 Tauri 命令与权限**：完全复用 `bridge.updateAccountOrganization(entries)` -> `Action::UpdateAccountOrganization`。
2. **全量 `entries` 构造规则**（满足 Rust `entries.len() == accounts.len()` 强校验）：
   - 先取得最新 `snapshot.accounts`，分离非休眠账号与休眠账号。
   - 对拖动后的非休眠账号目标顺序，按 `0, 10, 20, ...` 分配稀疏递增 `sortOrder`（上限仍严格远小于 `100_000`）。
   - 休眠账号保持原有相对顺序与原有 `groupName` / `tags` / `pinned`，接续分配后续 `sortOrder`（或保留在合法范围内），避免休眠账号被遗漏导致 `invalid_account_organization`。
   - 其它未变动账号的 `tags`、`groupName`、`pinned` 严格原样透传，不发生字段丢失。
3. **乐观更新与失败回滚**：
   - 拖拽释放后，若计算出的 `(accountId, pinned, groupName, sortOrder)` 与重排前完全一致，则短路不发 IPC。
   - 有变化时加锁 `reordering = true`，先应用本地临时渲染顺序以消除闪烁，同时调用 `bridge.updateAccountOrganization(entries)`。
   - 成功：以返回的最新 `WorkspaceSnapshot` 通过 `receive()` 刷新。
   - 失败：清除临时顺序，按原 `snapshot` 回滚并展示错误反馈，确保前端显示与 `accounts.json` 始终一致。

### 1.4 涉及文件与验证计划

| 文件 | 变更类型 | 职责 |
| --- | --- | --- |
| `app/src/shell/account-drag.ts` | 新增 | 纯函数：落点索引计算、跨置顶/跨组边界处理、全量 `AccountOrganizationDto[]` 生成；以及 Pointer Events 拖拽控制器与 `Alt+↑/↓` 键盘处理器 |
| `app/src/shell/workspace.ts` | 修改 | 挂载拖拽控制器、维护 `reordering` 并发锁、调用 `bridge.updateAccountOrganization` 与失败回滚 |
| `app/src/shell/workspace.css` | 修改 | 拖拽句柄微弱样式、半透明拖动态、插入指示线、`compact` 态隐藏句柄 |
| `app/src/shell/account-drag.test.ts` | 新增 | Vitest 单测：纯函数与拖拽状态机 |

**验证清单**：
- 普通账号拖拽重排（头→尾、尾→头、中间插值）生成正确的 `sortOrder`。
- 含休眠账号时提交的 `entries.length === snapshot.accounts.length`，且休眠账号原有 `groupName` / `tags` / `pinned` 不丢失。
- 移动 `< 5px` 正常触发单击切号；`>= 5px` 不触发切号。
- `Escape` 取消、`pointercancel`、搜索态、`compact` 态、`reordering` 锁期间均不派发 IPC。
- 模拟 `updateAccountOrganization` 拒绝对话时界面回滚且提示错误。
- 键盘 `Alt + ArrowUp` / `Alt + ArrowDown` 排序且保持焦点。
- 既有 [workspace.test.ts](../../app/src/shell/workspace.test.ts) 与 `app/tests/e2e/ui-theme.test.cjs` 桌面布局测试全部通过。

---

## 第二部分：对话界面侧栏账号分组方案

### 2.1 【源码事实】

1. **字段已存在但侧栏未消费**：
   - `AccountDto.groupName: string | null` 已存在于 TS 契约、Rust `accounts.json`、工作数据迁移（`device_transfer`）及 [account-organizer.ts](../../app/src/features/account-organizer.ts) 整理表中。
   - 但当前侧栏 `#account-list`（[workspace.ts](../../app/src/shell/workspace.ts#L238-L259)）**完全未按 `groupName` 聚合渲染分组**，账号 `groupName` 仅参与搜索过滤匹配。
2. **既有测试冲突点（需显式留意）**：
   - [workspace.test.ts](../../app/src/shell/workspace.test.ts#L593-L596) 用一个设置了 `groupName: '合成分组'` 的测试账号验证 `#account-list` 的文本和 `[title]` 不匹配 `/合成备注|合成分组|合成标签|Muse <蓝>|合成网络错误|置顶|当前|活跃|休眠/`。
   - 因此，一旦侧栏开始渲染分组标题，**必须同步复核并更新该条单测的断言语义**（例如：保留“账号行自身 `.account-row` 不泄露备注/标签/错误/状态词”，同时单独断言分组标题 `.sidebar-group-header` 按预期展示组名）。
3. **休眠组现状**：
   - 休眠账号由 `hibernatedGroupMarkup()` 渲染在 `#account-list` 外部；唤醒后 `hibernated` 变回 `false`，其 `groupName` 字段在后端原本就会保留。

### 2.2 【已确认设计】Chrome 书签文件夹式分组模型与侧栏结构

采用与 Google Chrome 浏览器网站收藏（书签）一致的文件夹心智模型：
- **顶层账号**：未分组（`groupName === null`）的账号直接留在顶层列表，**不强行套一层“未分组”假容器**（当没有任何文件夹时保持当前扁平样式不变）。
- **文件夹式分组**：每个命名分组表现如 Chrome 书签文件夹：
  - 支持折叠/展开、新建空文件夹、重命名文件夹、非破坏性解散文件夹（组内账号退回顶层，绝不删号或清登录态）。
  - 支持拖动账号进入文件夹、从文件夹拖出回顶层、跨文件夹移动、以及自由调整顺序。
- **命名分组 DOM 层级**：
  ```html
  <section class="sidebar-account-group" data-group-name="工作组" data-collapsed="false">
    <div class="sidebar-group-header" role="group" aria-label="分组 工作组">
      <button type="button" class="sidebar-group-toggle" data-action="toggle-sidebar-group" data-group="工作组" aria-expanded="true">
        <span class="group-chevron expanded">…</span>
        <span class="sidebar-group-name">工作组</span>
        <span class="nav-count">3</span>
      </button>
      <button type="button" class="icon-button sidebar-group-menu-trigger" data-action="sidebar-group-menu" data-group="工作组" aria-label="工作组 的分组操作">…</button>
    </div>
    <div class="sidebar-group-items" data-group-dropzone="工作组">
      <!-- .account-item 列表 -->
    </div>
  </section>
  ```
- **组内与顶层排序**：遵循与第一部分一致的自由排序规则（`pinned desc -> sortOrder asc -> name asc`，跨置顶边界自动跟随切换 `pinned`）。
- **折叠组内含当前选中账号的处理**：折叠仅隐藏 `.sidebar-group-items`，**绝不关闭或隐藏右侧原生账号 WebView**；在已折叠的 `.sidebar-group-header` 上增加柔和圆点/高亮样式（`data-contains-selected="true"`），提示用户当前正在浏览的账号位于此文件夹。

### 2.3 分组管理交互（CRUD + 跨组拖拽）

1. **新建分组**：
   - 在“对话”标题栏（`.group-toggle` 右侧）提供轻量 `+` 图标按钮（`aria-label="新建分组"`，或放在新建菜单里）。
   - 点击弹出轻量对话框输入组名，前端实时校验：去首尾空白、非空、`<= 64` 字符、无控制字符、不与已有组重名（区分或忽略大小写按 `localeCompare` 一致规则提示）。
   - 新建后作为空组立即可见（可立即拖入账号或通过账号菜单移入）。
2. **重命名分组**：
   - 组头 `...` 菜单 -> “重命名分组”。
   - 弹出输入框预填原组名；确认后一次性找出**所有账号（含休眠账号！）**中 `groupName === oldName` 的条目，将其 `groupName` 批量替换为 `newName`，通过 `bridge.updateAccountOrganization(entries)` 原子提交；同时同步迁移前端保存的折叠态与分组顺序键。
3. **解散分组（安全非破坏性）**：
   - 组头 `...` 菜单 -> “解散分组”。
   - 弹窗文案明确告知：**“仅解散此分组，组内账号将移回默认区，不会删除账号档案或登录状态。”**
   - 确认后将所有 `groupName === target` 的账号（含休眠账号）置为 `groupName: null`，经 `updateAccountOrganization` 原子提交，并从空组清单移除。
4. **账号快速归组（两条路径）**：
   - **路径 1：菜单操作**：在 [account-menu.ts](../../app/src/shell/account-menu.ts) 新增 `move-account-group`（“移至分组…”），打开轻量选择弹窗：单选现有分组、选择“移出分组（默认区）”，或直接输入新组名一步完成创建并归组。
   - **路径 2：跨组拖动**：与第一部分 `account-drag.ts` 共用同一套 Pointer Events 状态机：
     - 将账号拖到任意 `.sidebar-group-items` 或**悬停在空组/折叠组头部**时，高亮该分组投放区（`data-drop-group="目标组名"`）。
     - 释放后在**同一次** `bridge.updateAccountOrganization(entries)` 调用中同时更新目标 `groupName` 与组内重算的 `sortOrder`。
5. **分组显示顺序调整（Phase 2b 可选增强）**：
   - 组头 `...` 菜单提供“上移分组 / 下移分组”，或支持拖动组头调整分组顺序。

### 2.4 【设计建议】分组元信息存储方案对比

| 维度 | 方案 A（推荐首期）：`localStorage` 存元信息 + Rust 存归属 | 方案 B：扩展 Rust `Settings` 持久化分组元信息 |
| --- | --- | --- |
| 空组清单、分组显示顺序、折叠态 | 前端 `localStorage`（按工作台本地保存） | Rust `settings.json` / `SettingsDto` |
| 账号归属 `groupName` & `sortOrder` | Rust `accounts.json`（现有字段） | Rust `accounts.json`（现有字段） |
| 后端改动量 | **零 Rust 改动、零新命令、零权限变化** | 需改 `Settings` 结构、迁移默认字段、前后端契约与单测 |
| 与“账号整理”页互通 | 实时双向互通（共用 `AccountDto.groupName`） | 实时双向互通 |
| 跨设备工作数据迁移 | 迁移后保留账号的 `groupName`（分组自动出现），仅不迁移空组和折叠态 | 可额外迁移组显示顺序 |

**已确认结论**：首期采用**方案 A**（空文件夹、文件夹显示顺序与折叠态存于本机 `localStorage`，重启软件记住且零后端改动；账号 `groupName`/`pinned`/`sortOrder` 继续原子持久化在 Rust `accounts.json`）。后续如明确需要跨设备迁移空文件夹与顺序，再平滑升级到方案 B。

### 2.5 与其他界面状态的协作规则

1. **搜索过滤**：
   - 搜索命中**组名**时：临时展开该组并展示组内所有非休眠账号。
   - 搜索命中账号名称/标识/备注/标签时：临时展开含有命中账号的分组，隐藏零命中的分组；清空搜索后恢复用户原来的折叠态。
2. **休眠组**：
   - 休眠账号继续留在 `#account-list` 外的休眠组中；点击“唤醒”后，因其 `groupName` 从未清除，会自动回归原有分组。
   - 休眠组中的账号若属于某命名分组，在重命名或解散该分组时必须一并更新，避免唤醒后出现“幽灵旧组”。
3. **侧栏收起态（`.workspace-shell.compact`）**：
   - 隐藏组头文字与操作按钮，仅保留极细的组间分隔线和各账号头像/状态圆点。
   - 鼠标悬停账号头像的 `title` 保留简洁标识（或可在 compact 下附加组名），展开侧栏后完整恢复分组头与折叠态。
4. **与“账号整理”页（`account-organizer.ts`）一致性**：
   - 两处读写同一个 `AccountDto.groupName` 和 `sortOrder`；在整理表里新填入一个 `groupName` 后，返回侧栏会自动多出对应分组。

### 2.6 涉及文件与验证计划

| 文件 | 变更类型 | 职责 |
| --- | --- | --- |
| `app/src/shell/account-groups.ts` | 新增 | 纯函数分组聚合、重命名/解散全量 `entries` 生成、`localStorage` 空组/顺序/折叠态持久化 |
| `app/src/shell/account-drag.ts` | 修改 | 扩展支持跨组拖拽投放区与折叠组头高亮投放 |
| `app/src/shell/account-menu.ts` | 修改 | 增加 `move-account-group`（“移至分组…”）菜单项 |
| `app/src/shell/workspace.ts` | 修改 | 渲染分组容器/空组/默认区、接入建组/重命名/解散/移组轻量弹窗与搜索自动展开逻辑 |
| `app/src/shell/workspace.css` | 修改 | 分组标题、折叠动画、空组占位、投放高亮、`compact` 分隔线样式 |
| `app/src/shell/account-groups.test.ts` | 新增 | Vitest 单测：分组聚合、CRUD、休眠联动、搜索临时展开、`localStorage` 容错 |
| `app/src/shell/workspace.test.ts` | 修改 | 核对并显式更新 L593–L596 关于 `合成分组` 出现在 `#account-list` 组头中的断言边界 |

---

## 第三部分：排查历史线程 `anyAtts=1` 新附件容器结构并修复 `recovery.js` 的方案

### 3.1 【源码事实】与真机实测结果

1. **实时生成已闭环（`composer.js`）**：
   - 在真实账号轮换验证（记录见提交 `def9d95`）中，实时图片生成（`#5`，22.7s，`10842` B，`threadCaptured=true`，任务 `568b6968-5952-4823-9873-87e5635e9163`）、多图参考（`#1`，26.7s，`10030` B，任务 `f216b4d7-0f52-41d9-956d-ee54eb498709`）与视频生成（`#1`，74.8s，`4116858` B，任务 `babc1db1-5b18-4897-9b86-006c1880154e`）均已成功。
2. **跨进程原任务只读恢复超时（`recovery.js`）**：
   - `--verify-recover` 在 `#1` 与 `#5` 上均严格保持 fail-closed（全程 `waiting`，未写入输入框或重新提交），60s 超时退出。
   - 在 `def9d95` 给 `recovery.js` 加入只读 `scrollChatBottom()` 后，[creative.rs](../../app/src-tauri/src/creative.rs#L1076-L1089) 的 `live_view_diag` 在 `#5` 历史图片线程上返回脱敏诊断：
     ```json
     {
       "hasDiag": false,
       "pathKind": "thread",
       "userBubbles": 1,
       "agentBubbles": 2,
       "imgAtts": 0,
       "imgInsideAgent": 0,
       "imgProto": "none",
       "anyAtts": 1,
       "agentImgs": 0,
       "anyImgProto": "none",
       "vidAtts": 0,
       "vidWrappers": 0,
       "pollVal": "waiting"
     }
     ```
3. **`composer.js` 与 `recovery.js` 的关键源码差异**：
   - **容器选择器**：[recovery.js](../../app/src-tauri/src/creative/recovery.js#L33) 写死精确匹配 `[data-testid="hatch-chat-attachment-presentation-${mode}"] ${tag}`，但实测现场命中前缀 `[data-testid^="hatch-chat-attachment-presentation-"]`（`anyAtts=1`）而 `imgAtts=0` 且 `anyImgProto="none"`。
   - **祖先约束**：[recovery.js](../../app/src-tauri/src/creative/recovery.js#L36) 强制要求 `item.closest('div[class*="hatch-agent-bubble-bg"]')`，而 [composer.js](../../app/src-tauri/src/creative/composer.js#L158) 仅要求 `!el.closest(EXCLUDED)` 且 `DOCUMENT_POSITION_FOLLOWING` 位于 `userBubble` 之后。
   - **URL 协议白名单**：[recovery.js](../../app/src-tauri/src/creative/recovery.js#L48) 仅放行 `uri.protocol === 'https:'`（拒绝 `blob:`），而 [composer.js](../../app/src-tauri/src/creative/composer.js#L119) 已放行 `uri.origin === 'https://muse.ai' && ['https:', 'blob:'].includes(uri.protocol)`；参考源码 [engine.py](../../../../../../muse2api-main/muse2api-main/engine.py#L1651) 也记载自 2026-11-19 起 Muse 聊天气泡图片缩略图已切换为同源 `blob:`。
   - **视频懒加载包装器**：[composer.js](../../app/src-tauri/src/creative/composer.js#L162-L173) 支持 `[data-hatch-video-wrapper]`，而 `recovery.js` 尚未覆盖任何历史视频包装结构。
   - **离屏 WebView2 窗口**：[studio.rs](../../app/src-tauri/src/browser/studio.rs#L130-L140) 通过 `LogicalPosition::new(-10000., -10000.)` 与 `LogicalSize::new(1000., 750.)` 创建隐藏恢复视图。
   - **合成测试夹具限制**：[creative-recovery.test.cjs](../../app/tests/sites/creative-recovery.test.cjs#L55-L64) 的极简 DOM 模拟器目前只支持 `tag`、`[attr="..."]`、`[attr*="..."]`（暂不支持 `[attr^="..."]`），且 `click()`/`dispatchEvent()`/`createElement()` 会触发 `forbidden(...)` 报错；现有 22 条恢复契约测试显式校验 `owner: 'bare'` 被忽略以及 `blob:` 被拒绝。

### 3.2 【待验证假设】（按优先级排列）

| 编号 | 假设内容 | 支撑线索 |
| --- | --- | --- |
| **H1** | `anyAtts=1` 使用了新的 `data-testid` 后缀（例如 `-image-card` / `-media` / `-file` / `-placeholder`）**或**内部不再直接挂载 `<img>`（改用 `<canvas>`、CSS `background-image`、`<picture>`、或占位 `<button>`） | `anyAtts=1` 但 `imgAtts=0`、`agentImgs=0`、`anyImgProto="none"` |
| **H2** | 离屏 WebView2（`-10000, -10000`）叠加页面 `loading="lazy"` / `IntersectionObserver` / 虚拟滚动，导致仅靠 `scrollChatBottom()` 未让该 `anyAtts` 卡片完成媒体节点水合 | 隐藏窗口在屏外且 `anyImgProto="none"`、`vidWrappers=0` |
| **H3** | 水合完成后的附件节点满足以下任一或全部条件：<br>- **H3a**：不嵌套在 `hatch-agent-bubble-bg` 内部（位于其外同级容器，仍在 `userBubble` 之后）<br>- **H3b**：图片 `currentSrc` 为同源 `blob:https://muse.ai/...`（或视频处于 `[data-hatch-video-wrapper]`） | `composer.js` 已放宽此两项且实测生成成功；`recovery.js` 仍收紧 |

### 3.3 Phase A：零 PII 只读结构排查方案（先查实，再改代码）

#### 步骤 A1：扩展 `live_view_diag` 采集纯 DOM 结构摘要

在 [creative.rs](../../app/src-tauri/src/creative.rs#L1076-L1089) 的 `live_view_diag` 中增加纯结构摘要（**严禁输出文本内容、URL 字符串、提示词或账号信息**，保留白名单字符并截断至 `<= 1024` 字符）：

1. **遍历所有 `[data-testid^="hatch-chat-attachment-presentation-"]` 元素**（最多取前 5 个），输出：
   - `testid`：精确 `data-testid` 值（过滤只保留 `[A-Za-z0-9_-]`，最长 80 字符）。
   - `tag`：容器自身标签名。
   - `afterUser`：是否在唯一 `userBubble` 之后（布尔）。
   - `inAgent`：是否在 `div[class*="hatch-agent-bubble-bg"]` 之内（布尔）。
   - `inExcluded`：是否命中 `form,aside,nav,[class*="group/msg"]` 或 `userBubble`（布尔）。
   - `children`：子孙标签计数 `{ img, video, source, canvas, picture, svg, button, a }`。
   - `bgProto`：自身或直接子节点计算样式 `backgroundImage` 是否含 `url(...)`，仅返回协议分类（`none` / `https:` / `blob:same` / `blob:other` / `data:` / `other`），**绝不返回 URL 本体**。
   - `rect`：`Math.round(width) x Math.round(height)`。
2. **执行一次只读 `scrollIntoView` 前后对比**：
   - 对首个 `anyAtts` 元素执行 `el.scrollIntoView?.({ block: 'center', behavior: 'instant' })`，在下次轮询（约 2–3 秒后）再次采集上述结构摘要，直接验证 **H2** 是否成立。
3. **全局候选媒体普查（限定 `main` 内且在 `userBubble` 之后、非 `EXCLUDED`）**：
   - 统计 `img`、`video`、`canvas`、`[data-hatch-video-wrapper]` 总数。
   - 对首个命中节点仅输出 `proto`（`https:` / `blob:same` / `blob:other` / `data:` / `none`）、`loading`（`lazy` / `eager` / `auto` / `none`）、`complete`、`naturalWidth` / `videoWidth`、`readyState`。

#### 步骤 A2：按轮换原则执行单次只读真机诊断

- 遵循用户真实账号轮换约定，禁止反复只测单一账号：
  - 先对 **`#1` 历史视频任务**（`babc1db1-5b18-4897-9b86-006c1880154e`）执行 1 次只读 `--verify-recover` 采集诊断 JSON。
  - 再对 **`#5` 历史图片任务**（`568b6968-5952-4823-9873-87e5635e9163`）执行 1 次只读 `--verify-recover` 采集诊断 JSON。
- 诊断全程零 CDP、零输入框编辑、零按钮点击、零新消息发送；将脱敏 JSON 记录到验证报告 `specs/verifications/` 后再进入 Phase B。

### 3.4 Phase B：`recovery.js` 定点修复设计与安全红线

根据 Phase A 实锤命中的假设分支，执行**最小定点修复**：

| 实锤分支 | 定点修复策略 |
| --- | --- |
| **命中 H1**（新 `data-testid` 后缀 / 新子结构） | 将实测确认的合法精确 `data-testid` 列入按 `mode` 区分的常量白名单；仅从对应 `mode` 的真实 `<img>`/`<video>` 提取媒体，不扫描全页任意图标/头像。若为 `<picture> > <img>` 或子包装结构，只放行对应精确层级。 |
| **命中 H2**（视口懒加载未水合） | 在 `recovery.js` 的只读轮询中对目标候选容器执行一次温和的 `el.scrollIntoView?.({ block: 'center', behavior: 'instant' })`（兼容无此 API 的测试夹具）。如确认是 `-10000, -10000` 离屏导致 WebView2 暂停绘制，单独评估窗口隐藏方式（必须不抢焦点、不闪屏，并经用户确认后再改 `studio.rs`）。 |
| **命中 H3a**（节点在 `hatch-agent-bubble-bg` 同级容器） | **绝不退化为无约束的全局 `bare` 匹配**。改为要求同时满足：① 命中已知精确 Muse 附件 `data-testid`；② 唯一 `userBubble` 且严格位于其后（`DOCUMENT_POSITION_FOLLOWING`）；③ 不命中 `EXCLUDED`（`form,aside,nav,[class*="group/msg"],user`）；④ 绑定回复回合结构（按 Phase A 实测 DOM 树写精确祖先/兄弟约束，且 `agentBubbles.length >= 1`）。 |
| **命中 H3b**（图片为同源 `blob:https://muse.ai/...`） | 将 `sourceUrl()` 收紧校验为**严格同源双协议**：<br>- `https:`：`uri.origin === 'https://muse.ai'` 且 `!uri.username && !uri.password`；<br>- `blob:`：仅当 `src.startsWith('blob:https://muse.ai/')` 且 `uri.origin === 'https://muse.ai'` 时允许；<br>**继续明确拒绝 `blob:null/...`、第三方 `blob:https://evil.example/...`、`data:`、`http:` 与任何重定向。** |

#### 不可妥协的安全红线

1. **绝对只读**：禁止修改 `textarea`、禁止调用 `click()` / `dispatchEvent()` / `submit()` / `createElement()`、禁止重新发送任务。
2. **绝对同源单线程**：维持 `window.top === window`、`location.origin === 'https://muse.ai'`、精确 `/thread/<threadId>`（无 query/hash、非 `/thread/new`）、严格 `users.length === 1`。
3. **绝对流式与取消边界**：维持 `redirect: 'error'`、`mode: 'same-origin'`、`credentials: 'same-origin'`、`MAX_MEDIA`（32 MiB）、`MAX_READ`（48 KiB）分片、导航/失效即取消 reader 并 `invalidate()`。
4. **若视频仅能靠点击 `[data-hatch-video-wrapper]` 弹窗加载**：因点击页面元素会改变 DOM 状态，是否允许在**严格只读恢复路径**放行打开本地预览弹窗需单独请用户拍板；未获批准前继续 fail-closed。

#### 合成测试同步更新说明

- 在 [creative-recovery.test.cjs](../../app/tests/sites/creative-recovery.test.cjs) 中：
  - 若启用同源 `blob:`：将旧的“拒绝所有 `blob:`”用例拆分为“允许同源 `blob:https://muse.ai/...`”+“必须继续拒绝 `blob:null/...` 与跨站 `blob:https://evil.example/...`”。
  - 若新增已知附件容器匹配或回合级位置约束：同步补充对应正/反向合成用例，并**保留全部只读、防重发、防竞态、防超大媒体、防重定向、防 `bare` 游离元素安全断言**。
  - 仅在确实使用 `[attr^="..."]` 时扩展极简测试 DOM 选择器支持，避免放宽测试本身。

### 3.5 回归与验收门禁清单

1. **合成测试门禁**：
   - `node --test app/tests/sites/creative-recovery.test.cjs` 全部通过。
   - `app` 全量站点/连接器测试通过。
   - `app/src-tauri` 下 `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test` 全量通过。
2. **真机轮换恢复验收（待 Phase A/B 获批后执行）**：
   - 至少 1 次历史图片任务只读恢复（`#5`）：产出非空合法图片字节，且原线程无新增用户消息。
   - 至少 1 次历史视频任务只读恢复（`#1`）：产出非空合法视频字节，且原线程无新增用户消息。
   - 验证完成后清理任何临时诊断输出（或确认 `live_view_diag` 始终保持纯结构零 PII）。

---

## 第四部分：推荐实施顺序、工期拆分与待确认决策点

### 4.1 推荐实施顺序

| 阶段 | 优先级 | 目标 | 关键交付与退出条件 |
| --- | --- | --- | --- |
| **阶段 1** | **P0** | 排查 `anyAtts=1` 并修复 `recovery.js` | Phase A 实锤诊断 JSON -> Phase B 定点修复 -> 合成契约 + 真机图/视频双模态只读恢复通过 |
| **阶段 2** | **P1** | 对话侧栏账号自由拖动排序 | `account-drag.ts` + `workspace.ts`/`workspace.css` 接入 -> 单测 + `workspace.test.ts` + Edge E2E 通过 |
| **阶段 3** | **P2** | 对话侧栏账号分组 | `account-groups.ts` + CRUD/移组/跨组拖拽 -> 单测 + `workspace.test.ts`（更新 L593–596 语义）+ Edge E2E 通过 |

### 4.2 已确认的 3 个设计决策与实施结果（2026-12-26）

1. **拖拽跨越置顶/非置顶分区时的行为**：**已实现——Chrome 书签式无硬墙**（自动跟随切换被拖账号的 `pinned` 状态，拖到哪就停在哪）。
2. **空分组与分组显示顺序的存储位置**：**已实现——Chrome 文件夹模型 + 首期方案 A**（未分组账号直接留在顶层列表，不强行套“未分组”假容器；空文件夹、文件夹显示顺序与折叠态存本机 `localStorage` 零后端改动，账号 `groupName`/`pinned`/`sortOrder` 原子持久化在 Rust `accounts.json`）。
3. **`anyAtts=1` 只读排查与 `recovery.js` 修复**：**已闭环（图片）**——
   - Phase A / A2 零 PII 结构诊断实锤：新版 Muse 把生成图放在 `DIV[data-testid="hatch-chat-attachment-presentation-image"] > ... > BUTTON.hatch-chat-groupable-bubble > IMG`（`inAgent: false`、`proto: "blob:same"`），同时页面含 `group/status-avatar` 动态头像 `<video>` 与 `40x40` 图标干扰项。
   - Phase B 修复 `recovery.js`：将 `AGENT` 扩展为 `div[class*="hatch-agent-bubble-bg"],[class*="hatch-chat-groupable-bubble"]`（仍排除 `USER` 与 `bare` 游离节点），放行严格同源 `blob:https://muse.ai/`（继续拒绝 `blob:null`、第三方 `blob:`、`http`、`data:` 与重定向），并补充只读 `scrollIntoView`。
   - 真机轮换恢复结果：`#5`（`568b6968-5952-4823-9873-87e5635e9163`）`ok=true, mediaBytes=303506, elapsedMs=16704`；`#1`（`f216b4d7-0f52-41d9-956d-ee54eb498709`）`ok=true, mediaBytes=10030, elapsedMs=12685`（与原始生成字节数完全一致）。
   - 历史视频任务 `#1`（`babc1db1-5b18-4897-9b86-006c1880154e`）：实测 `presentation-video` 与 `[data-hatch-video-wrapper]` 为惰性占位（`video: 0, svg: 1`），在严格零点击只读红线下保持 fail-closed，未做点击弹窗放宽。
