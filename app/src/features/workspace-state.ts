import type { AccountDto, AccountQuotaDto, DiagnosticDto, RuntimeDto, TabDto, WorkspaceSnapshot } from '../../contracts/workspace';

type InputResult = { ok: true; value: string } | { ok: false; message: string };

export function accountName(input: string): InputResult {
  const value = input.trim();
  return value ? { ok: true, value } : { ok: false, message: '请填写账号名称，不能只输入空格。' };
}
export type AccountMetadataResult = { ok: true; name: string; note: string } | { ok: false; message: string };

export function accountMetadata(nameInput: string, noteInput: string): AccountMetadataResult {
  const name = nameInput.trim();
  const note = noteInput.trim();
  if (Array.from(name).length > 80 || /[\u0000-\u001f\u007f]/.test(name)) {
    return { ok: false, message: '账号名称最多 80 个字符，且不能包含控制字符。' };
  }
  if (Array.from(note).length > 2000) return { ok: false, message: '备注最多 2000 个字符。' };
  return { ok: true, name, note };
}

export interface AccountPresentation {
  name: string;
  accountIdentifier?: string;
  avatarDataUrl?: string | null;
}

const obviousEmail = /^[A-Z0-9._%+'-]+@(?:[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?\.)+[A-Z]{2,}$/i;
const boundedPngDataUrl = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

export function displayAccountIdentifier(account: AccountPresentation): string {
  if (account.accountIdentifier !== undefined) return account.accountIdentifier.trim();
  const name = account.name.trim();
  return obviousEmail.test(name) ? name : '';
}

export function accountLabel(account: AccountPresentation): string {
  const identifier = displayAccountIdentifier(account);
  const name = account.name.trim();
  return name && name !== identifier ? `${name}${identifier ? `（${identifier}）` : ''}` : identifier || name || '未填写账号';
}

export function isBoundedPngDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 10000 && boundedPngDataUrl.test(value);
}

export function accountAvatarDataUrl(account: AccountPresentation, runtimeAvatar?: string | null): string | null {
  if (isBoundedPngDataUrl(account.avatarDataUrl)) return account.avatarDataUrl;
  return isBoundedPngDataUrl(runtimeAvatar) ? runtimeAvatar : null;
}

export function accountIdentifierInput(input: string): InputResult {
  const value = input.trim();
  if (!value) return { ok: false, message: '请填写账号，不能只输入空格。' };
  if (Array.from(value).length > 254 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    return { ok: false, message: '账号最多 254 个字符，且不能包含控制字符。' };
  }
  return { ok: true, value };
}

export function accountProbeMessage(snapshot: WorkspaceSnapshot | null, accountId: string): string | null {
  const account = snapshot?.accounts.find(item => item.id === accountId);
  if (!account) return null;
  const runtime = snapshot?.runtimes.find(item => item.accountId === accountId);
  const label = `账号「${accountLabel(account)}」`;
  if (!runtime) return `${label}：暂不能确认登录状态；请打开此账号已就绪的 Muse 主站页面后重试。`;
  // Session, profile and quota are independent results; each line reports only its own outcome.
  const session = runtime.sessionStatus === 'reauthRequired' ? '未登录或会话已失效，请在此账号的 Muse 页重新登录。'
    : runtime.sessionStatus === 'checking' || runtime.sessionStatus === 'authenticating' ? '正在检查登录状态。'
    : runtime.sessionStatus === 'confirmed' ? 'Muse /api/session 报告会话有效。'
    : `暂不能确认登录状态，请检查此账号的 Muse 页后重试。${runtime.probeMessage ?? ''}`;
  const profile = runtime.profileStatus === 'checking' ? '正在读取当前智能体资料。' : runtime.profileMessage ?? '尚未读取。';
  const quota = `${quotaBalance(runtime.quota)}。${runtime.quota?.safeMessage ?? ''}`;
  return `${label} 会话：${session} 资料：${profile} 额度：${quota}`;
}

export function navigationUrl(input: string): InputResult {
  const value = input.trim();
  if (!/^https?:\/\//i.test(value)) return { ok: false, message: '请输入完整的 http:// 或 https:// 网页地址。' };
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      return { ok: false, message: '仅支持不含用户名和密码的 http:// 或 https:// 网页地址。' };
    }
    return { ok: true, value: url.href };
  } catch {
    return { ok: false, message: '请输入完整的 http:// 或 https:// 网页地址。' };
  }
}

export function acceptSnapshot(current: WorkspaceSnapshot | null, incoming: WorkspaceSnapshot): WorkspaceSnapshot {
  return !current || incoming.revision > current.revision ? incoming : current;
}

