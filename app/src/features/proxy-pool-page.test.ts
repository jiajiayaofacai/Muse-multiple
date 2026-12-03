// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountDto } from '../../contracts/workspace';
import type { NativeBridge } from '../bridge/native';
import type { AccountProxyRoute, ProxyNode, ProxyPool, ProxyPoolSnapshot } from '../../contracts/feature-expansion';
import { createProxyPoolPage } from './proxy-pool-page';

const accounts: AccountDto[] = [{ id: 'account-a', name: 'Alpha', note: '', lastUsedAt: 0 }];
const poolSnapshot: ProxyPoolSnapshot = {
  revision: 1,
  pools: [{ id: 'pool-a', name: '本机线路', nodes: [{ id: 'node-a', label: '线路 A', host: '127.0.0.1', port: 8080, scheme: 'http' }] }],
  routes: [],
};
const boundSnapshot: ProxyPoolSnapshot = {
  ...poolSnapshot, revision: 2,
  routes: [{ accountId: 'account-a', poolId: 'pool-a', selectedNodeId: null, state: 'unassigned', checkedAt: null, safeMessage: '新网页尚未选路' }],
};
const genericError = '原生操作未完成。请查看控制台中的安全诊断，或重新启动应用后重试。';
type ProxyBridge = Pick<NativeBridge, 'proxyPools' | 'saveProxyPool' | 'deleteProxyPool' | 'testProxyNodes' | 'bindProxyPool' | 'unbindProxyPool' | 'refreshProxyRoute'>;
const cleanups: (() => void)[] = [];
const originalConfirm = Object.getOwnPropertyDescriptor(window, 'confirm');
beforeEach(() => { window.confirm = vi.fn().mockReturnValue(false); });
afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup());
  vi.restoreAllMocks();
  if (originalConfirm) Object.defineProperty(window, 'confirm', originalConfirm);
  else Reflect.deleteProperty(window, 'confirm');
});

