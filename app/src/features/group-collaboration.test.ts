// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountDto } from '../../contracts/workspace';
import type { CollaborationGroup, GroupMessagePreview } from '../../contracts/feature-expansion';
import type { NativeBridge } from '../bridge/native';
import { createGroupCollaborationPage } from './group-collaboration';

const accounts: AccountDto[] = [
  { id: 'account-a', name: 'Alpha', note: '', lastUsedAt: 0 },
  { id: 'account-b', name: 'Beta', note: '', lastUsedAt: 0 },
];
const group: CollaborationGroup = {
  id: 'group-1', name: '评审组', sharedContext: '只用于本轮评审',
  members: [{ accountId: 'account-a', role: '审查风险' }, { accountId: 'account-b', role: '总结建议' }],
  createdAt: 1, updatedAt: 1,
};
const preview: GroupMessagePreview = {
  accountId: 'account-a', accountName: 'Alpha', role: '审查风险', prompt: '共同背景：只用于本轮评审\n\n本轮分工：审查风险\n\n请按以上背景和分工回答：\n检查方案',
};
const genericError = '原生操作未完成。请查看控制台中的安全诊断，或重新启动应用后重试。';
type GroupBridge = Pick<NativeBridge, 'groups' | 'saveGroup' | 'deleteGroup' | 'prepareGroupMessages' | 'prepareGroupDelivery' | 'sendGroupDelivery'>;
const cleanups: (() => void)[] = [];
const originalConfirm = Object.getOwnPropertyDescriptor(window, 'confirm');
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
beforeEach(() => { window.confirm = vi.fn().mockReturnValue(false); });
afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup());
  vi.restoreAllMocks();
  if (originalConfirm) Object.defineProperty(window, 'confirm', originalConfirm);
  else Reflect.deleteProperty(window, 'confirm');
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

