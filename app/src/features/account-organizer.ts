import type { AccountDto } from '../../contracts/workspace';
import { escapeHtml as esc, icon } from '../ui/markup';
import { accountAvatar } from './pages';
import { accountAvatarDataUrl, displayAccountIdentifier } from './workspace-state';
import './account-organizer.css';

export interface AccountOrganization {
  accountId: string;
  tags: string[];
  groupName: string | null;
  pinned: boolean;
  sortOrder: number;
}
export interface AccountOrganizationSnapshot {
  revision: number;
  entries: AccountOrganization[];
}
export interface AccountOrganizerBridge {
  load(): Promise<AccountOrganizationSnapshot>;
  save(entries: AccountOrganization[]): Promise<AccountOrganizationSnapshot>;
}
export interface AccountOrganizerController {
  element: HTMLElement;
  show(accounts: AccountDto[]): Promise<void>;
  dispose(): void;
}

const MAX_BACKUP_BYTES = 256 * 1024;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 32;
const MAX_GROUP_LENGTH = 64;
const MAX_ACCOUNTS = 1000;
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function validEntry(value: unknown): value is AccountOrganization {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).sort().join(',') !== 'accountId,groupName,pinned,sortOrder,tags'
    || typeof item.accountId !== 'string' || !item.accountId || item.accountId.length > 64
    || !Array.isArray(item.tags) || !item.tags.every(tag => typeof tag === 'string')
    || (item.groupName !== null && typeof item.groupName !== 'string')
    || typeof item.pinned !== 'boolean' || !Number.isInteger(item.sortOrder)
    || (item.sortOrder as number) < 0 || (item.sortOrder as number) > 100_000) return false;
  const tags = item.tags as string[];
  if (tags.length > MAX_TAGS || tags.some(tag => !tag || tag.trim() !== tag || [...tag].length > MAX_TAG_LENGTH || /[\u0000-\u001f\u007f]/.test(tag))
    || new Set(tags).size !== tags.length) return false;
  const groupName = item.groupName as string | null;
  return groupName === null || (groupName.trim() === groupName && [...groupName].length <= MAX_GROUP_LENGTH && !/[\u0000-\u001f\u007f]/.test(groupName));
}

function parseBackup(text: string): AccountOrganization[] | null {
  if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const backup = parsed as Record<string, unknown>;
    if (Object.keys(backup).sort().join(',') !== 'entries,version' || backup.version !== 1
      || !Array.isArray(backup.entries) || backup.entries.length > MAX_ACCOUNTS
      || !backup.entries.every(validEntry)) return null;
    const entries = backup.entries as AccountOrganization[];
    if (new Set(entries.map(entry => entry.accountId)).size !== entries.length) return null;
    return entries.map(entry => ({ ...entry, tags: [...entry.tags] }));
  } catch {
    return null;
  }
}

function fromAccount(account: AccountDto, fallbackOrder: number): AccountOrganization {
  return {
    accountId: account.id,
    tags: [...(account.tags ?? [])],
    groupName: account.groupName ?? null,
    pinned: account.pinned ?? false,
    sortOrder: account.sortOrder ?? fallbackOrder,
  };
}

