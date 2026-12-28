const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = readFileSync(path.join(__dirname, '../../src-tauri/src/browser/account-probe.js'), 'utf8');
const nonce = '10000000-0000-4000-8000-000000000001';
const asset = '/_next/static/chunks/subscription.js';
const action = 'fedcba9876543210fedcba9876543210';
const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const png = Buffer.from(avatar.split(',')[1], 'base64');
const defaultSession = { status: 'assigned', vm_state: 'RUNNING', muse_profile: { name: '测试号', profile_picture_url: 'https://image.fbcdn.net/avatar.png' }, email: 'fixture@example.test' };
const face = defaultSession.muse_profile.profile_picture_url;
const assigned = { status: 'assigned', vm_state: 'RUNNING' };
const viewer = { display_name: '登录人', avatar_url: 'https://image.fbcdn.net/viewer.png' };
const emptyProfile = { detail: '', name: '', avatar: '', agentName: '', agentAvatar: '' };
let Window;
before(async () => { ({ Window } = await import('happy-dom')); });

// Only semantic structure is real. Images have no src attribute and cannot initiate a request.
function page(t, control, extra = '', shell = 'data-hatch-boot-surface') {
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  doc.body.innerHTML = `${extra}<main ${shell}>
    <h1>其他标题</h1><button data-testid="hatch-invite-friends-button">本地首字</button>
    <article data-message-role="assistant"><button data-testid="current-agent-profile"><span data-testid="agent-name">聊天对象</span></button></article>
    <aside data-testid="hatch-side-chats-panel-shell"><span data-testid="agent-name">其他组员</span></aside>
    <button data-testid="profile-menu-trigger"><span data-testid="account-name">登录人</span><img data-fixture-src="${viewer.avatar_url}"></button>
    ${control}</main>`;
  const forbidden = [];
  for (const el of doc.querySelectorAll('article, article span, aside, aside span, h1, [data-testid="account-name"]')) {
    for (const key of ['textContent', 'innerText']) Object.defineProperty(el, key, {
      get() { forbidden.push(key); throw Error('unrelated content'); },
    });
  }
  t.after(() => assert.deepEqual(forbidden, []));
  for (const el of doc.querySelectorAll('*')) {
    el.getClientRects = () => el.closest('[hidden]') ? [] : [{ width: 20, height: 20 }];
    el.checkVisibility = () => !el.closest('[hidden]');
  }
  for (const img of doc.querySelectorAll('img')) Object.defineProperties(img, {
    complete: { value: true }, naturalWidth: { value: 32 }, naturalHeight: { value: 32 },
    currentSrc: { value: img.dataset.fixtureSrc },
  });
  return doc;
}
const ownControl = (name = '织星', url = face) => `<button data-testid="account-menu-button" data-agent-id="self">
  <span data-testid="agent-name">${name}</span><img id="owned" data-testid="agent-avatar" data-fixture-src="${url}"></button>`;

// A synthetic Muse shell whose settings panel opens like the reference projects describe it:
// dock entry -> "设置" menu item -> dialog -> "通用" -> "使用情况" section with one progress bar.
function settingsPage(t, { used = '63', label = '已使用 63%', alreadyOpen = false, withClose = true, entry = 'dock', generalReadyAfter = 1 } = {}) {
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  doc.body.innerHTML = `<main data-hatch-boot-surface>
    ${entry === 'dock' ? '<button data-testid="hatch-dock-more" aria-label="更多">更多</button>' : entry === 'label' ? '<button aria-label="Settings">S</button>' : entry === 'more' ? '<button aria-label="更多">更多</button>' : ''}
    <div role="menu" hidden><button role="menuitem"><span>设置</span></button></div>
    <div role="dialog" ${alreadyOpen ? '' : 'hidden'}>
      <nav><button type="button" data-nav="general">通用</button></nav>
      <section data-section="usage" ${alreadyOpen ? '' : 'hidden'}><h2>使用情况</h2><div role="progressbar" ${used === null ? '' : `aria-valuenow="${used}"`}></div><p>${label}</p></section>
      ${withClose ? '<button aria-label="关闭">×</button>' : ''}
    </div></main>`;
  const menu = doc.querySelector('[role="menu"]');
  const dialog = doc.querySelector('[role="dialog"]');
  const section = doc.querySelector('[data-section="usage"]');
  const opener = doc.querySelector('[data-testid="hatch-dock-more"], [aria-label="Settings"], [aria-label="更多"]');
  const interactions = { menu: 0, general: 0 };
  const panel = { opens: 0, closes: 0 };
  if (opener) opener.addEventListener('click', () => { menu.hidden = false; });
  doc.querySelector('[role="menuitem"]').addEventListener('click', () => { interactions.menu += 1; menu.hidden = true; dialog.hidden = false; panel.opens += 1; });
  doc.querySelector('[data-nav="general"]').addEventListener('click', () => { interactions.general += 1; if (interactions.general >= generalReadyAfter) section.hidden = false; });
  const close = doc.querySelector('[aria-label="关闭"]');
  if (close) close.addEventListener('click', () => { dialog.hidden = true; panel.closes += 1; });
  doc.addEventListener('keydown', event => {
    if (event.key === ',' && (event.metaKey || event.ctrlKey)) { menu.hidden = true; dialog.hidden = false; panel.opens += 1; return; }
    if (event.key === 'Escape' && !dialog.hidden) panel.closes += 1;
    menu.hidden = true; dialog.hidden = true;
  });
  for (const el of doc.querySelectorAll('*')) {
    el.getClientRects = () => el.closest('[hidden]') ? [] : [{ width: 20, height: 20 }];
    el.checkVisibility = () => !el.closest('[hidden]');
  }
  return { doc, dom, menu, dialog, section, panel, interactions };
}

