import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { quotaRefreshTargets } from './workspace-state';

const STAGGER_MS = 1200;
const SIX_HOURS_MS = 6 * 60 * 60_000;

export interface ProbeSchedulerCallbacks {
  getSnapshot(): WorkspaceSnapshot | null;
  getProxyGroup?(accountId: string): string;
  runQuota(accountId: string, tabId: string): Promise<void>;
  runSession(accountId: string, tabId: string): Promise<void>;
}

export interface ProbeSchedulerController {
  update(snapshot: WorkspaceSnapshot | null): void;
  runBatchNow(includeSession?: boolean): Promise<number>;
  dispose(): void;
}

export function createProbeScheduler(callbacks: ProbeSchedulerCallbacks): ProbeSchedulerController {
  let quotaTimer: ReturnType<typeof setInterval> | null = null;
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  let configuredPollMinutes = 0;
  let configuredKeepAliveHours = 0;
  let running = false;
  let disposed = false;

  const sleep = (ms: number) => new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms);
    if (disposed) clearTimeout(timer);
  });

  async function executeTargets(includeSession: boolean, forceQuota: boolean): Promise<number> {
    if (disposed || running) return 0;
    const snapshot = callbacks.getSnapshot();
    const targets = quotaRefreshTargets(snapshot);
    if (!targets.length) return 0;
    running = true;
    let processed = 0;
    try {
      const isolate = snapshot?.settings.isolateSameProxyKeepAlive !== false;
      const groups = new Map<string, typeof targets>();
      for (const target of targets) {
        const key = isolate ? (callbacks.getProxyGroup?.(target.accountId) || 'default') : target.accountId;
        const list = groups.get(key) ?? [];
        list.push(target);
        groups.set(key, list);
      }
      await Promise.all([...groups.values()].map(async list => {
        for (let index = 0; index < list.length; index += 1) {
          const target = list[index];
          if (disposed) return;
          if (index > 0) await sleep(STAGGER_MS);
          if (disposed) return;
          if (includeSession) {
            await callbacks.runSession(target.accountId, target.tabId);
          }
          if (forceQuota) {
            await callbacks.runQuota(target.accountId, target.tabId);
          }
          processed += 1;
        }
      }));
    } finally {
      running = false;
    }
    return processed;
  }

  function clearTimers(): void {
    if (quotaTimer !== null) { clearInterval(quotaTimer); quotaTimer = null; }
    if (keepAliveTimer !== null) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
  }

  function syncTimers(snapshot: WorkspaceSnapshot | null): void {
    if (disposed) return;
    const pollMinutes = snapshot?.settings.quotaPollMinutes ?? 0;
    const keepAliveHours = snapshot?.settings.sessionKeepAliveHours ?? 0;
    if (pollMinutes !== configuredPollMinutes) {
      if (quotaTimer !== null) { clearInterval(quotaTimer); quotaTimer = null; }
      configuredPollMinutes = pollMinutes;
      if (pollMinutes > 0) {
        quotaTimer = setInterval(() => { void executeTargets(false, true); }, pollMinutes * 60_000);
      }
    }
    if (keepAliveHours !== configuredKeepAliveHours) {
      if (keepAliveTimer !== null) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
      configuredKeepAliveHours = keepAliveHours;
      if (keepAliveHours === 6) {
        keepAliveTimer = setInterval(() => { void executeTargets(true, false); }, SIX_HOURS_MS);
      }
    }
  }

  return {
    update: syncTimers,
    runBatchNow(includeSession = true) {
      return executeTargets(includeSession, true);
    },
    dispose() {
      disposed = true;
      clearTimers();
    },
  };
}
