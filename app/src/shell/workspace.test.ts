// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceAction, WorkspaceSnapshot } from '../../contracts/workspace';
import type { CollaborationGroup } from '../../contracts/feature-expansion';
import type { CreativeMode, CreativeTask } from '../../contracts/creative';

const runtime = vi.hoisted(() => ({
  available: false,
  snapshot: null as WorkspaceSnapshot | null,
  receive: null as ((snapshot: WorkspaceSnapshot) => void) | null,
  actions: [] as WorkspaceAction[],
  actionError: null as unknown,
  failActions: [] as string[],
  layoutError: null as unknown,
  connectError: null as unknown,
  updates: '已是最新正式版（0.3.2）。',
  checkLatestRelease: vi.fn(),
  generateImage: vi.fn(),
  generateVideo: vi.fn(),
  creativeTask: vi.fn(),
  saveCreativeResult: vi.fn(),
  taskHistory: vi.fn(),
  groups: vi.fn(async () => [] as CollaborationGroup[]),
  saveGroup: vi.fn(async (group: CollaborationGroup) => [group]),
  exportRedactedDiagnostics: vi.fn(async () => 'C:\\Downloads\\muse-diag.json'),
  accountReadComposerDraft: vi.fn(async (_accountId: string): Promise<string | null> => null),
  mergedPoolsSnapshot: vi.fn(async () => []),
  mergedPoolSave: vi.fn(async () => []),
  mergedPoolDelete: vi.fn(async () => []),
  auditEvents: [] as Array<{ action: string; outcome: string }>,
  auditSnapshot: { available: true, records: [] as Array<{ sequence: number; timestamp: number; action: string; outcome: string }> },
  clearAuditCalls: 0,
  delayQuotaResults: false,
  quotaStartStates: [] as Array<string | null>,
}));

vi.mock('../bridge/native', () => ({
  NativeBridge: class {
    available = runtime.available;
    enableAudit = vi.fn();
    action = async (action: WorkspaceAction) => {
      runtime.actions.push(action);
      if (runtime.actionError) throw runtime.actionError;
      if (runtime.failActions.includes(action.type)) throw { code: 'session_probe_busy', safeMessage: '此账号已有会话检查进行中' };
      if (action.type === 'refreshQuota' && runtime.delayQuotaResults) {
        runtime.quotaStartStates.push(runtime.snapshot!.runtimes.find(item => item.accountId === 'a')?.quota?.state ?? null);
        const next = { ...runtime.snapshot!, revision: runtime.snapshot!.revision + 1,
          runtimes: runtime.snapshot!.runtimes.map(item => item.accountId === action.accountId
            ? { ...item, quota: { state: 'checking' as const, remainingPercent: null, checkedAt: null, safeMessage: null } } : item) };
        runtime.snapshot = next;
        runtime.receive?.(next);
        setTimeout(() => {
          const settled = { ...runtime.snapshot!, revision: runtime.snapshot!.revision + 1,
            runtimes: runtime.snapshot!.runtimes.map(item => item.accountId === action.accountId
              ? { ...item, quota: { state: 'available' as const, remainingPercent: 42, checkedAt: Date.now(), safeMessage: null } } : item) };
          runtime.snapshot = settled;
          runtime.receive?.(settled);
        }, 50);
        return next;
      }
      const next = { ...runtime.snapshot!, revision: runtime.snapshot!.revision + 1 };
      runtime.snapshot = next;
      return next;
    };
    beginLayout = async () => 10;
    connect = async (receive: (snapshot: WorkspaceSnapshot) => void) => {
      runtime.receive = receive;
      if (runtime.connectError) throw runtime.connectError;
      if (runtime.snapshot) receive(runtime.snapshot);
    };
    layout = async () => {
      if (runtime.layoutError) throw runtime.layoutError;
    };
    dispose = vi.fn();
    recordAuditAction = async (action: string, outcome: string) => {
      const record = { sequence: runtime.auditEvents.length + 1, timestamp: Date.now(), action, outcome };
      runtime.auditEvents.push({ action, outcome });
      runtime.auditSnapshot.records.push(record);
      return record;
    };
    auditSnapshot = async () => runtime.auditSnapshot;
    clearAudit = async () => {
      runtime.clearAuditCalls++;
      runtime.auditSnapshot = { available: true, records: [{ sequence: 1, timestamp: Date.now(), action: 'ui:audit-delete', outcome: 'succeeded' }] };
      return runtime.auditSnapshot;
    };
    taskHistory = runtime.taskHistory;
    groups = () => runtime.groups();
    saveGroup = (group: CollaborationGroup) => runtime.saveGroup(group);
    updateAccountOrganization = vi.fn(async (entries: Array<{ accountId: string; tags: string[]; groupName: string | null; pinned: boolean; sortOrder: number }>) => {
      if (runtime.failActions.includes('updateAccountOrganization')) {
        throw { code: 'invalid_account_organization', safeMessage: '组织保存失败' };
      }
      const next: WorkspaceSnapshot = {
        ...runtime.snapshot!,
        revision: runtime.snapshot!.revision + 1,
        accounts: runtime.snapshot!.accounts.map(account => {
          const patch = entries.find(entry => entry.accountId === account.id);
          return patch ? { ...account, tags: patch.tags, groupName: patch.groupName, pinned: patch.pinned, sortOrder: patch.sortOrder } : account;
        }),
      };
      runtime.snapshot = next;
      return next;
    });
    generateImage = runtime.generateImage;
    generateVideo = runtime.generateVideo;
    saveCreativeResult = runtime.saveCreativeResult;
    creativeTask = (mode: string, taskId: string) => runtime.creativeTask(mode, taskId);
    exportRedactedDiagnostics = () => runtime.exportRedactedDiagnostics();
    accountReadComposerDraft = (accountId: string) => runtime.accountReadComposerDraft(accountId);
    mergedPoolsSnapshot = () => runtime.mergedPoolsSnapshot();
    mergedPoolSave = (pool: unknown) => (runtime.mergedPoolSave as (p: unknown) => Promise<unknown>)(pool);
    mergedPoolDelete = (poolId: string) => (runtime.mergedPoolDelete as (id: string) => Promise<unknown>)(poolId);
  },
  safeError: (error: unknown) => error && typeof error === 'object' && 'safeMessage' in error ? String((error as { safeMessage: unknown }).safeMessage) : '安全错误',
}));

vi.mock('../bridge/layout', () => ({
  NativeLayout: class {
    setVisible = async () => { if (runtime.layoutError) throw runtime.layoutError; };
    setMultiSlots = async () => {};
    setActiveGroupId = async () => {};
    schedule = vi.fn();
    initialize = vi.fn();
    dispose = vi.fn();
  },
}));
vi.mock('../features/update', () => ({
  checkLatestRelease: runtime.checkLatestRelease,
  checkLatestReleaseInfo: async () => ({
    status: 'up-to-date',
    currentVersion: '0.7.0',
    latestTag: 'v0.7.0',
    publishedAt: '2026-12-29T00:00:00Z',
    highlights: [],
    hasChecksums: true,
    summary: await runtime.checkLatestRelease(),
  }),
}));

import { mountWorkspace } from './workspace';

