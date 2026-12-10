// Synthetic DOM only. Never reads a real profile or sends a remote request.
const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const source = readFileSync(path.join(__dirname, '../../src-tauri/src/browser/group-delivery.js'), 'utf8');
let Window;
before(async () => { ({ Window } = await import('happy-dom')); });
function fixture(t) {
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  doc.body.innerHTML = '<main><article>Existing conversation must not be read</article><form><textarea></textarea><button disabled data-testid="composer-send-button">Send</button></form></main>';
  let clicks = 0;
  const field = doc.querySelector('textarea');
  const button = doc.querySelector('button');
  field.checkVisibility = button.checkVisibility = () => true;
  field.addEventListener('input', () => { button.disabled = false; });
  button.addEventListener('click', () => { ++clicks; field.value = ''; });
  const location = { origin: 'https://muse.ai', pathname: '/thread/synthetic-thread', search: '', hash: '' };
  const document = { readyState: 'complete', querySelector: selector => doc.querySelector(selector), querySelectorAll: selector => doc.querySelectorAll(selector) };
  const window = { document, location, opener: null };
  window.top = window;
  let now = 1000;
  const context = vm.createContext({ window, document, location, HTMLTextAreaElement: dom.HTMLTextAreaElement, Event: dom.Event, Date: { now: () => now } });
  const deny = (obj, key) => Object.defineProperty(obj, key, { get() { throw Error(`Forbidden read ${key}`); }, configurable: true });
  for (const key of ['innerText', 'textContent', 'innerHTML']) deny(doc.querySelector('article'), key);
  for (const key of ['cookie', 'title']) deny(document, key);
  for (const key of ['fetch', 'XMLHttpRequest', 'localStorage', 'indexedDB', '__TAURI_INTERNALS__']) {
    deny(window, key); Object.defineProperty(context, key, { get() { throw Error('Forbidden API'); } });
  }
  const args = { nonce: 'synthetic-once', path: location.pathname, prompt: 'Synthetic explicit prompt', expiresAt: 2000 };
  return {
    args, field, button, doc, location, window,
    expire: () => { now = args.expiresAt; },
    clicks: () => clicks,
    install: () => vm.runInContext(`(${source})(${JSON.stringify(args)})`, context, { timeout: 1000 }),
    poll: (nonce = args.nonce) => vm.runInContext(`window.__museGroupDelivery.poll(${JSON.stringify(nonce)})`, context, { timeout: 1000 }),
  };
}
test('delivery writes only the confirmed composer, clicks once and does not read conversation or credentials', t => {
  const f = fixture(t);
  assert.equal(f.install(), 'prepared');
  assert.equal(f.field.value, f.args.prompt);
  assert.equal(f.clicks(), 0, 'Installation must not itself click');
  assert.equal(f.poll(), 'dispatched');
  assert.equal(f.clicks(), 1);
  assert.equal(f.poll(), 'dispatched');
  assert.equal(f.clicks(), 1);
});
test('drafts, attachments, authentication overlays, busy pages and ambiguous controls fail closed before writing', t => {
  for (const marker of ['<input type="password">', '<dialog open></dialog>', '<span data-testid="composer-attachment"></span>', '<div aria-busy="true"></div>', '<textarea></textarea>']) {
    const f = fixture(t);
    f.doc.querySelector('form').insertAdjacentHTML('beforeend', marker);
    assert.equal(f.install(), 'blocked', marker);
    assert.equal(f.field.value, '');
    assert.equal(f.clicks(), 0);
  }
  const f = fixture(t);
  f.field.value = 'Unsaved local draft';
  assert.equal(f.install(), 'blocked');
  assert.equal(f.field.value, 'Unsaved local draft');
});
test('navigation, wrong nonce, changed composer and detached controls never dispatch', t => {
  for (const change of [f => { f.location.pathname = '/thread/another'; }, f => { f.location.hash = '#changed'; }, f => { f.field.value = 'New user input'; }, f => { f.button.remove(); }]) {
    const f = fixture(t);
    assert.equal(f.install(), 'prepared');
    change(f);
    assert.equal(f.poll(), 'blocked');
    assert.equal(f.clicks(), 0);
  }
  const f = fixture(t);
  assert.equal(f.install(), 'prepared');
  assert.equal(f.poll('other-nonce'), 'blocked');
  assert.equal(f.clicks(), 0);
});
test('preflight is exact top-level Muse thread only and a disabled button never gets forced', t => {
  for (const change of [f => { f.location.origin = 'https://example.com'; }, f => { f.window.opener = {}; }, f => { f.location.search = '?code=synthetic'; }, f => { f.args.path = '/'; }]) {
    const f = fixture(t); change(f);
    assert.equal(f.install(), 'blocked');
    assert.equal(f.clicks(), 0);
  }
  const f = fixture(t);
  assert.equal(f.install(), 'prepared');
  f.button.disabled = true;
  assert.equal(f.poll(), 'waiting');
  assert.equal(f.clicks(), 0);
});

test('expired installation and a poll queued after native timeout cannot write or click', t => {
  const expired = fixture(t);
  expired.expire();
  assert.equal(expired.install(), 'blocked');
  assert.equal(expired.field.value, '');
  const late = fixture(t);
  assert.equal(late.install(), 'prepared');
  late.expire();
  assert.equal(late.poll(), 'blocked');
  assert.equal(late.clicks(), 0);
});
