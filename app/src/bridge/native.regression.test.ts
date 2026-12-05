import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import type { CollaborationGroup, ProxyPool } from '../../contracts/feature-expansion';

const native = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => native);
vi.mock('@tauri-apps/api/event', () => events);
import { NativeBridge, safeError } from './native';

beforeEach(() => { vi.resetAllMocks(); native.isTauri.mockReturnValue(true); });

describe('原生桥接基础回归', () => {
  it('先订阅事件再读取快照，dispose只撤销一次订阅', async () => {
    const order: string[] = [];
    const receive = vi.fn();
    const unlisten = vi.fn();
    events.listen.mockImplementation(async (name, handler) => { order.push(name); handler({ payload: { revision: 2 } }); return unlisten; });
    native.invoke.mockImplementation(async command => { order.push(command); return { revision: 1 }; });
    const bridge = new NativeBridge();
    await bridge.connect(receive);
    expect(order).toEqual(['workspace_changed', 'workspace_snapshot']);
    expect(receive.mock.calls).toEqual([[{ revision: 2 }], [{ revision: 1 }]]);
    bridge.dispose(); bridge.dispose();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it('初始快照失败会清理订阅并保留原错误', async () => {
    const error = { safeMessage: 'snapshot failed' };
    const unlisten = vi.fn();
    events.listen.mockResolvedValue(unlisten); native.invoke.mockRejectedValue(error);
    const bridge = new NativeBridge();
    await expect(bridge.connect(vi.fn())).rejects.toBe(error);
    bridge.dispose();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it('非原生环境不订阅事件，不执行管理命令，布局保持no-op', async () => {
    native.isTauri.mockReturnValue(false);
    const bridge = new NativeBridge();
    await bridge.connect(vi.fn());
    await expect(bridge.action({ type: 'retryProfileCleanup' })).rejects.toThrow('native-runtime-unavailable');
    await expect(bridge.beginLayout()).rejects.toThrow('native-runtime-unavailable');
    await expect(bridge.proxyPools()).rejects.toThrow('native-runtime-unavailable');
    await expect(bridge.generateVideo('合成', '16:9')).rejects.toThrow('native-runtime-unavailable');
    await bridge.layout({ x: 0, y: 0, width: 0, height: 0, visible: false, layoutSeq: 0 });
    expect(events.listen).not.toHaveBeenCalled(); expect(native.invoke).not.toHaveBeenCalled();
  });

  it('action及layout精确转发参数和原生错误', async () => {
    const bridge = new NativeBridge();
    const result = { revision: 4 } as WorkspaceSnapshot;
    const action = { type: 'retryProfileCleanup' } as const;
    const bounds = { x: 1, y: 2, width: 300, height: 200, visible: true, layoutSeq: 9 };
    native.invoke.mockResolvedValueOnce(result).mockResolvedValueOnce(undefined);
    await expect(bridge.action(action)).resolves.toBe(result);
    await bridge.layout(bounds);
    expect(native.invoke.mock.calls).toEqual([['workspace_action', { action }], ['workspace_layout', { bounds }]]);
    const error = new Error('native rejected'); native.invoke.mockRejectedValueOnce(error);
    await expect(bridge.layout(bounds)).rejects.toBe(error);
  });

  it('只展示非空safeMessage，不泄露普通异常', () => {
    expect(safeError({ safeMessage: '安全摘要' })).toBe('安全摘要');
    for (const error of [null, undefined, new Error('secret'), { safeMessage: 12 }, { safeMessage: '  ' }]) {
      expect(safeError(error)).toContain('原生操作未完成');
      expect(safeError(error)).not.toContain('secret');
    }
  });
});

describe('创意及四项扩展命令契约', () => {
  it('创意任务只转发提示、参考图和编号，本机缓存不接收文件路径', async () => {
    const bridge = new NativeBridge(); const image = 'data:image/png;base64,AAAA';
    await bridge.generateImage('灯塔', '1024x1024', image);
    await bridge.generateImage('灯塔', '1024x1024');
    await bridge.generateVideo('拉远', '16:9', image);
    await bridge.generateVideo('拉远', '16:9');
    await bridge.creativeTask('video', 'task-v');
    await bridge.saveCreativeResult('video', 'task-v');
    await bridge.saveVideoBlob('data:video/mp4;base64,AAAA');
    expect(native.invoke.mock.calls).toEqual([
      ['creative_generate_image', { prompt: '灯塔', size: '1024x1024', referenceImage: image }],
      ['creative_generate_image', { prompt: '灯塔', size: '1024x1024', referenceImage: null }],
      ['creative_generate_video', { prompt: '拉远', aspectRatio: '16:9', referenceImage: image }],
      ['creative_generate_video', { prompt: '拉远', aspectRatio: '16:9', referenceImage: null }],
      ['creative_get_task', { mode: 'video', taskId: 'task-v' }],
      ['creative_save_result', { mode: 'video', taskId: 'task-v' }],
      ['creative_save_local_result', { dataUrl: 'data:video/mp4;base64,AAAA' }],
    ]);
  });

  it('代理池和协作组每个命令映射一致，不提供远程发送入口', async () => {
    const bridge = new NativeBridge();
    const pool = { id: 'pool', name: '合成池', nodes: [] } as ProxyPool;
    const group = { id: 'group', name: '合成组', sharedContext: '', members: [], createdAt: 1, updatedAt: 1 } as CollaborationGroup;
    await bridge.proxyPools(); await bridge.saveProxyPool(pool); await bridge.deleteProxyPool('pool');
    await bridge.bindProxyPool('a', 'pool'); await bridge.unbindProxyPool('a');
    await bridge.testProxyNodes([]); await bridge.refreshProxyRoute('a');
    await bridge.groups(); await bridge.saveGroup(group); await bridge.deleteGroup('group');
    await bridge.prepareGroupMessages('group', '消息', ['a']);
    expect(native.invoke.mock.calls).toEqual([
      ['proxy_pool_snapshot', undefined], ['proxy_pool_save', { pool }], ['proxy_pool_delete', { poolId: 'pool' }],
      ['proxy_pool_bind', { accountId: 'a', poolId: 'pool' }], ['proxy_pool_unbind', { accountId: 'a' }],
      ['proxy_pool_test', { nodes: [] }], ['proxy_pool_refresh_route', { accountId: 'a' }],
      ['groups_snapshot', undefined], ['group_save', { group }], ['group_delete', { groupId: 'group' }],
      ['group_prepare_messages', { groupId: 'group', message: '消息', recipients: ['a'] }],
    ]);
    expect(bridge).not.toHaveProperty('sendGroupMessage');
  });
});