const baseSnapshot = (): WorkspaceSnapshot => ({
  revision: 1,
  accounts: [
    { id: 'a', name: 'A', note: '', lastUsedAt: 2 },
    { id: 'b', name: 'B', note: 'work', lastUsedAt: 1 },
  ],
  tabs: [],
  runtimes: [
    { accountId: 'a', lifecycle: 'unopened', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
    { accountId: 'b', lifecycle: 'unopened', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
  ],
  diagnostics: [],
  activeAccountId: null,
  gateStatus: 'login_verification_pending',
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
});
const snapshotWithActiveTab = (): WorkspaceSnapshot => {
  const snapshot = baseSnapshot();
  snapshot.activeAccountId = 'a';
  snapshot.tabs = [{ id: 'tab-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: true, canGoForward: true }];
  snapshot.runtimes[0] = { accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'tab-a', protectionReasons: [] };
  return snapshot;
};

function submit(form: HTMLFormElement) {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
function accountFields(form: HTMLFormElement) {
  expect([...form.querySelectorAll('label')].map(label => [label.htmlFor, label.textContent])).toEqual([
    ['dialog-account', '账号（必填）'], ['dialog-input', '名称（可选）'], ['dialog-note', '备注（可选）'],
  ]);
  const identifier = form.querySelector<HTMLInputElement>('#dialog-account')!;
  const name = form.querySelector<HTMLInputElement>('#dialog-input')!;
  const note = form.querySelector<HTMLTextAreaElement>('#dialog-note')!;
  expect(identifier.required).toBe(true);
  expect(name.required).toBe(false);
  expect(note.required).toBe(false);
  return { identifier, name, note };
}
function click(root: HTMLElement, selector: string) {
  root.querySelector<HTMLButtonElement>(selector)?.click();
}
async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0));
  await Promise.resolve();
}

let root: HTMLElement;
let disposers: Array<() => void> = [];
beforeEach(() => {
  localStorage.removeItem('muse-multiple:sidebar-compact');
  runtime.available = false;
  runtime.snapshot = null;
  runtime.receive = null;
  runtime.actions = [];
  runtime.auditEvents = [];
  runtime.auditSnapshot = { available: true, records: [] };
  runtime.clearAuditCalls = 0;
  runtime.delayQuotaResults = false;
  runtime.quotaStartStates = [];
  runtime.failActions = [];
  runtime.actionError = null;
  runtime.layoutError = null;
  runtime.connectError = null;
  runtime.updates = '已是最新正式版（0.3.2）。';
  runtime.checkLatestRelease.mockReset().mockImplementation(async () => runtime.updates);
  runtime.taskHistory.mockReset().mockResolvedValue({ revision: 1, downloads: [], creativeTasks: [] });
  runtime.generateImage.mockReset().mockResolvedValue({ id: 'image-1', mode: 'image', status: 'completed', progress: 100, mediaUrl: 'http://127.0.0.1:18610/v1/media/result.png' });
  runtime.generateVideo.mockReset().mockResolvedValue({ id: 'video-1', mode: 'video', status: 'queued', progress: 0, mediaUrl: null });
  runtime.creativeTask.mockReset().mockResolvedValue({ id: 'image-1', mode: 'image', status: 'completed', progress: 100, mediaUrl: 'http://127.0.0.1:18610/v1/media/result.png' });
  runtime.saveCreativeResult.mockReset().mockResolvedValue('fixture-1.png');
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '\\$&') });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('sidebar')) return { x: 0, y: 0, top: 0, right: 220, bottom: 800, left: 0, width: 220, height: 800, toJSON: () => ({}) } as DOMRect;
    if (this.classList.contains('accounts')) return { x: 0, y: 0, top: 0, right: 220, bottom: 700, left: 0, width: 220, height: 700, toJSON: () => ({}) } as DOMRect;
    if (this.classList.contains('account-menu-trigger')) return { x: 0, y: 20, top: 20, right: 200, bottom: 60, left: 0, width: 200, height: 40, toJSON: () => ({}) } as DOMRect;
    return { x: 0, y: 0, top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  });
  window.matchMedia = (() => ({ matches: false, media: '', onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
  root = document.createElement('div');
  document.body.append(root);
  disposers = [];
  window.confirm = (() => true) as typeof window.confirm;
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  if (!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
});
afterEach(() => {
  for (const dispose of disposers) dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  root?.remove();
});

async function mount(available = false) {
  runtime.available = available;
  runtime.snapshot = available ? baseSnapshot() : null;
  const dispose = await mountWorkspace(root);
  disposers.push(dispose);
  await settle();
  return dispose;
}

describe('工作台壳状态与路由', () => {
  it('浏览器模式显示空壳、可切换本地页和控制台，原生操作保持禁用', async () => {
    await mount(false);
    expect(root.querySelector('.connection-banner')?.textContent).toContain('未连接原生运行时');
    expect(root.querySelector('.page-view h1')?.textContent).toBe('工作空间');
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    expect(root.querySelector('.page-view h1')?.textContent).toBe('仪表盘');
    click(root, '.app-dock [data-action="console"]');
    expect(root.querySelector<HTMLElement>('.console')?.hidden).toBe(false);
    click(root, '.console [data-action="console"]');
    expect(root.querySelector<HTMLElement>('.console')?.hidden).toBe(true);
    click(root, '.sidebar [data-action="collapse-sidebar"]');
    expect(root.querySelector('.workspace-shell')?.classList.contains('compact')).toBe(true);
    click(root, '.sidebar [data-action="toggle-accounts"]');
    expect(root.querySelector('.sidebar [data-action="toggle-accounts"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector<HTMLButtonElement>('.sidebar [data-action="add-account"]')?.disabled).toBe(true);
  });

  it('原生快照冷启动仍进首页，账号切换后仅展示当前账号标签', async () => {
    await mount(true);
    expect(root.querySelector('.page-view h1')?.textContent).toBe('工作空间');
    expect(root.querySelectorAll('.account-row')).toHaveLength(2);
    click(root, '.account-row[data-id="a"]');
    await settle();
    expect(runtime.actions[0]).toEqual({ type: 'activateAccount', accountId: 'a' });
    expect(root.querySelector<HTMLElement>('.browser-view')?.hidden).toBe(false);
    expect(root.querySelector('.slot-placeholder')?.textContent).toContain('这里还没有网页标签');
    click(root, '.dock-brand[data-action="home"]');
    await settle();
    expect(root.querySelector('.page-view h1')?.textContent).toBe('工作空间');
    runtime.receive?.({ ...runtime.snapshot!, revision: 10, accounts: runtime.snapshot!.accounts.filter(account => account.id !== 'a') });
    expect(root.querySelector('.page-view h1')?.textContent).toBe('工作空间');
    expect(root.querySelector('.account-row[data-id="a"]')).toBeNull();
  });

  it('记录用户触发的界面操作而不带入操作值', async () => {
    await mount(true);
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    expect(runtime.auditEvents).toEqual([{ action: 'ui:dashboard', outcome: 'requested' }]);
  });

  it('控制台隐藏仅影响当前显示；明确删除才清除持久日志并保留删除记录', async () => {
    runtime.auditSnapshot.records = [{ sequence: 1, timestamp: Date.now(), action: 'workspace:open-muse', outcome: 'succeeded' }];
    await mount(true);
    click(root, '.app-dock [data-action="console"]');
    await settle();
    expect(root.querySelector('.logs')?.textContent).toContain('workspace:open-muse');
    click(root, '.console [data-action="clear-console"]');
    await settle();
    expect(runtime.clearAuditCalls).toBe(0);
    expect(runtime.auditSnapshot.records.some(item => item.action === 'workspace:open-muse')).toBe(true);
    click(root, '.console [data-action="delete-audit-log"]');
    await settle();
    expect(runtime.clearAuditCalls).toBe(1);
    expect(runtime.auditSnapshot.records.map(item => item.action)).toEqual(['ui:audit-delete']);
    expect(root.querySelector('.logs')?.textContent).toContain('ui:audit-delete');
  });
  it('原生连接失败时停用操作并显示安全错误', async () => {
    runtime.available = true;
    runtime.connectError = { safeMessage: '模拟连接失败' };
    runtime.snapshot = baseSnapshot();
    const bridge = await mountWorkspace(root);
    disposers.push(bridge);
    await settle();
    expect(root.querySelector('.connection-banner')?.textContent).toContain('原生连接失败');
    expect(root.querySelector('.error-banner')?.textContent).toContain('模拟连接失败');
    expect(root.querySelector<HTMLButtonElement>('.sidebar [data-action="add-account"]')?.disabled).toBe(true);
  });
});

describe('工作台操作与输入校验', () => {
  it('拒绝不安全地址；有效地址会按活动标签导航或创建标签', async () => {
    await mount(true);
    click(root, '.account-row[data-id="a"]');
    await settle();
    const form = root.querySelector<HTMLFormElement>('.address-form')!;
    const input = form.querySelector<HTMLInputElement>('input')!;
    input.value = 'javascript:alert(1)';
    submit(form);
    await settle();
    expect(root.querySelector('.error-banner')?.textContent).toContain('完整的 http://');
    input.value = 'https://muse.ai/';
    submit(form);
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'createTab', accountId: 'a', url: 'https://muse.ai/' });
  });

  it('设置页拒绝无效代理，保存有效设置并显示完成反馈', async () => {
    await mount(true);
    click(root, '.app-dock [data-action="settings"]');
    await settle();
    const form = root.querySelector<HTMLFormElement>('.settings-form')!;
    (form.elements.namedItem('proxyEnabled') as HTMLInputElement).checked = true;
    (form.elements.namedItem('proxyHost') as HTMLInputElement).value = 'http://user@proxy.example';
    submit(form);
    await settle();
    expect(root.querySelector('.settings-save-status')?.textContent).toContain('不能包含用户名');
    (form.elements.namedItem('proxyHost') as HTMLInputElement).value = '';
    (form.elements.namedItem('proxyPort') as HTMLInputElement).value = '';
    submit(form);
    await settle();
    expect(root.querySelector('.settings-save-status')?.textContent).toContain('有效');
    expect(runtime.actions).toEqual([]);
    (form.elements.namedItem('proxyHost') as HTMLInputElement).value = 'proxy.example';
    (form.elements.namedItem('proxyPort') as HTMLInputElement).value = '8443';
    (form.elements.namedItem('downloadDirectory') as HTMLSelectElement).value = 'choose';
    submit(form);
    await settle();
    expect(runtime.actions.at(-1)).toMatchObject({ type: 'updateSettings', chooseFolder: true, settings: { downloadDirectory: 'downloads' } });
    expect(root.querySelector('.settings-save-status')?.textContent).toContain('下载位置已更新');
  });

  it.each(['  New Account  ', ''])('新增账号：缺账号时原地报错，填写后独立提交名称 %j', async nameInput => {
    await mount(true);
    click(root, '.sidebar [data-action="add-account"]');
    await settle();
    const form = root.querySelector<HTMLFormElement>('.dialog-form')!;
    const { identifier, name, note } = accountFields(form);
    name.value = '草稿名称';
    name.focus();
    submit(form);
    await settle();
    expect(root.querySelector('dialog')?.open).toBe(true);
    expect(form.querySelector('#dialog-error')?.textContent).toContain('账号');
    expect(document.activeElement).toBe(identifier);
    expect(runtime.actions).toEqual([]);
    identifier.value = '  new@example.test  ';
    name.value = nameInput;
    note.value = nameInput ? ' note ' : '';
    submit(form);
    await settle();
    expect(runtime.actions).toEqual([{ type: 'createAccount', accountIdentifier: 'new@example.test', name: nameInput.trim(), note: nameInput ? 'note' : '' }]);
    expect(root.querySelector('dialog')?.hasAttribute('open')).toBe(false);
  });

  it('控制台级别筛选、清空视图与更新检查反馈不修改网页', async () => {
    await mount(true);
    runtime.snapshot = { ...runtime.snapshot!, revision: 2, diagnostics: [
      { id: 1, timestamp: 1, level: 'info', accountId: null, code: 'info_event', safeMessage: 'info' },
      { id: 2, timestamp: 2, level: 'error', accountId: null, code: 'error_event', safeMessage: 'error' },
    ] };
    runtime.receive?.(runtime.snapshot);
    click(root, '.app-dock [data-action="console"]');
    const filter = root.querySelector<HTMLSelectElement>('.console select')!;
    filter.value = 'error';
    filter.dispatchEvent(new Event('change', { bubbles: true }));
    expect(root.querySelector('.logs')?.textContent).toContain('error_event');
    expect(root.querySelector('.logs')?.textContent).not.toContain('info_event');
    click(root, '.console [data-action="clear-console"]');
    expect(root.querySelector('.logs')?.textContent).toContain('暂无符合条件');
    click(root, '.app-dock [data-action="settings"]');
    await settle();
    click(root, '.settings-page [data-action="check-updates"]');
    await settle();
    expect(root.querySelector('#update-status')?.textContent).toContain('已是最新');
    expect(runtime.actions).toEqual([]);
  });

  it('dispose 后忽略快照事件并释放挂载节点', async () => {
    const dispose = await mount(true);
    expect(root.querySelector('.command-palette')).not.toBeNull();
    dispose();
    expect(root.querySelector('.command-palette')).toBeNull();
    const afterDispose = root.innerHTML;
    runtime.receive?.({ ...runtime.snapshot!, revision: 99 });
    expect(root.innerHTML).toBe(afterDispose);
  });
});
describe('工作台活动标签与账号菜单', () => {
  it('历史、刷新、新建与导航都绑定活动账号和活动标签', async () => {
    await mount(true);
    runtime.snapshot = { ...snapshotWithActiveTab(), revision: 2 };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-row[data-id="a"]');
    await settle();

    for (const action of ['back', 'forward', 'reload']) {
      click(root, `.browser-toolbar [data-action="${action}"]`);
      await settle();
      expect(runtime.actions.at(-1)).toEqual({ type: action, accountId: 'a', tabId: 'tab-a' });
    }
    runtime.snapshot = { ...runtime.snapshot!, revision: runtime.snapshot!.revision + 1, tabs: runtime.snapshot!.tabs.map(tab => ({ ...tab, loadState: 'loading' as const })) };
    runtime.receive?.(runtime.snapshot);
    click(root, '.browser-toolbar [data-action="stop"]');
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'stop', accountId: 'a', tabId: 'tab-a' });
    click(root, '.new-tab');
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'createTab', accountId: 'a', url: 'about:blank' });

    const form = root.querySelector<HTMLFormElement>('.address-form')!;
    const input = form.querySelector<HTMLInputElement>('input')!;
    input.value = 'https://muse.ai/settings';
    submit(form);
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'navigate', accountId: 'a', tabId: 'tab-a', url: 'https://muse.ai/settings' });

    const trigger = root.querySelector<HTMLButtonElement>('.account-menu-trigger[data-id="a"]')!;
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(trigger.disabled).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('#account-menu')?.textContent).toContain('刷新此账号当前标签');
    root.querySelector<HTMLButtonElement>('#account-menu [data-action="refresh-account"]')!.click();
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'reload', accountId: 'a', tabId: 'tab-a' });
    root.querySelector<HTMLButtonElement>('.account-menu-trigger[data-id="a"]')!.click();
    root.querySelector<HTMLButtonElement>('#account-menu [data-action="close-account-tabs"]')!.click();
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'closeAllTabs', accountId: 'a' });
  });

  it('账号行只显示已知值，未查、失败、查询中和失效额度不生成占位', async () => {
    await mount(true);
    const now = Date.now();
    const cases: Array<[WorkspaceSnapshot['runtimes'][number]['quota'], string]> = [
      [undefined, ''], [null, ''],
      [{ state: 'checking', remainingPercent: null, checkedAt: null, safeMessage: null }, ''],
      [{ state: 'unknown', remainingPercent: null, checkedAt: now, safeMessage: '网络错误' }, ''],
      [{ state: 'unknown', remainingPercent: 37, checkedAt: now, safeMessage: null }, ''],
      [{ state: 'available', remainingPercent: null, checkedAt: now, safeMessage: null }, ''],
      [{ state: 'available', remainingPercent: 37, checkedAt: null, safeMessage: null }, ''],
      [{ state: 'available', remainingPercent: 37, checkedAt: now - 300_001, safeMessage: null }, ''],
      [{ state: 'available', remainingPercent: 37, checkedAt: now + 60_000, safeMessage: null }, ''],
      [{ state: 'available', remainingPercent: 37, checkedAt: now, safeMessage: null }, '37%'],
      [{ state: 'depleted', remainingPercent: 0, checkedAt: now, safeMessage: null }, '0%'],
      [{ state: 'unlimited', remainingPercent: null, checkedAt: now, safeMessage: null }, '无限'],
    ];
    for (const [quota, value] of cases) {
      const snapshot = runtime.snapshot!;
      runtime.snapshot = { ...snapshot, revision: snapshot.revision + 1,
        accounts: snapshot.accounts.map(account => account.id === 'a' ? { ...account, accountIdentifier: 'local-A', name: '' } : account),
        runtimes: snapshot.runtimes.map(item => item.accountId === 'a' ? { ...item, quota } : item) };
      runtime.receive?.(runtime.snapshot);
      const row = root.querySelector('.account-row[data-id="a"]')!;
      expect(row.querySelector('.account-identifier')?.textContent).toBe('local-A');
      expect(row.querySelector('.account-name')).toBeNull();
      expect(row.querySelector('.account-probe-summary')?.textContent ?? '').toBe(value);
      if (!value) expect(row.querySelector('.account-probe-summary')).toBeNull();
      expect(row.textContent).not.toMatch(/账号[：:]|名称[：:]|额度[：:]|尚未查询|查询中|已过期|未知|未填写/);
    }
  });

  it('长账号保持一行并保留全文，第二行先名称后额度', async () => {
    await mount(true);
    const email = 'very-long-account-012345678901234567890123456789@example.test';
    runtime.snapshot = { ...runtime.snapshot!, revision: 2,
      accounts: runtime.snapshot!.accounts.map(account => account.id === 'a' ? { ...account, name: '合成名称', accountIdentifier: email } : account),
      runtimes: runtime.snapshot!.runtimes.map(item => item.accountId === 'a' ? { ...item, quota: { state: 'available' as const, remainingPercent: 37, checkedAt: Date.now(), safeMessage: null } } : item) };
    runtime.receive?.(runtime.snapshot);
    const row = root.querySelector<HTMLElement>('.account-row[data-id="a"]')!;
    const identifier = row.querySelector<HTMLElement>('.account-identifier')!;
    expect(identifier.dataset.line).toBe('single');
    expect(identifier.textContent).toBe(email);
    expect(identifier.classList.contains('account-identifier')).toBe(true);
    expect(identifier.textContent).toBe(email);
    const detail = row.querySelector('.account-detail')!;
    expect([...detail.children].map(item => item.className)).toEqual(['account-name', 'account-probe-summary']);
    expect(detail.querySelector('.account-name')?.textContent).toBe('合成名称');
    expect(detail.querySelector('.account-probe-summary')?.textContent).toBe('37%');
  });

  it('缺少账号标识的旧档案仍显示名称且只显示一次', async () => {
    await mount(true);
    runtime.snapshot = { ...runtime.snapshot!, revision: 2,
      accounts: runtime.snapshot!.accounts.map(account => account.id === 'a' ? { ...account, name: '旧账号甲', accountIdentifier: undefined } : account) };
    runtime.receive?.(runtime.snapshot);
    const row = root.querySelector('.account-row[data-id="a"]')!;
    expect(row.querySelector('.account-identifier')?.textContent).toBe('旧账号甲');
    expect(row.querySelector('.account-name')).toBeNull();
  });

  it('收起侧栏只保留图标和头像，展开后恢复账号操作与搜索', async () => {
    await mount(true);
    const compact = root.querySelector('.workspace-shell')!;
    click(root, '.sidebar [data-action="collapse-sidebar"]');
    expect(compact.classList.contains('compact')).toBe(true);
    const menuTriggers = root.querySelectorAll('.account-menu-trigger');
    expect(menuTriggers).toHaveLength(2);
    expect(root.querySelector('.account-search')).not.toBeNull();
    expect([...root.querySelectorAll('.account-row .avatar')]).toHaveLength(2);
    expect(menuTriggers[0].closest('.compact')).not.toBeNull();
    click(root, '.sidebar [data-action="collapse-sidebar"]');
    expect(compact.classList.contains('compact')).toBe(false);
    expect(root.querySelectorAll('.account-menu-trigger')).toHaveLength(2);
    expect(root.querySelector('.account-search')).not.toBeNull();
  });

  it('极简侧栏偏好写入 localStorage 并在重新挂载后恢复，同时渲染头像额度环', async () => {
    await mount(true);
    expect(root.querySelector('.avatar-quota-ring')).not.toBeNull();
    click(root, '.sidebar [data-action="collapse-sidebar"]');
    expect(localStorage.getItem('muse-multiple:sidebar-compact')).toBe('1');
    for (const dispose of disposers) dispose();
    disposers = [];
    root.replaceChildren();
    await mount(true);
    expect(root.querySelector('.workspace-shell')?.classList.contains('compact')).toBe(true);
    expect(root.querySelector('.collapse-button')?.getAttribute('aria-expanded')).toBe('false');
    click(root, '.sidebar [data-action="collapse-sidebar"]');
    expect(localStorage.getItem('muse-multiple:sidebar-compact')).toBe('0');
  });

  it('旧 QQ 邮箱完整显示一次，切换只使用原 UUID 且不修改邮箱', async () => {
    await mount(true);
    const email = 'legacy-qq-fixture-012345678901234567890@qq.com';
    runtime.snapshot = { ...runtime.snapshot!, revision: 2,
      accounts: runtime.snapshot!.accounts.map(account => account.id === 'a' ? { ...account, name: email } : account) };
    runtime.receive?.(runtime.snapshot);
    const row = root.querySelector('.account-row[data-id="a"]')!;
    expect(row.querySelector('.account-identifier')?.textContent).toBe(email);
    expect(row.querySelector('.account-name')).toBeNull();
    expect(row.textContent?.split(email)).toHaveLength(2);
    expect(row.getAttribute('title')).toBe(email);
    click(root, '.account-row[data-id="a"]');
    await settle();
    expect(runtime.actions).toEqual([{ type: 'activateAccount', accountId: 'a' }]);
    expect(runtime.snapshot!.accounts[0].name).toBe(email);
  });

  it('仪表盘批量刷新并行发起多个账号的额度探测并等待全部完成', async () => {
    await mount(true);
    const snapshot = { ...baseSnapshot(), revision: runtime.snapshot!.revision + 1 };
    snapshot.tabs = [
      { id: 'tab-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: 'tab-b', accountId: 'b', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
    ];
    snapshot.runtimes = [
      { accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'tab-a', protectionReasons: [] },
      { accountId: 'b', lifecycle: 'background', sessionStatus: 'unknown', activeTabId: 'tab-b', protectionReasons: [] },
    ];
    runtime.snapshot = snapshot;
    runtime.delayQuotaResults = true;
    runtime.receive?.(snapshot);
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    click(root, '[data-action="refresh-all-quotas"]');
    await vi.waitFor(() => {
      expect(root.querySelector('[data-dashboard-quota-status]')?.textContent).toContain('全部成功');
    });
    expect(runtime.quotaStartStates[0]).toBe(null);
    expect(runtime.quotaStartStates[1]).toBe('checking');
  });

  it('批量额度刷新只触及就绪账号，失败后继续并按终态显示失败', async () => {
    await mount(true);
    const snapshot = { ...baseSnapshot(), revision: runtime.snapshot!.revision + 1 };
    snapshot.accounts.push({ id: 'c', name: 'C', note: '', lastUsedAt: 0 });
    snapshot.tabs = [
      { id: 'tab-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: 'tab-b', accountId: 'b', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
    ];
    snapshot.runtimes = [
      { accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'tab-a', protectionReasons: [] },
      { accountId: 'b', lifecycle: 'background', sessionStatus: 'unknown', activeTabId: 'tab-b', protectionReasons: [] },
      { accountId: 'c', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
    ];
    runtime.snapshot = snapshot;
    runtime.receive?.(snapshot);
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    runtime.failActions = ['refreshQuota'];
    click(root, '[data-action="refresh-all-quotas"]');
    await vi.waitFor(() => expect(root.querySelector('[data-dashboard-quota-status]')?.textContent).toContain('2 个结果失败'));
    expect(runtime.actions).toEqual([
      { type: 'refreshQuota', accountId: 'a', tabId: 'tab-a' },
      { type: 'refreshQuota', accountId: 'b', tabId: 'tab-b' },
    ]);
  });

  it('从账号菜单探测：侧栏只展示持久资料和额度，诊断仍在独立反馈区', async () => {
    await mount(true);
    runtime.snapshot = { ...snapshotWithActiveTab(), revision: 2 };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-menu-trigger[data-id="a"]');
    click(root, '#account-menu [data-action="check-account-session"]');
    await settle();
    expect(runtime.actions).toEqual([
      { type: 'checkAccountSession', accountId: 'a', tabId: 'tab-a' },
      { type: 'detectAccountProfile', accountId: 'a', tabId: 'tab-a' },
      { type: 'refreshQuota', accountId: 'a', tabId: 'tab-a' },
    ]);
    expect(root.querySelector('.account-feedback')?.textContent).toContain('账号「A」');
    expect(root.querySelector('.account-feedback')?.textContent).toContain('暂不能确认登录状态');
    expect(root.querySelector('.account-feedback')?.textContent).toContain('尚未读取');

    const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
    const accountRuntime = {
      ...runtime.snapshot.runtimes[0], sessionStatus: 'confirmed' as const,
      profileStatus: 'available' as const, profileMessage: '只读取到部分智能体资料；缺失字段保持原值。',
      quota: { state: 'available' as const, remainingPercent: 37, checkedAt: Date.now(), safeMessage: null },
      museProfile: { displayName: 'Muse <蓝>', avatarDataUrl: avatar },
    };
    const syncedAccount = { ...runtime.snapshot.accounts[0], name: '智能体甲', accountIdentifier: 'local-A', avatarDataUrl: avatar, note: '合成备注', groupName: '合成分组', tags: ['合成标签'], pinned: true };
    const otherRuntime = { ...runtime.snapshot.runtimes[1], lifecycle: 'sleeping' as const, quota: { state: 'unknown' as const, remainingPercent: null, checkedAt: Date.now(), safeMessage: '合成网络错误' } };
    accountRuntime.museProfile.avatarDataUrl = 'https://untrusted.example.test/runtime.png';
    runtime.snapshot = { ...runtime.snapshot, revision: runtime.snapshot.revision + 1, accounts: [syncedAccount, runtime.snapshot.accounts[1]], runtimes: [accountRuntime, otherRuntime] };
    runtime.receive?.(runtime.snapshot);
    const row = root.querySelector('.account-row[data-id="a"]')!;
    expect(row?.querySelector('.account-name')?.textContent).toBe('智能体甲');
    expect(row?.querySelector('.account-identifier')?.textContent).toContain('local-A');
    expect(row.textContent).toContain('37%');
    expect(row?.querySelector('img')?.getAttribute('src')).toBe(avatar);
    expect(row?.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(root.querySelector('.account-feedback')?.textContent).toContain('会话有效');
    expect(root.querySelector('.account-feedback')?.textContent).toContain('只读取到部分智能体资料');
    expect(root.querySelector('.account-feedback')?.textContent).toContain('37%');
    const otherRow = root.querySelector('.account-row[data-id="b"]')!;
    const list = root.querySelector('#account-list')!;
    const rowDetails = /合成备注|合成分组|合成标签|Muse <蓝>|合成网络错误|置顶|当前|活跃|休眠/;
    const listDetails = /合成备注|合成标签|Muse <蓝>|合成网络错误|置顶|当前|活跃|休眠/;
    expect(list.textContent).not.toMatch(listDetails);
    expect([...list.querySelectorAll('.account-row')].map(element => element.textContent ?? '').join(' ')).not.toMatch(rowDetails);
    expect([...list.querySelectorAll('.account-row[title]')].map(element => element.getAttribute('title')).join(' ')).not.toMatch(rowDetails);
    expect(list.querySelector('.sidebar-folder-name')?.textContent).toBe('合成分组');
    expect(otherRow?.textContent).not.toContain('37%');
    expect(otherRow?.querySelector('img')).toBeNull();
    expect(otherRow?.textContent).not.toContain('智能体甲');
    expect(root.innerHTML).not.toContain('untrusted.example.test');
    const recent = root.querySelector('.recent-card[data-id="a"]')!;
    expect(recent.getAttribute('aria-label')).toContain('智能体甲（local-A）');
    expect(recent.querySelector('img')?.getAttribute('src')).toBe(avatar);
    row!.querySelector('img')!.dispatchEvent(new Event('error'));
    expect(row!.querySelector('img')).toBeNull();
    expect(row!.querySelector('.avatar')?.textContent).toBe('智');
    expect(recent.querySelector('img')).not.toBeNull();
    const search = root.querySelector<HTMLInputElement>('.account-search')!;
    search.value = 'LOCAL-A';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect([...root.querySelectorAll<HTMLElement>('.account-row')].map(item => item.dataset.id)).toEqual(['a']);
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    const [target, other] = root.querySelectorAll('.overview-account');
    expect(target.textContent).toContain('智能体甲');
    expect(target.querySelector('img')?.getAttribute('src')).toBe(avatar);
    expect(other.textContent).not.toContain('local-A');
    expect(other.querySelector('img')).toBeNull();
  });

  it('探测账号依次发三条独立命令，任一命令失败仍继续其余两项', async () => {
    await mount(true);
    runtime.snapshot = { ...snapshotWithActiveTab(), revision: 2 };
    runtime.receive?.(runtime.snapshot);
    runtime.failActions = ['checkAccountSession'];
    click(root, '.account-menu-trigger[data-id="a"]');
    click(root, '#account-menu [data-action="check-account-session"]');
    await settle();
    await settle();
    expect(runtime.actions.map(action => action.type)).toEqual(['checkAccountSession', 'detectAccountProfile', 'refreshQuota']);
    expect(root.querySelector('.error-banner')?.textContent).toContain('会话检查进行中');
  });

  it('搜索和中文输入法组合期间不重建账号列表，组合结束后应用过滤', async () => {
    await mount(true);
    const search = root.querySelector<HTMLInputElement>('.account-search')!;
    search.focus();
    search.value = 'B';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelectorAll('.account-row')).toHaveLength(1);
    expect(root.querySelector('.account-identifier')?.textContent).toBe('B');
    const composition = root.querySelector<HTMLInputElement>('.account-search')!;
    composition.focus();
    composition.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    composition.value = 'A';
    composition.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('.account-identifier')?.textContent).toBe('B');
    composition.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    expect(root.querySelector('.account-identifier')?.textContent).toBe('A');
    composition.value = 'missing';
    composition.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('.sidebar-empty')?.textContent).toContain('没有匹配的账号');
  });
});
describe('工作台错误与确认分支', () => {
  it('单标签关闭先确认，取消不分派；确认只关闭所属标签', async () => {
    await mount(true);
    runtime.snapshot = { ...snapshotWithActiveTab(), revision: 2 };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-row[data-id="a"]');
    await settle();
    const confirmation = vi.fn(() => false);
    window.confirm = confirmation;
    click(root, '[data-action="close-tab"][data-id="tab-a"]');
    await settle();
    expect(confirmation).toHaveBeenCalledOnce();
    expect(runtime.actions.filter(action => action.type === 'closeTab')).toEqual([]);
    expect(root.querySelector('[data-action="activate-tab"][data-id="tab-a"]')).not.toBeNull();
    confirmation.mockReturnValue(true);
    click(root, '[data-action="close-tab"][data-id="tab-a"]');
    await settle();
    expect(runtime.actions.filter(action => action.type === 'closeTab')).toEqual([{ type: 'closeTab', accountId: 'a', tabId: 'tab-a' }]);
  });

  it('invalid_layout 写入控制台；普通布局错误显示横幅', async () => {
    await mount(true);
    runtime.layoutError = { code: 'invalid_layout' };
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    expect(root.querySelector<HTMLElement>('.error-banner')?.hidden).toBe(true);
    click(root, '.app-dock [data-action="console"]');
    expect(root.querySelector('.logs')?.textContent).toContain('layout_rejected');

    runtime.layoutError = { safeMessage: '一般布局错误' };
    click(root, '.app-dock [data-action="settings"]');
    await settle();
    expect(root.querySelector<HTMLElement>('.error-banner')?.hidden).toBe(false);
    expect(root.querySelector('.error-banner')?.textContent).toContain('一般布局错误');
  });

  it('管理操作尊重取消确认，操作错误使用安全摘要，固定外链走受限命令', async () => {
    await mount(true);
    runtime.snapshot = { ...snapshotWithActiveTab(), revision: 2 };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-row[data-id="a"]');
    await settle();

    window.confirm = (() => false) as typeof window.confirm;
    const before = runtime.actions.length;
    click(root, '[data-action="close-all-tabs"]');
    await settle();
    expect(runtime.actions).toHaveLength(before);

    window.confirm = (() => true) as typeof window.confirm;
    runtime.actionError = { safeMessage: '合成管理操作失败' };
    click(root, '.app-dock [data-action="github"]');
    await settle();
    expect(root.querySelector('.error-banner')?.textContent).toContain('合成管理操作失败');

    runtime.actionError = null;
    click(root, '.error-banner [data-action="dismiss-error"]');
    expect(root.querySelector<HTMLElement>('.error-banner')?.hidden).toBe(true);
    click(root, '.app-dock [data-action="docs"]');
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'openProjectLink', kind: 'docs' });
  });
});
describe('工作台编辑与清理路径', () => {
  it('从非当前账号编辑：旧邮箱回填，三个字段独立保存到原 UUID 且保留头像', async () => {
    await mount(true);
    const snapshot = baseSnapshot();
    snapshot.revision = 2;
    snapshot.activeAccountId = 'a';
    const savedAvatar = 'data:image/png;base64,AA==';
    snapshot.accounts[1].name = 'legacy@example.test';
    Object.assign(snapshot.accounts[1], { avatarDataUrl: savedAvatar });
    snapshot.runtimes[1] = { accountId: 'b', lifecycle: 'background', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] };
    runtime.snapshot = snapshot;
    runtime.receive?.(snapshot);

    const legacyRow = root.querySelector('.account-row[data-id="b"]')!;
    expect(legacyRow.textContent?.match(/legacy@example\.test/g)).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('.account-menu-trigger[data-id="b"]')!.click();
    root.querySelector<HTMLButtonElement>('#account-menu [data-action="edit-account"]')!.click();
    await settle();
    const form = root.querySelector<HTMLFormElement>('.dialog-form')!;
    const { identifier, name, note } = accountFields(form);
    expect(identifier.value).toBe('legacy@example.test');
    expect(name.value).toBe('');
    expect(note.value).toBe('work');
    identifier.value = 'A';
    identifier.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('#dialog-hint')?.textContent).not.toContain('已有同名');
    name.value = 'A';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('#dialog-hint')?.textContent).toContain('已有同名');
    identifier.value = ' local-B ';
    name.value = ' Renamed ';
    note.value = ' note ';
    submit(form);
    await settle();
    expect(runtime.actions).toEqual([{ type: 'updateAccount', accountId: 'b', accountIdentifier: 'local-B', name: 'Renamed', note: 'note' }]);
    expect(root.querySelector('.account-feedback')?.textContent).toContain('Renamed');
    const updatedAccount = { ...runtime.snapshot!.accounts[1], name: 'Renamed', note: 'note', accountIdentifier: 'local-B' };
    const updated = { ...runtime.snapshot!, revision: runtime.snapshot!.revision + 1, accounts: runtime.snapshot!.accounts.map(account => account.id === 'b' ? updatedAccount : account) };
    runtime.snapshot = updated;
    runtime.receive?.(updated);
    const updatedRow = root.querySelector('.account-row[data-id="b"]')!;
    expect(updatedRow.querySelector('.account-name')?.textContent).toBe('Renamed');
    expect(updatedRow.querySelector('.account-identifier')?.textContent).toContain('local-B');
    expect(updatedRow.querySelector('img')?.getAttribute('src')).toBe(savedAvatar);
  });

  it('保留旧账号名称并允许补齐账号标识、清空名称后仍可编辑', async () => {
    await mount(true);
    const oldIdentifier = root.querySelector('.account-row[data-id="b"] .account-identifier')?.textContent ?? '';
    expect(oldIdentifier).toBe('B');
    expect(root.querySelector('.account-row[data-id="b"] .account-name')).toBeNull();
    click(root, '.account-menu-trigger[data-id="b"]');
    click(root, '#account-menu [data-action="edit-account"]');
    await settle();
    const form = root.querySelector<HTMLFormElement>('.dialog-form')!;
    const { identifier, name, note } = accountFields(form);
    expect(identifier.value).toBe('');
    expect(name.value).toBe('B');
    identifier.value = '   ';
    name.focus();
    submit(form);
    await settle();
    expect(root.querySelector('dialog')?.open).toBe(true);
    expect(form.querySelector('#dialog-error')?.textContent).toContain('账号');
    expect(document.activeElement).toBe(identifier);
    expect(runtime.actions).toEqual([]);

    const email = 'local-only@example.test';
    identifier.value = email;
    name.value = '  ';
    note.value = '';
    submit(form);
    await settle();
    expect(runtime.actions).toEqual([{ type: 'updateAccount', accountId: 'b', accountIdentifier: email, name: '', note: '' }]);
    const snapshot = runtime.snapshot!;
    runtime.receive?.({ ...snapshot, revision: snapshot.revision + 1, accounts: snapshot.accounts.map(account =>
      account.id === 'b' ? { ...account, accountIdentifier: email, name: '', note: '' } : account) });
    const row = root.querySelector('.account-row[data-id="b"]')!;
    expect(row.querySelector('.account-identifier')?.textContent).toContain(email);
    expect(row.textContent?.split(email)).toHaveLength(2);
    click(root, '.account-menu-trigger[data-id="b"]');
    click(root, '#account-menu [data-action="edit-account"]');
    await settle();
    expect(root.querySelector('dialog')?.open).toBe(true);
    expect(root.querySelector<HTMLInputElement>('#dialog-account')?.value).toBe(email);
    expect(root.querySelector<HTMLInputElement>('#dialog-input')?.value).toBe('');
  });

  it('名称留空时关页、休眠与删除的确认都标明目标账号，取消后不分派', async () => {
    await mount(true);
    const snapshot = snapshotWithActiveTab();
    snapshot.revision = 2;
    snapshot.accounts[0] = { ...snapshot.accounts[0], name: '', accountIdentifier: 'local-A' };
    snapshot.activeAccountId = 'b';
    snapshot.runtimes[0].lifecycle = 'background';
    runtime.receive?.(snapshot);
    const confirm = vi.fn(() => false);
    window.confirm = confirm;
    for (const action of ['close-account-tabs', 'sleep-account', 'delete-account']) {
      click(root, '.account-menu-trigger[data-id="a"]');
      click(root, `#account-menu [data-action="${action}"]`);
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('local-A'));
      confirm.mockClear();
    }
    expect(runtime.actions).toEqual([]);
  });

  it('清理确认取消不执行命令，确认后重试且移除提示', async () => {
    await mount(true);
    const snapshot = { ...runtime.snapshot!, revision: 2, diagnostics: [
      { id: 1, timestamp: 1, level: 'warn' as const, accountId: null, code: 'profile_cleanup_pending', safeMessage: 'pending' },
    ] };
    runtime.snapshot = snapshot;
    runtime.receive?.(snapshot);
    click(root, '.app-dock [data-action="settings"]');
    await settle();
    expect(root.querySelector('.settings-page')?.textContent).toContain('重试资料清理');
    window.confirm = (() => false) as typeof window.confirm;
    const count = runtime.actions.length;
    click(root, '[data-action="retry-profile-cleanup"]');
    await settle();
    expect(runtime.actions).toHaveLength(count);
    window.confirm = (() => true) as typeof window.confirm;
    click(root, '[data-action="retry-profile-cleanup"]');
    await settle();
    expect(runtime.actions.at(-1)).toEqual({ type: 'retryProfileCleanup' });
  });
});