async function probe({ mode = 'session', session = defaultSession, sessionError = false, sessionHang = false, auth = { ok: true },
  imageError = false, origin = 'https://muse.ai', pathname = '/', doc = null, subscription = { usage: { percentUsed: 63 } },
  withAction = true, home = 200, timeout = false, slowMs = 0, scale = 0, seededIdentity = null } = {}) {
  const requests = [];
  const replies = [];
  const drawn = [];
  const untilAbort = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  const timers = (fn, ms) => setTimeout(fn, timeout ? 20 : scale ? Math.max(1, Math.round(ms * scale)) : ms);
  const stub = { scripts: [], querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ getContext: () => ({ drawImage(img) { drawn.push(img.id || 'bitmap'); } }), toDataURL: () => avatar }) };
  const next = vm.runInNewContext(script, {
    URL, URLSearchParams, AbortController, Blob, KeyboardEvent: doc?.defaultView?.KeyboardEvent,
    performance: { getEntriesByType: () => [{ name: `https://muse.ai${asset}` }] },
    window: seededIdentity ? { __museAccountIdentity: seededIdentity } : undefined,
    setTimeout: timers, clearTimeout,
    location: { origin, pathname, set href(value) { replies.push(new URL(value)); } },
    document: doc ? {
      get body() { return doc.body; },
      get title() { return doc.title; },
      get scripts() { return doc.scripts; },
      querySelector: selector => doc.querySelector(selector),
      querySelectorAll: selector => doc.querySelectorAll(selector),
      dispatchEvent: event => doc.dispatchEvent(event),
      createElement: stub.createElement,
    } : stub,
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    fetch: async (url, options) => {
      requests.push({ url, options });
      assert.equal(options.redirect, 'error');
      if (url.hostname === 'image.fbcdn.net') {
        assert.equal(options.credentials, 'omit');
        assert.equal(options.referrerPolicy, 'no-referrer');
        if (imageError === true) throw new Error('image unavailable');
        return new Response(imageError === 'oversize' ? new Uint8Array(1048577) : png, { headers: { 'content-type': 'image/png' } });
      }
      assert.equal(url.origin, 'https://muse.ai');
      assert.equal(options.credentials, 'same-origin');
      if (options.signal.aborted) throw new Error('aborted');
      if (url.pathname === '/api/session') {
        if (sessionHang) return untilAbort(options.signal);
        if (sessionError) throw new Error('offline');
        if (session === 'invalid') return new Response('<html>not json</html>');
        return typeof session === 'number' ? new Response(null, { status: session }) : Response.json(session);
      }
      if (url.pathname === '/api/auth/check') return auth === 'timeout' ? untilAbort(options.signal) : typeof auth === 'number' ? new Response(null, { status: auth }) : Response.json(auth);
      if (url.pathname === asset) return new Response(withAction ? `(0,m.createServerReference)("${action}",a,void 0,b,"fetchSubscriptionAction")` : 'other action');
      if (url.pathname === '/' && options.method === 'POST') {
        assert.equal(options.headers['Next-Action'], action);
        if (slowMs) await new Promise(resolve => timers(resolve, slowMs));
        if (timeout) return untilAbort(options.signal);
        return typeof subscription === 'number' ? new Response(null, { status: subscription }) : new Response(`0:{}\n1:${JSON.stringify(subscription)}`);
      }
      if (url.pathname === '/') return home === 200 ? new Response('<script src="/_next/static/chunks/subscription.js"></script>') : new Response(null, { status: home });
      throw new Error('unexpected synthetic request');
    },
  });
  await next(nonce, mode);
  assert.equal(replies.length, origin === 'https://muse.ai' ? 1 : 0);
  const result = replies[0];
  if (result) assert.equal(result.pathname, `/${nonce}`);
  // Assert outside the mock as well: the probe intentionally catches failed requests.
  for (const { url, options } of requests) {
    assert.equal(options.redirect, 'error');
    if (url.hostname === 'image.fbcdn.net') {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.referrerPolicy, 'no-referrer');
    } else {
      assert.equal(url.origin, 'https://muse.ai');
      assert.ok(['/', asset, '/api/session', '/api/auth/check'].includes(url.pathname));
      assert.equal(options.credentials, 'same-origin');
    }
  }
  return { requests, drawn, protocol: result?.protocol, wire: Object.fromEntries(result?.searchParams ?? []) };
}
// Agent fields win over the non-persistable site pair in every receipt.
const identity = wire => ({ name: wire.agentName || wire.name, avatar: wire.agentAvatar || wire.avatar });
const rscReads = requests => requests.filter(request => request.options.headers?.['Next-Action']).length;

test('session probe reports only session fields and never reads profile or quota', async () => {
  const { wire, protocol, requests } = await probe({ mode: 'session' });
  assert.equal(protocol, 'muse-status:');
  assert.deepEqual(wire, { auth: 'confirmed', workspace: 'assigned', vm: 'RUNNING', detail: 'session-confirmed' });
  assert.deepEqual(requests.map(request => request.url.pathname), ['/api/session']);
});

