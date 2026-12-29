import type { AccountDto } from '../../contracts/workspace';
import type { ProxyNode, ProxyNodeResult, ProxyPool, ProxyPoolSnapshot } from '../../contracts/feature-expansion';
import type { NativeBridge } from '../bridge/native';
import { safeError } from '../bridge/native';
import { escapeHtml as esc } from '../ui/markup';
import { accountLabel } from './workspace-state';

const id = () => crypto.randomUUID();
function parseNodes(text: string, scheme: ProxyNode['scheme'], previous: ProxyNode[]): ProxyNode[] {
  const old = new Map<string, string>(previous.map(node => [`${node.label}\u0000${node.host}\u0000${node.port}\u0000${node.scheme}`, node.id] as const));
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const parts = line.split('|').map(part => part.trim());
    if (parts.length !== 3) throw new Error('每行格式：名称 | 主机 | 端口');
    const [label, host, portText] = parts;
    const port = Number(portText);
    if (!label || !host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('代理节点名称、主机或端口无效');
    const key = `${label}\u0000${host}\u0000${port}\u0000${scheme}`;
    return { id: old.get(key) ?? id(), label, host, port, scheme };
  });
}

export function createProxyPoolPage(host: HTMLElement, bridge: NativeBridge) {
  const element = document.createElement('section');
  element.className = 'page proxy-pool-page';
  let accounts: AccountDto[] = [];
  let snapshot: ProxyPoolSnapshot = { revision: 0, pools: [], routes: [] };
  let selectedId: string | null = null;
  let results: ProxyNodeResult[] = [];
  let loading = false;
  let message = '';
  let error = '';
  let loaded = false;
  let draftName = '';
  let draftScheme: ProxyNode['scheme'] = 'http';
  let draftNodes = '';

  function selectDraft(pool: ProxyPool | null) {
    draftName = pool?.name ?? '';
    draftScheme = pool?.nodes[0]?.scheme ?? 'http';
    draftNodes = pool?.nodes.map(node => `${node.label} | ${node.host} | ${node.port}`).join('\n') ?? '';
  }
  function getDraftNodes(): ProxyNode[] {
    const pool = snapshot.pools.find(item => item.id === selectedId);
    const nodes = parseNodes(draftNodes, draftScheme, pool?.nodes ?? []);
    if (!nodes.length) throw new Error('请至少添加一个代理节点');
    return nodes;
  }
  function render() {
    const pool = snapshot.pools.find(item => item.id === selectedId) ?? null;
    const routeMap = new Map(snapshot.routes.map(route => [route.accountId, route]));
    const rows = accounts.map(account => {
      const route = routeMap.get(account.id);
      const checkedAt = route?.checkedAt;
      const expired = checkedAt !== null && checkedAt !== undefined && Date.now() - checkedAt > 2 * 60_000;
      const boundPool = snapshot.pools.find(item => item.id === route?.poolId);
      const node = boundPool?.nodes.find(item => item.id === route?.selectedNodeId);
      const routeStatus = !route ? '使用工作台默认代理' : expired ? '检查已过期；新网页会阻止直连' : route.state === 'ready' ? `已选线路：${node?.label ?? '线路已选'}` : route.state === 'unavailable' ? '线路不可用；新网页会阻止直连' : '尚未选定线路；新网页会阻止直连';
      const routeNote = route?.safeMessage ?? '';
      const display = accountLabel(account);
      return `<div class="proxy-account-row"><span>${esc(display)}</span><select data-proxy-account="${esc(account.id)}" aria-label="${esc(display)} 的代理池" ${loading ? 'disabled' : ''}><option value="">不使用代理池</option>${snapshot.pools.map(item => `<option value="${esc(item.id)}" ${route?.poolId === item.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select><small>${esc(routeStatus)}${routeNote ? ` · ${esc(routeNote)}` : ''}</small>${route?.poolId ? `<button type="button" data-proxy-check="${esc(account.id)}" ${loading ? 'disabled' : ''}>检查并自动选路</button>` : ''}</div>`;
    }).join('');
    const draftLabels = draftNodes.split(/\r?\n/).map(line => line.split('|')[0]?.trim()).filter(Boolean);
    const testRows = results.map((result, index) => `<li class="${result.reachable ? 'available' : 'unavailable'}">${esc(draftLabels[index] ?? result.nodeId)}：${esc(result.message)}${result.latencyMs === null ? '' : `（${result.latencyMs} ms）`}</li>`).join('');
    element.innerHTML = `<header class="page-heading"><div><h1>账号代理池</h1><p>线路在新建网页时按账号应用；已有标签不会被强制关闭。池内无可用线路时会阻止新网页，不静默改走默认直连。</p></div></header>
      <div class="proxy-master-detail">
      <section class="settings-card proxy-pool-editor"><div class="group-toolbar"><label>代理池<select name="poolId"><option value="">新建代理池</option>${snapshot.pools.map(item => `<option value="${esc(item.id)}" ${item.id === selectedId ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>${pool ? `<button type="button" class="danger-button" data-proxy-delete="${esc(pool.id)}">删除未绑定代理池</button>` : ''}</div><form class="proxy-pool-form"><label>代理池名称<input name="name" maxlength="48" value="${esc(draftName)}" placeholder="例如：工作线路" required></label><label>代理类型<select name="scheme"><option value="http" ${draftScheme === 'http' ? 'selected' : ''}>HTTP CONNECT</option><option value="socks5" ${draftScheme === 'socks5' ? 'selected' : ''}>SOCKS5</option></select></label><label>节点列表<textarea name="nodes" rows="5" placeholder="每行：名称 | 主机 | 端口&#10;线路一 | 127.0.0.1 | 8080">${esc(draftNodes)}</textarea></label><p class="group-note">不接受代理账号密码。检查会尝试建立到 Muse HTTPS 端口的代理隧道；不证明最终出口、Muse 登录或认证成功。</p><div class="proxy-test-results">${testRows ? `<ul>${testRows}</ul>` : ''}</div><div class="proxy-form-actions"><button type="button" class="secondary" data-proxy-test ${loading ? 'disabled' : ''}>${loading ? '处理中…' : '测试当前节点'}</button><button type="submit" class="primary" ${loading ? 'disabled' : ''}>保存代理池</button></div></form></section>
      <section class="settings-card proxy-bindings-card"><h2>账号绑定</h2>${rows || '<p>请先添加 Muse 账号。</p>'}<p class="group-note">更改或检查线路要求该账号没有打开标签或正在运行的创意任务。解除绑定是明确选择，之后新网页会使用工作台默认代理设置。</p></section></div><p class="feature-notice" role="status">${esc(error || message || (loaded ? `本机代理设置 revision ${snapshot.revision}。线路检查有效期约 2 分钟；页面创建时重新使用已选线路。` : '正在读取代理池…'))}</p>`;
    const nameInput = element.querySelector<HTMLInputElement>('[name="name"]');
    const schemeInput = element.querySelector<HTMLSelectElement>('[name="scheme"]');
    const nodesInput = element.querySelector<HTMLTextAreaElement>('[name="nodes"]');
    nameInput?.addEventListener('input', () => { draftName = nameInput.value; });
    schemeInput?.addEventListener('change', () => { draftScheme = schemeInput.value as ProxyNode['scheme']; });
    nodesInput?.addEventListener('input', () => { draftNodes = nodesInput.value; });
    element.querySelector<HTMLSelectElement>('[name="poolId"]')?.addEventListener('change', event => {
      selectedId = (event.target as HTMLSelectElement).value || null;
      results = [];
      error = '';
      message = '';
      selectDraft(snapshot.pools.find(item => item.id === selectedId) ?? null);
      render();
    });
    element.querySelector<HTMLFormElement>('.proxy-pool-form')?.addEventListener('submit', event => { event.preventDefault(); void save(); });
    element.querySelector<HTMLButtonElement>('[data-proxy-test]')?.addEventListener('click', () => { void test(); });
    element.querySelector<HTMLButtonElement>('[data-proxy-delete]')?.addEventListener('click', () => {
      if (selectedId && window.confirm('删除此未绑定代理池？如仍有关联账号，需先逐个明确解除绑定。')) void remove();
    });
    element.querySelectorAll<HTMLSelectElement>('[data-proxy-account]').forEach(select => select.addEventListener('change', () => {
      const accountId = select.dataset.proxyAccount;
      if (!accountId) return;
      if (select.value && !window.confirm('绑定线路只影响之后创建的网页；已有标签不会关闭。继续绑定？')) { render(); return; }
      if (!select.value && !window.confirm('解除后，此账号之后创建的网页将使用工作台默认代理设置。继续？')) { render(); return; }
      void bind(accountId, select.value);
    }));
    element.querySelectorAll<HTMLButtonElement>('[data-proxy-check]').forEach(button => button.addEventListener('click', () => {
      if (button.dataset.proxyCheck) void checkRoute(button.dataset.proxyCheck);
    }));
  }
  async function refresh() {
    loading = true; render();
    try { snapshot = await bridge.proxyPools(); loaded = true; }
    catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function save() {
    try {
      const nodes = getDraftNodes();
      const pool: ProxyPool = { id: selectedId ?? id(), name: draftName.trim(), nodes };
      loading = true; error = ''; message = ''; render();
      snapshot = await bridge.saveProxyPool(pool);
      selectedId = pool.id;
      message = '代理池已保存在本机；线路变更后需要重新检查。';
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function test() {
    try {
      const nodes = getDraftNodes();
      loading = true; error = ''; message = ''; results = []; render();
      results = await bridge.testProxyNodes(nodes);
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function bind(accountId: string, poolId: string) {
    try {
      loading = true; error = ''; message = ''; render();
      snapshot = poolId ? await bridge.bindProxyPool(accountId, poolId) : await bridge.unbindProxyPool(accountId);
      message = '账号代理绑定已更新。已有网页保持不变；新建网页采用新设置。';
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function checkRoute(accountId: string) {
    try {
      loading = true; error = ''; message = ''; render();
      snapshot = await bridge.refreshProxyRoute(accountId);
      message = '线路检查完成；只有本次测试通过的代理隧道会用于新建网页。';
    } catch (reason) { error = safeError(reason); }
    finally { loading = false; render(); }
  }
  async function remove() {
    try {
      if (!selectedId) return;
      loading = true; error = ''; render();
      snapshot = await bridge.deleteProxyPool(selectedId);
      selectedId = null; selectDraft(null); message = '代理池已删除。';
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
