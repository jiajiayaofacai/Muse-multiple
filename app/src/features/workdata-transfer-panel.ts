import { MAX_WORKDATA_PAYLOAD_BYTES } from '../../contracts/workdata-transfer';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import type { AccountOrganizationSnapshot } from '../../contracts/account-organization';
import type { CollaborationGroup, GroupHistoryMessageDto } from '../../contracts/feature-expansion';
import type {
  WorkdataAccountMappingDto, WorkdataDeviceSummaryDto, WorkdataFavoriteDto,
  WorkdataGroupHistoryDto, WorkdataImportResultDto, WorkdataPayloadDto, WorkdataPreviewDto,
} from '../../contracts/workdata-transfer';
import { exportLibraryForTransfer, importLibraryFromTransfer } from './creative-library';
import { escapeHtml as esc } from '../ui/markup';

export interface WorkdataTransferBridge {
  workdataDeviceSummary(devicePassphrase: string): Promise<WorkdataDeviceSummaryDto>;
  pairWorkdataDevice(localCode: string, peerCode: string, fingerprint: string, devicePassphrase: string): Promise<unknown>;
  revokeWorkdataDevice(peerDeviceId: string, devicePassphrase: string): Promise<WorkdataDeviceSummaryDto>;
  exportWorkdata(targetDeviceId: string, payload: WorkdataPayloadDto, passphrase: string, devicePassphrase: string): Promise<string>;
  previewWorkdata(envelope: string, passphrase: string): Promise<WorkdataPreviewDto>;
  confirmWorkdataImport(previewId: string, mapping: WorkdataAccountMappingDto[], confirmed: boolean): Promise<WorkdataImportResultDto>;
  commitWorkdataImport(previewId: string): Promise<void>;
  accountOrganization(): Promise<AccountOrganizationSnapshot>;
  updateAccountOrganization(entries: AccountOrganizationSnapshot['entries']): Promise<WorkspaceSnapshot>;
  groups(): Promise<CollaborationGroup[]>;
  saveGroup(group: CollaborationGroup): Promise<CollaborationGroup[]>;
  loadGroupHistory?(groupId: string): Promise<GroupHistoryMessageDto[]>;
  saveGroupHistory?(groupId: string, messages: GroupHistoryMessageDto[]): Promise<GroupHistoryMessageDto[]>;
}
export interface WorkdataTransferPanel {
  element: HTMLElement;
  update(snapshot: WorkspaceSnapshot | null): void;
  hide(): void;
  dispose(): void;
}
type Confirm = (title: string, message: string, signal?: AbortSignal) => Promise<boolean>;