describe('创意台导航与生成流程', () => {
  it('出现在左侧 App Dock，点击进入创意台并通过顶部 Hub Tabs 切换图片和视频工作台', async () => {
    await mount(true);
    const studio = root.querySelector('.app-dock [data-action="open-creative-hub"]')!;
    expect(studio).not.toBeNull();
    expect(root.querySelector('.sidebar .add-nav')).toBeNull();
    click(root, '[data-action="open-creative-hub"]');
    await settle();
    expect((root.querySelector<HTMLElement>('.hub-tabs-bar'))?.hidden).toBe(false);
    expect(root.querySelector('.creative-page')?.getAttribute('data-creative-mode')).toBe('image');
    expect((root.querySelector<HTMLElement>('.browser-view'))?.hidden).toBe(true);
    click(root, '.hub-tabs-bar [data-action="creative-video"]');
    await settle();
    expect(root.querySelector('.creative-page h1')?.textContent).toBe('视频工作台');
  });

  it('无需连接配置或指定账号即可提交图片任务并显示预览', async () => {
    await mount(true);
    click(root, '[data-action="open-creative-hub"]');
    await settle();
    click(root, '.hub-tabs-bar [data-action="creative-image"]');
    await settle();
    expect(root.querySelector('[name="apiKey"], [name="accountId"], [name="baseUrl"]')).toBeNull();
    const form = root.querySelector<HTMLFormElement>('.creative-generate-form')!;
    (form.elements.namedItem('prompt') as HTMLTextAreaElement).value = '合成提示词';
    (form.elements.namedItem('size') as HTMLSelectElement).value = '1024x1024';
    submit(form);
    await settle();
    expect(runtime.generateImage).toHaveBeenCalledExactlyOnceWith('合成提示词', '1024x1024');
    expect(root.querySelector('.creative-image-result')?.getAttribute('src')).toBe('http://127.0.0.1:18610/v1/media/result.png');
  });

  it('无关快照不会替换提示词或夺走焦点', async () => {
    await mount(true);
    click(root, '[data-action="open-creative-hub"]');
    await settle();
    click(root, '.hub-tabs-bar [data-action="creative-image"]');
    await settle();
    const prompt = root.querySelector<HTMLTextAreaElement>('#creative-prompt')!;
    prompt.value = '未完成的输入';
    prompt.focus();
    runtime.receive?.({ ...runtime.snapshot!, revision: 10 });
    expect(root.querySelector('#creative-prompt')).toBe(prompt);
    expect(prompt.value).toBe('未完成的输入');
    expect(document.activeElement).toBe(prompt);
  });
});

