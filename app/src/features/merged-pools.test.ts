import { describe, expect, it } from 'vitest';
import type { MergedPoolDto, WorkspaceSnapshot } from '../../contracts/workspace';
import {
  formatMergedPoolBadge,
  isVideoCooling,
  pickBestPoolMember,
  pickBestVideoAccount,
  validateMergedPoolDraft,
} from './merged-pools';

function makeSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    activeAccountId: 'a1',
    gateStatus: 'ok',
    diagnostics: [],
    tabs: [],
    settings: {
      closeBehavior: 'exit',
      theme: 'system',
      uiZoomPercent: 100,
      webZoomPercent: 100,
      autoSleepMinutes: 15,
      proxy: { enabled: false, scheme: 'http', host: '', port: 0 },
    },
    accounts: [
      { id: 'a1', name: '号A', note: '', lastUsedAt: 1 },
      { id: 'a2', name: '号B', note: '', lastUsedAt: 2 },
      { id: 'a3', name: '号C', note: '', lastUsedAt: 3 },
      { id: 'a4', name: '号D', note: '', lastUsedAt: 4 },
    ],
    runtimes: [
      {
        accountId: 'a1',
        lifecycle: 'active',
        sessionStatus: 'confirmed',
        activeTabId: null,
        protectionReasons: [],
        quota: { state: 'available', remainingPercent: 95, checkedAt: 1, safeMessage: null },
        videoCooldown: { active: true, until: 999999, reason: 'weekly', kind: 'weekly', count24h: 3 },
      },
      {
        accountId: 'a2',
        lifecycle: 'background',
        sessionStatus: 'confirmed',
        activeTabId: null,
        protectionReasons: [],
        quota: { state: 'available', remainingPercent: 80, checkedAt: 1, safeMessage: null },
      },
      {
        accountId: 'a3',
        lifecycle: 'unopened',
        sessionStatus: 'reauthRequired',
        activeTabId: null,
        protectionReasons: [],
        quota: { state: 'available', remainingPercent: 100, checkedAt: 1, safeMessage: null },
      },
      {
        accountId: 'a4',
        lifecycle: 'unopened',
        sessionStatus: 'unknown',
        activeTabId: null,
        protectionReasons: [],
        quota: { state: 'depleted', remainingPercent: 0, checkedAt: 1, safeMessage: null },
      },
    ],
  };
}

describe('merged-pools', () => {
  it('picks highest quota member and skips reauthRequired/depleted', () => {
    const snap = makeSnapshot();
    const pool: MergedPoolDto = {
      id: 'p1',
      name: '主力池',
      memberIds: ['a1', 'a2', 'a3', 'a4'],
      strategy: 'highestQuota',
    };
    const best = pickBestPoolMember(pool, snap);
    expect(best?.accountId).toBe('a1');
    expect(best?.remainingPercent).toBe(95);
    expect(formatMergedPoolBadge(pool, snap)).toBe('主力池 ×4 · 95%');
  });

  it('skips video-cooled account under videoReady strategy', () => {
    const snap = makeSnapshot();
    expect(isVideoCooling(snap, 'a1')).toBe(true);
    expect(isVideoCooling(snap, 'a2')).toBe(false);
    const bestVideo = pickBestVideoAccount(snap, 'a1');
    expect(bestVideo?.accountId).toBe('a2');
    expect(bestVideo?.remainingPercent).toBe(80);
  });

  it('returns null when no member is available and formats empty badge', () => {
    const snap = makeSnapshot();
    const pool: MergedPoolDto = {
      id: 'p2',
      name: '失效池',
      memberIds: ['a3', 'a4'],
      strategy: 'highestQuota',
    };
    expect(pickBestPoolMember(pool, snap)).toBeNull();
    expect(formatMergedPoolBadge(pool, snap)).toBe('失效池 ×2 · 暂无可用');
  });

  it('validates merged pool draft', () => {
    expect(validateMergedPoolDraft('', ['a1', 'a2'])).toBe('请填写联合工作组名称。');
    expect(validateMergedPoolDraft('a'.repeat(65), ['a1', 'a2'])).toBe('名称不能超过 64 个字符。');
    expect(validateMergedPoolDraft('池1', ['a1', 'a1'])).toBe('请至少选择 2 个不同账号。');
    expect(validateMergedPoolDraft('池1', ['a1', 'a2'])).toBeNull();
    const tooMany = Array.from({ length: 31 }, (_, i) => `id-${i}`);
    expect(validateMergedPoolDraft('池2', tooMany)).toBe('联合工作组最多支持 30 个账号。');
  });

  it('handles unlimited quota, missing accounts, and unknown quota summaries', () => {
    const snap = makeSnapshot();
    snap.runtimes[1].quota = { state: 'unlimited', remainingPercent: null, checkedAt: 1, safeMessage: null };
    const pool: MergedPoolDto = {
      id: 'p3',
      name: '无限池',
      memberIds: ['missing-id', 'a2'],
      strategy: 'videoReady',
    };
    const best = pickBestPoolMember(pool, snap);
    expect(best?.accountId).toBe('a2');
    expect(best?.remainingPercent).toBe(100);
    expect(best?.reason).toBe('视频可用');

    snap.runtimes[1].quota = null;
    snap.accounts[1].lastQuotaSummary = null;
    expect(formatMergedPoolBadge(pool, snap)).toBe('无限池 ×2 · —');
    expect(pickBestVideoAccount(snap, 'a2')?.accountId).not.toBe('a2');

    // Empty name fallback & missing runtime branch
    snap.accounts[1].name = '';
    snap.accounts[1].accountIdentifier = 'fallback@example.com';
    snap.runtimes = snap.runtimes.filter(rt => rt.accountId !== 'a2');
    const pool2: MergedPoolDto = {
      id: 'p4',
      name: '回退池',
      memberIds: ['a2', 'a4'],
      strategy: 'highestQuota',
    };
    expect(pickBestPoolMember(pool2, snap)?.name).toBe('fallback@example.com');
    // Empty name & no identifier fallback to id prefix
    snap.accounts[1].accountIdentifier = '';
    expect(pickBestPoolMember(pool2, snap)?.name).toBe('a2');
    // Cover highestQuota label & remainingPercent fallback sorting when both are null
    snap.runtimes.push({
      accountId: 'a2',
      lifecycle: 'unopened',
      sessionStatus: 'unknown',
      activeTabId: null,
      protectionReasons: [],
      quota: null,
    });
    expect(pickBestPoolMember(pool2, snap)?.reason).toBe('额度优选');
    // Cover sorting when both candidates have null remainingPercent
    snap.accounts.push({ id: 'a5', name: '号E', note: '', lastUsedAt: 5 });
    snap.runtimes.push({
      accountId: 'a5',
      lifecycle: 'unopened',
      sessionStatus: 'unknown',
      activeTabId: null,
      protectionReasons: [],
      quota: null,
    });
    const poolNullSort: MergedPoolDto = {
      id: 'p5',
      name: '空额池',
      memberIds: ['a2', 'a5'],
      strategy: 'highestQuota',
    };
    expect(pickBestPoolMember(poolNullSort, snap)).toBeTruthy();
  });
});
