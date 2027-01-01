import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { createProbeScheduler } from './probe-scheduler';

const makeSnapshot = (poll: 0 | 15 | 30 | 60 = 15, keepAlive: 0 | 6 = 0): WorkspaceSnapshot => ({
  revision: 1,
  accounts: [
    { id: 'a', name: 'A', note: '', lastUsedAt: 0 },
    { id: 'b', name: 'B', note: '', lastUsedAt: 0 },
    { id: 'c', name: 'C', note: '', lastUsedAt: 0, hibernated: true },
  ],
  tabs: [
    { id: 't-a', accountId: 'a', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
    { id: 't-b', accountId: 'b', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
    { id: 't-c', accountId: 'c', openerTabId: null, purpose: 'normal', title: '', displayUrl: 'https://muse.ai/', loadState: 'ready', canGoBack: false, canGoForward: false },
  ],
  runtimes: [
    { accountId: 'a', lifecycle: 'active', sessionStatus: 'confirmed', activeTabId: 't-a', protectionReasons: [] },
    { accountId: 'b', lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: 't-b', protectionReasons: [] },
    { accountId: 'c', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: 't-c', protectionReasons: [] },
  ],
  diagnostics: [],
  activeAccountId: 'a',
  gateStatus: 'ok',
  settings: {
    closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15,
    proxy: { enabled: false, scheme: 'http', host: '', port: 0 },
    quotaPollMinutes: poll, isolateSameProxyKeepAlive: true, sessionKeepAliveHours: keepAlive,
  },
});

describe('probe-scheduler', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('错峰巡检已就绪非休眠账号并按设置间隔触发', async () => {
    vi.useFakeTimers();
    const runQuota = vi.fn().mockResolvedValue(undefined);
    const runSession = vi.fn().mockResolvedValue(undefined);
    const snap = makeSnapshot(15, 6);
    const scheduler = createProbeScheduler({
      getSnapshot: () => snap,
      getProxyGroup: () => 'proxy-1',
      runQuota,
      runSession,
    });
    scheduler.update(snap);
    const batch = scheduler.runBatchNow(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await batch).toBe(2);
    expect(runSession).toHaveBeenCalledTimes(2);
    expect(runQuota).toHaveBeenCalledTimes(2);
    expect(runQuota).toHaveBeenCalledWith('a', 't-a');
    expect(runQuota).toHaveBeenCalledWith('b', 't-b');

    await vi.advanceTimersByTimeAsync(15 * 60_000 + 2000);
    expect(runQuota).toHaveBeenCalledTimes(4);
    scheduler.dispose();
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000 + 5000);
    expect(runQuota).toHaveBeenCalledTimes(4);
  });

  it('不同代理分组并发巡检，同代理分组保持错峰', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    let releaseA!: () => void;
    const gateA = new Promise<void>(resolve => { releaseA = resolve; });
    const runQuota = vi.fn(async (id: string) => {
      order.push(`start:${id}`);
      if (id === 'a') await gateA;
      order.push(`end:${id}`);
    });
    const runSession = vi.fn().mockResolvedValue(undefined);
    const snap = makeSnapshot(0, 0);
    const scheduler = createProbeScheduler({
      getSnapshot: () => snap,
      getProxyGroup: id => id === 'a' ? 'proxy-a' : 'proxy-b',
      runQuota,
      runSession,
    });
    const batch = scheduler.runBatchNow(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['start:a', 'start:b', 'end:b']);
    releaseA();
    expect(await batch).toBe(2);
    expect(order).toEqual(['start:a', 'start:b', 'end:b', 'end:a']);
    scheduler.dispose();
  });

  it('覆盖定时器清理、关闭同代理隔离、空目标与 dispose 后不再执行', async () => {
    vi.useFakeTimers();
    const runQuota = vi.fn().mockResolvedValue(undefined);
    const runSession = vi.fn().mockResolvedValue(undefined);
    let current: WorkspaceSnapshot | null = makeSnapshot(15, 6);
    const scheduler = createProbeScheduler({ getSnapshot: () => current, runQuota, runSession });
    scheduler.update(current);
    // 6h keepAlive timer triggers session check
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000 + 2000);
    expect(runSession).toHaveBeenCalled();

    // Turning timers off clears both intervals
    current = { ...makeSnapshot(0, 0), settings: { ...makeSnapshot(0, 0).settings, isolateSameProxyKeepAlive: false } };
    scheduler.update(current);
    expect(await scheduler.runBatchNow(false)).toBe(2);

    // Null snapshot yields 0 targets
    current = null;
    expect(await scheduler.runBatchNow(true)).toBe(0);

    // Disposed scheduler ignores update & runBatchNow
    scheduler.dispose();
    scheduler.update(makeSnapshot(15, 6));
    expect(await scheduler.runBatchNow(true)).toBe(0);
  });
});
