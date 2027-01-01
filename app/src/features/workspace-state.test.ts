import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { accountAvatarDataUrl, accountIdentifierInput, accountMetadata, accountName, accountPresence, accountProbeMessage, displayAccountIdentifier, formatQuotaDisplay, navigationUrl, acceptSnapshot, pickBestAvailableAccount, poolQuotaSummary, quotaBalance, quotaCardSummary, quotaRingSpec, slowLoadBannerState, videoCooldownActive, videoCooldownLabel, videoReadyAccounts, workspaceCounts, accountNewWindowDiagnostic, quotaRefreshTargets } from './workspace-state';

const snapshot = (revision: number): WorkspaceSnapshot => ({
  revision, accounts: [], tabs: [], runtimes: [], diagnostics: [], activeAccountId: null,
  gateStatus: 'pending',
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
});

describe('账号名称', () => {
  it('去除首尾空白，保留中文与内部空格', () => {
    expect(accountName('  我的 Muse 账号 \n')).toEqual({ ok: true, value: '我的 Muse 账号' });
  });
  it('允许同名；名称不作为存储身份', () => {
    expect(accountName('同名')).toEqual(accountName(' 同名 '));
  });
});

describe('独立账号资料输入与显示', () => {
  it('账号必填且独立修剪，名称和备注可空', () => {
    expect(accountIdentifierInput('  owner@example.test  ')).toEqual({ ok: true, value: 'owner@example.test' });
    expect(accountIdentifierInput('').ok).toBe(false);
    expect(accountIdentifierInput('   ').ok).toBe(false);
    expect(accountMetadata(' 新名称 ', ' 本地备注 ')).toEqual({ ok: true, name: '新名称', note: '本地备注' });
    expect(accountMetadata('', '')).toEqual({ ok: true, name: '', note: '' });
    expect(accountMetadata('  ', ' 备注 ')).toEqual({ ok: true, name: '', note: '备注' });
  });

  it('可选名称仍受 80 字符上限约束，且不能含控制字符', () => {
    expect(accountMetadata('名'.repeat(80), '').ok).toBe(true);
    expect(accountMetadata('名'.repeat(81), '').ok).toBe(false);
    expect(accountMetadata('甲\u0000乙', '').ok).toBe(false);
  });

  it('只把旧邮箱名称兼容显示为标识，不把普通别名冒充标识', () => {
    expect(displayAccountIdentifier({ name: 'owner@example.test' })).toBe('owner@example.test');
    expect(displayAccountIdentifier({ name: '工作账号' })).toBe('');
    expect(displayAccountIdentifier({ name: '工作账号', accountIdentifier: ' muse-id ' })).toBe('muse-id');
    expect(displayAccountIdentifier({ name: 'old@example.test', accountIdentifier: '' })).toBe('');
  });

  it('头像只接收有界 PNG，并优先持久化头像；profile 仅作回退', () => {
    const avatar = 'data:image/png;base64,AA==';
    expect(accountAvatarDataUrl({ name: 'A', avatarDataUrl: avatar }, 'data:image/png;base64,Ag==')).toBe(avatar);
    expect(accountAvatarDataUrl({ name: 'A' }, 'data:image/png;base64,Ag==')).toBe('data:image/png;base64,Ag==');
    expect(accountAvatarDataUrl({ name: 'A', avatarDataUrl: 'data:image/svg+xml;base64,AA==' })).toBeNull();
    expect(accountAvatarDataUrl({ name: 'A' }, `data:image/png;base64,${'A'.repeat(10000)}`)).toBeNull();
  });

  it('探测结果关联目标账号，并将登录、资料和额度三段结论分开描述', () => {
    const state = snapshot(1);
    state.accounts = [{ id: 'a', name: 'Alice', note: '', lastUsedAt: 0 }, { id: 'b', name: 'Bob', note: '', lastUsedAt: 0 }];
    state.runtimes = [{ accountId: 'a', lifecycle: 'active', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [],
      profileStatus: 'missing', profileMessage: '未识别到当前智能体的名称或头像，原资料未更改。',
      quota: { state: 'unknown', remainingPercent: null, checkedAt: null, safeMessage: '额度暂不可用' } }];
    const message = accountProbeMessage(state, 'a')!;
    expect(message).toContain('账号「Alice」');
    expect(message).toContain('会话');
    expect(message).toContain('未识别到当前智能体');
    expect(message).toContain('额度暂不可用');
    expect(accountProbeMessage(state, 'b')).toContain('暂不能确认');
    expect(accountProbeMessage(state, 'b')).toContain('已就绪的 Muse 主站页面');
    state.runtimes[0] = { ...state.runtimes[0], profileStatus: 'available', profileMessage: '已读取当前智能体的名称和头像。',
      museProfile: { displayName: '页面名称', avatarDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==' } };
    expect(accountProbeMessage(state, 'a')).toContain('已读取当前智能体');
    expect(accountProbeMessage(state, 'a')).not.toContain('未识别到当前智能体');
    state.runtimes[0].sessionStatus = 'reauthRequired';
    expect(accountProbeMessage(state, 'a')).toContain('请在此账号的 Muse 页重新登录');
  });

  it('探测失败的安全原因只在独立反馈区出现，不当作需要重新登录，也不掩盖资料与额度结论', () => {
    const state = snapshot(1);
    state.accounts = [{ id: 'a', name: '', accountIdentifier: 'fixture@example.test', note: '', lastUsedAt: 0 }];
    state.runtimes = [{ accountId: 'a', lifecycle: 'active', sessionStatus: 'unavailable', activeTabId: null, protectionReasons: [],
      probeMessage: '站点拒绝访问（403），请在原页查看访问或安全验证提示。',
      profileStatus: 'available', profileMessage: '已读取当前智能体的名称和头像。',
      museProfile: { displayName: '页面名称', avatarDataUrl: null },
      quota: { state: 'available', remainingPercent: 37, checkedAt: Date.now(), safeMessage: null } }];
    const message = accountProbeMessage(state, 'a')!;
    expect(message).toContain('403');
    expect(message).not.toContain('会话已失效');
    expect(message).not.toContain('重新登录');
    expect(message).toContain('已读取当前智能体');
    expect(message).toContain('37%');
  });
});

describe('地址输入', () => {
  it('允许显式 http/https 和双来源测试端口', () => {
    expect(navigationUrl(' https://muse.ai ')).toEqual({ ok: true, value: 'https://muse.ai/' });
    expect(navigationUrl('http://127.0.0.1:4317').ok).toBe(true);
    expect(navigationUrl('http://127.0.0.1:4318').ok).toBe(true);
  });
  it.each(['', 'muse.ai', 'https:example.com', 'http:/example.com', 'javascript:alert(1)', 'file:///C:/secret', 'data:text/html,test', 'tauri://localhost', 'ftp://example.com', 'https://', 'http://user:secret@example.com'])('拒绝非网页地址或含凭据地址：%s', value => {
    expect(navigationUrl(value).ok).toBe(false);
  });
});

describe('完整快照 revision', () => {
  it('接收首次快照（包括 revision 0）', () => {
    const first = snapshot(0);
    expect(acceptSnapshot(null, first)).toBe(first);
  });
  it('丢弃迟到和相同 revision，事件先于 snapshot 响应也不回退', () => {
    const current = snapshot(4);
    expect(acceptSnapshot(current, snapshot(3))).toBe(current);
    expect(acceptSnapshot(current, snapshot(4))).toBe(current);
    expect(acceptSnapshot(current, snapshot(5)).revision).toBe(5);
  });
  it('新快照替换而非合并，删除的账号/标签不会复活', () => {
    const old = snapshot(1);
    old.accounts.push({ id: 'a', name: 'A', note: '', lastUsedAt: 0 });
    const next = snapshot(2);
    expect(acceptSnapshot(old, next).accounts).toEqual([]);
  });
  it('离线无快照时计数未知，不冒充真实零账号', () => {
    expect(workspaceCounts(null)).toBeNull();
    expect(workspaceCounts(snapshot(0))).toEqual({ accounts: 0, resident: 0, sleeping: 0, tabs: 0 });
  });
  it('驻留只计算 active/background，不把未打开账号计入', () => {
    const state = snapshot(1);
    state.runtimes = ['active', 'background', 'sleeping', 'unopened'].map((lifecycle, index) => ({
      accountId: String(index), lifecycle: lifecycle as WorkspaceSnapshot['runtimes'][number]['lifecycle'],
      sessionStatus: 'unknown', activeTabId: null, protectionReasons: [],
    }));
    expect(workspaceCounts(state)?.resident).toBe(2);
    expect(workspaceCounts(state)?.sleeping).toBe(1);
  });
});

describe('账号新窗口受限诊断', () => {
  const withAccounts = (): WorkspaceSnapshot => ({
    ...snapshot(5),
    accounts: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), note: '', lastUsedAt: 0 })),
    diagnostics: [
      { id: 3, timestamp: 30, level: 'warn', accountId: 'b', code: 'new_window_blocked', safeMessage: 'B 请求受限' },
      { id: 1, timestamp: 10, level: 'warn', accountId: 'a', code: 'new_window_blocked', safeMessage: 'A 较早请求受限' },
      { id: 4, timestamp: 40, level: 'info', accountId: 'a', code: 'login_verification_pending', safeMessage: '待验证' },
      { id: 2, timestamp: 20, level: 'warn', accountId: 'a', code: 'new_window_blocked', safeMessage: 'A 最近请求受限' },
      { id: 5, timestamp: 50, level: 'warn', accountId: null, code: 'new_window_blocked', safeMessage: '无来源记录' },
    ],
  });

  it('仅按来源账号选择最新受限事件，不把 B 的事件显示给 A', () => {
    const state = withAccounts();
    expect(accountNewWindowDiagnostic(state, 'a')?.id).toBe(2);
    expect(accountNewWindowDiagnostic(state, 'b')?.id).toBe(3);
    expect(state.diagnostics.map(item => item.id)).toEqual([3, 1, 4, 2, 5]);
  });

  it('混合历史拒绝与创建失败时按事件编号选最新，隔离后台账号与无来源事件', () => {
    const state = withAccounts();
    state.diagnostics.push(
      { id: 6, timestamp: 60, level: 'error', accountId: 'a', code: 'new_window_failed', safeMessage: 'A 创建失败' },
      { id: 8, timestamp: 80, level: 'error', accountId: 'b', code: 'new_window_failed', safeMessage: 'B 创建失败' },
      { id: 9, timestamp: 90, level: 'error', accountId: null, code: 'new_window_failed', safeMessage: '无来源失败' },
      { id: 10, timestamp: 100, level: 'info', accountId: 'a', code: 'page_ready', safeMessage: '页面就绪' },
    );
    state.activeAccountId = 'b';
    expect(accountNewWindowDiagnostic(state, 'a')?.id).toBe(6);
    expect(accountNewWindowDiagnostic(state, 'b')?.id).toBe(8);
    state.diagnostics.unshift({ id: 7, timestamp: 5, level: 'warn', accountId: 'a', code: 'new_window_blocked', safeMessage: 'A 最近拒绝' });
    expect(accountNewWindowDiagnostic(state, 'a')?.id).toBe(7);
  });

  it('新标签 ready 和关闭后的完整快照只更新标签，不合成会话或成功通知', () => {
    const current = withAccounts();
    current.runtimes = [{ accountId: 'a', lifecycle: 'active', sessionStatus: 'reauthRequired', activeTabId: 'popup', protectionReasons: [] }];
    const ready = { ...current, revision: 6, tabs: [{
      id: 'popup', accountId: 'a', openerTabId: 'parent', purpose: 'normal' as const,
      title: '外部页面', displayUrl: 'https://example.test/oauth', loadState: 'ready' as const, canGoBack: false, canGoForward: false,
    }] };
    const accepted = acceptSnapshot(current, ready);
    expect(accepted.runtimes[0].sessionStatus).toBe('reauthRequired');
    expect(accepted.diagnostics).toEqual(current.diagnostics);
    const closed = acceptSnapshot(accepted, { ...ready, revision: 7, tabs: [], runtimes: [{ ...ready.runtimes[0], activeTabId: null }] });
    expect(closed.tabs).toEqual([]);
    expect(closed.runtimes[0].sessionStatus).toBe('reauthRequired');
    expect(closed.diagnostics).toEqual(current.diagnostics);
  });

  it('无快照、无选择、无归属事件或已移除来源账号时不展示', () => {
    const state = withAccounts();
    expect(accountNewWindowDiagnostic(null, 'a')).toBeNull();
    expect(accountNewWindowDiagnostic(state, null)).toBeNull();
    expect(accountNewWindowDiagnostic(state, 'removed')).toBeNull();
    state.accounts = state.accounts.filter(account => account.id !== 'a');
    expect(accountNewWindowDiagnostic(state, 'a')).toBeNull();
    state.diagnostics = state.diagnostics.filter(item => item.accountId !== 'b');
    expect(accountNewWindowDiagnostic(state, 'b')).toBeNull();
  });

  it('来源标签已关闭或视图未驻留时仍是该账号的历史事件，而非连接成功', () => {
    const state = withAccounts();
    state.tabs = [];
    state.runtimes = [{ accountId: 'a', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] }];
    expect(accountNewWindowDiagnostic(state, 'a')?.safeMessage).toBe('A 最近请求受限');
    expect(state.runtimes[0].sessionStatus).toBe('unknown');
  });

  it('迟到和相同 revision 只由 acceptSnapshot 拒绝，不回滚受限提示', () => {
    const current = withAccounts();
    for (const revision of [4, 5]) {
      const incoming = { ...withAccounts(), revision, diagnostics: [] };
      const accepted = acceptSnapshot(current, incoming);
      expect(accepted).toBe(current);
      expect(accountNewWindowDiagnostic(accepted, 'a')?.id).toBe(2);
    }
    expect(accountNewWindowDiagnostic(acceptSnapshot(current, snapshot(6)), 'a')).toBeNull();
  });
});

