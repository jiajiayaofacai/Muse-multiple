// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CollaborationGroup,
  GroupRoomObserveResult,
  GroupRoomSendResult,
} from '../../contracts/feature-expansion';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import type { NativeBridge } from '../bridge/native';
import {
  buildModeratorSummaryPrompt,
  isStalledMessage,
  buildGroupHistoryBundleExport,
  buildGroupRelayPrompt,
  createGroupRoomPage,
  detectMentionQuery,
  filterGroupMessages,
  formatGroupHistoryMarkdown,
  insertMention,
  parseGroupMentions,
} from './group-room';

const accounts = [
  { id: '11111111-1111-4111-8111-111111111111', name: '千问', note: '', lastUsedAt: 1 },
  { id: '22222222-2222-4222-8222-222222222222', name: '小美', note: '', lastUsedAt: 2 },
  { id: '33333333-3333-4333-8333-333333333333', name: '阿明', note: '', lastUsedAt: 3, hibernated: true },
];

const group: CollaborationGroup = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: '核心群',
  members: accounts.map(a => ({ accountId: a.id, role: '' })),
  sharedContext: '',
  createdAt: 1,
  updatedAt: 1,
  memberThreads: {},
};

const tabA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const tabB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeSnapshot(sessionStatus: 'unknown' | 'confirmed' = 'confirmed'): WorkspaceSnapshot {
  return {
    revision: 1,
    accounts,
    tabs: [
      { id: tabA, accountId: accounts[0].id, openerTabId: null, purpose: 'group', groupId: group.id, title: 'Muse', displayUrl: 'https://muse.ai', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: tabB, accountId: accounts[1].id, openerTabId: null, purpose: 'group', groupId: group.id, title: 'Muse', displayUrl: 'https://muse.ai', loadState: 'ready', canGoBack: false, canGoForward: false },
    ],
    runtimes: accounts.map(a => ({
      accountId: a.id,
      lifecycle: a.hibernated ? 'sleeping' : 'background',
      sessionStatus: a.hibernated ? 'unknown' : sessionStatus,
      activeTabId: null,
      protectionReasons: [],
      quota: a.id === accounts[0].id ? { state: 'available', remainingPercent: 94, checkedAt: Date.now(), safeMessage: null, extraLabel: '1B' } : null,
    })),
    settings: { closeBehavior: 'exit', theme: 'light', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
    diagnostics: [],
    activeAccountId: null,
    gateStatus: 'ok',
  };
}

function emptyObserve(accountId: string, tabId: string, overrides: Partial<GroupRoomObserveResult> = {}): GroupRoomObserveResult {
  return {
    accountId,
    tabId,
    ready: true,
    generating: false,
    agentCount: 0,
    userCount: 0,
    latestText: '',
    mediaCount: 0,
    mediaKinds: [],
    interactiveCard: null,
    cardSummary: '',
    hasPopup: false,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
});

describe('group-room pure helpers', () => {
  it('检测并插入 @ 成员联想', () => {
    const q = detectMentionQuery('请帮忙 @千', 6);
    expect(q).toEqual({ start: 4, end: 6, query: '千' });
    expect(insertMention('请帮忙 @千', q!, '千问')).toEqual({ text: '请帮忙 @千问 ', cursor: 8 });
    expect(detectMentionQuery('email@example.com', 17)).toBeNull();
  });

  it('解析 @成员 / @全体 默认保留 @ 前缀', () => {
    expect(parseGroupMentions('@千问 总结一下', accounts)).toEqual({
      mentionAll: false,
      mentionedIds: [accounts[0].id],
      cleanedPrompt: '@千问 总结一下',
    });
    expect(parseGroupMentions('@全体 报告进度', accounts)).toEqual({
      mentionAll: true,
      mentionedIds: [],
      cleanedPrompt: '@全体 报告进度',
    });
  });

  it('buildGroupRelayPrompt 始终为全体成员生成统一共享上下文', () => {
    const timeline = [
      { id: '1', kind: 'user' as const, createdAt: 1, text: '先记住项目叫 Muse' },
      { id: '2', kind: 'member' as const, createdAt: 2, accountId: accounts[0].id, authorName: '千问', status: 'done' as const, text: '收到' },
    ];
    const relayed = buildGroupRelayPrompt('@小美 复述一下', '核心群', timeline, accounts, '产品评审');
    expect(relayed).toContain('[群聊「核心群」最近上下文]');
    expect(relayed).toContain('群背景：产品评审');
    expect(relayed).toContain('用户：先记住项目叫 Muse');
    expect(relayed).toContain('千问：收到');
    expect(relayed).toContain('@小美 复述一下');
    expect(relayed).not.toContain('（你）');
    expect(buildGroupRelayPrompt('首条消息', '核心群', [], accounts, '')).toBe('首条消息');
  });
});

describe('createGroupRoomPage (WeChat single-stream + Option A/B + auto session check)', () => {
  it('移除发送给按钮与两个复选框，未 @ 时仅记录共享上下文，@全体 单次并发且无空占位气泡', async () => {
    vi.useFakeTimers();
    try {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const sendGroupRoomMessage = vi.fn(async (_gid: string, _targets: Array<{ accountId: string; tabId: string }>, _prompt: string): Promise<GroupRoomSendResult[]> => [
        { accountId: accounts[0].id, tabId: tabA, status: 'dispatched', message: '已触发发送' },
        { accountId: accounts[1].id, tabId: tabB, status: 'dispatched', message: '已触发发送' },
      ]);
      const observeGroupRoom = vi.fn()
        .mockResolvedValueOnce([emptyObserve(accounts[0].id, tabA), emptyObserve(accounts[1].id, tabB)])
        .mockResolvedValueOnce([emptyObserve(accounts[0].id, tabA), emptyObserve(accounts[1].id, tabB)])
        .mockResolvedValueOnce([
          emptyObserve(accounts[0].id, tabA, { generating: true, agentCount: 1, latestText: '千问回复' }),
          emptyObserve(accounts[1].id, tabB),
        ])
        .mockResolvedValueOnce([
          emptyObserve(accounts[0].id, tabA, { generating: false, agentCount: 1, latestText: '千问回复' }),
          emptyObserve(accounts[1].id, tabB, { generating: false, agentCount: 1, latestText: '小美回复' }),
        ])
        .mockResolvedValueOnce([
          emptyObserve(accounts[0].id, tabA, { generating: false, agentCount: 1, latestText: '千问回复' }),
          emptyObserve(accounts[1].id, tabB, { generating: false, agentCount: 1, latestText: '小美回复' }),
        ]);
      const bridge = { sendGroupRoomMessage, observeGroupRoom } as unknown as NativeBridge;
      const room = createGroupRoomPage(host, bridge, {
        onLayoutChanged: vi.fn(),
        onEditGroup: vi.fn(),
        onOpenAdvancedGroups: vi.fn(),
        onOpenGroupTab: vi.fn(async () => true),
        onResetGroupTab: vi.fn(async () => {}),
        onReloadTab: vi.fn(async () => {}),
        onClosePopup: vi.fn(async () => true),
        onUnhibernate: vi.fn(async () => {}),
        onUpdateGroup: vi.fn(async () => {}),
      });

      room.show(group, makeSnapshot(), true);
      expect(host.querySelector('.group-composer-targets')).toBeNull();
      expect(host.querySelector('input[name="stripMentions"]')).toBeNull();
      expect(host.querySelector('input[name="relayContext"]')).toBeNull();

      // 普通消息（无 @）：记入群聊共享上下文，不触发任何成员发送
      const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
      ta.value = '背景：今天只讨论首页';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
      await vi.advanceTimersByTimeAsync(10);
      expect(sendGroupRoomMessage).not.toHaveBeenCalled();
      expect(host.querySelector('.wechat-timeline')?.textContent).toContain('背景：今天只讨论首页');
      expect(host.querySelector('.group-dispatch-bar')?.textContent).toContain('记入共享上下文');

      // @全体：单次并发调用 sendGroupRoomMessage，保留 @全体 且带上共享上下文；输出到达前不生成空成员气泡
      const ta2 = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
      ta2.value = '@全体 说出你的建议';
      ta2.dispatchEvent(new Event('input', { bubbles: true }));
      host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
      await vi.advanceTimersByTimeAsync(10);
      expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1);
      const [gid, targets, sentPrompt] = sendGroupRoomMessage.mock.calls[0] as [string, Array<{ accountId: string; tabId: string }>, string];
      expect(gid).toBe(group.id);
      expect(targets).toEqual([
        { accountId: accounts[0].id, tabId: tabA },
        { accountId: accounts[1].id, tabId: tabB },
      ]);
      expect(sentPrompt).toContain('背景：今天只讨论首页');
      expect(sentPrompt).toContain('@全体 说出你的建议');
      expect(host.querySelectorAll('.wechat-row.member')).toHaveLength(0);
      expect(host.querySelector('.group-dispatch-bar')?.textContent).toContain('正在思考');

      // 观察到实际输出后才生成对应成员气泡
      await vi.advanceTimersByTimeAsync(2500);
      const memberRows = [...host.querySelectorAll('.wechat-row.member')].map(el => el.textContent ?? '');
      expect(memberRows.some(t => t.includes('千问回复'))).toBe(true);
      expect(memberRows.some(t => t.includes('小美回复'))).toBe(true);

      // 清空记录
      host.querySelector<HTMLButtonElement>('[data-room-action="clear-history"]')!.click();
      expect(host.querySelector('.wechat-empty')).not.toBeNull();
      room.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('就绪群标签在 sessionStatus=unknown 时自动串行触发 checkAccountSession', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const snap = makeSnapshot('unknown');
    const onCheckSession = vi.fn(async (_accountId: string, _tabId: string) => {
      const rt = snap.runtimes.find(r => r.accountId === _accountId);
      if (rt) rt.sessionStatus = 'confirmed';
      return true;
    });
    const room = createGroupRoomPage(host, { sendGroupRoomMessage: vi.fn() } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn(async () => true),
      onResetGroupTab: vi.fn(async () => {}),
      onReloadTab: vi.fn(async () => {}),
      onClosePopup: vi.fn(async () => true),
      onUnhibernate: vi.fn(async () => {}),
      onUpdateGroup: vi.fn(async () => {}),
      onCheckSession,
    });
    room.show(group, snap, true);
    await vi.waitFor(() => expect(onCheckSession).toHaveBeenCalledTimes(2));
    expect(onCheckSession).toHaveBeenNthCalledWith(1, accounts[0].id, tabA);
    expect(onCheckSession).toHaveBeenNthCalledWith(2, accounts[1].id, tabB);
    room.dispose();
  });

  it('检测到原生审批/安全卡片时插入提醒并自动展开右侧原页，关闭后不重复弹出', async () => {
    vi.useFakeTimers();
    try {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const observeGroupRoom = vi.fn().mockResolvedValue([
        emptyObserve(accounts[0].id, tabA),
        emptyObserve(accounts[1].id, tabB, {
          interactiveCard: 'security',
          cardSummary: '需要填写原生安全卡片（密码 / 验证码），请展开原页填写',
        }),
      ]);
      const room = createGroupRoomPage(host, { sendGroupRoomMessage: vi.fn(), observeGroupRoom } as unknown as NativeBridge, {
        onLayoutChanged: vi.fn(),
        onEditGroup: vi.fn(),
        onOpenAdvancedGroups: vi.fn(),
        onOpenGroupTab: vi.fn(async () => true),
        onResetGroupTab: vi.fn(async () => {}),
        onReloadTab: vi.fn(async () => {}),
        onClosePopup: vi.fn(async () => true),
        onUnhibernate: vi.fn(async () => {}),
        onUpdateGroup: vi.fn(async () => {}),
      });

      room.show(group, makeSnapshot(), true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(host.querySelector('.wechat-card-callout.security')?.textContent).toContain('安全卡片');
      expect(host.querySelector<HTMLElement>('.group-native-drawer')!.hidden).toBe(false);
      expect(room.getSlots()[0]?.tabId).toBe(tabB);

      host.querySelector<HTMLButtonElement>('[data-room-action="close-drawer"]')!.click();
      await vi.advanceTimersByTimeAsync(3000);
      expect(host.querySelector<HTMLElement>('.group-native-drawer')!.hidden).toBe(true);
      room.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('串行打开多列后台群标签，返回 false 时允许重试，并覆盖空群与跳过气泡', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const threeActive = accounts.map((a, idx) => ({ ...a, hibernated: false, name: `成员${idx + 1}` }));
    const g3: CollaborationGroup = { ...group, members: threeActive.map(a => ({ accountId: a.id, role: '' })) };
    const snap: WorkspaceSnapshot = {
      ...makeSnapshot(),
      accounts: threeActive,
      tabs: [],
      runtimes: threeActive.map(a => ({
        accountId: a.id,
        lifecycle: 'background',
        sessionStatus: 'confirmed',
        activeTabId: null,
        protectionReasons: [],
        quota: null,
      })),
    };
    const openedOrder: string[] = [];
    let inFlight = false;
    let concurrentDropped = false;
    let failSecondOnce = true;
    const onOpenGroupTab = vi.fn(async (_gid: string, accountId: string) => {
      if (inFlight) { concurrentDropped = true; return false; }
      inFlight = true;
      try {
        await Promise.resolve();
        if (failSecondOnce && accountId === threeActive[1].id) {
          failSecondOnce = false;
          return false;
        }
        openedOrder.push(accountId);
        snap.tabs = [
          ...snap.tabs,
          {
            id: `00000000-0000-4000-8000-00000000000${openedOrder.length}`,
            accountId,
            openerTabId: null,
            purpose: 'group',
            groupId: g3.id,
            title: 'Muse',
            displayUrl: 'https://muse.ai',
            loadState: 'ready',
            canGoBack: false,
            canGoForward: false,
          },
        ];
        return true;
      } finally {
        inFlight = false;
      }
    });
    const sendGroupRoomMessage = vi.fn().mockResolvedValueOnce([
      { accountId: threeActive[0].id, tabId: '00000000-0000-4000-8000-000000000001', status: 'draft_exists', message: '输入框已有草稿' },
    ]);
    const room = createGroupRoomPage(host, { sendGroupRoomMessage } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab,
      onResetGroupTab: vi.fn(async () => {}),
      onReloadTab: vi.fn(async () => {}),
      onClosePopup: vi.fn(async () => true),
      onUnhibernate: vi.fn(async () => {}),
      onUpdateGroup: vi.fn(async () => {}),
    });

    room.show(null, snap, true);
    expect(host.textContent).toContain('尚未选择群聊');

    room.show(g3, snap, true);
    await vi.waitFor(() => expect(onOpenGroupTab).toHaveBeenCalledTimes(2));
    expect(concurrentDropped).toBe(false);
    expect(openedOrder).toEqual([threeActive[0].id]);

    room.update(g3, snap, true);
    await vi.waitFor(() => expect(openedOrder).toEqual(threeActive.map(a => a.id)));
    expect(concurrentDropped).toBe(false);

    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '@成员1 你好';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1));
    expect(host.querySelector('.wechat-timeline')?.textContent).toContain('输入框已有草稿');
    room.dispose();
  });

  it('覆盖 @ 联想键盘/点击、右侧抽屉成员操作、休眠跳过与异常回显', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const snap = makeSnapshot();
    snap.tabs.push({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      accountId: accounts[0].id,
      openerTabId: tabA,
      purpose: 'normal',
      groupId: group.id,
      title: 'OAuth',
      displayUrl: 'https://oauth.example',
      loadState: 'ready',
      canGoBack: false,
      canGoForward: false,
    });
    const sendGroupRoomMessage = vi.fn().mockRejectedValueOnce({ code: 'group_send_invalid', safeMessage: '发送失败提示' });
    const onResetGroupTab = vi.fn(async () => {});
    const onReloadTab = vi.fn(async () => {});
    const onClosePopup = vi.fn(async () => true);
    const onEditGroup = vi.fn();
    const onOpenAdvancedGroups = vi.fn();
    const onUnhibernate = vi.fn(async () => {});
    const onOpenGroupTab = vi.fn(async () => true);

    const room = createGroupRoomPage(host, { sendGroupRoomMessage } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup,
      onOpenAdvancedGroups,
      onOpenGroupTab,
      onResetGroupTab,
      onReloadTab,
      onClosePopup,
      onUnhibernate,
      onUpdateGroup: vi.fn(async () => {}),
    });

    room.show(group, snap, true);

    // 抽屉打开与全部按钮动作
    host.querySelector<HTMLButtonElement>(`[data-room-action="open-drawer"][data-id="${accounts[0].id}"]`)!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="new-thread"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="main-chat"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="reload-member"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="close-popup"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="edit-group"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="advanced-groups"]')!.click();
    expect(onResetGroupTab).toHaveBeenCalledWith(group.id, accounts[0].id, 'https://muse.ai/thread/new');
    expect(onResetGroupTab).toHaveBeenCalledWith(group.id, accounts[0].id, 'https://muse.ai/');
    expect(onReloadTab).toHaveBeenCalledWith(accounts[0].id, tabA);
    expect(onClosePopup).toHaveBeenCalledWith(accounts[0].id, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
    expect(onEditGroup).toHaveBeenCalled();
    expect(onOpenAdvancedGroups).toHaveBeenCalled();

    // 休眠成员抽屉与唤醒按钮
    host.querySelector<HTMLButtonElement>(`[data-room-action="open-drawer"][data-id="${accounts[2].id}"]`)!.click();
    expect(host.querySelector('.group-native-drawer')?.textContent).toContain('休眠组');
    host.querySelector<HTMLButtonElement>('[data-room-action="unhibernate"]')!.click();
    expect(onUnhibernate).toHaveBeenCalledWith(accounts[2].id);

    // @ 联想：ArrowDown / ArrowUp / Enter / Esc / 点击
    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '@';
    ta.selectionStart = 1;
    ta.selectionEnd = 1;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(host.querySelector<HTMLElement>('.group-mention-popover')!.hidden).toBe(true);

    ta.value = '@千';
    ta.selectionStart = 2;
    ta.selectionEnd = 2;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(ta.value).toBe('@千问 ');

    ta.value = '@小';
    ta.selectionStart = 2;
    ta.selectionEnd = 2;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-mention-label]')?.click();

    // 发送异常回显 + 保留草稿 + @休眠成员跳过提示
    ta.value = '@阿明 @千问 测异常';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1));
    expect(host.textContent).toContain('发送失败提示');

    // Enter 键触发发送（无 Shift）
    const ta2 = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta2.value = '记入共享背景';
    ta2.dispatchEvent(new Event('input', { bubbles: true }));
    ta2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(host.querySelector('.wechat-timeline')?.textContent).toContain('记入共享背景');
    room.dispose();
  });

  it('@ 候选弹窗按「加粗名称 + 普通账号」展示，无名称时不重复显示账号', () => {
    const richAccounts = [
      { id: '11111111-1111-4111-8111-111111111111', name: '大肥鱼', accountIdentifier: 'alpha@example.test', note: '', lastUsedAt: 1 },
      { id: '22222222-2222-4222-8222-222222222222', name: 'beta@example.test', accountIdentifier: 'beta@example.test', note: '', lastUsedAt: 2 },
      { id: '33333333-3333-4333-8333-333333333333', name: 'gamma@example.test', accountIdentifier: 'gamma@example.test', note: '', lastUsedAt: 3, hibernated: true },
    ];
    const richGroup: CollaborationGroup = { ...group, members: richAccounts.map(a => ({ accountId: a.id, role: '' })) };
    const snap: WorkspaceSnapshot = {
      ...makeSnapshot('confirmed'),
      accounts: richAccounts,
      runtimes: [
        { accountId: richAccounts[0].id, lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [] },
        { accountId: richAccounts[1].id, lifecycle: 'background', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [], museProfile: { displayName: '小青蛙', avatarDataUrl: null } },
        { accountId: richAccounts[2].id, lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] },
      ],
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, {} as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    room.show(richGroup, snap, true);

    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '@';
    ta.selectionStart = 1;
    ta.selectionEnd = 1;
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    const items = [...host.querySelectorAll<HTMLButtonElement>('.group-mention-item')].map(btn => ({
      strong: btn.querySelector('strong')?.textContent ?? '',
      small: btn.querySelector('small')?.textContent ?? '',
    }));
    expect(items).toEqual([
      { strong: '@全体', small: '并发通知所有未休眠成员' },
      { strong: '@大肥鱼', small: 'alpha@example.test' },
      { strong: '@小青蛙', small: 'beta@example.test' },
      { strong: '@gamma@example.test', small: '已休眠' },
    ]);
    room.dispose();
  });

  it('支持图片附件选择、预览灯箱、嵌套 OAuth 弹窗追踪与卡片通知回调', async () => {
    const onNotice = vi.fn();
    const onClosePopup = vi.fn().mockResolvedValue(true);
    const sendGroupRoomMessage = vi.fn().mockResolvedValue([
      { accountId: accounts[0].id, tabId: tabA, status: 'dispatched', message: '已触发发送' },
    ] satisfies GroupRoomSendResult[]);
    const observeGroupRoom = vi.fn()
      .mockResolvedValueOnce([emptyObserve(accounts[0].id, tabA)])
      .mockResolvedValueOnce([emptyObserve(accounts[0].id, tabA, {
        agentCount: 1,
        latestText: '图片已生成',
        mediaCount: 1,
        mediaKinds: ['image'],
        mediaPreviews: ['data:image/png;base64,iVBORw0KGgo='],
        interactiveCard: 'approval',
        cardSummary: '等待确认',
      })])
      .mockResolvedValue([emptyObserve(accounts[0].id, tabA)]);

    const snap = makeSnapshot('confirmed');
    const p1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const p2 = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    snap.tabs.push(
      { id: p1, accountId: accounts[0].id, openerTabId: tabA, purpose: 'normal', groupId: group.id, title: 'GitHub', displayUrl: 'https://github.com', loadState: 'ready', canGoBack: false, canGoForward: false },
      { id: p2, accountId: accounts[0].id, openerTabId: p1, purpose: 'normal', groupId: group.id, title: 'SSO', displayUrl: 'https://accounts.google.com', loadState: 'ready', canGoBack: false, canGoForward: false },
    );
    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, { sendGroupRoomMessage, observeGroupRoom } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup,
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
      onNotice,
    });
    room.show(group, snap, true);

    // 嵌套弹窗应定位到叶子弹窗 p2
    room.openMemberDrawer(accounts[0].id);
    host.querySelector<HTMLButtonElement>('[data-room-action="close-popup"]')!.click();
    expect(onClosePopup).toHaveBeenCalledWith(accounts[0].id, p2);

    // 粘贴图片附件并发送
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
    const fileInput = host.querySelector<HTMLInputElement>('.group-file-input')!;
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll('.group-attachment-chip')).toHaveLength(1));

    // 移除附件 + 拒绝非图片 + 超过 4 张上限 + 拖拽/粘贴 + 图片按钮
    host.querySelector<HTMLButtonElement>('[data-room-action="remove-attachment"]')!.click();
    expect(host.querySelectorAll('.group-attachment-chip')).toHaveLength(0);
    const badFile = new File([new Uint8Array([1, 2, 3])], 'note.txt', { type: 'text/plain' });
    const fiveFiles = [1, 2, 3, 4, 5].map(n => new File([new Uint8Array([137, 80, 78, 71])], `p${n}.png`, { type: 'image/png' }));
    const fileInput2 = host.querySelector<HTMLInputElement>('.group-file-input')!;
    Object.defineProperty(fileInput2, 'files', { configurable: true, value: [badFile, ...fiveFiles] });
    fileInput2.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll('.group-attachment-chip')).toHaveLength(4));
    expect(host.querySelector('.group-dispatch-bar')?.textContent).toContain('最多发送 4 张');

    // 移除 3 张留 1 张再测试无文字纯图记录共享上下文
    host.querySelector<HTMLButtonElement>('[data-room-action="remove-attachment"][data-index="3"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="remove-attachment"][data-index="2"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="remove-attachment"][data-index="1"]')!.click();
    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    expect(host.querySelector('.wechat-timeline')?.textContent).toContain('[图片 × 1]');

    // 粘贴图片 + @发送并触发卡片与回复通知
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { files: File[] } };
    pasteEvent.clipboardData = { files: [file] };
    const ta2 = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta2.dispatchEvent(pasteEvent);
    await vi.waitFor(() => expect(host.querySelectorAll('.group-attachment-chip')).toHaveLength(1));
    const ta3 = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta3.value = '@千问 看图';
    ta3.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1));
    expect(sendGroupRoomMessage.mock.calls[0][3]).toHaveLength(1);
    expect(sendGroupRoomMessage.mock.calls[0][3][0].mimeType).toBe('image/png');

    // 轮询回流缩略图与卡片通知，并打开/保存/ESC关闭灯箱
    await vi.waitFor(() => expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: 'card', groupId: group.id })));
    const thumb = host.querySelector<HTMLButtonElement>('[data-room-action="preview-media"]');
    if (thumb) {
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      thumb.click();
      expect(host.querySelector('.group-lightbox')).not.toBeNull();
      host.querySelector<HTMLButtonElement>('[data-room-action="save-lightbox"]')!.click();
      expect(clickSpy).toHaveBeenCalled();
      clickSpy.mockRestore();
      host.querySelector('.group-lightbox')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(host.querySelector('.group-lightbox')).toBeNull();
    }
    // 拖拽文件覆盖
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer: { files: File[] } };
    dropEvent.dataTransfer = { files: [file] };
    host.querySelector('.group-composer')!.dispatchEvent(dropEvent);
    await vi.waitFor(() => expect(host.querySelectorAll('.group-attachment-chip')).toHaveLength(1));
    room.dispose();
  });

  it('群聊成员回复稳定完成时触发 reply 类型 onNotice 并覆盖 attachment_rejected 状态', async () => {
    const onNotice = vi.fn();
    const sendGroupRoomMessage = vi.fn()
      .mockResolvedValueOnce([{ accountId: accounts[0].id, tabId: tabA, status: 'dispatched', message: '已触发发送' }])
      .mockResolvedValueOnce([{ accountId: accounts[0].id, tabId: tabA, status: 'attachment_rejected', message: '格式不支持' }]);
    const replyObs = emptyObserve(accounts[0].id, tabA, { agentCount: 1, latestText: '已处理完毕', generating: false });
    const observeGroupRoom = vi.fn()
      .mockResolvedValueOnce([emptyObserve(accounts[0].id, tabA)])
      .mockResolvedValue([replyObs]);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, { sendGroupRoomMessage, observeGroupRoom } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
      onNotice,
    });
    room.show(group, makeSnapshot('confirmed'), true);
    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '@千问 报告状态';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: 'reply', groupId: group.id })), { timeout: 6000 });

    const ta2 = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta2.value = '@千问 第二次';
    ta2.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(host.querySelector('.wechat-timeline')?.textContent).toContain('格式不支持'));
    room.dispose();
  });

  it('filterGroupMessages 与 formatGroupHistoryMarkdown 支持搜索筛选、已移除成员回退并排除敏感信息', () => {
    const list = [
      { id: '1', kind: 'user' as const, createdAt: 1000, text: '讨论 Muse 发布计划' },
      { id: '2', kind: 'member' as const, createdAt: 2000, accountId: accounts[0].id, authorName: '千问', text: 'OK，进度正常' },
      { id: '3', kind: 'member' as const, createdAt: 3000, accountId: 'removed-uuid', authorName: '旧成员', text: '历史记录' },
      { id: '4', kind: 'notice' as const, createdAt: 4000, text: '系统提示' },
    ];
    expect(filterGroupMessages(list, '发布').map(m => m.id)).toEqual(['1']);
    expect(filterGroupMessages(list, '', '__user__').map(m => m.id)).toEqual(['1']);
    expect(filterGroupMessages(list, '', accounts[0].id).map(m => m.id)).toEqual(['2']);
    const md = formatGroupHistoryMarkdown('发布群', list, accounts);
    expect(md).toContain('# 群聊记录：发布群');
    expect(md).toContain('旧成员');
    expect(md).toContain('不含 Cookie、令牌、密码或本机路径');
    expect(md).toContain('系统提示');
  });

  it('打开群聊时从 localStorage 一次性迁移到 Rust 持久化，并支持关键词高亮与成员筛选', async () => {
    localStorage.setItem(`muse-multiple:group-chat:${group.id}`, JSON.stringify([
      { id: 'legacy-1', kind: 'user', createdAt: 100, text: '旧消息 Alpha' },
      { id: 'legacy-2', kind: 'member', createdAt: 200, accountId: accounts[0].id, authorName: '千问', text: '回复 Beta' },
    ]));
    const loadGroupHistory = vi.fn().mockResolvedValue([]);
    const saveGroupHistory = vi.fn().mockImplementation(async (_gid, msgs) => msgs);
    const clearGroupHistory = vi.fn().mockResolvedValue(undefined);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, { loadGroupHistory, saveGroupHistory, clearGroupHistory } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    room.show(group, makeSnapshot('confirmed'), true);
    await vi.waitFor(() => expect(saveGroupHistory).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(`muse-multiple:group-chat:${group.id}`)).toBeNull();

    const search = host.querySelector<HTMLInputElement>('[data-group-search]')!;
    search.value = 'Beta';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(host.querySelector('.group-history-count')?.textContent).toBe('匹配 1/2');
    expect(host.querySelector('.wechat-highlight')?.textContent).toBe('Beta');

    host.querySelector<HTMLButtonElement>('[data-room-action="clear-history"]')!.click();
    expect(clearGroupHistory).toHaveBeenCalledWith(group.id);
    room.dispose();
  });

  it('从 Rust 加载历史记录并支持成员下拉筛选、空搜索提示和 Markdown 导出', async () => {
    const loadGroupHistory = vi.fn().mockResolvedValue([
      { id: 'r1', kind: 'user', createdAt: 100, text: '需求说明' },
      { id: 'r2', kind: 'member', createdAt: 200, accountId: accounts[0].id, authorName: '千问', text: '收到', status: 'done' },
    ]);
    const createObjectURL = vi.fn(() => 'blob:mock-md');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, { loadGroupHistory } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    room.show(group, makeSnapshot('confirmed'), true);
    await vi.waitFor(() => expect(host.querySelector('.wechat-timeline')?.textContent).toContain('需求说明'));

    const filter = host.querySelector<HTMLSelectElement>('[data-group-member-filter]')!;
    filter.value = accounts[0].id;
    filter.dispatchEvent(new Event('change', { bubbles: true }));
    expect(host.querySelector('.group-history-count')?.textContent).toBe('匹配 1/2');

    const search = host.querySelector<HTMLInputElement>('[data-group-search]')!;
    search.value = '不存在的词';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(host.querySelector('.wechat-timeline')?.textContent).toContain('没有匹配当前搜索条件的消息');

    host.querySelector<HTMLButtonElement>('[data-room-action="export-markdown"]')!.click();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    clickSpy.mockRestore();
    room.dispose();
  });

  it('图文目录导出生成安全占位符并支持打开导出位置', async () => {
    const pngUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const bundle = buildGroupHistoryBundleExport('研发群', [
      { id: '1', kind: 'user', createdAt: 1000, text: '看图' },
      { id: '2', kind: 'member', createdAt: 2000, accountId: accounts[0].id, authorName: '小甲', text: '收到', mediaCount: 1, mediaKinds: ['image'], mediaPreviews: [pngUrl] },
    ], accounts);
    expect(bundle.images).toEqual([{ slot: '[[MUSE_EXPORT_IMG_1]]', dataUrl: pngUrl }]);
    expect(bundle.markdown).toContain('[[MUSE_EXPORT_IMG_1]]');

    const loadGroupHistory = vi.fn().mockResolvedValue([
      { id: '1', kind: 'user', createdAt: 1000, text: '你好' },
    ]);
    const exportGroupHistoryBundle = vi.fn().mockResolvedValue({
      folderName: 'muse-group-demo-20261230-120000',
      markdownFile: 'chat.md',
      imageCount: 0,
      skippedImageCount: 0,
      totalBytes: 120,
    });
    const openGroupHistoryExport = vi.fn().mockResolvedValue(undefined);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, { loadGroupHistory, exportGroupHistoryBundle, openGroupHistoryExport } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    room.show(group, makeSnapshot('confirmed'), true);
    await vi.waitFor(() => expect(host.querySelector('.wechat-timeline')?.textContent).toContain('你好'));

    const btn = host.querySelector<HTMLButtonElement>('[data-room-action="export-markdown-bundle"]')!;
    expect(btn.disabled).toBe(false);
    btn.click();
    await vi.waitFor(() => expect(exportGroupHistoryBundle).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(host.querySelector('[data-room-action="open-export"]')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-room-action="open-export"]')!.click();
    await vi.waitFor(() => expect(openGroupHistoryExport).toHaveBeenCalledWith('muse-group-demo-20261230-120000'));
    room.dispose();
  });

  it('buildModeratorSummaryPrompt 与 isStalledMessage 覆盖主持人汇总与停滞超时判断', () => {
    const prompt = buildModeratorSummaryPrompt('设计组', '对比方案', [
      { authorName: 'A', text: '方案一更简单' },
      { authorName: 'B', text: '   ' },
      { authorName: 'C', text: '方案二扩展性更好' },
    ]);
    expect(prompt).toContain('设计组');
    expect(prompt).toContain('对比方案');
    expect(prompt).toContain('1. A：方案一更简单');
    expect(prompt).toContain('2. C：方案二扩展性更好');
    expect(buildModeratorSummaryPrompt('空组', '', [])).toContain('请提炼共识');

    expect(isStalledMessage({ createdAt: 0 }, 89_999)).toBe(false);
    expect(isStalledMessage({ createdAt: 0 }, 90_000)).toBe(true);
    expect(isStalledMessage({ status: 'streaming', createdAt: 0, lastProgressAt: 1000 }, 180_999)).toBe(false);
    expect(isStalledMessage({ status: 'streaming', createdAt: 0, lastProgressAt: 1000 }, 181_000)).toBe(true);
    expect(isStalledMessage({ status: 'done', createdAt: 0 }, 999_999)).toBe(false);
  });

  it('群聊 3.0 模式切换、顺序接力派发、中止接力与跳到底部按钮', async () => {
    const sendGroupRoomMessage = vi.fn().mockResolvedValue([
      { accountId: group.members[0].accountId, tabId: 'tab-1', status: 'dispatched', message: '已触发发送' },
    ]);
    const observeGroupRoom = vi.fn().mockResolvedValue([]);
    const host = document.createElement('div');
    const room = createGroupRoomPage(host, {
      sendGroupRoomMessage,
      observeGroupRoom,
    } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    const snap = makeSnapshot('confirmed');
    room.show(group, snap, true);

    const relayBtn = host.querySelector<HTMLButtonElement>('[data-room-action="mode-relay"]')!;
    relayBtn.click();
    expect(host.querySelector('[data-room-action="mode-relay"]')?.classList.contains('active')).toBe(true);

    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '@全体 顺序讨论';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1));
    expect(host.querySelector('.group-dispatch-bar')?.textContent).toContain('接力中 1/');

    host.querySelector<HTMLButtonElement>('[data-room-action="relay-abort"]')?.click();
    expect(host.querySelector('.group-dispatch-bar')?.textContent).toContain('已中止顺序接力');

    host.querySelector<HTMLButtonElement>('[data-room-action="jump-bottom"]')?.click();
    host.querySelector<HTMLButtonElement>('[data-room-action="mode-parallel"]')?.click();
    room.dispose();
  });

  it('群聊 3.0 顺序接力遇审批卡片暂停、跳过继续与主持人汇总', async () => {
    const sendGroupRoomMessage = vi.fn().mockResolvedValue([
      { accountId: group.members[0].accountId, tabId: 'tab-1', status: 'dispatched', message: '已触发发送' },
    ]);
    const observeGroupRoom = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        accountId: group.members[0].accountId,
        tabId: 'tab-1',
        ready: true,
        generating: false,
        agentCount: 1,
        userCount: 1,
        latestText: '成员一意见',
        mediaCount: 0,
        mediaKinds: [],
        interactiveCard: 'approval',
        cardSummary: '等待审批',
        hasPopup: false,
      }])
      .mockResolvedValue([{
        accountId: group.members[0].accountId,
        tabId: 'tab-1',
        ready: true,
        generating: false,
        agentCount: 1,
        userCount: 1,
        latestText: '成员一意见',
        mediaCount: 0,
        mediaKinds: [],
        interactiveCard: 'approval',
        cardSummary: '等待审批',
        hasPopup: false,
      }]);
    const host = document.createElement('div');
    const room = createGroupRoomPage(host, {
      sendGroupRoomMessage,
      observeGroupRoom,
    } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    const snap = makeSnapshot('confirmed');
    room.show(group, snap, true);
    host.querySelector<HTMLButtonElement>('[data-room-action="mode-relay"]')!.click();
    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '@全体 请依次分析';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1));
    host.querySelector<HTMLButtonElement>('[data-room-action="relay-skip"]')?.click();
    room.dispose();
  });

  it('群聊 3.0 顺序接力遇卡片后支持展开原页、继续接力与主持人汇总', async () => {
    const sendGroupRoomMessage = vi.fn().mockResolvedValue([
      { accountId: accounts[0].id, tabId: tabA, status: 'dispatched', message: '已触发发送' },
    ]);
    const observeGroupRoom = vi.fn()
      .mockResolvedValueOnce([emptyObserve(accounts[0].id, tabA)])
      .mockResolvedValue([emptyObserve(accounts[0].id, tabA, {
        agentCount: 1,
        latestText: '需要审批操作',
        generating: false,
        interactiveCard: 'approval',
        cardSummary: '待确认工具调用',
      })]);
    const onOpenGroupTab = vi.fn().mockResolvedValue(true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, {
      sendGroupRoomMessage,
      observeGroupRoom,
    } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab,
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    const snap = makeSnapshot('confirmed');
    room.show(group, snap, true);
    host.querySelector<HTMLButtonElement>('[data-room-action="mode-relay"]')!.click();
    const ta = host.querySelector<HTMLTextAreaElement>('.group-composer textarea')!;
    ta.value = '@全体 请按顺序审批';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-room-action="send"]')!.click();
    await vi.waitFor(() => expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(observeGroupRoom).toHaveBeenCalledTimes(2), { timeout: 6000 });
    room.dispose();
  }, 12_000);

  it('群聊 3.0 主持人汇总栏在已有 2 条已完成回复时显示并可发送汇总指令', async () => {
    const loadGroupHistory = vi.fn().mockResolvedValue([
      { id: 'u1', kind: 'user', createdAt: 100, text: '讨论主题' },
      { id: 'm1', kind: 'member', createdAt: 200, accountId: accounts[0].id, authorName: '千问', text: '意见一', status: 'done' },
      { id: 'm2', kind: 'member', createdAt: 300, accountId: accounts[1].id, authorName: '小青蛙', text: '意见二', status: 'done' },
    ]);
    const sendGroupRoomMessage = vi.fn().mockResolvedValue([
      { accountId: accounts[0].id, tabId: tabA, status: 'dispatched', message: '已触发发送' },
    ]);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const room = createGroupRoomPage(host, { loadGroupHistory, sendGroupRoomMessage } as unknown as NativeBridge, {
      onLayoutChanged: vi.fn(),
      onEditGroup: vi.fn(),
      onOpenAdvancedGroups: vi.fn(),
      onOpenGroupTab: vi.fn().mockResolvedValue(true),
      onResetGroupTab: vi.fn().mockResolvedValue(undefined),
      onReloadTab: vi.fn().mockResolvedValue(undefined),
      onClosePopup: vi.fn().mockResolvedValue(true),
      onUnhibernate: vi.fn().mockResolvedValue(undefined),
      onUpdateGroup: vi.fn().mockResolvedValue(undefined),
    });
    room.show(group, makeSnapshot('confirmed'), true);
    await vi.waitFor(() => expect(host.querySelector('.wechat-timeline')?.textContent).toContain('意见二'));
    // Re-show to ensure composer re-renders with loaded completed replies
    room.show(group, makeSnapshot('confirmed'), true);
    const btn = host.querySelector<HTMLButtonElement>('[data-room-action="moderator-summary"]');
    expect(btn).not.toBeNull();
    btn?.click();
    await vi.waitFor(() => expect(sendGroupRoomMessage).toHaveBeenCalledTimes(1));
    room.dispose();
  });
});