function query<T extends HTMLElement = HTMLElement>(host: HTMLElement, selector: string): T {
  const element = host.querySelector<T>(selector);
  expect(element, selector).not.toBeNull();
  return element!;
}
function setValue(host: HTMLElement, name: string, value: string, event = 'input') {
  const element = query<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(host, `[name="${name}"]`);
  element.value = value;
  element.dispatchEvent(new Event(event, { bubbles: true }));
}
function check(host: HTMLElement, name: string, value: string, checked: boolean) {
  const element = query<HTMLInputElement>(host, `input[name="${name}"][value="${value}"]`);
  element.checked = checked;
  element.dispatchEvent(new Event('change', { bubbles: true }));
}
function submit(host: HTMLElement, selector: string) {
  query<HTMLFormElement>(host, selector).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
function mount(overrides: Partial<GroupBridge> = {}, nextAccounts = accounts, openAccount = vi.fn()) {
  const bridge = {
    groups: vi.fn().mockResolvedValue([structuredClone(group)]),
    saveGroup: vi.fn().mockImplementation(async (saved: CollaborationGroup) => [saved]),
    deleteGroup: vi.fn().mockResolvedValue([]),
    prepareGroupMessages: vi.fn().mockResolvedValue([structuredClone(preview)]),
    prepareGroupDelivery: vi.fn().mockResolvedValue({ id: 'delivery-1', accountId: preview.accountId, accountName: preview.accountName, tabId: 'tab-a', destination: 'https://muse.ai/thread/synthetic', prompt: preview.prompt, expiresAt: Date.now() + 60_000 }),
    sendGroupDelivery: vi.fn().mockResolvedValue({ id: 'delivery-1', status: 'dispatched' }),
    ...overrides,
  };
  const host = document.createElement('div');
  document.body.append(host);
  const page = createGroupCollaborationPage(host, bridge as unknown as NativeBridge, openAccount);
  cleanups.push(() => { page.dispose(); host.remove(); });
  page.show(nextAccounts);
  return { host, page, bridge, openAccount };
}
async function loaded(overrides: Partial<GroupBridge> = {}, nextAccounts = accounts, openAccount = vi.fn()) {
  const result = mount(overrides, nextAccounts, openAccount);
  await vi.waitFor(() => expect(query(result.host, '.feature-notice').textContent).toBe('共享背景不会自动附加到其他账号或对话。'));
  return result;
}
async function pageFor(bridge: Partial<GroupBridge> = {}, nextAccounts = accounts, openAccount = vi.fn()) {
  const result = await loaded(bridge, nextAccounts, openAccount);
  setValue(result.host, 'groupId', group.id, 'change');
  return result;
}
function installClipboard(writeText?: (text: string) => Promise<void>) {
  const clipboard = writeText ? { writeText } : {};
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
}

describe('协作组存储、成员和分工', () => {
  it('无组显示新建状态；无账号时禁用保存并提示空成员', async () => {
    const { host } = await loaded({ groups: vi.fn().mockResolvedValue([]) }, []);
    expect(query<HTMLSelectElement>(host, '[name="groupId"]').options).toHaveLength(1);
    expect(host.querySelector('[data-group-delete]')).toBeNull();
    expect(host.textContent).toContain('请先添加 Muse 账号。');
    expect(query<HTMLButtonElement>(host, '.group-edit-form [type="submit"]').disabled).toBe(true);
    expect(query<HTMLButtonElement>(host, '.group-message-form [type="submit"]').disabled).toBe(true);
  });

  it('新建协作组校验名称与成员；保存时裁剪组名、共享背景和角色', async () => {
    const saveGroup = vi.fn().mockImplementation(async (saved: CollaborationGroup) => [saved]);
    const { host } = await loaded({ groups: vi.fn().mockResolvedValue([]), saveGroup });
    setValue(host, 'name', '   ');
    check(host, 'member', 'account-a', true);
    submit(host, '.group-edit-form');
    expect(query(host, '.feature-notice').textContent).toBe('请填写组名并至少选择一个成员。');
    expect(saveGroup).not.toHaveBeenCalled();
    setValue(host, 'name', '  新建评审  ');
    setValue(host, 'context', '  共享背景  ');
    setValue(host, 'role-account-a', '  检查风险  ');
    submit(host, '.group-edit-form');
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('协作组已保存到本机。'));
    expect(saveGroup).toHaveBeenCalledOnce();
    expect(saveGroup.mock.calls[0][0]).toMatchObject({
      id: expect.any(String), name: '新建评审', sharedContext: '共享背景',
      members: [{ accountId: 'account-a', role: '检查风险' }], createdAt: expect.any(Number), updatedAt: expect.any(Number),
    });
    expect(query<HTMLSelectElement>(host, '[name="groupId"]').value).toBe(saveGroup.mock.calls[0][0].id);
    expect(query<HTMLInputElement>(host, '[name="role-account-a"]').value).toBe('检查风险');
  });

  it('修改并保存成员、角色与共享背景；保存成功后新背景和分工用于预览', async () => {
    const updated = { ...group, name: '评审组 2', sharedContext: '仅看发布风险', members: [{ accountId: 'account-a', role: '确认发布风险' }] };
    const saveGroup = vi.fn().mockResolvedValue([updated]);
    const prepare = vi.fn().mockResolvedValue([{ ...preview, role: '确认发布风险', prompt: '共同背景：仅看发布风险\n\n本轮分工：确认发布风险\n\n请按以上背景和分工回答：\n检查发布' }]);
    const { host, bridge } = await pageFor({ saveGroup, prepareGroupMessages: prepare });
    setValue(host, 'name', '  评审组 2  ');
    setValue(host, 'context', '  仅看发布风险  ');
    setValue(host, 'role-account-a', '  确认发布风险  ');
    check(host, 'member', 'account-b', false);
    expect(query<HTMLInputElement>(host, '[name="role-account-b"]').disabled).toBe(true);
    submit(host, '.group-edit-form');
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('协作组已保存到本机。'));
    expect(saveGroup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: 'group-1', name: '评审组 2', sharedContext: '仅看发布风险',
      members: [{ accountId: 'account-a', role: '确认发布风险' }], createdAt: 1,
    }));
    expect(query<HTMLInputElement>(host, '[name="member"][value="account-b"]').checked).toBe(false);
    expect(query(host, '.group-recipient-list').textContent).toContain('Alpha · 确认发布风险');
    setValue(host, 'message', '检查发布 @{Alpha}');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledWith('group-1', '检查发布 @{Alpha}', ['account-a']));
    expect(host.querySelector('.group-preview pre')?.textContent).toContain('共同背景：仅看发布风险');
    expect(host.querySelector('.group-preview pre')?.textContent).toContain('确认发布风险');
    expect(bridge).not.toHaveProperty('sendGroupMessage');
  });

  it('成员切换会同步目标集合；尝试基于未保存成员/背景生成预览会被阻止', async () => {
    const prepare = vi.fn().mockResolvedValue([preview]);
    const { host } = await pageFor({ prepareGroupMessages: prepare });
    setValue(host, 'context', '尚未保存的背景');
    setValue(host, 'message', '检查方案');
    submit(host, '.group-message-form');
    expect(query(host, '.feature-notice').textContent).toBe('请先保存协作组的背景、成员和分工，再准备本轮消息。');
    expect(prepare).not.toHaveBeenCalled();
    submit(host, '.group-edit-form');
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('协作组已保存到本机。'));
    check(host, 'recipient', 'account-b', false);
    setValue(host, 'message', '检查方案');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledWith('group-1', '检查方案', ['account-a']));
  });

  it('删除取消无副作用；确认后删除所选组并重置草稿', async () => {
    const deleteGroup = vi.fn().mockResolvedValue([]);
    const { host } = await pageFor({ deleteGroup });
    setValue(host, 'name', '未保存草稿');
    const confirm = vi.mocked(window.confirm);
    query<HTMLButtonElement>(host, '[data-group-delete]').click();
    expect(confirm).toHaveBeenCalledWith('删除本机协作组及其共享背景和分工？账号浏览资料不会受到影响。');
    expect(deleteGroup).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    query<HTMLButtonElement>(host, '[data-group-delete]').click();
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('协作组已删除。'));
    expect(deleteGroup).toHaveBeenCalledExactlyOnceWith('group-1');
    expect(host.querySelector('[data-group-delete]')).toBeNull();
    expect(query<HTMLSelectElement>(host, '[name="groupId"]').value).toBe('');
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('');
    expect(query<HTMLTextAreaElement>(host, '[name="context"]').value).toBe('');
    expect(query<HTMLInputElement>(host, '[name="member"][value="account-a"]').checked).toBe(false);
  });
});