export function accountNewWindowDiagnostic(snapshot: WorkspaceSnapshot | null, accountId: string | null): DiagnosticDto | null {
  if (!snapshot || !accountId || !snapshot.accounts.some(account => account.id === accountId)) return null;
  // Diagnostics outlive source tabs; their accountId is the only ownership signal.
  return snapshot.diagnostics.reduce<DiagnosticDto | null>((latest, item) =>
    item.accountId === accountId && (item.code === 'new_window_blocked' || item.code === 'new_window_failed') && (!latest || item.id > latest.id)
      ? item : latest, null);
}

export function workspaceCounts(snapshot: WorkspaceSnapshot | null) {
  if (!snapshot) return null;
  return {
    accounts: snapshot.accounts.length,
    resident: snapshot.runtimes.filter(runtime => runtime.lifecycle === 'active' || runtime.lifecycle === 'background').length,
    sleeping: snapshot.runtimes.filter(runtime => runtime.lifecycle === 'sleeping').length,
    tabs: snapshot.tabs.length,
  };
}

export const lifecycleLabels = { unopened: '未打开', active: '活跃', background: '后台', sleeping: '休眠' };
export const sessionLabels = { unknown: '登录状态未检查', authenticating: '认证进行中', checking: '正在检查', confirmed: 'API 报告会话有效', reauthRequired: 'Muse 会话 API 返回 401', unavailable: '会话/工作区暂不可用，不代表登录失效', error: '检查失败，不代表登录失效' };

export function quotaBalance(quota: AccountQuotaDto | null | undefined, now = Date.now()): string {
  if (!quota) return '尚未查询';
  if (quota.state === 'checking') return '查询中';
  if (quota.stale) return '已过期';
  if (quota.checkedAt == null || quota.checkedAt > now || now - quota.checkedAt > 5 * 60_000) return '已过期';
  if (quota.state === 'unlimited') return '无限';
  if (quota.state === 'depleted') return '0%';
  if (quota.remainingPercent == null) {
    if (quota.quotaTier === 'low') return '低余量';
    if (quota.quotaTier === 'normal') return '正常';
    return '未知';
  }
  return `${quota.remainingPercent}%`;
}

export type AccountPresenceKind = 'active' | 'ready' | 'checking' | 'warning' | 'reauth' | 'hibernated';

export function videoCooldownActive(runtime: RuntimeDto | null | undefined, now = Date.now()): boolean {
  const vc = runtime?.videoCooldown;
  return Boolean(vc?.active && (vc.until == null || vc.until > now));
}

export function videoCooldownLabel(runtime: RuntimeDto | null | undefined, now = Date.now()): string {
  if (!videoCooldownActive(runtime, now)) return '';
  const vc = runtime!.videoCooldown!;
  const kindLabel = vc.kind === 'weekly' ? '周限冷却' : vc.kind === 'region' ? '地区冷却' : '24h 冷却';
  if (vc.until == null) return kindLabel;
  const mins = Math.max(1, Math.ceil((vc.until - now) / 60_000));
  if (mins >= 1440) return `${kindLabel} ${Math.ceil(mins / 1440)}天`;
  if (mins >= 60) return `${kindLabel} ${Math.ceil(mins / 60)}时`;
  return `${kindLabel} ${mins}分`;
}

export function accountPresence(
  account: AccountDto,
  runtime: RuntimeDto | undefined,
  activeAccountId: string | null,
  now = Date.now(),
): { kind: AccountPresenceKind; label: string } {
  if (account.hibernated) return { kind: 'hibernated', label: '已休眠' };
  if (runtime?.sessionStatus === 'reauthRequired') return { kind: 'reauth', label: '需重新登录' };
  if (runtime?.sessionStatus === 'checking' || runtime?.profileStatus === 'checking' || runtime?.quota?.state === 'checking') {
    return { kind: 'checking', label: '巡检中' };
  }
  if (runtime?.pageHealth === 'blocked' || runtime?.pageHealth === 'error' || videoCooldownActive(runtime, now)) {
    const label = runtime?.pageHealth === 'blocked' ? '页面被拦截' : runtime?.pageHealth === 'error' ? '页面异常' : videoCooldownLabel(runtime, now);
    return { kind: 'warning', label };
  }
  if (activeAccountId === account.id && runtime?.lifecycle === 'active') return { kind: 'active', label: '当前活跃' };
  if (runtime?.sessionStatus === 'confirmed' || runtime?.lifecycle === 'background') return { kind: 'ready', label: '已就绪' };
  return { kind: 'hibernated', label: '未打开' };
}

export interface QuotaCardSummary {
  primary: string;
  secondary: string;
  tier: string;
  stale: boolean;
  remainingPercent: number | null;
  extraLabel: string | null;
  extraRemainingPercent: number | null;
  weeklyReset: string | null;
  planLabel: string | null;
}

