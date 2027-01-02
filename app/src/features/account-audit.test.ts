import { describe, expect, it } from 'vitest';
import type { ProxyEnvDiagnosticsDto, ProxyNodeResult, ProxyPoolSnapshot } from '../../contracts/feature-expansion';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { buildAccountHealthAudit } from './account-audit';

const baseSnapshot = (): WorkspaceSnapshot => ({
  revision: 2,
  accounts: [
    { id: 'acc-1', name: '甲', note: '', lastUsedAt: 10 },
    { id: 'acc-2', name: '乙', note: '', lastUsedAt: 9 },
    { id: 'acc-3', name: '丙', note: '', lastUsedAt: 8, hibernated: true },
  ],
  tabs: [
    { id: 't1', accountId: 'acc-1', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
    { id: 't2', accountId: 'acc-2', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
  ],
  runtimes: [
    { accountId: 'acc-1', lifecycle: 'active', sessionStatus: 'reauthRequired', activeTabId: 't1', protectionReasons: [], pageHealth: 'blocked', videoCooldown: { active: true, until: Date.now() + 3_600_000, reason: 'limit', kind: 'rolling24h', count24h: 1 } },
    { accountId: 'acc-2', lifecycle: 'background', sessionStatus: 'confirmed', sessionCheckedAt: Date.now() - 7 * 3_600_000, activeTabId: 't2', protectionReasons: [], museProfile: { displayName: '乙', avatarDataUrl: null } },
    { accountId: 'acc-3', lifecycle: 'sleeping', sessionStatus: 'reauthRequired', activeTabId: null, protectionReasons: [] },
  ],
  diagnostics: [],
  activeAccountId: 'acc-1',
  gateStatus: 'synthetic',
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
});

describe('buildAccountHealthAudit', () => {
  it('聚合会话失效、页面拦截、冷却、资料缺失、同代理冲突、407测速与系统环境提示', () => {
    const snap = baseSnapshot();
    const proxySnapshot: ProxyPoolSnapshot = {
      revision: 1,
      pools: [{ id: 'p1', name: '线路一', nodes: [{ id: 'n1', label: 'N1', scheme: 'http', host: '127.0.0.1', port: 80 }] }],
      routes: [
        { accountId: 'acc-1', poolId: 'p1', selectedNodeId: 'n1', state: 'ready', checkedAt: Date.now(), safeMessage: null },
        { accountId: 'acc-2', poolId: 'p1', selectedNodeId: 'n1', state: 'unavailable', checkedAt: Date.now(), safeMessage: '不可用' },
      ],
    };
    const envDiag: ProxyEnvDiagnosticsDto = {
      envProxyVars: ['HTTP_PROXY', 'NO_PROXY'],
      startupProxyEnabled: false,
      startupProxyPort: null,
      localAuthRelayActive: false,
      httpPort80Nodes: 1,
    };
    const speedResults: ProxyNodeResult[] = [
      { nodeId: 'n1', reachable: false, latencyMs: null, message: '代理返回 407 需要认证', stage: 'auth_required', tunnelVerified: false },
    ];
    const report = buildAccountHealthAudit(snap, proxySnapshot, envDiag, speedResults, Date.now());
    expect(report.items.some(i => i.id === 'session-reauth-acc-1' && i.severity === 'error')).toBe(true);
    expect(report.items.some(i => i.id === 'page-health-acc-1' && i.severity === 'error')).toBe(true);
    expect(report.items.some(i => i.id === 'cooldown-acc-1' && i.severity === 'warn')).toBe(true);
    expect(report.items.some(i => i.id === 'session-stale-acc-2' && i.severity === 'warn')).toBe(true);
    expect(report.items.some(i => i.id === 'profile-missing-acc-2' && i.severity === 'info')).toBe(true);
    expect(report.items.some(i => i.id.startsWith('proxy-conflict-'))).toBe(true);
    expect(report.items.some(i => i.id === 'proxy-speed-fail-acc-1' && i.action?.kind === 'settings')).toBe(true);
    expect(report.items.some(i => i.id === 'proxy-env-conflict')).toBe(true);
    expect(report.items.some(i => i.id === 'proxy-http-80')).toBe(true);
    // 休眠账号不报异常
    expect(report.items.some(i => i.accountId === 'acc-3')).toBe(false);
    expect(report.summary.errors).toBeGreaterThanOrEqual(4);
    expect(report.summary.total).toBe(report.items.length);
  });

  it('无异常且无环境冲突时返回空问题清单', () => {
    const snap = baseSnapshot();
    snap.accounts = [snap.accounts[1]];
    snap.runtimes = [{
      accountId: 'acc-2',
      lifecycle: 'active',
      sessionStatus: 'confirmed',
      sessionCheckedAt: Date.now(),
      activeTabId: 't2',
      protectionReasons: [],
      museProfile: { displayName: '乙', avatarDataUrl: 'data:image/png;base64,AA==' },
    }];
    const report = buildAccountHealthAudit(snap, null, { envProxyVars: [], startupProxyEnabled: false, startupProxyPort: null, localAuthRelayActive: false, httpPort80Nodes: 0 });
    expect(report.summary).toEqual({ total: 0, errors: 0, warnings: 0, infos: 0 });
    expect(report.items).toEqual([]);
  });

  it('高延迟与未确认会话均生成警告项', () => {
    const snap = baseSnapshot();
    snap.accounts = [snap.accounts[1]];
    snap.runtimes = [{
      accountId: 'acc-2',
      lifecycle: 'active',
      sessionStatus: 'unknown',
      activeTabId: 't2',
      protectionReasons: [],
      museProfile: { displayName: '乙', avatarDataUrl: 'data:image/png;base64,AA==' },
    }];
    const proxySnapshot: ProxyPoolSnapshot = {
      revision: 1,
      pools: [{ id: 'p1', name: '慢线', nodes: [{ id: 'n1', label: 'N1', scheme: 'http', host: '127.0.0.1', port: 8080 }] }],
      routes: [{ accountId: 'acc-2', poolId: 'p1', selectedNodeId: 'n1', state: 'ready', checkedAt: Date.now(), safeMessage: null }],
    };
    const speedResults: ProxyNodeResult[] = [{ nodeId: 'n1', reachable: true, latencyMs: 2100, message: 'ok', stage: 'tunnel_ready', tunnelVerified: true }];
    const report = buildAccountHealthAudit(snap, proxySnapshot, null, speedResults, Date.now());
    expect(report.items.some(i => i.id === 'session-check-acc-2')).toBe(true);
    expect(report.items.some(i => i.id === 'proxy-latency-acc-2')).toBe(true);
  });

  it('覆盖群聊标签回退、页面 error、未检查代理与非 407 测速失败', () => {
    const snap = baseSnapshot();
    snap.accounts = [snap.accounts[0]];
    snap.tabs = [{ id: 'tg1', accountId: 'acc-1', openerTabId: null, purpose: 'group', groupId: 'g1', title: 'Muse', displayUrl: 'https://muse.ai', loadState: 'ready', canGoBack: false, canGoForward: false }];
    snap.runtimes = [{
      accountId: 'acc-1',
      lifecycle: 'background',
      sessionStatus: 'error',
      activeTabId: null,
      protectionReasons: [],
      pageHealth: 'error',
    }];
    const proxySnapshot: ProxyPoolSnapshot = {
      revision: 1,
      pools: [{ id: 'p1', name: 'P1', nodes: [{ id: 'n1', label: 'N1', scheme: 'http', host: '127.0.0.1', port: 8080 }] }],
      routes: [{ accountId: 'acc-1', poolId: 'p1', selectedNodeId: 'n1', state: 'unassigned', checkedAt: null, safeMessage: null }],
    };
    const speedResults: ProxyNodeResult[] = [{ nodeId: 'n1', reachable: false, latencyMs: null, message: '连接失败', stage: 'connect_failed', tunnelVerified: false }];
    const report = buildAccountHealthAudit(snap, proxySnapshot, null, speedResults, Date.now());
    expect(report.items.some(i => i.id === 'session-check-acc-1' && i.tabId === 'tg1')).toBe(true);
    expect(report.items.some(i => i.id === 'page-health-acc-1' && i.title.includes('页面异常'))).toBe(true);
    expect(report.items.some(i => i.id === 'proxy-route-acc-1' && i.severity === 'warn')).toBe(true);
    expect(report.items.some(i => i.id === 'proxy-speed-fail-acc-1' && i.action?.kind === 'proxy-pools')).toBe(true);
    expect(buildAccountHealthAudit(null).summary.total).toBe(0);
  });

  it('高占用空闲账号触发内存提醒，激活账号与低占用账号不告警', () => {
    const snap = baseSnapshot();
    const report = buildAccountHealthAudit(snap, null, null, [], Date.now(), {
      sampledAt: Date.now(),
      available: true,
      totalProcessCount: 5,
      totalPrivateMiB: 1080,
      totalWorkingSetMiB: 1200,
      accounts: [
        { accountId: 'acc-1', processCount: 2, privateMiB: 600, workingSetMiB: 640, isActive: true },
        { accountId: 'acc-2', processCount: 3, privateMiB: 480, workingSetMiB: 560, isActive: false },
      ],
    });
    expect(report.items.some(i => i.id === 'memory-high-acc-2' && i.category === 'memory' && i.action?.kind === 'sleep-account')).toBe(true);
    expect(report.items.some(i => i.id === 'memory-high-acc-1')).toBe(false);
    const diag = {
      envProxyVars: ['HTTPS_PROXY'],
      startupProxyEnabled: true,
      startupProxyPort: 7897,
      localAuthRelayActive: false,
      httpPort80Nodes: 0,
      tunConflictHint: '检测到 TUN 虚拟网卡（Clash）与端口代理并存',
    };
    const reportTun = buildAccountHealthAudit(null, null, diag, [], 1000);
    expect(reportTun.items.some(i => i.id === 'proxy-tun-conflict' && i.severity === 'warn')).toBe(true);
    const reportWin = buildAccountHealthAudit(null, null, { ...diag, tunConflictHint: null, wininetProxyEnabled: true, wininetProxyRedacted: '127.0.0.1:7897' }, [], 1000);
    expect(reportWin.items.some(i => i.id === 'proxy-wininet-enabled' && i.severity === 'info')).toBe(true);
  });
});
