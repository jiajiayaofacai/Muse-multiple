import type { MergedPoolDto, WorkspaceSnapshot } from '../../contracts/workspace';

export interface MergedPoolCandidate {
  accountId: string;
  name: string;
  remainingPercent: number | null;
  reason: string;
}

export function isVideoCooling(snapshot: WorkspaceSnapshot, accountId: string): boolean {
  const runtime = snapshot.runtimes.find(rt => rt.accountId === accountId);
  return Boolean(runtime?.videoCooldown?.active);
}

export function pickBestPoolMember(
  pool: MergedPoolDto,
  snapshot: WorkspaceSnapshot,
): MergedPoolCandidate | null {
  const candidates: MergedPoolCandidate[] = [];
  for (const memberId of pool.memberIds) {
    const account = snapshot.accounts.find(a => a.id === memberId);
    if (!account) continue;
    const runtime = snapshot.runtimes.find(rt => rt.accountId === memberId);
    const session = runtime?.sessionStatus ?? 'unknown';
    if (session === 'reauthRequired' || session === 'error' || session === 'unavailable') {
      continue;
    }
    if (pool.strategy === 'videoReady' && runtime?.videoCooldown?.active) {
      continue;
    }
    const quota = runtime?.quota ?? account.lastQuotaSummary ?? null;
    if (quota?.state === 'depleted') {
      continue;
    }
    const remainingPercent = quota?.state === 'unlimited' ? 100 : (quota?.remainingPercent ?? null);
    candidates.push({
      accountId: account.id,
      name: account.name || account.accountIdentifier || account.id.slice(0, 8),
      remainingPercent,
      reason: pool.strategy === 'videoReady' ? '视频可用' : '额度优选',
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.remainingPercent ?? -1) - (a.remainingPercent ?? -1));
  return candidates[0];
}

export function formatMergedPoolBadge(pool: MergedPoolDto, snapshot: WorkspaceSnapshot): string {
  const best = pickBestPoolMember(pool, snapshot);
  const count = pool.memberIds.length;
  if (!best) return `${pool.name} ×${count} · 暂无可用`;
  const pct = best.remainingPercent === null ? '—' : `${best.remainingPercent}%`;
  return `${pool.name} ×${count} · ${pct}`;
}

export function pickBestVideoAccount(
  snapshot: WorkspaceSnapshot,
  excludeAccountId: string | null,
): MergedPoolCandidate | null {
  const virtualPool: MergedPoolDto = {
    id: '00000000-0000-4000-8000-000000000000',
    name: 'video',
    memberIds: snapshot.accounts
      .map(a => a.id)
      .filter(id => id !== excludeAccountId),
    strategy: 'videoReady',
  };
  return pickBestPoolMember(virtualPool, snapshot);
}

export function validateMergedPoolDraft(
  name: string,
  memberIds: string[],
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return '请填写联合工作组名称。';
  if (trimmed.length > 64) return '名称不能超过 64 个字符。';
  const unique = new Set(memberIds);
  if (unique.size < 2) return '请至少选择 2 个不同账号。';
  if (unique.size > 30) return '联合工作组最多支持 30 个账号。';
  return null;
}