describe('批量额度刷新目标', () => {
  it('仅选择已就绪 Muse 主标签且当前未查询的账号', () => {
    const state = snapshot(1);
    state.accounts = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id, note: '', lastUsedAt: 0 }));
    state.tabs = [
      { id: 'ready-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: 'ready-b', accountId: 'b', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://muse.ai/thread/new', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: 'loading', accountId: 'c', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://muse.ai/', loadState: 'loading', canGoBack: false, canGoForward: false },
      { id: 'external', accountId: 'd', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://example.test/', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: 'checking', accountId: 'e', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
    ];
    state.runtimes = [
      { accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'ready-a', protectionReasons: [] },
      { accountId: 'b', lifecycle: 'background', sessionStatus: 'unknown', activeTabId: 'ready-b', protectionReasons: [] },
      { accountId: 'c', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'loading', protectionReasons: [] },
      { accountId: 'd', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'external', protectionReasons: [] },
      { accountId: 'e', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: 'checking', protectionReasons: [], quota: { state: 'checking', remainingPercent: null, checkedAt: null, safeMessage: null } },
      { accountId: 'f', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
    ];
    expect(quotaRefreshTargets(null)).toEqual([]);
    expect(quotaRefreshTargets(state)).toEqual([
      { accountId: 'a', tabId: 'ready-a' },
      { accountId: 'b', tabId: 'ready-b' },
    ]);
  });
});

