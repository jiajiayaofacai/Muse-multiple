import { describe, expect, it } from 'vitest';
import { computeAnchoredScrollTop } from './group-room';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { dashboardPage, homePage, renderUpdateDetails, settingsPage } from './pages';

const snapshot: WorkspaceSnapshot = {
  revision: 1, accounts: [], tabs: [], runtimes: [], diagnostics: [], activeAccountId: null,
  gateStatus: '任意后端说明，不是登录或连接成功信号',
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
};

describe('登录与外部授权基线文案', () => {
  it('首页区分原页电话/邮箱、验证码、两步验证与连接应用的新标签', () => {
    const html = homePage(snapshot, true);
    expect(html).toContain('电话/邮箱');
    expect(html).toContain('验证码');
    expect(html).toContain('两步验证');
    expect(html).toContain('原标签');
    expect(html).toContain('连接第三方应用');
    expect(html).toContain('新标签');
    expect(html).toContain('普通外链');
    expect(html).toContain('来源账号内的新标签');
    expect(html).toContain('可能自动关闭');
    expect(html).toContain('结果以 Muse 原页为准');
    expect(html).toContain('普通外链也在来源账号内打开标签');
    expect(html).not.toMatch(/当前仍受限|尚不支持|一律阻止|预期自动关闭/);
    expect(html).not.toContain('同窗认证');
  });

  it('仪表盘保留原始 gateStatus 说明但不解析为成功，明确普通登录不以前置弹窗为条件', () => {
    const html = dashboardPage(snapshot);
    expect(html).toContain(snapshot.gateStatus);
    expect(html).toContain('原标签');
    expect(html).toContain('外部授权');
    expect(html).toContain('不以弹窗能力为前置条件');
    expect(html).toContain('不代表连接成功');
    expect(html).toContain('来源账号内的新标签');
    expect(html).toContain('可能自动关闭');
    expect(html).toContain('结果以 Muse 原页为准');
    expect(html).toContain('普通外链也在来源账号内打开标签');
    expect(html).not.toMatch(/当前仍受限|尚不支持|一律阻止|预期自动关闭/);
    expect(html).not.toContain('包含正常页和认证页');
  });

  it('未连接原生时仍保留原页登录说明，不显示假账号或成功状态', () => {
    const html = homePage(null, false);
    expect(html).toContain('原标签');
    expect(html).toContain('等待原生工作区连接');
    expect(html).not.toContain('>已登录<');
  });
});
describe('阶段标记文案', () => {
  it('首页和仪表盘不显示内部阶段编号，保留真实验证说明', () => {
    const home = homePage(snapshot, true);
    const dashboard = dashboardPage(snapshot);
    expect(home + dashboard).not.toMatch(/M0/i);
    expect(home).toContain('真实登录、第三方授权、账号隔离与重启恢复仍需实测');
    expect(dashboard).toContain('不代表真实 Muse 认证与免重复登录已验证');
  });
});

describe('最近账号卡片与仪表盘资料', () => {
  it('用持久化账号名、标识和有界头像渲染，并拒绝 runtime 外链头像', () => {
    const avatar = 'data:image/png;base64,AA==';
    const account = Object.assign(
      { id: 'a', name: '智能体甲', note: '', lastUsedAt: 5 },
      { accountIdentifier: 'agent-A', avatarDataUrl: avatar },
    );
    const state: WorkspaceSnapshot = {
      ...snapshot,
      accounts: [account],
      runtimes: [{
        accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [],
        museProfile: { displayName: '用户昵称', avatarDataUrl: 'https://avatar.example.test/user.png' },
      }],
    };
    const home = homePage(state, true);
    const dashboard = dashboardPage(state);
    expect(home).toContain('aria-label="打开账号 智能体甲（agent-A）"');
    expect(home).toContain('<strong>智能体甲</strong>');
    expect(home).toContain(`src="${avatar}"`);
    expect(dashboard).toContain('智能体甲');
    expect(dashboard).toContain('账号：agent-A');
    expect(dashboard).toContain('页面昵称：用户昵称');
    expect(dashboard).toContain(`src="${avatar}"`);
    expect(home + dashboard).not.toContain('avatar.example.test');
  });
});
const accountStatusSnapshot: WorkspaceSnapshot = {
  ...snapshot,
  accounts: [{ id: 'a', name: 'A', note: '', lastUsedAt: 0 }],
  runtimes: [{ accountId: 'a', lifecycle: 'active', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] }],
};