test('only 401 is a session failure; 403, 429, 5xx, non-JSON, unassigned, network and timeout stay distinct', async () => {
  for (const [status, auth, detail] of [
    [401, 'reauthRequired', 'session-unauthorized'],
    [403, 'unavailable', 'session-forbidden'],
    [429, 'unavailable', 'session-rate-limited'],
    [503, 'unavailable', 'session-unavailable'],
  ]) {
    const { wire, requests } = await probe({ mode: 'session', session: status });
    assert.deepEqual(wire, { auth, workspace: 'unknown', vm: 'unknown', detail });
    assert.deepEqual(requests.map(request => request.url.pathname), ['/api/session']);
  }
  const invalid = await probe({ mode: 'session', session: 'invalid' });
  assert.deepEqual(invalid.wire, { auth: 'unavailable', workspace: 'unknown', vm: 'unknown', detail: 'session-unavailable' });
  const unassigned = await probe({ mode: 'session', session: { status: 'pending' } });
  assert.deepEqual(unassigned.wire, { auth: 'unavailable', workspace: 'notAssigned', vm: 'unknown', detail: 'session-unassigned' });
  const offline = await probe({ mode: 'session', sessionError: true });
  assert.deepEqual(offline.wire, { auth: 'error', workspace: 'unknown', vm: 'unknown', detail: 'session-network' });
  const hung = await probe({ mode: 'session', sessionHang: true, timeout: true });
  assert.deepEqual(hung.wire, { auth: 'error', workspace: 'unknown', vm: 'unknown', detail: 'session-timeout' });
});

test('a login surface or security challenge never issues a session or profile request', async () => {
  for (const mode of ['session', 'profile']) {
    const { wire, requests } = await probe({ mode, pathname: '/login' });
    assert.equal(wire.detail, 'login-surface');
    assert.equal(requests.length, 0);
  }
  assert.deepEqual((await probe({ mode: 'session', pathname: '/login' })).wire,
    { auth: 'unavailable', workspace: 'unknown', vm: 'unknown', detail: 'login-surface' });
  assert.deepEqual((await probe({ mode: 'profile', pathname: '/login' })).wire, { ...emptyProfile, detail: 'login-surface' });
});

test('profile probe returns only attributable current-agent fields and never touches quota', async () => {
  const { wire, protocol, requests } = await probe({ mode: 'profile', session: { ...assigned, current_agent: { name: 'Agent B', avatar_url: face } } });
  assert.equal(protocol, 'muse-profile:');
  assert.deepEqual(wire, { ...emptyProfile, detail: 'complete', agentName: 'Agent B', agentAvatar: avatar });
  assert.equal(Object.keys(wire).length, 5);
  assert.equal(requests.filter(request => request.url.pathname === '/api/auth/check').length, 0);
  assert.ok(!requests.some(request => request.url.pathname === '/' || request.url.pathname === asset));
  const site = (await probe({ mode: 'profile' })).wire;
  assert.deepEqual(site, { ...emptyProfile, detail: 'site-only', name: '测试号', avatar });
});

test('profile probe diagnostics distinguish missing, partial, site-only, unreadable avatar and failures', async () => {
  assert.equal((await probe({ mode: 'profile', session: assigned })).wire.detail, 'profile-missing');
  assert.equal((await probe({ mode: 'profile', session: { ...assigned, current_agent: { name: 'Agent B', avatar_url: face } }, imageError: true })).wire.detail, 'avatar-unreadable');
  assert.equal((await probe({ mode: 'profile', session: { ...assigned, current_agent: { name: 'Agent B', avatar_url: face } } })).wire.detail, 'complete');
  assert.equal((await probe({ mode: 'profile', session: { ...assigned, current_agent: { name: 'Agent B' } } })).wire.detail, 'profile-partial');
  const unauthorized = await probe({ mode: 'profile', session: 401 });
  assert.deepEqual(unauthorized.wire, { ...emptyProfile, detail: 'profile-unauthorized' });
  assert.ok(!unauthorized.requests.some(request => request.url.pathname === '/api/auth/check'));
  const offline = await probe({ mode: 'profile', sessionError: true });
  assert.deepEqual(offline.wire, { ...emptyProfile, detail: 'profile-network' });
  const hung = await probe({ mode: 'profile', sessionHang: true, timeout: true });
  assert.deepEqual(hung.wire, { ...emptyProfile, detail: 'profile-timeout' });
});

test('the current agent record wins; peers and saved accounts never supply account data', async () => {
  const unrelated = { user: viewer, viewer, user_id: 'human', name: viewer.display_name, picture: viewer.avatar_url,
    chat: { agent: viewer }, members: [{ agent: viewer }], saved_accounts: [{ current_agent: viewer }] };
  const { wire, requests } = await probe({ mode: 'profile', session: { ...assigned, ...unrelated, muse_profile: viewer,
    data: { current_agent: { display_name: ' 织星 ', avatar_url: face } } } });
  assert.deepEqual(identity(wire), { name: '织星', avatar });
  assert.deepEqual(requests.filter(r => r.options.credentials === 'omit').map(r => r.url.href), [face]);
  // The signed-in account node still supplies its own avatar; chat members and saved accounts never do.
  const onlyAccount = await probe({ mode: 'profile', session: { ...assigned, ...unrelated }, auth: { ok: true, data: unrelated } });
  assert.deepEqual(identity(onlyAccount.wire), { name: '', avatar });
});

test('explicit current IDs take precedence over mismatched agent records and tagged human profiles', async () => {
  for (const details of [
    { current_agent_id: 'self', agent: { id: 'peer', name: '其他人', avatar_url: face } },
    { agent: { ...viewer, type: 'human' } }, { muse_profile: { ...viewer, role: 'viewer' } },
    { agent: { ...viewer, is_current: false } }, { agent: [viewer] },
  ]) {
    const { wire, requests } = await probe({ mode: 'profile', session: { ...assigned, ...details } });
    assert.deepEqual(identity(wire), { name: '', avatar: '' });
    assert.ok(!requests.some(r => r.options.credentials === 'omit'));
  }
});

