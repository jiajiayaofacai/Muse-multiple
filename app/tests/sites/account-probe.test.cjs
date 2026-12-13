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
let Window;
before(async () => { ({ Window } = await import('happy-dom')); });

// Only semantic structure is real. Images have no src attribute and cannot initiate a request.
function page(t, control, extra = '') {
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  doc.body.innerHTML = `${extra}<main data-hatch-boot-surface>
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

async function probe({ session = defaultSession, subscription = { usage: { percentUsed: 63 } }, auth = { ok: true }, imageError = false, full = true, origin = 'https://muse.ai', pathname = '/', doc, withAction = true, timeout = false } = {}) {
  const requests = [];
  const replies = [];
  const drawn = [];
  const untilAbort = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  const next = vm.runInNewContext(script, {
    URL, URLSearchParams, AbortController, Blob, performance: { getEntriesByType: () => [{ name: `https://muse.ai${asset}` }] },
    setTimeout: timeout || auth === 'timeout' ? fn => setTimeout(fn, 20) : setTimeout, clearTimeout,
    location: { origin, pathname, set href(value) { replies.push(new URL(value)); } },
    document: { scripts: [], querySelector: s => doc?.querySelector(s) ?? null, querySelectorAll: s => doc?.querySelectorAll(s) ?? [],
      createElement: () => ({ getContext: () => ({ drawImage(img) { drawn.push(img.id || 'bitmap'); } }), toDataURL: () => avatar }) },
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
      if (url.pathname === '/api/session') return typeof session === 'number' ? new Response(null, { status: session }) : Response.json(session);
      if (url.pathname === '/api/auth/check') return auth === 'timeout' ? untilAbort(options.signal) : typeof auth === 'number' ? new Response(null, { status: auth }) : Response.json(auth);
      if (url.pathname === asset) return new Response(withAction ? `(0,m.createServerReference)("${action}",a,void 0,b,"fetchSubscriptionAction")` : 'other action');
      if (url.pathname === '/' && options.method === 'POST') {
        assert.equal(options.headers['Next-Action'], action);
        if (timeout) return untilAbort(options.signal);
        return typeof subscription === 'number' ? new Response(null, { status: subscription }) : new Response(`0:{}\n1:${JSON.stringify(subscription)}`);
      }
      if (url.pathname === '/') return new Response('<script src="/_next/static/chunks/subscription.js"></script>');
      throw new Error('unexpected synthetic request');
    },
  });
  await next(nonce, full);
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
  const wire = Object.fromEntries(result?.searchParams ?? []);
  const fields = { ...wire };
  delete fields.detail;
  if ('agentName' in wire) { fields.name = wire.agentName; fields.avatar = wire.agentAvatar; }
  return { requests, drawn, protocol: result?.protocol, result: fields, wire };
}

test('one account probe returns session, current Muse profile and remaining quota without forwarding credentials or URLs', async () => {
  const { result, protocol, requests } = await probe();
  assert.equal(protocol, 'muse-status:');
  assert.deepEqual(result, { auth: 'confirmed', workspace: 'assigned', vm: 'RUNNING', name: '测试号', avatar, state: 'available', remaining: '37', code: '' });
  assert.equal(requests.filter(r => r.url.pathname === '/api/auth/check').length, 0);
  assert.equal(requests.filter(r => r.options.headers?.['Next-Action']).length, 1);
});

test('only confirmed agent identity travels in persistable fields', async () => {
  const { wire } = await probe({ session: { ...assigned, current_agent: { name: 'Agent B', avatar_url: face }, viewer } });
  assert.equal(wire.agentName, 'Agent B');
  assert.equal(wire.agentAvatar, avatar);
  assert.equal(Object.keys(wire).length, 9);
  assert.ok(!('name' in wire) && !('avatar' in wire));
  const legacy = (await probe()).wire;
  assert.equal(legacy.name, '测试号');
  assert.ok(!('agentName' in legacy) && !('agentAvatar' in legacy));
});

