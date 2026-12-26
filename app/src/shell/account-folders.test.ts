import { describe, expect, it } from 'vitest';
import type { AccountDto } from '../../contracts/workspace';
import {
  FOLDERS_STORAGE_KEY,
  addEmptyFolder,
  buildDissolveFolderOrganization,
  buildKeyboardMoveOrganization,
  buildMoveAccountToFolderOrganization,
  buildRenameFolderOrganization,
  buildReorderOrganization,
  buildSidebarTree,
  loadFolderMeta,
  moveFolderInOrder,
  pruneEmptyFolder,
  removeFolderMeta,
  renameFolderMeta,
  saveFolderMeta,
  toggleFolderCollapsed,
  validateFolderName,
  type SidebarFolderMeta,
} from './account-folders';

function makeAccount(id: string, patch: Partial<AccountDto> = {}): AccountDto {
  return {
    id,
    name: `账号${id}`,
    note: '',
    lastUsedAt: 1000,
    accountIdentifier: `${id}@example.test`,
    tags: [],
    groupName: null,
    pinned: false,
    sortOrder: 0,
    hibernated: false,
    ...patch,
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    dump: () => data.get(FOLDERS_STORAGE_KEY) ?? null,
  };
}

describe('account-folders', () => {
  it('loads and saves folder meta safely with malformed JSON fallback', () => {
    const broken = memoryStorage({ [FOLDERS_STORAGE_KEY]: '{not-json' });
    expect(loadFolderMeta(broken)).toEqual({ emptyFolders: [], folderOrder: [], collapsed: [] });

    const invalidFields = memoryStorage({
      [FOLDERS_STORAGE_KEY]: JSON.stringify({
        emptyFolders: ['  工作  ', '工作', '', 'bad\nname', 123, 'x'.repeat(65)],
        folderOrder: ['工作', '生图'],
        collapsed: ['生图'],
      }),
    });
    expect(loadFolderMeta(invalidFields)).toEqual({
      emptyFolders: ['工作'],
      folderOrder: ['工作', '生图'],
      collapsed: ['生图'],
    });

    const store = memoryStorage();
    saveFolderMeta({ emptyFolders: ['空组'], folderOrder: ['空组'], collapsed: ['空组'] }, store);
    expect(loadFolderMeta(store)).toEqual({ emptyFolders: ['空组'], folderOrder: ['空组'], collapsed: ['空组'] });
  });

  it('validates folder names against empty, length, control chars and duplicates', () => {
    expect(validateFolderName('   ', [])).toMatchObject({ ok: false });
    expect(validateFolderName('a'.repeat(65), [])).toMatchObject({ ok: false });
    expect(validateFolderName('bad\tname', [])).toMatchObject({ ok: false });
    expect(validateFolderName('生图组', ['生图组'])).toMatchObject({ ok: false });
    expect(validateFolderName('生图组', ['生图组'], '生图组')).toEqual({ ok: true, name: '生图组' });
    expect(validateFolderName('  视频组  ', ['生图组'])).toEqual({ ok: true, name: '视频组' });
  });

  it('keeps flat root layout when no folders exist', () => {
    const accounts = [
      makeAccount('b', { sortOrder: 20 }),
      makeAccount('a', { sortOrder: 10, pinned: true }),
    ];
    const tree = buildSidebarTree(accounts, { emptyFolders: [], folderOrder: [], collapsed: [] }, '');
    expect(tree.hasAnyFolder).toBe(false);
    expect(tree.folders).toEqual([]);
    expect(tree.rootAccounts.map(item => item.id)).toEqual(['a', 'b']);
    expect(tree.visibleAccountIds).toEqual(['a', 'b']);
  });

  it('aggregates folders, preserves empty folders, hides hibernated and auto-expands on search', () => {
    const accounts = [
      makeAccount('a', { groupName: '生图', sortOrder: 10, tags: ['精选'] }),
      makeAccount('b', { groupName: '生图', sortOrder: 20 }),
      makeAccount('c', { groupName: null, sortOrder: 30 }),
      makeAccount('h', { groupName: '休眠中组', hibernated: true, sortOrder: 40 }),
    ];
    const meta: SidebarFolderMeta = { emptyFolders: ['空组'], folderOrder: ['空组', '生图'], collapsed: ['生图'] };

    const normal = buildSidebarTree(accounts, meta, '');
    expect(normal.hasAnyFolder).toBe(true);
    expect(normal.folders.map(f => [f.name, f.collapsed, f.totalCount, f.isEmpty])).toEqual([
      ['空组', false, 0, true],
      ['生图', true, 2, false],
    ]);
    expect(normal.rootAccounts.map(item => item.id)).toEqual(['c']);
    expect(normal.visibleAccountIds).toEqual(['c']);

    const byFolderName = buildSidebarTree(accounts, meta, '生图');
    expect(byFolderName.folders.map(f => [f.name, f.collapsed, f.accounts.length])).toEqual([
      ['生图', false, 2],
    ]);

    const byTag = buildSidebarTree(accounts, meta, '精选');
    expect(byTag.folders.map(f => [f.name, f.collapsed, f.accounts.map(a => a.id)])).toEqual([
      ['生图', false, ['a']],
    ]);
    expect(byTag.rootAccounts).toEqual([]);
  });

  it('reorders freely across pinned boundary without hard wall and preserves hibernated accounts', () => {
    const accounts = [
      makeAccount('p1', { pinned: true, sortOrder: 0 }),
      makeAccount('p2', { pinned: true, sortOrder: 10 }),
      makeAccount('n1', { pinned: false, sortOrder: 20 }),
      makeAccount('n2', { pinned: false, sortOrder: 30 }),
      makeAccount('hib', { pinned: false, sortOrder: 40, hibernated: true, groupName: '归档', tags: ['保留'] }),
    ];
    const meta: SidebarFolderMeta = { emptyFolders: [], folderOrder: [], collapsed: [] };

    // Drag unpinned n2 between p1 and p2 -> automatically becomes pinned!
    const toPinned = buildReorderOrganization(accounts, meta, 'n2', { kind: 'account', targetId: 'p2', position: 'before' });
    expect(toPinned).not.toBeNull();
    expect(toPinned!.length).toBe(accounts.length);
    expect(toPinned!.map(e => e.accountId)).toEqual(['p1', 'n2', 'p2', 'n1', 'hib']);
    expect(toPinned!.find(e => e.accountId === 'n2')?.pinned).toBe(true);
    expect(toPinned!.find(e => e.accountId === 'hib')).toMatchObject({ groupName: '归档', tags: ['保留'] });

    // Drag pinned p1 after n1 -> automatically unpins!
    const toUnpinned = buildReorderOrganization(accounts, meta, 'p1', { kind: 'account', targetId: 'n1', position: 'after' });
    expect(toUnpinned!.map(e => e.accountId)).toEqual(['p2', 'n1', 'p1', 'n2', 'hib']);
    expect(toUnpinned!.find(e => e.accountId === 'p1')?.pinned).toBe(false);

    // No-op drop returns null.
    expect(buildReorderOrganization(accounts, meta, 'p1', { kind: 'account', targetId: 'p1', position: 'before' })).toBeNull();
    expect(buildReorderOrganization(accounts, meta, 'p1', { kind: 'account', targetId: 'p2', position: 'before' })).toBeNull();
  });

  it('supports dragging into folder, out to root-end and keyboard move', () => {
    const accounts = [
      makeAccount('a', { groupName: null, sortOrder: 0 }),
      makeAccount('b', { groupName: '工作', sortOrder: 10 }),
    ];
    const meta = addEmptyFolder({ emptyFolders: [], folderOrder: [], collapsed: [] }, '新建空组');

    const intoEmpty = buildReorderOrganization(accounts, meta, 'a', { kind: 'folder', folderName: '新建空组' });
    expect(intoEmpty!.find(e => e.accountId === 'a')?.groupName).toBe('新建空组');

    const backRoot = buildReorderOrganization(accounts, meta, 'b', { kind: 'root-end' });
    expect(backRoot!.find(e => e.accountId === 'b')).toMatchObject({ groupName: null, pinned: false });

    const kb = buildKeyboardMoveOrganization(accounts, meta, 'a', 'down', ['b', 'a']);
    expect(kb).toBeNull();
    const kbUp = buildKeyboardMoveOrganization(accounts, meta, 'a', 'up', ['b', 'a']);
    expect(kbUp!.find(e => e.accountId === 'a')?.groupName).toBe('工作');
  });

  it('renames, dissolves (including hibernated accounts) and updates folder meta helpers', () => {
    const accounts = [
      makeAccount('a', { groupName: '旧组', tags: ['t1'] }),
      makeAccount('h', { groupName: '旧组', hibernated: true }),
      makeAccount('b', { groupName: '他组' }),
    ];
    const renamed = buildRenameFolderOrganization(accounts, '旧组', '新组')!;
    expect(renamed.filter(e => e.groupName === '新组').map(e => e.accountId).sort()).toEqual(['a', 'h']);
    expect(renamed.find(e => e.accountId === 'a')?.tags).toEqual(['t1']);

    const dissolved = buildDissolveFolderOrganization(accounts, '旧组')!;
    expect(dissolved.length).toBe(3);
    expect(dissolved.filter(e => e.groupName === null).map(e => e.accountId).sort()).toEqual(['a', 'h']);

    const moved = buildMoveAccountToFolderOrganization(accounts, { emptyFolders: [], folderOrder: [], collapsed: [] }, 'b', '空组')!;
    expect(moved.find(e => e.accountId === 'b')?.groupName).toBe('空组');

    let meta: SidebarFolderMeta = { emptyFolders: ['旧组'], folderOrder: ['旧组', '他组'], collapsed: ['旧组'] };
    meta = renameFolderMeta(meta, '旧组', '新组');
    expect(meta).toEqual({ emptyFolders: ['新组'], folderOrder: ['新组', '他组'], collapsed: ['新组'] });
    meta = moveFolderInOrder(meta, ['新组', '他组'], '新组', 'down');
    expect(meta.folderOrder).toEqual(['他组', '新组']);
    meta = toggleFolderCollapsed(meta, '新组');
    expect(meta.collapsed).toEqual([]);
    meta = pruneEmptyFolder(meta, '新组');
    expect(meta.emptyFolders).toEqual([]);
    meta = removeFolderMeta(meta, '他组');
    expect(meta.folderOrder).toEqual(['新组']);
  });
});
