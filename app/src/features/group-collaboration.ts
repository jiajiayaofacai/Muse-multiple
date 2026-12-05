import type { AccountDto } from '../../contracts/workspace';
import type { CollaborationGroup, GroupMessagePreview } from '../../contracts/feature-expansion';
import type { NativeBridge } from '../bridge/native';
import { safeError } from '../bridge/native';
import { escapeHtml as esc } from '../ui/markup';

const id = () => crypto.randomUUID();
type MentionResult = { accountIds: string[]; invalid: string[] };
function mentionsIn(message: string, accounts: AccountDto[], members: Set<string>): MentionResult {
  const accountIds = new Set<string>();
  const invalid: string[] = [];
  for (const match of message.matchAll(/@\{([^}]+)\}/g)) {
    const name = match[1].trim();
    const matches = accounts.filter(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    const account = matches[0];
    if (matches.length !== 1 || !account || !members.has(account.id)) invalid.push(name);
    else accountIds.add(account.id);
  }
  return { accountIds: [...accountIds], invalid };
}

export function createGroupCollaborationPage(host: HTMLElement, bridge: NativeBridge, openAccount: (id: string) => void) {
  const element = document.createElement('section');
  element.className = 'page group-collaboration-page';
  let groups: CollaborationGroup[] = [];
  let accounts: AccountDto[] = [];
  let selectedId: string | null = null;
  let previews: GroupMessagePreview[] = [];
  let notice = '';
  let error = '';
  let loading = false;
  let loaded = false;
  let draftName = '';
  let draftContext = '';
  let draftMessage = '';
  let memberIds = new Set<string>();
  let recipients = new Set<string>();
  let roles = new Map<string, string>();

  function loadDraft(group: CollaborationGroup | null) {
    draftName = group?.name ?? '';
    draftContext = group?.sharedContext ?? '';
    memberIds = new Set(group?.members.map(member => member.accountId) ?? []);
    recipients = new Set(memberIds);
    roles = new Map<string, string>();
    group?.members.forEach(member => roles.set(member.accountId, member.role));
    draftMessage = '';
    previews = [];
  }
  function groupDraftChanged(): boolean {
    const saved = groups.find(group => group.id === selectedId);
    if (!saved || saved.name !== draftName.trim() || saved.sharedContext !== draftContext.trim() || saved.members.length !== memberIds.size) return true;
    return saved.members.some(member => !memberIds.has(member.accountId) || (roles.get(member.accountId)?.trim() ?? '') !== member.role);
  }
  function render() {
    const selected = groups.find(group => group.id === selectedId) ?? null;
    const memberChecks = accounts.map(account => {
      const member = memberIds.has(account.id);
      return `<div class="group-member-editor"><label><input type="checkbox" name="member" value="${esc(account.id)}" ${member ? 'checked' : ''} ${loading ? 'disabled' : ''}><span>${esc(account.name)}</span></label><input name="role-${esc(account.id)}" aria-label="${esc(account.name)} 的分工" maxlength="120" value="${esc(roles.get(account.id) ?? '')}" placeholder="可选分工：审查、创意、总结" ${loading || !member ? 'disabled' : ''}></div>`;
    }).join('');
    const groupOptions = groups.map(group => `<option value="${esc(group.id)}" ${group.id === selectedId ? 'selected' : ''}>${esc(group.name)}</option>`).join('');
    const groupMemberIds = selected?.members.map(member => member.accountId) ?? [...memberIds];
    const recipientHtml = accounts.filter(account => groupMemberIds.includes(account.id)).map(account =>
      `<label><input type="checkbox" name="recipient" value="${esc(account.id)}" ${recipients.has(account.id) ? 'checked' : ''} ${loading ? 'disabled' : ''}>${esc(account.name)}${roles.get(account.id) ? ` · ${esc(roles.get(account.id)!)}` : ''}</label>`
    ).join('');
    const previewHtml = previews.map(item => `<article class="group-preview"><header><strong>${esc(item.accountName)}</strong><span>${esc(item.role || '默认分工')}</span><button type="button" data-group-copy="${esc(item.accountId)}" ${loading ? 'disabled' : ''}>复制此成员提示</button><button type="button" data-group-open="${esc(item.accountId)}" ${loading ? 'disabled' : ''}>确认后打开账号</button></header><pre>${esc(item.prompt)}</pre></article>`).join('');
    element.innerHTML = `<header class="page-heading"><div><span class="eyebrow">LOCAL COLLABORATION</span><h1>共享知识与角色</h1><p>协作组、共同背景和成员分工保存在本机；只为你选定的成员准备提示。</p></div></header>
      <section class="group-card"><div class="group-toolbar"><label>选择协作组<select name="groupId" ${loading ? 'disabled' : ''}><option value="">新建协作组</option>${groupOptions}</select></label>${selected ? `<button type="button" class="danger-button" data-group-delete="${esc(selected.id)}" ${loading ? 'disabled' : ''}>删除协作组</button>` : ''}</div>
      <form class="group-edit-form"><label>协作组名称<input name="name" maxlength="64" required value="${esc(draftName)}" placeholder="例如：产品评审" ${loading ? 'disabled' : ''}></label><label>共享背景<textarea name="context" maxlength="8000" rows="5" placeholder="只会进入本轮选定成员的提示" ${loading ? 'disabled' : ''}>${esc(draftContext)}</textarea></label><div class="group-member-list"><h2>成员与分工</h2>${accounts.length ? memberChecks : '<p>请先添加 Muse 账号。</p>'}</div><button class="primary" type="submit" ${loading || !accounts.length ? 'disabled' : ''}>${loading ? '保存中…' : selected ? '保存协作组' : '创建协作组'}</button></form></section>
      <section class="group-card"><h2>准备本轮消息</h2><p class="group-note">可手动勾选目标，或在消息中写 <code>@{账号名}</code> 定向给协作组成员。预览不会发送消息；复制和打开账号均需你逐项操作，最后由你在 Muse 页面手动发送。</p><form class="group-message-form"><label>本轮消息<textarea name="message" maxlength="4000" required rows="4" placeholder="输入问题或任务；例如：请审阅这个方案 @{工作账号}" ${loading ? 'disabled' : ''}>${esc(draftMessage)}</textarea></label><p class="group-mention-status" role="status"></p><div class="group-recipient-list">${recipientHtml || '<p>请先选择协作组并添加成员。</p>'}</div><button class="secondary" type="submit" ${!selected || loading || !groupMemberIds.length ? 'disabled' : ''}>${loading ? '处理中…' : '生成逐成员预览'}</button></form><div class="group-previews">${previewHtml}</div></section><p class="feature-notice" role="status">${esc(error || notice || (loaded ? '共享背景不会自动附加到其他账号或对话。' : '正在读取本机协作组…'))}</p>`;
    const groupSelect = element.querySelector<HTMLSelectElement>('[name="groupId"]');
    groupSelect?.addEventListener('change', () => {
      selectedId = groupSelect.value || null;
      loadDraft(groups.find(group => group.id === selectedId) ?? null);
      notice = ''; error = ''; render();
    });
    const editForm = element.querySelector<HTMLFormElement>('.group-edit-form');
    editForm?.addEventListener('input', event => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.name === 'name') draftName = target.value;
      else if (target instanceof HTMLTextAreaElement && target.name === 'context') draftContext = target.value;
      else if (target instanceof HTMLInputElement && target.name.startsWith('role-')) roles.set(target.name.slice(5), target.value);
    });
    editForm?.addEventListener('change', event => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.name === 'member') {
        if (target.checked) { memberIds.add(target.value); recipients.add(target.value); }
        else { memberIds.delete(target.value); recipients.delete(target.value); }
        render();
      }
    });
    editForm?.addEventListener('submit', event => { event.preventDefault(); void saveGroup(); });
    const messageForm = element.querySelector<HTMLFormElement>('.group-message-form');
    const messageInput = messageForm?.elements.namedItem('message') as HTMLTextAreaElement | null;
    const updateMentionHint = () => {
      if (!messageInput) return;
      draftMessage = messageInput.value;
      const result = mentionsIn(draftMessage, accounts, memberIds);
      const hint = element.querySelector<HTMLElement>('.group-mention-status');
      if (hint) hint.textContent = result.invalid.length ? `找不到协作组成员：${result.invalid.join('、')}` : result.accountIds.length ? `本轮将只准备给 ${result.accountIds.map(id => accounts.find(account => account.id === id)?.name ?? '').filter(Boolean).join('、')}` : '未使用 @ 提及时，将按下方勾选成员准备消息。';
    };
    messageInput?.addEventListener('input', updateMentionHint);
    updateMentionHint();
    messageForm?.addEventListener('change', event => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.name === 'recipient') {
        if (target.checked) recipients.add(target.value); else recipients.delete(target.value);
      }
    });
    messageForm?.addEventListener('submit', event => { event.preventDefault(); void prepare(); });
    element.querySelector<HTMLButtonElement>('[data-group-delete]')?.addEventListener('click', () => {
      if (selectedId && window.confirm('删除本机协作组及其共享背景和分工？账号浏览资料不会受到影响。')) void deleteGroup();
    });
    element.querySelectorAll<HTMLButtonElement>('[data-group-copy]').forEach(button => button.addEventListener('click', () => {
      const item = previews.find(value => value.accountId === button.dataset.groupCopy);
      if (!item) return;
      const clipboard = navigator.clipboard;
      if (!clipboard?.writeText) { error = '无法访问剪贴板；请从预览中手动复制。'; render(); return; }
      void clipboard.writeText(item.prompt).then(() => {
        notice = `已复制给 ${item.accountName} 的提示；确认目标后由你手动发送。`;
        render();
      }).catch(() => { error = '无法访问剪贴板；请从预览中手动复制。'; render(); });
    }));
    element.querySelectorAll<HTMLButtonElement>('[data-group-open]').forEach(button => button.addEventListener('click', () => {
      const accountId = button.dataset.groupOpen;
      const account = accounts.find(item => item.id === accountId);
      if (accountId && account && window.confirm(`切换到「${account.name}」的账号网页？工作台不会自动发送消息。`)) openAccount(accountId);
    }));
  }
  async function refresh() {
    loading = true; error = ''; render();
    try {
      groups = await bridge.groups();
      if (selectedId && !groups.some(group => group.id === selectedId)) {
        selectedId = null;
        loadDraft(null);
      } else if (!loaded) {
        loadDraft(groups.find(group => group.id === selectedId) ?? null);
      }
      loaded = true;
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function saveGroup() {
    if (!draftName.trim() || !memberIds.size) { error = '请填写组名并至少选择一个成员。'; render(); return; }
    const old = groups.find(group => group.id === selectedId);
    const group: CollaborationGroup = {
      id: old?.id ?? id(), name: draftName.trim(), sharedContext: draftContext.trim(),
      members: [...memberIds].map(accountId => ({ accountId, role: roles.get(accountId)?.trim() ?? '' })),
      createdAt: old?.createdAt ?? Date.now(), updatedAt: Date.now(),
    };
    loading = true; error = ''; render();
    try {
      groups = await bridge.saveGroup(group);
      selectedId = group.id;
      loadDraft(groups.find(item => item.id === selectedId) ?? group);
      notice = '协作组已保存到本机。';
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function deleteGroup() {
    if (!selectedId) return;
    loading = true; render();
    try {
      groups = await bridge.deleteGroup(selectedId);
      selectedId = null; loadDraft(null); notice = '协作组已删除。';
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function prepare() {
    const message = draftMessage.trim();
    if (!selectedId || !message) { error = '请选择协作组并输入本轮消息。'; render(); return; }
    if (groupDraftChanged()) { error = '请先保存协作组的背景、成员和分工，再准备本轮消息。'; render(); return; }
    const savedMembers = new Set(groups.find(group => group.id === selectedId)?.members.map(member => member.accountId) ?? []);
    const mentionResult = mentionsIn(message, accounts, savedMembers);
    if (mentionResult.invalid.length) { error = `未知、重名或不属于此组的 @ 提及：${mentionResult.invalid.join('、')}`; render(); return; }
    const selectedRecipients = mentionResult.accountIds.length ? mentionResult.accountIds : [...recipients].filter(accountId => savedMembers.has(accountId));
    if (!selectedRecipients.length) { error = '请输入消息并选择接收成员。'; render(); return; }
    recipients = new Set(selectedRecipients);
    loading = true; error = ''; notice = ''; render();
    try {
      previews = await bridge.prepareGroupMessages(selectedId, message, selectedRecipients);
      notice = '已按选定成员的共享背景和角色生成预览；逐个复制并由你手动发送。';
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  return {
    element,
    show(nextAccounts: AccountDto[]) {
      const accountsChanged = accounts.length !== nextAccounts.length || nextAccounts.some(account => !accounts.some(previous => previous.id === account.id && previous.name === account.name));
      const mounted = !element.isConnected;
      accounts = nextAccounts;
      if (mounted) host.replaceChildren(element);
      if (mounted || accountsChanged) render();
      if ((mounted || !loaded) && !loading) void refresh();
    },
    dispose() { element.remove(); },
  };
}