function query<T extends HTMLElement = HTMLElement>(host: HTMLElement, selector: string): T {
  const element = host.querySelector<T>(selector);
  expect(element, selector).not.toBeNull();
  return element!;
}
function input(host: HTMLElement, name: string, value: string, event = 'input') {
  const element = query<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(host, `[name="${name}"]`);
  element.value = value;
  element.dispatchEvent(new Event(event, { bubbles: true }));
}
function submit(host: HTMLElement) {
  query(host, '.proxy-pool-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
function mount(overrides: Partial<ProxyBridge> = {}, nextAccounts = accounts) {
  const bridge = {
    proxyPools: vi.fn().mockResolvedValue(structuredClone(poolSnapshot)),
    saveProxyPool: vi.fn().mockImplementation(async (pool: ProxyPool) => ({ revision: 3, pools: [pool], routes: [] })),
    deleteProxyPool: vi.fn().mockResolvedValue({ revision: 3, pools: [], routes: [] }),
    testProxyNodes: vi.fn().mockResolvedValue([]),
    bindProxyPool: vi.fn().mockResolvedValue(structuredClone(boundSnapshot)),
    unbindProxyPool: vi.fn().mockResolvedValue(structuredClone(poolSnapshot)),
    refreshProxyRoute: vi.fn().mockResolvedValue(structuredClone(boundSnapshot)),
    ...overrides,
  };
  const host = document.createElement('div');
  document.body.append(host);
  const page = createProxyPoolPage(host, bridge as unknown as NativeBridge);
  cleanups.push(() => { page.dispose(); host.remove(); });
  page.show(nextAccounts);
  return { host, page, bridge };
}
async function loaded(overrides: Partial<ProxyBridge> = {}, nextAccounts = accounts) {
  const result = mount(overrides, nextAccounts);
  await vi.waitFor(() => expect(query(result.host, '.feature-notice').textContent).toContain('revision'));
  return result;
}
function selectPool(host: HTMLElement, poolId = 'pool-a') { input(host, 'poolId', poolId, 'change'); }
function bind(host: HTMLElement, poolId: string) {
  const select = query<HTMLSelectElement>(host, '[data-proxy-account="account-a"]');
  select.value = poolId;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('代理池编辑、节点与测试', () => {
  it('无账号及无代理池时展示明确的空状态', async () => {
    const { host } = await loaded({ proxyPools: vi.fn().mockResolvedValue({ revision: 0, pools: [], routes: [] }) }, []);
    expect(host.textContent).toContain('请先添加 Muse 账号。');
    expect(query<HTMLSelectElement>(host, '[name="poolId"]').options).toHaveLength(1);
    expect(host.querySelector('[data-proxy-delete]')).toBeNull();
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('');
  });

  it('编辑既有池时保留未变节点 ID，并只提交去空格后的名称', async () => {
    const { host, bridge } = await loaded();
    selectPool(host);
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('本机线路');
    expect(query<HTMLTextAreaElement>(host, '[name="nodes"]').value).toBe('线路 A | 127.0.0.1 | 8080');
    input(host, 'name', '  更新线路  ');
    submit(host);
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('代理池已保存在本机；线路变更后需要重新检查。'));
    expect(bridge.saveProxyPool).toHaveBeenCalledExactlyOnceWith({ ...poolSnapshot.pools[0], name: '更新线路' });
    expect(query<HTMLSelectElement>(host, '[name="poolId"]').value).toBe('pool-a');
  });

  it('新增 SOCKS5 池跳过空行、转换整数端口并为新节点分配不同 ID', async () => {
    const { host, bridge } = await loaded();
    input(host, 'name', '  新线路  ');
    input(host, 'scheme', 'socks5', 'change');
    input(host, 'nodes', ['', '  本地 | localhost | 1  ', '', '备用 | 127.0.0.2 | 65535', ''].join(String.fromCharCode(13, 10)));
    submit(host);
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toContain('已保存在本机'));
    expect(bridge.saveProxyPool).toHaveBeenCalledOnce();
    const saved = vi.mocked(bridge.saveProxyPool).mock.calls[0][0];
    expect(saved).toEqual({ id: expect.any(String), name: '新线路', nodes: [
      { id: expect.any(String), label: '本地', host: 'localhost', port: 1, scheme: 'socks5' },
      { id: expect.any(String), label: '备用', host: '127.0.0.2', port: 65535, scheme: 'socks5' },
    ] });
    expect(new Set([saved.id, ...saved.nodes.map((node: ProxyNode) => node.id)]).size).toBe(3);
    expect(query<HTMLSelectElement>(host, '[name="poolId"]').value).toBe(saved.id);
  });

  it('改变代理协议会生成新节点 ID，不误用原 HTTP 节点身份', async () => {
    const { host, bridge } = await loaded();
    selectPool(host);
    input(host, 'scheme', 'socks5', 'change');
    submit(host);
    await vi.waitFor(() => expect(bridge.saveProxyPool).toHaveBeenCalledOnce());
    const node = vi.mocked(bridge.saveProxyPool).mock.calls[0][0].nodes[0];
    expect(node).toMatchObject({ scheme: 'socks5', host: '127.0.0.1', port: 8080 });
    expect(node.id).not.toBe('node-a');
  });

  it.each([
    ['无节点', `  ${String.fromCharCode(10)} `],
    ['少一列', '线路 | localhost'],
    ['多一列', '线路 | localhost | 80 | extra'],
    ['缺少名称', ' | localhost | 80'],
    ['缺少主机', '线路 | | 80'],
    ['端口为零', '线路 | localhost | 0'],
    ['端口越界', '线路 | localhost | 65536'],
    ['小数端口', '线路 | localhost | 1.5'],
    ['非数字端口', '线路 | localhost | invalid'],
  ])('%s 不触发保存或探测，并保留输入', async (_label, nodes) => {
    const { host, bridge } = await loaded();
    input(host, 'name', '草稿');
    input(host, 'nodes', nodes);
    submit(host);
    expect(query(host, '.feature-notice').textContent).toBe(genericError);
    query<HTMLButtonElement>(host, '[data-proxy-test]').click();
    expect(bridge.saveProxyPool).not.toHaveBeenCalled();
    expect(bridge.testProxyNodes).not.toHaveBeenCalled();
    expect(query<HTMLTextAreaElement>(host, '[name="nodes"]').value).toBe(nodes);
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('草稿');
  });

  it('八个节点可以提交测试；九节点原生上限错误保留完整草稿', async () => {
    const testProxyNodes = vi.fn().mockResolvedValue([]);
    const saveProxyPool = vi.fn().mockRejectedValue({ safeMessage: '每个代理池最多 8 个节点。' });
    const { host } = await loaded({ testProxyNodes, saveProxyPool });
    const lines = Array.from({ length: 8 }, (_, index) => `线路 ${index + 1} | 127.0.0.1 | ${8000 + index}`).join(String.fromCharCode(10));
    input(host, 'name', '边界线路');
    input(host, 'nodes', lines);
    query<HTMLButtonElement>(host, '[data-proxy-test]').click();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(host, '[data-proxy-test]').disabled).toBe(false));
    expect(testProxyNodes).toHaveBeenCalledOnce();
    expect(testProxyNodes.mock.calls[0][0]).toHaveLength(8);
    const ninth = `${lines}
线路 9 | 127.0.0.1 | 8008`;
    input(host, 'nodes', ninth);
    submit(host);
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('每个代理池最多 8 个节点。'));
    // 节点上限由原生层校验；页面向其提交九个节点并安全展示拒绝结果。
    expect(saveProxyPool.mock.calls[0][0].nodes).toHaveLength(9);
    expect(query<HTMLTextAreaElement>(host, '[name="nodes"]').value).toBe(ninth);
    expect(query<HTMLSelectElement>(host, '[name="poolId"]').value).toBe('');
  });

  it('测试结果展示当前草稿名称、可达性与延迟，并转义结果文案', async () => {
    const results = [
      { nodeId: 'node-a', reachable: true, latencyMs: 12, message: '隧道可达' },
      { nodeId: 'node-b', reachable: false, latencyMs: null, message: '<img src=x onerror=alert(1)>' },
      { nodeId: '<unknown>', reachable: false, latencyMs: null, message: '额外诊断' },
    ];
    const { host, bridge } = await loaded({ testProxyNodes: vi.fn().mockResolvedValue(results) });
    selectPool(host);
    input(host, 'nodes', `线路 A | 127.0.0.1 | 8080
备用 | localhost | 8081`);
    query<HTMLButtonElement>(host, '[data-proxy-test]').click();
    await vi.waitFor(() => expect(host.querySelectorAll('.proxy-test-results li')).toHaveLength(3));
    expect(bridge.testProxyNodes).toHaveBeenCalledWith([poolSnapshot.pools[0].nodes[0], expect.objectContaining({ label: '备用', port: 8081 })]);
    expect(query(host, 'li.available').textContent).toBe('线路 A：隧道可达（12 ms）');
    expect(query(host, 'li.unavailable').textContent).toBe('备用：<img src=x onerror=alert(1)>');
    expect(host.querySelector('.proxy-test-results img')).toBeNull();
    expect(host.querySelectorAll('li')[2].textContent).toBe('<unknown>：额外诊断');
    selectPool(host, '');
    expect(host.querySelectorAll('.proxy-test-results li')).toHaveLength(0);
    expect(query<HTMLTextAreaElement>(host, '[name="nodes"]').value).toBe('');
    expect(query<HTMLSelectElement>(host, '[name="scheme"]').value).toBe('http');
  });

  it('删除取消不调用桥接，确认删除后重置编辑器与选项', async () => {
    const { host, bridge } = await loaded();
    selectPool(host);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    query<HTMLButtonElement>(host, '[data-proxy-delete]').click();
    expect(confirm).toHaveBeenCalledWith('删除此未绑定代理池？如仍有关联账号，需先逐个明确解除绑定。');
    expect(bridge.deleteProxyPool).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    query<HTMLButtonElement>(host, '[data-proxy-delete]').click();
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('代理池已删除。'));
    expect(bridge.deleteProxyPool).toHaveBeenCalledExactlyOnceWith('pool-a');
    expect(host.querySelector('[data-proxy-delete]')).toBeNull();
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('');
    expect(query<HTMLTextAreaElement>(host, '[name="nodes"]').value).toBe('');
    expect(query<HTMLSelectElement>(host, '[name="poolId"]').options).toHaveLength(1);
  });
});