test('a visible agent field in the account control beats a site alias and reuses the already loaded trusted image', async t => {
  const doc = page(t, ownControl());
  for (const session of [defaultSession, { ...assigned, agent: { id: 'self', name: '织星', avatar_url: face } },
    { ...assigned, agent_profile: { id: 'self', name: '织星', avatar_url: 'https://image.fbcdn.net/stale.png' } }]) {
    const { wire, requests, drawn } = await probe({ mode: 'profile', session, doc, imageError: true });
    assert.deepEqual(identity(wire), { name: '织星', avatar });
    assert.deepEqual(drawn, ['owned']);
    assert.ok(!requests.some(r => r.options.credentials === 'omit'));
  }
  const decoys = await probe({ mode: 'profile', session: assigned, doc: page(t, '') });
  assert.deepEqual(identity(decoys.wire), { name: '', avatar: '' });
  assert.deepEqual(decoys.drawn, []);
});

test('a hidden, ambiguous or member-scoped control is not a current account identity', async t => {
  for (const control of [`<div hidden>${ownControl()}</div>`, `${ownControl()}${ownControl('另一位')}`,
    `<section data-testid="group-member">${ownControl()}</section>`]) {
    const { wire, drawn } = await probe({ mode: 'profile', session: assigned, doc: page(t, control) });
    assert.deepEqual(identity(wire), { name: '', avatar: '' });
    assert.deepEqual(drawn, []);
  }
});

test('missing fields are not borrowed from a different agent, even with an identical display name', async t => {
  const { wire, drawn, requests } = await probe({ mode: 'profile', session: { ...assigned, agent: { id: 'first', name: '织星' } },
    auth: { ok: true, current_agent: { id: 'other', name: '织星', avatar_url: viewer.avatar_url } }, doc: page(t, ownControl()) });
  assert.deepEqual(identity(wire), { name: '织星', avatar: '' });
  assert.deepEqual(drawn, []);
  assert.ok(!requests.some(r => r.options.credentials === 'omit'));
  const coincident = await probe({ mode: 'profile', session: { ...assigned, current_agent: { name: '织星' } },
    auth: { ok: true, agent: { name: '织星', avatar_url: viewer.avatar_url } } });
  assert.deepEqual(identity(coincident.wire), { name: '织星', avatar: '' });
  assert.ok(!coincident.requests.some(r => r.options.credentials === 'omit'));
  const matched = await probe({ mode: 'profile', session: { ...assigned, agent: { id: 'first', name: '织星' } },
    auth: { ok: true, data: { currentAgent: { id: 'first', avatarUrl: face } } } });
  assert.deepEqual(identity(matched.wire), { name: '织星', avatar });
});

test('identifiers are not names; a confirmed avatar survives a missing name', async () => {
  for (const name of ['+1 (202) 555-0101', '1234567890', 'fixture@example.test']) {
    const { wire } = await probe({ mode: 'profile', session: { ...assigned, current_agent: { name, avatar_url: face } } });
    assert.deepEqual(identity(wire), { name: '', avatar });
    assert.equal(wire.detail, 'profile-partial');
  }
});

test('untrusted loaded images are neither drawn nor fetched; a trusted name still travels alone', async t => {
  const { wire, drawn, requests } = await probe({ mode: 'profile', session: assigned, doc: page(t, ownControl('织星', 'https://muse.ai.example.test/a.png')) });
  assert.deepEqual(identity(wire), { name: '织星', avatar: '' });
  assert.deepEqual(drawn, []);
  assert.ok(!requests.some(r => r.options.credentials === 'omit'));
});

test('positive evidence is required; a refused auth check and a challenge surface never contribute profile fields', async t => {
  const doc = page(t, ownControl());
  const checked = await probe({ mode: 'profile', session: 503, auth: { ok: true, data: { agent: { name: '已核对的智能体' } } } });
  assert.deepEqual(identity(checked.wire), { name: '已核对的智能体', avatar: '' });
  const refused = await probe({ mode: 'profile', session: 503, auth: { ok: false, agent: viewer }, doc: page(t, '') });
  assert.deepEqual(identity(refused.wire), { name: '', avatar: '' });
  // An owner-labelled control is read on its own evidence, independently of the session result.
  const ownerOnly = await probe({ mode: 'profile', session: 503, auth: { ok: false, agent: viewer }, doc });
  assert.deepEqual(identity(ownerOnly.wire), { name: '织星', avatar });
  const challenge = await probe({ mode: 'profile', session: defaultSession, doc: page(t, ownControl(), '<form><input autocomplete="one-time-code"></form>') });
  assert.deepEqual(challenge.wire, { ...emptyProfile, detail: 'login-surface' });
  const unauthorized = await probe({ mode: 'profile', session: { ...assigned, agent: { name: '旧名' } }, auth: 401 });
  assert.deepEqual(unauthorized.wire, { ...emptyProfile, detail: 'profile-unauthorized' });
});

const labeledOwner = (label, alt) => `<button aria-label="${label}"><img id="own-photo" alt="${alt}" data-fixture-src="${face}"></button>`;

