import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { accountMenuModel } from './account-menu';

const snapshot: WorkspaceSnapshot = {
  revision: 1,
  accounts: [{ id: 'a', name: 'A', note: '', lastUsedAt: 0 }, { id: 'b', name: 'B', note: '', lastUsedAt: 0 }],
  tabs: [{ id: 'tab-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false }],
  runtimes: [
    { accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'tab-a', protectionReasons: [] },
    { accountId: 'b', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
  ],
  diagnostics: [], activeAccountId: 'a', gateStatus: 'synthetic',
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
};

describe('账号菜单操作模型', () => {
  it('按稳定账号 ID 列出该账号操作，不依赖当前选择来定位目标', () => {
    const model = accountMenuModel(snapshot, 'a');
    expect(model?.account.id).toBe('a');
    expect(model?.tab?.id).toBe('tab-a');
    expect(model?.items.find(item => item.action === 'refresh-account')?.enabled).toBe(true);
    expect(model?.items.find(item => item.action === 'reconnect-account')?.enabled).toBe(true);
    expect(model?.items.find(item => item.action === 'sleep-account')?.enabled).toBe(false);
    expect(model?.items.find(item => item.action === 'check-account-session')?.enabled).toBe(true);
    expect(model?.items.find(item => item.action === 'sync-muse-profile')).toBeUndefined();
    expect(model?.items.find(item => item.action === 'wake-account-vm')).toBeUndefined();
  });
  it('休眠账号提供唤醒入口且不能误用其他账号标签', () => {
    const model = accountMenuModel(snapshot, 'b');
    expect(model?.items[0].label).toBe('唤醒并打开账号');
    expect(model?.tab).toBeUndefined();
    expect(model?.items.find(item => item.action === 'refresh-account')?.enabled).toBe(false);
    expect(model?.items.find(item => item.action === 'reconnect-account')?.enabled).toBe(false);
    expect(model?.items.find(item => item.action === 'check-account-session')?.enabled).toBe(false);
  });
  it('非 Muse 主站活动标签不能触发会话探测', () => {
    const other = { ...snapshot, tabs: snapshot.tabs.map(tab => ({ ...tab, displayUrl: 'https://example.com/' })) };
    expect(accountMenuModel(other, 'a')?.items.find(item => item.action === 'check-account-session')?.enabled).toBe(false);
  });
  it('只允许就绪且同源的 Muse 页面，包括站内子路径', () => {
    const probe = (url: string, loadState: 'ready' | 'loading' | 'error') => accountMenuModel({
      ...snapshot, tabs: [{ ...snapshot.tabs[0], displayUrl: url, loadState }],
    }, 'a')!.items.find(item => item.action === 'check-account-session')!;
    expect(probe('https://muse.ai/workspace', 'ready').enabled).toBe(true);
    expect(probe('https://muse.ai/workspace', 'loading')).toMatchObject({ enabled: false, label: expect.stringContaining('等待就绪') });
    for (const url of ['https://muse.ai.other.test', 'https://muse.ai@other.test', 'blob:https://muse.ai/resource', 'http://muse.ai']) {
      expect(probe(url, 'ready').enabled).toBe(false);
    }
  });
  it('不存在的账号不生成菜单', () => expect(accountMenuModel(snapshot, 'missing')).toBeNull());
});
  it('探测进行时不重复发起，同一入口也受独立额度刷新的约束', () => {
    const checking = { ...snapshot, runtimes: snapshot.runtimes.map(runtime => ({ ...runtime, sessionStatus: 'checking' as const })) };
    const item = accountMenuModel(checking, 'a')?.items.find(candidate => candidate.action === 'check-account-session');
    expect(item?.label).toContain('查询进行中');
    expect(item?.enabled).toBe(false);
    const quotaChecking = { ...snapshot, runtimes: snapshot.runtimes.map(runtime => ({ ...runtime, quota: { state: 'checking' as const, remainingPercent: null, checkedAt: null, safeMessage: null } })) };
    expect(accountMenuModel(quotaChecking, 'a')?.items.find(candidate => candidate.action === 'check-account-session')?.enabled).toBe(false);
    const profileChecking = { ...snapshot, runtimes: snapshot.runtimes.map(runtime => ({ ...runtime, profileStatus: 'checking' as const })) };
    const profileItem = accountMenuModel(profileChecking, 'a')?.items.find(candidate => candidate.action === 'check-account-session');
    expect(profileItem?.label).toContain('查询进行中');
    expect(profileItem?.enabled).toBe(false);
  });

it('保持活动由目标账号的原生保护原因决定，并禁用手动休眠入口', () => {
  const protectedState: WorkspaceSnapshot = { ...snapshot, activeAccountId: 'b', runtimes: snapshot.runtimes.map(runtime => runtime.accountId === 'a' ? { ...runtime, lifecycle: 'background', protectionReasons: ['manual'] } : runtime) };
  const menu = accountMenuModel(protectedState, 'a')!;
  expect(menu.items.find(item => item.action === 'keep-account-awake')?.label).toBe('解除保持活动');
  expect(menu.items.find(item => item.action === 'sleep-account')?.enabled).toBe(false);
  expect(accountMenuModel(snapshot, 'a')?.items.find(item => item.action === 'keep-account-awake')?.label).toBe('保持活动');
});

it('仅无已打开网页的非活动账号可预热，已预热不重复申请', () => {
  const prewarm = (state: WorkspaceSnapshot, id: string) => accountMenuModel(state, id)?.items.find(item => item.action === 'prewarm-account');
  expect(prewarm(snapshot, 'a')?.enabled).toBe(false);
  expect(prewarm(snapshot, 'b')?.enabled).toBe(true);
  const warmed: WorkspaceSnapshot = { ...snapshot, tabs: [...snapshot.tabs, { ...snapshot.tabs[0], id: 'warm-b', accountId: 'b', purpose: 'prewarm', displayUrl: 'about:blank' }] };
  expect(prewarm(warmed, 'b')).toMatchObject({ enabled: false, label: '浏览器已预热' });
});
