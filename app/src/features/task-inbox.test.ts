import { describe, expect, it } from 'vitest';
import {
  TASK_INBOX_LIMIT,
  appendTaskInboxItem,
  filterTaskInbox,
  loadTaskInbox,
  markAccountInboxRead,
  markAllInboxRead,
  markInboxItemRead,
  renderTaskInboxMarkup,
  saveTaskInbox,
  totalUnreadCount,
  unreadCountByAccount,
} from './task-inbox';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

describe('task-inbox', () => {
  it('appends, deduplicates, bounds at 150 items and persists safely', () => {
    let list = appendTaskInboxItem([], {
      accountId: 'a1',
      kind: 'reply',
      safeTitle: '  群聊有新回复  ',
      dedupeKey: 'k1',
      createdAt: 100,
    });
    expect(list).toHaveLength(1);
    expect(list[0].safeTitle).toBe('群聊有新回复');
    // duplicate dedupeKey is ignored
    list = appendTaskInboxItem(list, {
      accountId: 'a1',
      kind: 'reply',
      safeTitle: '重复',
      dedupeKey: 'k1',
    });
    expect(list).toHaveLength(1);
    for (let i = 0; i < TASK_INBOX_LIMIT + 10; i += 1) {
      list = appendTaskInboxItem(list, {
        accountId: i % 2 === 0 ? 'a1' : 'a2',
        kind: 'download',
        safeTitle: `item-${i}`,
        createdAt: 200 + i,
      });
    }
    expect(list).toHaveLength(TASK_INBOX_LIMIT);
    const storage = memoryStorage();
    saveTaskInbox(list, storage);
    expect(loadTaskInbox(storage)).toHaveLength(TASK_INBOX_LIMIT);
  });

  it('filters, counts unread per account, and marks read', () => {
    let list = appendTaskInboxItem([], { accountId: 'a1', kind: 'card', safeTitle: '审批卡片', createdAt: 10, id: '1' });
    list = appendTaskInboxItem(list, { accountId: 'a2', kind: 'download', safeTitle: '导出图片', createdAt: 20, id: '2' });
    list = appendTaskInboxItem(list, { accountId: 'a1', kind: 'slow_load', safeTitle: '加载较慢', createdAt: 30, id: '3' });
    expect(unreadCountByAccount(list, 'a1')).toBe(2);
    expect(totalUnreadCount(list)).toBe(3);
    expect(filterTaskInbox(list, '图片', true).map(i => i.id)).toEqual(['2']);
    list = markInboxItemRead(list, '2');
    expect(totalUnreadCount(list)).toBe(2);
    list = markAccountInboxRead(list, 'a1');
    expect(unreadCountByAccount(list, 'a1')).toBe(0);
    expect(totalUnreadCount(list)).toBe(0);
    expect(markAllInboxRead(list).every(i => i.read)).toBe(true);
  });

  it('handles empty title, corrupt storage, and renders escaped inbox markup', () => {
    expect(appendTaskInboxItem([], { accountId: 'a1', kind: 'reply', safeTitle: '   ' })).toEqual([]);
    expect(loadTaskInbox({ getItem: () => '{bad-json' })).toEqual([]);
    const list = appendTaskInboxItem([], {
      accountId: 'a1',
      groupId: 'g1',
      kind: 'card',
      safeTitle: '<img src=x>审批',
      id: 'c1',
      createdAt: 1,
    });
    const html = renderTaskInboxMarkup(list, '', true, new Map([['a1', '测试号']]));
    expect(html).toContain('1 未读');
    expect(html).toContain('data-inbox-group-id="g1"');
    expect(html).toContain('&lt;img src=x&gt;审批');
    expect(html).not.toContain('<img src=x>');
    expect(renderTaskInboxMarkup(list, 'nomatch', false, new Map())).toContain('收件箱为空');
    expect(renderTaskInboxMarkup([], '', true, new Map())).toContain('没有未读提醒');
    expect(loadTaskInbox(null)).toEqual([]);
    expect(loadTaskInbox({ getItem: () => '{}' })).toEqual([]);
    saveTaskInbox(list, null);
    saveTaskInbox(list, { setItem: () => { throw new Error('quota'); } });
    expect(filterTaskInbox(list, 'card', false)).toHaveLength(1);
    const readList = markAllInboxRead(list);
    expect(markAllInboxRead(readList)).toEqual(readList);
    expect(renderTaskInboxMarkup(readList, '', false, new Map())).toContain('is-read');
    expect(renderTaskInboxMarkup(readList, '', false, new Map())).toContain('未知账号');
  });
});