describe('协作提示、提及与预览动作', () => {
  it('唯一 @ 成员只生成目标预览，使用保存共享背景/角色并不发送消息', async () => {
    const prepare = vi.fn().mockResolvedValue([preview]);
    const { host, bridge } = await pageFor({ prepareGroupMessages: prepare });
    const message = query<HTMLTextAreaElement>(host, '[name="message"]');
    message.value = '检查方案 @{Alpha}';
    message.dispatchEvent(new Event('input', { bubbles: true }));
    expect(query(host, '.group-mention-status').textContent).toContain('本轮将只准备给 Alpha');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledWith(group.id, '检查方案 @{Alpha}', ['account-a']));
    expect(query(host, '.feature-notice').textContent).toContain('逐个复制并由你手动发送');
    expect(host.querySelectorAll('[data-group-copy]')).toHaveLength(1);
    expect(host.querySelector('[data-group-copy]')?.getAttribute('data-group-copy')).toBe('account-a');
    expect(bridge).not.toHaveProperty('sendGroupMessage');
  });

  it('未知、非成员和重名 @ 会显示安全提示并拒绝生成', async () => {
    const prepare = vi.fn().mockResolvedValue([preview]);
    const { host } = await pageFor({ prepareGroupMessages: prepare });
    for (const [text, expected] of [['问问 @{Unknown}', 'Unknown'], ['问问 @{Gamma}', 'Gamma']] as const) {
      setValue(host, 'message', text);
      expect(query(host, '.group-mention-status').textContent).toContain(expected);
      submit(host, '.group-message-form');
      await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toContain(`未知、重名或不属于此组的 @ 提及：${expected}`));
      expect(prepare).not.toHaveBeenCalled();
    }
    const ambiguousAccounts = [...accounts, { id: 'account-c', name: 'Alpha', note: '', lastUsedAt: 0 }];
    const ambiguous = await pageFor({ prepareGroupMessages: prepare }, ambiguousAccounts);
    setValue(ambiguous.host, 'message', '问问 @{Alpha}');
    submit(ambiguous.host, '.group-message-form');
    await vi.waitFor(() => expect(query(ambiguous.host, '.feature-notice').textContent).toContain('未知、重名或不属于此组的 @ 提及：Alpha'));
    expect(prepare).not.toHaveBeenCalled();
  });

  it('无 @ 时按用户勾选的目标准备；恢复勾选后显示角色和预览安全转义', async () => {
    const unsafePreview = { ...preview, prompt: '<img src=x onerror=alert(1)>\n分工：审查风险' };
    const prepare = vi.fn().mockResolvedValue([unsafePreview]);
    const { host } = await pageFor({ prepareGroupMessages: prepare });
    check(host, 'recipient', 'account-b', false);
    setValue(host, 'message', '检查方案');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledWith('group-1', '检查方案', ['account-a']));
    expect(host.querySelector('.group-preview pre img')).toBeNull();
    expect(query(host, '.group-preview pre').textContent).toBe('<img src=x onerror=alert(1)>\n分工：审查风险');
    expect(query(host, '.group-preview header').textContent).toContain('审查风险');
  });

  it('复制预览只复制对应提示并显示完成状态；复制失败保留手动复制安全说明', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    installClipboard(writeText);
    const { host } = await pageFor();
    setValue(host, 'message', '检查方案 @{Alpha}');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(host.querySelector('[data-group-copy]')).not.toBeNull());
    query<HTMLButtonElement>(host, '[data-group-copy="account-a"]').click();
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toContain('已复制给 Alpha 的提示'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(preview.prompt);
    expect(host.querySelector('[data-group-copy="account-a"]')).not.toBeNull();

    installClipboard(vi.fn().mockRejectedValue(new Error('private clipboard failure')));
    query<HTMLButtonElement>(host, '[data-group-copy="account-a"]').click();
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('无法访问剪贴板；请从预览中手动复制。'));
    expect(host.textContent).not.toContain('private clipboard failure');
    expect(host.querySelector('[data-group-copy="account-a"]')).not.toBeNull();
  });

  it('剪贴板不可用时不给误报成功，预览仍可手动复制', async () => {
    installClipboard();
    const { host } = await pageFor();
    setValue(host, 'message', '检查方案 @{Alpha}');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(host.querySelector('[data-group-copy]')).not.toBeNull());
    query<HTMLButtonElement>(host, '[data-group-copy="account-a"]').click();
    expect(query(host, '.feature-notice').textContent).toBe('无法访问剪贴板；请从预览中手动复制。');
    expect(host.querySelector('[data-group-copy="account-a"]')).not.toBeNull();
    expect(query(host, '.group-preview pre').textContent).toBe(preview.prompt);
  });

  it('打开账号必须确认；取消不切换，确认只打开对应成员而不发送', async () => {
    const openAccount = vi.fn();
    const { host } = await pageFor({}, accounts, openAccount);
    setValue(host, 'message', '检查方案 @{Alpha}');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(host.querySelector('[data-group-open]')).not.toBeNull());
    const confirm = vi.mocked(window.confirm);
    query<HTMLButtonElement>(host, '[data-group-open="account-a"]').click();
    expect(confirm).toHaveBeenCalledWith('切换到「Alpha」的账号网页？工作台不会自动发送消息。');
    expect(openAccount).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    query<HTMLButtonElement>(host, '[data-group-open="account-a"]').click();
    expect(openAccount).toHaveBeenCalledExactlyOnceWith('account-a');
    expect(host.textContent).not.toContain('已发送');
  });
});