test('known profile survives a quota timeout; known quota survives a blocked avatar; external pages never probe', async () => {
  const { result: timedOut } = await probe({ timeout: true });
  assert.equal(timedOut.auth, 'confirmed');
  assert.equal(timedOut.name, '测试号');
  assert.equal(timedOut.state, 'unknown');
  assert.equal(timedOut.code, 'timeout');
  const { result: noAvatar } = await probe({ imageError: true });
  assert.equal(noAvatar.avatar, '');
  assert.equal(noAvatar.name, '测试号');
  assert.equal(noAvatar.remaining, '37');
  const { result: oversize } = await probe({ imageError: 'oversize' });
  assert.equal(oversize.avatar, '');
  assert.equal(oversize.remaining, '37');
  assert.equal((await probe({ origin: 'https://muse.ai.example.test' })).requests.length, 0);
});

test('only 401 is treated as a session failure; unsupported quota and missing profile are independent', async () => {
  const { result: unauthorized, requests } = await probe({ session: 401 });
  assert.equal(unauthorized.auth, 'reauthRequired');
  assert.equal(unauthorized.remaining, '');
  assert.equal(unauthorized.code, 'reauth');
  assert.ok(!requests.some(request => request.options.headers?.['Next-Action'] || request.url.pathname === '/api/auth/check'));
  const { result: partial } = await probe({ session: 503, withAction: false, auth: { ok: true, data: { user: { display_name: '备用名', avatar_url: 'https://outside.example.test/face.png' } }, saved_accounts: [{ name: '其他账号' }] } });
  assert.equal(partial.auth, 'unavailable');
  assert.equal(partial.name, ''); // An authenticated viewer is not the Muse agent.
  assert.equal(partial.avatar, '');
  assert.equal(partial.state, 'unknown');
  assert.equal(partial.remaining, '');
});

test('quota-only refresh does not read the profile and distinguishes zero, unlimited and missing', async () => {
  const zero = await probe({ full: false, subscription: { usage: { percentUsed: 100 } } });
  assert.equal(zero.protocol, 'muse-quota:');
  assert.deepEqual(zero.result, { state: 'depleted', remaining: '0', code: '' });
  assert.ok(zero.requests.every(r => !r.url.pathname.startsWith('/api/')));
  const unlimited = await probe({ full: false, subscription: { usage: { state: 'UNLIMITED' } } });
  assert.equal(unlimited.result.state, 'unlimited');
  const missing = await probe({ full: false, subscription: { usage: { percentUsed: null } } });
  assert.deepEqual(missing.result, { state: 'unknown', remaining: '', code: 'unsupported' });
});

test('only the singleton agent of the current status response supplies identity; never a viewer, peer or saved account', async () => {
  const unrelated = { user: viewer, viewer, user_id: 'human', name: viewer.display_name, picture: viewer.avatar_url,
    chat: { agent: viewer }, members: [{ agent: viewer }], saved_accounts: [{ current_agent: viewer }] };
  const { result, requests } = await probe({ session: { ...assigned, ...unrelated, muse_profile: viewer,
    data: { current_agent: { display_name: ' 织星 ', avatar_url: face } } } });
  assert.equal(result.name, '织星');
  assert.equal(result.avatar, avatar);
  assert.deepEqual(requests.filter(r => r.options.credentials === 'omit').map(r => r.url.href), [face]);
  const onlyViewer = await probe({ session: { ...assigned, ...unrelated }, auth: { ok: true, data: unrelated } });
  assert.equal(onlyViewer.result.name, '');
  assert.equal(onlyViewer.result.avatar, '');
  assert.equal(onlyViewer.result.remaining, '37');
});

test('explicit current IDs take precedence over mismatched agent records and tagged human profiles', async () => {
  for (const details of [
    { current_agent_id: 'self', agent: { id: 'peer', name: '其他人', avatar_url: face } },
    { agent: { ...viewer, type: 'human' } }, { muse_profile: { ...viewer, role: 'viewer' } },
    { agent: { ...viewer, is_current: false } }, { agent: [viewer] },
  ]) {
    const { result, requests } = await probe({ session: { ...assigned, ...details } });
    assert.equal(result.name, '');
    assert.equal(result.avatar, '');
    assert.ok(!requests.some(r => r.options.credentials === 'omit'));
  }
});

