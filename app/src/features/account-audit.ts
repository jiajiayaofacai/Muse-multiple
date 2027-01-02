import type { ProxyEnvDiagnosticsDto, ProxyNodeResult, ProxyPoolSnapshot } from '../../contracts/feature-expansion';
import type { MemoryMetricsSnapshotDto, WorkspaceSnapshot } from '../../contracts/workspace';
import { accountLabel, videoCooldownActive, videoCooldownLabel } from './workspace-state';

export const HIGH_MEMORY_IDLE_MIB = 450;

export type AccountAuditSeverity = 'error' | 'warn' | 'info';
export type AccountAuditAction = 'open-account' | 'probe-account' | 'clear-cooldown' | 'sleep-account' | 'proxy-pools' | 'settings';

export interface AccountAuditItem {
  id: string;
  severity: AccountAuditSeverity;
  category: 'session' | 'profile' | 'cooldown' | 'page' | 'memory' | 'proxy-conflict' | 'proxy-route' | 'proxy-env';
  title: string;
  detail: string;
  accountId?: string;
  tabId?: string;
  action?: { kind: AccountAuditAction; label: string };
}

export interface AccountHealthAuditReport {
  checkedAt: number;
  summary: { total: number; errors: number; warnings: number; infos: number };
  items: AccountAuditItem[];
}

const SESSION_STALE_MS = 6 * 3_600_000;
const HIGH_LATENCY_MS = 1_500;