export function createAccountOrganizer(
  host: HTMLElement,
  bridge: AccountOrganizerBridge,
  onActivate: (accountId: string) => void = () => {},
): AccountOrganizerController {
  const element = document.createElement('section');
  element.className = 'account-organizer-page';
  element.innerHTML = `<header><div><span class="eyebrow">ACCOUNT ORGANIZATION</span><h1>账号整理</h1><p>标签、分组、置顶和排序仅修改本机账号元数据，不改稳定账号 ID 或浏览资料。</p></div><span class="account-organizer-status" role="status" aria-live="polite"></span></header>
    <div class="account-organizer-toolbar"><label class="organizer-search-field">${icon('search')}<span class="sr-only">筛选</span><input data-org-filter aria-label="筛选账号" placeholder="搜索账号名、标识、标签或分组…"></label><div class="account-organizer-actions"><button type="button" data-org-export>导出非敏感备份</button><button type="button" data-org-import>导入备份</button><input data-org-file type="file" accept="application/json,.json" hidden><button type="button" class="primary" data-org-save>保存整理</button></div></div>
    <div class="account-organizer-head" aria-hidden="true"><span>账号</span><span>标签</span><span>分组</span><span>置顶</span><span>顺序</span><span>操作</span></div>
    <div class="account-organizer-list" data-org-list></div><section class="account-import-preview" data-org-preview hidden></section>`;

  const status = element.querySelector<HTMLElement>('.account-organizer-status')!;
  const list = element.querySelector<HTMLElement>('[data-org-list]')!;
  const preview = element.querySelector<HTMLElement>('[data-org-preview]')!;
  const filter = element.querySelector<HTMLInputElement>('[data-org-filter]')!;
  const file = element.querySelector<HTMLInputElement>('[data-org-file]')!;
  const saveButton = element.querySelector<HTMLButtonElement>('[data-org-save]')!;
  const exportButton = element.querySelector<HTMLButtonElement>('[data-org-export]')!;
  const importButton = element.querySelector<HTMLButtonElement>('[data-org-import]')!;
  let accounts: AccountDto[] = [];
  let entries = new Map<string, AccountOrganization>();
  let pendingImport: AccountOrganization[] | null = null;
  let busy = false;
  let loaded = false;
  let dirty = false;
  let loading = false;
  let disposed = false;
  let loadSequence = 0;

  function syncAccounts(): void {
    const ids = new Set(accounts.map(account => account.id));
    for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id);
    accounts.forEach((account, index) => {
      if (!entries.has(account.id) || !dirty) entries.set(account.id, fromAccount(account, index));
    });
  }

  function currentEntries(): AccountOrganization[] {
    return accounts.map((account, index) => clone(entries.get(account.id) ?? fromAccount(account, index)));
  }

  function render(): void {
    if (disposed) return;
    const query = filter.value.trim().toLocaleLowerCase();
    const visible = [...accounts]
      .sort((left, right) => {
        const a = entries.get(left.id) ?? fromAccount(left, 0);
        const b = entries.get(right.id) ?? fromAccount(right, 0);
        return Number(b.pinned) - Number(a.pinned) || a.sortOrder - b.sortOrder || left.name.localeCompare(right.name, 'zh-CN');
      })
      .filter(account => {
        const entry = entries.get(account.id) ?? fromAccount(account, 0);
        const identifier = displayAccountIdentifier(account);
        return !query || `${account.name} ${identifier} ${account.note} ${entry.tags.join(' ')} ${entry.groupName ?? ''}`.toLocaleLowerCase().includes(query);
      });
    list.innerHTML = visible.length ? visible.map(account => {
      const entry = entries.get(account.id) ?? fromAccount(account, 0);
      const identifier = displayAccountIdentifier(account);
      const primary = account.name.trim() || identifier || '未命名账号';
      const note = account.note.trim();
      const secondaryParts = [
        identifier && identifier !== primary ? identifier : '',
        note && note !== primary && note !== identifier ? note : '',
      ].filter(Boolean);
      const secondary = secondaryParts.join(' · ');
      const avatar = accountAvatar(primary, accountAvatarDataUrl(account));
      return `<article class="account-organizer-row" data-account-id="${esc(account.id)}"><div class="account-organizer-identity">${avatar}<div class="account-organizer-identity-text"><strong title="${esc(primary)}">${esc(primary)}</strong>${secondary ? `<small title="${esc(secondary)}">${esc(secondary)}</small>` : ''}</div></div><label class="org-field"><span class="org-field-label">标签</span><input data-org-tags value="${esc(entry.tags.join(', '))}" placeholder="逗号分隔" maxlength="700" ${busy || !loaded ? 'disabled' : ''}></label><label class="org-field"><span class="org-field-label">分组</span><input data-org-group value="${esc(entry.groupName ?? '')}" placeholder="未分组" maxlength="64" ${busy || !loaded ? 'disabled' : ''}></label><label class="account-organizer-pin"><input type="checkbox" data-org-pinned ${entry.pinned ? 'checked' : ''} ${busy || !loaded ? 'disabled' : ''}><span>置顶</span></label><label class="org-field org-order-field"><span class="org-field-label">顺序</span><input type="number" data-org-order min="0" max="100000" value="${entry.sortOrder}" ${busy || !loaded ? 'disabled' : ''}></label><button type="button" class="org-open-btn" data-org-activate="${esc(account.id)}" ${busy ? 'disabled' : ''}>打开账号</button></article>`;
    }).join('') : '<p class="account-organizer-empty">没有匹配的账号。</p>';
    saveButton.disabled = busy || !loaded || !accounts.length;
    exportButton.disabled = busy || !loaded || !accounts.length;
    importButton.disabled = busy || !loaded;
  }

  function collectRow(row: HTMLElement): void {
    const id = row.dataset.accountId;
    if (!id) return;
    const current = entries.get(id);
    if (!current) return;
    const tags = row.querySelector<HTMLInputElement>('[data-org-tags]')!.value.split(',').map(tag => tag.trim()).filter(Boolean);
    entries.set(id, {
      accountId: id,
      tags: [...new Set(tags)],
      groupName: row.querySelector<HTMLInputElement>('[data-org-group]')!.value.trim() || null,
      pinned: row.querySelector<HTMLInputElement>('[data-org-pinned]')!.checked,
      sortOrder: Number(row.querySelector<HTMLInputElement>('[data-org-order]')!.value),
    });
  }

  function onInput(event: Event): void {
    const target = event.target;
    if (target === filter) {
      for (const row of list.querySelectorAll<HTMLElement>('[data-account-id]')) collectRow(row);
      render();
      return;
    }
    if (target instanceof HTMLInputElement && target.closest('[data-account-id]')) {
      collectRow(target.closest<HTMLElement>('[data-account-id]')!);
      dirty = true;
    }
  }

  async function save(): Promise<void> {
    if (busy || disposed || !loaded) return;
    for (const row of list.querySelectorAll<HTMLElement>('[data-account-id]')) collectRow(row);
    const next = currentEntries();
    if (next.length !== accounts.length || next.some(entry => !validEntry(entry))) {
      status.textContent = '请检查标签数量、标签长度、分组名称和顺序范围。';
      return;
    }
    busy = true;
    status.textContent = '正在保存…';
    render();
    try {
      const saved = await bridge.save(next);
      if (disposed) return;
      entries = new Map(saved.entries.map(entry => [entry.accountId, clone(entry)]));
      loaded = true;
      dirty = false;
      status.textContent = '账号整理已保存到本机。';
    } catch {
      if (!disposed) status.textContent = '保存失败；草稿保留，原有账号资料未更改。';
    } finally {
      busy = false;
      render();
    }
  }

  function exportBackup(): void {
    const backup = { version: 1, entries: currentEntries().map(({ accountId, tags, groupName, pinned, sortOrder }) => ({ accountId, tags, groupName, pinned, sortOrder })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'muse-account-metadata.json';
    link.click();
    URL.revokeObjectURL(url);
    status.textContent = '已导出仅含账号 ID、标签、分组、置顶与顺序的非敏感备份。';
  }

  async function importFile(): Promise<void> {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected || busy || disposed || !loaded) return;
    if (selected.size > MAX_BACKUP_BYTES) {
      status.textContent = '备份文件超过 256 KiB，未导入。';
      return;
    }
    const sequence = loadSequence;
    let text: string;
    try {
      text = await selected.text();
    } catch {
      if (!disposed) status.textContent = '无法读取备份文件。';
      return;
    }
    if (disposed || sequence !== loadSequence) return;
    const incoming = parseBackup(text);
    if (!incoming) {
      status.textContent = '备份版本、字段或内容无效；未更改本机数据。';
      return;
    }
    const known = new Set(accounts.map(account => account.id));
    const unknownCount = incoming.filter(entry => !known.has(entry.accountId)).length;
    if (unknownCount) {
      status.textContent = `备份含 ${unknownCount} 个未知账号；为保护浏览资料，已拒绝整份导入。`;
      return;
    }
    pendingImport = incoming;
    preview.hidden = false;
    preview.innerHTML = `<strong>导入预览</strong><p>将为 ${incoming.length} 个当前账号应用整理字段；未包含的账号保留现有数据。不会覆盖名称、备注或浏览资料。</p><div><button type="button" data-org-confirm-import>确认预览</button><button type="button" data-org-cancel-import>取消</button></div>`;
    status.textContent = '待确认导入预览；尚未保存。';
  }

  const fileChangeHandler = () => { void importFile(); };
  element.addEventListener('input', onInput);
  element.addEventListener('change', onInput);
  file.addEventListener('change', fileChangeHandler);
  element.addEventListener('click', event => {
    if (disposed) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-org-save]')) {
      void save();
      return;
    }
    if (target.closest('[data-org-export]')) {
      if (loaded && !busy) exportBackup();
      return;
    }
    if (target.closest('[data-org-import]')) {
      if (loaded && !busy) file.click();
      return;
    }
    const activate = target.closest<HTMLButtonElement>('[data-org-activate]');
    if (activate?.dataset.orgActivate && !busy) {
      onActivate(activate.dataset.orgActivate);
      return;
    }
    if (target.closest('[data-org-cancel-import]')) {
      pendingImport = null;
      preview.hidden = true;
      status.textContent = '已取消导入；原数据未更改。';
      return;
    }
    if (target.closest('[data-org-confirm-import]') && pendingImport) {
      for (const entry of pendingImport) entries.set(entry.accountId, clone(entry));
      pendingImport = null;
      preview.hidden = true;
      dirty = true;
      status.textContent = '导入预览已确认；请检查后点击保存。';
      render();
    }
  });

  return {
    element,
    async show(nextAccounts: AccountDto[]): Promise<void> {
      if (disposed) return;
      accounts = [...nextAccounts].slice(0, MAX_ACCOUNTS);
      syncAccounts();
      host.replaceChildren(element);
      render();
      if (loaded || loading) return;
      const request = ++loadSequence;
      loading = true;
      busy = true;
      status.textContent = '正在读取本机账号整理数据…';
      render();
      try {
        const snapshot = await bridge.load();
        if (disposed || request !== loadSequence) return;
        if (snapshot.entries.length > MAX_ACCOUNTS || snapshot.entries.some(entry => !validEntry(entry))) throw new Error('invalid-account-organization');
        const known = new Set(accounts.map(account => account.id));
        if (snapshot.entries.some(entry => !known.has(entry.accountId)) || new Set(snapshot.entries.map(entry => entry.accountId)).size !== snapshot.entries.length) throw new Error('invalid-account-organization');
        entries = new Map(snapshot.entries.map(entry => [entry.accountId, clone(entry)]));
        loaded = true;
        syncAccounts();
        status.textContent = '已载入本机账号整理数据。';
      } catch {
        if (!disposed && request === loadSequence) {
          loaded = false;
          status.textContent = '读取账号整理数据失败；已禁用保存和导出，请重新进入页面重试。';
        }
      } finally {
        if (!disposed && request === loadSequence) {
          loading = false;
          busy = false;
          render();
        }
      }
    },
    dispose(): void {
      disposed = true;
      loadSequence += 1;
      pendingImport = null;
      file.removeEventListener('change', fileChangeHandler);
      element.replaceChildren();
    },
  };
}
