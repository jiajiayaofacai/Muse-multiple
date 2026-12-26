import type { AccountDto } from '../../contracts/workspace';
import type { CollaborationGroup, GroupMessagePreview } from '../../contracts/feature-expansion';
import type { NativeBridge } from '../bridge/native';
import { safeError } from '../bridge/native';
import { escapeHtml as esc } from '../ui/markup';
import { accountLabel } from './workspace-state';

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
  let activeRead: symbol | null = null;
  let loaded = false;
  let draftName = '';
  let draftContext = '';
  let draftMessage = '';
  let memberIds = new Set<string>();
  let recipients = new Set<string>();
  let roles = new Map<string, string>();
  let disposed = false;
  let visible = false;
  let deliveryEpoch = 0;
  let previewMessage = '';
  const deliveryAttempts = new Map<string, string>();
  const deliveryKey = (item: GroupMessagePreview) => JSON.stringify([selectedId, item.accountId, item.prompt]);
  const hasAccount = (accountId: string) => accounts.some(account => account.id === accountId);
  const currentRecipient = (item: GroupMessagePreview) => recipients.has(item.accountId)
    && accounts.some(account => account.id === item.accountId && account.name === item.accountName);

  function invalidatePreviews() {
    ++deliveryEpoch;
    if (previews.length) notice = '';
    previews = [];
    previewMessage = '';
  }
  function previewCurrent(epoch: number, groupId: string, message: string) {
    return !disposed && visible && element.isConnected && deliveryEpoch === epoch
      && selectedId === groupId && draftMessage.trim() === message && !groupDraftChanged();
  }

  function loadDraft(group: CollaborationGroup | null) {
    draftName = group?.name ?? '';
    draftContext = group?.sharedContext ?? '';
    memberIds = new Set(group?.members.map(member => member.accountId).filter(hasAccount) ?? []);
    recipients = new Set(memberIds);
    roles = new Map<string, string>();
    group?.members.forEach(member => roles.set(member.accountId, member.role));
    draftMessage = '';
    invalidatePreviews();
  }
  function groupDraftChanged(): boolean {
    const saved = groups.find(group => group.id === selectedId);
    if (!saved || saved.name !== draftName.trim() || saved.sharedContext !== draftContext.trim()) return true;
    const members = saved.members.filter(member => hasAccount(member.accountId));
    return members.length !== memberIds.size || members.some(member => !memberIds.has(member.accountId) || (roles.get(member.accountId)?.trim() ?? '') !== member.role);
  }
  function render() {
    const selected = groups.find(group => group.id === selectedId) ?? null;
    const memberChecks = accounts.map(account => {
      const member = memberIds.has(account.id);
      const display = accountLabel(account);
      return `<div class="group-member-editor"><label><input type="checkbox" name="member" value="${esc(account.id)}" ${member ? 'checked' : ''} ${loading ? 'disabled' : ''}><span>${esc(display)}</span></label><input name="role-${esc(account.id)}" aria-label="${esc(display)} 的分工" maxlength="120" value="${esc(roles.get(account.id) ?? '')}" placeholder="可选分工：审查、创意、总结" ${loading || !member ? 'disabled' : ''}></div>`;
    }).join('');
    const groupOptions = groups.map(group => `<option value="${esc(group.id)}" ${group.id === selectedId ? 'selected' : ''}>${esc(group.name)}</option>`).join('');
    const groupMemberIds = selected?.members.map(member => member.accountId) ?? [...memberIds];
    const recipientHtml = accounts.filter(account => groupMemberIds.includes(account.id)).map(account =>
      `<label><input type="checkbox" name="recipient" value="${esc(account.id)}" ${recipients.has(account.id) ? 'checked' : ''} ${loading ? 'disabled' : ''}>${esc(accountLabel(account))}${roles.get(account.id) ? ` · ${esc(roles.get(account.id)!)}` : ''}</label>`
    ).join('');
    const previewHtml = previews.map(item => {
      const attempted = deliveryAttempts.get(deliveryKey(item));
      const disabled = loading || disposed || !visible || !!attempted || groupDraftChanged() || draftMessage.trim() !== previewMessage;
      return `<article class="group-preview"><header><strong>${esc(item.accountName)}</strong><span>${esc(item.role || '默认分工')}</span><button type="button" data-group-copy="${esc(item.accountId)}" ${loading ? 'disabled' : ''}>复制此成员提示</button><button type="button" data-group-open="${esc(item.accountId)}" ${loading ? 'disabled' : ''}>确认后打开账号</button><button type="button" data-group-deliver="${esc(item.accountId)}" ${disabled ? 'disabled' : ''}>${esc(attempted || '确认后投递一次')}</button></header><pre>${esc(item.prompt)}</pre></article>`;
    }).join('');
    element.innerHTML = `<header class="page-heading"><div><span class="eyebrow">LOCAL COLLABORATION</span><h1>共享知识与角色</h1><p>协作组、共同背景和成员分工保存在本机；只为你选定的成员准备提示。</p></div></header>
      <section class="group-card"><div class="group-toolbar"><label>选择协作组<select name="groupId" ${loading ? 'disabled' : ''}><option value="">新建协作组</option>${groupOptions}</select></label>${selected ? `<button type="button" class="danger-button" data-group-delete="${esc(selected.id)}" ${loading ? 'disabled' : ''}>删除协作组</button>` : ''}</div>
      <form class="group-edit-form"><label>协作组名称<input name="name" maxlength="64" required value="${esc(draftName)}" placeholder="例如：产品评审" ${loading ? 'disabled' : ''}></label><label>共享背景<textarea name="context" maxlength="8000" rows="5" placeholder="只会进入本轮选定成员的提示" ${loading ? 'disabled' : ''}>${esc(draftContext)}</textarea></label><div class="group-member-list"><h2>成员与分工</h2>${accounts.length ? memberChecks : '<p>请先添加 Muse 账号。</p>'}</div><button class="primary" type="submit" ${loading || !accounts.length ? 'disabled' : ''}>${loading ? '保存中…' : selected ? '保存协作组' : '创建协作组'}</button></form></section>
      <section class="group-card"><h2>准备本轮消息</h2><p class="group-note">可手动勾选目标，或在消息中写 <code>@{账号名}</code> 定向给协作组成员。预览不会发送；可逐项复制后手动发送，或分别确认接收账号、当前标签和完整内容后投递一次。结果未知时请核对原账号，不自动重发。</p><form class="group-message-form"><label>本轮消息<textarea name="message" maxlength="4000" required rows="4" placeholder="输入问题或任务；例如：请审阅这个方案 @{工作账号}" ${loading ? 'disabled' : ''}>${esc(draftMessage)}</textarea></label><p class="group-mention-status" role="status"></p><div class="group-recipient-list">${recipientHtml || '<p>请先选择协作组并添加成员。</p>'}</div><button class="secondary" type="submit" ${!selected || loading || !groupMemberIds.length ? 'disabled' : ''}>${loading ? '处理中…' : '生成逐成员预览'}</button></form><div class="group-previews">${previewHtml}</div></section><p class="feature-notice" role="status">${esc(error || notice || (loaded ? '共享背景不会自动附加到其他账号或对话。' : '正在读取本机协作组…'))}</p>`;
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
        invalidatePreviews();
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
        invalidatePreviews();
        render();
      }
    });
    messageForm?.addEventListener('submit', event => { event.preventDefault(); void prepare(); });
    element.querySelectorAll<HTMLButtonElement>('[data-group-deliver]').forEach(button => button.addEventListener('click', () => {
      const item = previews.find(candidate => candidate.accountId === button.dataset.groupDeliver);
      if (item && element.contains(button)) void deliver(item);
    }));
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
      if (accountId && account && window.confirm(`切换到「${accountLabel(account)}」的账号网页？工作台不会自动发送消息。`)) openAccount(accountId);
    }));
  }
  async function deliver(item: GroupMessagePreview): Promise<void> {
    const groupId = selectedId;
    const message = draftMessage.trim();
    const key = deliveryKey(item);
    const epoch = deliveryEpoch;
    if (loading || !groupId || deliveryAttempts.has(key) || message !== previewMessage) return;
    const current = () => previewCurrent(epoch, groupId, message) && currentRecipient(item);
    if (!current()) return;
    loading = true; error = ''; notice = '核对所选账号的当前标签…'; render();
    try {
      const pending = await bridge.prepareGroupDelivery(groupId, item.accountId, message, item.prompt);
      if (!current()) return;
      if (pending.accountId !== item.accountId || pending.accountName !== item.accountName || pending.prompt !== item.prompt || pending.expiresAt <= Date.now()) throw new Error('preview-changed');
      if (!window.confirm(`只向账号「${pending.accountName}」(${pending.accountId}) 的当前标签 ${pending.tabId} 投递一次？\n目标对话：${pending.destination}\n\n完整提示：\n${pending.prompt}\n\n不会覆盖已有草稿，不会自动重试。点击发送不等于服务器已接收。`)) { notice = '已取消本次投递；没有发送。'; return; }
      if (!current() || pending.expiresAt <= Date.now()) return;
      deliveryAttempts.set(key, '正在尝试，不重复发送');
      render();
      const result = await bridge.sendGroupDelivery(pending.id, true);
      if (result.id !== pending.id || (result.status !== 'dispatched' && result.status !== 'blocked')) throw new Error('unknown-result');
      const outcome = result.status === 'dispatched' ? '已触发一次；服务器是否接收仍需核对' : '页面未满足安全条件；未触发发送';
      deliveryAttempts.set(key, outcome);
      if (current()) notice = `${item.accountName}：${outcome}。此预览不会再次投递。`;
    } catch (reason) {
      if (deliveryAttempts.has(key)) deliveryAttempts.set(key, '结果未知，请核对，不自动重发');
      if (current()) error = deliveryAttempts.has(key) ? '本次投递结果未知，请在原账号核对；不会自动重发。' : safeError(reason);
    } finally { loading = false; render(); }
  }

  async function refresh() {
    const request = Symbol();
    activeRead = request;
    loading = true; error = ''; render();
    try {
      const next = await bridge.groups();
      if (activeRead !== request) return;
      groups = next;
      if (selectedId && !groups.some(group => group.id === selectedId)) {
        selectedId = null;
        loadDraft(null);
      } else if (!loaded) {
        loadDraft(groups.find(group => group.id === selectedId) ?? null);
      }
      loaded = true;
    } catch (reason) {
      if (activeRead === request) error = safeError(reason);
    } finally {
      if (activeRead === request) { activeRead = null; loading = false; render(); }
    }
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
    if (disposed || !visible || !element.isConnected || loading) return;
    invalidatePreviews();
    const epoch = deliveryEpoch;
    const groupId = selectedId;
    const message = draftMessage.trim();
    if (!groupId || !message) { error = '请选择协作组并输入本轮消息。'; render(); return; }
    if (groupDraftChanged()) { error = '请先保存协作组的背景、成员和分工，再准备本轮消息。'; render(); return; }
    const mentionResult = mentionsIn(message, accounts, memberIds);
    if (mentionResult.invalid.length) { error = `未知、重名或不属于此组的 @ 提及：${mentionResult.invalid.join('、')}`; render(); return; }
    const selectedRecipients = mentionResult.accountIds.length ? mentionResult.accountIds : [...recipients].filter(accountId => memberIds.has(accountId));
    if (!selectedRecipients.length) { error = '请输入消息并选择接收成员。'; render(); return; }
    recipients = new Set(selectedRecipients);
    loading = true; error = ''; notice = ''; render();
    try {
      const prepared = await bridge.prepareGroupMessages(groupId, message, selectedRecipients);
      if (!previewCurrent(epoch, groupId, message)) return;
      if (!prepared.every(currentRecipient)) { error = '接收账号已变化，请重新生成预览。'; return; }
      previews = prepared;
      previewMessage = message;
      notice = '已按选定成员的共享背景和角色生成预览；可逐个复制并由你手动发送，也可分别确认后向该成员当前标签投递一次。';
    } catch (reason) { if (previewCurrent(epoch, groupId, message)) error = safeError(reason); }
    finally { loading = false; render(); }
  }
  function hide() {
    if (!visible) return;
    visible = false;
    invalidatePreviews();
    if (activeRead !== null) { activeRead = null; loading = false; }
    render();
  }
  return {
    element,
    show(nextAccounts: AccountDto[]) {
      disposed = false; // Explicit remount preserves drafts; deliveryEpoch still invalidates older operations.
      const entering = !visible;
      visible = true;
      const accountsChanged = accounts.length !== nextAccounts.length || nextAccounts.some(account => !accounts.some(previous => previous.id === account.id && previous.name === account.name));
      const mounted = !element.isConnected;
      accounts = nextAccounts;
      if (accountsChanged) {
        invalidatePreviews();
        memberIds = new Set([...memberIds].filter(hasAccount));
        recipients = new Set([...recipients].filter(hasAccount));
      }
      if (mounted) host.replaceChildren(element);
      if (mounted || accountsChanged) render();
      if ((entering || mounted || !loaded) && !loading) void refresh();
    },
    hide,
    dispose() { hide(); disposed = true; element.remove(); },
  };
}
