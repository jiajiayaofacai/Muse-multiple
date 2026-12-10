// In-memory DOM and VM only: no remote page, profile, network, or Tauri runtime.
const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const probe = new vm.Script(readFileSync(path.join(__dirname, '../../src-tauri/src/browser/activity.js'), 'utf8'));
let Window;
before(async () => { ({ Window } = await import('happy-dom')); });

const idle = { draft: false, upload: false, generating: false };
const send = '<button disabled data-testid="hatch-composer-send-button"></button>';
function fixture(t, { editor = '<textarea></textarea>', button = send } = {}) {
  const dom = new Window();
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  doc.body.innerHTML = `<main><article>synthetic conversation</article><form>${editor}${button}</form></main>`;
  const violations = [];
  const deny = (object, key) => Object.defineProperty(object, key, {
    configurable: true,
    get() { violations.push(key); throw Error('forbidden access'); },
  });
  const location = { origin: 'https://muse.ai', pathname: '/thread/new', search: '', hash: '' };
  deny(location, 'href');
  const document = {
    readyState: 'complete',
    querySelector: selector => doc.querySelector(selector),
    querySelectorAll: selector => doc.querySelectorAll(selector),
  };
  const window = { location, document, opener: null };
  window.top = window;
  const context = { window, document, location };
  for (const obj of [context, window]) {
    for (const key of ['__TAURI_INTERNALS__', 'fetch', 'XMLHttpRequest', 'localStorage', 'indexedDB', 'postMessage', 'addEventListener']) deny(obj, key);
  }
  for (const key of ['cookie', 'title', 'URL', 'addEventListener']) deny(document, key);
  for (const key of ['textContent', 'innerText', 'innerHTML']) deny(doc.querySelector('article'), key);
  t.after(() => assert.deepEqual(violations, []));
  const form = doc.querySelector('form');
  const field = form.firstElementChild;
  // The synthetic DOM has no layout engine; the real probe must verify both controls are visible.
  field.checkVisibility = form.querySelector('button').checkVisibility = () => true;
  if (field.tagName === 'TEXTAREA') Object.defineProperty(field, 'textLength', { configurable: true, value: 0 });
  for (const key of ['submit', 'requestSubmit', 'dispatchEvent']) deny(form, key);
  for (const key of ['click', 'dispatchEvent']) deny(form.querySelector('button'), key);
  const sample = () => {
    const result = probe.runInNewContext(context, { timeout: 1000 });
    // Check the exact wire shape, including unexpected strings/fields; normalize the VM realm.
    if (result !== null) {
      assert.deepEqual(Object.keys(result).sort(), ['draft', 'generating', 'upload']);
      assert.ok(Object.values(result).every(v => typeof v === 'boolean'));
    }
    return JSON.parse(JSON.stringify(result));
  };
  return { doc, document, window, location, form, field, deny, sample };
}

test('textarea and file selections expose only work flags, never content or a file', t => {
  const f = fixture(t);
  let length = 0;
  Object.defineProperty(f.field, 'textLength', { get: () => length });
  for (const key of ['value', 'textContent', 'innerText', 'innerHTML']) f.deny(f.field, key);
  assert.deepEqual(f.sample(), idle);
  length = ' synthetic draft '.length;
  const input = f.doc.createElement('input');
  input.type = 'file';
  const files = { length: 1 };
  f.deny(files, '0'); f.deny(files, 'item'); f.deny(input, 'value');
  Object.defineProperty(input, 'files', { value: files });
  f.form.appendChild(input);
  assert.deepEqual(f.sample(), { ...idle, draft: true, upload: true });
  input.remove();
  f.form.insertAdjacentHTML('beforeend', '<button aria-label="Remove attachment"></button>');
  assert.equal(f.sample().upload, true);
});

test('plain contenteditable uses character counts, not text or markup; rich layouts are unknown', t => {
  const f = fixture(t, { editor: '<div contenteditable="true" role="textbox"><br></div>' });
  assert.deepEqual(f.sample(), idle);
  const text = f.doc.createTextNode('synthetic whitespace or draft');
  f.field.replaceChildren(text);
  Object.defineProperty(text, 'length', { value: 1 });
  for (const key of ['data', 'textContent', 'nodeValue']) f.deny(text, key);
  for (const key of ['textContent', 'innerText', 'innerHTML']) f.deny(f.field, key);
  assert.deepEqual(f.sample(), { ...idle, draft: true });
  f.field.replaceChildren(f.doc.createElement('a'));
  assert.equal(f.sample(), null);
});