test('localized own-Muse controls provide both owner fields without a private test id', async t => {
  for (const [label, alt] of [['Luna (your Muse)', 'Agent avatar'], ['Luna（你的 Muse）', '智能体虚拟形象'], ['Luna（你的 Muse）', '代理虛擬替身']]) {
    const doc = page(t, `<header>${labeledOwner(label, alt)}</header>`);
    const { wire, drawn } = await probe({ mode: 'profile', session: assigned, doc });
    assert.deepEqual(identity(wire), { name: 'Luna', avatar });
    assert.deepEqual(drawn, ['own-photo']);
  }
});

test('an owner label in a chat, member list or ambiguous toolbar never supplies account data', async t => {
  const button = labeledOwner('Luna (your Muse)', 'Agent avatar');
  for (const content of [`<article data-message-role="user"><header>${button}</header></article>`, `<nav role="listbox">${button}</nav>`, `<header>${button}${labeledOwner('Peer (your Muse)', 'Agent avatar')}</header>`]) {
    const { wire, drawn } = await probe({ mode: 'profile', session: assigned, doc: page(t, content) });
    assert.deepEqual(identity(wire), { name: '', avatar: '' });
    assert.deepEqual(drawn, []);
  }
});

test('an explicitly owned control that renders after auth/check still updates both fields', async t => {
  const doc = page(t, `<header hidden>${ownControl('Late Muse')}</header>`);
  const timer = setTimeout(() => doc.querySelector('header').removeAttribute('hidden'), 25);
  t.after(() => clearTimeout(timer));
  const { wire } = await probe({ mode: 'profile', session: assigned, doc });
  assert.deepEqual(identity(wire), { name: 'Late Muse', avatar });
});

test('a late avatar belongs to the same labelled control even without an agent id', async t => {
  const doc = page(t, `<nav>${labeledOwner('Luna (your Muse)', 'Agent avatar')}</nav>`);
  const photo = doc.querySelector('#own-photo');
  photo.hidden = true;
  const timer = setTimeout(() => { photo.hidden = false; }, 25);
  t.after(() => clearTimeout(timer));
  const { wire, drawn } = await probe({ mode: 'profile', session: assigned, doc });
  assert.deepEqual(identity(wire), { name: 'Luna', avatar });
  assert.deepEqual(drawn, ['own-photo']);
});

test('a different control with the same label cannot supply a late avatar', async t => {
  const doc = page(t, `<nav><button title="Luna (your Muse)"></button><div hidden>${labeledOwner('Luna (your Muse)', 'Agent avatar')}</div></nav>`);
  const timer = setTimeout(() => {
    doc.querySelector('nav > button').remove();
    doc.querySelector('nav > div').hidden = false;
  }, 25);
  t.after(() => clearTimeout(timer));
  const { wire, drawn } = await probe({ mode: 'profile', session: assigned, doc });
  assert.deepEqual(identity(wire), { name: 'Luna', avatar: '' });
  assert.deepEqual(drawn, []);
});

test('quota probe reads the settings panel usage bar and closes only a panel it opened', async t => {
  const panel = settingsPage(t);
  const { wire, protocol, requests } = await probe({ mode: 'quota', doc: panel.doc });
  assert.equal(protocol, 'muse-quota:');
  assert.deepEqual(wire, { state: 'available', remaining: '37', code: '', used: '63' });
  assert.equal(panel.dialog.hidden, true, 'a panel opened by the probe is closed again');
  assert.equal(panel.menu.hidden, true, 'the settings menu is closed again');
  assert.deepEqual(panel.panel, { opens: 1, closes: 1 }, 'the probe opened and closed the panel exactly once');
  assert.equal(rscReads(requests), 0);
  assert.ok(!requests.some(request => request.url.pathname.startsWith('/api/')));

  const open = settingsPage(t, { alreadyOpen: true });
  const kept = await probe({ mode: 'quota', doc: open.doc });
  assert.deepEqual(kept.wire, { state: 'available', remaining: '37', code: '', used: '63' });
  assert.equal(open.dialog.hidden, false, 'a panel the user already opened is left open');
  assert.deepEqual(open.panel, { opens: 0, closes: 0 }, 'a panel the user opened is neither opened nor closed by the probe');
  assert.ok(!kept.requests.some(request => request.url.pathname === '/'));

  const labelled = settingsPage(t, { entry: 'label' });
  assert.deepEqual((await probe({ mode: 'quota', doc: labelled.doc })).wire, { state: 'available', remaining: '37', code: '', used: '63' });
  assert.equal(labelled.dialog.hidden, true);
  assert.deepEqual(labelled.panel, { opens: 1, closes: 1 });

  const escaped = settingsPage(t, { withClose: false });
  assert.deepEqual((await probe({ mode: 'quota', doc: escaped.doc })).wire, { state: 'available', remaining: '37', code: '', used: '63' });
  assert.equal(escaped.dialog.hidden, true, 'Escape closes a panel that has no close button');
  assert.deepEqual(escaped.panel, { opens: 1, closes: 1 });
});

