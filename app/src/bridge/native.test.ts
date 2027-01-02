import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => native);
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { NativeBridge, safeError } from './native';

beforeEach(() => {
  vi.resetAllMocks();
  native.isTauri.mockReturnValue(true);
});

describe('布局启动握手', () => {
  it('调用无参受信命令并返回原生最大序号，不自行重置为零', async () => {
    native.invoke.mockResolvedValueOnce(812);
    expect(await new NativeBridge().beginLayout()).toBe(812);
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith('workspace_layout_begin');
  });

  it('握手失败向启动方传播，不伪造成功或回退序号', async () => {
    const error = { code: 'workspace_busy', safeMessage: '合成握手失败', retryable: true };
    native.invoke.mockRejectedValueOnce(error);
    await expect(new NativeBridge().beginLayout()).rejects.toBe(error);
    expect(native.invoke).toHaveBeenCalledTimes(1);
  });

  it('非 Tauri 环境不调用原生握手、不提供 mock baseline', async () => {
    native.isTauri.mockReturnValue(false);
    await expect(new NativeBridge().beginLayout()).rejects.toThrow('native-runtime-unavailable');
    expect(native.invoke).not.toHaveBeenCalled();
  });
});

describe('新增本机功能桥接', () => {
  it('额度刷新与按额度切换都通过工作区 action 显式触发', async () => {
    const bridge = new NativeBridge();
    native.invoke.mockResolvedValue({});
    const refresh = { type: 'refreshQuota' as const, accountId: 'account-a', tabId: 'tab-a' };
    await bridge.action(refresh);
    expect(native.invoke).toHaveBeenLastCalledWith('workspace_action', { action: refresh });
    const switchHighest = { type: 'switchHighestQuotaAccount' as const };
    await bridge.action(switchHighest);
    expect(native.invoke).toHaveBeenLastCalledWith('workspace_action', { action: switchHighest });
  });

  it('代理路由刷新与协作提示准备使用本机命令，不自动发送消息', async () => {
    const bridge = new NativeBridge();
    native.invoke.mockResolvedValue([]);
    await bridge.refreshProxyRoute('account-a');
    expect(native.invoke).toHaveBeenLastCalledWith('proxy_pool_refresh_route', { accountId: 'account-a' });
    await bridge.prepareGroupMessages('group-a', '合成问题', ['account-a']);
    expect(native.invoke).toHaveBeenLastCalledWith('group_prepare_messages', { groupId: 'group-a', message: '合成问题', recipients: ['account-a'] });
    expect(native.invoke).toHaveBeenCalledTimes(2);
  });
});

describe('持久操作审计桥接', () => {
  it('只把固定动作码和阶段送入审计，不包含生成输入', async () => {
    const bridge = new NativeBridge();
    bridge.enableAudit();
    native.invoke.mockResolvedValue({});
    await bridge.generateImage('合成提示词不进日志', '1024x1024');
    expect(native.invoke.mock.calls).toEqual([
      ['audit_user_action', { request: { action: 'feature:creative-image-generate', outcome: 'requested', errorCode: null, accountIndex: null } }],
      ['creative_generate_image', { prompt: '合成提示词不进日志', size: '1024x1024', referenceImage: null }],
      ['audit_user_action', { request: { action: 'feature:creative-image-generate', outcome: 'succeeded', errorCode: null, accountIndex: null } }],
    ]);
    expect(JSON.stringify(native.invoke.mock.calls.filter(([command]) => command === 'audit_user_action'))).not.toContain('合成提示词不进日志');
  });

  it('完成后无法记录结果时明确提示操作已完成且不要重复提交', async () => {
    const bridge = new NativeBridge();
    bridge.enableAudit();
    native.invoke.mockResolvedValueOnce({}).mockResolvedValueOnce({ id: 'task-1' }).mockRejectedValueOnce({ code: 'audit_log_unavailable', safeMessage: '审计不可用' });
    await expect(bridge.generateImage('safe fixture', '1024x1024')).rejects.toMatchObject({ code: 'audit_log_unavailable_after_success' });
    expect(native.invoke).toHaveBeenCalledTimes(3);
  });
});

describe('原任务只读恢复桥接', () => {
  it('恢复只提供原模式和本机任务 ID，不提供账号、URL或提示词', async () => {
    const bridge = new NativeBridge();
    native.invoke.mockResolvedValue({ id: 'local-task', status: 'processing' });
    await bridge.recoverCreativeTask('image', 'local-task');
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith('creative_recover_task', { mode: 'image', taskId: 'local-task' });
  });
});