describe('账号代理绑定与选路', () => {
  it('绑定取消后恢复原选择，确认后只更新所选账号', async () => {
    const { host, bridge } = await loaded();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    bind(host, 'pool-a');
    expect(confirm).toHaveBeenCalledWith('绑定线路只影响之后创建的网页；已有标签不会关闭。继续绑定？');
    expect(bridge.bindProxyPool).not.toHaveBeenCalled();
    expect(query<HTMLSelectElement>(host, '[data-proxy-account]').value).toBe('');
    confirm.mockReturnValue(true);
    bind(host, 'pool-a');
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('账号代理绑定已更新。已有网页保持不变；新建网页采用新设置。'));
    expect(bridge.bindProxyPool).toHaveBeenCalledExactlyOnceWith('account-a', 'pool-a');
    expect(bridge.unbindProxyPool).not.toHaveBeenCalled();
    expect(query<HTMLSelectElement>(host, '[data-proxy-account]').value).toBe('pool-a');
  });

  it('解绑需单独确认，成功后移除检查按钮并明确回到工作台默认代理', async () => {
    const { host, bridge } = await loaded({ proxyPools: vi.fn().mockResolvedValue(boundSnapshot) });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    bind(host, '');
    expect(confirm).toHaveBeenCalledWith('解除后，此账号之后创建的网页将使用工作台默认代理设置。继续？');
    expect(bridge.unbindProxyPool).not.toHaveBeenCalled();
    expect(query<HTMLSelectElement>(host, '[data-proxy-account]').value).toBe('pool-a');
    confirm.mockReturnValue(true);
    bind(host, '');
    await vi.waitFor(() => expect(host.querySelector('[data-proxy-check]')).toBeNull());
    expect(bridge.unbindProxyPool).toHaveBeenCalledExactlyOnceWith('account-a');
    expect(bridge.bindProxyPool).not.toHaveBeenCalled();
    expect(query(host, '.proxy-account-row small').textContent).toBe('使用工作台默认代理');
  });

  it.each<[AccountProxyRoute['state'], string | null, number | null, string]>([
    ['ready', 'node-a', Date.now(), '已选线路：线路 A'],
    ['ready', 'missing-node', Date.now(), '已选线路：线路已选'],
    ['ready', 'node-a', Date.now() - 121_000, '检查已过期；新网页会阻止直连'],
    ['unavailable', null, null, '线路不可用；新网页会阻止直连'],
    ['unassigned', null, null, '尚未选定线路；新网页会阻止直连'],
    ['checking', null, null, '尚未选定线路；新网页会阻止直连'],
  ])('%s 路由显示安全状态：%s', async (state, selectedNodeId, checkedAt, expected) => {
    const route = { ...boundSnapshot.routes[0], state, selectedNodeId, checkedAt, safeMessage: '<b>安全诊断</b>' };
    const { host } = await loaded({ proxyPools: vi.fn().mockResolvedValue({ ...boundSnapshot, routes: [route] }) });
    expect(query(host, '.proxy-account-row small').textContent).toBe(`${expected} · <b>安全诊断</b>`);
    expect(host.querySelector('.proxy-account-row small b')).toBeNull();
  });

  it('刷新线路只调用目标账号并使用返回快照展示已选节点', async () => {
    const ready = { ...boundSnapshot, revision: 3, routes: [{ ...boundSnapshot.routes[0], state: 'ready', selectedNodeId: 'node-a', checkedAt: Date.now(), safeMessage: null }] };
    const { host, bridge } = await loaded({ proxyPools: vi.fn().mockResolvedValue(boundSnapshot), refreshProxyRoute: vi.fn().mockResolvedValue(ready) });
    query<HTMLButtonElement>(host, '[data-proxy-check]').click();
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe('线路检查完成；只有本次测试通过的代理隧道会用于新建网页。'));
    expect(bridge.refreshProxyRoute).toHaveBeenCalledExactlyOnceWith('account-a');
    expect(query(host, '.proxy-account-row small').textContent).toBe('已选线路：线路 A');
  });
});