export function quotaCardSummary(quota: AccountQuotaDto | null | undefined, now = Date.now()): QuotaCardSummary {
  if (!quota) {
    return { primary: '尚未查询', secondary: '', tier: 'unknown', stale: false, remainingPercent: null, extraLabel: null, extraRemainingPercent: null, weeklyReset: null, planLabel: null };
  }
  const stale = Boolean(quota.stale || quota.checkedAt == null || quota.checkedAt > now || now - quota.checkedAt > 5 * 60_000);
  const primary = quota.state === 'checking' ? '查询中'
    : quota.state === 'unlimited' ? '无限'
    : quota.state === 'depleted' ? '0%'
    : quota.remainingPercent != null ? `${quota.remainingPercent}%`
    : quota.quotaTier === 'low' ? '低余量'
    : quota.quotaTier === 'normal' ? '正常'
    : '未知';
  const secondaryParts: string[] = [];
  if (quota.extraLabel) secondaryParts.push(quota.extraStale && !stale ? `${quota.extraLabel}(缓存)` : quota.extraLabel);
  if (stale && quota.state !== 'checking') secondaryParts.push('缓存');
  return {
    primary,
    secondary: secondaryParts.join(' '),
    tier: quota.quotaTier ?? 'unknown',
    stale,
    remainingPercent: quota.remainingPercent,
    extraLabel: quota.extraLabel ?? null,
    extraRemainingPercent: quota.extraRemainingPercent ?? null,
    weeklyReset: quota.weeklyReset ?? null,
    planLabel: quota.planLabel ?? null,
  };
}

export function formatQuotaDisplay(quota: AccountQuotaDto | null | undefined, now = Date.now()): string {
  const balance = quotaBalance(quota, now);
  if (/^(?:\d+%|无限|低余量|正常)$/.test(balance) && quota?.extraLabel) {
    return `${balance} ${quota.extraLabel}${quota.extraStale ? '(缓存)' : ''}`;
  }
  return balance;
}

export interface QuotaRingSpec {
  percent: number | null;
  tone: 'high' | 'mid' | 'low' | 'unlimited' | 'unknown';
  label: string;
}

export function quotaRingSpec(quota: AccountQuotaDto | null | undefined, now = Date.now()): QuotaRingSpec {
  const label = quotaBalance(quota, now);
  if (!quota || quota.state === 'checking' || quota.stale || quota.checkedAt == null || quota.checkedAt > now || now - quota.checkedAt > 5 * 60_000) {
    return { percent: null, tone: 'unknown', label };
  }
  if (quota.state === 'unlimited') return { percent: 100, tone: 'unlimited', label };
  if (quota.state === 'depleted') return { percent: 0, tone: 'low', label };
  if (quota.remainingPercent == null) {
    if (quota.quotaTier === 'low') return { percent: 15, tone: 'low', label };
    if (quota.quotaTier === 'normal') return { percent: 70, tone: 'high', label };
    return { percent: null, tone: 'unknown', label };
  }
  const percent = Math.max(0, Math.min(100, Math.round(quota.remainingPercent)));
  const tone = percent >= 50 ? 'high' : percent >= 20 ? 'mid' : 'low';
  return { percent, tone, label };
}

export function videoReadyAccounts(snapshot: WorkspaceSnapshot | null, now = Date.now()): AccountDto[] {
  if (!snapshot) return [];
  return snapshot.accounts.filter(account => {
    if (account.hibernated) return false;
    const runtime = snapshot.runtimes.find(item => item.accountId === account.id);
    if (!runtime) return true;
    if (runtime.sessionStatus === 'reauthRequired') return false;
    return !videoCooldownActive(runtime, now);
  });
}

export function poolQuotaSummary(snapshot: WorkspaceSnapshot | null, now = Date.now()): { total: number; ready: number; cooling: number; hibernated: number; avgRemaining: number | null } {
  if (!snapshot) return { total: 0, ready: 0, cooling: 0, hibernated: 0, avgRemaining: null };
  let cooling = 0;
  let hibernated = 0;
  let sum = 0;
  let count = 0;
  for (const account of snapshot.accounts) {
    if (account.hibernated) { hibernated += 1; continue; }
    const runtime = snapshot.runtimes.find(item => item.accountId === account.id);
    if (videoCooldownActive(runtime, now)) cooling += 1;
    const q = runtime?.quota;
    if (q && !q.stale && (q.state === 'available' || q.state === 'depleted') && q.remainingPercent != null) {
      sum += q.remainingPercent;
      count += 1;
    }
  }
  const ready = videoReadyAccounts(snapshot, now).length;
  return { total: snapshot.accounts.length, ready, cooling, hibernated, avgRemaining: count ? Math.round(sum / count) : null };
}