describe('协作组失败安全文案、草稿与生命周期', () => {
  it.each(['读取', '保存', '删除', '准备'] as const)('%s失败仅展示安全文案，不泄漏诊断并保留草稿', async action => {
    const failure = { safeMessage: '协作组操作被安全策略阻止。', detail: 'private-secret' };
    const failed = vi.fn().mockRejectedValue(failure);
    const overrides: Partial<GroupBridge> = { groups: vi.fn().mockResolvedValue([structuredClone(group)]) };
    if (action === '读取') overrides.groups = failed;
    if (action === '保存') overrides.saveGroup = failed;
    if (action === '删除') overrides.deleteGroup = failed;
    if (action === '准备') overrides.prepareGroupMessages = failed;
    const { host } = mount(overrides);
    if (action !== '读取') {
      await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('共享背景不会自动附加到其他账号或对话。'));
      setValue(host, 'groupId', group.id, 'change');
      if (action !== '准备') {
        setValue(host, 'name', '未保存组名');
        setValue(host, 'context', '未保存共享背景');
        setValue(host, 'role-account-a', '未保存分工');
      }
      setValue(host, 'message', '未保存消息 @{Alpha}');
      vi.mocked(window.confirm).mockReturnValue(true);
      if (action === '保存') submit(host, '.group-edit-form');
      if (action === '删除') query<HTMLButtonElement>(host, '[data-group-delete]').click();
      if (action === '准备') submit(host, '.group-message-form');
    }
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe(failure.safeMessage));
    expect(failed).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain('private-secret');
    expect(query<HTMLButtonElement>(host, '.group-edit-form [type="submit"]').disabled).toBe(false);
    if (action !== '读取') expect(query<HTMLTextAreaElement>(host, '[name="message"]').value).toBe('未保存消息 @{Alpha}');
    if (action !== '读取' && action !== '准备') {
      expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('未保存组名');
      expect(query<HTMLTextAreaElement>(host, '[name="context"]').value).toBe('未保存共享背景');
      expect(query<HTMLInputElement>(host, '[name="role-account-a"]').value).toBe('未保存分工');
    }
  });

  it('未知原生失败隐藏内部 URL，准备失败时保留本轮草稿', async () => {
    const { host } = await pageFor({ prepareGroupMessages: vi.fn().mockRejectedValue(new Error('https://internal.invalid/?token=secret')) });
    setValue(host, 'message', '新问题');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe(genericError));
    expect(host.textContent).not.toContain('internal.invalid');
    expect(host.textContent).not.toContain('secret');
    expect(host.querySelectorAll('[data-group-copy]')).toHaveLength(0);
    expect(query<HTMLTextAreaElement>(host, '[name="message"]').value).toBe('新问题');
  });

  it.each(['离页返回', '销毁重挂', '切换勾选', '移除账号'] as const)('%s后丢弃迟到的逐成员预览并保留消息草稿', async action => {
    let finish!: (items: GroupMessagePreview[]) => void;
    const pending = new Promise<GroupMessagePreview[]>(resolve => { finish = resolve; });
    const prepareGroupMessages = vi.fn().mockReturnValue(pending);
    const { host, page } = await pageFor({ prepareGroupMessages });
    check(host, 'recipient', 'account-b', false);
    setValue(host, 'message', '检查方案');
    submit(host, '.group-message-form');
    expect(prepareGroupMessages).toHaveBeenCalledExactlyOnceWith(group.id, '检查方案', ['account-a']);
    if (action === '离页返回') { page.hide(); page.show(accounts); }
    if (action === '销毁重挂') { page.dispose(); page.show(accounts); }
    if (action === '切换勾选') { check(host, 'recipient', 'account-a', false); check(host, 'recipient', 'account-b', true); }
    if (action === '移除账号') page.show([accounts[1]]);
    finish([preview]);
    await vi.waitFor(() => expect(query<HTMLTextAreaElement>(host, '[name="message"]').disabled).toBe(false));
    expect(query<HTMLTextAreaElement>(host, '[name="message"]').value).toBe('检查方案');
    expect(host.querySelector('.group-preview')).toBeNull();
    expect(query(host, '.feature-notice').textContent).not.toContain('生成预览');
  });

  it('手动取消勾选立即撤掉原预览，再勾选也要重新生成', async () => {
    const { host, bridge } = await pageFor();
    check(host, 'recipient', 'account-b', false);
    setValue(host, 'message', '检查方案');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(host.querySelector('[data-group-deliver]')).not.toBeNull());
    const oldButton = query<HTMLButtonElement>(host, '[data-group-deliver]');
    check(host, 'recipient', 'account-a', false);
    expect(host.querySelector('.group-preview')).toBeNull();
    check(host, 'recipient', 'account-a', true);
    oldButton.click();
    expect(bridge.prepareGroupDelivery).not.toHaveBeenCalled();
    expect(host.querySelector('.group-preview')).toBeNull();
    expect(query<HTMLTextAreaElement>(host, '[name="message"]').value).toBe('检查方案');
  });

  it('勾选 Beta 时拒绝返回的 Alpha 预览', async () => {
    const { host, bridge } = await pageFor({ prepareGroupMessages: vi.fn().mockResolvedValue([preview]) });
    check(host, 'recipient', 'account-a', false);
    setValue(host, 'message', '检查方案');
    submit(host, '.group-message-form');
    expect(bridge.prepareGroupMessages).toHaveBeenCalledExactlyOnceWith(group.id, '检查方案', ['account-b']);
    await vi.waitFor(() => expect(query<HTMLTextAreaElement>(host, '[name="message"]').disabled).toBe(false));
    expect(host.querySelector('.group-preview')).toBeNull();
    expect(query(host, '.feature-notice').textContent).toContain('请重新生成预览');
  });

  it('账号移除后只能为仍勾选且存在的成员重新生成预览', async () => {
    const beta = { ...preview, accountId: 'account-b', accountName: 'Beta', role: '总结建议', prompt: '总结建议：检查方案' };
    const prepareGroupMessages = vi.fn().mockResolvedValueOnce([preview, beta]).mockResolvedValue([beta]);
    const { host, page, bridge } = await pageFor({ prepareGroupMessages });
    setValue(host, 'message', '检查方案');
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(host.querySelectorAll('.group-preview')).toHaveLength(2));
    const oldButton = query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]');
    page.show([accounts[1]]);
    oldButton.click();
    expect(bridge.prepareGroupDelivery).not.toHaveBeenCalled();
    expect(host.querySelector('.group-preview')).toBeNull();
    submit(host, '.group-message-form');
    expect(prepareGroupMessages).toHaveBeenLastCalledWith(group.id, '检查方案', ['account-b']);
    await vi.waitFor(() => expect(host.querySelector('[data-group-deliver="account-b"]')).not.toBeNull());
  });
});

