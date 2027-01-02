import type { CollaborationGroup } from '../../contracts/feature-expansion';
import type { MemoryMetricsSnapshotDto, SettingsDto, TabDto, UpdaterDownloadResultDto, WorkspaceAction, WorkspaceSnapshot } from '../../contracts/workspace';
import { NativeBridge, safeError, type AuditOutcome, type AuditRecord } from '../bridge/native';
import { NativeLayout } from '../bridge/layout';
import { accountAvatarDataUrl, accountIdentifierInput, accountLabel, accountMetadata, acceptSnapshot, accountPresence, accountProbeMessage, displayAccountIdentifier, isReadyMuseTab, navigationUrl, pickBestAvailableAccount, quotaBalance, quotaCardSummary, quotaRefreshTargets, quotaRingSpec, slowLoadBannerState, videoCooldownActive } from '../features/workspace-state';
import {
  appendTaskInboxItem,
  loadTaskInbox,
  markAccountInboxRead,
  markAllInboxRead,
  markInboxItemRead,
  renderTaskInboxMarkup,
  saveTaskInbox,
  totalUnreadCount,
  unreadCountByAccount,
} from '../features/task-inbox';
import { createProbeScheduler } from '../features/probe-scheduler';
import { buildAccountHealthAudit, HIGH_MEMORY_IDLE_MIB, type AccountHealthAuditReport } from '../features/account-audit';
import { accountAvatarWithRing, dashboardPage, homePage, renderUpdateDetails, settingsPage } from '../features/pages';
import { parseProxyEndpoint } from '../features/proxy-settings';
import { createCreativeWorkbench } from '../features/creative-controller';
import { createVideoCanvas } from '../features/video-canvas';
import { createGroupCollaborationPage } from '../features/group-collaboration';
import { createGroupRoomPage, type GroupRoomNoticeEvent } from '../features/group-room';
import { createProxyPoolPage } from '../features/proxy-pool-page';
import { accountRequestNotice, accountTabStrip, browserEmptyState } from '../features/browser-content';
import { checkLatestReleaseInfo, type ReleaseCheckResult } from '../features/update';
import { buildCommandPaletteItems, createCommandPalette } from './command-palette';
import { createAccountOrganizer } from '../features/account-organizer';
import { createTaskHistoryPage } from '../features/task-history';
import { createCreativeLibrary } from '../features/creative-library';
import { createLocalTaskQueue } from '../features/local-task-queue';
import { accountMenuModel, attachAccountMenu } from './account-menu';
import { attachAccountDrag } from './account-drag';
import {
  addEmptyFolder,
  buildDissolveFolderOrganization,
  buildKeyboardMoveOrganization,
  buildMoveAccountToFolderOrganization,
  buildRenameFolderOrganization,
  buildReorderOrganization,
  buildSidebarTree,
  collectFolderNames,
  loadFolderMeta,
  moveFolderInOrder,
  normalizeGroupName,
  removeFolderMeta,
  renameFolderMeta,
  saveFolderMeta,
  toggleFolderCollapsed,
  validateFolderName,
  type AccountDropTarget,
  type SidebarFolderMeta,
} from './account-folders';
import { createDeviceTransferPage } from '../features/device-transfer';
import { escapeHtml as esc, icon } from '../ui/markup';
import { renderHubTabs, type HubId } from '../ui/system/primitives';
import './workspace.css';

type Route = 'home' | 'dashboard' | 'settings' | 'account' | 'group-room' | 'creative-image' | 'creative-video' | 'video-canvas' | 'proxy-pools' | 'groups' | 'account-organizer' | 'task-history' | 'creative-library' | 'local-queue' | 'device-transfer';
type CreativeRoute = 'creative-image' | 'creative-video' | 'video-canvas' | 'creative-library';
type ToolsRoute = 'account-organizer' | 'task-history' | 'local-queue' | 'groups' | 'device-transfer';
const CREATIVE_ROUTES: ReadonlySet<Route> = new Set<Route>(['creative-image', 'creative-video', 'video-canvas', 'creative-library']);
const TOOLS_ROUTES: ReadonlySet<Route> = new Set<Route>(['account-organizer', 'task-history', 'local-queue', 'groups', 'device-transfer']);