test('public busy indicators block sleep even when the editor is empty', t => {
  for (const marker of ['<div aria-busy="true"></div>', '<div role="progressbar"></div>']) {
    const f = fixture(t);
    f.doc.body.insertAdjacentHTML('beforeend', marker);
    assert.deepEqual(f.sample(), { ...idle, generating: true });
  }
  const f = fixture(t, { button: '<button data-testid="hatch-composer-stop-button"></button>' });
  assert.deepEqual(f.sample(), { ...idle, generating: true });
});

test('navigations, framed pages and popups are unknown before a DOM query', t => {
  const f = fixture(t);
  let queries = 0;
  f.document.querySelector = f.document.querySelectorAll = () => { queries++; throw Error(); };
  for (const pathname of ['/', '/login', '/auth/callback', '/thread/', '/thread/new/', '/thread/new/other', '/thread/a%2Fb', '/thread/' + 'a'.repeat(129)]) {
    f.location.pathname = pathname;
    assert.equal(f.sample(), null);
  }
  f.location.pathname = '/thread/a_1-b';
  for (const origin of ['http://muse.ai', 'https://muse.ai:444', 'https://muse.ai.example']) {
    f.location.origin = origin;
    assert.equal(f.sample(), null);
  }
  f.location.origin = 'https://muse.ai'; f.location.search = '?synthetic';
  assert.equal(f.sample(), null);
  f.location.search = ''; f.location.hash = '#synthetic';
  assert.equal(f.sample(), null);
  f.location.hash = ''; f.window.top = {};
  assert.equal(f.sample(), null);
  f.window.top = f.window; f.window.opener = {};
  assert.equal(f.sample(), null);
  assert.equal(queries, 0);
});

test('auth overlays, ambiguous composers, unavailable files and read failures are unknown', t => {
  for (const html of ['<input type="password">', '<input autocomplete="one-time-code">', '<input type="email">', '<div role="dialog"></div>', '<textarea></textarea>', '<input type="file">']) {
    const f = fixture(t);
    f.doc.body.insertAdjacentHTML('beforeend', html);
    f.deny(f.doc.body.lastElementChild, 'value');
    assert.equal(f.sample(), null);
  }
  const f = fixture(t, { button: '<button>Send</button>' });
  assert.equal(f.sample(), null);
  const ambiguous = fixture(t);
  ambiguous.form.querySelector('button').disabled = false;
  assert.equal(ambiguous.sample(), null);
  ambiguous.form.querySelector('button').disabled = true;
  ambiguous.form.append(ambiguous.doc.createElement('img'));
  assert.equal(ambiguous.sample(), null);
  const g = fixture(t);
  const file = g.doc.createElement('input'); file.type = 'file';
  Object.defineProperty(file, 'files', { value: null });
  g.form.append(file);
  assert.equal(g.sample(), null);
  file.remove();
  Object.defineProperty(g.field, 'textLength', { get() { throw Error('synthetic read failure'); } });
  assert.equal(g.sample(), null);
});

test('sensitive or invisible editor lengths are never inspected', t => {
  for (const editor of ['<textarea autocomplete="one-time-code"></textarea>', '<textarea name="otp"></textarea>', '<textarea type="password"></textarea>']) {
    const f = fixture(t, { editor });
    f.deny(f.field, 'textLength');
    assert.equal(f.sample(), null);
  }
  const f = fixture(t);
  f.field.checkVisibility = () => false;
  f.deny(f.field, 'textLength');
  assert.equal(f.sample(), null);
});

test('each document is sampled on demand; one tab or a prior navigation cannot clear another tab', t => {
  const first = fixture(t), second = fixture(t);
  second.location.pathname = '/thread/Synthetic_2';
  Object.defineProperty(second.field, 'textLength', { value: 7 });
  assert.deepEqual(first.sample(), idle);
  assert.deepEqual(second.sample(), { ...idle, draft: true });
  first.location.pathname = '/auth';
  assert.equal(first.sample(), null);
  assert.deepEqual(second.sample(), { ...idle, draft: true });
  second.document.readyState = 'loading';
  assert.equal(second.sample(), null);
});
