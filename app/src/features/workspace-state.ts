import type { AccountQuotaDto, DiagnosticDto, TabDto, WorkspaceSnapshot } from '../../contracts/workspace';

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
  if (quota.checkedAt == null || quota.checkedAt > now || now - quota.checkedAt > 5 * 60_000) return '已过期';
  if (quota.state === 'unlimited') return '无限';
  if (quota.state === 'depleted') return '0%';
  return quota.remainingPercent == null ? '未知' : `${quota.remainingPercent}%`;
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
export type QuotaRefreshTarget = { accountId: string; tabId: string };

export function quotaRefreshTargets(snapshot: WorkspaceSnapshot | null): QuotaRefreshTarget[] {
  if (!snapshot) return [];
  return snapshot.accounts.flatMap(account => {
    const runtime = snapshot.runtimes.find(item => item.accountId === account.id);
    const tab = snapshot.tabs.find(item => item.accountId === account.id && item.id === runtime?.activeTabId);
    if (!tab || !isReadyMuseTab(tab) || runtime?.quota?.state === 'checking') return [];
    return [{ accountId: account.id, tabId: tab.id }];
  });
}
