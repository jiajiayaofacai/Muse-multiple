import type { AccountOrganizationDto } from '../../contracts/account-organization';
import type { AccountDto } from '../../contracts/workspace';
import { displayAccountIdentifier } from '../features/workspace-state';

export const FOLDERS_STORAGE_KEY = 'muse.sidebar.folders.v1';
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface SidebarFolderMeta {
  emptyFolders: string[];
  folderOrder: string[];
  collapsed: string[];
}

export interface SidebarFolderNode {
  name: string;
  accounts: AccountDto[];
  totalCount: number;
  collapsed: boolean;
  isEmpty: boolean;
}

export interface SidebarTree {
  folders: SidebarFolderNode[];
  rootAccounts: AccountDto[];
  visibleAccountIds: string[];
  hasAnyFolder: boolean;
  totalActiveCount: number;
  matchedCount: number;
}

export type AccountDropTarget =
  | { kind: 'account'; targetId: string; position: 'before' | 'after' }
  | { kind: 'folder'; folderName: string }
  | { kind: 'root-end' };

function emptyMeta(): SidebarFolderMeta {
  return { emptyFolders: [], folderOrder: [], collapsed: [] };
}

function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 64 || CONTROL_CHARS.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function loadFolderMeta(storage?: Pick<Storage, 'getItem'> | null): SidebarFolderMeta {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return emptyMeta();
  try {
    const raw = store.getItem(FOLDERS_STORAGE_KEY);
    if (!raw) return emptyMeta();
    const parsed = JSON.parse(raw) as Partial<SidebarFolderMeta> | null;
    if (!parsed || typeof parsed !== 'object') return emptyMeta();
    return {
      emptyFolders: cleanStringList(parsed.emptyFolders),
      folderOrder: cleanStringList(parsed.folderOrder),
      collapsed: cleanStringList(parsed.collapsed),
    };
  } catch {
    return emptyMeta();
  }
}

export function saveFolderMeta(meta: SidebarFolderMeta, storage?: Pick<Storage, 'setItem'> | null): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return;
  try {
    store.setItem(FOLDERS_STORAGE_KEY, JSON.stringify({
      emptyFolders: cleanStringList(meta.emptyFolders),
      folderOrder: cleanStringList(meta.folderOrder),
      collapsed: cleanStringList(meta.collapsed),
    }));
  } catch {
    // Storage quota or privacy mode must never break account switching.
  }
}

export function normalizeGroupName(name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed ? trimmed : null;
}

export function sortAccounts(accounts: readonly AccountDto[]): AccountDto[] {
  return accounts.slice().sort((left, right) =>
    Number(right.pinned ?? false) - Number(left.pinned ?? false)
    || (left.sortOrder ?? left.lastUsedAt) - (right.sortOrder ?? right.lastUsedAt)
    || left.name.localeCompare(right.name, 'zh-CN'),
  );
}

export function collectFolderNames(accounts: readonly AccountDto[], meta: SidebarFolderMeta): string[] {
  const found = new Set<string>();
  for (const name of meta.emptyFolders) found.add(name);
  for (const account of accounts) {
    if (account.hibernated) continue;
    const group = normalizeGroupName(account.groupName);
    if (group) found.add(group);
  }
  const ordered: string[] = [];
  for (const name of meta.folderOrder) {
    if (found.has(name)) {
      ordered.push(name);
      found.delete(name);
    }
  }
  const rest = [...found].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return [...ordered, ...rest];
}

export function validateFolderName(
  raw: string,
  existingFolders: readonly string[],
  currentName?: string,
): { ok: true; name: string } | { ok: false; message: string } {
  const name = raw.trim();
  if (!name) return { ok: false, message: '分组名称不能为空。' };
  if (name.length > 64) return { ok: false, message: '分组名称最多 64 个字符。' };
  if (CONTROL_CHARS.test(name)) return { ok: false, message: '分组名称不能包含控制字符。' };
  const duplicate = existingFolders.some(folder => folder === name && folder !== currentName);
  if (duplicate) return { ok: false, message: `已存在名为「${name}」的分组。` };
  return { ok: true, name };
}

function accountMatchesSearch(account: AccountDto, query: string): boolean {
  if (!query) return true;
  return [
    account.name,
    displayAccountIdentifier(account),
    account.note,
    account.groupName,
    ...(account.tags ?? []),
  ].some(value => value?.toLocaleLowerCase().includes(query));
}