describe('五态健康度、视频冷却与双层额度摘要', () => {
  it('区分 active/ready/checking/warning/reauth/hibernated 并计算视频可用池', () => {
    const now = Date.now();
    const state = snapshot(1);
    const baseAcc = { note: '', lastUsedAt: 0 };
    state.accounts = [
      { id: 'a', name: 'A', ...baseAcc },
      { id: 'b', name: 'B', ...baseAcc },
      { id: 'c', name: 'C', ...baseAcc },
      { id: 'd', name: 'D', ...baseAcc },
      { id: 'e', name: 'E', ...baseAcc },
      { id: 'f', name: 'F', ...baseAcc, hibernated: true },
    ];
    state.activeAccountId = 'a';
    state.runtimes = [
      { accountId: 'a', lifecycle: 'active', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], quota: { state: 'available', remainingPercent: 80, checkedAt: now, safeMessage: null, extraLabel: '31B', weeklyReset: '12月28日' } },
      { accountId: 'b', lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], quota: { state: 'available', remainingPercent: null, checkedAt: now, safeMessage: null, quotaTier: 'low' } },
      { accountId: 'c', lifecycle: 'background', sessionStatus: 'checking', activeTabId: null, protectionReasons: [], quota: { state: 'available', remainingPercent: null, checkedAt: now, safeMessage: null, quotaTier: 'normal' } },
      { accountId: 'd', lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], videoCooldown: { active: true, until: now + 3 * 3_600_000, reason: 'limit', kind: 'rolling24h', count24h: 2 } },
      { accountId: 'e', lifecycle: 'background', sessionStatus: 'reauthRequired', activeTabId: null, protectionReasons: [], pageHealth: 'blocked' },
      { accountId: 'f', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
    ];
    expect(accountPresence(state.accounts[0], state.runtimes[0], 'a', now).kind).toBe('active');
    expect(accountPresence(state.accounts[1], state.runtimes[1], 'a', now).kind).toBe('ready');
    expect(accountPresence(state.accounts[2], state.runtimes[2], 'a', now).kind).toBe('checking');
    expect(accountPresence(state.accounts[3], state.runtimes[3], 'a', now).kind).toBe('warning');
    expect(accountPresence(state.accounts[4], state.runtimes[4], 'a', now).kind).toBe('reauth');
    expect(accountPresence(state.accounts[5], state.runtimes[5], 'a', now).kind).toBe('hibernated');
    expect(videoCooldownActive(state.runtimes[3], now)).toBe(true);
    expect(videoCooldownLabel(state.runtimes[3], now)).toContain('24h 冷却');
    expect(videoCooldownLabel({ ...state.runtimes[3], videoCooldown: { active: true, until: now + 2 * 86_400_000, reason: null, kind: 'weekly', count24h: 0 } }, now)).toContain('周限冷却');
    expect(videoCooldownLabel({ ...state.runtimes[3], videoCooldown: { active: true, until: now + 30 * 60_000, reason: null, kind: 'region', count24h: 0 } }, now)).toContain('地区冷却');
    expect(quotaBalance(state.runtimes[1].quota, now)).toBe('低余量');
    expect(quotaBalance(state.runtimes[2].quota, now)).toBe('正常');
    expect(quotaBalance({ state: 'available', remainingPercent: 50, checkedAt: now, safeMessage: null, stale: true }, now)).toBe('已过期');
    const card = quotaCardSummary(state.runtimes[0].quota, now);
    expect(card.primary).toBe('80%');
    expect(card.secondary).toBe('31B');
    expect(formatQuotaDisplay(state.runtimes[0].quota, now)).toBe('80% 31B');
    expect(formatQuotaDisplay(state.runtimes[1].quota, now)).toBe('低余量');
    expect(formatQuotaDisplay({ state: 'available', remainingPercent: 50, checkedAt: now, safeMessage: null, stale: true, extraLabel: '31B' }, now)).toBe('已过期');
    expect(videoReadyAccounts(state, now).map(a => a.id)).toEqual(['a', 'b', 'c']);
    expect(poolQuotaSummary(state, now)).toEqual({ total: 6, ready: 3, cooling: 1, hibernated: 1, avgRemaining: 80 });
  });

  it('quotaRefreshTargets 在无单视图活动标签时回退到已就绪群聊标签', () => {
    const state = snapshot(1);
    state.accounts = [{ id: 'g', name: 'G', note: '', lastUsedAt: 0 }];
    state.tabs = [{
      id: 'gt-1',
      accountId: 'g',
      openerTabId: null,
      purpose: 'group',
      groupId: 'grp-1',
      title: 'Muse',
      displayUrl: 'https://muse.ai',
      loadState: 'ready',
      canGoBack: false,
      canGoForward: false,
    }];
    state.runtimes = [{
      accountId: 'g',
      lifecycle: 'background',
      sessionStatus: 'unknown',
      activeTabId: null,
      protectionReasons: [],
    }];
    expect(quotaRefreshTargets(state)).toEqual([{ accountId: 'g', tabId: 'gt-1' }]);
  });

  it('extraStale 为 true 时在额度文本与摘要中标注缓存', () => {
    const now = Date.now();
    const quota = {
      state: 'available' as const,
      remainingPercent: 60,
      checkedAt: now,
      safeMessage: null,
      extraLabel: '31B',
      extraStale: true,
    };
    expect(formatQuotaDisplay(quota, now)).toBe('60% 31B(缓存)');
    expect(quotaCardSummary(quota, now).secondary).toBe('31B(缓存)');
    expect(formatQuotaDisplay({ ...quota, extraStale: false }, now)).toBe('60% 31B');
  });

  it('quotaRingSpec 计算圆环百分比与色调并处理过期/无限/耗尽/未知状态', () => {
    const now = Date.now();
    expect(quotaRingSpec(null, now)).toEqual({ percent: null, tone: 'unknown', label: '尚未查询' });
    expect(quotaRingSpec({ state: 'checking', remainingPercent: 50, checkedAt: now, safeMessage: null }, now).tone).toBe('unknown');
    expect(quotaRingSpec({ state: 'available', remainingPercent: 80, checkedAt: now - 10 * 60_000, safeMessage: null }, now).tone).toBe('unknown');
    expect(quotaRingSpec({ state: 'unlimited', remainingPercent: null, checkedAt: now, safeMessage: null }, now)).toEqual({ percent: 100, tone: 'unlimited', label: '无限' });
    expect(quotaRingSpec({ state: 'depleted', remainingPercent: 0, checkedAt: now, safeMessage: null }, now)).toEqual({ percent: 0, tone: 'low', label: '0%' });
    expect(quotaRingSpec({ state: 'available', remainingPercent: 75, checkedAt: now, safeMessage: null }, now)).toEqual({ percent: 75, tone: 'high', label: '75%' });
    expect(quotaRingSpec({ state: 'available', remainingPercent: 35, checkedAt: now, safeMessage: null }, now)).toEqual({ percent: 35, tone: 'mid', label: '35%' });
    expect(quotaRingSpec({ state: 'available', remainingPercent: 10, checkedAt: now, safeMessage: null }, now)).toEqual({ percent: 10, tone: 'low', label: '10%' });
    expect(quotaRingSpec({ state: 'available', remainingPercent: null, checkedAt: now, safeMessage: null, quotaTier: 'low' }, now).tone).toBe('low');
    expect(quotaRingSpec({ state: 'available', remainingPercent: null, checkedAt: now, safeMessage: null, quotaTier: 'normal' }, now).tone).toBe('high');
  });
});