test('quota probe falls back to visible text, then to the RSC action, and reports unknown when neither is readable', async t => {
  const text = settingsPage(t, { used: null, label: '每周上限将于 10月22日重置 已使用 12.5%' });
  assert.deepEqual((await probe({ mode: 'quota', doc: text.doc })).wire, { state: 'available', remaining: '88', code: '', used: '13', reset: '10月22日' });
  const full = settingsPage(t, { used: '100', label: '已使用 100%' });
  assert.deepEqual((await probe({ mode: 'quota', doc: full.doc })).wire, { state: 'depleted', remaining: '0', code: '', used: '100' });
  const unlimited = settingsPage(t, { used: null, label: '无限额度' });
  assert.deepEqual((await probe({ mode: 'quota', doc: unlimited.doc })).wire, { state: 'unlimited', remaining: '', code: '' });

  // A plan label alone is not a quota reading: the isolated RSC fallback answers instead.
  const planOnly = settingsPage(t, { used: null, label: '免费计划' });
  const fallback = await probe({ mode: 'quota', doc: planOnly.doc });
  assert.deepEqual(fallback.wire, { state: 'available', remaining: '37', code: '', used: '63', actionId: action });
  assert.equal(rscReads(fallback.requests), 1);
  assert.equal(planOnly.dialog.hidden, true);
  assert.deepEqual(planOnly.panel, { opens: 1, closes: 1 }, 'the panel is opened and closed even when it yields no reading');

  const changed = await probe({ mode: 'quota', doc: settingsPage(t, { used: null, label: '免费计划' }).doc, withAction: false });
  assert.deepEqual(changed.wire, { state: 'unknown', remaining: '', code: 'unsupported' });

  const zero = await probe({ mode: 'quota', subscription: { usage: { percentUsed: 100 } } });
  assert.deepEqual(zero.wire, { state: 'depleted', remaining: '0', code: '', used: '100', actionId: action });
  assert.deepEqual((await probe({ mode: 'quota', subscription: { usage: { state: 'UNLIMITED' } } })).wire, { state: 'unlimited', remaining: '', code: '', actionId: action });
  assert.deepEqual((await probe({ mode: 'quota', subscription: { usage: { percentUsed: null } } })).wire, { state: 'unknown', remaining: '', code: 'unsupported' });
  assert.deepEqual((await probe({ mode: 'quota', home: 401 })).wire, { state: 'unknown', remaining: '', code: 'reauth' });
  assert.deepEqual((await probe({ mode: 'quota', subscription: 503 })).wire, { state: 'unknown', remaining: '', code: 'network' });
  for (const result of [zero]) assert.ok(!result.requests.some(request => request.url.pathname.startsWith('/api/')));
});

test('quota probe has its own deadline: a 13 s read succeeds and a hanging read times out', async () => {
  const slow = await probe({ mode: 'quota', slowMs: 13000, scale: 0.01 });
  assert.deepEqual(slow.wire, { state: 'available', remaining: '37', code: '', used: '63', actionId: action });
  const hung = await probe({ mode: 'quota', timeout: true });
  assert.deepEqual(hung.wire, { state: 'unknown', remaining: '', code: 'timeout' });
});

test('external pages never probe in any mode', async () => {
  for (const mode of ['session', 'profile', 'quota']) {
    assert.equal((await probe({ mode, origin: 'https://muse.ai.example.test' })).requests.length, 0);
  }
});

test('a settings entry labelled 更多 opens the usage panel', async t => {
  const panel = settingsPage(t, { entry: 'more' });
  const { wire, requests } = await probe({ mode: 'quota', doc: panel.doc });
  assert.deepEqual(wire, { state: 'available', remaining: '37', code: '', used: '63' });
  assert.deepEqual(panel.panel, { opens: 1, closes: 1 });
  assert.equal(rscReads(requests), 0);
});

test('the settings shortcut opens the usage panel when no entry button exists', async t => {
  const panel = settingsPage(t, { entry: 'shortcut' });
  const { wire, requests } = await probe({ mode: 'quota', doc: panel.doc });
  assert.deepEqual(wire, { state: 'available', remaining: '37', code: '', used: '63' });
  assert.deepEqual(panel.panel, { opens: 1, closes: 1 });
  assert.equal(rscReads(requests), 0);
});

test('quota fallback starts before a slow settings-panel search exhausts the deadline', async t => {
  const route = settingsPage(t, { entry: 'none' });
  route.doc.dispatchEvent = () => true;
  const result = await probe({ mode: 'quota', doc: route.doc, slowMs: 12000, scale: 0.01 });
  assert.deepEqual(result.wire, { state: 'available', remaining: '37', code: '', used: '63', actionId: action });
  assert.equal(rscReads(result.requests), 1);
  assert.deepEqual(route.panel, { opens: 0, closes: 0 });
});

test('quota fallback still runs when settings-panel interaction throws', async t => {
  const route = settingsPage(t, { entry: 'dock' });
  Object.defineProperty(route.doc.querySelector('[role="menuitem"]'), 'click', { value: () => { throw new Error('synthetic panel failure'); } });
  const result = await probe({ mode: 'quota', doc: route.doc });
  assert.deepEqual(result.wire, { state: 'available', remaining: '37', code: '', used: '63', actionId: action });
  assert.equal(rscReads(result.requests), 1);
});
test('quota fallback stops interacting with a slow panel after its result is sent', async t => {
  const route = settingsPage(t, { generalReadyAfter: 100 });
  const result = await probe({ mode: 'quota', doc: route.doc });
  assert.deepEqual(result.wire, { state: 'available', remaining: '37', code: '', used: '63', actionId: action });
  const completedClicks = route.interactions.general;
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(route.interactions.general, completedClicks);
});

test('a current-agent control inside the hydrated shell supplies identity without the old boot surface', async t => {
  const doc = page(t, ownControl(), '', 'data-hatch-shell-hydration-state="hydrated"');
  const { wire, drawn } = await probe({ mode: 'profile', session: assigned, doc });
  assert.deepEqual(identity(wire), { name: '织星', avatar });
  assert.deepEqual(drawn, ['owned']);
});

test('a unique tagged control still supplies identity when the page has no shell marker', async t => {
  const doc = page(t, ownControl(), '', '');
  const { wire } = await probe({ mode: 'profile', session: assigned, doc });
  assert.deepEqual(identity(wire), { name: '织星', avatar });
});