export function buildSidebarTree(
  allAccounts: readonly AccountDto[],
  meta: SidebarFolderMeta,
  search: string,
): SidebarTree {
  const active = sortAccounts(allAccounts.filter(account => !account.hibernated));
  const folderNames = collectFolderNames(active, meta);
  const collapsedSet = new Set(meta.collapsed);
  const query = search.trim().toLocaleLowerCase();

  const byFolder = new Map<string, AccountDto[]>();
  for (const name of folderNames) byFolder.set(name, []);
  const rawRoot: AccountDto[] = [];
  for (const account of active) {
    const group = normalizeGroupName(account.groupName);
    if (group && byFolder.has(group)) byFolder.get(group)!.push(account);
    else rawRoot.push(account);
  }

  const folders: SidebarFolderNode[] = [];
  const visibleAccountIds: string[] = [];
  let matchedCount = 0;

  for (const name of folderNames) {
    const allInFolder = byFolder.get(name) ?? [];
    const folderNameMatches = !!query && name.toLocaleLowerCase().includes(query);
    const filtered = !query || folderNameMatches
      ? allInFolder
      : allInFolder.filter(account => accountMatchesSearch(account, query));
    if (query && !folderNameMatches && filtered.length === 0) continue;
    const collapsed = query ? false : collapsedSet.has(name);
    folders.push({
      name,
      accounts: filtered,
      totalCount: allInFolder.length,
      collapsed,
      isEmpty: allInFolder.length === 0,
    });
    matchedCount += filtered.length;
    if (!collapsed) visibleAccountIds.push(...filtered.map(account => account.id));
  }

  const rootAccounts = query ? rawRoot.filter(account => accountMatchesSearch(account, query)) : rawRoot;
  matchedCount += rootAccounts.length;
  visibleAccountIds.push(...rootAccounts.map(account => account.id));

  return {
    folders,
    rootAccounts,
    visibleAccountIds,
    hasAnyFolder: folderNames.length > 0,
    totalActiveCount: active.length,
    matchedCount,
  };
}

export function addEmptyFolder(meta: SidebarFolderMeta, name: string): SidebarFolderMeta {
  const clean = name.trim();
  if (!clean) return meta;
  return {
    emptyFolders: meta.emptyFolders.includes(clean) ? meta.emptyFolders : [...meta.emptyFolders, clean],
    folderOrder: meta.folderOrder.includes(clean) ? meta.folderOrder : [...meta.folderOrder, clean],
    collapsed: meta.collapsed.filter(item => item !== clean),
  };
}

export function renameFolderMeta(meta: SidebarFolderMeta, oldName: string, newName: string): SidebarFolderMeta {
  const mapList = (items: string[]) => cleanStringList(items.map(item => (item === oldName ? newName : item)));
  return {
    emptyFolders: mapList(meta.emptyFolders),
    folderOrder: mapList(meta.folderOrder),
    collapsed: mapList(meta.collapsed),
  };
}

export function removeFolderMeta(meta: SidebarFolderMeta, name: string): SidebarFolderMeta {
  return {
    emptyFolders: meta.emptyFolders.filter(item => item !== name),
    folderOrder: meta.folderOrder.filter(item => item !== name),
    collapsed: meta.collapsed.filter(item => item !== name),
  };
}

export function pruneEmptyFolder(meta: SidebarFolderMeta, name: string): SidebarFolderMeta {
  return { ...meta, emptyFolders: meta.emptyFolders.filter(item => item !== name) };
}

export function toggleFolderCollapsed(meta: SidebarFolderMeta, name: string): SidebarFolderMeta {
  const collapsed = meta.collapsed.includes(name)
    ? meta.collapsed.filter(item => item !== name)
    : [...meta.collapsed, name];
  return { ...meta, collapsed };
}

export function moveFolderInOrder(
  meta: SidebarFolderMeta,
  currentNames: readonly string[],
  name: string,
  direction: 'up' | 'down',
): SidebarFolderMeta {
  const list = currentNames.slice();
  const index = list.indexOf(name);
  if (index === -1) return meta;
  const next = direction === 'up' ? index - 1 : index + 1;
  if (next < 0 || next >= list.length) return meta;
  [list[index], list[next]] = [list[next], list[index]];
  return { ...meta, folderOrder: list };
}