async function pairingFingerprint(localCode: string, peerCode: string): Promise<string> {
  const localIdentity = localCode.split(':').slice(0, 3).join(':');
  const peerIdentity = peerCode.split(':').slice(0, 3).join(':');
  const [first, second] = localIdentity <= peerIdentity ? [localIdentity, peerIdentity] : [peerIdentity, localIdentity];
  const bytes = new TextEncoder().encode(`workdata-pair-v1\0${first}\0${second}`);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function createWorkdataTransferPanel(bridge: WorkdataTransferBridge, confirm: Confirm): WorkdataTransferPanel {
  const element = document.createElement('section');
  element.className = 'workdata-transfer-panel';
  let snapshot: WorkspaceSnapshot | null = null;
  let device: WorkdataDeviceSummaryDto | null = null;
  let devicePassphrase = '';
  let preview: WorkdataPreviewDto | null = null;
  let bundle = '';
  let notice = '';
  let error = '';
  let peerFingerprint = '';
  let mappingSelections = new Map<string, string>();
  let selectedAccounts = new Set<string>();
  let includeGroups = false;
  let includeGroupHistory = false;
  let includeFavorites = false;
  let selectionInitialized = false;
  let busy = false;
  let visible = true;
  let disposed = false;
  let operation: AbortController | null = null;

  function render(): void {
    if (disposed || !visible) return;

    const accounts = snapshot?.accounts ?? [];
    if (!selectionInitialized && snapshot) {
      selectedAccounts = new Set(snapshot.activeAccountId ? [snapshot.activeAccountId] : []);
      selectionInitialized = true;
    }
    const accountChoices = accounts.map(account => `<label class="workdata-choice"><input type="checkbox" name="sourceAccount" data-source-account value="${esc(account.id)}" ${selectedAccounts.has(account.id) ? 'checked' : ''}><span>${esc(account.name)}</span></label>`).join('');
    const peers = (device?.peers ?? []).map(peer => `<li><span><code>${esc(peer.deviceId)}</code> · ${esc(peer.fingerprint)}</span><button type="button" data-workdata-revoke="${esc(peer.deviceId)}" ${busy ? 'disabled' : ''}>撤销</button></li>`).join('');
    const deviceBlock = device
      ? `<div class="workdata-device-summary"><p>设备 ID：<code>${esc(device.deviceId)}</code></p><p>本机配对码（发给对端）：</p><textarea data-local-pairing-code readonly rows="3">${esc(device.pairingCode)}</textarea><p>设备密钥仅保存在本机加密文件中；关闭此页面后需重新输入解锁口令。</p><form data-workdata-pair aria-labelledby="workdata-pair-heading"><h3 id="workdata-pair-heading">配对另一台设备</h3><label for="workdata-peer-code">对端展示的配对码</label><textarea id="workdata-peer-code" data-peer-code name="peerCode" maxlength="300" rows="3" required autocomplete="off" autocapitalize="none" spellcheck="false"></textarea><p>应核对指纹：<code data-computed-fingerprint>${esc(peerFingerprint || '输入配对码后计算')}</code></p><label for="workdata-fingerprint-entry">手动输入并核对对端指纹</label><input id="workdata-fingerprint-entry" name="fingerprint" data-fingerprint-entry maxlength="32" pattern="[A-Fa-f0-9]{32}" required autocomplete="off" autocapitalize="characters" spellcheck="false"><button type="submit" ${busy ? 'disabled' : ''}>确认配对</button></form><ul>${peers || '<li>尚未配对任何设备。</li>'}</ul></div>`
      : `<form data-workdata-unlock aria-labelledby="workdata-device-heading"><label for="workdata-device-pass">本机设备口令（至少 12 个字符）</label><input id="workdata-device-pass" type="password" name="devicePassphrase" minlength="12" maxlength="256" autocomplete="current-password" required><button type="submit" ${busy ? 'disabled' : ''}>创建或解锁本机设备</button><p>口令只用于本机设备签名密钥保护，不会写入迁移包或日志。请妥善保管；忘记后需重新配对。</p></form>`;
    const targets = (device?.peers ?? []).map(peer => `<option value="${esc(peer.deviceId)}">${esc(peer.deviceId)}</option>`).join('');
    const mapping = preview ? preview.accounts.map(account => {
      const options = accounts.map(target => `<option value="${esc(target.id)}">${esc(target.name)}</option>`).join('');
      return `<label class="workdata-map-row">来源「${esc(account.accountName)}」<select data-source-map="${esc(account.accountId)}"><option value="">跳过此账号</option>${options}</select></label>`;
    }).join('') : '';
    const review = preview ? `<div class="workdata-review"><h3>待导入内容</h3><p>来源设备 <code>${esc(preview.sourceDeviceId)}</code>；${preview.accounts.length} 个账号组织记录、${preview.groupCount} 个协作组、${preview.favoriteCount} 项收藏${preview.groupHistoryCount ? `、${preview.groupHistoryCount} 条群聊记录` : ''}。包将在 ${esc(new Date(preview.expiresAt).toLocaleString('zh-CN'))} 到期。</p>${mapping}<button type="button" data-workdata-import ${busy ? 'disabled' : ''}>映射并导入本机工作数据</button></div>` : '';
    element.innerHTML = `<header><h2>跨设备工作数据迁移</h2><p>通过两台设备之间手动传递签名加密包；只包含你选择的账号组织资料，以及可选的协作组、本机收藏和群聊文本记录。不包含 Cookie、Profile、localStorage 或代理凭据。</p></header>
      <p class="workdata-status" role="status" aria-live="polite">${esc(error || notice || (busy ? '处理中…' : '尚未进行迁移。'))}</p>
      <section class="workdata-card"><h3 id="workdata-device-heading">本机设备配对</h3>${deviceBlock}</section>
      <section class="workdata-card"><h3 id="workdata-export-heading">导出非敏感工作数据</h3><form data-workdata-export aria-labelledby="workdata-export-heading"><fieldset><legend>选择来源账号（至少一个）</legend>${accountChoices || '<p>当前没有本机账号。</p>'}</fieldset><label class="ui-switch workdata-choice"><input type="checkbox" data-include-groups ${includeGroups ? 'checked' : ''}><span>包含所选账号都属于的本机协作组</span></label><label class="ui-switch workdata-choice"><input type="checkbox" data-include-group-history ${includeGroupHistory ? 'checked' : ''}><span>包含所选协作组的非敏感群聊文本记录（默认关闭）</span></label><label class="ui-switch workdata-choice"><input type="checkbox" data-include-favorites ${includeFavorites ? 'checked' : ''}><span>包含本机提示词与素材收藏（最多 12 MiB）</span></label><label for="workdata-target-device">已配对目标设备</label><select id="workdata-target-device" name="targetDevice" required><option value="">选择目标设备</option>${targets}</select><label for="workdata-export-pass">加密口令（至少 12 个字符）</label><input id="workdata-export-pass" type="password" name="passphrase" minlength="12" maxlength="256" autocomplete="new-password" required><label for="workdata-export-confirm">确认加密口令</label><input id="workdata-export-confirm" type="password" name="passphraseConfirm" minlength="12" maxlength="256" autocomplete="new-password" required><button type="submit" ${busy || !device ? 'disabled' : ''}>生成签名加密包</button></form><label for="workdata-bundle">加密包（仅密文，可手动传到目标设备）</label><textarea id="workdata-bundle" data-workdata-bundle readonly rows="5">${esc(bundle)}</textarea></section>
      <section class="workdata-card"><h3 id="workdata-import-heading">导入工作数据包</h3><form data-workdata-preview aria-labelledby="workdata-import-heading"><label for="workdata-envelope">签名加密包</label><textarea id="workdata-envelope" name="envelope" maxlength="33558528" rows="5" required autocomplete="off" spellcheck="false"></textarea><label for="workdata-import-pass">加密口令</label><input id="workdata-import-pass" type="password" name="passphrase" minlength="12" maxlength="256" autocomplete="current-password" required><button type="submit" ${busy || !device ? 'disabled' : ''}>验证并预览</button></form>${review}</section>
      <p class="workdata-warning"><strong>范围说明：</strong>此功能只迁移上述本机工作数据，不迁移 Muse 登录态。完整 WebView2 Profile、Cookie、IndexedDB/localStorage 和网站安全挑战状态迁移尚不可用；验证码及两步验证仍须手动完成。</p>`;

    element.querySelectorAll<HTMLInputElement>('[data-source-account]').forEach(input => input.addEventListener('change', () => {
      if (input.checked) selectedAccounts.add(input.value); else selectedAccounts.delete(input.value);
    }));
    element.querySelector<HTMLInputElement>('[data-include-groups]')?.addEventListener('change', event => { includeGroups = (event.currentTarget as HTMLInputElement).checked; });
    element.querySelector<HTMLInputElement>('[data-include-group-history]')?.addEventListener('change', event => { includeGroupHistory = (event.currentTarget as HTMLInputElement).checked; });
    element.querySelector<HTMLInputElement>('[data-include-favorites]')?.addEventListener('change', event => { includeFavorites = (event.currentTarget as HTMLInputElement).checked; });
    element.querySelectorAll<HTMLSelectElement>('[data-source-map]').forEach(select => {
      select.value = mappingSelections.get(select.dataset.sourceMap!) ?? '';
      select.addEventListener('change', () => mappingSelections.set(select.dataset.sourceMap!, select.value));
    });
    element.querySelector<HTMLTextAreaElement>('[data-peer-code]')?.addEventListener('input', event => {
      const field = event.currentTarget as HTMLTextAreaElement;
      const peerCode = field.value;
      peerFingerprint = '';
      const output = element.querySelector<HTMLElement>('[data-computed-fingerprint]');
      if (output) output.textContent = '计算中…';
      if (!device || !peerCode || peerCode.length > 300) { if (output) output.textContent = '输入配对码后计算'; return; }
      const showFingerprint = (value: string): void => {
        if (!element.contains(field) || field.value !== peerCode) return;
        peerFingerprint = value;
        if (output) output.textContent = value || '指纹计算失败，请重新输入配对码。';
      };
      void pairingFingerprint(device.pairingCode, peerCode).then(showFingerprint, () => showFingerprint(''));
    });
  }

  async function run(message: string, action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (busy || disposed || !visible) return;
    const current = new AbortController();
    operation = current;
    busy = true; error = ''; notice = message; render();
    try { await action(current.signal); }
    catch (reason) { if (!current.signal.aborted) { error = reason instanceof Error && reason.message === 'workdata-payload-too-large'
      ? '编码后的工作数据包超过 12 MiB（包含 Base64、提示词和元数据）；请取消包含收藏或减少本机素材后再试。未生成迁移包。'
      : '工作数据迁移未完成；未确认 commit。可在此页面重试；不会输出口令或原始资料。'; notice = ''; } }
    finally { if (operation === current) { operation = null; busy = false; render(); } }
  }

  async function applyImportedData(result: WorkdataImportResultDto, signal: AbortSignal): Promise<void> {
    const organization = await bridge.accountOrganization();
    if (signal.aborted) return;
    const merged = new Map(organization.entries.map(entry => [entry.accountId, entry]));
    for (const account of result.payload.accounts) {
      if (!merged.has(account.accountId)) throw new Error('mapped-account-missing');
      merged.set(account.accountId, { accountId: account.accountId, tags: account.tags, groupName: account.groupName, pinned: account.pinned, sortOrder: account.sortOrder });
    }
    for (const group of result.payload.groups) {
      await bridge.saveGroup(group);
      if (signal.aborted) return;
    }
    if (result.payload.groupHistories?.length && typeof bridge.saveGroupHistory === 'function') {
      for (const bundleItem of result.payload.groupHistories) {
        const existing = typeof bridge.loadGroupHistory === 'function'
          ? await bridge.loadGroupHistory(bundleItem.groupId).catch(() => [])
          : [];
        const byId = new Map<string, GroupHistoryMessageDto>();
        for (const msg of existing) byId.set(msg.id, msg);
        for (const msg of bundleItem.messages) byId.set(msg.id, msg);
        const mergedMessages = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
        await bridge.saveGroupHistory(bundleItem.groupId, mergedMessages);
        if (signal.aborted) return;
      }
    }
    if (result.payload.favorites.length) {
      const favorites = result.payload.favorites.map((favorite: WorkdataFavoriteDto) => ({
        record: {
          id: favorite.id, kind: favorite.kind, title: favorite.title, prompt: favorite.prompt, tags: favorite.tags,
          fileName: favorite.fileName, mime: favorite.mime, blobSize: favorite.blobSize,
          createdAt: favorite.createdAt, updatedAt: favorite.updatedAt,
        },
        blobBase64: favorite.blobBase64,
      }));
      await importLibraryFromTransfer(favorites, true);
    }
    if (signal.aborted) return;
    await bridge.updateAccountOrganization([...merged.values()]);
  }

  element.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || busy) return;
    if (form.matches('[data-workdata-unlock]')) {
      const input = form.querySelector<HTMLInputElement>('[name="devicePassphrase"]')!;
      const password = input.value; input.value = '';
      void run('创建或解锁本机签名密钥…', async signal => {
        if (password.length < 12 || password.length > 256) throw new Error('invalid-password');
        const summary = await bridge.workdataDeviceSummary(password);
        if (signal.aborted) return;
        devicePassphrase = password; device = summary; notice = '设备密钥已在本机解锁。';
      });
    } else if (form.matches('[data-workdata-pair]')) {
      const peerCode = form.querySelector<HTMLTextAreaElement>('[data-peer-code]')!.value.trim();
      const entered = form.querySelector<HTMLInputElement>('[data-fingerprint-entry]')!.value.trim().toUpperCase();
      const expected = peerFingerprint;
      void run('验证设备配对码…', async signal => {
        if (!device || !devicePassphrase || peerCode.length > 300 || !expected || entered !== expected) throw new Error('invalid-pairing');
        const accepted = await confirm('确认配对设备', `请确保两台设备显示的 32 位指纹一致。对端配对码将登记在本机，目标设备 ID：${peerCode.split(':')[1] ?? '未知'}`, signal);
        if (signal.aborted) return;
        if (!accepted) { notice = '已取消配对。'; return; }
        await bridge.pairWorkdataDevice(device.pairingCode, peerCode, expected, devicePassphrase);
        if (signal.aborted) return;
        const summary = await bridge.workdataDeviceSummary(devicePassphrase);
        if (signal.aborted) return;
        device = summary;
        peerFingerprint = ''; notice = '已在本机登记配对；需在对端也核对并执行反向配对。';
      });
    } else if (form.matches('[data-workdata-export]')) {
      const target = form.querySelector<HTMLSelectElement>('[name="targetDevice"]')!.value;
      const passwordInput = form.querySelector<HTMLInputElement>('[name="passphrase"]')!;
      const confirmInput = form.querySelector<HTMLInputElement>('[name="passphraseConfirm"]')!;
      const password = passwordInput.value; const confirmation = confirmInput.value;
      passwordInput.value = ''; confirmInput.value = '';
      const selected = [...selectedAccounts].filter(id => snapshot?.accounts.some(account => account.id === id));
      const names = selected.map(id => snapshot?.accounts.find(account => account.id === id)?.name ?? id);
      const includeGroupData = includeGroups; const includeHistoryData = includeGroupHistory; const includeFavoriteData = includeFavorites;
      void run('准备所选本机工作数据…', async signal => {
        if (!device || !devicePassphrase || !device.peers.some(peer => peer.deviceId === target) || !selected.length || password.length < 12 || password !== confirmation) throw new Error('invalid-export');
        const accepted = await confirm('确认加密导出工作数据', `目标设备 ${target}；账号：${names.join('、')}；${includeGroupData ? '包含协作组' : '不含协作组'}；${includeHistoryData && includeGroupData ? '包含群聊文本记录' : '不含群聊文本记录'}；${includeFavoriteData ? '包含本机收藏' : '不含本机收藏'}。不包含 Cookie、Profile 或登录凭据。继续？`, signal);
        if (signal.aborted) return;
        if (!accepted) { notice = '已取消导出。'; return; }
        const current = snapshot;
        if (!current || selected.some(id => !current.accounts.some(account => account.id === id))) throw new Error('source-changed');
        const org = await bridge.accountOrganization();
        if (signal.aborted) return;
        const orgById = new Map(org.entries.map(entry => [entry.accountId, entry]));
        const accountData = selected.map(accountId => {
          const account = current.accounts.find(item => item.id === accountId)!;
          const entry = orgById.get(accountId);
          if (!entry) throw new Error('organization-missing');
          return { accountId, accountName: account.name, tags: entry.tags, groupName: entry.groupName, pinned: entry.pinned, sortOrder: entry.sortOrder };
        });
        const selectedIds = new Set(selected);
        const groups = includeGroupData ? await bridge.groups() : [];
        if (signal.aborted) return;
        const groupData = groups.filter(group => group.members.length > 0 && group.members.every(member => selectedIds.has(member.accountId)));
        const library = includeFavoriteData ? await exportLibraryForTransfer() : [];
        if (signal.aborted) return;
        const favorites: WorkdataFavoriteDto[] = library.map(item => ({
          id: item.record.id, kind: item.record.kind, title: item.record.title, prompt: item.record.prompt, tags: item.record.tags,
          fileName: item.record.fileName, mime: item.record.mime, blobSize: item.record.blobSize,
          blobBase64: item.blobBase64, createdAt: item.record.createdAt, updatedAt: item.record.updatedAt,
        }));
        const groupHistories: WorkdataGroupHistoryDto[] = [];
        if (includeHistoryData && groupData.length && typeof bridge.loadGroupHistory === 'function') {
          for (const group of groupData) {
            const history = await bridge.loadGroupHistory(group.id).catch(() => []);
            if (signal.aborted) return;
            if (history.length) {
              groupHistories.push({
                groupId: group.id,
                messages: history.map(msg => ({
                  id: msg.id,
                  kind: msg.kind,
                  createdAt: msg.createdAt,
                  text: msg.text,
                  accountId: msg.accountId ?? null,
                  authorName: msg.authorName ?? null,
                  status: msg.status === 'timeout' ? 'error' : (msg.status ?? null),
                  mediaCount: msg.mediaCount ?? null,
                  mediaKinds: msg.mediaKinds ?? [],
                  interactiveCard: msg.interactiveCard ?? null,
                  cardSummary: msg.cardSummary ?? null,
                  hasPopup: Boolean(msg.hasPopup),
                })),
              });
            }
          }
        }
        const payload: WorkdataPayloadDto = groupHistories.length
          ? { version: 1, accounts: accountData, favorites, groups: groupData, groupHistories }
          : { version: 1, accounts: accountData, favorites, groups: groupData };
        if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > MAX_WORKDATA_PAYLOAD_BYTES) throw new Error('workdata-payload-too-large');
        const signed = await bridge.exportWorkdata(target, payload, password, devicePassphrase);
        if (signal.aborted) return;
        bundle = signed; notice = '已生成签名加密工作数据包。请通过独立渠道传递密文和口令；此包不含登录资料。';
      });
    } else if (form.matches('[data-workdata-preview]')) {
      const envelopeInput = form.querySelector<HTMLTextAreaElement>('[name="envelope"]')!;
      const passwordInput = form.querySelector<HTMLInputElement>('[name="passphrase"]')!;
      const envelope = envelopeInput.value.trim(); const password = passwordInput.value; passwordInput.value = '';
      void run('验证签名、配对来源和加密包…', async signal => {
        if (!device || !devicePassphrase || !envelope || envelope.length > 33_558_528 || password.length < 12) throw new Error('invalid-package');
        const next = await bridge.previewWorkdata(envelope, password);
        if (signal.aborted) return;
        preview = next; mappingSelections = new Map(); notice = '包已验证。请选择每个来源账号对应的本机账号，或明确跳过。';
      });
    }
  });

  element.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button || busy || disposed) return;
    const peer = button.dataset.workdataRevoke;
    if (peer) {
      void run('撤销本机配对…', async signal => {
        const accepted = devicePassphrase && await confirm('撤销设备配对', `阻止本机接受来自设备 ${peer} 的新工作数据包？这不会删除对端已经导入的数据。`, signal);
        if (signal.aborted) return;
        if (!accepted) { notice = '已取消撤销。'; return; }
        const summary = await bridge.revokeWorkdataDevice(peer, devicePassphrase);
        if (signal.aborted) return;
        device = summary;
        if (preview?.sourceDeviceId === peer) preview = null;
        notice = '已撤销该设备在本机的配对。';
      });
    } else if (button.matches('[data-workdata-import]') && preview) {
      const source = preview;
      const mapping: WorkdataAccountMappingDto[] = source.accounts.map(account => ({ sourceAccountId: account.accountId, targetAccountId: mappingSelections.get(account.accountId) || null }));
      const summary = mapping.map(item => `${source.accounts.find(account => account.accountId === item.sourceAccountId)?.accountName ?? item.sourceAccountId} → ${item.targetAccountId ? snapshot?.accounts.find(account => account.id === item.targetAccountId)?.name ?? item.targetAccountId : '跳过'}`).join('；');
      void run('合并已确认的工作数据…', async signal => {
        const accepted = devicePassphrase && await confirm('确认导入工作数据', `来源设备 ${source.sourceDeviceId}；账号映射：${summary || '无'}；收藏 ${source.favoriteCount} 项、协作组 ${source.groupCount} 个。此操作合并本机数据，不导入登录态。`, signal);
        if (signal.aborted) return;
        if (!accepted) { notice = '已取消导入。'; return; }
        if (mapping.some(({ targetAccountId }) => targetAccountId && !snapshot?.accounts.some(account => account.id === targetAccountId))) throw new Error('target-changed');
        const result = await bridge.confirmWorkdataImport(source.previewId, mapping, true);
        if (signal.aborted) return;
        await applyImportedData(result, signal);
        if (signal.aborted) return;
        await bridge.commitWorkdataImport(source.previewId);
        if (signal.aborted) return;
        preview = null; mappingSelections = new Map(); notice = `已导入 ${result.mappedAccounts} 个账号映射、${result.favoriteCount} 项收藏和 ${result.groupCount} 个协作组${result.groupHistoryCount ? `、${result.groupHistoryCount} 条群聊记录` : ''}。`;
      });
    }
  });

  return {
    element,
    update(next): void {
      if (disposed) return;
      const accountsChanged = JSON.stringify(snapshot?.accounts.map(({ id, name }) => [id, name])) !== JSON.stringify(next?.accounts.map(({ id, name }) => [id, name]));
      const reopening = !visible || !element.hasChildNodes();
      snapshot = next; visible = true;
      if (next && selectionInitialized) selectedAccounts = new Set([...selectedAccounts].filter(id => next.accounts.some(account => account.id === id)));
      if (accountsChanged) {
        for (const [sourceId, targetId] of mappingSelections) {
          if (!next?.accounts.some(account => account.id === targetId)) mappingSelections.delete(sourceId);
        }
      }
      if (reopening || (accountsChanged && !busy)) render();
    },
    hide(): void {
      visible = false; operation?.abort(); operation = null; busy = false;
      device = null; devicePassphrase = ''; preview = null; bundle = ''; peerFingerprint = '';
      notice = ''; error = '';
      mappingSelections.clear(); element.replaceChildren();
    },
    dispose(): void { this.hide(); disposed = true; },
  };
}
