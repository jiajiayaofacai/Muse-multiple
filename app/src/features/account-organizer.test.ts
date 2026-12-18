// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountDto } from '../../contracts/workspace';
import { createAccountOrganizer, type AccountOrganization, type AccountOrganizerBridge } from './account-organizer';

const accounts: AccountDto[] = [
  { id: 'a', name: 'Alpha', note: 'first', lastUsedAt: 0, tags: ['old'], groupName: null, pinned: false, sortOrder: 0 },
  { id: 'b', name: 'Beta', note: '', lastUsedAt: 0, tags: [], groupName: '组', pinned: true, sortOrder: 1 },
];
const entries: AccountOrganization[] = accounts.map((account, index) => ({
  accountId: account.id,
  tags: account.tags ?? [],
  groupName: account.groupName ?? null,
  pinned: account.pinned ?? false,
  sortOrder: index,
}));
const bridge = {
  load: vi.fn(async () => ({ revision: 1, entries })),
  save: vi.fn(async (value: AccountOrganization[]) => ({ revision: 2, entries: value })),
} satisfies AccountOrganizerBridge;
let host: HTMLDivElement;
let page: ReturnType<typeof createAccountOrganizer> | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:backup');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => {
  page?.dispose();
  page = undefined;
  host.remove();
  vi.restoreAllMocks();
});
async function mount(nextAccounts = accounts) {
  page = createAccountOrganizer(host, bridge);
  await page.show(nextAccounts);
  return host;
}
function row(id: string) { return host.querySelector<HTMLElement>(`[data-account-id="${id}"]`)!; }

describe('本机账号整理与非敏感备份', () => {
  it('展示置顶排序；过滤与重绘保留未保存编辑', async () => {
    await mount();
    expect(bridge.load).toHaveBeenCalledOnce();
    expect(host.querySelector('.account-organizer-row')?.getAttribute('data-account-id')).toBe('b');
    const tags = row('a').querySelector<HTMLInputElement>('[data-org-tags]')!;
    tags.value = 'work, muse';
    tags.dispatchEvent(new Event('input', { bubbles: true }));
    const filter = host.querySelector<HTMLInputElement>('[data-org-filter]')!;
    filter.value = 'Beta';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(row('a').querySelector<HTMLInputElement>('[data-org-tags]')!.value).toBe('work, muse');
    expect(row('a').dataset.accountId).toBe('a');
  });

  it('筛选后仍保存全量账号的验证字段', async () => {
    await mount();
    const filter = host.querySelector<HTMLInputElement>('[data-org-filter]')!;
    filter.value = 'Alpha';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    row('a').querySelector<HTMLInputElement>('[data-org-tags]')!.value = 'work, muse';
    row('a').querySelector<HTMLInputElement>('[data-org-group]')!.value = '创作';
    row('a').querySelector<HTMLInputElement>('[data-org-pinned]')!.checked = true;
    row('a').querySelector<HTMLInputElement>('[data-org-order]')!.value = '7';
    host.querySelector<HTMLButtonElement>('[data-org-save]')!.click();
    await vi.waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
    const saved = bridge.save.mock.calls[0]![0];
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ accountId: 'a', tags: ['work', 'muse'], groupName: '创作', pinned: true, sortOrder: 7 });
    expect(host.textContent).toContain('已保存到本机');
  });

  it('导出严格白名单且不含凭据、Profile 或代理字段', async () => {
    await mount();
    host.querySelector<HTMLButtonElement>('[data-org-export]')!.click();
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0]![0] as Blob;
    const parsed = JSON.parse(await blob.text());
    expect(parsed.version).toBe(1);
    expect(Object.keys(parsed.entries[0]).sort()).toEqual(['accountId', 'groupName', 'pinned', 'sortOrder', 'tags']);
    expect(JSON.stringify(parsed)).not.toMatch(/cookie|token|profile|proxy/i);
  });

  it('导入先预览再确认，仅覆盖 incoming 账号并拒绝额外字段/未知账号', async () => {
    await mount();
    const input = host.querySelector<HTMLInputElement>('[data-org-file]')!;
    const setFile = (value: unknown) => Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File([JSON.stringify(value)], 'backup.json', { type: 'application/json' })],
    });
    setFile({ version: 1, entries: [{ ...entries[0]!, tags: ['imported'] }] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.querySelector('[data-org-confirm-import]')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-org-confirm-import]')!.click();
    expect(bridge.save).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('[data-org-save]')!.click();
    await vi.waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
    expect(bridge.save.mock.calls[0]![0]).toHaveLength(2);
    expect(bridge.save.mock.calls[0]![0].find(item => item.accountId === 'b')).toMatchObject({ groupName: '组', pinned: true });

    setFile({ version: 1, entries: [{ ...entries[0]!, cookie: 'secret' }] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.textContent).toContain('内容无效'));
    setFile({ version: 1, entries: [{ ...entries[0]!, accountId: 'unknown' }] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.textContent).toContain('未知账号'));
  });

  it('读取失败时禁用写入与导出，HTML 文本不会执行', async () => {
    vi.mocked(bridge.load).mockRejectedValueOnce(new Error('offline'));
    const hostile = [{ ...accounts[0]!, name: '<img src=x>', note: '<script>x</script>' }];
    page = createAccountOrganizer(host, bridge);
    await page.show(hostile);
    expect(host.querySelector('img,script')).toBeNull();
    expect(host.textContent).toContain('<img src=x>');
    expect(host.querySelector<HTMLButtonElement>('[data-org-save]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[data-org-export]')!.disabled).toBe(true);
    expect(bridge.save).not.toHaveBeenCalled();
  });

  it('导入文件严格处理畸形、重复、过大和取消，未确认不修改草稿', async () => {
    await mount();
    const input = host.querySelector<HTMLInputElement>('[data-org-file]')!;
    const setFile = (file: File) => Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    const json = (value: unknown) => new File([JSON.stringify(value)], 'backup.json', { type: 'application/json' });
    setFile(new File(['{'], 'bad.json', { type: 'application/json' }));
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.textContent).toContain('内容无效'));
    setFile(json({ version: 1, entries: [entries[0], entries[0]] }));
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.textContent).toContain('内容无效'));
    setFile(new File([' '.repeat(256 * 1024 + 1)], 'large.json', { type: 'application/json' }));
    input.dispatchEvent(new Event('change'));
    expect(host.textContent).toContain('超过 256 KiB');
    setFile(json({ version: 1, entries: [{ ...entries[0]!, tags: ['tag', 'tag'] }] }));
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.textContent).toContain('内容无效'));
    setFile(json({ version: 1, entries: [{ ...entries[0]!, tags: ['cancelled'] }] }));
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.querySelector('[data-org-confirm-import]')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-org-cancel-import]')!.click();
    expect(bridge.save).not.toHaveBeenCalled();
    expect(host.textContent).toContain('已取消导入');
  });

  it('打开账号回调只返回稳定的已知 ID', async () => {
    let activated = '';
    page = createAccountOrganizer(host, bridge, id => { activated = id; });
    await page.show(accounts);
    host.querySelector<HTMLButtonElement>('[data-org-activate="a"]')!.click();
    expect(activated).toBe('a');
  });
});