export function buildAccountHealthAudit(
  snapshot: WorkspaceSnapshot | null,
  proxySnapshot: ProxyPoolSnapshot | null = null,
  envDiag: ProxyEnvDiagnosticsDto | null = null,
  speedResults: readonly ProxyNodeResult[] = [],
  now = Date.now(),
  memoryMetrics: MemoryMetricsSnapshotDto | null = null,
): AccountHealthAuditReport {
  const items: AccountAuditItem[] = [];
  const accounts = snapshot?.accounts ?? [];
  const runtimes = snapshot?.runtimes ?? [];
  const tabs = snapshot?.tabs ?? [];
  const speedMap = new Map(speedResults.map(res => [res.nodeId, res]));

  const proxyUsage = new Map<string, string[]>();

  for (const account of accounts) {
    if (account.hibernated) continue;
    const runtime = runtimes.find(item => item.accountId === account.id);
    const label = accountLabel(account);
    const activeTab = tabs.find(t => t.accountId === account.id && t.id === runtime?.activeTabId);
    const readyMuseTab = activeTab && activeTab.loadState === 'ready' && activeTab.displayUrl.startsWith('https://muse.ai')
      ? activeTab
      : tabs.find(t => t.accountId === account.id && t.purpose === 'group' && t.loadState === 'ready' && t.displayUrl.startsWith('https://muse.ai'));

    if (runtime?.sessionStatus === 'reauthRequired') {
      items.push({
        id: `session-reauth-${account.id}`,
        severity: 'error',
        category: 'session',
        title: `${label}：需要重新登录`,
        detail: 'Muse 会话接口返回 401，请在该账号原标签手动完成重新登录。',
        accountId: account.id,
        action: { kind: 'open-account', label: '去重登' },
      });
    } else if (readyMuseTab && (runtime?.sessionStatus === 'unknown' || runtime?.sessionStatus === 'error' || runtime?.sessionStatus === 'unavailable')) {
      items.push({
        id: `session-check-${account.id}`,
        severity: 'warn',
        category: 'session',
        title: `${label}：会话尚未确认`,
        detail: '已打开 Muse 主站标签，建议立即执行一次完整探测核实会话与资料。',
        accountId: account.id,
        tabId: readyMuseTab.id,
        action: { kind: 'probe-account', label: '立即探测' },
      });
    } else if (readyMuseTab && runtime?.sessionCheckedAt != null && now - runtime.sessionCheckedAt > SESSION_STALE_MS) {
      items.push({
        id: `session-stale-${account.id}`,
        severity: 'warn',
        category: 'session',
        title: `${label}：会话超过 6 小时未复核`,
        detail: '建议执行一次探测或开启低频会话保活，避免长时间未检查。',
        accountId: account.id,
        tabId: readyMuseTab.id,
        action: { kind: 'probe-account', label: '立即探测' },
      });
    }

    if (runtime?.pageHealth === 'blocked' || runtime?.pageHealth === 'error') {
      items.push({
        id: `page-health-${account.id}`,
        severity: 'error',
        category: 'page',
        title: `${label}：${runtime.pageHealth === 'blocked' ? '页面被拦截' : '页面异常'}`,
        detail: runtime.healthMessage ?? '请打开该账号页面检查挑战、错误提示或网络状态。',
        accountId: account.id,
        action: { kind: 'open-account', label: '查看账号' },
      });
    }

    if (videoCooldownActive(runtime, now)) {
      items.push({
        id: `cooldown-${account.id}`,
        severity: 'warn',
        category: 'cooldown',
        title: `${label}：${videoCooldownLabel(runtime, now)}`,
        detail: '视频通道处于冷却期；如已确认配额恢复或已更换代理地区，可手动解除冷却。',
        accountId: account.id,
        action: { kind: 'clear-cooldown', label: '解除冷却' },
      });
    }

    if (readyMuseTab && (!runtime?.museProfile?.displayName || !runtime?.museProfile?.avatarDataUrl)) {
      items.push({
        id: `profile-missing-${account.id}`,
        severity: 'info',
        category: 'profile',
        title: `${label}：智能体资料不完整`,
        detail: '未同时读取到智能体名称与头像；不影响登录，可按需重新探测。',
        accountId: account.id,
        tabId: readyMuseTab.id,
        action: { kind: 'probe-account', label: '立即探测' },
      });
    }

    const route = proxySnapshot?.routes.find(item => item.accountId === account.id);
    if (route) {
      if (route.poolId) {
        const key = `${route.poolId}:${route.selectedNodeId ?? 'pool'}`;
        const list = proxyUsage.get(key) ?? [];
        list.push(label);
        proxyUsage.set(key, list);
      }
      if (route.state === 'unavailable' || route.state === 'unassigned') {
        items.push({
          id: `proxy-route-${account.id}`,
          severity: route.state === 'unavailable' ? 'error' : 'warn',
          category: 'proxy-route',
          title: `${label}：代理线路${route.state === 'unavailable' ? '不可用' : '尚未检查'}`,
          detail: route.safeMessage ?? '请前往代理池检查节点连通性（新网页会阻止直连）。',
          accountId: account.id,
          action: { kind: 'proxy-pools', label: '查看代理' },
        });
      }
      if (route.selectedNodeId) {
        const result = speedMap.get(route.selectedNodeId);
        if (result && !result.reachable) {
          const isAuth = result.stage === 'auth_required';
          items.push({
            id: `proxy-speed-fail-${account.id}`,
            severity: 'error',
            category: 'proxy-route',
            title: `${label}：${isAuth ? '代理需要认证 (407)' : '代理隧道探测失败'}`,
            detail: result.message,
            accountId: account.id,
            action: { kind: isAuth ? 'settings' : 'proxy-pools', label: isAuth ? '前往设置' : '查看代理' },
          });
        } else if (result && result.latencyMs != null && result.latencyMs > HIGH_LATENCY_MS) {
          items.push({
            id: `proxy-latency-${account.id}`,
            severity: 'warn',
            category: 'proxy-route',
            title: `${label}：代理隧道延迟偏高（${result.latencyMs}ms）`,
            detail: '隧道可达但握手较慢；不代表最终出口速度或 Muse 登录状态。',
            accountId: account.id,
            action: { kind: 'proxy-pools', label: '查看代理' },
          });
        }
      }
    }
  }

  for (const [key, labels] of proxyUsage.entries()) {
    if (labels.length >= 2) {
      items.push({
        id: `proxy-conflict-${key}`,
        severity: 'warn',
        category: 'proxy-conflict',
        title: `同代理线路共用提醒（${labels.length} 个账号）`,
        detail: `${labels.join('、')} 当前绑定同一线路；建议开启「同代理防限流串行」或分流至不同节点。`,
        action: { kind: 'proxy-pools', label: '查看代理' },
      });
    }
  }

  if (envDiag) {
    const conflictVars = envDiag.envProxyVars.filter(name => name !== 'NO_PROXY');
    if (conflictVars.length > 0) {
      items.push({
        id: 'proxy-env-conflict',
        severity: 'info',
        category: 'proxy-env',
        title: `检测到系统代理环境变量（${conflictVars.join('、')}）`,
        detail: '已仅读取变量名（不含值或凭据）。若同时使用 TUN 或全局代理，请核对是否与账号独立代理冲突。',
        action: { kind: 'settings', label: '前往设置' },
      });
    }
    if (envDiag.tunConflictHint) {
      items.push({
        id: 'proxy-tun-conflict',
        severity: 'warn',
        category: 'proxy-env',
        title: '检测到 TUN 虚拟网卡与端口代理可能冲突',
        detail: envDiag.tunConflictHint,
        action: { kind: 'settings', label: '前往设置' },
      });
    } else if (envDiag.wininetProxyEnabled) {
      items.push({
        id: 'proxy-wininet-enabled',
        severity: 'info',
        category: 'proxy-env',
        title: '检测到 Windows 系统代理已启用',
        detail: envDiag.wininetProxyRedacted
          ? `当前系统代理地址（已脱敏）：${envDiag.wininetProxyRedacted}。`
          : '已检测到系统代理处于开启状态（不含凭据）。',
        action: { kind: 'settings', label: '前往设置' },
      });
    }
    if (envDiag.httpPort80Nodes > 0) {
      items.push({
        id: 'proxy-http-80',
        severity: 'info',
        category: 'proxy-env',
        title: `存在 ${envDiag.httpPort80Nodes} 个 HTTP :80 代理配置`,
        detail: 'Windows WebView2 参数已显式保留 :80 端口；若出现异常仍请核对服务端是否支持 HTTP CONNECT。',
        action: { kind: 'proxy-pools', label: '查看代理' },
      });
    }
  }

  if (memoryMetrics?.available) {
    for (const metric of memoryMetrics.accounts) {
      if (metric.isActive) continue;
      const peakMiB = Math.max(metric.privateMiB, metric.workingSetMiB);
      if (peakMiB < HIGH_MEMORY_IDLE_MIB) continue;
      const account = accounts.find(a => a.id === metric.accountId);
      if (!account || account.hibernated) continue;
      items.push({
        id: `memory-high-${account.id}`,
        severity: 'warn',
        category: 'memory',
        title: `${accountLabel(account)}：空闲视图占用较高（${metric.privateMiB} MiB）`,
        detail: `工作集 ${metric.workingSetMiB} MiB（${metric.processCount} 个进程）。休眠仅释放网页进程资源，保留登录资料。`,
        accountId: account.id,
        action: { kind: 'sleep-account', label: '休眠释放' },
      });
    }
  }

  const errors = items.filter(item => item.severity === 'error').length;
  const warnings = items.filter(item => item.severity === 'warn').length;
  const infos = items.filter(item => item.severity === 'info').length;
  return {
    checkedAt: now,
    summary: { total: items.length, errors, warnings, infos },
    items,
  };
}