test('an account node in the session answer supplies the account name and avatar', async () => {
  const { wire } = await probe({ mode: 'profile', session: { ...assigned, account: { user_id: 42, display_name: '账号甲', avatar_url: 'https://image.fbcdn.net/a.png' } } });
  assert.deepEqual(identity(wire), { name: '账号甲', avatar });
});

test('the auth check answer can supply the account identity', async () => {
  const { wire } = await probe({ mode: 'profile', session: assigned, auth: { ok: true, account: { viewer_id: 7, displayName: '账号乙', picture: 'https://image.fbcdn.net/b.png' } } });
  assert.deepEqual(identity(wire), { name: '账号乙', avatar });
});

test('integrations and chat turns never supply account identity', async () => {
  const session = { ...assigned,
    integrations: [{ user_id: 1, display_name: 'Gmail 账号', avatar_url: 'https://image.fbcdn.net/g.png' }],
    messages: [{ user_id: 2, display_name: '聊天对象', avatar_url: 'https://image.fbcdn.net/m.png' }] };
  const { wire } = await probe({ mode: 'profile', session, auth: { ok: true } });
  assert.deepEqual(identity(wire), { name: '', avatar: '' });
});

test('an identity recorded while the page loaded supplies the account name and avatar', async () => {
  const { wire } = await probe({ mode: 'profile', session: assigned, seededIdentity: { name: '账号丙', url: 'https://image.fbcdn.net/c.png' } });
  assert.deepEqual(identity(wire), { name: '账号丙', avatar });
});

test('a single loaded avatar in an account control supplies the account name and avatar', async t => {
  const doc = page(t, `<header><button aria-label="账号甲"><span data-hatch-avatar-host><img id="dom-avatar" data-fixture-src="${face}"></span></button></header>`);
  const { wire, drawn } = await probe({ mode: 'profile', session: assigned, doc });
  assert.deepEqual(identity(wire), { name: '账号甲', avatar });
  assert.deepEqual(drawn, ['dom-avatar']);
});

test('quota probe reads React Fiber monthlyUsage/purchasedUsage, trilingual extra tokens, and page health', async t => {
  const panel = settingsPage(t, { used: null, label: 'Free plan' });
  const bar = panel.doc.querySelector('[role="progressbar"]');
  bar.__reactFiber$test = {
    memoizedProps: {
      monthlyUsage: { usedPercent: 45 },
      purchasedUsage: { valueLabel: '剩余 31B', balance: 31_000_000_000, total: 50_000_000_000 },
      subtext: '重置时间：12月29日',
    },
    return: null,
  };
  const fiberRes = await probe({ mode: 'quota', doc: panel.doc });
  assert.equal(fiberRes.wire.state, 'available');
  assert.equal(fiberRes.wire.remaining, '55');
  assert.equal(fiberRes.wire.used, '45');
  assert.equal(fiberRes.wire.reset, '12月29日');
  assert.equal(fiberRes.wire.extraLabel, '31B');
  assert.equal(fiberRes.wire.extraState, 'available');

  const trilingual = settingsPage(t, { used: null, label: 'Usage' });
  const section = trilingual.doc.querySelector('[data-section="usage"]');
  section.innerHTML = '<h2>使用情况</h2><div role="progressbar"></div><p>Usage</p><p>Pro plan</p><p>Weekly limit resets on Dec 28</p><p>25% used</p><p>Extra tokens</p><p>剩余 1.2亿</p><p>50% used</p><p>Language</p>';
  const triRes = await probe({ mode: 'quota', doc: trilingual.doc });
  assert.equal(triRes.wire.remaining, '75');
  assert.equal(triRes.wire.plan, 'Pro plan');
  assert.equal(triRes.wire.reset, 'Dec 28');
  assert.equal(triRes.wire.extraLabel, '0.1B');
  assert.equal(triRes.wire.extraRemaining, '50');

  const blockedRes = await probe({ mode: 'session', pathname: '/blocked' });
  assert.equal(blockedRes.wire.health, 'blocked');
  assert.equal(blockedRes.wire.detail, 'session-forbidden');
});

test('auto-approve script blocks dangerous keywords, history cards, and negative buttons', t => {
  const autoScript = readFileSync(path.join(__dirname, '../../src-tauri/src/browser/auto-approve.js'), 'utf8');
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  doc.body.innerHTML = `
    <div id="danger" role="dialog">Delete account permanently <button id="btn-danger">Allow</button></div>
    <div id="history" role="dialog">Approval history 5 minutes ago <button id="btn-history">Allow</button></div>
    <div id="safe" role="group" aria-label="Approval request">Open calendar view <button id="btn-deny">Deny</button><button id="btn-allow">Allow once</button></div>
  `;
  for (const el of doc.querySelectorAll('*')) {
    el.getClientRects = () => [{ width: 20, height: 20 }];
    el.checkVisibility = () => true;
  }
  const clicked = [];
  for (const btn of doc.querySelectorAll('button')) {
    btn.addEventListener('click', () => clicked.push(btn.id));
  }
  const timers = [];
  const fn = vm.runInNewContext(autoScript, {
    location: { origin: 'https://muse.ai' },
    document: doc,
    window: {},
    Date,
    setInterval: (cb) => { timers.push(cb); return timers.length; },
    clearInterval: () => {},
  });
  assert.equal(fn(0), 'disabled');
  assert.deepEqual(clicked, []);
  assert.equal(fn(2), 'enabled');
  assert.deepEqual(clicked, ['btn-allow']);
});

