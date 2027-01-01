import type { TaskInboxItemDto, TaskInboxItemKindDto } from '../../contracts/workspace';
import { escapeHtml as esc } from '../ui/markup';

export const TASK_INBOX_STORAGE_KEY = 'muse-multiple:task-inbox:v1';
export const TASK_INBOX_LIMIT = 150;

export interface TaskInboxInput {
  id?: string;
  accountId: string;
  groupId?: string | null;
  kind: TaskInboxItemKindDto;
  safeTitle: string;
  createdAt?: number;
  dedupeKey?: string;
}

const VALID_KINDS = new Set<TaskInboxItemKindDto>(['reply', 'card', 'download', 'creative', 'slow_load']);

function sanitizeTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 120);
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `inbox-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function loadTaskInbox(storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): TaskInboxItemDto[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(TASK_INBOX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is TaskInboxItemDto => Boolean(
        item
        && typeof item.id === 'string'
        && typeof item.accountId === 'string'
        && VALID_KINDS.has(item.kind)
        && typeof item.safeTitle === 'string'
        && typeof item.createdAt === 'number'
        && typeof item.read === 'boolean',
      ))
      .slice(-TASK_INBOX_LIMIT);
  } catch {
    return [];
  }
}

export function saveTaskInbox(
  items: readonly TaskInboxItemDto[],
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(TASK_INBOX_STORAGE_KEY, JSON.stringify(items.slice(-TASK_INBOX_LIMIT)));
  } catch {
    /* Ignore storage quota or privacy-mode errors. */
  }
}

export function appendTaskInboxItem(
  items: readonly TaskInboxItemDto[],
  input: TaskInboxInput,
): TaskInboxItemDto[] {
  const safeTitle = sanitizeTitle(input.safeTitle);
  if (!input.accountId || !safeTitle || !VALID_KINDS.has(input.kind)) {
    return [...items];
  }
  const id = input.dedupeKey?.trim() || input.id?.trim() || makeId();
  if (items.some(existing => existing.id === id)) {
    return [...items];
  }
  const next: TaskInboxItemDto = {
    id,
    accountId: input.accountId,
    groupId: input.groupId ?? null,
    kind: input.kind,
    safeTitle,
    createdAt: input.createdAt ?? Date.now(),
    read: false,
  };
  return [...items, next].slice(-TASK_INBOX_LIMIT);
}

export function filterTaskInbox(
  items: readonly TaskInboxItemDto[],
  query: string,
  unreadOnly = false,
): TaskInboxItemDto[] {
  const q = query.trim().toLocaleLowerCase();
  return [...items]
    .filter(item => (!unreadOnly || !item.read) && (!q || item.safeTitle.toLocaleLowerCase().includes(q) || item.kind.toLocaleLowerCase().includes(q)))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function markInboxItemRead(items: readonly TaskInboxItemDto[], id: string): TaskInboxItemDto[] {
  return items.map(item => (item.id === id && !item.read ? { ...item, read: true } : item));
}

export function markAccountInboxRead(items: readonly TaskInboxItemDto[], accountId: string): TaskInboxItemDto[] {
  return items.map(item => (item.accountId === accountId && !item.read ? { ...item, read: true } : item));
}

export function markAllInboxRead(items: readonly TaskInboxItemDto[]): TaskInboxItemDto[] {
  return items.map(item => (item.read ? item : { ...item, read: true }));
}

export function unreadCountByAccount(items: readonly TaskInboxItemDto[], accountId: string): number {
  let count = 0;
  for (const item of items) {
    if (!item.read && item.accountId === accountId) count += 1;
  }
  return count;
}

export function totalUnreadCount(items: readonly TaskInboxItemDto[]): number {
  let count = 0;
  for (const item of items) {
    if (!item.read) count += 1;
  }
  return count;
}

const KIND_LABELS: Record<TaskInboxItemKindDto, string> = {
  reply: '新回复',
  card: '待处理卡片',
  download: '下载完成',
  creative: '创意任务',
  slow_load: '慢加载',
};

export function renderTaskInboxMarkup(
  items: readonly TaskInboxItemDto[],
  query: string,
  unreadOnly: boolean,
  accountNames: ReadonlyMap<string, string>,
): string {
  const filtered = filterTaskInbox(items, query, unreadOnly);
  const unread = totalUnreadCount(items);
  const rows = filtered.length
    ? filtered.map(item => {
        const accountLabel = accountNames.get(item.accountId) ?? '未知账号';
        return `<button type="button" class="inbox-item${item.read ? ' is-read' : ''}" data-inbox-item-id="${esc(item.id)}" data-inbox-account-id="${esc(item.accountId)}"${item.groupId ? ` data-inbox-group-id="${esc(item.groupId)}"` : ''}>
          <span class="inbox-item-head"><span class="audit-pill ${item.kind === 'card' ? 'warn' : 'info'}">${esc(KIND_LABELS[item.kind])}</span><span class="inbox-item-account">${esc(accountLabel)}</span></span>
          <span class="inbox-item-title">${esc(item.safeTitle)}</span>
        </button>`;
      }).join('')
    : `<div class="inbox-empty">${unreadOnly ? '没有未读提醒' : '收件箱为空'}</div>`;
  return `<div class="inbox-panel">
    <header class="inbox-head">
      <h2 id="inbox-dialog-title">任务收件箱 <small>${unread} 未读</small></h2>
      <div class="inbox-head-actions">
        <button type="button" class="text-button" data-inbox-action="mark-all-read" ${unread ? '' : 'disabled'}>全部标已读</button>
        <button type="button" class="secondary" data-inbox-action="close">关闭</button>
      </div>
    </header>
    <div class="inbox-toolbar">
      <input type="search" class="inbox-search" placeholder="搜索提醒摘要…" value="${esc(query)}" aria-label="搜索收件箱">
      <label class="inbox-unread-toggle"><input type="checkbox" ${unreadOnly ? 'checked' : ''}><span>仅看未读</span></label>
    </div>
    <div class="inbox-list">${rows}</div>
  </div>`;
}