describe('协作组草稿与忙碌生命周期', () => {
  it.each(['成功', '失败'] as const)('离页期间导入的新组不受旧读取%s影响', async outcome => {
    let resolveOld!: (value: CollaborationGroup[]) => void;
    let rejectOld!: (reason: Error) => void;
    let resolveNew!: (value: CollaborationGroup[]) => void;
    const old = new Promise<CollaborationGroup[]>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    const fresh = new Promise<CollaborationGroup[]>(resolve => { resolveNew = resolve; });
    const groups = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(fresh);
    const { page, host } = mount({ groups });
    const select = () => query<HTMLSelectElement>(host, '[name="groupId"]');
    page.hide();
    host.replaceChildren();
    page.show(accounts);
    page.show(accounts);
    expect(groups).toHaveBeenCalledTimes(2);
    const imported = { ...group, id: 'imported', name: '新导入的组' };
    if (outcome === '成功') {
      resolveNew([imported]);
      await fresh;
      expect(select().textContent).toContain(imported.name);
      resolveOld([group]);
      await old;
    } else {
      rejectOld(new Error('stale'));
      await old.catch(() => undefined);
      expect(select().disabled).toBe(true);
      expect(query(host, '.feature-notice').textContent).not.toBe(genericError);
      resolveNew([imported]);
      await fresh;
    }
    expect(Array.from(select().options, option => option.value)).toEqual(['', imported.id]);
    expect(select().disabled).toBe(false);
  });

  it('输入草稿跨账号列表重渲染及 dispose/remount 保留，重复 show 不重复读取', async () => {
    const { host, page, bridge } = await loaded();
    setValue(host, 'groupId', group.id, 'change');
    setValue(host, 'name', '临时 <草稿>');
    setValue(host, 'context', '只存于本次编辑');
    setValue(host, 'role-account-a', '角色草稿');
    setValue(host, 'message', '问题草稿');
    page.show(accounts);
    expect(bridge.groups).toHaveBeenCalledOnce();
    const renamed = [{ ...accounts[0], name: 'Alpha & Co' }, accounts[1]];
    page.show(renamed);
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('临时 <草稿>');
    expect(query<HTMLTextAreaElement>(host, '[name="context"]').value).toBe('只存于本次编辑');
    expect(query<HTMLInputElement>(host, '[name="role-account-a"]').value).toBe('角色草稿');
    expect(query<HTMLTextAreaElement>(host, '[name="message"]').value).toBe('问题草稿');
    expect(host.querySelector('.group-member-list')?.textContent).toContain('Alpha & Co');
    expect(host.querySelector('.group-member-list img')).toBeNull();
    page.dispose();
    expect(host.childElementCount).toBe(0);
    page.show(renamed);
    await vi.waitFor(() => expect(query<HTMLButtonElement>(host, '.group-edit-form [type="submit"]').disabled).toBe(false));
    expect(bridge.groups).toHaveBeenCalledTimes(2);
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('临时 <草稿>');
    expect(query<HTMLTextAreaElement>(host, '[name="message"]').value).toBe('问题草稿');
  });

  it.each(['读取', '保存', '删除', '准备'] as const)('%s忙碌时禁用可操作控件，dispose 后完成不重新挂载', async action => {
    let finish!: (value: never) => void;
    const pending = new Promise<never>(resolve => { finish = resolve; });
    const operation = vi.fn().mockReturnValue(pending);
    const overrides: Partial<GroupBridge> = action === '读取' ? { groups: operation }
      : action === '保存' ? { saveGroup: operation }
      : action === '删除' ? { deleteGroup: operation }
      : { prepareGroupMessages: operation };
    const { host, page } = mount(overrides);
    if (action !== '读取') {
      await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('共享背景不会自动附加到其他账号或对话。'));
      setValue(host, 'groupId', group.id, 'change');
      vi.mocked(window.confirm).mockReturnValue(true);
      if (action === '保存') submit(host, '.group-edit-form');
      if (action === '删除') query<HTMLButtonElement>(host, '[data-group-delete]').click();
      if (action === '准备') { setValue(host, 'message', '问题'); submit(host, '.group-message-form'); }
    }
    expect(query<HTMLButtonElement>(host, '.group-edit-form [type="submit"]').disabled).toBe(true);
    expect(query<HTMLButtonElement>(host, '.group-message-form [type="submit"]').disabled).toBe(true);
    expect(query<HTMLSelectElement>(host, '[name="groupId"]').disabled).toBe(true);
    page.show([...accounts, { ...accounts[0], id: 'account-c', name: 'Gamma' }]);
    expect(operation).toHaveBeenCalledOnce();
    page.dispose();
    finish([] as never);
    await vi.waitFor(() => expect(query<HTMLButtonElement>(page.element, '.group-edit-form [type="submit"]').disabled).toBe(false));
    expect(page.element.isConnected).toBe(false);
    expect(host.childElementCount).toBe(0);
    expect(operation).toHaveBeenCalledOnce();
  });
});

