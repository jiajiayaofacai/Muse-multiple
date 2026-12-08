const { test } = require('node:test');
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

async function probe({ session = defaultSession, subscription = { usage: { percentUsed: 63 } }, auth = { ok: true }, imageError = false, full = true, origin = 'https://muse.ai', withAction = true, timeout = false } = {}) {
  const requests = [];
  const replies = [];
  const next = vm.runInNewContext(script, {
    URL, URLSearchParams, AbortController, Blob, performance: { getEntriesByType: () => [{ name: `https://muse.ai${asset}` }] },
    setTimeout: timeout ? fn => setTimeout(fn, 20) : setTimeout, clearTimeout,
    location: { origin, set href(value) { replies.push(new URL(value)); } },
    document: { scripts: [], querySelector: () => null, createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => avatar }) },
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
      if (url.pathname === '/api/auth/check') return Response.json(auth);
      if (url.pathname === asset) return new Response(withAction ? `(0,m.createServerReference)("${action}",a,void 0,b,"fetchSubscriptionAction")` : 'other action');
      if (url.pathname === '/' && options.method === 'POST') {
        assert.equal(options.headers['Next-Action'], action);
        if (timeout) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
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
  return { requests, protocol: result?.protocol, result: Object.fromEntries(result?.searchParams ?? []) };
}

test('one account probe returns session, current Muse profile and remaining quota without forwarding credentials or URLs', async () => {
  const { result, protocol, requests } = await probe();
  assert.equal(protocol, 'muse-status:');
  assert.deepEqual(result, { auth: 'confirmed', workspace: 'assigned', vm: 'RUNNING', name: '测试号', avatar, state: 'available', remaining: '37', code: '' });
  assert.equal(requests.filter(r => r.url.pathname === '/api/auth/check').length, 0);
  assert.equal(requests.filter(r => r.options.headers?.['Next-Action']).length, 1);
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
  assert.equal(partial.name, '备用名');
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