function toEntry(
  account: AccountDto,
  groupName: string | null,
  pinned: boolean,
  sortOrder: number,
): AccountOrganizationDto {
  return {
    accountId: account.id,
    tags: [...(account.tags ?? [])],
    groupName,
    pinned,
    sortOrder: Math.min(100_000, Math.max(0, sortOrder)),
  };
}

function serializeFullOrganization(
  allAccounts: readonly AccountDto[],
  folderOrder: readonly string[],
  buckets: Map<string | null, AccountDto[]>,
  overrides: Map<string, { groupName: string | null; pinned: boolean }>,
): AccountOrganizationDto[] {
  const entries: AccountOrganizationDto[] = [];
  let cursor = 0;
  const appendBucket = (key: string | null) => {
    const items = buckets.get(key) ?? [];
    for (const account of items) {
      const patch = overrides.get(account.id);
      const groupName = patch ? patch.groupName : normalizeGroupName(account.groupName);
      const pinned = patch ? patch.pinned : Boolean(account.pinned);
      entries.push(toEntry(account, groupName, pinned, cursor));
      cursor += 10;
    }
  };
  for (const folder of folderOrder) appendBucket(folder);
  appendBucket(null);
  const hibernated = sortAccounts(allAccounts.filter(account => account.hibernated));
  for (const account of hibernated) {
    const patch = overrides.get(account.id);
    const groupName = patch ? patch.groupName : normalizeGroupName(account.groupName);
    const pinned = patch ? patch.pinned : Boolean(account.pinned);
    entries.push(toEntry(account, groupName, pinned, cursor));
    cursor += 10;
  }
  return entries;
}

function splitActiveBuckets(
  allAccounts: readonly AccountDto[],
  meta: SidebarFolderMeta,
): { folderNames: string[]; buckets: Map<string | null, AccountDto[]> } {
  const active = sortAccounts(allAccounts.filter(account => !account.hibernated));
  const folderNames = collectFolderNames(active, meta);
  const buckets = new Map<string | null, AccountDto[]>();
  for (const name of folderNames) buckets.set(name, []);
  buckets.set(null, []);
  for (const account of active) {
    const group = normalizeGroupName(account.groupName);
    if (group && buckets.has(group)) buckets.get(group)!.push(account);
    else buckets.get(null)!.push(account);
  }
  return { folderNames, buckets };
}

function sameVisualOrder(
  before: AccountOrganizationDto[],
  after: AccountOrganizationDto[],
): boolean {
  if (before.length !== after.length) return false;
  return before.every((entry, idx) => {
    const other = after[idx];
    return entry.accountId === other.accountId
      && entry.groupName === other.groupName
      && entry.pinned === other.pinned;
  });
}

function resolveDropPinned(
  moved: AccountDto,
  prev: AccountDto | undefined,
  next: AccountDto | undefined,
): boolean {
  if (prev?.pinned && next?.pinned) return true;
  if (prev && !prev.pinned) return false;
  if (!prev && next?.pinned) return true;
  return Boolean(moved.pinned);
}

export function buildReorderOrganization(
  allAccounts: readonly AccountDto[],
  meta: SidebarFolderMeta,
  movedId: string,
  target: AccountDropTarget,
): AccountOrganizationDto[] | null {
  const moved = allAccounts.find(account => account.id === movedId && !account.hibernated);
  if (!moved) return null;

  const { folderNames, buckets } = splitActiveBuckets(allAccounts, meta);
  const baseline = serializeFullOrganization(allAccounts, folderNames, buckets, new Map());

  const sourceKey = (() => {
    const group = normalizeGroupName(moved.groupName);
    return group && buckets.has(group) ? group : null;
  })();

  let targetKey: string | null = null;
  let insertIndex = 0;

  if (target.kind === 'account') {
    if (target.targetId === movedId) return null;
    const dest = allAccounts.find(account => account.id === target.targetId && !account.hibernated);
    if (!dest) return null;
    const destGroup = normalizeGroupName(dest.groupName);
    targetKey = destGroup && buckets.has(destGroup) ? destGroup : null;
    const destList = buckets.get(targetKey)!.filter(item => item.id !== movedId);
    const destIdx = destList.findIndex(item => item.id === dest.id);
    if (destIdx === -1) return null;
    insertIndex = target.position === 'before' ? destIdx : destIdx + 1;
  } else if (target.kind === 'folder') {
    if (!buckets.has(target.folderName)) return null;
    targetKey = target.folderName;
    const destList = buckets.get(targetKey)!.filter(item => item.id !== movedId);
    insertIndex = destList.length;
  } else {
    targetKey = null;
    const destList = buckets.get(null)!.filter(item => item.id !== movedId);
    insertIndex = destList.length;
  }

  const sourceList = buckets.get(sourceKey)!;
  const fromIdx = sourceList.findIndex(item => item.id === movedId);
  if (fromIdx === -1) return null;
  sourceList.splice(fromIdx, 1);

  const destList = buckets.get(targetKey)!;
  const clamped = Math.max(0, Math.min(destList.length, insertIndex));
  const prev = destList[clamped - 1];
  const next = destList[clamped];
  const nextPinned = target.kind === 'account'
    ? resolveDropPinned(moved, prev, next)
    : target.kind === 'root-end'
      ? false
      : prev ? Boolean(prev.pinned) : Boolean(moved.pinned);
  destList.splice(clamped, 0, moved);

  const overrides = new Map<string, { groupName: string | null; pinned: boolean }>();
  overrides.set(moved.id, { groupName: targetKey, pinned: nextPinned });
  const result = serializeFullOrganization(allAccounts, folderNames, buckets, overrides);
  return sameVisualOrder(baseline, result) ? null : result;
}