export async function mountWorkspace(root: HTMLElement): Promise<() => void> {
  const bridge = new NativeBridge();
  let snapshot: WorkspaceSnapshot | null = null;
  // Deliberately not restored from activeAccountId or browser storage on cold start.
  let route: Route = 'home';
  let selectedAccountId: string | null = null;
  let ready = false;
  let busy = false;
  let actionQueue: Promise<unknown> = Promise.resolve();
  let disposed = false;
  let accountsExpanded = true;
  let consoleOpen = false;
  let layoutNotice: string | null = null;
  let clearedThrough = -1;
  let consoleLevel = 'all';
  let clearedAuditThrough = -1;
  let auditAvailable = true;
  let auditRecords: AuditRecord[] = [];
  let lastAddressTab: string | null = null;
  let openingDialog = false;
  let returnFocus: HTMLElement | null = null;
  let accountSearch = '';
  let folderMeta: SidebarFolderMeta = loadFolderMeta();
  let reordering = false;
  let folderMenuName: string | null = null;
  let folderDialogName: string | null = null;
  let moveGroupAccountId: string | null = null;
  let dialogKind: 'account' | 'tab' | 'edit-account' | 'create-group' | 'rename-group' | 'move-group' | 'group-room-edit' = 'account';
  let groupsCache: CollaborationGroup[] = [];
  let selectedGroupId: string | null = null;
  let editingGroupId: string | null = null;
  let groupRoomsExpanded = true;
  const groupUnread = new Map<string, { count: number; alert: boolean }>();
  const notifiedCardKeys = new Set<string>();
  const lastReplyNotifyAt = new Map<string, number>();
  const bgGroupSignatures = new Map<string, { count: number; text: string; cardKey: string }>();
  let bgGroupTimer: number | null = null;
  let bgGroupPolling = false;
  let editingAccountId: string | null = null;
  let editNameDirty = false;
  let probeFeedbackId: string | null = null;
  let updateStatus = '等待检查';
  let updateInfo: ReleaseCheckResult | null = null;
  let verifiedUpdate: UpdaterDownloadResultDto | null = null;
  let checkingUpdates = false;
  let inboxItems = loadTaskInbox();
  let inboxQuery = '';
  let inboxUnreadOnly = false;
  let lastSavedDownloadDiagId = 0;
  let downloadToastTimer: number | null = null;
  let slowLoadTimer: number | null = null;
  let lastSlowBannerVisible = false;
  let lastCreativeRoute: CreativeRoute = 'creative-image';
  let lastToolsRoute: ToolsRoute = 'account-organizer';
  let hibernatedExpanded = false;
  const SIDEBAR_COMPACT_KEY = 'muse-multiple:sidebar-compact';
  const loadSidebarCompact = (): boolean => {
    try { return localStorage.getItem(SIDEBAR_COMPACT_KEY) === '1'; } catch { return false; }
  };
  const saveSidebarCompact = (value: boolean): void => {
    try { localStorage.setItem(SIDEBAR_COMPACT_KEY, value ? '1' : '0'); } catch { /* ignore */ }
  };
  let sidebarCompact = loadSidebarCompact();
  let dashboardQuotaRefresh: { mode: 'probe' | 'quota'; completed: number; total: number; failed: number; done: boolean } | null = null;
  let dashboardAuditReport: AccountHealthAuditReport | null = null;
  let dashboardAuditRunning = false;
  let dashboardMemoryMetrics: MemoryMetricsSnapshotDto | null = null;
  let dashboardMemoryLoading = false;
  let quickThemeOverride: 'light' | 'dark' | null = null;

  root.innerHTML = `<div class="workspace-shell${sidebarCompact ? ' compact' : ''}">
    <nav class="app-dock" aria-label="主导航坞">
      <button type="button" class="dock-brand" data-action="home" aria-label="Muse-multiple 总览" title="Muse-multiple 总览"></button>
      <div class="dock-nav">
        <button type="button" class="dock-btn" data-action="home" title="总览">${icon('home')}<span>总览</span></button>
        <button type="button" class="dock-btn" data-action="dashboard" title="仪表盘">${icon('dashboard')}<span>仪表盘</span></button>
        <button type="button" class="dock-btn" data-action="open-creative-hub" title="创意工坊：图片 / 视频 / 画布 / 素材库">${icon('sparkle')}<span>创意</span></button>
        <button type="button" class="dock-btn" data-action="proxy-pools" title="代理池">${icon('proxy')}<span>代理</span></button>
        <button type="button" class="dock-btn" data-action="open-tools-hub" title="工具箱：整理 / 历史 / 队列 / 协作组 / 迁移">${icon('wrench')}<span>工具</span></button>
        <button type="button" class="dock-btn" data-action="open-task-inbox" title="任务收件箱">${icon('inbox')}<span>收件箱</span><span class="dock-badge" data-inbox-count hidden></span></button>
      </div>
      <div class="dock-bottom">
        <div class="dock-theme-toggle" role="group" aria-label="界面主题切换">
          <button type="button" class="dock-theme-btn" data-action="switch-theme-light" title="浅色 D（Arc 悬浮）" aria-label="浅色 D" aria-pressed="false">${icon('sun')}</button>
          <button type="button" class="dock-theme-btn" data-action="switch-theme-dark" title="深曜 B（赛博深曜）" aria-label="深曜 B" aria-pressed="false">${icon('moon')}</button>
        </div>
        <button type="button" class="dock-btn" data-action="console" aria-expanded="false" aria-controls="workspace-console" title="诊断控制台">${icon('terminal')}<span>日志</span></button>
        <button type="button" class="dock-btn" data-action="settings" title="设置：管理工作台偏好">${icon('settings')}<span>设置</span></button>
        <div class="dock-mini-row">
          <button type="button" class="dock-mini-btn" data-action="docs" disabled title="打开使用文档" aria-label="打开使用文档">${icon('book')}</button>
          <button type="button" class="dock-mini-btn" data-action="github" disabled title="打开项目 GitHub" aria-label="打开项目 GitHub">${icon('external')}</button>
        </div>
      </div>
    </nav>
    <aside class="sidebar" aria-label="账号与群聊"><div id="account-menu" class="account-menu" role="menu" hidden></div><div id="folder-menu" class="account-menu folder-menu" role="menu" hidden></div></aside>
    <main class="workspace"><div class="connection-banner" role="status"></div><div class="error-banner" role="alert" hidden><span></span><button data-action="dismiss-error" class="icon-button" aria-label="关闭错误提示">${icon('close')}</button></div>
      <div class="account-feedback" role="status" hidden></div>
      <nav class="hub-tabs-bar" aria-label="工作区子页面" hidden></nav>
      <section class="page-view" aria-label="工作区"></section>
      <section class="browser-view" aria-label="原生网页工作区" hidden>
        <div class="tabbar"><div class="tabs" aria-label="网页标签"></div><button class="icon-button new-tab" data-action="new-tab" aria-label="新建标签" title="新建标签">${icon('plus')}</button><button class="text-button close-all-tabs" data-action="close-all-tabs" title="关闭当前账号全部标签">关闭全部</button></div>
        <div class="browser-toolbar"><button class="icon-button" data-action="back" aria-label="返回" title="返回">${icon('back')}</button><button class="icon-button" data-action="forward" aria-label="前进" title="前进">${icon('forward')}</button><button class="icon-button" data-action="reload" aria-label="刷新" title="刷新">${icon('reload')}</button><button class="icon-button" data-action="stop" aria-label="停止加载" title="停止加载">${icon('stop')}</button>
          <form class="address-form"><span>${icon('globe')}</span><input name="address" aria-label="网页地址" placeholder="输入 http:// 或 https:// 地址" autocomplete="off" spellcheck="false"><button type="submit" aria-label="前往地址">${icon('forward')}</button></form><span class="load-status" aria-live="polite"></span></div>
        <div class="slow-load-banner" hidden role="status" aria-live="polite"></div>
        <div class="account-notice connection-banner" role="status" aria-live="polite" hidden></div>
        <div class="native-slot" data-testid="native-slot"><div class="slot-placeholder"></div></div>
      </section>
      <section id="workspace-console" class="console" aria-label="工作台控制台" hidden><header class="console-head"><strong>${icon('terminal')}控制台</strong><span>仅显示原生安全诊断与脱敏操作审计</span><div class="console-tools"><label>级别 <select aria-label="筛选诊断级别"><option value="all">全部</option><option value="error">错误</option><option value="warn">警告</option><option value="info">信息</option></select></label><button class="text-button" data-action="clear-console">隐藏当前显示</button><button class="text-button" data-action="delete-audit-log">删除持久日志</button><button class="icon-button" data-action="console" aria-label="收起控制台">${icon('close')}</button></div></header><div class="logs" role="log" aria-live="off"></div><footer>持久日志：应用数据目录/m0-verification/action-audit.json · 隐藏只影响当前视图；删除会保留删除动作记录</footer></section>
    </main></div><dialog class="workspace-dialog" aria-labelledby="dialog-title"></dialog><dialog class="task-inbox-dialog" aria-labelledby="inbox-dialog-title"></dialog><div class="download-toast" hidden role="status" aria-live="polite"></div>`;

  const find = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`工作台静态节点缺失：${selector}`);
    return element;
  };
  const shell = find('.workspace-shell');
  const sidebar = find('.sidebar');
  const page = find('.page-view');
  const studio = createCreativeWorkbench(page, bridge);
  const videoCanvas = createVideoCanvas(page, bridge);
  const groupsPage = createGroupCollaborationPage(page, bridge, id => { void selectAccount(id); });
  const groupRoom = createGroupRoomPage(page, bridge, {
    onLayoutChanged: () => { syncLayout(); },
    onEditGroup: group => { void openDialog('group-room-edit', group.id); },
    onOpenAdvancedGroups: () => { void navigatePage('groups'); },
    onOpenGroupTab(groupId, accountId, url) {
      return perform({ type: 'openGroupTab', groupId, accountId, url });
    },
    async onResetGroupTab(groupId, accountId, url) {
      await perform({ type: 'resetGroupTab', groupId, accountId, url });
    },
    async onReloadTab(accountId, tabId) {
      await perform({ type: 'reload', accountId, tabId });
    },
    onClosePopup(accountId, tabId) {
      return perform({ type: 'closeTab', accountId, tabId });
    },
    onCheckSession(accountId, tabId) {
      return perform({ type: 'checkAccountSession', accountId, tabId });
    },
    async onUnhibernate(accountId) {
      await perform({ type: 'setAccountHibernated', accountId, hibernated: false });
    },
    async onUpdateGroup(group) {
      if (!bridge.available || typeof bridge.saveGroup !== 'function') return;
      try {
        groupsCache = await bridge.saveGroup(group);
        renderSidebar();
      } catch (error) { showError(error); }
    },
    onNotice(event) {
      handleGroupNotice(event);
    },
  });
  const proxyPoolsPage = createProxyPoolPage(page, bridge);
  const accountOrganizer = createAccountOrganizer(page, {
    load: () => bridge.accountOrganization(),
    async save(entries) {
      const updated = await bridge.updateAccountOrganization(entries);
      return {
        revision: updated.revision,
        entries: updated.accounts.map(account => ({
          accountId: account.id,
          tags: account.tags ?? [],
          groupName: account.groupName ?? null,
          pinned: account.pinned ?? false,
          sortOrder: account.sortOrder ?? 0,
        })),
      };
    },
  }, id => { void selectAccount(id); });
  const taskHistoryPage = createTaskHistoryPage(page, bridge, id => { void selectAccount(id); });
  const creativeLibraryPage = createCreativeLibrary(page, {
    onUsePrompt(prompt) {
      const mode = route === 'creative-video' ? 'creative-video' : 'creative-image';
      void navigatePage(mode).then(() => {
        const input = page.querySelector<HTMLTextAreaElement>('#creative-prompt');
        if (input) { input.value = prompt; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); }
      });
    },
    onUseAsset(file, prompt) {
      const mode = route === 'creative-video' ? 'creative-video' : 'creative-image';
      void navigatePage(mode).then(() => {
        const promptInput = page.querySelector<HTMLTextAreaElement>('#creative-prompt');
        const fileInput = page.querySelector<HTMLInputElement>('[name="referenceImage"]');
        if (!promptInput || !fileInput) return;
        promptInput.value = prompt;
        promptInput.dispatchEvent(new Event('input', { bubbles: true }));
        const transfer = new DataTransfer();
        transfer.items.add(file);
        fileInput.files = transfer.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
    },
  });
  const localQueuePage = createLocalTaskQueue(page, bridge);
  const deviceTransferPage = createDeviceTransferPage(page, bridge);
  const browser = find('.browser-view');
  const slot = find('.native-slot');
  const placeholder = find('.slot-placeholder');
  const slowLoadBanner = find('.slow-load-banner');
  const accountNotice = find('.account-notice');
  const tabs = find('.tabs');
  const address = find<HTMLInputElement>('.address-form input');
  const consolePanel = find('.console');
  const logs = find('.logs');
  const dialog = find<HTMLDialogElement>('dialog');
  const connection = find('.connection-banner');
  const errorBanner = find('.error-banner');
  const layout = new NativeLayout(slot, bounds => bridge.layout(bounds), showLayoutError);
  const accountMenu = attachAccountMenu(sidebar, id => accountMenuModel(snapshot, id));
  const probeScheduler = createProbeScheduler({
    getSnapshot: () => snapshot,
    async runQuota(accountId, tabId) {
      if (!ready || busy || disposed) return;
      await perform({ type: 'refreshQuota', accountId, tabId });
      await waitForProbeResult(accountId, tabId, 'quota');
      await recordProbeResult(accountId, 'quota');
    },
    async runSession(accountId, tabId) {
      if (!ready || busy || disposed) return;
      await performQueued({ type: 'keepAliveSession', accountId, tabId });
      await waitForProbeResult(accountId, tabId, 'session');
      await recordProbeResult(accountId, 'session');
    },
  });

  function accountFeedback(message = ''): void {
    const feedback = find('.account-feedback');
    feedback.textContent = message;
    feedback.hidden = !message;
    layout.schedule();
  }

  function showError(error: unknown): void {
    if (disposed) return;
    errorBanner.querySelector('span')!.textContent = safeError(error);
    errorBanner.hidden = false;
  }
  async function recordAudit(action: string, outcome: AuditOutcome = 'requested', errorCode?: string): Promise<void> {
    if (!bridge.available) return;
    try {
      const record = await bridge.recordAuditAction(action, outcome, errorCode);
      if (record && typeof record.sequence === 'number') auditRecords = [...auditRecords, record].slice(-5000);
      auditAvailable = true;
      if (consoleOpen) renderConsole();
    } catch (error) {
      auditAvailable = false;
      showError(error);
      if (consoleOpen) renderConsole();
    }
  }

  async function loadAudit(): Promise<void> {
    if (!bridge.available) return;
    try {
      const result = await bridge.auditSnapshot();
      if (Array.isArray(result)) {
        auditRecords = [];
        auditAvailable = true;
      } else {
        auditRecords = result.records ?? [];
        auditAvailable = result.available;
      }
      if (!auditAvailable) showError({ safeMessage: '本机操作审计不可用；请查看控制台诊断，后续操作不会伪造成功。' });
    } catch (error) {
      auditAvailable = false;
      showError(error);
    }
  }
  function showLayoutError(error: unknown): void {
    if (disposed) return;
    if (error && typeof error === 'object' && 'code' in error && error.code === 'invalid_layout') {
      layoutNotice = '原生网页布局校验未通过；请查看控制台诊断。未读取页面内容。';
      errorBanner.hidden = true;
      if (consoleOpen) renderConsole();
      return;
    }
    showError(error);
  }
  function currentTab(): TabDto | undefined {
    const runtime = snapshot?.runtimes.find(item => item.accountId === selectedAccountId);
    return snapshot?.tabs.find(tab => tab.id === runtime?.activeTabId && tab.accountId === selectedAccountId);
  }

  async function refreshGroupsCache(): Promise<void> {
    if (!bridge.available || typeof bridge.groups !== 'function') return;
    try {
      const next = await bridge.groups();
      if (Array.isArray(next) && !disposed) {
        groupsCache = next;
        if (selectedGroupId && !groupsCache.some(g => g.id === selectedGroupId)) {
          selectedGroupId = null;
          if (route === 'group-room') route = 'home';
        }
        renderSidebar();
        if (route === 'group-room') {
          const active = groupsCache.find(g => g.id === selectedGroupId) ?? null;
          groupRoom.update(active, snapshot, ready);
        }
      }
    } catch { /* Sidebar group list stays empty if unavailable. */ }
  }

  function currentResolvedTheme(): 'light' | 'dark' {
    const preferences = snapshot?.settings;
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    return quickThemeOverride ?? (preferences?.theme === 'system' || !preferences ? (prefersDark ? 'dark' : 'light') : preferences.theme);
  }

  function highMemoryIdleAccountIds(): string[] {
    if (!dashboardMemoryMetrics?.available) return [];
    return dashboardMemoryMetrics.accounts
      .filter(metric => {
        if (metric.isActive) return false;
        const account = snapshot?.accounts.find(a => a.id === metric.accountId);
        return Boolean(account && !account.hibernated && Math.max(metric.privateMiB, metric.workingSetMiB) >= HIGH_MEMORY_IDLE_MIB);
      })
      .map(metric => metric.accountId);
  }

  async function refreshMemoryMetrics(): Promise<void> {
    if (!ready || dashboardMemoryLoading || typeof bridge.memoryMetrics !== 'function') return;
    dashboardMemoryLoading = true;
    if (route === 'dashboard') render();
    try {
      dashboardMemoryMetrics = await bridge.memoryMetrics();
    } catch {
      dashboardMemoryMetrics = {
        sampledAt: Date.now(),
        available: false,
        totalProcessCount: 0,
        totalPrivateMiB: 0,
        totalWorkingSetMiB: 0,
        accounts: [],
        safeMessage: '内存采样暂不可用，不影响工作台正常使用。',
      };
    } finally {
      dashboardMemoryLoading = false;
      if (!disposed && route === 'dashboard') render();
    }
  }

  async function sleepHighMemoryIdleAccounts(): Promise<void> {
    const ids = highMemoryIdleAccountIds();
    if (!ids.length) return;
    if (!window.confirm(`休眠 ${ids.length} 个高占用空闲账号？仅释放网页进程资源，保留登录资料。`)) return;
    for (const accountId of ids) {
      await perform({ type: 'sleepAccount', accountId, automatic: false });
    }
    if (!disposed && route === 'dashboard') {
      await refreshMemoryMetrics();
    }
  }

  const commandPalette = createCommandPalette({
    parent: root,
    canOpen: () => !disposed && !busy && !dialog.open && !openingDialog,
    beforeOpen: async () => {
      await layout.setMultiSlots(null);
      await layout.setVisible(false);
    },
    afterClose: () => { syncLayout(); },
    getItems: () => buildCommandPaletteItems({
      snapshot,
      groups: groupsCache,
      ready,
      sidebarCompact,
      consoleOpen,
      hasHighMemoryIdle: highMemoryIdleAccountIds().length > 0,
      resolvedTheme: currentResolvedTheme(),
    }),
    async onExecute(id) {
      if (id.startsWith('account:')) {
        await selectAccount(id.slice('account:'.length));
        return;
      }
      if (id.startsWith('group:')) {
        const gid = id.slice('group:'.length);
        selectedGroupId = gid;
        groupUnread.delete(gid);
        requestNotificationPermissionOnce();
        route = 'group-room';
        await layout.setMultiSlots(null);
        await layout.setVisible(false);
        render();
        return;
      }
      if (id.startsWith('page:')) {
        const target = id.slice('page:'.length) as Route;
        if (CREATIVE_ROUTES.has(target)) lastCreativeRoute = target as CreativeRoute;
        if (TOOLS_ROUTES.has(target)) lastToolsRoute = target as ToolsRoute;
        await navigatePage(target);
        return;
      }
      if (id === 'action:open-task-inbox') {
        await openTaskInbox();
        return;
      }
      if (id === 'action:mark-all-inbox-read') {
        inboxItems = markAllInboxRead(inboxItems);
        saveTaskInbox(inboxItems);
        syncInboxBadge();
        renderSidebar();
        return;
      }
      if (id === 'action:toggle-theme') {
        const nextTheme = currentResolvedTheme() === 'light' ? 'dark' : 'light';
        quickThemeOverride = nextTheme;
        render();
        if (ready && snapshot) {
          const { customDownloadFolder: _ignored, ...restSettings } = snapshot.settings;
          const ok = await perform({ type: 'updateSettings', settings: { ...restSettings, theme: nextTheme } });
          if (ok) quickThemeOverride = null;
        }
      } else if (id === 'action:toggle-sidebar') {
        sidebarCompact = !shell.classList.contains('compact');
        shell.classList.toggle('compact', sidebarCompact);
        saveSidebarCompact(sidebarCompact);
        renderSidebar();
        syncLayout();
        layout.schedule();
      } else if (id === 'action:toggle-console') {
        find<HTMLButtonElement>('.app-dock [data-action="console"]').click();
      } else if (id === 'action:run-account-audit') {
        if (route !== 'dashboard') await navigatePage('dashboard');
        page.querySelector<HTMLButtonElement>('[data-action="run-account-audit"]')?.click();
      } else if (id === 'action:batch-probe-accounts') {
        if (route !== 'dashboard') await navigatePage('dashboard');
        page.querySelector<HTMLButtonElement>('[data-action="batch-probe-accounts"]')?.click();
      } else if (id === 'action:refresh-all-quotas') {
        if (route !== 'dashboard') await navigatePage('dashboard');
        page.querySelector<HTMLButtonElement>('[data-action="refresh-all-quotas"]')?.click();
      } else if (id === 'action:refresh-memory-metrics') {
        if (route !== 'dashboard') await navigatePage('dashboard');
        await refreshMemoryMetrics();
      } else if (id === 'action:sleep-high-memory-accounts') {
        await sleepHighMemoryIdleAccounts();
      } else if (id === 'action:add-account') {
        await openDialog('account');
      } else if (id === 'action:create-group') {
        await openDialog('create-group');
      } else if (id === 'action:create-group-room') {
        await openDialog('group-room-edit');
      }
    },
  });

  function syncLayout(): void {
    const blockedByDialog = dialog.open || openingDialog || commandPalette.isOpen() || taskInboxDialog.open;
    if (ready && route === 'group-room' && selectedGroupId) {
      void layout.setActiveGroupId(selectedGroupId).catch(showLayoutError);
      if (!blockedByDialog && groupRoom.getSlots().length > 0) {
        const drawerHost = groupRoom.getDrawerElement();
        void layout.setMultiSlots(() => groupRoom.getSlots(), drawerHost).catch(showLayoutError);
      } else {
        void layout.setMultiSlots(null).catch(showLayoutError);
        void layout.setVisible(false).catch(showLayoutError);
      }
      return;
    }
    const visible = ready && route === 'account' && snapshot?.activeAccountId === selectedAccountId
      && !!currentTab() && !blockedByDialog;
    void layout.setActiveGroupId(null).catch(showLayoutError);
    void layout.setMultiSlots(null).catch(showLayoutError);
    void layout.setVisible(visible).catch(showLayoutError);
  }

  function receive(incoming: WorkspaceSnapshot): void {
    if (disposed) return;
    const next = acceptSnapshot(snapshot, incoming);
    if (next === snapshot) return;
    snapshot = next;
    if (probeFeedbackId) accountFeedback(accountProbeMessage(snapshot, probeFeedbackId) ?? '');
    localQueuePage.update(snapshot);
    probeScheduler.update(snapshot);
    if (selectedAccountId && !snapshot.accounts.some(account => account.id === selectedAccountId)) {
      selectedAccountId = null;
      route = 'home';
    }
    if (dialog.open && dialogKind === 'edit-account' && editingAccountId && !editNameDirty) {
      const updatedAccount = snapshot.accounts.find(account => account.id === editingAccountId);
      const nameInput = dialog.querySelector<HTMLInputElement>('#dialog-input');
      if (updatedAccount && nameInput) {
        const identifier = displayAccountIdentifier(updatedAccount);
        const nextName = updatedAccount.name.trim() === identifier ? '' : updatedAccount.name;
        if (nameInput.value !== nextName) {
          nameInput.value = nextName;
          const hint = dialog.querySelector('#dialog-hint');
          if (hint) hint.textContent = nameHint(nextName);
        }
      }
    }
    render();
  }


  let composingAccountSearch = false;

  function singleAccountRowMarkup(account: WorkspaceSnapshot['accounts'][number], selected: string | null): string {
    const isSelected = account.id === selected;
    const runtime = snapshot?.runtimes.find(item => item.accountId === account.id);
    const { quota, museProfile } = runtime ?? {};
    const balance = quota && ['available', 'depleted', 'unlimited'].includes(quota.state) ? quotaBalance(quota) : '';
    const summary = /^(?:\d+%|无限|低余量|正常)$/.test(balance) ? balance : '';
    const extraLabel = summary && quotaCardSummary(quota).extraLabel ? quotaCardSummary(quota).extraLabel! : '';
    const presence = accountPresence(account, runtime, snapshot?.activeAccountId ?? null);
    const cooling = videoCooldownActive(runtime);
    const identifier = displayAccountIdentifier(account);
    const storedName = account.name.trim();
    const rowIdentifier = identifier || storedName;
    const name = storedName === rowIdentifier ? '' : storedName;
    const label = esc(accountLabel(account));
    const quotaTone = quotaRingSpec(quota).tone;
    const detailParts = [
      name ? `<span class="account-name">${esc(name)}</span>` : '',
      summary ? `<small class="account-probe-summary" data-tone="${quotaTone}">${esc(summary)}</small>` : '',
      extraLabel ? `<small class="account-quota-extra">${esc(extraLabel)}</small>` : '',
    ].filter(Boolean);
    const detailTitle = [name, summary, extraLabel].filter(Boolean).join(' ');
    const compactTitle = [name || rowIdentifier, summary, extraLabel, presence.label].filter(Boolean).join(' · ');
    const rowTitle = sidebarCompact ? compactTitle : [rowIdentifier, detailTitle].filter(Boolean).join(' · ');
    const unreadDot = unreadCountByAccount(inboxItems, account.id) > 0
      ? '<span class="account-unread-dot" aria-label="有未读提醒"></span>'
      : '';
    return `<div class="account-item" data-id="${esc(account.id)}"><button class="account-row ${isSelected ? 'active' : ''}" data-action="select-account" data-id="${esc(account.id)}" aria-label="打开账号 ${label}" title="${esc(rowTitle)}" ${ready ? '' : 'disabled'} ${isSelected ? 'aria-current="page"' : ''}>
        <span class="avatar-wrap">${accountAvatarWithRing(name || rowIdentifier, accountAvatarDataUrl(account, museProfile?.avatarDataUrl), quota)}<i class="presence-pip ${presence.kind}${cooling ? ' warning' : ''}" aria-hidden="true"></i></span><span class="account-copy"><span class="account-identifier" data-line="single">${esc(rowIdentifier)}${unreadDot}</span><span class="account-detail">${detailParts.join(' ')}</span></span></button>
        <button class="icon-button account-menu-trigger" data-action="account-menu" data-id="${esc(account.id)}" aria-label="${label} 的账号操作" aria-haspopup="menu" aria-expanded="false" title="${label} 的账号操作" ${ready ? '' : 'disabled'}>${icon('more')}</button></div>`;
  }

  function accountRowsMarkup(): string {
    const selected = route === 'account' ? selectedAccountId : null;
    const allAccounts = snapshot?.accounts ?? [];
    const activeAccounts = allAccounts.filter(account => !account.hibernated);
    if (!accountsExpanded) {
      const activeSelected = activeAccounts.find(account => account.id === selected);
      return activeSelected ? singleAccountRowMarkup(activeSelected, selected) : (!activeAccounts.length ? `<p class="sidebar-empty">${snapshot ? '尚无账号档案' : '等待原生连接'}</p>` : '');
    }
    const tree = buildSidebarTree(allAccounts, folderMeta, accountSearch);
    const foldersHtml = tree.folders.map(folder => {
      const containsSelected = folder.collapsed && !!selected && allAccounts.some(account => !account.hibernated && account.id === selected && normalizeGroupName(account.groupName) === folder.name);
      const safeName = esc(folder.name);
      const itemsHtml = folder.accounts.length
        ? folder.accounts.map(account => singleAccountRowMarkup(account, selected)).join('')
        : '<p class="sidebar-folder-empty">拖入账号到此分组</p>';
      return `<section class="sidebar-folder" data-folder="${safeName}" data-collapsed="${folder.collapsed}">
        <div class="sidebar-folder-header" data-folder="${safeName}" ${containsSelected ? 'data-contains-selected="true"' : ''}>
          <button type="button" class="sidebar-folder-toggle" data-action="toggle-sidebar-folder" data-folder="${safeName}" aria-expanded="${!folder.collapsed}" title="${safeName}">
            <span class="group-chevron ${folder.collapsed ? '' : 'expanded'}">${icon('chevron')}</span>
            <span class="folder-icon" aria-hidden="true">${icon('folder')}</span>
            <span class="sidebar-folder-name">${safeName}</span>
            <span class="nav-count">${folder.totalCount}</span>
          </button>
          <button type="button" class="icon-button sidebar-folder-menu-trigger" data-action="folder-menu" data-folder="${safeName}" aria-label="${safeName} 的分组操作" aria-haspopup="menu" aria-expanded="${folderMenuName === folder.name}" title="${safeName} 的分组操作" ${ready ? '' : 'disabled'}>${icon('more')}</button>
        </div>
        <div class="sidebar-folder-items" ${folder.collapsed ? 'hidden' : ''}>${itemsHtml}</div>
      </section>`;
    }).join('');
    const rootHtml = tree.rootAccounts.map(account => singleAccountRowMarkup(account, selected)).join('');
    const emptyStateHtml = activeAccounts.length && !tree.matchedCount && !tree.folders.length
      ? '<p class="sidebar-empty">没有匹配的账号</p>'
      : !activeAccounts.length && !tree.folders.length
        ? `<p class="sidebar-empty">${snapshot ? '尚无账号档案' : '等待原生连接'}</p>`
        : '';
    return `${foldersHtml}${rootHtml}${emptyStateHtml}`;
  }

  function updateFolderMeta(next: SidebarFolderMeta): void {
    folderMeta = next;
    saveFolderMeta(folderMeta);
  }

  function closeFolderMenu(): void {
    folderMenuName = null;
    const menu = sidebar.querySelector<HTMLElement>('#folder-menu');
    if (menu) {
      menu.hidden = true;
      menu.replaceChildren();
    }
    sidebar.querySelectorAll('.sidebar-folder-menu-trigger').forEach(el => el.setAttribute('aria-expanded', 'false'));
  }

  function refreshFolderMenu(): void {
    const menu = sidebar.querySelector<HTMLElement>('#folder-menu');
    if (!menu) return;
    if (!folderMenuName) {
      menu.hidden = true;
      menu.replaceChildren();
      return;
    }
    const names = collectFolderNames(snapshot?.accounts ?? [], folderMeta);
    const index = names.indexOf(folderMenuName);
    if (index === -1) {
      closeFolderMenu();
      return;
    }
    const safeName = esc(folderMenuName);
    menu.setAttribute('aria-label', `${folderMenuName} 的分组操作`);
    menu.innerHTML = `<button type="button" role="menuitem" data-action="rename-group" data-folder="${safeName}"><span>重命名分组</span><small aria-hidden="true">改名</small></button>
      <button type="button" role="menuitem" data-action="move-folder-up" data-folder="${safeName}" ${index <= 0 ? 'disabled' : ''}><span>上移分组</span><small aria-hidden="true">上移</small></button>
      <button type="button" role="menuitem" data-action="move-folder-down" data-folder="${safeName}" ${index >= names.length - 1 ? 'disabled' : ''}><span>下移分组</span><small aria-hidden="true">下移</small></button>
      <button type="button" role="menuitem" data-action="dissolve-group" data-folder="${safeName}"><span>解散分组</span><small aria-hidden="true">解散</small></button>`;
    menu.hidden = false;
    const anchor = [...sidebar.querySelectorAll<HTMLButtonElement>('.sidebar-folder-menu-trigger')].find(el => el.dataset.folder === folderMenuName);
    if (anchor) {
      anchor.setAttribute('aria-expanded', 'true');
      const bounds = sidebar.getBoundingClientRect();
      const row = anchor.getBoundingClientRect();
      const scale = sidebar.offsetHeight ? bounds.height / sidebar.offsetHeight : 1;
      const below = (row.bottom - bounds.top) / scale + 2;
      menu.style.top = `${Math.max(0, Math.min(below, Math.max(0, sidebar.clientHeight - 160)))}px`;
    }
  }

  async function saveOrganization(entries: ReturnType<typeof buildReorderOrganization>, focusAccountId?: string): Promise<boolean> {
    if (!ready || reordering || !entries) return false;
    reordering = true;
    try {
      const updated = await bridge.updateAccountOrganization(entries);
      receive(updated);
      if (focusAccountId) {
        const row = [...sidebar.querySelectorAll<HTMLButtonElement>('.account-row[data-id]')].find(el => el.dataset.id === focusAccountId);
        row?.focus();
      }
      return true;
    } catch (error) {
      showError(error);
      render();
      return false;
    } finally {
      reordering = false;
    }
  }

  async function handleAccountDrop(movedId: string, target: AccountDropTarget): Promise<void> {
    if (!snapshot || reordering) return;
    const entries = buildReorderOrganization(snapshot.accounts, folderMeta, movedId, target);
    if (!entries) return;
    await saveOrganization(entries);
  }

  async function handleKeyboardMove(accountId: string, direction: 'up' | 'down'): Promise<void> {
    if (!snapshot || reordering) return;
    const tree = buildSidebarTree(snapshot.accounts, folderMeta, accountSearch);
    const entries = buildKeyboardMoveOrganization(snapshot.accounts, folderMeta, accountId, direction, tree.visibleAccountIds);
    if (!entries) return;
    await saveOrganization(entries, accountId);
  }

  function hibernatedGroupMarkup(): string {
    const hibernated = (snapshot?.accounts ?? []).filter(account => account.hibernated);
    if (!hibernated.length) return '';
    return `<div class="hibernated-group"><button class="group-toggle" data-action="toggle-hibernated" aria-expanded="${hibernatedExpanded}" aria-controls="hibernated-list"><span class="group-chevron ${hibernatedExpanded ? 'expanded' : ''}">${icon('chevron')}</span><span class="nav-label">休眠组</span><span class="nav-count">${hibernated.length}</span></button><div id="hibernated-list" class="hibernated-list" ${hibernatedExpanded ? '' : 'hidden'}>${hibernated.map(account => `<div class="hibernated-row"><span>${esc(accountLabel(account))}</span><button type="button" class="text-button" data-action="unhibernate-account" data-id="${esc(account.id)}" ${ready ? '' : 'disabled'}>唤醒</button></div>`).join('')}</div></div>`;
  }

  function renderAccountList(): void {
    const list = sidebar.querySelector<HTMLElement>('#account-list');
    if (!list) return;
    const prevScrollTop = list.scrollTop;
    list.innerHTML = accountRowsMarkup();
    list.scrollTop = prevScrollTop;
  }

  function requestNotificationPermissionOnce(): void {
    if (typeof Notification === 'undefined' || snapshot?.settings.groupNotificationsEnabled === false) return;
    try {
      if (Notification.permission === 'default') void Notification.requestPermission().catch(() => {});
    } catch { /* Ignore unsupported Notification runtime. */ }
  }

  function handleGroupNotice(event: GroupRoomNoticeEvent): void {
    const viewingThisGroup = route === 'group-room' && selectedGroupId === event.groupId && document.visibilityState !== 'hidden';
    if (event.kind === 'card') {
      if (notifiedCardKeys.has(event.dedupeKey)) return;
      notifiedCardKeys.add(event.dedupeKey);
    } else {
      const prevAt = lastReplyNotifyAt.get(event.groupId) ?? 0;
      if (Date.now() - prevAt < 5_000) return;
      lastReplyNotifyAt.set(event.groupId, Date.now());
    }
    if (!viewingThisGroup) {
      const current = groupUnread.get(event.groupId) ?? { count: 0, alert: false };
      groupUnread.set(event.groupId, {
        count: Math.min(99, current.count + 1),
        alert: current.alert || event.kind === 'card',
      });
      renderSidebar();
    }
    if (viewingThisGroup || snapshot?.settings.groupNotificationsEnabled === false || typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;
    const body = event.kind === 'card'
      ? event.hasPopup
        ? `群聊「${event.groupName}」有连接器授权待处理`
        : event.cardKind === 'security'
          ? `群聊「${event.groupName}」有安全卡片需要本人填写`
          : `群聊「${event.groupName}」有审批卡片待确认`
      : `群聊「${event.groupName}」有成员完成回复`;
    try {
      const n = new Notification('Muse-multiple', { body, tag: `muse-group-${event.groupId}-${event.kind}` });
      n.onclick = () => {
        window.focus?.();
        selectedGroupId = event.groupId;
        groupUnread.delete(event.groupId);
        route = 'group-room';
        render();
        if (event.kind === 'card') groupRoom.openMemberDrawer(event.accountId);
        n.close?.();
      };
    } catch { /* Fail softly when system notification is unavailable. */ }
  }

  function startBgGroupMonitor(): void {
    if (bgGroupTimer !== null || disposed) return;
    bgGroupTimer = window.setInterval(() => {
      if (disposed || bgGroupPolling || !ready || route === 'group-room' || !groupsCache.length || typeof bridge.observeGroupRoom !== 'function') return;
      bgGroupPolling = true;
      void (async () => {
        try {
          for (const g of groupsCache) {
            const targets = g.members
              .map(m => {
                const acc = snapshot?.accounts.find(a => a.id === m.accountId);
                if (!acc || acc.hibernated) return null;
                const tab = snapshot?.tabs.find(t => t.accountId === m.accountId && t.purpose === 'group' && t.groupId === g.id);
                return tab && tab.loadState === 'ready' && tab.displayUrl === 'https://muse.ai'
                  ? { accountId: m.accountId, tabId: tab.id }
                  : null;
              })
              .filter((t): t is { accountId: string; tabId: string } => Boolean(t));
            if (!targets.length) continue;
            const results = await bridge.observeGroupRoom(g.id, targets);
            for (const obs of results) {
              const sigKey = `${g.id}:${obs.accountId}`;
              const cardKey = (obs.interactiveCard || obs.hasPopup)
                ? `${obs.accountId}:${obs.interactiveCard ?? ''}:${obs.hasPopup ? 1 : 0}:${obs.cardSummary}`
                : '';
              const prev = bgGroupSignatures.get(sigKey);
              bgGroupSignatures.set(sigKey, { count: obs.agentCount, text: obs.latestText, cardKey });
              if (!prev) continue;
              if (cardKey && cardKey !== prev.cardKey) {
                handleGroupNotice({
                  groupId: g.id,
                  groupName: g.name,
                  kind: 'card',
                  accountId: obs.accountId,
                  cardKind: obs.interactiveCard,
                  hasPopup: obs.hasPopup,
                  dedupeKey: cardKey,
                });
              } else if (!obs.generating && (obs.agentCount > prev.count || (obs.latestText && obs.latestText !== prev.text))) {
                handleGroupNotice({
                  groupId: g.id,
                  groupName: g.name,
                  kind: 'reply',
                  accountId: obs.accountId,
                  dedupeKey: `${sigKey}:reply:${obs.agentCount}`,
                });
              }
            }
          }
        } catch {
          /* Silent background observe retry on next interval. */
        } finally {
          bgGroupPolling = false;
        }
      })();
    }, 3500);
  }

  function groupRoomsMarkup(): string {
    const items = groupsCache.map(group => {
      const unread = groupUnread.get(group.id);
      const badge = unread && unread.count > 0
        ? `<span class="group-unread-badge ${unread.alert ? 'alert' : ''}" aria-label="${unread.alert ? '有待处理卡片' : `${unread.count} 条未读`}">${unread.alert ? '!' : unread.count}</span>`
        : `<span class="nav-count">${group.members.length}</span>`;
      return `<button type="button" class="nav-button group-room-nav ${route === 'group-room' && selectedGroupId === group.id ? 'active' : ''}" data-action="open-group-room" data-id="${esc(group.id)}" title="${esc(group.name)}" ${ready ? '' : 'disabled'}>${icon('groups')}<span class="nav-label">${esc(group.name)}</span>${badge}</button>`;
    }).join('');
    return `<div class="group-rooms-section"><div class="account-group-head"><button type="button" class="group-toggle" data-action="toggle-group-rooms" aria-expanded="${groupRoomsExpanded}" aria-controls="group-room-list"><span class="group-chevron ${groupRoomsExpanded ? 'expanded' : ''}">${icon('chevron')}</span><span class="nav-label">群聊</span><span class="nav-count">${groupsCache.length}</span></button><button type="button" class="icon-button sidebar-add-folder" data-action="create-group-room" title="新建群聊" aria-label="新建群聊" ${ready ? '' : 'disabled'}>${icon('plus')}</button></div><div id="group-room-list" class="group-room-list" ${groupRoomsExpanded ? '' : 'hidden'}>${items || '<p class="sidebar-empty">暂无群聊</p>'}</div></div>`;
  }

  function renderSidebar(): void {
    if (composingAccountSearch && document.activeElement === sidebar.querySelector('.account-search')) return;
    const prevAccountsScrollTop = sidebar.querySelector<HTMLElement>('#account-list')?.scrollTop ?? 0;
    const prevHibernatedScrollTop = sidebar.querySelector<HTMLElement>('#hibernated-list')?.scrollTop ?? 0;
    const prevSidebarBodyScrollTop = sidebar.querySelector<HTMLElement>('.sidebar-scroll')?.scrollTop ?? 0;
    const prevSidebarScrollTop = sidebar.scrollTop;
    const accounts = snapshot?.accounts ?? [];
    const menu = find<HTMLElement>('#account-menu');
    const folderMenu = find<HTMLElement>('#folder-menu');
    const inCreativeHub = CREATIVE_ROUTES.has(route);
    const inToolsHub = TOOLS_ROUTES.has(route);
    sidebar.innerHTML = `<div class="roster-header">
        <span class="roster-title">账号空间</span>
        <div class="roster-header-actions">
          <button type="button" class="roster-icon-btn" data-action="create-group" title="新建分组" aria-label="新建分组" ${ready ? '' : 'disabled'}>${icon('folder-plus')}</button>
          <button type="button" class="roster-icon-btn" data-action="add-account" title="新增账号${ready ? '' : '（需连接原生运行时）'}" aria-label="新增账号" ${ready ? '' : 'disabled'}>${icon('plus')}</button>
          <button type="button" class="roster-icon-btn collapse-button" data-action="collapse-sidebar" title="${sidebarCompact ? '展开账号栏' : '收起为头像条'}" aria-label="展开或收起侧栏" aria-expanded="${!sidebarCompact}">${icon('panel')}</button>
        </div>
      </div>
      ${accounts.length ? `<div class="sidebar-search-wrap">${icon('search')}<input class="account-search" aria-label="搜索账号标识、名称、备注、分组或标签" placeholder="搜索账号、分组或群聊…" value="${esc(accountSearch)}"><kbd class="search-kbd" aria-hidden="true">Ctrl K</kbd></div>` : ''}
      <div class="sidebar-scroll">
        <div class="account-group"><div class="account-group-head"><button class="group-toggle" data-action="toggle-accounts" aria-expanded="${accountsExpanded}" aria-controls="account-list"><span class="group-chevron ${accountsExpanded ? 'expanded' : ''}">${icon('chevron')}</span><span class="nav-label">对话</span><span class="nav-count">${snapshot ? accounts.length : '—'}</span></button></div>
        <div id="account-list" class="accounts">${accountRowsMarkup()}</div>${hibernatedGroupMarkup()}</div>
        ${groupRoomsMarkup()}
      </div>`;
    const dock = find<HTMLElement>('.app-dock');
    dock.querySelector('.dock-btn[data-action="home"]')?.classList.toggle('active', route === 'home');
    dock.querySelector('.dock-btn[data-action="dashboard"]')?.classList.toggle('active', route === 'dashboard');
    dock.querySelector('.dock-btn[data-action="open-creative-hub"]')?.classList.toggle('active', inCreativeHub);
    dock.querySelector('.dock-btn[data-action="proxy-pools"]')?.classList.toggle('active', route === 'proxy-pools');
    dock.querySelector('.dock-btn[data-action="open-tools-hub"]')?.classList.toggle('active', inToolsHub);
    dock.querySelector('.dock-btn[data-action="settings"]')?.classList.toggle('active', route === 'settings');
    sidebar.append(menu, folderMenu);
    const nextAccountList = sidebar.querySelector<HTMLElement>('#account-list');
    if (nextAccountList) nextAccountList.scrollTop = prevAccountsScrollTop;
    const nextHibernatedList = sidebar.querySelector<HTMLElement>('#hibernated-list');
    if (nextHibernatedList) nextHibernatedList.scrollTop = prevHibernatedScrollTop;
    const nextSidebarBody = sidebar.querySelector<HTMLElement>('.sidebar-scroll');
    if (nextSidebarBody) nextSidebarBody.scrollTop = prevSidebarBodyScrollTop;
    sidebar.scrollTop = prevSidebarScrollTop;
    accountMenu.refresh();
    refreshFolderMenu();
  }

  const taskInboxDialog = find<HTMLDialogElement>('.task-inbox-dialog');
  const downloadToast = find<HTMLElement>('.download-toast');

  function syncInboxBadge(): void {
    const badge = root.querySelector<HTMLElement>('[data-inbox-count]');
    if (!badge) return;
    const count = totalUnreadCount(inboxItems);
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count === 0;
  }

  function pushInboxItem(input: Parameters<typeof appendTaskInboxItem>[1]): void {
    const next = appendTaskInboxItem(inboxItems, input);
    if (next.length !== inboxItems.length || next[next.length - 1]?.id !== inboxItems[inboxItems.length - 1]?.id) {
      inboxItems = next;
      saveTaskInbox(inboxItems);
      syncInboxBadge();
    }
  }

  function renderInboxDialog(): void {
    const names = new Map((snapshot?.accounts ?? []).map(a => [a.id, accountLabel(a)]));
    taskInboxDialog.innerHTML = renderTaskInboxMarkup(inboxItems, inboxQuery, inboxUnreadOnly, names);
  }

  async function openTaskInbox(): Promise<void> {
    if (disposed || taskInboxDialog.open) return;
    await layout.setMultiSlots(null);
    await layout.setVisible(false);
    renderInboxDialog();
    taskInboxDialog.showModal();
  }

  function showDownloadToast(): void {
    downloadToast.innerHTML = `<span>网页下载已保存到设置的文件夹</span><button type="button" class="secondary" data-action="open-latest-download">打开所在文件夹</button><button type="button" class="icon-button" data-action="dismiss-download-toast" aria-label="关闭提示">${icon('close')}</button>`;
    downloadToast.hidden = false;
    if (downloadToastTimer !== null) window.clearTimeout(downloadToastTimer);
    downloadToastTimer = window.setTimeout(() => {
      downloadToast.hidden = true;
      downloadToastTimer = null;
    }, 8_000);
  }

  taskInboxDialog.addEventListener('close', () => { syncLayout(); });
  taskInboxDialog.addEventListener('input', event => {
    const target = event.target as HTMLElement;
    if (target.matches('.inbox-search')) {
      inboxQuery = (target as HTMLInputElement).value;
      renderInboxDialog();
      const input = taskInboxDialog.querySelector<HTMLInputElement>('.inbox-search');
      if (input) { input.focus(); input.setSelectionRange(inboxQuery.length, inboxQuery.length); }
    }
  });
  taskInboxDialog.addEventListener('change', event => {
    const target = event.target as HTMLElement;
    if (target.matches('.inbox-unread-toggle input[type="checkbox"]')) {
      inboxUnreadOnly = (target as HTMLInputElement).checked;
      renderInboxDialog();
    }
  });
  taskInboxDialog.addEventListener('click', event => {
    const btn = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!btn) return;
    const inboxAction = btn.dataset.inboxAction;
    if (inboxAction === 'close') { taskInboxDialog.close(); return; }
    if (inboxAction === 'mark-all-read') {
      inboxItems = markAllInboxRead(inboxItems);
      saveTaskInbox(inboxItems);
      syncInboxBadge();
      renderInboxDialog();
      renderSidebar();
      return;
    }
    const itemId = btn.dataset.inboxItemId;
    const accountId = btn.dataset.inboxAccountId;
    const groupId = btn.dataset.inboxGroupId;
    if (itemId) {
      inboxItems = markInboxItemRead(inboxItems, itemId);
      saveTaskInbox(inboxItems);
      syncInboxBadge();
      taskInboxDialog.close();
      if (groupId) {
        selectedGroupId = groupId;
        groupUnread.delete(groupId);
        route = 'group-room';
        void layout.setMultiSlots(null);
        void layout.setVisible(false);
        render();
      } else if (accountId) {
        void selectAccount(accountId);
      }
    }
  });

  function renderSlowLoadBanner(): void {
    const state = route === 'account' ? slowLoadBannerState(currentTab()) : null;
    const visible = Boolean(state);
    if (!state) {
      slowLoadBanner.hidden = true;
      slowLoadBanner.replaceChildren();
    } else {
      const stages: Array<{ key: string; label: string }> = [
        { key: 'proxy', label: '代理/网络' },
        { key: 'page', label: '页面加载' },
        { key: 'session', label: '会话就绪' },
      ];
      const pills = `<span class="slow-load-stages">${stages.map(s => `<span class="stage-pill${state.diagnosticStage === s.key ? ' is-active' : ''}">${s.label}</span>`).join('')}</span>`;
      const actions = state.showActions
        ? `<div class="slow-load-actions"><button type="button" class="secondary" data-action="reload">重新加载</button><button type="button" class="secondary" data-action="reconnect-account">重新连接</button><button type="button" class="secondary" data-action="clear-proxy-reconnect">清空代理直连</button><button type="button" class="secondary" data-action="proxy-pools">检查代理</button></div>`
        : '';
      slowLoadBanner.className = `slow-load-banner stage-${state.stage}`;
      slowLoadBanner.innerHTML = `${pills}<span>${esc(state.message)}</span>${actions}`;
      slowLoadBanner.hidden = false;
      if (state.showActions && selectedAccountId && currentTab()) {
        pushInboxItem({
          accountId: selectedAccountId,
          kind: 'slow_load',
          safeTitle: `页面冷加载超过 ${state.elapsedSec}s，可检查网络或代理`,
          dedupeKey: `slow:${currentTab()!.id}`,
        });
      }
    }
    if (visible !== lastSlowBannerVisible) {
      lastSlowBannerVisible = visible;
      syncLayout();
    }
  }

  function syncSlowLoadTimer(): void {
    const shouldTick = !disposed && route === 'account' && currentTab()?.loadState === 'loading';
    if (shouldTick && slowLoadTimer === null) {
      slowLoadTimer = window.setInterval(() => {
        if (disposed) return;
        renderSlowLoadBanner();
      }, 1000);
    } else if (!shouldTick && slowLoadTimer !== null) {
      window.clearInterval(slowLoadTimer);
      slowLoadTimer = null;
    }
  }

  function renderBrowser(): void {
    const accountTabs = snapshot?.tabs.filter(tab => tab.accountId === selectedAccountId) ?? [];
    const active = currentTab();
    tabs.innerHTML = accountTabStrip(snapshot, selectedAccountId);
    const activeRuntime = snapshot?.runtimes.find(rt => rt.accountId === selectedAccountId);
    const needQuickSwitch = Boolean(
      activeRuntime && (
        activeRuntime.quota?.quotaTier === 'depleted'
        || activeRuntime.quota?.quotaTier === 'low'
        || videoCooldownActive(activeRuntime)
      ),
    );
    const bestAlt = needQuickSwitch
      ? pickBestAvailableAccount(snapshot, selectedAccountId, { preferVideo: videoCooldownActive(activeRuntime) })
      : null;
    const quickSwitchHtml = bestAlt
      ? `<button type="button" class="secondary quick-switch-btn" data-action="switch-available-account" data-account-id="${esc(bestAlt.id)}">切可用号 · ${esc(accountLabel(bestAlt))}</button>`
      : '';
    const noticeBase = accountRequestNotice(snapshot, selectedAccountId);
    const notice = [noticeBase, quickSwitchHtml].filter(Boolean).join(' ');
    if (accountNotice.innerHTML !== notice) accountNotice.innerHTML = notice;
    accountNotice.hidden = !notice;
    const latestDl = [...(snapshot?.diagnostics ?? [])].reverse().find(d => d.code === 'download_saved');
    if (latestDl && latestDl.id > lastSavedDownloadDiagId) {
      if (lastSavedDownloadDiagId > 0) {
        showDownloadToast();
        pushInboxItem({
          accountId: latestDl.accountId ?? selectedAccountId ?? 'system',
          kind: 'download',
          safeTitle: '网页下载已保存到设置的文件夹',
          dedupeKey: `dl:${latestDl.id}`,
        });
      }
      lastSavedDownloadDiagId = latestDl.id;
    }
    if (lastAddressTab !== (active?.id ?? null) || document.activeElement !== address) {
      address.value = active?.displayUrl === 'about:blank' ? '' : active?.displayUrl ?? '';
    }
    lastAddressTab = active?.id ?? null;
    address.disabled = !ready || !selectedAccountId;
    find<HTMLButtonElement>('.address-form button[type="submit"]').disabled = address.disabled;
    find<HTMLButtonElement>('[data-action="close-all-tabs"]').disabled = !ready || !selectedAccountId || !accountTabs.length;
    find<HTMLButtonElement>('[data-action="back"]').disabled = !ready || !active;
    find<HTMLButtonElement>('[data-action="forward"]').disabled = !ready || !active;
    find<HTMLButtonElement>('[data-action="reload"]').disabled = !ready || !active;
    find<HTMLButtonElement>('[data-action="stop"]').disabled = !ready || active?.loadState !== 'loading';
    find<HTMLButtonElement>('[data-action="new-tab"]').disabled = !ready || !selectedAccountId;
    find('.load-status').textContent = active ? ({ loading: '加载中', ready: '页面就绪', error: '加载失败' })[active.loadState] : '无网页';
    renderSlowLoadBanner();
    syncSlowLoadTimer();
    placeholder.hidden = !!active && snapshot?.activeAccountId === selectedAccountId;
    if (!placeholder.hidden) placeholder.innerHTML = browserEmptyState(accountTabs.length > 0, ready);
  }


  function renderConsole(): void {
    const diagnostics = (snapshot?.diagnostics ?? []).filter(item => item.id > clearedThrough && (consoleLevel === 'all' || item.level === consoleLevel)).slice(-200);
    const audit = auditRecords.filter(item => item.sequence > clearedAuditThrough && (consoleLevel === 'all' || (consoleLevel === 'error' && item.outcome === 'failed') || (consoleLevel === 'warn' && ['started', 'unknown'].includes(item.outcome)) || (consoleLevel === 'info' && ['requested', 'succeeded'].includes(item.outcome)))).slice(-200);
    const rows: string[] = diagnostics.map(item => `<div class="log-row ${esc(item.level)}"><time>${esc(new Date(item.timestamp).toLocaleTimeString('zh-CN', { hour12: false }))}</time><span class="log-level">${esc(item.level.toUpperCase())}</span><code>${esc(item.code)}</code><span>${esc(item.safeMessage)}</span></div>`);
    rows.push(...audit.map(item => `<div class="log-row ${item.outcome === 'failed' ? 'error' : 'info'}"><time>${esc(new Date(item.timestamp).toLocaleTimeString('zh-CN', { hour12: false }))}</time><span class="log-level">AUDIT</span><code>${esc(item.action)}</code><span>${esc(item.outcome)}${item.errorCode ? ` · ${esc(item.errorCode)}` : ''}${item.accountIndex ? ` · 账号序号 ${item.accountIndex}` : ''}</span></div>`));
    if (!auditAvailable) rows.unshift('<div class="log-row error"><time>—</time><span class="log-level">ERROR</span><code>audit_log_unavailable</code><span>本机操作审计不可用；原文件已保留，后续操作不会伪造成功。</span></div>');
    if (layoutNotice) rows.push(`<div class="log-row warn"><time>—</time><span class="log-level">WARN</span><code>layout_rejected</code><span>${esc(layoutNotice)}</span></div>`);
    logs.innerHTML = rows.length ? rows.join('') : '<p class="logs-empty">暂无符合条件的原生安全诊断或脱敏操作审计。不会记录输入的地址、密码或验证码。</p>';
  }

  function render(): void {
    if (disposed) return;
    if (route !== 'device-transfer') deviceTransferPage.hide();
    if (route !== 'groups') groupsPage.hide();
    if (route !== 'task-history') taskHistoryPage.hide();
    if (route !== 'local-queue') localQueuePage.hide();
    renderSidebar();
    const preferences = snapshot?.settings;
    const resolvedTheme = currentResolvedTheme();
    shell.dataset.theme = resolvedTheme;
    shell.style.colorScheme = resolvedTheme;
    const lightBtn = find<HTMLButtonElement>('[data-action="switch-theme-light"]');
    const darkBtn = find<HTMLButtonElement>('[data-action="switch-theme-dark"]');
    lightBtn.classList.toggle('active', resolvedTheme === 'light');
    lightBtn.setAttribute('aria-pressed', String(resolvedTheme === 'light'));
    darkBtn.classList.toggle('active', resolvedTheme === 'dark');
    darkBtn.setAttribute('aria-pressed', String(resolvedTheme === 'dark'));
    shell.style.zoom = preferences ? `${preferences.uiZoomPercent}%` : '100%';
    // Account WebViews live outside this host. Detach the old page so returning runs its mount path.
    if (route === 'account' && !page.hidden) page.replaceChildren();
    page.hidden = route === 'account';
    browser.hidden = route !== 'account';
    page.classList.toggle('group-room-host', route === 'group-room');
    const hubBar = find<HTMLElement>('.hub-tabs-bar');
    const activeHub: HubId | null = CREATIVE_ROUTES.has(route) ? 'creative' : TOOLS_ROUTES.has(route) ? 'tools' : null;
    if (activeHub) {
      hubBar.hidden = false;
      hubBar.setAttribute('aria-label', activeHub === 'creative' ? '创意台子页面' : '本机工具子页面');
      hubBar.innerHTML = renderHubTabs(activeHub, route);
    } else {
      hubBar.hidden = true;
      hubBar.replaceChildren();
    }
    if (route === 'creative-image' || route === 'creative-video') {
      studio.show(route === 'creative-image' ? 'image' : 'video', ready, snapshot?.accounts.length ?? 0, snapshot);
    } else {
      studio.show(null, ready, snapshot?.accounts.length ?? 0, snapshot);
      if (route === 'group-room') {
        const activeGroup = groupsCache.find(g => g.id === selectedGroupId) ?? null;
        if (page.firstElementChild !== groupRoom.element) groupRoom.show(activeGroup, snapshot, ready);
        else groupRoom.update(activeGroup, snapshot, ready);
      } else if (route === 'video-canvas') videoCanvas.show(ready);
      else if (route === 'groups') groupsPage.show(snapshot?.accounts ?? []);
      else if (route === 'device-transfer') {
        if (page.firstElementChild !== deviceTransferPage.element) void deviceTransferPage.show(snapshot).catch(showError);
        else deviceTransferPage.update(snapshot);
      }
      else if (route === 'proxy-pools') proxyPoolsPage.show(snapshot?.accounts ?? []);
      else if (route === 'account-organizer') {
        if (page.firstElementChild !== accountOrganizer.element) void accountOrganizer.show(snapshot?.accounts ?? []).catch(showError);
      }
      else if (route === 'task-history') {
        void taskHistoryPage.show(snapshot?.accounts ?? []).catch(showError);
      } else if (route === 'creative-library') {
        if (page.firstElementChild !== creativeLibraryPage.element) void creativeLibraryPage.show().catch(showError);
      } else if (route === 'local-queue') {
        if (page.firstElementChild !== localQueuePage.element) void localQueuePage.show().catch(showError);
      } else if (route === 'home') page.innerHTML = homePage(snapshot, ready);
      else if (route === 'dashboard') page.innerHTML = dashboardPage(snapshot, ready, dashboardQuotaRefresh, dashboardAuditReport, dashboardAuditRunning, dashboardMemoryMetrics, dashboardMemoryLoading);
      else if (route === 'settings') {
        page.innerHTML = settingsPage(snapshot, updateStatus, quickThemeOverride, updateInfo);
        page.querySelector('.update-status')?.setAttribute('id', 'update-status');
        const check = page.querySelector<HTMLButtonElement>('[data-action="check-updates"]');
        if (check) check.disabled = !snapshot || checkingUpdates;
      }
    }
    renderBrowser();
    for (const kind of ['docs', 'github']) {
      const button = find<HTMLButtonElement>(`.app-dock [data-action="${kind}"]`);
      button.disabled = !ready;
      button.title = ready ? '通过原生固定链接在系统浏览器打开' : '需连接原生运行时；不使用浏览器外链替代';
    }
    renderConsole();
    syncLayout();
  }

  async function perform(action: WorkspaceAction): Promise<boolean> {
    if (!ready || busy || disposed) return false;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      const result = await bridge.action(action);
      if (action.type === 'switchHighestQuotaAccount') {
        selectedAccountId = result.activeAccountId;
        route = selectedAccountId ? 'account' : 'dashboard';
      }
      receive(result);
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      busy = false;
      root.setAttribute('aria-busy', 'false');
    }
  }

  async function checkForUpdates(): Promise<void> {
    if (checkingUpdates) return;
    checkingUpdates = true;
    verifiedUpdate = null;
    updateStatus = '正在检查 GitHub Releases…';
    const statusNode = updateStatusNode();
    if (statusNode) statusNode.textContent = updateStatus;
    updateButton()?.setAttribute('disabled', '');
    try {
      updateInfo = await checkLatestReleaseInfo();
      updateStatus = updateInfo.summary;
    } catch {
      updateInfo = null;
      updateStatus = '检查更新失败，请稍后重试。';
    } finally {
      checkingUpdates = false;
      if (!disposed) {
        const statusNode = updateStatusNode();
        if (statusNode) statusNode.textContent = updateStatus;
        const detailsNode = page.querySelector<HTMLElement>('#update-details');
        if (detailsNode) detailsNode.innerHTML = renderUpdateDetails(updateInfo, verifiedUpdate);
        updateButton()?.removeAttribute('disabled');
      }
    }
  }

  function updateStatusNode(): HTMLElement | null { return page.querySelector('#update-status'); }
  function updateButton(): HTMLButtonElement | null { return page.querySelector<HTMLButtonElement>('[data-action="check-updates"]'); }

  async function navigatePage(next: Route): Promise<void> {
    if (busy || openingDialog) return;
    // Hide before local UI replaces the content area; a child WebView is not a DOM layer.
    try {
      await layout.setVisible(false);
      probeFeedbackId = null;
      accountFeedback();
      route = next;
      render();
    } catch (error) { showLayoutError(error); }
  }

  async function selectAccount(accountId: string): Promise<void> {
    if (!ready || busy || !snapshot?.accounts.some(account => account.id === accountId)) return;
    try {
      await layout.setActiveGroupId(null);
      await layout.setMultiSlots(null);
      await layout.setVisible(false);
      probeFeedbackId = null;
      accountFeedback();
      if (await perform({ type: 'activateAccount', accountId })) {
        selectedAccountId = accountId;
        route = 'account';
        const nextInbox = markAccountInboxRead(inboxItems, accountId);
        if (nextInbox.some((it, i) => it.read !== inboxItems[i]?.read)) {
          inboxItems = nextInbox;
          saveTaskInbox(inboxItems);
          syncInboxBadge();
        }
      }
      render();
    } catch (error) { showLayoutError(error); }
  }
  async function openDialog(kind: 'account' | 'tab' | 'edit-account' | 'create-group' | 'rename-group' | 'move-group' | 'group-room-edit', targetId?: string): Promise<void> {
    if (!ready || busy || dialog.open || openingDialog) return;
    openingDialog = true;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      await layout.setMultiSlots(null);
      await layout.setVisible(false);
      if (disposed) return;
      dialogKind = kind;
      if (kind === 'group-room-edit') {
        editingGroupId = targetId ?? null;
        const existing = editingGroupId ? groupsCache.find(g => g.id === editingGroupId) : undefined;
        const currentMembers = new Set(existing?.members.map(m => m.accountId) ?? []);
        const accountsHtml = (snapshot?.accounts ?? []).map(acc =>
          `<label class="folder-choice"><input type="checkbox" name="groupMember" value="${esc(acc.id)}" ${currentMembers.has(acc.id) ? 'checked' : ''}><span>${esc(accountLabel(acc))}${acc.hibernated ? '（休眠）' : ''}</span></label>`
        ).join('');
        dialog.innerHTML = `<form class="dialog-form" novalidate><header><span class="eyebrow">GROUP CHAT</span><button type="button" class="icon-button" data-action="close-dialog" aria-label="取消">${icon('close')}</button></header>
          <h2 id="dialog-title">${existing ? '管理群聊成员' : '新建群聊'}</h2>
          <p>每个成员在群内使用独立的真实 Muse 页面，审批卡、安全卡片与连接器均直接原生填写。</p>
          <label for="dialog-input">群聊名称（必填）</label><input id="dialog-input" name="groupRoomName" value="${esc(existing?.name ?? '')}" maxlength="64" required autocomplete="off" spellcheck="false" placeholder="例如：核心研发群">
          <label>选择群成员（建议 2–6 个账号）</label><div class="folder-choice-list">${accountsHtml || '<p class="sidebar-empty">请先添加 Muse 账号</p>'}</div>
          <p id="dialog-error" class="input-error" role="alert"></p>
          <footer>${existing ? '<button type="button" class="danger-button" data-action="delete-group-room">删除群聊</button>' : ''}<button type="button" class="secondary" data-action="close-dialog">取消</button><button class="primary" type="submit">${existing ? '保存群聊' : '创建并进入'}</button></footer></form>`;
        dialog.showModal();
        find<HTMLInputElement>('#dialog-input').focus();
        return;
      }
      if (kind === 'create-group' || kind === 'rename-group') {
        folderDialogName = kind === 'rename-group' ? (targetId ?? null) : null;
        if (kind === 'rename-group' && !folderDialogName) return;
        const prefill = kind === 'rename-group' ? folderDialogName! : '';
        dialog.innerHTML = `<form class="dialog-form" novalidate><header><span class="eyebrow">ACCOUNT FOLDER</span><button type="button" class="icon-button" data-action="close-dialog" aria-label="取消">${icon('close')}</button></header>
          <h2 id="dialog-title">${kind === 'rename-group' ? '重命名分组' : '新建分组'}</h2>
          <p>${kind === 'rename-group' ? '会同步更新该分组下所有账号（含休眠账号）的分组名称，不影响登录资料。' : '创建类似浏览器书签的账号文件夹，拖入账号或通过账号菜单归组。'}</p>
          <label for="dialog-input">分组名称（必填）</label><input id="dialog-input" name="folderName" value="${esc(prefill)}" maxlength="64" required autocomplete="off" spellcheck="false" aria-invalid="false" aria-describedby="dialog-hint dialog-error">
          <small id="dialog-hint">最多 64 个字符，不能包含控制字符。</small><p id="dialog-error" class="input-error" role="alert"></p>
          <footer><button type="button" class="secondary" data-action="close-dialog">取消</button><button class="primary" type="submit">${kind === 'rename-group' ? '保存名称' : '创建分组'}</button></footer></form>`;
        dialog.showModal();
        find<HTMLInputElement>('#dialog-input').focus();
        return;
      }
      if (kind === 'move-group') {
        const account = snapshot?.accounts.find(item => item.id === targetId);
        if (!account || !snapshot) return;
        moveGroupAccountId = account.id;
        const currentGroup = normalizeGroupName(account.groupName) ?? '';
        const folders = collectFolderNames(snapshot.accounts, folderMeta);
        const optionsHtml = [
          `<label class="folder-choice"><input type="radio" name="targetFolder" value="" ${currentGroup === '' ? 'checked' : ''}><span>移出分组（留在顶层）</span></label>`,
          ...folders.map(name => `<label class="folder-choice"><input type="radio" name="targetFolder" value="${esc(name)}" ${currentGroup === name ? 'checked' : ''}><span>${esc(name)}</span></label>`),
        ].join('');
        dialog.innerHTML = `<form class="dialog-form" novalidate><header><span class="eyebrow">MOVE ACCOUNT</span><button type="button" class="icon-button" data-action="close-dialog" aria-label="取消">${icon('close')}</button></header>
          <h2 id="dialog-title">移至分组</h2>
          <p>账号「${esc(accountLabel(account))}」：选择目标分组，或新建分组并直接移入。</p>
          <div class="folder-choice-list" role="radiogroup" aria-label="目标分组">${optionsHtml}</div>
          <label for="dialog-input">或新建并移入（可选）</label><input id="dialog-input" name="newFolderName" maxlength="64" placeholder="留空则使用上方选择" autocomplete="off" spellcheck="false" aria-invalid="false" aria-describedby="dialog-hint dialog-error">
          <small id="dialog-hint">仅变更分组归属，不改变账号稳定标识与登录状态。</small><p id="dialog-error" class="input-error" role="alert"></p>
          <footer><button type="button" class="secondary" data-action="close-dialog">取消</button><button class="primary" type="submit">确认移动</button></footer></form>`;
        dialog.showModal();
        find<HTMLInputElement>('#dialog-input').focus();
        return;
      }
      editingAccountId = kind === 'edit-account' ? targetId ?? null : null;
      editNameDirty = false;
      const editing = kind === 'edit-account';
      const account = editing ? snapshot?.accounts.find(item => item.id === editingAccountId) : undefined;
      const runtime = editing ? snapshot?.runtimes.find(item => item.accountId === editingAccountId) : undefined;
      if (editing && !account) return;
      const accountDialog = kind !== 'tab';
      const identifier = account ? displayAccountIdentifier(account) : '';
      const name = account?.name.trim() === identifier ? '' : account?.name ?? '';
      const identifierField = accountDialog ? `<label for="dialog-account">账号（必填）</label><input id="dialog-account" name="accountIdentifier" value="${esc(identifier)}" required maxlength="254" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" aria-invalid="false" aria-describedby="identifier-hint"><small id="identifier-hint">本机账号标识，例如邮箱。请勿填写密码或验证码。</small>` : '';
      dialog.innerHTML = `<form class="dialog-form" novalidate><header><span class="eyebrow">${accountDialog ? 'LOCAL ACCOUNT' : 'NEW TAB'}</span><button type="button" class="icon-button" data-action="close-dialog" aria-label="取消">${icon('close')}</button></header>
        <h2 id="dialog-title">${editing ? '编辑账号' : accountDialog ? '添加 Muse 账号' : '新建网页标签'}</h2>
        <p>${accountDialog ? '修改本机资料不会更换账号的浏览资料。' : '网页在当前账号的原生浏览资料中打开，仅支持 HTTP / HTTPS。'}</p>
        ${identifierField}<label for="dialog-input">${accountDialog ? '名称（可选）' : '网页地址（必填）'}</label><input id="dialog-input" name="${accountDialog ? 'name' : 'value'}" ${accountDialog ? `value="${esc(name)}" placeholder="可由探测账号自动更新" maxlength="80"` : 'value="https://muse.ai/" required'} autocomplete="off" spellcheck="false" aria-invalid="false" aria-describedby="dialog-hint">
        ${accountDialog ? `<label for="dialog-note">备注（可选）</label><textarea id="dialog-note" name="note" maxlength="2000" rows="3" aria-describedby="dialog-error">${esc(account?.note ?? '')}</textarea>` : ''}
        <small id="dialog-hint">${accountDialog ? nameHint(name) : '也可使用 http://127.0.0.1:4317 验证本地合成站点。'}</small><p id="dialog-error" class="input-error" role="alert"></p>
        <footer>${editing && runtime?.lifecycle === 'background' ? '<button type="button" class="secondary" data-action="sleep-account">休眠账号</button>' : ''}${editing ? '<button type="button" class="danger-button" data-action="delete-account">删除此账号</button>' : ''}<button type="button" class="secondary" data-action="close-dialog">取消</button><button class="primary" type="submit">${editing ? '保存修改' : accountDialog ? '创建账号档案' : '打开标签'}</button></footer></form>`;
      dialog.showModal();
      find<HTMLInputElement>(accountDialog ? '#dialog-account' : '#dialog-input').focus();
    } catch (error) { showLayoutError(error); }
    finally {
      openingDialog = false;
      syncLayout();
    }
  }

  async function openUrl(url: string): Promise<void> {
    if (!selectedAccountId) return;
    await perform({ type: 'createTab', accountId: selectedAccountId, url });
  }
  async function waitForProbeResult(accountId: string, tabId: string, kind: 'session' | 'profile' | 'quota'): Promise<void> {
    const deadline = Date.now() + ({ session: 16_000, profile: 21_000, quota: 26_000 }[kind]);
    while (!disposed && Date.now() < deadline) {
      const runtime = snapshot?.runtimes.find(item => item.accountId === accountId);
      if (!snapshot?.tabs.some(tab => tab.id === tabId && tab.accountId === accountId)) return;
      const checking = kind === 'session' ? runtime?.sessionStatus === 'checking'
        : kind === 'profile' ? runtime?.profileStatus === 'checking'
          : runtime?.quota?.state === 'checking';
      if (!checking) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  function probeErrorCode(accountId: string, kind: 'session' | 'profile' | 'quota'): string | undefined {
    const runtime = snapshot?.runtimes.find(item => item.accountId === accountId);
    if (!runtime) return 'not_found';
    if (kind === 'session') {
      if (runtime.sessionStatus === 'confirmed') return undefined;
      if (runtime.sessionStatus === 'checking') return 'timeout';
      if (runtime.sessionStatus === 'reauthRequired') return 'reauth';
      if (runtime.probeMessage?.includes('超时')) return 'timeout';
      if (runtime.probeMessage?.includes('网络')) return 'network';
      return runtime.sessionStatus === 'unavailable' ? 'unsupported' : 'probe_failed';
    }
    if (kind === 'profile') {
      if (runtime.profileStatus === 'available') return undefined;
      if (runtime.profileStatus === 'checking') return 'timeout';
      if (runtime.profileMessage?.includes('超时')) return 'timeout';
      if (runtime.profileMessage?.includes('网络')) return 'network';
      return runtime.profileStatus === 'missing' ? 'unsupported' : 'probe_failed';
    }
    const quota = runtime.quota;
    if (!quota || quota.state === 'checking') return 'timeout';
    if (quota.state !== 'unknown') return undefined;
    const message = quota.safeMessage ?? '';
    if (message.includes('原生 25 秒')) return 'native_timeout';
    return message.includes('超时') ? 'timeout' : message.includes('重新认证') ? 'reauth' : message.includes('页面') ? 'unsupported' : 'network';
  }

  async function recordProbeResult(accountId: string, kind: 'session' | 'profile' | 'quota'): Promise<void> {
    const code = probeErrorCode(accountId, kind);
    await recordAudit(`probe:${kind}`, code ? 'failed' : 'succeeded', code);
  }

  function performQueued(action: WorkspaceAction): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      while (busy && !disposed) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return perform(action);
    };
    const task = actionQueue.then(run, run);
    actionQueue = task.catch(() => {});
    return task;
  }

  async function runFullAccountProbe(accountId: string, tabId: string): Promise<{ failed: boolean }> {
    // Session, VM wake (when stopped), profile and quota run sequentially per tab; different accounts run in parallel.
    let failed = false;
    const sessionSent = await performQueued({ type: 'checkAccountSession', accountId, tabId });
    await waitForProbeResult(accountId, tabId, 'session');
    await recordProbeResult(accountId, 'session');
    if (!sessionSent || probeErrorCode(accountId, 'session')) failed = true;
    const afterSession = snapshot?.runtimes.find(item => item.accountId === accountId);
    if (afterSession?.sessionStatus === 'reauthRequired') {
      return { failed: true };
    }
    if (afterSession?.sessionStatus === 'confirmed' && afterSession.vmState === 'STOPPED') {
      const wakeSent = await performQueued({ type: 'wakeAccountVm', accountId, tabId });
      await waitForProbeResult(accountId, tabId, 'session');
      await recordProbeResult(accountId, 'session');
      if (!wakeSent || probeErrorCode(accountId, 'session')) failed = true;
    }
    for (const probe of [
      { type: 'detectAccountProfile', accountId, tabId },
      { type: 'refreshQuota', accountId, tabId },
    ] as const) {
      const sent = await performQueued(probe);
      const kind = probe.type === 'detectAccountProfile' ? 'profile' : 'quota';
      await waitForProbeResult(accountId, tabId, kind);
      await recordProbeResult(accountId, kind);
      if (!sent || probeErrorCode(accountId, kind)) failed = true;
    }
    return { failed };
  }

  async function onClick(event: MouseEvent): Promise<void> {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-action]');
    if (!button || button.disabled || !root.contains(button)) return;
    const action = button.dataset.action;
    if (action && action !== 'delete-audit-log') void recordAudit(`ui:${action}`);
    if (action === 'home' || action === 'dashboard' || action === 'settings') return navigatePage(action);
    if (action === 'switch-theme-light' || action === 'switch-theme-dark') {
      const nextTheme = action === 'switch-theme-dark' ? 'dark' : 'light';
      quickThemeOverride = nextTheme;
      render();
      if (ready && snapshot) {
        const { customDownloadFolder: _ignored, ...restSettings } = snapshot.settings;
        const ok = await perform({ type: 'updateSettings', settings: { ...restSettings, theme: nextTheme } });
        if (ok) quickThemeOverride = null;
      }
      return;
    }
    if (action === 'open-creative-hub') return navigatePage(lastCreativeRoute);
    if (action === 'open-tools-hub') return navigatePage(lastToolsRoute);
    if (action && ['creative-image', 'creative-video', 'video-canvas', 'groups', 'proxy-pools', 'account-organizer', 'task-history', 'creative-library', 'local-queue', 'device-transfer'].includes(action)) {
      if (CREATIVE_ROUTES.has(action as Route)) lastCreativeRoute = action as CreativeRoute;
      if (TOOLS_ROUTES.has(action as Route)) lastToolsRoute = action as ToolsRoute;
      return navigatePage(action as Route);
    }
    if (action === 'refresh-quota') {
      const accountId = button.dataset.id;
      const runtime = accountId ? snapshot?.runtimes.find(item => item.accountId === accountId) : null;
      const tab = runtime?.activeTabId ? snapshot?.tabs.find(item => item.id === runtime.activeTabId && item.accountId === accountId) : null;
      if (!accountId || !tab || !isReadyMuseTab(tab)) {
        showError({ safeMessage: '请先打开此账号的 Muse 主站标签，等页面就绪后再刷新额度。' });
        return;
      }
      await perform({ type: 'refreshQuota', accountId, tabId: tab.id });
      await waitForProbeResult(accountId, tab.id, 'quota');
      await recordProbeResult(accountId, 'quota');
      return;
    }
    if (action === 'switch-highest-quota') {
      const fromAccount = snapshot?.activeAccountId ?? null;
      if (fromAccount && bridge.available) {
        const draft = await bridge.accountReadComposerDraft(fromAccount).catch(() => null);
        if (draft && draft.trim()) {
          await navigator.clipboard?.writeText(draft).catch(() => undefined);
          pushInboxItem({
            accountId: fromAccount,
            kind: 'reply',
            safeTitle: '已复制未发送草稿到剪贴板，切入新号后按 Ctrl+V 粘贴',
          });
        }
      }
      await perform({ type: 'switchHighestQuotaAccount' });
      return;
    }
    if (action === 'export-redacted-diagnostics') {
      const statusEl = page.querySelector<HTMLElement>('#update-status');
      if (statusEl) statusEl.textContent = '正在导出脱敏诊断包…';
      try {
        const path = await bridge.exportRedactedDiagnostics();
        if (statusEl) statusEl.textContent = `已导出脱敏诊断包：${path}`;
      } catch (err) {
        if (statusEl) statusEl.textContent = safeError(err);
      }
      return;
    }
    if (action === 'refresh-all-quotas') {
      if (!ready || (dashboardQuotaRefresh && !dashboardQuotaRefresh.done)) return;
      const targets = quotaRefreshTargets(snapshot);
      if (!targets.length) return;
      dashboardQuotaRefresh = { mode: 'quota', completed: 0, total: targets.length, failed: 0, done: false };
      render();
      await Promise.all(targets.map(async target => {
        const sent = await performQueued({ type: 'refreshQuota', ...target });
        await waitForProbeResult(target.accountId, target.tabId, 'quota');
        await recordProbeResult(target.accountId, 'quota');
        dashboardQuotaRefresh!.completed++;
        if (!sent || probeErrorCode(target.accountId, 'quota')) dashboardQuotaRefresh!.failed++;
        if (!disposed) render();
      }));
      dashboardQuotaRefresh.done = true;
      if (!disposed) render();
      return;
    }
    if (action === 'batch-probe-accounts') {
      if (!ready || (dashboardQuotaRefresh && !dashboardQuotaRefresh.done)) return;
      const targets = quotaRefreshTargets(snapshot).filter(target => {
        const runtime = snapshot?.runtimes.find(item => item.accountId === target.accountId);
        return runtime?.sessionStatus !== 'checking' && runtime?.profileStatus !== 'checking';
      });
      if (!targets.length) return;
      dashboardQuotaRefresh = { mode: 'probe', completed: 0, total: targets.length, failed: 0, done: false };
      render();
      await Promise.all(targets.map(async target => {
        const { failed } = await runFullAccountProbe(target.accountId, target.tabId);
        dashboardQuotaRefresh!.completed++;
        if (failed) dashboardQuotaRefresh!.failed++;
        if (!disposed) render();
      }));
      dashboardQuotaRefresh.done = true;
      if (!disposed) render();
      return;
    }
    if (action === 'toggle-hibernated') { hibernatedExpanded = !hibernatedExpanded; renderSidebar(); return; }
    if (action === 'unhibernate-account' && button.dataset.id) {
      await perform({ type: 'setAccountHibernated', accountId: button.dataset.id, hibernated: false });
      return;
    }
    if (action === 'clear-video-cooldown' && button.dataset.id) {
      await perform({ type: 'clearVideoCooldown', accountId: button.dataset.id });
      return;
    }
    if (action === 'audit-open-account' && button.dataset.id) {
      return selectAccount(button.dataset.id);
    }
    if (action === 'audit-sleep-account' && button.dataset.id) {
      const account = snapshot?.accounts.find(item => item.id === button.dataset.id);
      if (!account || !window.confirm(`休眠账号「${accountLabel(account)}」以释放内存？仅关闭网页视图，保留登录资料。`)) return;
      await perform({ type: 'sleepAccount', accountId: account.id, automatic: false });
      dashboardAuditReport = buildAccountHealthAudit(snapshot, null, null, [], Date.now(), dashboardMemoryMetrics);
      render();
      return;
    }
    if (action === 'refresh-memory-metrics') {
      await refreshMemoryMetrics();
      return;
    }
    if (action === 'sleep-high-memory-accounts') {
      await sleepHighMemoryIdleAccounts();
      return;
    }
    if (action === 'audit-probe-account' && button.dataset.id && button.dataset.tabId) {
      await runFullAccountProbe(button.dataset.id, button.dataset.tabId);
      if (dashboardAuditReport) {
        dashboardAuditReport = buildAccountHealthAudit(snapshot, null, null, [], Date.now(), dashboardMemoryMetrics);
        render();
      }
      return;
    }
    if (action === 'run-account-audit') {
      if (!ready || dashboardAuditRunning) return;
      dashboardAuditRunning = true;
      render();
      try {
        const [proxySnap, envDiag, memorySnap] = await Promise.all([
          typeof bridge.proxyPools === 'function' ? bridge.proxyPools().catch(() => null) : Promise.resolve(null),
          typeof bridge.proxyEnvDiagnostics === 'function' ? bridge.proxyEnvDiagnostics().catch(() => null) : Promise.resolve(null),
          typeof bridge.memoryMetrics === 'function' ? bridge.memoryMetrics().catch(() => null) : Promise.resolve(null),
        ]);
        if (memorySnap) dashboardMemoryMetrics = memorySnap;
        const boundNodeIds = new Set(
          (proxySnap?.routes ?? [])
            .map(route => route.selectedNodeId)
            .filter((id): id is string => Boolean(id)),
        );
        const nodesToTest = (proxySnap?.pools ?? [])
          .flatMap(pool => pool.nodes)
          .filter(node => boundNodeIds.has(node.id))
          .slice(0, 8);
        const speedResults = nodesToTest.length && typeof bridge.testProxyNodes === 'function'
          ? await bridge.testProxyNodes(nodesToTest).catch(() => [])
          : [];
        dashboardAuditReport = buildAccountHealthAudit(snapshot, proxySnap, envDiag, speedResults, Date.now(), dashboardMemoryMetrics);
      } finally {
        dashboardAuditRunning = false;
        if (!disposed) render();
      }
      return;
    }
    if (action === 'configure-proxy-auth') {
      const form = page.querySelector<HTMLFormElement>('.settings-form');
      if (!form) return;
      const user = (form.elements.namedItem('proxyAuthUser') as HTMLInputElement).value;
      const passInput = form.elements.namedItem('proxyAuthPass') as HTMLInputElement;
      const pass = passInput.value;
      try {
        const res = await bridge.configureProxyAuth(user, pass);
        passInput.value = '';
        const statusEl = page.querySelector('.settings-save-status');
        if (statusEl) statusEl.textContent = res.message;
      } catch (error) {
        showError(error);
      }
      return;
    }
    if (action === 'select-account') return selectAccount(button.dataset.id ?? '');
    if (action === 'retry-profile-cleanup') {
      if (!window.confirm('重试清理已从账号列表移除的暂存浏览资料？仍登记的账号资料不会被清理。')) return;
      await perform({ type: 'retryProfileCleanup' });
      return;
    }
    if (!button.closest('#folder-menu') && action !== 'folder-menu') closeFolderMenu();
    if (action === 'account-menu') { closeFolderMenu(); return; }
    if (action === 'create-group') return openDialog('create-group');
    if (action === 'toggle-sidebar-folder' && button.dataset.folder) {
      updateFolderMeta(toggleFolderCollapsed(folderMeta, button.dataset.folder));
      renderAccountList();
      return;
    }
    if (action === 'folder-menu' && button.dataset.folder) {
      accountMenu.close();
      if (folderMenuName === button.dataset.folder) closeFolderMenu();
      else { folderMenuName = button.dataset.folder; refreshFolderMenu(); }
      return;
    }
    if (button.closest('#folder-menu') && button.dataset.folder) {
      const folder = button.dataset.folder;
      closeFolderMenu();
      if (action === 'rename-group') return openDialog('rename-group', folder);
      if (action === 'move-folder-up' || action === 'move-folder-down') {
        const names = collectFolderNames(snapshot?.accounts ?? [], folderMeta);
        updateFolderMeta(moveFolderInOrder(folderMeta, names, folder, action === 'move-folder-up' ? 'up' : 'down'));
        renderAccountList();
        return;
      }
      if (action === 'dissolve-group') {
        if (!snapshot) return;
        if (!window.confirm(`解散分组「${folder}」？组内账号将移回顶层列表，不会删除账号档案或登录状态。`)) return;
        const entries = buildDissolveFolderOrganization(snapshot.accounts, folder);
        if (entries) {
          const ok = await saveOrganization(entries);
          if (!ok) return;
        }
        updateFolderMeta(removeFolderMeta(folderMeta, folder));
        renderAccountList();
        accountFeedback(`分组「${folder}」已解散，账号已移回顶层。`);
        return;
      }
      return;
    }
    if (button.closest('#account-menu') && button.dataset.action) {
      const id = button.dataset.id;
      const model = id ? accountMenuModel(snapshot, id) : null;
      accountMenu.close();
      if (!model || !id) return;
      if (action === 'open-account') return selectAccount(id);
      if (action === 'edit-account') return openDialog('edit-account', id);
      if (action === 'move-account-group') return openDialog('move-group', id);
      if (action === 'prewarm-account') { await perform({ type: 'prewarmAccount', accountId: id }); return; }
      if (action === 'keep-account-awake') {
        await perform({ type: 'setKeepAwake', accountId: id, enabled: !model.runtime?.protectionReasons.includes('manual') });
        return;
      }
      if (action === 'onetap-renewal' && model.tab && isReadyMuseTab(model.tab)) {
        await perform({ type: 'triggerOneTapRenewal', accountId: id, tabId: model.tab.id });
        await waitForProbeResult(id, model.tab.id, 'session');
        accountFeedback(accountProbeMessage(snapshot, id) ?? '');
        return;
      }
      if (action === 'clear-video-cooldown') {
        await perform({ type: 'clearVideoCooldown', accountId: id });
        return;
      }
      if (action === 'toggle-hibernate') {
        const nextHibernated = !model.account.hibernated;
        if (nextHibernated && !window.confirm(`将「${model.label}」移入休眠组会关闭其全部标签（登录资料保留）。继续？`)) return;
        await perform({ type: 'setAccountHibernated', accountId: id, hibernated: nextHibernated });
        return;
      }
      if (action === 'import-cookies') {
        const raw = window.prompt(`为账号「${model.label}」粘贴 Cookie（JSON / Netscape / Cookie Header，必须含 hatch_sess）：`);
        if (!raw || !raw.trim()) return;
        if (!window.confirm('确认仅向此账号导入 .muse.ai / .meta.com Cookie？导入后页面将刷新。')) return;
        try {
          const res = await bridge.importCookies(id, raw, true);
          accountFeedback(`已导入 ${res.importedCount} 条 Cookie（域：${res.domains.join(', ')}）。`);
        } catch (error) { showError(error); }
        return;
      }
      if (action === 'export-musecred') {
        const password = window.prompt('请输入至少 8 位加密口令以导出 .musecred 备份（PBKDF2 + AES-256-GCM）：');
        if (!password) return;
        try {
          const res = await bridge.exportEncryptedCredentials(id, password);
          const url = URL.createObjectURL(new Blob([res.payload], { type: 'application/json' }));
          const link = document.createElement('a');
          link.href = url;
          link.download = `muse-account-${id.slice(0, 8)}.musecred`;
          link.click();
          URL.revokeObjectURL(url);
          accountFeedback(`已导出 ${res.cookieCount} 条加密 Cookie 凭据。`);
        } catch (error) { showError(error); }
        return;
      }
      if (action === 'import-musecred') {
        const payload = window.prompt('请粘贴 .musecred 加密凭据内容：');
        if (!payload) return;
        const password = window.prompt('请输入解密口令：');
        if (!password) return;
        if (!window.confirm(`确认解密并导入凭据到账号「${model.label}」？`)) return;
        try {
          const res = await bridge.importEncryptedCredentials(id, payload, password, true);
          accountFeedback(`已解密并导入 ${res.importedCount} 条 Cookie。`);
        } catch (error) { showError(error); }
        return;
      }
      if (action === 'refresh-account' && model.tab) {
        await perform({ type: 'reload', accountId: id, tabId: model.tab.id });
        return;
      }
      if (action === 'check-account-session' && model.tab && isReadyMuseTab(model.tab)) {
        if (!window.confirm(`探测账号「${model.label}」的登录状态、工作区 VM（若已停止则自动唤醒）、智能体名称与头像以及额度？仅读取此账号的 Muse 页面。`)) return;
        probeFeedbackId = id;
        accountFeedback(`正在探测账号「${model.label}」…`);
        await runFullAccountProbe(id, model.tab.id);
        accountFeedback(accountProbeMessage(snapshot, id) ?? `账号「${model.label}」：暂不能确认探测结果，请查看错误提示后重试。`);
        return;
      }
      if (action === 'close-account-tabs' && window.confirm(`关闭「${model.label}」的全部网页标签？账号及浏览资料会保留。`)) { await perform({ type: 'closeAllTabs', accountId: id }); return; }
      if (action === 'sleep-account' && window.confirm(`休眠后台账号「${model.label}」会关闭它的全部网页标签，登录资料保留。继续？`)) { await perform({ type: 'sleepAccount', accountId: id }); return; }
      if (action === 'delete-account' && window.confirm(`永久删除账号「${model.label}」及其本地浏览资料？此操作不可撤销，其他账号不会受影响。`)) { await perform({ type: 'deleteAccount', accountId: id }); return; }
      return;
    }
    if (action === 'sleep-account' && editingAccountId) {
      const account = snapshot?.accounts.find(item => item.id === editingAccountId);
      if (!account) return;
      if (!window.confirm(`休眠账号「${accountLabel(account)}」会关闭它的全部网页标签，未保存内容可能丢失。登录资料会保留；请仅在已切换到其他账号后操作。继续？`)) return;
      const slept = await perform({ type: 'sleepAccount', accountId: editingAccountId, automatic: false });
      if (slept) dialog.close();
      return;
    }
    if (action === 'delete-account' && editingAccountId) {
      const account = snapshot?.accounts.find(item => item.id === editingAccountId);
      if (!account || !window.confirm(`永久删除账号「${accountLabel(account)}」及其本地浏览资料？此操作不可撤销，其他账号不会受影响。`)) return;
      const removed = await perform({ type: 'deleteAccount', accountId: editingAccountId });
      if (removed) dialog.close();
      return;
    }
    if (action === 'add-account') return openDialog('account');
    if (action === 'new-tab') {
      await openUrl('about:blank');
      address.focus();
      return;
    }
    if (action === 'close-all-tabs' && selectedAccountId) {
      if (!window.confirm('关闭当前账号的所有网页标签？未保存的网页内容可能丢失。账号及其浏览资料不会删除。')) return;
      await layout.setVisible(false);
      await perform({ type: 'closeAllTabs', accountId: selectedAccountId });
      render();
      return;
    }
    if (action === 'close-dialog') { if (!busy) dialog.close(); return; }
    if (action === 'dismiss-error') { errorBanner.hidden = true; layout.schedule(); return; }
    if (action === 'select-theme-card' && button.dataset.themeChoice) {
      const choice = button.dataset.themeChoice as 'system' | 'light' | 'dark';
      const select = page.querySelector<HTMLSelectElement>('select[name="theme"]');
      if (select) select.value = choice;
      page.querySelectorAll('.theme-preview-card').forEach(el => {
        el.classList.toggle('active', (el as HTMLElement).dataset.themeChoice === choice);
      });
      quickThemeOverride = choice === 'system' ? null : choice;
      render();
      return;
    }
    if (action === 'console') {
      consoleOpen = !consoleOpen;
      consolePanel.hidden = !consoleOpen;
      const toggle = find<HTMLButtonElement>('.app-dock [data-action="console"]');
      toggle.setAttribute('aria-expanded', String(consoleOpen));
      toggle.classList.toggle('active', consoleOpen);
      if (consoleOpen) renderConsole();
      // Never render/recreate the browser or native slot when toggling the console.
      layout.schedule();
      return;
    }
    if (action === 'clear-console') {
      clearedThrough = Math.max(clearedThrough, ...(snapshot?.diagnostics.map(item => item.id) ?? []));
      clearedAuditThrough = Math.max(clearedAuditThrough, ...auditRecords.map(item => item.sequence));
      layoutNotice = null;
      renderConsole();
      return;
    }
    if (action === 'delete-audit-log') {
      if (!window.confirm('删除本机持久操作日志？账号资料、浏览资料和任务历史不受影响；删除动作会保留一条审计记录。')) return;
      await recordAudit('ui:audit-delete', 'requested');
      try {
        const next = await bridge.clearAudit();
        auditRecords = next.records ?? [];
        clearedAuditThrough = -1;
        auditAvailable = next.available;
        renderConsole();
      } catch (error) {
        auditAvailable = false;
        showError(error);
        renderConsole();
      }
      return;
    }
    if (action === 'toggle-group-rooms') { groupRoomsExpanded = !groupRoomsExpanded; renderSidebar(); return; }
    if (action === 'create-group-room') return openDialog('group-room-edit');
    if (action === 'open-group-room' && button.dataset.id) {
      selectedGroupId = button.dataset.id;
      groupUnread.delete(selectedGroupId);
      requestNotificationPermissionOnce();
      route = 'group-room';
      await layout.setMultiSlots(null);
      await layout.setVisible(false);
      render();
      return;
    }
    if (action === 'delete-group-room' && editingGroupId) {
      const target = groupsCache.find(g => g.id === editingGroupId);
      if (!target || !window.confirm(`删除群聊「${target.name}」？账号资料和登录态不会受影响。`)) return;
      try {
        groupsCache = await bridge.deleteGroup(target.id);
        if (selectedGroupId === target.id) { selectedGroupId = null; if (route === 'group-room') route = 'home'; }
        dialog.close();
        render();
      } catch (error) { showError(error); }
      return;
    }
    if (action === 'toggle-accounts') { accountsExpanded = !accountsExpanded; renderSidebar(); return; }
    if (action === 'collapse-sidebar') {
      sidebarCompact = !shell.classList.contains('compact');
      shell.classList.toggle('compact', sidebarCompact);
      saveSidebarCompact(sidebarCompact);
      renderSidebar();
      const scroller = sidebar.querySelector<HTMLElement>('.sidebar-scroll');
      if (scroller) scroller.scrollTop = 0;
      syncLayout();
      layout.schedule();
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(() => layout.schedule());
      return;
    }
    if (action === 'docs' || action === 'github') { await perform({ type: 'openProjectLink', kind: action }); return; }
    if (action === 'open-muse') return openUrl('https://muse.ai/');
    if (action === 'check-updates') { await checkForUpdates(); return; }
    if (action === 'open-task-inbox') { await openTaskInbox(); return; }
    if (action === 'dismiss-download-toast') { downloadToast.hidden = true; return; }
    if (action === 'open-latest-download') {
      downloadToast.hidden = true;
      try {
        const hist = await bridge.taskHistory();
        const latestSaved = hist.downloads.find(d => d.state === 'saved');
        if (latestSaved) {
          await bridge.openDownloadLocation(latestSaved.id);
          return;
        }
      } catch { /* fall through to task-history page */ }
      await navigatePage('task-history');
      return;
    }
    if (action === 'switch-available-account') {
      const targetId = button.dataset.accountId;
      if (targetId) await selectAccount(targetId);
      return;
    }
    if (action === 'reconnect-account') {
      const targetId = button.dataset.id || selectedAccountId;
      if (targetId) await perform({ type: 'reconnectAccount', accountId: targetId });
      return;
    }
    if (action === 'clear-proxy-reconnect') {
      const targetId = button.dataset.id || selectedAccountId;
      if (targetId) await perform({ type: 'clearAccountProxyAndReconnect', accountId: targetId });
      return;
    }
    if (action === 'download-verified-update') {
      const tag = button.dataset.releaseTag;
      if (!tag) return;
      button.disabled = true;
      button.textContent = '正在下载并校验 SHA-256…';
      try {
        verifiedUpdate = await bridge.downloadVerifiedUpdate(tag, 'nsis');
        const detailsNode = page.querySelector<HTMLElement>('#update-details');
        if (detailsNode) detailsNode.innerHTML = renderUpdateDetails(updateInfo, verifiedUpdate);
      } catch (error) {
        showError(error);
        button.disabled = false;
        button.textContent = '下载并校验安装包（NSIS）';
      }
      return;
    }
    if (action === 'install-verified-update') {
      const dlId = button.dataset.downloadId;
      if (!dlId) return;
      try {
        await bridge.installVerifiedUpdateAndExit(dlId);
      } catch (error) {
        showError(error);
      }
      return;
    }
    if (action === 'open-releases') { await perform({ type: 'openProjectLink', kind: 'releases' }); return; }
    if (action === 'test-parent') return openUrl('http://127.0.0.1:4317');
    if (action === 'test-auth') return openUrl('http://127.0.0.1:4318');
    if (!selectedAccountId) return;
    if (action === 'activate-tab' || action === 'close-tab') {
      const tabId = button.dataset.id;
      if (!snapshot?.tabs.some(tab => tab.id === tabId && tab.accountId === selectedAccountId)) return;
      if (action === 'close-tab' && !window.confirm('关闭这个网页标签？未保存的草稿、上传或生成状态可能丢失。账号及登录资料会保留。')) return;
      await perform({ type: action === 'activate-tab' ? 'activateTab' : 'closeTab', accountId: selectedAccountId, tabId: tabId! });
      return;
    }
    const tab = currentTab();
    if (tab && (action === 'back' || action === 'forward' || action === 'reload' || action === 'stop')) {
      await perform({ type: action, accountId: selectedAccountId, tabId: tab.id });
    }
  }

  async function onSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    if (form.matches('.address-form')) {
      if (!ready || busy || !selectedAccountId) return;
      const result = navigationUrl(address.value);
      if (!result.ok) { showError({ safeMessage: result.message }); return; }
      const tab = currentTab();
      if (tab) await perform({ type: 'navigate', accountId: selectedAccountId, tabId: tab.id, url: result.value });
      else await openUrl(result.value);
      return;
    }
    if (form.matches('.settings-form')) {
      if (!ready || busy) return;
      const field = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
      const proxyEnabled = (form.elements.namedItem('proxyEnabled') as HTMLInputElement).checked;
      const scheme = field('proxyScheme').value as SettingsDto['proxy']['scheme'];
      const host = field('proxyHost').value.trim();
      const port = (form.elements.namedItem('proxyPort') as HTMLInputElement).value.trim();
      const parsedProxy = proxyEnabled || host || port ? parseProxyEndpoint(scheme, host, port) : null;
      if (parsedProxy && !parsedProxy.ok) {
        find('.settings-save-status').textContent = parsedProxy.message;
        return;
      }
      if (parsedProxy?.ok) {
        field('proxyScheme').value = parsedProxy.value.scheme;
        (form.elements.namedItem('proxyHost') as HTMLInputElement).value = parsedProxy.value.host;
        (form.elements.namedItem('proxyPort') as HTMLInputElement).value = String(parsedProxy.value.port);
      }
      const selectedDownload = field('downloadDirectory').value;
      const chooseFolder = selectedDownload === 'choose';
      const downloadDirectory = (chooseFolder ? snapshot?.settings.downloadDirectory ?? 'downloads' : selectedDownload) as NonNullable<SettingsDto['downloadDirectory']>;
      const settings: Omit<SettingsDto, 'customDownloadFolder'> = {
        closeBehavior: field('closeBehavior').value as SettingsDto['closeBehavior'],
        theme: field('theme').value as SettingsDto['theme'],
        uiZoomPercent: Number(field('uiZoomPercent').value),
        webZoomPercent: Number(field('webZoomPercent').value),
        autoSleepMinutes: Number(field('autoSleepMinutes').value),
        downloadDirectory,
        proxy: parsedProxy?.ok ? { ...parsedProxy.value, enabled: proxyEnabled } : { enabled: false, scheme, host: '', port: 0 },
        quotaPollMinutes: Number(field('quotaPollMinutes').value) as NonNullable<SettingsDto['quotaPollMinutes']>,
        sessionKeepAliveHours: Number(field('sessionKeepAliveHours').value) as NonNullable<SettingsDto['sessionKeepAliveHours']>,
        isolateSameProxyKeepAlive: (form.elements.namedItem('isolateSameProxyKeepAlive') as HTMLInputElement).checked,
        autoApproveLevel: Number(field('autoApproveLevel').value) as NonNullable<SettingsDto['autoApproveLevel']>,
        oneTapRenewalEnabled: (form.elements.namedItem('oneTapRenewalEnabled') as HTMLInputElement).checked,
        videoQuotaAutoFailover: (form.elements.namedItem('videoQuotaAutoFailover') as HTMLInputElement).checked,
        groupNotificationsEnabled: (form.elements.namedItem('groupNotificationsEnabled') as HTMLInputElement).checked,
        disableHardwareAcceleration: (form.elements.namedItem('disableHardwareAcceleration') as HTMLInputElement | null)?.checked ?? false,
        backgroundPowerSave: (form.elements.namedItem('backgroundPowerSave') as HTMLInputElement | null)?.checked ?? false,
        cloudBrowserH264Compat: (form.elements.namedItem('cloudBrowserH264Compat') as HTMLInputElement | null)?.checked ?? false,
        language: ((form.elements.namedItem('language') as HTMLSelectElement | null)?.value === 'en-US' ? 'en-US' : 'zh-CN'),
      };
      if (await perform({ type: 'updateSettings', settings, chooseFolder })) {
        find('.settings-save-status').textContent = chooseFolder ? '下载位置已更新。' : '设置已保存到本机。';
      }
      return;
    }
    if (!form.matches('.dialog-form') || busy) return;
    if (dialogKind === 'group-room-edit') {
      const input = find<HTMLInputElement>('#dialog-input');
      const error = find('#dialog-error');
      const name = input.value.trim();
      const memberIds = [...form.querySelectorAll<HTMLInputElement>('input[name="groupMember"]:checked')].map(el => el.value);
      if (!name || name.length > 64) { error.textContent = '请填写 1–64 个字符的群聊名称。'; input.focus(); return; }
      if (!memberIds.length || memberIds.length > 30) { error.textContent = '请至少选择 1 个账号加入群聊。'; return; }
      const existing = editingGroupId ? groupsCache.find(g => g.id === editingGroupId) : undefined;
      const now = Date.now();
      const payload: CollaborationGroup = {
        id: existing?.id ?? crypto.randomUUID(),
        name,
        sharedContext: existing?.sharedContext ?? '',
        members: memberIds.map(accountId => ({
          accountId,
          role: existing?.members.find(m => m.accountId === accountId)?.role ?? '',
        })),
        memberThreads: existing?.memberThreads ?? {},
        columns: existing?.columns ?? 2,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      submit.disabled = true;
      try {
        groupsCache = await bridge.saveGroup(payload);
        selectedGroupId = payload.id;
        route = 'group-room';
        dialog.close();
        render();
      } catch (err) {
        error.textContent = safeError(err);
      } finally {
        submit.disabled = false;
      }
      return;
    }
    if (dialogKind === 'create-group' || dialogKind === 'rename-group') {
      const input = find<HTMLInputElement>('#dialog-input');
      const error = find('#dialog-error');
      const existing = collectFolderNames(snapshot?.accounts ?? [], folderMeta);
      const checked = validateFolderName(input.value, existing, dialogKind === 'rename-group' ? folderDialogName ?? undefined : undefined);
      if (!checked.ok) {
        error.textContent = checked.message;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      if (dialogKind === 'create-group') {
        updateFolderMeta(addEmptyFolder(folderMeta, checked.name));
        dialog.close();
        renderSidebar();
        accountFeedback(`已创建分组「${checked.name}」。`);
        return;
      }
      const oldName = folderDialogName;
      if (!oldName || !snapshot) { dialog.close(); return; }
      const entries = buildRenameFolderOrganization(snapshot.accounts, oldName, checked.name);
      if (entries) {
        const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        submit.disabled = true;
        const ok = await saveOrganization(entries);
        submit.disabled = false;
        if (!ok) {
          error.textContent = '分组重命名失败，请查看错误提示后重试。';
          return;
        }
      }
      updateFolderMeta(renameFolderMeta(folderMeta, oldName, checked.name));
      dialog.close();
      renderSidebar();
      accountFeedback(`分组已重命名为「${checked.name}」。`);
      return;
    }
    if (dialogKind === 'move-group') {
      const accountId = moveGroupAccountId;
      if (!accountId || !snapshot) { dialog.close(); return; }
      const input = find<HTMLInputElement>('#dialog-input');
      const error = find('#dialog-error');
      const newNameRaw = input.value.trim();
      let targetFolder: string | null = null;
      if (newNameRaw) {
        const existing = collectFolderNames(snapshot.accounts, folderMeta);
        const checked = validateFolderName(newNameRaw, existing);
        if (!checked.ok && !existing.includes(newNameRaw)) {
          error.textContent = checked.message;
          input.setAttribute('aria-invalid', 'true');
          input.focus();
          return;
        }
        targetFolder = checked.ok ? checked.name : newNameRaw;
      } else {
        const selectedRadio = form.querySelector<HTMLInputElement>('input[name="targetFolder"]:checked');
        targetFolder = selectedRadio?.value ? selectedRadio.value : null;
      }
      const entries = buildMoveAccountToFolderOrganization(snapshot.accounts, folderMeta, accountId, targetFolder);
      if (entries) {
        const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        submit.disabled = true;
        const ok = await saveOrganization(entries);
        submit.disabled = false;
        if (!ok) {
          error.textContent = '移动分组失败，请查看错误提示后重试。';
          return;
        }
      }
      if (targetFolder) updateFolderMeta(addEmptyFolder(folderMeta, targetFolder));
      dialog.close();
      renderSidebar();
      accountFeedback(targetFolder ? `已移至分组「${targetFolder}」。` : '已移出分组，回到顶层列表。');
      return;
    }
    const input = find<HTMLInputElement>('#dialog-input');
    const accountDialog = dialogKind !== 'tab';
    const metadata = accountDialog ? accountMetadata(input.value, find<HTMLTextAreaElement>('#dialog-note').value) : null;
    const identifierField = form.querySelector<HTMLInputElement>('#dialog-account');
    const identifier = identifierField ? accountIdentifierInput(identifierField.value) : null;
    const navigation = dialogKind === 'tab' ? navigationUrl(input.value) : null;
    const error = find('#dialog-error');
    const invalid = identifier && !identifier.ok ? identifier : metadata && !metadata.ok ? metadata : navigation && !navigation.ok ? navigation : null;
    if (invalid) {
      error.textContent = invalid.message;
      const invalidField = invalid === identifier && identifierField ? identifierField : input;
      invalidField.setAttribute('aria-invalid', 'true');
      invalidField.setAttribute('aria-describedby', `${invalidField.id === 'dialog-account' ? 'identifier-hint' : 'dialog-hint'} dialog-error`);
      invalidField.focus();
      return;
    }
    input.setAttribute('aria-invalid', 'false');
    identifierField?.setAttribute('aria-invalid', 'false');
    error.textContent = '';
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.disabled = true;
    const action: WorkspaceAction | null = dialogKind === 'account' && metadata?.ok && identifier?.ok
      ? { type: 'createAccount', name: metadata.name, note: metadata.note, accountIdentifier: identifier.value }
      : dialogKind === 'edit-account' && metadata?.ok && identifier?.ok && editingAccountId
        ? { type: 'updateAccount', accountId: editingAccountId, name: metadata.name, note: metadata.note, accountIdentifier: identifier.value }
        : dialogKind === 'tab' && navigation?.ok && selectedAccountId
          ? { type: 'createTab', accountId: selectedAccountId, url: navigation.value }
          : null;
    const success = action ? await perform(action) : false;
    submit.disabled = false;
    if (success) {
      dialog.close();
      if (action?.type === 'updateAccount') {
        probeFeedbackId = null;
        accountFeedback(`账号「${action.name || action.accountIdentifier}」的本机资料已保存。`);
      }
    } else error.textContent = dialogKind === 'edit-account' ? '修改未保存，请查看错误提示后重试。' : '操作未完成，请查看错误提示后重试。';
  }

  function nameHint(value: string): string {
    return snapshot?.accounts.some(account => account.id !== editingAccountId && account.name === value.trim())
      ? '已有同名账号；仍可保存，两份浏览资料保持独立。' : '允许同名；名称不影响独立资料的存储身份。';
  }

  const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)');
  const systemThemeChanged = () => { if (!snapshot || snapshot.settings.theme === 'system') render(); };
  systemTheme?.addEventListener('change', systemThemeChanged);
  const clickHandler = (event: MouseEvent) => { void onClick(event).catch(showError); };
  const submitHandler = (event: SubmitEvent) => { void onSubmit(event).catch(showError); };
  const consoleChangeHandler = (event: Event) => {
    consoleLevel = (event.target as HTMLSelectElement).value;
    renderConsole();
  };
  const inputHandler = (event: Event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.matches('.account-search')) {
      accountSearch = target.value;
      if (!composingAccountSearch) renderAccountList();
      return;
    }
    if (target instanceof HTMLInputElement && ['dialog-account', 'dialog-input'].includes(target.id)) {
      target.setAttribute('aria-invalid', 'false');
      target.setAttribute('aria-describedby', target.id === 'dialog-account' ? 'identifier-hint' : 'dialog-hint');
      find('#dialog-error').textContent = '';
    }
    if (!(target instanceof HTMLInputElement) || target.id !== 'dialog-input' || ['tab', 'create-group', 'rename-group', 'move-group'].includes(dialogKind)) return;
    if (dialogKind === 'edit-account') editNameDirty = true;
    find('#dialog-hint').textContent = nameHint(target.value);
  };
  const compositionStartHandler = (event: CompositionEvent) => {
    if ((event.target as Element).matches('.account-search')) composingAccountSearch = true;
  };
  const compositionEndHandler = (event: CompositionEvent) => {
    if ((event.target as Element).matches('.account-search')) {
      composingAccountSearch = false;
      accountSearch = (event.target as HTMLInputElement).value;
      renderAccountList();
    }
  };
  const avatarErrorHandler = (event: Event) => {
    if (event.target instanceof HTMLImageElement && event.target.hasAttribute('data-account-avatar')) event.target.remove();
  };
  root.addEventListener('error', avatarErrorHandler, true);
  root.addEventListener('click', clickHandler);
  root.addEventListener('submit', submitHandler);
  find<HTMLSelectElement>('.console select').addEventListener('change', consoleChangeHandler);
  root.addEventListener('input', inputHandler);
  root.addEventListener('compositionstart', compositionStartHandler);
  root.addEventListener('compositionend', compositionEndHandler);
  const dialogCancelHandler = (event: Event) => { if (busy) event.preventDefault(); };
  const dialogCloseHandler = () => {
    editNameDirty = false;
    syncLayout();
    if (returnFocus?.isConnected) returnFocus.focus();
    else find<HTMLButtonElement>('.brand').focus();
  };
  dialog.addEventListener('cancel', dialogCancelHandler);
  dialog.addEventListener('close', dialogCloseHandler);

  const accountDrag = attachAccountDrag(sidebar, {
    canDrag: () => ready && !reordering && accountsExpanded && !accountSearch.trim() && !shell.classList.contains('compact'),
    hasFolders: () => collectFolderNames(snapshot?.accounts ?? [], folderMeta).length > 0,
    onDrop: (movedId, target) => { void handleAccountDrop(movedId, target); },
    onKeyboardMove: (accountId, direction) => { void handleKeyboardMove(accountId, direction); },
  });
  const folderContextHandler = (event: MouseEvent) => {
    const header = (event.target as Element).closest<HTMLElement>('.sidebar-folder-header[data-folder]');
    if (!header?.dataset.folder || !ready) return;
    event.preventDefault();
    accountMenu.close();
    folderMenuName = header.dataset.folder;
    refreshFolderMenu();
  };
  const folderKeyHandler = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && folderMenuName) closeFolderMenu();
  };
  const globalKeyHandler = (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      void commandPalette.toggle();
    }
  };
  sidebar.addEventListener('contextmenu', folderContextHandler);
  sidebar.addEventListener('keydown', folderKeyHandler);
  window.addEventListener('keydown', globalKeyHandler);

  connection.textContent = bridge.available ? '正在连接原生运行时…' : '未连接原生运行时 · 浏览器仅展示应用壳。账号管理、网页导航和固定外链需在 Tauri 桌面应用中使用。';
  render();
  try {
    if (bridge.available) {
      layout.initialize(await bridge.beginLayout());
      await layout.setVisible(false);
      await bridge.connect(receive);
      bridge.enableAudit?.();
      await loadAudit();
      ready = true;
      connection.hidden = true;
      connection.classList.add('connected');
      render();
      void refreshGroupsCache();
      startBgGroupMonitor();
      void localQueuePage.start().catch(showError);
      void checkForUpdates();
    }
  } catch (error) {
    ready = false;
    layout.dispose();
    connection.textContent = '原生连接失败 · 管理操作已禁用。请重新启动桌面应用后重试。';
    showLayoutError(error);
    render();
  }

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (bgGroupTimer !== null) {
      window.clearInterval(bgGroupTimer);
      bgGroupTimer = null;
    }
    if (slowLoadTimer !== null) {
      window.clearInterval(slowLoadTimer);
      slowLoadTimer = null;
    }
    if (downloadToastTimer !== null) {
      window.clearTimeout(downloadToastTimer);
      downloadToastTimer = null;
    }
    commandPalette.dispose();
    root.removeEventListener('error', avatarErrorHandler, true);
    root.removeEventListener('click', clickHandler);
    root.removeEventListener('submit', submitHandler);
    root.removeEventListener('input', inputHandler);
    root.removeEventListener('compositionstart', compositionStartHandler);
    root.removeEventListener('compositionend', compositionEndHandler);
    find<HTMLSelectElement>('.console select').removeEventListener('change', consoleChangeHandler);
    dialog.removeEventListener('cancel', dialogCancelHandler);
    dialog.removeEventListener('close', dialogCloseHandler);
    window.removeEventListener('pagehide', dispose);
    sidebar.removeEventListener('contextmenu', folderContextHandler);
    sidebar.removeEventListener('keydown', folderKeyHandler);
    window.removeEventListener('keydown', globalKeyHandler);
    accountDrag.dispose();
    bridge.dispose();
    systemTheme?.removeEventListener('change', systemThemeChanged);
    layout.dispose();
    accountMenu.dispose();
    probeScheduler.dispose();
    studio.dispose();
    videoCanvas.dispose();
    groupsPage.dispose();
    groupRoom.dispose();
    proxyPoolsPage.dispose();
    accountOrganizer.dispose();
    taskHistoryPage.dispose();
    creativeLibraryPage.dispose();
    localQueuePage.dispose();
    deviceTransferPage.dispose();
  };
  window.addEventListener('pagehide', dispose, { once: true });
  return dispose;
}