test('companion status-avatar reads name even when video is unloaded, reads ready media, and falls back to title safely', async t => {
  const unloadedVideoDoc = page(t, `<div class="group/status-avatar">
    <div role="button" aria-label="千问"><video></video></div>
    <div role="button" aria-label="千问"><span>千问</span></div>
  </div>`);
  const unloaded = await probe({ mode: 'profile', session: assigned, doc: unloadedVideoDoc });
  assert.deepEqual(identity(unloaded.wire), { name: '千问', avatar: '' });

  const readyMediaDoc = page(t, `<div class="group/status-avatar">
    <div role="button" aria-label="千问"><img id="companion-img" data-fixture-src="${face}"></div>
    <div role="button" aria-label="千问"><span>千问</span></div>
  </div>`);
  const ready = await probe({ mode: 'profile', session: assigned, doc: readyMediaDoc });
  assert.deepEqual(identity(ready.wire), { name: '千问', avatar });
  assert.deepEqual(ready.drawn, ['companion-img']);

  const titleDoc = page(t, '');
  titleDoc.title = '聊天 — 千问';
  const fromTitle = await probe({ mode: 'profile', session: assigned, doc: titleDoc });
  assert.deepEqual(identity(fromTitle.wire), { name: '千问', avatar: '' });

  const genericTitleDoc = page(t, '');
  genericTitleDoc.title = '聊天 — Muse';
  const fromGeneric = await probe({ mode: 'profile', session: assigned, doc: genericTitleDoc });
  assert.equal(fromGeneric.wire.agentName, '');
  assert.equal(fromGeneric.wire.detail, 'profile-missing');
});

test('quota probe parses live Chinese usage panel wording', async t => {
  const zhPanel = settingsPage(t, { used: null, label: '使用情况' });
  const section = zhPanel.doc.querySelector('[data-section="usage"]');
  section.innerHTML = '<h2>使用情况</h2><div role="progressbar" aria-label="免费版"></div><p>免费版</p><p>周限额重置时间：1月2日</p><p>已使用 6%</p><div role="progressbar" aria-label="额外的使用额度"></div><p>额外的使用额度</p><p>从不过期</p><p>已使用 0%（剩余 10 亿个词元）</p>';
  const res = await probe({ mode: 'quota', doc: zhPanel.doc });
  assert.equal(res.wire.state, 'available');
  assert.equal(res.wire.remaining, '94');
  assert.equal(res.wire.used, '6');
  assert.equal(res.wire.plan, '免费版');
  assert.equal(res.wire.reset, '1月2日');
  assert.equal(res.wire.extraLabel, '1B');
  assert.equal(res.wire.extraState, 'available');
  assert.equal(res.wire.extraRemaining, '100');
});

test('companion probe rejects generic 虚拟形象 / avatar placeholders and extracts 大肥鱼', async t => {
  const siblingDoc = page(t, `<div class="group/status-avatar">
    <div role="button" aria-label="虚拟形象"><img id="avatar-a" data-fixture-src="${face}"></div>
    <div role="button" aria-label="大肥鱼"><span>大肥鱼</span></div>
  </div>`);
  const siblingRes = await probe({ mode: 'profile', session: assigned, doc: siblingDoc });
  assert.deepEqual(identity(siblingRes.wire), { name: '大肥鱼', avatar });
  assert.deepEqual(siblingRes.drawn, ['avatar-a']);

  const titleFallbackDoc = page(t, `<header><button aria-label="虚拟形象"><span data-hatch-avatar-host><img id="avatar-b" data-fixture-src="${face}"></span></button></header>`);
  titleFallbackDoc.title = '聊天 — 大肥鱼';
  const titleRes = await probe({ mode: 'profile', session: assigned, doc: titleFallbackDoc });
  assert.deepEqual(identity(titleRes.wire), { name: '大肥鱼', avatar });
  assert.deepEqual(titleRes.drawn, ['avatar-b']);

  const possessiveDoc = page(t, `<div class="group/status-avatar">
    <div role="button" aria-label="大肥鱼的虚拟形象"><img id="avatar-c" data-fixture-src="${face}"></div>
  </div>`);
  const possessiveRes = await probe({ mode: 'profile', session: assigned, doc: possessiveDoc });
  assert.deepEqual(identity(possessiveRes.wire), { name: '大肥鱼', avatar });

  for (const label of ['虚拟形象', '智能体虚拟形象', 'Agent avatar', '虛擬形象']) {
    const onlyPlaceholderDoc = page(t, `<div class="group/status-avatar"><div role="button" aria-label="${label}"><span>${label}</span></div></div>`);
    const res = await probe({ mode: 'profile', session: assigned, doc: onlyPlaceholderDoc });
    assert.equal(res.wire.agentName, '', `should reject placeholder ${label}`);
  }
});

test('keepalive mode calls /api/session then POST /api/auth/check and handles 401 vs transient error', async () => {
  const ok = await probe({ mode: 'keepalive', session: assigned, auth: { ok: true } });
  assert.equal(ok.wire.auth, 'confirmed');
  assert.ok(ok.requests.some(r => r.url.pathname === '/api/session'));
  assert.ok(ok.requests.some(r => r.url.pathname === '/api/auth/check' && r.options?.method === 'POST'));

  const expired = await probe({ mode: 'keepalive', session: assigned, auth: 401 });
  assert.equal(expired.wire.auth, 'reauthRequired');

  const transient = await probe({ mode: 'keepalive', session: assigned, auth: 503 });
  assert.equal(transient.wire.auth, 'confirmed');
});