describe('逐成员一次确认投递', () => {
  async function withPreview(overrides: Partial<GroupBridge> = {}) {
    const result = await pageFor(overrides);
    setValue(result.host, 'message', '检查方案 @{Alpha}');
    submit(result.host, '.group-message-form');
    await vi.waitFor(() => expect(result.host.querySelector('[data-group-deliver]')).not.toBeNull());
    return result;
  }
  it('取消确认不发送，确认精确账号、标签、目的页和完整提示后只发送一次', async () => {
    const { host, bridge } = await withPreview();
    query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').click();
    await vi.waitFor(() => expect(bridge.prepareGroupDelivery).toHaveBeenCalledOnce());
    expect(bridge.prepareGroupDelivery).toHaveBeenCalledWith(group.id, preview.accountId, '检查方案 @{Alpha}', preview.prompt);
    await vi.waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(preview.prompt));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('https://muse.ai/thread/synthetic'));
    expect(bridge.sendGroupDelivery).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').disabled).toBe(false));
    vi.mocked(window.confirm).mockReturnValueOnce(true);
    query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').click();
    await vi.waitFor(() => expect(bridge.sendGroupDelivery).toHaveBeenCalledExactlyOnceWith('delivery-1', true));
    await vi.waitFor(() => expect(host.textContent).toContain('服务器是否接收仍需核对'));
    expect(query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').disabled).toBe(true);
  });
  it('结果未知不在原预览上重试，也不投给另一个成员', async () => {
    const sendGroupDelivery = vi.fn().mockRejectedValue({ safeMessage: '本次投递结果未知，请到原账号核对；不会自动重发。' });
    const { host } = await withPreview({ sendGroupDelivery });
    vi.mocked(window.confirm).mockReturnValueOnce(true);
    query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').click();
    await vi.waitFor(() => expect(host.textContent).toContain('结果未知'));
    expect(query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').disabled).toBe(true);
    expect(sendGroupDelivery).toHaveBeenCalledOnce();
  });
  it.each(['销毁', '隐藏', '编辑'] as const)('%s页面或内容后，迟到的准备响应不得继续发送', async action => {
    let release!: (value: unknown) => void;
    const prepareGroupDelivery = vi.fn().mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const { host, page, bridge } = await withPreview({ prepareGroupDelivery });
    query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').click();
    if (action === '销毁') page.dispose();
    if (action === '隐藏') page.hide();
    if (action === '编辑') setValue(host, 'message', '已修改的提示词');
    release({ id: 'delivery-1', accountId: preview.accountId, prompt: preview.prompt, destination: 'https://muse.ai/thread/synthetic', expiresAt: Date.now() + 60_000 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(window.confirm).not.toHaveBeenCalled();
    expect(bridge.sendGroupDelivery).not.toHaveBeenCalled();
  });

  it.each(['取消勾选后重新勾选', '移除账号后恢复'] as const)('准备投递期间%s，旧请求不能弹出确认或发送', async action => {
    const { host, page, bridge } = await withPreview();
    vi.mocked(window.confirm).mockReturnValue(true);
    query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').click();
    expect(bridge.prepareGroupDelivery).toHaveBeenCalledOnce();
    // 在已返回的 Promise 继续执行前改变目标，再恢复为原值。
    if (action === '取消勾选后重新勾选') {
      check(host, 'recipient', 'account-a', false);
      check(host, 'recipient', 'account-a', true);
    } else {
      page.show([accounts[1]]);
      page.show(accounts);
    }
    await vi.waitFor(() => expect(query<HTMLTextAreaElement>(host, '[name="message"]').disabled).toBe(false));
    expect(window.confirm).not.toHaveBeenCalled();
    expect(bridge.sendGroupDelivery).not.toHaveBeenCalled();
    expect(host.querySelector('.group-preview')).toBeNull();
    expect(query(host, '.feature-notice').textContent).not.toContain('核对所选账号');
  });

  it.each(['已触发一次', '结果未知'] as const)('%s后离页返回，重新生成相同提示也不能重发', async outcome => {
    const sendGroupDelivery = outcome === '结果未知' ? vi.fn().mockRejectedValue(new Error())
      : vi.fn().mockResolvedValue({ id: 'delivery-1', status: 'dispatched' });
    const { host, page, bridge } = await withPreview({ sendGroupDelivery });
    vi.mocked(window.confirm).mockReturnValue(true);
    query<HTMLButtonElement>(host, '[data-group-deliver="account-a"]').click();
    await vi.waitFor(() => expect(host.querySelector('[data-group-deliver]')?.textContent).toContain(outcome));
    page.hide(); page.show(accounts);
    expect(host.querySelector('.group-preview')).toBeNull();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(host, '.group-message-form [type="submit"]').disabled).toBe(false));
    submit(host, '.group-message-form');
    await vi.waitFor(() => expect(host.querySelector('[data-group-deliver]')?.textContent).toContain(outcome));
    expect(query<HTMLButtonElement>(host, '[data-group-deliver]').disabled).toBe(true);
    expect(bridge.prepareGroupDelivery).toHaveBeenCalledOnce();
    expect(sendGroupDelivery).toHaveBeenCalledOnce();
  });
});