describe('创意台任务、草稿和账号池', () => {
  const service = { connected: true, baseUrl: 'http://127.0.0.1:18610' };
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const form = () => get<HTMLFormElement>('.creative-generate-form');
  const submitTask = (prompt: string) => { get<HTMLTextAreaElement>('#creative-prompt').value = prompt; submit(form()); };
  const routeTo = async (mode: CreativeMode) => {
    click(root, '[data-action="open-creative-hub"]');
    await Promise.resolve();
    click(root, `.hub-tabs-bar [data-action="creative-${mode}"]`);
    await Promise.resolve();
  };
  const task = (mode: CreativeMode, id: string, status: CreativeTask['status']): CreativeTask => ({ mode, id, status, progress: status === 'processing' ? 35 : 0, mediaUrl: status === 'completed' ? `${service.baseUrl}/v1/media/${id}.${mode === 'image' ? 'png' : 'mp4'}` : null });
  const start = async (mode: CreativeMode) => { const dispose = await mount(true); await routeTo(mode); await settle(); return dispose; };
  function pick(file: File) {
    const dt = new DataTransfer(); dt.items.add(file);
    const input = get<HTMLInputElement>('#creative-reference');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
  }
  afterEach(() => { vi.useRealTimers(); });

  it('参考图和首帧保留在各自草稿中；折叠和账号往返后仍可提交，只在提交时读取', async () => {
    await start('image');
    runtime.snapshot = { ...snapshotWithActiveTab(), revision: 2 }; runtime.receive!(runtime.snapshot);
    const slot = get('.native-slot');
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL');
    const imgPrompt = get<HTMLTextAreaElement>('#creative-prompt');
    imgPrompt.value = '  图片草稿  ';
    get<HTMLSelectElement>('#creative-size').value = '1024x1536';
    pick(new File([new Uint8Array([137, 80, 78, 71])], 'fixture.png', { type: 'image/png' }));
    expect(get('.creative-reference-name').textContent).toContain('fixture.png');
    expect(get('.creative-page h1').textContent).toBe('图片工作台');
    await routeTo('video');
    expect(get<HTMLTextAreaElement>('#creative-prompt').value).toBe('');
    expect(get('.creative-reference-name').textContent).toBe('');
    get<HTMLSelectElement>('#creative-ratio').value = '9:16';
    pick(new File([new Uint8Array([255, 216, 255])], 'frame.jpg', { type: 'image/jpeg' }));
    expect(read).not.toHaveBeenCalled();
    submitTask('视频草稿'); submit(form());
    await vi.waitFor(() => expect(runtime.generateVideo).toHaveBeenCalledExactlyOnceWith('视频草稿', '9:16', 'data:image/jpeg;base64,/9j/'));
    expect(root.innerHTML).not.toContain('data:image/');
    click(root, '.account-row[data-id="a"]'); await settle();
    expect(get('.browser-view').hidden).toBe(false);
    expect(get('.native-slot')).toBe(slot);
    expect(get('.tabs').textContent).toContain('Muse');
    expect(runtime.actions).toEqual([{ type: 'activateAccount', accountId: 'a' }]);
    await routeTo('image');
    expect(get('#creative-prompt')).toBe(imgPrompt);
    expect(imgPrompt.value).toBe('  图片草稿  ');
    expect(get<HTMLSelectElement>('#creative-size').value).toBe('1024x1536');
    expect(get('.creative-reference-name').textContent).toContain('fixture.png');
    expect(get('.creative-active-count').textContent).toContain('0 项');
    submit(form());
    await vi.waitFor(() => expect(runtime.generateImage).toHaveBeenCalledExactlyOnceWith('图片草稿', '1024x1536', 'data:image/png;base64,iVBORw=='));
    click(root, '[data-action="creative-remove-reference"]');
    expect(get<HTMLInputElement>('#creative-reference').files).toHaveLength(0);
    expect(get('.creative-reference-name').textContent).toBe('');
    await routeTo('video');
    expect(get('.creative-active-count').textContent).toContain('1 项');
    expect(get('.creative-reference-name').textContent).toContain('frame.jpg');
    expect(get<HTMLSelectElement>('#creative-ratio').value).toBe('9:16');
    expect(get<HTMLTextAreaElement>('#creative-prompt').value).toBe('视频草稿');
    expect(get('.creative-results').textContent).not.toContain('图片草稿');
  });

  it('无效文件及空白提示词无法提交，移除后恢复纯文本生成；桥接失败不阻断后续提交', async () => {
    await start('image');
    const button = get<HTMLButtonElement>('.creative-submit');
    pick(new File(['fixture'], 'not-an-image.svg', { type: 'image/svg+xml' }));
    expect(button.disabled).toBe(true);
    expect(get('#creative-file-error').textContent).toContain('PNG');
    submitTask('不能提交');
    expect(document.activeElement).toBe(get<HTMLInputElement>('#creative-reference'));
    expect(runtime.generateImage).not.toHaveBeenCalled();
    click(root, '[data-action="creative-remove-reference"]');
    expect(button.disabled).toBe(false);
    submitTask('  ');
    expect(get('#creative-submit-error').textContent).toContain('提示词');
    expect(document.activeElement).toBe(get<HTMLTextAreaElement>('#creative-prompt'));
    expect(get<HTMLTextAreaElement>('#creative-prompt').getAttribute('aria-invalid')).toBe('true');
    expect(runtime.generateImage).not.toHaveBeenCalled();
    runtime.generateImage.mockRejectedValueOnce({ safeMessage: '合成提交失败' });
    submitTask('合成重试'); await settle();
    expect(get('#creative-submit-error').textContent).toBe('合成提交失败');
    expect(button.disabled).toBe(false);
    submit(form()); await settle();
    expect(runtime.generateImage.mock.lastCall).toEqual(['合成重试', '1024x1024']);
    expect(get('#creative-submit-error').textContent).toBe('');
    expect(get('.creative-image-result')).toBeTruthy();
  });

  it('跨路由轮询互不覆盖；提示词和已完成的视频不受快照、其他任务和保存影响', async () => {
    await start('image'); vi.useFakeTimers();
    runtime.generateImage.mockResolvedValue(task('image', 'i', 'queued'));
    submitTask('后台图片'); await vi.advanceTimersByTimeAsync(0);
    await routeTo('video');
    runtime.generateVideo.mockResolvedValueOnce(task('video', 'v', 'completed')).mockResolvedValueOnce(task('video', 'v2', 'queued'));
    submitTask('可播放视频'); await vi.advanceTimersByTimeAsync(0);
    const video = get<HTMLVideoElement>('video');
    video.currentTime = 2;
    submitTask('第二个视频'); await vi.advanceTimersByTimeAsync(0);
    const prompt = get<HTMLTextAreaElement>('#creative-prompt');
    prompt.focus(); prompt.value = '下一个草稿'; prompt.setSelectionRange(1, 3);
    runtime.receive!({ ...runtime.snapshot!, revision: 10 });
    runtime.creativeTask.mockImplementation(async (mode: CreativeMode, id: string) => task(mode, id, 'completed'));
    await vi.advanceTimersByTimeAsync(2500);
    expect(runtime.creativeTask.mock.calls).toEqual([['image', 'i'], ['video', 'v2']]);
    expect(get('[data-task-id="v"] video')).toBe(video);
    expect(video.currentTime).toBe(2);
    expect(document.activeElement).toBe(prompt);
    expect([prompt.value, prompt.selectionStart, prompt.selectionEnd]).toEqual(['下一个草稿', 1, 3]);
    expect(get('.creative-active-count').textContent).toContain('0 项');
    expect(get('.creative-results').textContent).not.toContain('后台图片');
    const saveButton = get<HTMLButtonElement>('[data-task-id="v"] [data-action="creative-save"]');
    runtime.saveCreativeResult.mockRejectedValueOnce({ safeMessage: '合成写入失败' });
    saveButton.click(); await vi.advanceTimersByTimeAsync(0);
    expect(get('[data-task-id="v"] .creative-save-status').textContent).toContain('合成写入失败');
    expect(saveButton.disabled).toBe(false);
    const saving = deferred<string>(); runtime.saveCreativeResult.mockReturnValueOnce(saving.promise);
    saveButton.click(); saveButton.click();
    expect(saveButton.disabled).toBe(true);
    expect(get('[data-task-id="v"] .creative-save-status').textContent).toContain('正在保存');
    saving.resolve('fixture-video-2.mp4'); await vi.advanceTimersByTimeAsync(0);
    expect(runtime.saveCreativeResult.mock.calls).toEqual([['video', 'v'], ['video', 'v']]);
    expect(get('[data-task-id="v"] .creative-save-status').textContent).toContain('fixture-video-2.mp4');
    expect(saveButton.disabled).toBe(true);
    expect(get('[data-task-id="v"] video')).toBe(video);
    await routeTo('image');
    expect(get('.creative-image-result')).toBeTruthy();
    click(root, '[data-action="creative-save"]'); await vi.advanceTimersByTimeAsync(10000);
    expect(runtime.saveCreativeResult.mock.lastCall).toEqual(['image', 'i']);
    expect(get('.creative-save-status').textContent).toContain('fixture-1.png');
    expect(runtime.creativeTask).toHaveBeenCalledTimes(2);
  });

  it('临时查询错误有界重试并可手动恢复；不存在、权限错误及服务端失败停止轮询', async () => {
    await start('video'); vi.useFakeTimers();
    runtime.generateVideo.mockImplementation(async (id: string) => task('video', id, 'queued'));
    for (const id of ['transient', 'missing', 'denied', 'failed']) { submitTask(id); await vi.advanceTimersByTimeAsync(0); }
    runtime.creativeTask.mockImplementation(async (mode: CreativeMode, id: string) => {
      if (id === 'transient') throw { safeMessage: '本机服务暂时离线', retryable: true };
      if (id === 'missing') throw { safeMessage: '任务不存在', code: 'creative_task_not_found', retryable: true };
      if (id === 'denied') throw { safeMessage: '访问被拒绝', retryable: false };
      return task(mode, id, 'failed');
    });
    await vi.advanceTimersByTimeAsync(2500);
    expect(get('[data-task-id="missing"]').textContent).toContain('已停止查询');
    expect(get('[data-task-id="denied"]').textContent).toContain('访问被拒绝');
    expect(get('[data-task-id="failed"]').textContent).toContain('生成失败');
    expect(get('[data-task-id="transient"]').textContent).toContain('自动重试');
    await vi.advanceTimersByTimeAsync(15000);
    expect(runtime.creativeTask).toHaveBeenCalledTimes(6);
    expect(get('.creative-active-count').textContent).toContain('0 项');
    expect(get('[data-task-id="transient"]').textContent).toContain('已暂停查询');
    runtime.creativeTask.mockResolvedValue(task('video', 'transient', 'completed'));
    click(root, '[data-action="creative-retry"]');
    expect(get('.creative-active-count').textContent).toContain('1 项');
    await vi.advanceTimersByTimeAsync(12000);
    expect(runtime.creativeTask).toHaveBeenCalledTimes(7);
    expect(get('[data-task-id="transient"] video')).toBeTruthy();
  });

  it('账号池清空后不能提交，新增账号后无需重新选择或切换页面', async () => {
    await start('image');
    runtime.receive!({ ...baseSnapshot(), revision: 10, accounts: [] });
    expect(get<HTMLButtonElement>('.creative-submit').disabled).toBe(true);
    submitTask('空池禁止提交');
    expect(runtime.generateImage).not.toHaveBeenCalled();
    runtime.receive!({ ...baseSnapshot(), revision: 11 });
    expect(get<HTMLButtonElement>('.creative-submit').disabled).toBe(false);
    submitTask('直接提交'); await settle();
    expect(runtime.generateImage).toHaveBeenCalledExactlyOnceWith('直接提交', '1024x1024');
  });

  it('超过 20 个任务仍全部跟踪；在账号页也继续轮询，重复任务编号只出现一次', async () => {
    await start('image'); vi.useFakeTimers();
    const ids = Array.from({ length: 21 }, (_, index) => `fixture-${index}`);
    runtime.generateImage.mockImplementation(async (id: string) => task('image', id, 'queued'));
    for (const id of [...ids, ids[0]]) { submitTask(id); await vi.advanceTimersByTimeAsync(0); }
    expect(root.querySelectorAll('.creative-task')).toHaveLength(ids.length);
    expect(get('.creative-active-count').textContent).toContain('21 项');
    click(root, '.account-row[data-id="a"]'); await vi.advanceTimersByTimeAsync(0);
    expect(get('.browser-view').hidden).toBe(false);
    runtime.creativeTask.mockImplementation(async (mode: CreativeMode, id: string) => task(mode, id, 'completed'));
    await vi.advanceTimersByTimeAsync(2500);
    expect(runtime.creativeTask.mock.calls).toEqual(ids.map(id => ['image', id]));
    expect(root.querySelector('.creative-page')).toBeNull();
    await routeTo('image');
    expect(root.querySelectorAll('[data-action="creative-save"]')).toHaveLength(ids.length);
    expect(get('.creative-active-count').textContent).toContain('0 项');
  });
});