describe('账号状态显示位置', () => {
  it('首页不显示会话状态，仪表盘显示且不标注参考接口非官方', () => {
    const home = homePage(accountStatusSnapshot, true);
    const dashboard = dashboardPage(accountStatusSnapshot);

    expect(home).not.toContain('登录状态未验证');
    expect(dashboard).toContain('会话状态');
    expect(dashboard).toContain('登录状态未检查');
    expect(home + dashboard).not.toMatch(/参考接口|非官方/);
  });
});

describe('仪表盘额度状态', () => {
  it('显示额度未知和安全摘要，不把查询错误当作登录失效', () => {
    const quotaSnapshot: WorkspaceSnapshot = {
      ...accountStatusSnapshot,
      runtimes: [{ ...accountStatusSnapshot.runtimes[0], quota: { state: 'unknown', remainingPercent: null, checkedAt: Date.now(), safeMessage: '网络错误不代表账号已退出' } }],
    };
    const html = dashboardPage(quotaSnapshot);
    expect(html).toContain('未知');
    expect(html).toContain('网络错误不代表账号已退出');
    expect(html).toContain('登录状态未检查');
  });

  it('没有可刷新的就绪 Muse 标签时显示禁用的全部刷新按钮', () => {
    const html = dashboardPage(accountStatusSnapshot, true);
    expect(html).toMatch(/data-action="refresh-all-quotas"[^>]*disabled/);
    expect(html).toContain('未打开或休眠账号不会自动打开或唤醒');
  });

  it('明确区分已知余量与过期额度，不加余量前缀或时间', () => {
    const fresh: WorkspaceSnapshot = {
      ...accountStatusSnapshot,
      runtimes: [{ ...accountStatusSnapshot.runtimes[0], quota: { state: 'available', remainingPercent: 42, checkedAt: Date.now(), safeMessage: null } }],
    };
    const withExtra: WorkspaceSnapshot = {
      ...accountStatusSnapshot,
      runtimes: [{ ...accountStatusSnapshot.runtimes[0], quota: { state: 'available', remainingPercent: 80, checkedAt: Date.now(), safeMessage: null, extraLabel: '31B', weeklyReset: '12月28日' } }],
    };
    const stale: WorkspaceSnapshot = {
      ...accountStatusSnapshot,
      runtimes: [{ ...accountStatusSnapshot.runtimes[0], quota: { state: 'available', remainingPercent: 42, checkedAt: 1, safeMessage: null } }],
    };
    const freshHtml = dashboardPage(fresh);
    expect(freshHtml).toContain('<span>42%</span>');
    expect(freshHtml).toContain('quota-bar-fill');
    expect(freshHtml).not.toContain('余量 42%');
    const extraHtml = dashboardPage(withExtra);
    expect(extraHtml).toContain('<span>80% 31B</span>');
    expect(extraHtml).not.toContain('+31B');
    expect(extraHtml).not.toContain('12月28日');
    expect(dashboardPage(stale)).toContain('已过期');
  });

  it('批量巡检与刷新全部额度区分状态文案和按钮标题', () => {
    const withReadyTab: WorkspaceSnapshot = {
      ...accountStatusSnapshot,
      tabs: [{ id: 'tab-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false }],
      runtimes: [{ ...accountStatusSnapshot.runtimes[0], activeTabId: 'tab-a', lifecycle: 'active' }],
    };
    const probing = dashboardPage(withReadyTab, true, { mode: 'probe', completed: 1, total: 2, failed: 0, done: false });
    expect(probing).toContain('巡检中 1/2');
    expect(probing).toContain('正在批量巡检已打开账号：1/2 个账号已处理。');
    const probed = dashboardPage(withReadyTab, true, { mode: 'probe', completed: 2, total: 2, failed: 1, done: true });
    expect(probed).toContain('批量巡检完成：1/2 个账号，1 个结果失败。');
    const refreshing = dashboardPage(withReadyTab, true, { mode: 'quota', completed: 1, total: 2, failed: 0, done: false });
    expect(refreshing).toContain('刷新中 1/2');
    expect(refreshing).toContain('正在刷新额度并等待页面回执：1/2 个账号已处理。');
  });

  it('仪表盘渲染一键账号体检面板并区分空异常与异常操作按钮', () => {
    const idle = dashboardPage(accountStatusSnapshot, true);
    expect(idle).toContain('data-action="run-account-audit"');
    const clean = dashboardPage(accountStatusSnapshot, true, null, {
      checkedAt: Date.now(),
      summary: { total: 0, errors: 0, warnings: 0, infos: 0 },
      items: [],
    });
    expect(clean).toContain('当前已检查项未发现异常');
    const withIssue = dashboardPage(accountStatusSnapshot, true, null, {
      checkedAt: Date.now(),
      summary: { total: 5, errors: 2, warnings: 2, infos: 1 },
      items: [
        { id: 'i1', severity: 'error', category: 'session', title: '甲：需要重新登录', detail: '401', accountId: 'a', action: { kind: 'open-account', label: '去重登' } },
        { id: 'i2', severity: 'warn', category: 'session', title: '乙：未确认', detail: '待检查', accountId: 'a', tabId: 't1', action: { kind: 'probe-account', label: '立即探测' } },
        { id: 'i3', severity: 'warn', category: 'cooldown', title: '丙：冷却中', detail: '24h', accountId: 'a', action: { kind: 'clear-cooldown', label: '解除冷却' } },
        { id: 'i4', severity: 'error', category: 'proxy-route', title: '丁：代理异常', detail: 'fail', action: { kind: 'proxy-pools', label: '查看代理' } },
        { id: 'i5', severity: 'info', category: 'proxy-env', title: '环境变量提示', detail: 'HTTP_PROXY' },
      ],
    }, true);
    expect(withIssue).toContain('体检中…');
    expect(withIssue).toContain('严重 2');
    expect(withIssue).toContain('data-action="audit-open-account"');
    expect(withIssue).toContain('data-action="audit-probe-account"');
    expect(withIssue).toContain('data-action="clear-video-cooldown"');
    expect(withIssue).toContain('data-action="proxy-pools"');
    expect(withIssue).toContain('去重登');
  });
});

describe('设置页', () => {
  it('无原生快照时使用默认设置并禁用远程更新操作', () => {
    const html = settingsPage(null, '离线');
    expect(html).toContain('name="closeBehavior"');
    expect(html).toContain('name="theme"');
    expect(html).toContain('name="autoSleepMinutes"');
    expect(html).toContain('离线');
    expect(html).toContain('data-action="check-updates" disabled');
    expect(html).not.toContain('重试资料清理');
  });

  it('显示已保存设置与待重试清理状态，完成事件取消提示', () => {
    const withPending = {
      ...snapshot,
      settings: { ...snapshot.settings, closeBehavior: 'tray' as const, theme: 'dark' as const, uiZoomPercent: 125, webZoomPercent: 150, autoSleepMinutes: 5, proxy: { enabled: true, scheme: 'https' as const, host: 'proxy.example', port: 443 } },
      diagnostics: [{ id: 2, timestamp: 0, level: 'warn' as const, accountId: null, code: 'profile_cleanup_pending', safeMessage: 'pending' }],
    };
    const pendingHtml = settingsPage(withPending);
    expect(pendingHtml).toContain('重试资料清理');
    expect(pendingHtml).toContain('value="proxy.example"');
    expect(pendingHtml).toContain('value="443"');
    expect(pendingHtml).toContain('option value="https" selected');
    const completed = { ...withPending, diagnostics: [...withPending.diagnostics, { id: 3, timestamp: 1, level: 'info' as const, accountId: null, code: 'profile_cleanup_completed', safeMessage: 'done' }] };
    expect(settingsPage(completed)).not.toContain('重试资料清理');
  });

  it('仪表盘展示内存占用条、高占用空闲休眠按钮与不可用降级文案', () => {
    const html = dashboardPage(accountStatusSnapshot, true, null, null, false, {
      sampledAt: Date.now(),
      available: true,
      totalProcessCount: 4,
      totalPrivateMiB: 520,
      totalWorkingSetMiB: 600,
      accounts: [{ accountId: 'a', processCount: 4, privateMiB: 520, workingSetMiB: 600, isActive: false }],
    });
    expect(html).toContain('专用 520 MiB');
    expect(html).toContain('高占用空闲');
    expect(html).toContain('data-action="sleep-high-memory-accounts"');

    const unavailable = dashboardPage(accountStatusSnapshot, true, null, null, false, {
      sampledAt: Date.now(),
      available: false,
      totalProcessCount: 0,
      totalPrivateMiB: 0,
      totalWorkingSetMiB: 0,
      accounts: [],
      safeMessage: '内存采样超时',
    });
    expect(unavailable).toContain('内存采样超时');

    const empty = dashboardPage(accountStatusSnapshot, true, null, null, false, {
      sampledAt: Date.now(),
      available: true,
      totalProcessCount: 0,
      totalPrivateMiB: 0,
      totalWorkingSetMiB: 0,
      accounts: [],
    });
    expect(empty).toContain('当前没有归属到账号档案的运行中 WebView2 进程');

    const withUpdate = settingsPage(snapshot, '发现新版本', null, {
      status: 'update-available',
      currentVersion: '0.7.0',
      latestTag: 'v0.8.0',
      publishedAt: '2026-12-30T10:00:00Z',
      highlights: ['新增 <script>安全要点</script>'],
      hasChecksums: true,
      summary: '发现新版本',
    });
    expect(withUpdate).toContain('v0.8.0');
    expect(withUpdate).toContain('含 SHA256SUMS.txt');
    expect(withUpdate).toContain('2026-12-30');
    expect(withUpdate).not.toContain('<script>');
    expect(withUpdate).toContain('&lt;script&gt;安全要点&lt;/script&gt;');
    expect(withUpdate).toContain('data-action="download-verified-update"');
    expect(withUpdate).toContain('name="disableHardwareAcceleration"');

    const verified = renderUpdateDetails({
      status: 'update-available',
      currentVersion: '0.8.0',
      latestTag: 'v0.9.0',
      publishedAt: '2027-01-01T00:00:00Z',
      highlights: ['新增收件箱'],
      hasChecksums: true,
      summary: '发现新版本',
    }, {
      downloadId: 'dl-1',
      tag: 'v0.9.0',
      assetName: 'Muse-multiple_0.9.0_x64-setup.exe',
      sha256: 'ABCDEF1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF1234567890',
    });
    expect(verified).toContain('SHA-256 已校验');
    expect(verified).toContain('data-action="install-verified-update"');
    expect(renderUpdateDetails(null)).toBe('');
    expect(settingsPage({
      ...snapshot,
      settings: { ...snapshot.settings, disableHardwareAcceleration: true },
    })).toContain('name="disableHardwareAcceleration" checked');
  });
});

describe('group-room scroll anchor', () => {
  it('preserves scroll anchor when scrolled up and pins to bottom when near bottom', () => {
    expect(computeAnchoredScrollTop(120, 1000, 1250, false, 400)).toBe(370);
    expect(computeAnchoredScrollTop(600, 1000, 1250, true, 400)).toBe(1250);
    expect(computeAnchoredScrollTop(10, 500, 300, false, 400)).toBe(0);
  });
});

describe('settingsPage v1.0.0 controls', () => {
  it('renders en-US labels and new toggles cleanly', () => {
    const html = settingsPage({
      revision: 1,
      accounts: [],
      tabs: [],
      runtimes: [],
      diagnostics: [],
      activeAccountId: null,
      gateStatus: 'ok',
      settings: {
        closeBehavior: 'exit',
        theme: 'dark',
        uiZoomPercent: 100,
        webZoomPercent: 100,
        autoSleepMinutes: 15,
        proxy: { enabled: false, scheme: 'http', host: '', port: 0 },
        language: 'en-US',
        backgroundPowerSave: true,
        cloudBrowserH264Compat: true,
      },
    });
    expect(html).toContain('Settings');
    expect(html).toContain('Background Power Save');
    expect(html).toContain('Cloud Browser H.264 Compat');
    expect(html).toContain('Export Redacted Diagnostics');
  });
});