describe('代理池错误、草稿与生命周期', () => {
  it.each(['读取', '保存', '测试', '绑定', '解绑', '选路', '删除'] as const)('%s失败只展示安全文案，不丢草稿或静默解绑', async action => {
    const failure = { safeMessage: '操作被安全策略阻止。', detail: 'secret-token' };
    const failed = vi.fn().mockRejectedValue(failure);
    const overrides: Partial<ProxyBridge> = { proxyPools: vi.fn().mockResolvedValue(boundSnapshot) };
    if (action === '读取') overrides.proxyPools = failed;
    if (action === '保存') overrides.saveProxyPool = failed;
    if (action === '测试') overrides.testProxyNodes = failed;
    if (action === '绑定') overrides.bindProxyPool = failed;
    if (action === '解绑') overrides.unbindProxyPool = failed;
    if (action === '选路') overrides.refreshProxyRoute = failed;
    if (action === '删除') overrides.deleteProxyPool = failed;
    const { host } = mount(overrides);
    if (action !== '读取') {
      await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toContain('revision'));
      selectPool(host);
      input(host, 'name', '未保存草稿');
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      if (action === '保存') submit(host);
      if (action === '测试') query<HTMLButtonElement>(host, '[data-proxy-test]').click();
      if (action === '绑定') bind(host, 'pool-a');
      if (action === '解绑') bind(host, '');
      if (action === '选路') query<HTMLButtonElement>(host, '[data-proxy-check]').click();
      if (action === '删除') query<HTMLButtonElement>(host, '[data-proxy-delete]').click();
    }
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe(failure.safeMessage));
    expect(failed).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain('secret-token');
    expect(query<HTMLButtonElement>(host, '[data-proxy-test]').disabled).toBe(false);
    if (action !== '读取') {
      expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('未保存草稿');
      expect(query<HTMLSelectElement>(host, '[data-proxy-account]').value).toBe('pool-a');
    }
  });

  it('未知原生错误隐藏内部 URL 与凭据，保留安全默认提示', async () => {
    const { host } = mount({ proxyPools: vi.fn().mockRejectedValue(new Error('https://internal.invalid/?token=secret-token')) });
    await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toBe(genericError));
    expect(host.textContent).not.toContain('secret-token');
    expect(host.textContent).not.toContain('internal.invalid');
  });

  it('重复 show 不重载；账号重命名和卸载后重挂保留当前草稿', async () => {
    const { host, page, bridge } = await loaded();
    selectPool(host);
    input(host, 'name', '未保存 <草稿>');
    input(host, 'scheme', 'socks5', 'change');
    input(host, 'nodes', '草稿 | localhost | 9999');
    page.show(accounts);
    expect(bridge.proxyPools).toHaveBeenCalledOnce();
    const renamed = [{ ...accounts[0], name: '新名称 <Alpha>' }];
    page.show(renamed);
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('未保存 <草稿>');
    expect(query<HTMLSelectElement>(host, '[name="scheme"]').value).toBe('socks5');
    expect(query(host, '.proxy-account-row span').textContent).toBe('新名称 <Alpha>');
    expect(host.querySelector('alpha')).toBeNull();
    page.dispose();
    expect(host.childElementCount).toBe(0);
    page.show(renamed);
    await vi.waitFor(() => expect(query<HTMLButtonElement>(host, '[data-proxy-test]').disabled).toBe(false));
    expect(bridge.proxyPools).toHaveBeenCalledTimes(2);
    expect(query<HTMLTextAreaElement>(host, '[name="nodes"]').value).toBe('草稿 | localhost | 9999');
    expect(query<HTMLInputElement>(host, '[name="name"]').value).toBe('未保存 <草稿>');
  });

  it.each(['读取', '保存', '测试'] as const)('%s忙碌时禁用提交，dispose 后异步完成不重新挂载', async action => {
    let finish!: () => void;
    const pending = action === '测试'
      ? new Promise<[]>(resolve => { finish = () => resolve([]); })
      : new Promise<ProxyPoolSnapshot>(resolve => { finish = () => resolve(poolSnapshot); });
    const operation = vi.fn().mockReturnValue(pending);
    const overrides: Partial<ProxyBridge> = action === '读取' ? { proxyPools: operation } : action === '保存' ? { saveProxyPool: operation } : { testProxyNodes: operation };
    const { host, page } = mount(overrides);
    if (action !== '读取') {
      await vi.waitFor(() => expect(query(host, '.feature-notice').textContent).toContain('revision'));
      selectPool(host);
      if (action === '保存') submit(host);
      else query<HTMLButtonElement>(host, '[data-proxy-test]').click();
    }
    expect(query<HTMLButtonElement>(host, '.proxy-pool-form [type="submit"]').disabled).toBe(true);
    expect(query<HTMLButtonElement>(host, '[data-proxy-test]').disabled).toBe(true);
    expect(query<HTMLSelectElement>(host, '[data-proxy-account]').disabled).toBe(true);
    page.show([...accounts, { ...accounts[0], id: 'account-b', name: 'Beta' }]);
    expect(operation).toHaveBeenCalledOnce();
    page.dispose();
    finish();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(page.element, '[data-proxy-test]').disabled).toBe(false));
    expect(page.element.isConnected).toBe(false);
    expect(host.childElementCount).toBe(0);
    expect(operation).toHaveBeenCalledOnce();
  });
});