export function isMuseTab(tab: TabDto | null | undefined): boolean {
  if (!tab) return false;
  try {
    const url = new URL(tab.displayUrl);
    return url.protocol === 'https:' && url.origin === 'https://muse.ai' && !url.username && !url.password;
  } catch { return false; }
}

export function isReadyMuseTab(tab: TabDto | null | undefined): boolean {
  return tab?.loadState === 'ready' && isMuseTab(tab);
}

export const SLOW_LOAD_WARN_MS = 15_000;
export const SLOW_LOAD_STALLED_MS = 45_000;

export interface SlowLoadBannerState {
  stage: 'slow' | 'stalled';
  elapsedSec: number;
  message: string;
  showActions: boolean;
  diagnosticStage: 'proxy' | 'page' | 'session' | 'ready' | 'error';
  errorCode?: string | null;
}

export function slowLoadBannerState(
  tab: TabDto | null | undefined,
  nowMs = Date.now(),
): SlowLoadBannerState | null {
  if (!tab || tab.loadState !== 'loading' || typeof tab.loadStartedAt !== 'number' || !Number.isFinite(tab.loadStartedAt)) {
    return null;
  }
  const elapsedMs = Math.max(0, nowMs - tab.loadStartedAt);
  if (elapsedMs < SLOW_LOAD_WARN_MS) return null;
  const elapsedSec = Math.floor(elapsedMs / 1000);
  const diagnosticStage = tab.loadStage ?? 'page';
  if (elapsedMs >= SLOW_LOAD_STALLED_MS) {
    return {
      stage: 'stalled',
      elapsedSec,
      message: `页面冷加载耗时较长（已等待 ${elapsedSec}s），可能受网络或代理影响，不代表账号掉线。`,
      showActions: true,
      diagnosticStage,
      errorCode: tab.loadErrorCode ?? null,
    };
  }
  return {
    stage: 'slow',
    elapsedSec,
    message: `页面仍在冷加载（已等待 ${elapsedSec}s），可能受网络或代理影响，不代表账号掉线。`,
    showActions: false,
    diagnosticStage,
    errorCode: tab.loadErrorCode ?? null,
  };
}

export function pickBestAvailableAccount(
  snapshot: WorkspaceSnapshot | null,
  currentAccountId: string | null | undefined,
  options: { preferVideo?: boolean; nowMs?: number } = {},
): AccountDto | null {
  if (!snapshot) return null;
  const nowMs = options.nowMs ?? Date.now();
  const current = currentAccountId
    ? snapshot.accounts.find(acc => acc.id === currentAccountId) ?? null
    : null;
  const currentGroup = current?.groupName?.trim() || '';

  const candidates = snapshot.accounts
    .filter(acc => {
      if (acc.id === currentAccountId || acc.hibernated) return false;
      const rt = snapshot.runtimes.find(item => item.accountId === acc.id);
      if (rt?.sessionStatus === 'reauthRequired') return false;
      if (options.preferVideo && videoCooldownActive(rt, nowMs)) return false;
      if (rt?.quota?.quotaTier === 'depleted') return false;
      return true;
    })
    .map(acc => {
      const rt = snapshot.runtimes.find(item => item.accountId === acc.id);
      const q = rt?.quota;
      const sameGroup = Boolean(currentGroup && (acc.groupName?.trim() || '') === currentGroup);
      const score = q?.state === 'unlimited'
        ? 1000
        : q?.remainingPercent != null
          ? q.remainingPercent + (q.extraState === 'available' || (q.extraBalance ?? 0) > 0 ? 50 : 0)
          : q?.extraState === 'available' || (q?.extraBalance ?? 0) > 0
            ? 25
            : 10;
      return { acc, sameGroup, score };
    })
    .sort((a, b) => {
      if (a.sameGroup !== b.sameGroup) return a.sameGroup ? -1 : 1;
      return b.score - a.score;
    });

  return candidates[0]?.acc ?? null;
}
export type QuotaRefreshTarget = { accountId: string; tabId: string };

export function quotaRefreshTargets(snapshot: WorkspaceSnapshot | null): QuotaRefreshTarget[] {
  if (!snapshot) return [];
  return snapshot.accounts.flatMap(account => {
    if (account.hibernated) return [];
    const runtime = snapshot.runtimes.find(item => item.accountId === account.id);
    const activeTab = snapshot.tabs.find(item => item.accountId === account.id && item.id === runtime?.activeTabId);
    const tab = activeTab && isReadyMuseTab(activeTab)
      ? activeTab
      : snapshot.tabs.find(item => item.accountId === account.id && item.purpose === 'group' && isReadyMuseTab(item));
    if (!tab || !isReadyMuseTab(tab) || runtime?.quota?.state === 'checking') return [];
    return [{ accountId: account.id, tabId: tab.id }];
  });
}