describe('新增功能路由', () => {
  it('从侧栏进入视频画布、共享知识与角色及代理池页面，并记住 Hub 上次子页', async () => {
    await mount(false);
    click(root, '.app-dock [data-action="open-creative-hub"]');
    await settle();
    click(root, '.hub-tabs-bar [data-action="video-canvas"]');
    await settle();
    expect(root.querySelector('.page-view h1')?.textContent).toBe('视频画布');

    click(root, '.app-dock [data-action="open-tools-hub"]');
    await settle();
    click(root, '.hub-tabs-bar [data-action="groups"]');
    await settle();
    expect(root.querySelector('.page-view h1')?.textContent).toBe('共享知识与角色');

    click(root, '.app-dock [data-action="proxy-pools"]');
    await settle();
    expect(root.querySelector('.page-view h1')?.textContent).toBe('账号代理池');

    click(root, '.app-dock [data-action="open-creative-hub"]');
    await settle();
    expect(root.querySelector('.page-view h1')?.textContent).toBe('视频画布');
  });
});
describe('累计本机功能导航', () => {
  it('从设备迁移切到账号再返回时重新显示空的解锁表单', async () => {
    await mount(true);
    click(root, '.app-dock [data-action="open-tools-hub"]');
    await settle();
    click(root, '.hub-tabs-bar [data-action="device-transfer"]');
    await settle();
    const field = () => root.querySelector<HTMLInputElement>('.page-view [name="devicePassphrase"]');
    field()!.value = 'synthetic-unsent';
    click(root, '.account-row[data-id="a"]');
    await settle();
    expect(root.querySelector<HTMLElement>('.page-view')!.hidden).toBe(true);
    expect(field()).toBeNull();
    click(root, '.app-dock [data-action="open-tools-hub"]');
    await settle();
    expect(field()?.value).toBe('');
  });

  it('历史页同步当前账号，返回时刷新一次，普通工作区更新不重复读取', async () => {
    await mount(true);
    runtime.taskHistory.mockResolvedValue({ revision: 1, downloads: [], creativeTasks: [
      { id: 'old', accountId: 'b', mode: 'image', status: 'unknown', threadId: 'thread', updatedAt: 1 },
    ] });
    click(root, '.app-dock [data-action="open-tools-hub"]');
    await settle();
    click(root, '.hub-tabs-bar [data-action="task-history"]');
    await settle();
    expect(root.querySelector('[data-recover-record="old"]')).not.toBeNull();
    runtime.receive!({ ...baseSnapshot(), revision: 2, accounts: baseSnapshot().accounts.slice(0, 1) });
    expect(root.querySelector('[data-recover-record="old"]')).toBeNull();
    expect(root.querySelector('[data-history-task="old"]')?.textContent).toContain('已删除账号');
    expect(runtime.taskHistory).toHaveBeenCalledOnce();
    click(root, '.account-row[data-id="a"]');
    await settle();
    click(root, '.app-dock [data-action="open-tools-hub"]');
    await settle();
    expect(runtime.taskHistory).toHaveBeenCalledTimes(2);
  });

  it('新增账号整理、任务历史、创意素材库和定时队列均可从 Hub Tabs 访问，支持 Ctrl+K 搜索', async () => {
    await mount(false);
    click(root, '.app-dock [data-action="open-tools-hub"]');
    await settle();
    const toolsRoutes: Array<[string, string]> = [
      ['account-organizer', '账号整理'],
      ['task-history', '任务与下载记录'],
      ['local-queue', '本机定时队列'],
    ];
    for (const [action, heading] of toolsRoutes) {
      click(root, `.hub-tabs-bar [data-action="${action}"]`);
      await settle();
      expect(root.querySelector('.page-view h1')?.textContent).toBe(heading);
      expect(root.querySelector(`.hub-tabs-bar [data-action="${action}"]`)?.classList.contains('active')).toBe(true);
    }
    click(root, '.app-dock [data-action="open-creative-hub"]');
    await settle();
    click(root, '.hub-tabs-bar [data-action="creative-library"]');
    await settle();
    expect(root.querySelector('.page-view h1')?.textContent).toBe('提示词与作品库');
    expect(root.querySelector('.hub-tabs-bar [data-action="creative-library"]')?.classList.contains('active')).toBe(true);
  });

  it('Ctrl+K 打开全局命令面板并聚焦搜索框', async () => {
    await mount(true);
    click(root, '.sidebar [data-action="collapse-sidebar"]');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await settle();
    const palette = root.querySelector('.command-palette');
    expect(palette?.hasAttribute('open')).toBe(true);
    expect(document.activeElement).toBe(palette?.querySelector('.command-palette-input'));
  });

  it('侧栏支持 Chrome 书签式新建、折叠、重命名、排序、移组、解散分组与失败回滚', async () => {
    localStorage.clear();
    await mount(true);
    const submitDialog = () => root.querySelector<HTMLFormElement>('.dialog-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    // 新建空分组（校验空名与成功创建）
    click(root, '[data-action="create-group"]');
    await settle();
    const createInput = root.querySelector<HTMLInputElement>('#dialog-input')!;
    createInput.value = '   ';
    submitDialog();
    await settle();
    expect(root.querySelector('#dialog-error')?.textContent).toContain('不能为空');
    createInput.value = '生图组';
    submitDialog();
    await settle();
    expect(root.querySelector('.sidebar-folder[data-folder="生图组"]')).not.toBeNull();
    expect(root.querySelector('.sidebar-folder-empty')?.textContent).toContain('拖入账号');

    // 再建第二个分组用于上下移动
    click(root, '[data-action="create-group"]');
    await settle();
    root.querySelector<HTMLInputElement>('#dialog-input')!.value = '视频组';
    submitDialog();
    await settle();
    expect([...root.querySelectorAll('.sidebar-folder-name')].map(el => el.textContent)).toEqual(['生图组', '视频组']);

    // 打开分组菜单并下移/上移
    click(root, '[data-action="folder-menu"][data-folder="生图组"]');
    await settle();
    click(root, '#folder-menu [data-action="move-folder-down"]');
    await settle();
    expect([...root.querySelectorAll('.sidebar-folder-name')].map(el => el.textContent)).toEqual(['视频组', '生图组']);

    // 折叠分组再展开
    click(root, '[data-action="toggle-sidebar-folder"][data-folder="生图组"]');
    expect(root.querySelector('.sidebar-folder[data-folder="生图组"]')?.getAttribute('data-collapsed')).toBe('true');
    click(root, '[data-action="toggle-sidebar-folder"][data-folder="生图组"]');
    expect(root.querySelector('.sidebar-folder[data-folder="生图组"]')?.getAttribute('data-collapsed')).toBe('false');

    // 通过账号菜单「移至分组…」把账号 a 移入生图组
    click(root, '.account-menu-trigger[data-id="a"]');
    await settle();
    click(root, '#account-menu [data-action="move-account-group"]');
    await settle();
    const radio = root.querySelector<HTMLInputElement>('input[name="targetFolder"][value="生图组"]')!;
    radio.checked = true;
    submitDialog();
    await settle();
    expect(root.querySelector('.sidebar-folder[data-folder="生图组"] .account-row[data-id="a"]')).not.toBeNull();

    // 键盘 Alt+ArrowUp/Down 排序
    const rowB = root.querySelector<HTMLElement>('.account-row[data-id="b"]')!;
    rowB.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(root.querySelector('.sidebar-folder[data-folder="生图组"] .account-row[data-id="b"]')).not.toBeNull();

    // 重命名分组（同步更新账号归属）
    click(root, '[data-action="folder-menu"][data-folder="生图组"]');
    await settle();
    click(root, '#folder-menu [data-action="rename-group"]');
    await settle();
    root.querySelector<HTMLInputElement>('#dialog-input')!.value = '精选组';
    submitDialog();
    await settle();
    expect(root.querySelector('.sidebar-folder[data-folder="精选组"] .account-row[data-id="a"]')).not.toBeNull();

    // 右键文件夹头打开菜单，模拟解散失败回滚
    const header = root.querySelector<HTMLElement>('.sidebar-folder-header[data-folder="精选组"]')!;
    header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await settle();
    expect(root.querySelector<HTMLElement>('#folder-menu')!.hidden).toBe(false);
    runtime.failActions = ['updateAccountOrganization'];
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    click(root, '#folder-menu [data-action="dissolve-group"]');
    await settle();
    expect(root.querySelector('.sidebar-folder[data-folder="精选组"]')).not.toBeNull();
    expect(root.querySelector('.error-banner')?.textContent).toContain('组织保存失败');

    // 解除故障后解散分组：账号退回顶层，不删除账号
    runtime.failActions = [];
    click(root, '[data-action="folder-menu"][data-folder="精选组"]');
    await settle();
    click(root, '#folder-menu [data-action="dissolve-group"]');
    await settle();
    expect(root.querySelector('.sidebar-folder[data-folder="精选组"]')).toBeNull();
    expect(root.querySelector('.account-row[data-id="a"]')).not.toBeNull();
    expect(root.querySelector('.account-row[data-id="b"]')).not.toBeNull();

    // Escape 关闭分组菜单
    click(root, '[data-action="folder-menu"][data-folder="视频组"]');
    await settle();
    root.querySelector('.sidebar')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector<HTMLElement>('#folder-menu')!.hidden).toBe(true);
    // 收尾通过新建并移入测试 move-group 文本输入分支
    click(root, '.account-menu-trigger[data-id="a"]');
    await settle();
    click(root, '#account-menu [data-action="move-account-group"]');
    await settle();
    root.querySelector<HTMLInputElement>('#dialog-input')!.value = '新速组';
    submitDialog();
    await settle();
    expect(root.querySelector('.sidebar-folder[data-folder="新速组"] .account-row[data-id="a"]')).not.toBeNull();
  });

  it('侧栏第二行按空格拼接名称、百分比额度与额外额度，无加号或时间', async () => {
    await mount(true);
    const email = 'acct-space@example.test';
    runtime.snapshot = {
      ...runtime.snapshot!,
      revision: runtime.snapshot!.revision + 1,
      accounts: runtime.snapshot!.accounts.map(account => account.id === 'a' ? { ...account, name: '千问', accountIdentifier: email } : account),
      runtimes: runtime.snapshot!.runtimes.map(item => item.accountId === 'a'
        ? { ...item, quota: { state: 'available' as const, remainingPercent: 94, checkedAt: Date.now(), safeMessage: null, extraLabel: '1B', weeklyReset: '1月2日' } }
        : item),
    };
    runtime.receive?.(runtime.snapshot);
    const row = root.querySelector<HTMLElement>('.account-row[data-id="a"]')!;
    expect(row.querySelector('.account-identifier')?.textContent).toBe(email);
    const detail = row.querySelector<HTMLElement>('.account-detail')!;
    expect(detail.textContent).toBe('千问 94% 1B');
    expect(row.getAttribute('title')).toBe(`${email} · 千问 94% 1B`);
    expect(detail.textContent).not.toContain('+');
    expect(detail.textContent).not.toContain('1月2日');
  });

  it('编辑账号弹窗打开期间收到探测快照时自动更新未手动修改的名称，已编辑则不覆盖', async () => {
    await mount(true);
    const email = 'probe-sync@example.test';
    runtime.snapshot = {
      ...runtime.snapshot!,
      revision: runtime.snapshot!.revision + 1,
      accounts: runtime.snapshot!.accounts.map(account => account.id === 'a' ? { ...account, name: '', accountIdentifier: email } : account),
    };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-menu-trigger[data-id="a"]');
    click(root, '#account-menu [data-action="edit-account"]');
    await settle();
    const nameInput = root.querySelector<HTMLInputElement>('#dialog-input')!;
    expect(nameInput.value).toBe('');

    runtime.snapshot = {
      ...runtime.snapshot!,
      revision: runtime.snapshot!.revision + 1,
      accounts: runtime.snapshot!.accounts.map(account => account.id === 'a' ? { ...account, name: '千问', accountIdentifier: email } : account),
    };
    runtime.receive?.(runtime.snapshot);
    expect(nameInput.value).toBe('千问');

    nameInput.value = '手动名称';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    runtime.snapshot = {
      ...runtime.snapshot!,
      revision: runtime.snapshot!.revision + 1,
      accounts: runtime.snapshot!.accounts.map(account => account.id === 'a' ? { ...account, name: '新伴侣名', accountIdentifier: email } : account),
    };
    runtime.receive?.(runtime.snapshot);
    expect(nameInput.value).toBe('手动名称');
  });

  it('批量巡检已打开账号并行执行完整探测，刷新全部额度仅探测额度', async () => {
    await mount(true);
    const snapshot = { ...baseSnapshot(), revision: runtime.snapshot!.revision + 1 };
    snapshot.accounts.push({ id: 'c', name: 'C', note: '', lastUsedAt: 0 });
    snapshot.tabs = [
      { id: 'tab-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: 'tab-b', accountId: 'b', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
    ];
    snapshot.runtimes = [
      { accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'tab-a', protectionReasons: [] },
      { accountId: 'b', lifecycle: 'background', sessionStatus: 'unknown', activeTabId: 'tab-b', protectionReasons: [] },
      { accountId: 'c', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
    ];
    runtime.snapshot = snapshot;
    runtime.receive?.(snapshot);
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    click(root, '[data-action="batch-probe-accounts"]');
    await vi.waitFor(() => expect(root.querySelector('[data-dashboard-quota-status]')?.textContent).toContain('批量巡检完成'));
    expect(runtime.actions).toHaveLength(6);
    expect(runtime.actions.filter(item => 'accountId' in item && item.accountId === 'a')).toEqual([
      { type: 'checkAccountSession', accountId: 'a', tabId: 'tab-a' },
      { type: 'detectAccountProfile', accountId: 'a', tabId: 'tab-a' },
      { type: 'refreshQuota', accountId: 'a', tabId: 'tab-a' },
    ]);
    expect(runtime.actions.filter(item => 'accountId' in item && item.accountId === 'b')).toEqual([
      { type: 'checkAccountSession', accountId: 'b', tabId: 'tab-b' },
      { type: 'detectAccountProfile', accountId: 'b', tabId: 'tab-b' },
      { type: 'refreshQuota', accountId: 'b', tabId: 'tab-b' },
    ]);

    runtime.actions.length = 0;
    click(root, '[data-action="refresh-all-quotas"]');
    await vi.waitFor(() => expect(root.querySelector('[data-dashboard-quota-status]')?.textContent).toContain('额度刷新完成'));
    expect(runtime.actions).toEqual(expect.arrayContaining([
      { type: 'refreshQuota', accountId: 'a', tabId: 'tab-a' },
      { type: 'refreshQuota', accountId: 'b', tabId: 'tab-b' },
    ]));
    expect(runtime.actions).toHaveLength(2);
  });

  it('探测账号在 VM STOPPED 时自动触发 wakeAccountVm，RUNNING 时不重复唤醒', async () => {
    await mount(true);
    const stopped = snapshotWithActiveTab();
    stopped.runtimes[0] = { ...stopped.runtimes[0], sessionStatus: 'confirmed', vmState: 'STOPPED' };
    runtime.snapshot = { ...stopped, revision: 2 };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-menu-trigger[data-id="a"]');
    click(root, '#account-menu [data-action="check-account-session"]');
    await settle();
    expect(runtime.actions).toEqual([
      { type: 'checkAccountSession', accountId: 'a', tabId: 'tab-a' },
      { type: 'wakeAccountVm', accountId: 'a', tabId: 'tab-a' },
      { type: 'detectAccountProfile', accountId: 'a', tabId: 'tab-a' },
      { type: 'refreshQuota', accountId: 'a', tabId: 'tab-a' },
    ]);

    runtime.actions.length = 0;
    runtime.snapshot = {
      ...runtime.snapshot!,
      revision: runtime.snapshot!.revision + 1,
      runtimes: runtime.snapshot!.runtimes.map(item => item.accountId === 'a' ? { ...item, vmState: 'RUNNING' } : item),
    };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-menu-trigger[data-id="a"]');
    click(root, '#account-menu [data-action="check-account-session"]');
    await settle();
    expect(runtime.actions).toEqual([
      { type: 'checkAccountSession', accountId: 'a', tabId: 'tab-a' },
      { type: 'detectAccountProfile', accountId: 'a', tabId: 'tab-a' },
      { type: 'refreshQuota', accountId: 'a', tabId: 'tab-a' },
    ]);
  });

  it('侧栏点击底部账号、收到快照与折叠分组时保持滚动位置不变', async () => {
    await mount(true);
    const accounts = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((id, index) => ({
      id,
      name: `账号${index + 1}`,
      note: '',
      lastUsedAt: index,
      sortOrder: index * 10,
      groupName: index < 2 ? '分组一' : null,
    }));
    const runtimes = accounts.map(account => ({
      accountId: account.id,
      lifecycle: 'unopened' as const,
      sessionStatus: 'unknown' as const,
      activeTabId: null,
      protectionReasons: [],
    }));
    runtime.snapshot = {
      ...baseSnapshot(),
      revision: runtime.snapshot!.revision + 1,
      accounts,
      runtimes,
    };
    runtime.receive?.(runtime.snapshot);

    const list = root.querySelector<HTMLElement>('#account-list')!;
    list.scrollTop = 180;
    expect(list.scrollTop).toBe(180);

    click(root, '.account-row[data-id="a6"]');
    await settle();
    expect(root.querySelector<HTMLElement>('#account-list')!.scrollTop).toBe(180);
    expect(root.querySelector('.account-row[data-id="a6"]')?.classList.contains('active')).toBe(true);

    runtime.snapshot = {
      ...runtime.snapshot!,
      revision: runtime.snapshot!.revision + 1,
      tabs: [{ id: 'tab-a6', accountId: 'a6', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false }],
      runtimes: runtime.snapshot!.runtimes.map(item => item.accountId === 'a6' ? { ...item, lifecycle: 'active' as const, activeTabId: 'tab-a6' } : item),
    };
    runtime.receive?.(runtime.snapshot);
    expect(root.querySelector<HTMLElement>('#account-list')!.scrollTop).toBe(180);

    click(root, '[data-action="toggle-sidebar-folder"][data-folder="分组一"]');
    expect(root.querySelector<HTMLElement>('#account-list')!.scrollTop).toBe(180);
    click(root, '[data-action="toggle-sidebar-folder"][data-folder="分组一"]');
    expect(root.querySelector<HTMLElement>('#account-list')!.scrollTop).toBe(180);
  });

  it('侧栏对话栏并排展示新建分组与新增账号，新建群聊进入微信群式单流', async () => {
    const savedGroups: CollaborationGroup[] = [];
    runtime.groups = vi.fn(async () => savedGroups);
    runtime.saveGroup = vi.fn(async (group: CollaborationGroup) => { savedGroups.push(group); return [...savedGroups]; });
    await mount(true);
    const header = root.querySelector('.roster-header')!;
    expect(header.querySelector('[data-action="create-group"]')).not.toBeNull();
    expect(header.querySelector('[data-action="add-account"]')).not.toBeNull();
    expect(root.querySelector('.sidebar .add-nav')).toBeNull();
    click(root, '[data-action="create-group-room"]');
    await settle();
    const nameInput = root.querySelector<HTMLInputElement>('#dialog-input')!;
    nameInput.value = '核心群聊';
    const checks = [...root.querySelectorAll<HTMLInputElement>('input[name="groupMember"]')];
    expect(checks.length).toBeGreaterThanOrEqual(2);
    checks[0].checked = true;
    checks[1].checked = true;
    submit(root.querySelector<HTMLFormElement>('.dialog-form')!);
    await settle();
    expect(root.querySelector('.group-room-title h1')?.textContent).toBe('核心群聊');
    expect(root.querySelector('.group-room-nav')?.textContent).toContain('核心群聊');
    expect(root.querySelector('.wechat-timeline')).not.toBeNull();
  });

  it('后台群聊检测到新回复或卡片时显示未读角标并触发脱敏桌面通知，点击可回到群聊与抽屉', async () => {
    const notifications: Array<{ title: string; options: { body?: string }; onclick?: () => void; close: () => void }> = [];
    class FakeNotification {
      static permission = 'granted';
      static requestPermission = vi.fn().mockResolvedValue('granted');
      onclick?: () => void;
      close = vi.fn();
      constructor(title: string, options: { body?: string }) {
        notifications.push({ title, options, close: this.close });
        Object.defineProperty(this, 'onclick', {
          set: fn => { notifications[notifications.length - 1].onclick = fn; },
          get: () => notifications[notifications.length - 1].onclick,
        });
      }
    }
    vi.stubGlobal('Notification', FakeNotification);
    const gid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const gtab = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const savedGroups: CollaborationGroup[] = [{
      id: gid,
      name: '告警测试群',
      members: [{ accountId: 'a', role: '' }],
      sharedContext: '',
      createdAt: 1,
      updatedAt: 1,
    }];
    runtime.groups = vi.fn(async () => savedGroups);
    let pollStep = 0;
    const observeSpy = vi.fn(async () => {
      pollStep += 1;
      if (pollStep === 1) {
        return [{ accountId: 'a', tabId: gtab, ready: true, generating: false, agentCount: 0, userCount: 0, latestText: '', mediaCount: 0, mediaKinds: [], interactiveCard: null, cardSummary: '', hasPopup: false }];
      }
      if (pollStep === 2) {
        return [{ accountId: 'a', tabId: gtab, ready: true, generating: false, agentCount: 1, userCount: 1, latestText: 'SECRET_CONTENT', mediaCount: 0, mediaKinds: [], interactiveCard: null, cardSummary: '', hasPopup: false }];
      }
      return [{ accountId: 'a', tabId: gtab, ready: true, generating: false, agentCount: 1, userCount: 1, latestText: 'SECRET_CONTENT', mediaCount: 0, mediaKinds: [], interactiveCard: 'security' as const, cardSummary: '123456', hasPopup: false }];
    });
    const origObserve = (await import('../bridge/native')).NativeBridge.prototype;
    (origObserve as unknown as { observeGroupRoom: typeof observeSpy }).observeGroupRoom = observeSpy;

    try {
      await mount(true);
      runtime.snapshot = {
        ...baseSnapshot(),
        revision: runtime.snapshot!.revision + 1,
        tabs: [{ id: gtab, accountId: 'a', openerTabId: null, purpose: 'group', groupId: gid, title: 'Muse', displayUrl: 'https://muse.ai', loadState: 'ready', canGoBack: false, canGoForward: false }],
      };
      runtime.receive?.(runtime.snapshot);
      await vi.waitFor(() => expect(observeSpy).toHaveBeenCalledTimes(3), { timeout: 14_000 });
      expect(notifications.length).toBeGreaterThanOrEqual(2);
      expect(notifications[0].options.body).toContain('告警测试群');
      expect(notifications[0].options.body).not.toContain('SECRET_CONTENT');
      expect(notifications[1].options.body).toContain('安全卡片');
      expect(notifications[1].options.body).not.toContain('123456');
      expect(root.querySelector('.group-unread-badge.alert')).not.toBeNull();

      notifications[1].onclick?.();
      expect(root.querySelector('.group-room-title h1')?.textContent).toBe('告警测试群');
      expect(root.querySelector('.group-unread-badge')).toBeNull();
      expect(root.querySelector<HTMLElement>('.group-native-drawer')?.hidden).toBe(false);
    } finally {
      delete (origObserve as unknown as { observeGroupRoom?: unknown }).observeGroupRoom;
      vi.unstubAllGlobals();
    }
  }, 20_000);

  it('仪表盘一键体检执行只读诊断汇总并支持点击跳转账号或立即探测', async () => {
    await mount(true);
    runtime.snapshot = {
      ...baseSnapshot(),
      revision: runtime.snapshot!.revision + 1,
      tabs: [{ id: 'tab-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false }],
      runtimes: [
        { accountId: 'a', lifecycle: 'active', sessionStatus: 'reauthRequired', activeTabId: 'tab-a', protectionReasons: [] },
        { accountId: 'b', lifecycle: 'unopened', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
      ],
    };
    runtime.receive?.(runtime.snapshot);
    click(root, '[data-action="dashboard"]');
    await vi.waitFor(() => expect(root.querySelector('[data-action="run-account-audit"]')).not.toBeNull());
    click(root, '[data-action="run-account-audit"]');
    await vi.waitFor(() => expect(root.querySelector('.audit-panel')).not.toBeNull());
    expect(root.querySelector('.audit-panel')?.textContent).toContain('需要重新登录');
    click(root, '[data-action="audit-open-account"]');
    await settle();
    expect(runtime.actions).toContainEqual({ type: 'activateAccount', accountId: 'a' });
  });

  it('顶部一键切换浅色 D / 深曜 B 主题即时更新 data-theme 并写入设置', async () => {
    await mount(true);
    const shellEl = root.querySelector<HTMLElement>('.workspace-shell')!;
    click(root, '[data-action="switch-theme-dark"]');
    await settle();
    expect(shellEl.dataset.theme).toBe('dark');
    expect(root.querySelector('[data-action="switch-theme-dark"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(runtime.actions.some(a => a.type === 'updateSettings' && a.settings.theme === 'dark')).toBe(true);
    click(root, '[data-action="switch-theme-light"]');
    await settle();
    expect(shellEl.dataset.theme).toBe('light');
    expect(runtime.actions.some(a => a.type === 'updateSettings' && a.settings.theme === 'light')).toBe(true);
  });

  it('冷加载超过 45 秒显示慢加载横幅与快捷按钮，命令面板可执行页面跳转与主题切换', async () => {
    await mount(true);
    runtime.snapshot = {
      ...baseSnapshot(),
      revision: runtime.snapshot!.revision + 1,
      activeAccountId: 'a',
      tabs: [{
        id: 'tab-a',
        accountId: 'a',
        openerTabId: null,
        purpose: 'normal',
        title: 'Muse',
        displayUrl: 'https://muse.ai/',
        loadState: 'loading',
        loadStartedAt: Date.now() - 50_000,
        canGoBack: false,
        canGoForward: false,
      }],
      runtimes: [{ accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'tab-a', protectionReasons: [] }],
    };
    runtime.receive?.(runtime.snapshot);
    click(root, '.account-row[data-id="a"]');
    await settle();
    const banner = root.querySelector<HTMLElement>('.slow-load-banner')!;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('不代表账号掉线');
    expect(banner.querySelector('[data-action="reload"]')).not.toBeNull();
    expect(banner.querySelector('[data-action="proxy-pools"]')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await settle();
    const paletteInput = root.querySelector<HTMLInputElement>('.command-palette-input')!;
    paletteInput.value = '深曜';
    paletteInput.dispatchEvent(new Event('input', { bubbles: true }));
    root.querySelector<HTMLButtonElement>('[data-palette-id="action:toggle-theme"]')!.click();
    await settle();
    expect(root.querySelector<HTMLElement>('.workspace-shell')?.dataset.theme).toBe('dark');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await settle();
    root.querySelector<HTMLButtonElement>('[data-palette-id="page:dashboard"]')!.click();
    await settle();
    expect(root.querySelector('.dashboard-page')).not.toBeNull();
  });

  it('v0.9.0 任务收件箱抽屉、未读过滤、全部标已读与重连/清代理按钮交互', async () => {
    await mount(true);
    runtime.snapshot = {
      ...baseSnapshot(),
      revision: runtime.snapshot!.revision + 1,
      activeAccountId: 'a',
      tabs: [{
        id: 't1', accountId: 'a', openerTabId: null, purpose: 'normal', title: '',
        displayUrl: 'https://muse.ai', loadState: 'loading', loadStartedAt: Date.now() - 48_000,
        loadStage: 'proxy', canGoBack: false, canGoForward: false,
      }],
      runtimes: [
        { accountId: 'a', lifecycle: 'active', sessionStatus: 'confirmed', activeTabId: 't1', protectionReasons: [], quota: { state: 'depleted', remainingPercent: 0, checkedAt: 1, safeMessage: null, quotaTier: 'depleted' } },
        { accountId: 'b', lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], quota: { state: 'available', remainingPercent: 80, checkedAt: 1, safeMessage: null, quotaTier: 'normal' } },
      ],
    };
    runtime.receive?.(runtime.snapshot);
    await settle();

    click(root, '.account-row[data-id="a"]');
    await settle();
    expect(root.querySelector('.slow-load-stages')?.textContent).toContain('代理/网络');
    click(root, '[data-action="reconnect-account"]');
    await settle();
    click(root, '[data-action="clear-proxy-reconnect"]');
    await settle();
    expect(runtime.actions.some(a => a.type === 'reconnectAccount')).toBe(true);
    expect(runtime.actions.some(a => a.type === 'clearAccountProxyAndReconnect')).toBe(true);

    expect(root.querySelector('[data-action="switch-available-account"]')?.textContent).toContain('B');

    click(root, '[data-action="open-task-inbox"]');
    await settle();
    const inboxDlg = root.querySelector<HTMLDialogElement>('.task-inbox-dialog')!;
    expect(inboxDlg.open).toBe(true);
    const search = inboxDlg.querySelector<HTMLInputElement>('.inbox-search')!;
    search.value = '冷加载';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const unreadBox = inboxDlg.querySelector<HTMLInputElement>('.inbox-unread-toggle input')!;
    unreadBox.checked = true;
    unreadBox.dispatchEvent(new Event('change', { bubbles: true }));
    inboxDlg.querySelector<HTMLButtonElement>('[data-inbox-action="mark-all-read"]')?.click();
    inboxDlg.querySelector<HTMLButtonElement>('[data-inbox-action="close"]')?.click();
    expect(inboxDlg.open).toBe(false);

    // Quick switch button jumps to recommended account
    click(root, '[data-action="switch-available-account"]');
    await settle();
    expect(runtime.actions.some(a => a.type === 'activateAccount' && a.accountId === 'b')).toBe(true);

    // Ctrl+K inbox actions
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await settle();
    root.querySelector<HTMLButtonElement>('[data-palette-id="action:open-task-inbox"]')?.click();
    await settle();
    expect(inboxDlg.open).toBe(true);
    inboxDlg.close();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await settle();
    root.querySelector<HTMLButtonElement>('[data-palette-id="action:mark-all-inbox-read"]')?.click();
    await settle();

    // Download toast triggered by download_saved diagnostic
    runtime.snapshot = {
      ...runtime.snapshot!,
      revision: runtime.snapshot!.revision + 1,
      diagnostics: [{ id: 99, timestamp: Date.now(), level: 'info', accountId: 'a', code: 'download_saved', safeMessage: 'saved' }],
    };
    runtime.receive?.(runtime.snapshot);
    await settle();
    const toast = root.querySelector<HTMLElement>('.download-toast')!;
    expect(toast.hidden).toBe(true);
  });

  it('v0.9.0 已校验更新下载与安装退出按钮及失败路径', async () => {
    await mount(true);
    click(root, '.app-dock [data-action="settings"]');
    await settle();
    const dlSpy = vi.fn()
      .mockRejectedValueOnce({ safeMessage: '网络超时' })
      .mockResolvedValueOnce({
        downloadId: 'dl-1',
        tag: 'v0.9.1',
        assetName: 'Muse-multiple_0.9.1_x64-setup.exe',
        sha256: 'abc1234567890def',
        sizeBytes: 1024,
      });
    const installSpy = vi.fn().mockResolvedValueOnce(undefined);
    Object.assign(runtime, {
      downloadVerifiedUpdate: dlSpy,
      installVerifiedUpdateAndExit: installSpy,
    });
    const detailsNode = root.querySelector<HTMLElement>('#update-details')!;
    detailsNode.innerHTML = `<button type="button" data-action="download-verified-update" data-release-tag="v0.9.1">下载并校验安装包（NSIS）</button>`;
    const dlBtn = root.querySelector<HTMLButtonElement>('[data-action="download-verified-update"]')!;
    dlBtn.click();
    await vi.waitFor(() => expect(dlBtn.disabled).toBe(false));
    detailsNode.innerHTML = `<button type="button" data-action="install-verified-update" data-download-id="dl-1">立即安装并退出</button>`;
    click(root, '[data-action="install-verified-update"]');
    await settle();
  });

  it('v0.9.0 任务收件箱点击条目可标已读关闭并跳转到目标账号', async () => {
    localStorage.setItem('muse-multiple:task-inbox:v1', JSON.stringify([
      { id: 'in-1', accountId: 'b', groupId: null, kind: 'reply', safeTitle: '新回复到达', createdAt: Date.now(), read: false },
    ]));
    await mount(true);
    click(root, '[data-action="open-task-inbox"]');
    await settle();
    const dlg = root.querySelector<HTMLDialogElement>('.task-inbox-dialog')!;
    expect(dlg.open).toBe(true);
    const itemBtn = dlg.querySelector<HTMLButtonElement>('[data-inbox-item-id="in-1"]')!;
    itemBtn.click();
    await settle();
    expect(dlg.open).toBe(false);
    expect(runtime.actions.some(a => a.type === 'activateAccount' && a.accountId === 'b')).toBe(true);
  });

  it('v1.0.0 导出脱敏诊断包成功与失败路径以及带草稿切号', async () => {
    runtime.exportRedactedDiagnostics = vi.fn()
      .mockResolvedValueOnce('C:\\Downloads\\muse-diag.json')
      .mockRejectedValueOnce({ safeMessage: '导出失败' });
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    runtime.accountReadComposerDraft = vi.fn(async () => '未发送的草稿内容');

    await mount(true);
    click(root, '.app-dock [data-action="settings"]');
    await settle();
    const expBtn = root.querySelector<HTMLButtonElement>('[data-action="export-redacted-diagnostics"]')!;
    expBtn.click();
    await vi.waitFor(() => expect(root.querySelector('#update-status')?.textContent).toContain('muse-diag.json'));
    expBtn.click();
    await vi.waitFor(() => expect(root.querySelector('#update-status')?.textContent).toContain('导出失败'));

    // Also cover language / backgroundPowerSave / cloudBrowserH264Compat submission & switch-highest-quota draft copy
    const form = root.querySelector<HTMLFormElement>('.settings-form')!;
    (form.elements.namedItem('language') as HTMLSelectElement).value = 'en-US';
    (form.elements.namedItem('backgroundPowerSave') as HTMLInputElement).checked = true;
    (form.elements.namedItem('cloudBrowserH264Compat') as HTMLInputElement).checked = true;
    submit(form);
    await settle();
    expect(runtime.actions.some(a => a.type === 'updateSettings' && a.settings.language === 'en-US' && a.settings.backgroundPowerSave === true && a.settings.cloudBrowserH264Compat === true)).toBe(true);

    runtime.snapshot = { ...runtime.snapshot!, revision: runtime.snapshot!.revision + 1, activeAccountId: 'a' };
    runtime.receive?.(runtime.snapshot);
    click(root, '.app-dock [data-action="dashboard"]');
    await settle();
    click(root, '[data-action="switch-highest-quota"]');
    await vi.waitFor(() => expect(runtime.actions.some(a => a.type === 'switchHighestQuotaAccount')).toBe(true));
    expect(runtime.accountReadComposerDraft).toHaveBeenCalledWith('a');
    expect(writeText).toHaveBeenCalledWith('未发送的草稿内容');
  });
});
