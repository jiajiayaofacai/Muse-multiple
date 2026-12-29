// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import type { WorkdataImportResultDto } from '../../contracts/workdata-transfer';
import { createWorkdataTransferPanel, type WorkdataTransferBridge, type WorkdataTransferPanel } from './workdata-transfer-panel';

const library = vi.hoisted(() => ({ export: vi.fn(), import: vi.fn() }));
vi.mock('./creative-library', () => ({ exportLibraryForTransfer: library.export, importLibraryFromTransfer: library.import }));
const local = '11111111-1111-4111-8111-111111111111';
const peer = '22222222-2222-4222-a222-222222222222';
const accountA = '33333333-3333-4333-b333-333333333333';
const accountB = '44444444-4444-4444-8444-444444444444';
const source = '55555555-5555-4555-8555-555555555555';
const previewId = '66666666-6666-4666-8666-666666666666';
const devicePassword = 'synthetic-device-password';
const transferPassword = 'synthetic-transfer-password';
const snapshot: WorkspaceSnapshot = {
  revision: 1, activeAccountId: accountA, gateStatus: 'synthetic',
  accounts: [{ id: accountA, name: '本机 A', note: '', lastUsedAt: 1 }, { id: accountB, name: '本机 B', note: '', lastUsedAt: 1 }],
  tabs: [], runtimes: [], diagnostics: [],
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
};
const organization = { revision: 1, entries: snapshot.accounts.map(account => ({ accountId: account.id, tags: [], groupName: null, pinned: false, sortOrder: 0 })) };
const device = { deviceId: local, pairingCode: `muse-device-v1:${local}:synthetic:challenge:signature`, peers: [{ deviceId: peer, publicKey: 'synthetic-public', fingerprint: 'A'.repeat(32) }] };
const preview = { previewId, sourceDeviceId: peer, accounts: [{ accountId: source, accountName: '来源账号' }], favoriteCount: 1, groupCount: 1, expiresAt: Date.now() + 60_000 };
const imported: WorkdataImportResultDto = {
  mappedAccounts: 1, favoriteCount: 1, groupCount: 1,
  payload: {
    version: 1,
    accounts: [{ accountId: accountA, accountName: '来源账号', tags: ['导入标签'], groupName: '导入组', pinned: true, sortOrder: 3 }],
    favorites: [{ id: crypto.randomUUID(), kind: 'prompt', title: '合成提示', prompt: '合成内容', tags: [], fileName: null, mime: null, blobSize: 0, blobBase64: null, createdAt: 1, updatedAt: 1 }],
    groups: [{ id: crypto.randomUUID(), name: '导入协作组', members: [{ accountId: accountA, role: '审阅' }], sharedContext: '', createdAt: 1, updatedAt: 1 }],
  },
};
let bridge: { [K in keyof WorkdataTransferBridge]: ReturnType<typeof vi.fn> };
let confirm: ReturnType<typeof vi.fn<(title: string, message: string, signal?: AbortSignal) => Promise<boolean>>>;
let panel: WorkdataTransferPanel;
function input(selector: string, value: string): void {
  const field = panel.element.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector)!;
  field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true }));
}
function submit(selector: string): void { panel.element.querySelector(selector)!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }
async function unlock(): Promise<void> {
  input('[name="devicePassphrase"]', devicePassword); submit('[data-workdata-unlock]');
  await vi.waitFor(() => expect(panel.element.querySelector('[data-local-pairing-code]')).not.toBeNull());
}
function fillExport(): void {
  input('[name="targetDevice"]', peer); input('[name="passphrase"]', transferPassword); input('[name="passphraseConfirm"]', transferPassword);
}
async function previewImport(): Promise<void> {
  input('#workdata-envelope', 'synthetic-signed-ciphertext'); input('#workdata-import-pass', transferPassword);
  submit('[data-workdata-preview]');
  await vi.waitFor(() => expect(panel.element.querySelector('[data-source-map]')).not.toBeNull());
  input('[data-source-map]', accountA);
}
async function idle(): Promise<void> {
  await vi.waitFor(() => expect(panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')?.disabled).toBe(false));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
function nextTurn(): Promise<void> { return new Promise(resolve => setTimeout(resolve, 0)); }
function redrawAccounts(): void { panel.update({ ...snapshot, accounts: [...snapshot.accounts].reverse() }); }
beforeEach(() => {
  library.export.mockReset().mockResolvedValue([]); library.import.mockReset().mockResolvedValue(1);
  confirm = vi.fn().mockResolvedValue(true);
  bridge = {
    workdataDeviceSummary: vi.fn().mockResolvedValue(device), pairWorkdataDevice: vi.fn().mockResolvedValue({}), revokeWorkdataDevice: vi.fn().mockResolvedValue({ ...device, peers: [] }),
    exportWorkdata: vi.fn().mockResolvedValue('synthetic-signed-ciphertext'), previewWorkdata: vi.fn().mockResolvedValue(preview),
    confirmWorkdataImport: vi.fn().mockResolvedValue(imported), commitWorkdataImport: vi.fn().mockResolvedValue(undefined),
    accountOrganization: vi.fn().mockResolvedValue(organization), updateAccountOrganization: vi.fn().mockResolvedValue(snapshot),
    groups: vi.fn().mockResolvedValue([]), saveGroup: vi.fn().mockResolvedValue(imported.payload.groups),
  };
  panel = createWorkdataTransferPanel(bridge as WorkdataTransferBridge, confirm);
  document.body.append(panel.element); panel.update(snapshot);
});
afterEach(() => { panel.dispose(); panel.element.remove(); vi.restoreAllMocks(); });

describe('非敏感工作数据迁移', () => {
  it('默认不创建密钥、不包含收藏/协作组，解锁口令不写入 DOM', async () => {
    expect(bridge.workdataDeviceSummary).not.toHaveBeenCalled();
    expect(panel.element.textContent).toContain('不包含 Cookie');
    expect(panel.element.querySelector<HTMLInputElement>('[data-include-favorites]')!.checked).toBe(false);
    await unlock();
    expect(bridge.workdataDeviceSummary).toHaveBeenCalledWith(devicePassword);
    expect(panel.element.innerHTML).not.toContain(devicePassword);
  });
  it('导出先确认精确账号和目标，不默认读取收藏或协作组', async () => {
    await unlock(); fillExport(); submit('[data-workdata-export]');
    await vi.waitFor(() => expect(bridge.exportWorkdata).toHaveBeenCalledOnce());
    expect(confirm.mock.calls[0][1]).toContain('本机 A'); expect(confirm.mock.calls[0][1]).toContain(peer);
    expect(bridge.exportWorkdata).toHaveBeenCalledWith(peer, {
      version: 1, accounts: [{ accountId: accountA, accountName: '本机 A', tags: [], groupName: null, pinned: false, sortOrder: 0 }], favorites: [], groups: [],
    }, transferPassword, devicePassword);
    expect(library.export).not.toHaveBeenCalled(); expect(bridge.groups).not.toHaveBeenCalled();
    expect(panel.element.innerHTML).not.toContain(transferPassword);
  });
  it.each(['library', 'combined'] as const)('编码后超过 12 MiB 的 %s 数据不进入原生命令，并显示真实容量提示', async stage => {
    if (stage === 'library') library.export.mockRejectedValueOnce(new Error('workdata-payload-too-large'));
    else library.export.mockResolvedValueOnce([{ record: { ...imported.payload.favorites[0], blobSize: 10 * 1024 * 1024 }, blobBase64: 'A'.repeat(14 * 1024 * 1024) }]);
    await unlock(); fillExport();
    const include = panel.element.querySelector<HTMLInputElement>('[data-include-favorites]')!;
    include.checked = true; include.dispatchEvent(new Event('change'));
    submit('[data-workdata-export]');
    await vi.waitFor(() => expect(panel.element.textContent).toContain('编码后的工作数据包超过 12 MiB'));
    expect(bridge.exportWorkdata).not.toHaveBeenCalled();
    expect(panel.element.innerHTML).not.toContain(transferPassword);
  });

  it('隐藏后迟到确认不调用原生导出或读取本机资料，重进需重新解锁', async () => {
    await unlock(); fillExport();
    let approve!: (value: boolean) => void;
    confirm.mockImplementationOnce(() => new Promise(resolve => { approve = resolve; }));
    submit('[data-workdata-export]'); await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    panel.hide(); approve(true); await new Promise(resolve => setTimeout(resolve, 10));
    expect(bridge.exportWorkdata).not.toHaveBeenCalled(); expect(bridge.accountOrganization).not.toHaveBeenCalled();
    panel.update(snapshot);
    expect(panel.element.querySelector('[name="devicePassphrase"]')).not.toBeNull();
  });
  it('取消导入不读取或写入原生工作数据', async () => {
    await unlock(); await previewImport(); confirm.mockResolvedValueOnce(false);
    panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(bridge.confirmWorkdataImport).not.toHaveBeenCalled(); expect(library.import).not.toHaveBeenCalled(); expect(bridge.commitWorkdataImport).not.toHaveBeenCalled();
  });
  it('导入仅合并映射账号，全部写入完成后 commit', async () => {
    await unlock(); await previewImport(); panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    await vi.waitFor(() => expect(bridge.commitWorkdataImport).toHaveBeenCalledWith(previewId));
    expect(bridge.confirmWorkdataImport).toHaveBeenCalledWith(previewId, [{ sourceAccountId: source, targetAccountId: accountA }], true);
    expect(bridge.updateAccountOrganization).toHaveBeenCalledWith([
      { accountId: accountA, tags: ['导入标签'], groupName: '导入组', pinned: true, sortOrder: 3 }, organization.entries[1],
    ]);
    expect(library.import).toHaveBeenCalledWith([{ record: expect.objectContaining({ id: imported.payload.favorites[0].id }), blobBase64: null }], true);
    expect(bridge.commitWorkdataImport.mock.invocationCallOrder[0]).toBeGreaterThan(bridge.updateAccountOrganization.mock.invocationCallOrder[0]);
  });
  it('写入失败不得 commit；保留映射供本页面重试', async () => {
    library.import.mockRejectedValueOnce(new Error('synthetic-io-failure'));
    await unlock(); await previewImport(); panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    await idle(); expect(bridge.commitWorkdataImport).not.toHaveBeenCalled();
    expect(panel.element.textContent).toContain('未完成'); expect(panel.element.innerHTML).not.toContain('synthetic-io-failure');
    expect(panel.element.querySelector<HTMLSelectElement>('[data-source-map]')!.value).toBe(accountA);
    panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    await vi.waitFor(() => expect(bridge.commitWorkdataImport).toHaveBeenCalledOnce());
  });
  it('普通快照更新不抹掉正在输入的配对码和导出口令', async () => {
    await unlock(); input('[data-peer-code]', 'typing-pairing-code'); input('#workdata-export-pass', transferPassword);
    panel.update({ ...snapshot, revision: 2 });
    expect(panel.element.querySelector<HTMLTextAreaElement>('[data-peer-code]')!.value).toBe('typing-pairing-code');
    expect(panel.element.querySelector<HTMLInputElement>('#workdata-export-pass')!.value).toBe(transferPassword);
  });
  it('配对指纹绑定稳定 ID 和公钥，不受每次解锁的新挑战影响', async () => {
    await unlock();
    const publicKey = 'synthetic-peer-public-key';
    input('[data-peer-code]', `muse-device-v1:${peer}:${publicKey}:challenge-1:signature-1`);
    await vi.waitFor(() => expect(panel.element.querySelector('[data-computed-fingerprint]')?.textContent).toMatch(/^[A-F0-9]{32}$/));
    const fingerprint = panel.element.querySelector('[data-computed-fingerprint]')!.textContent;
    input('[data-peer-code]', `muse-device-v1:${peer}:${publicKey}:challenge-2:signature-2`);
    await vi.waitFor(() => expect(panel.element.querySelector('[data-computed-fingerprint]')?.textContent).toBe(fingerprint));
  });
  it('重开后即使输入同一配对码，也只显示本轮计算的指纹', async () => {
    await unlock();
    const old = deferred<ArrayBuffer>(); const fresh = deferred<ArrayBuffer>();
    vi.spyOn(crypto.subtle, 'digest').mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const code = `muse-device-v1:${peer}:synthetic:challenge:signature`;
    input('[data-peer-code]', code); panel.hide(); panel.update(snapshot); await unlock(); input('[data-peer-code]', code);
    const label = panel.element.querySelector('[data-computed-fingerprint]')!;
    old.resolve(new ArrayBuffer(32)); await nextTurn();
    expect(label.textContent).toBe('计算中…');
    fresh.resolve(new ArrayBuffer(32)); await nextTurn();
    expect(label.textContent).toBe('0'.repeat(32));
  });
  it.each(['pair', 'revoke'] as const)('%s 的旧摘要返回时不能重新解锁已重开的面板', async action => {
    await unlock();
    const old = deferred<typeof device>();
    if (action === 'pair') {
      bridge.workdataDeviceSummary.mockReturnValueOnce(old.promise);
      input('[data-peer-code]', `muse-device-v1:${peer}:synthetic:challenge:signature`);
      const label = panel.element.querySelector('[data-computed-fingerprint]')!;
      await vi.waitFor(() => expect(label.textContent).toMatch(/^[A-F0-9]{32}$/));
      input('[data-fingerprint-entry]', label.textContent!); submit('[data-workdata-pair]');
      await vi.waitFor(() => expect(bridge.workdataDeviceSummary).toHaveBeenCalledTimes(2));
    } else {
      bridge.revokeWorkdataDevice.mockReturnValueOnce(old.promise);
      panel.element.querySelector<HTMLButtonElement>('[data-workdata-revoke]')!.click();
      await vi.waitFor(() => expect(bridge.revokeWorkdataDevice).toHaveBeenCalledOnce());
    }
    panel.hide(); panel.update(snapshot);
    old.resolve(device); await nextTurn(); redrawAccounts();
    expect(panel.element.querySelector('[data-workdata-unlock]')).not.toBeNull();
    expect(panel.element.querySelector('[data-local-pairing-code]')).toBeNull();
    expect(panel.element.querySelector('[role="status"]')?.textContent).toBe('尚未进行迁移。');
  });
  it('上一轮确认迟到时不覆盖新一轮解锁提示', async () => {
    await unlock(); fillExport();
    const decision = deferred<boolean>(); confirm.mockReturnValueOnce(decision.promise);
    submit('[data-workdata-export]'); expect(confirm).toHaveBeenCalledOnce();
    panel.hide(); panel.update(snapshot); await unlock();
    decision.resolve(true); await nextTurn(); redrawAccounts();
    expect(panel.element.querySelector('[role="status"]')?.textContent).toBe('设备密钥已在本机解锁。');
    expect(bridge.accountOrganization).not.toHaveBeenCalled();
  });
  it.each(['accountOrganization', 'groups'] as const)('离页时导出正等待 %s，不继续读取后续数据', async stage => {
    await unlock(); fillExport();
    panel.element.querySelector<HTMLInputElement>('[data-include-groups]')!.click();
    panel.element.querySelector<HTMLInputElement>('[data-include-favorites]')!.click();
    const old = deferred<typeof organization | typeof imported.payload.groups>();
    bridge[stage].mockReturnValueOnce(old.promise); submit('[data-workdata-export]');
    await vi.waitFor(() => expect(bridge[stage]).toHaveBeenCalledOnce());
    panel.hide(); panel.update(snapshot); old.resolve(stage === 'groups' ? [] : organization);
    await nextTurn();
    if (stage === 'accountOrganization') expect(bridge.groups).not.toHaveBeenCalled();
    expect(library.export).not.toHaveBeenCalled(); expect(bridge.exportWorkdata).not.toHaveBeenCalled();
  });
  it.each(['accountOrganization', 'saveGroup'] as const)('销毁时导入正等待 %s，不开始后续收藏、组织写入或 commit', async stage => {
    await unlock(); await previewImport();
    if (stage === 'accountOrganization') bridge.confirmWorkdataImport.mockResolvedValueOnce({ ...imported, payload: { ...imported.payload, groups: [] } });
    const old = deferred<typeof organization | typeof imported.payload.groups>();
    bridge[stage].mockReturnValueOnce(old.promise);
    panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    await vi.waitFor(() => expect(bridge[stage]).toHaveBeenCalledOnce());
    panel.dispose(); old.resolve(stage === 'saveGroup' ? imported.payload.groups : organization); await nextTurn();
    expect(library.import).not.toHaveBeenCalled(); expect(bridge.updateAccountOrganization).not.toHaveBeenCalled();
    expect(bridge.commitWorkdataImport).not.toHaveBeenCalled(); expect(panel.element.hasChildNodes()).toBe(false);
  });
  it.each(['resolve', 'reject'] as const)('旧 commit %s 不清空或覆盖重开后的预览与映射', async outcome => {
    await unlock(); await previewImport();
    const old = deferred<void>(); bridge.commitWorkdataImport.mockReturnValueOnce(old.promise);
    panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    await vi.waitFor(() => expect(bridge.commitWorkdataImport).toHaveBeenCalledOnce());
    panel.hide(); panel.update(snapshot); await unlock(); await previewImport();
    if (outcome === 'resolve') old.resolve(); else old.reject(new Error('synthetic-commit-failure'));
    await nextTurn(); redrawAccounts();
    expect(panel.element.querySelector<HTMLSelectElement>('[data-source-map]')?.value).toBe(accountA);
    expect(panel.element.querySelector('[role="status"]')?.textContent).toContain('包已验证');
  });
  it('确认时已显示跳过的映射，不因本机账号在等待期间重新出现而恢复', async () => {
    await unlock(); await previewImport();
    panel.update({ ...snapshot, activeAccountId: accountB, accounts: snapshot.accounts.filter(account => account.id !== accountA) });
    expect(panel.element.querySelector<HTMLSelectElement>('[data-source-map]')!.value).toBe('');
    const decision = deferred<boolean>(); confirm.mockReturnValueOnce(decision.promise);
    bridge.confirmWorkdataImport.mockResolvedValueOnce({ ...imported, mappedAccounts: 0, payload: { ...imported.payload, accounts: [] } });
    panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    panel.update(snapshot); decision.resolve(true);
    await vi.waitFor(() => expect(bridge.confirmWorkdataImport).toHaveBeenCalledOnce());
    expect(confirm.mock.calls[0][1]).toContain('来源账号 → 跳过');
    expect(bridge.confirmWorkdataImport).toHaveBeenCalledWith(previewId, [{ sourceAccountId: source, targetAccountId: null }], true);
  });

  it('群聊文本记录默认关闭，显式勾选后随协作组导出并在导入时去重合并', async () => {
    const groupObj = { id: '77777777-7777-4777-8777-777777777777', name: 'G', members: [{ accountId: accountA, role: '' }], sharedContext: '', createdAt: 1, updatedAt: 1 };
    const loadGroupHistory = vi.fn().mockResolvedValue([{ id: 'h1', kind: 'user', createdAt: 10, text: 'hi' }]);
    const saveGroupHistory = vi.fn().mockImplementation(async (_gid, msgs) => msgs);
    bridge.groups.mockResolvedValue([groupObj]);
    bridge.loadGroupHistory = loadGroupHistory;
    bridge.saveGroupHistory = saveGroupHistory;
    await unlock();
    const includeHistory = panel.element.querySelector<HTMLInputElement>('[data-include-group-history]')!;
    expect(includeHistory.checked).toBe(false);
    const includeGroupsEl = panel.element.querySelector<HTMLInputElement>('[data-include-groups]')!;
    includeGroupsEl.checked = true; includeGroupsEl.dispatchEvent(new Event('change'));
    includeHistory.checked = true; includeHistory.dispatchEvent(new Event('change'));
    fillExport(); submit('[data-workdata-export]');
    await vi.waitFor(() => expect(bridge.exportWorkdata).toHaveBeenCalledOnce());
    expect(loadGroupHistory).toHaveBeenCalledWith(groupObj.id);
    expect(bridge.exportWorkdata.mock.calls[0][1].groupHistories).toEqual([
      { groupId: groupObj.id, messages: [expect.objectContaining({ id: 'h1', text: 'hi' })] },
    ]);

    bridge.previewWorkdata.mockResolvedValueOnce({ ...preview, groupHistoryCount: 1 });
    bridge.confirmWorkdataImport.mockResolvedValueOnce({
      ...imported,
      groupHistoryCount: 1,
      payload: {
        ...imported.payload,
        groupHistories: [{ groupId: groupObj.id, messages: [{ id: 'h2', kind: 'member', createdAt: 20, text: 'new' }] }],
      },
    });
    await previewImport();
    expect(panel.element.textContent).toContain('1 条群聊记录');
    panel.element.querySelector<HTMLButtonElement>('[data-workdata-import]')!.click();
    await vi.waitFor(() => expect(saveGroupHistory).toHaveBeenCalledWith(groupObj.id, expect.arrayContaining([
      expect.objectContaining({ id: 'h1' }),
      expect.objectContaining({ id: 'h2' }),
    ])));
  });
});