test('a visible agent field in the account control beats a site alias and reuses the already loaded trusted image', async t => {
  const doc = page(t, ownControl());
  for (const session of [defaultSession, { ...assigned, agent: { id: 'self', name: '织星', avatar_url: face } },
    { ...assigned, agent_profile: { id: 'self', name: '织星', avatar_url: 'https://image.fbcdn.net/stale.png' } }]) {
    const { result, requests, drawn } = await probe({ session, doc, imageError: true });
    assert.equal(result.name, '织星');
    assert.equal(result.avatar, avatar);
    assert.deepEqual(drawn, ['owned']);
    assert.ok(!requests.some(r => r.options.credentials === 'omit'));
  }
  const decoys = await probe({ session: assigned, doc: page(t, '') });
  assert.equal(decoys.result.name, '');
  assert.deepEqual(decoys.drawn, []);
});

test('a hidden, ambiguous or member-scoped control is not a current account identity', async t => {
  for (const control of [`<div hidden>${ownControl()}</div>`, `${ownControl()}${ownControl('另一位')}`,
    `<section data-testid="group-member">${ownControl()}</section>`]) {
    const { result, drawn } = await probe({ session: assigned, doc: page(t, control) });
    assert.equal(result.name, '');
    assert.equal(result.avatar, '');
    assert.deepEqual(drawn, []);
  }
});

test('missing fields are not borrowed from a different agent, even with an identical display name', async t => {
  const { result, drawn, requests } = await probe({ session: { ...assigned, agent: { id: 'first', name: '织星' } },
    auth: { ok: true, current_agent: { id: 'other', name: '织星', avatar_url: viewer.avatar_url } }, doc: page(t, ownControl()) });
  assert.equal(result.name, '织星');
  assert.equal(result.avatar, '');
  assert.deepEqual(drawn, []);
  assert.ok(!requests.some(r => r.options.credentials === 'omit'));
  const coincident = await probe({ session: { ...assigned, current_agent: { name: '织星' } },
    auth: { ok: true, agent: { name: '织星', avatar_url: viewer.avatar_url } } });
  assert.equal(coincident.result.name, '织星');
  assert.equal(coincident.result.avatar, '');
  assert.ok(!coincident.requests.some(r => r.options.credentials === 'omit'));
  const matched = await probe({ session: { ...assigned, agent: { id: 'first', name: '织星' } },
    auth: { ok: true, data: { currentAgent: { id: 'first', avatarUrl: face } } } });
  assert.equal(matched.result.name, '织星');
  assert.equal(matched.result.avatar, avatar);
});

test('identifiers are not names; a confirmed avatar survives a missing name and an auth-check timeout', async () => {
  for (const name of ['+1 (202) 555-0101', '1234567890', 'fixture@example.test']) {
    const { result } = await probe({ session: { ...assigned, current_agent: { name, avatar_url: face } }, auth: 'timeout' });
    assert.equal(result.name, '');
    assert.equal(result.avatar, avatar);
    assert.equal(result.remaining, '37');
  }
});

test('untrusted loaded images are neither drawn nor fetched; a trusted name still travels alone', async t => {
  const { result, drawn, requests } = await probe({ session: assigned, doc: page(t, ownControl('织星', 'https://muse.ai.example.test/a.png')) });
  assert.equal(result.name, '织星');
  assert.equal(result.avatar, '');
  assert.deepEqual(drawn, []);
  assert.ok(!requests.some(r => r.options.credentials === 'omit'));
});

test('positive evidence is required; login surfaces and either session-check 401 never contribute profile fields', async t => {
  const doc = page(t, ownControl());
  const checked = await probe({ session: 503, auth: { ok: true, data: { agent: { name: '已核对的智能体' } } } });
  assert.equal(checked.result.name, '已核对的智能体');
  assert.equal(checked.result.workspace, 'unknown');
  for (const options of [{ session: 503, auth: { ok: false, agent: viewer }, doc },
    { session: defaultSession, pathname: '/login', doc },
    { session: defaultSession, doc: page(t, ownControl(), '<form><input autocomplete="one-time-code"></form>') }]) {
    const { result, drawn } = await probe(options);
    assert.equal(result.name, '');
    assert.equal(result.avatar, '');
    assert.deepEqual(drawn, []);
    assert.equal(result.remaining, '37');
  }
  for (const options of [{ session: 401, doc }, { session: { ...assigned, agent: { name: '旧名' } }, auth: 401 }]) {
    const { result } = await probe(options);
    assert.deepEqual(result, { auth: 'reauthRequired', workspace: 'unknown', vm: 'unknown', name: '', avatar: '', state: 'unknown', remaining: '', code: 'reauth' });
  }
});