describe('slowLoadBannerState 冷加载慢提示', () => {
  const baseTab = {
    id: 't1',
    accountId: 'a1',
    openerTabId: null,
    purpose: 'normal' as const,
    title: '',
    displayUrl: 'https://muse.ai',
    loadState: 'loading' as const,
    canGoBack: false,
    canGoForward: false,
  };

  it('未满 15 秒或非 loading 状态不显示提示', () => {
    const now = 100_000;
    expect(slowLoadBannerState(undefined, now)).toBeNull();
    expect(slowLoadBannerState({ ...baseTab, loadState: 'ready', loadStartedAt: now - 60_000 }, now)).toBeNull();
    expect(slowLoadBannerState({ ...baseTab, loadState: 'error', loadStartedAt: now - 60_000 }, now)).toBeNull();
    expect(slowLoadBannerState({ ...baseTab, loadStartedAt: null }, now)).toBeNull();
    expect(slowLoadBannerState({ ...baseTab, loadStartedAt: now - 14_999 }, now)).toBeNull();
  });

  it('15 秒到 44 秒显示非阻塞慢加载提示，45 秒起显示快捷操作', () => {
    const now = 200_000;
    const slow = slowLoadBannerState({ ...baseTab, loadStartedAt: now - 15_000 }, now);
    expect(slow?.stage).toBe('slow');
    expect(slow?.elapsedSec).toBe(15);
    expect(slow?.showActions).toBe(false);
    expect(slow?.message).toContain('不代表账号掉线');

    const stalled = slowLoadBannerState({ ...baseTab, loadStartedAt: now - 45_200 }, now);
    expect(stalled?.stage).toBe('stalled');
    expect(stalled?.elapsedSec).toBe(45);
    expect(stalled?.showActions).toBe(true);
    expect(stalled?.message).toContain('不代表账号掉线');
    expect(stalled?.diagnosticStage).toBe('page');
  });

  it('pickBestAvailableAccount 优先同分组并跳过休眠、重登、冷却与耗尽账号', () => {
    const now = Date.now();
    const s = snapshot(10);
    s.accounts = [
      { id: 'cur', name: '当前', note: '', lastUsedAt: 1, groupName: 'G1' },
      { id: 'hib', name: '休眠', note: '', lastUsedAt: 1, groupName: 'G1', hibernated: true },
      { id: 'reauth', name: '重登', note: '', lastUsedAt: 1, groupName: 'G1' },
      { id: 'cool', name: '冷却', note: '', lastUsedAt: 1, groupName: 'G1' },
      { id: 'g1-ok', name: '同组可用', note: '', lastUsedAt: 1, groupName: 'G1' },
      { id: 'g2-unlim', name: '跨组无限', note: '', lastUsedAt: 1, groupName: 'G2' },
    ];
    s.runtimes = [
      { accountId: 'cur', lifecycle: 'active', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], quota: { state: 'depleted', remainingPercent: 0, checkedAt: now, safeMessage: null, quotaTier: 'depleted' } },
      { accountId: 'reauth', lifecycle: 'background', sessionStatus: 'reauthRequired', activeTabId: null, protectionReasons: [] },
      { accountId: 'cool', lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], videoCooldown: { active: true, until: now + 60_000, reason: 'limit', kind: 'rolling24h', count24h: 3 } },
      { accountId: 'g1-ok', lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], quota: { state: 'available', remainingPercent: 40, checkedAt: now, safeMessage: null, extraState: 'available', quotaTier: 'normal' } },
      { accountId: 'g2-unlim', lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], quota: { state: 'unlimited', remainingPercent: null, checkedAt: now, safeMessage: null, quotaTier: 'normal' } },
    ];
    expect(pickBestAvailableAccount(null, 'cur')).toBeNull();
    expect(pickBestAvailableAccount(s, 'cur', { preferVideo: true, nowMs: now })?.id).toBe('g1-ok');
    s.accounts = s.accounts.filter(a => a.id !== 'g1-ok');
    expect(pickBestAvailableAccount(s, 'cur', { preferVideo: true, nowMs: now })?.id).toBe('g2-unlim');
  });
});