export function buildKeyboardMoveOrganization(
  allAccounts: readonly AccountDto[],
  meta: SidebarFolderMeta,
  accountId: string,
  direction: 'up' | 'down',
  visibleIds: readonly string[],
): AccountOrganizationDto[] | null {
  const idx = visibleIds.indexOf(accountId);
  if (idx === -1) return null;
  const neighborIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (neighborIdx < 0 || neighborIdx >= visibleIds.length) return null;
  return buildReorderOrganization(allAccounts, meta, accountId, {
    kind: 'account',
    targetId: visibleIds[neighborIdx],
    position: direction === 'up' ? 'before' : 'after',
  });
}

export function buildRenameFolderOrganization(
  allAccounts: readonly AccountDto[],
  oldName: string,
  newName: string,
): AccountOrganizationDto[] | null {
  const trimmed = newName.trim();
  if (!trimmed || trimmed === oldName) return null;
  let changed = false;
  const ordered = sortAccounts(allAccounts);
  const entries = ordered.map((account, idx) => {
    const group = normalizeGroupName(account.groupName);
    const nextGroup = group === oldName ? (changed = true, trimmed) : group;
    return toEntry(account, nextGroup, Boolean(account.pinned), idx * 10);
  });
  return changed ? entries : null;
}

export function buildDissolveFolderOrganization(
  allAccounts: readonly AccountDto[],
  folderName: string,
): AccountOrganizationDto[] | null {
  let changed = false;
  const ordered = sortAccounts(allAccounts);
  const entries = ordered.map((account, idx) => {
    const group = normalizeGroupName(account.groupName);
    const nextGroup = group === folderName ? (changed = true, null) : group;
    return toEntry(account, nextGroup, Boolean(account.pinned), idx * 10);
  });
  return changed ? entries : null;
}

export function buildMoveAccountToFolderOrganization(
  allAccounts: readonly AccountDto[],
  meta: SidebarFolderMeta,
  accountId: string,
  targetFolder: string | null,
): AccountOrganizationDto[] | null {
  const account = allAccounts.find(item => item.id === accountId);
  if (!account) return null;
  const normalizedTarget = normalizeGroupName(targetFolder);
  if (normalizeGroupName(account.groupName) === normalizedTarget) return null;
  const nextMeta = normalizedTarget ? addEmptyFolder(meta, normalizedTarget) : meta;
  const { folderNames, buckets } = splitActiveBuckets(allAccounts, nextMeta);
  if (!account.hibernated) {
    const sourceGroup = normalizeGroupName(account.groupName);
    const sourceKey = sourceGroup && buckets.has(sourceGroup) ? sourceGroup : null;
    const sourceList = buckets.get(sourceKey)!;
    const fromIdx = sourceList.findIndex(item => item.id === accountId);
    if (fromIdx !== -1) sourceList.splice(fromIdx, 1);
    const targetKey = normalizedTarget && buckets.has(normalizedTarget) ? normalizedTarget : null;
    buckets.get(targetKey)!.push(account);
  }
  const overrides = new Map<string, { groupName: string | null; pinned: boolean }>();
  overrides.set(account.id, { groupName: normalizedTarget, pinned: Boolean(account.pinned) });
  return serializeFullOrganization(allAccounts, folderNames, buckets, overrides);
}