test('probe diagnostics distinguish unavailable owner fields, refused requests and unreadable avatars', async () => {
  assert.equal((await probe({ session: assigned })).wire.detail, 'profile-missing');
  assert.equal((await probe({ session: 403, auth: 403 })).wire.detail, 'session-forbidden');
  assert.equal((await probe({ session: 429, auth: 429 })).wire.detail, 'session-rate-limited');
  assert.equal((await probe({ session: { ...assigned, current_agent: { name: 'Agent B', avatar_url: face } }, imageError: true })).wire.detail, 'avatar-unreadable');
  assert.equal((await probe({ session: { ...assigned, current_agent: { name: 'Agent B', avatar_url: face } } })).wire.detail, 'complete');
});

const labeledOwner = (label, alt) => `<button aria-label="${label}"><img id="own-photo" alt="${alt}" data-fixture-src="${face}"></button>`;

test('localized own-Muse controls provide both owner fields without a private test id', async t => {
  for (const [label, alt] of [['Luna (your Muse)', 'Agent avatar'], ['Luna（你的 Muse）', '智能体虚拟形象'], ['Luna（你的 Muse）', '代理虛擬替身']]) {
    const doc = page(t, `<header>${labeledOwner(label, alt)}</header>`);
    const { wire, drawn } = await probe({ session: assigned, doc });
    assert.equal(wire.agentName, 'Luna');
    assert.equal(wire.agentAvatar, avatar);
    assert.deepEqual(drawn, ['own-photo']);
  }
});

test('an owner label in a chat, member list or ambiguous toolbar never supplies account data', async t => {
  const button = labeledOwner('Luna (your Muse)', 'Agent avatar');
  for (const content of [`<article data-message-role="user"><header>${button}</header></article>`, `<nav role="listbox">${button}</nav>`, `<header>${button}${labeledOwner('Peer (your Muse)', 'Agent avatar')}</header>`]) {
    const { wire, drawn } = await probe({ session: assigned, doc: page(t, content) });
    assert.equal(wire.agentName, undefined);
    assert.equal(wire.agentAvatar, undefined);
    assert.deepEqual(drawn, []);
  }
});

test('an explicitly owned control that renders after auth/check still updates both fields', async t => {
  const doc = page(t, `<header hidden>${ownControl('Late Muse')}</header>`);
  const timer = setTimeout(() => doc.querySelector('header').removeAttribute('hidden'), 25);
  t.after(() => clearTimeout(timer));
  const { wire } = await probe({ session: assigned, doc });
  assert.equal(wire.agentName, 'Late Muse');
  assert.equal(wire.agentAvatar, avatar);
});

test('a late avatar belongs to the same labelled control even without an agent id', async t => {
  const doc = page(t, `<nav>${labeledOwner('Luna (your Muse)', 'Agent avatar')}</nav>`);
  const photo = doc.querySelector('#own-photo');
  photo.hidden = true;
  const timer = setTimeout(() => { photo.hidden = false; }, 25);
  t.after(() => clearTimeout(timer));
  const { wire, drawn } = await probe({ session: assigned, doc });
  assert.equal(wire.agentName, 'Luna');
  assert.equal(wire.agentAvatar, avatar);
  assert.deepEqual(drawn, ['own-photo']);
});

test('a different control with the same label cannot supply a late avatar', async t => {
  const doc = page(t, `<nav><button title="Luna (your Muse)"></button><div hidden>${labeledOwner('Luna (your Muse)', 'Agent avatar')}</div></nav>`);
  const timer = setTimeout(() => {
    doc.querySelector('nav > button').remove();
    doc.querySelector('nav > div').hidden = false;
  }, 25);
  t.after(() => clearTimeout(timer));
  const { wire, drawn } = await probe({ session: assigned, doc });
  assert.equal(wire.agentName, 'Luna');
  assert.equal(wire.agentAvatar, '');
  assert.deepEqual(drawn, []);
});