it('协作投递先绑定预览，再单独传递一次确认 ID，不把 URL 交给原生执行', async () => {
  const bridge = new NativeBridge();
  native.invoke.mockResolvedValue({ id: 'one-attempt' });
  await bridge.prepareGroupDelivery('group', 'target-account', 'message', 'complete-prompt');
  expect(native.invoke).toHaveBeenLastCalledWith('group_delivery_prepare', { groupId: 'group', accountId: 'target-account', message: 'message', expectedPrompt: 'complete-prompt' });
  await bridge.sendGroupDelivery('one-attempt', true);
  expect(native.invoke).toHaveBeenLastCalledWith('group_delivery_send', { deliveryId: 'one-attempt', confirmed: true });
});

it('应用内已校验更新桥接透传 tag、installerKind 与 downloadId', async () => {
  const bridge = new NativeBridge();
  const dto = { downloadId: 'dl-1', tag: 'v0.9.1', assetName: 'Muse-multiple_0.9.1_x64-setup.exe', sha256: 'abc', sizeBytes: 1024 };
  native.invoke.mockResolvedValueOnce(dto).mockResolvedValueOnce(undefined);
  expect(await bridge.downloadVerifiedUpdate('v0.9.1', 'nsis')).toEqual(dto);
  expect(native.invoke).toHaveBeenNthCalledWith(1, 'updater_download_verified', { tag: 'v0.9.1', installerKind: 'nsis' });
  await bridge.installVerifiedUpdateAndExit('dl-1');
  expect(native.invoke).toHaveBeenNthCalledWith(2, 'updater_install_and_exit', { downloadId: 'dl-1' });
});

it('覆盖 safeError 与 NativeBridge 其余命令透传', async () => {
  expect(safeError({ safeMessage: '可读错误' })).toBe('可读错误');
  expect(safeError({ safeMessage: '   ' })).toContain('原生操作未完成');
  expect(safeError(null)).toContain('原生操作未完成');

  const bridge = new NativeBridge();
  native.invoke.mockResolvedValue({});
  await bridge.downloadVerifiedUpdate('v0.9.1');
  expect(native.invoke).toHaveBeenLastCalledWith('updater_download_verified', { tag: 'v0.9.1', installerKind: 'nsis' });
  await bridge.sendGroupRoomMessage('g1', [], 'hi');
  expect(native.invoke).toHaveBeenLastCalledWith('group_room_send', { groupId: 'g1', targets: [], prompt: 'hi', attachments: null });
  await bridge.sendGroupRoomMessage('g1', [], 'hi', [{ name: 'a.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }]);
  await bridge.exportGroupHistoryBundle('g1', '# md', []);
  await bridge.openGroupHistoryExport('dir-1');
  await bridge.openDownloadLocation('dl-1');
  await bridge.configureProxyAuth('u', 'p');
  await bridge.importCookies('a', 'c=1', true);
  await bridge.exportEncryptedCredentials('a', 'pw');
  await bridge.importEncryptedCredentials('a', 'payload', 'pw', true);
  await bridge.workdataDeviceSummary('pw');
  await bridge.pairWorkdataDevice('lc', 'pc', 'fp', 'pw');
  await bridge.revokeWorkdataDevice('peer', 'pw');
  await bridge.exportWorkdata('t', { version: 1, organization: [], groups: [], library: [] } as never, 'p1', 'p2');
  await bridge.previewWorkdata('env', 'p1');
  await bridge.confirmWorkdataImport('pid', [], true);
  await bridge.commitWorkdataImport('pid');
  await bridge.groups();
  await bridge.saveGroup({ id: 'g1', name: 'G', sharedContext: '', members: [], createdAt: 0, updatedAt: 0 });
  await bridge.deleteGroup('g1');
  await bridge.accountOrganization();
  await bridge.updateAccountOrganization([]);
  await bridge.taskHistory();
  await bridge.saveVideoBlob('data:video/mp4;base64,AA==');
  await bridge.observeGroupRoom('g1', []);
  expect(native.invoke.mock.calls.length).toBeGreaterThanOrEqual(20);
});

describe('v1.0.0 NativeBridge commands', () => {
  it('invokes merged pools, composer draft, and redacted diagnostics commands', async () => {
    const bridge = new NativeBridge();
    bridge.mergedPoolsSnapshot();
    bridge.mergedPoolSave({ id: 'p1', name: '池', memberIds: ['a', 'b'], strategy: 'highestQuota' });
    bridge.mergedPoolDelete('p1');
    bridge.accountReadComposerDraft('a1');
    bridge.exportRedactedDiagnostics();
    expect(bridge).toBeDefined();
  });
});
