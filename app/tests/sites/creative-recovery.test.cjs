// Synthetic DOM/network contract only; no browser, real Muse session or account data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = readFileSync(path.join(__dirname, '../../src-tauri/src/creative/recovery.js'), 'utf8');
const threadId = '10000000-0000-4000-8000-000000000001';
const userClass = 'hatch-chat-groupable-bubble chat-user-bubble';
const mediaUrl = 'https://muse.ai/synthetic-result.png';
const maxMedia = 32 * 1024 * 1024;
const readChunk = 48 * 1024;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

// Deliberately limited CSS/DOM implementation: unsupported selectors fail the test.
function matches(element, selector) {
  return selector.split(',').some(group => {
    const parts = group.trim().split(/\s+/);
    if (!element.matches(parts.pop())) return false;
    let ancestor = element.parentElement;
    while (parts.length) {
      const part = parts.pop();
      while (ancestor && !ancestor.matches(part)) ancestor = ancestor.parentElement;
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}

class Element {
  constructor(tag, attrs, forbidden) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.forbidden = forbidden;
    this.children = [];
    this.parentElement = null;
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  remove() {
    if (this.parentElement) {
      const siblings = this.parentElement.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentElement = null;
    }
  }
  getAttribute(name) { return this.attrs[name] ?? null; }
  matches(selector) {
    if (selector === 'textarea:not(:disabled)') return this.tagName === 'TEXTAREA' && !this.disabled;
    const tag = selector.match(/^[a-z][\w-]*/i)?.[0];
    const attribute = /\[([\w-]+)(\*?=)"([^"]*)"\]/g;
    const attrs = [...selector.matchAll(attribute)];
    assert.equal(selector.replace(/^[a-z][\w-]*/i, '').replace(attribute, ''), '', `unsupported selector: ${selector}`);
    return (!tag || this.tagName === tag.toUpperCase()) && attrs.every(([, name, op, value]) =>
      op === '*=' ? (this.getAttribute(name) ?? '').includes(value) : this.getAttribute(name) === value);
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (matches(node, selector)) return node;
    return null;
  }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
  querySelectorAll(selector) { return this.descendants().filter(node => matches(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  root() { return this.parentElement ? this.parentElement.root() : this; }
  get isConnected() { return this.root().tagName === 'BODY'; }
  compareDocumentPosition(other) {
    if (this.root() !== other.root()) return 1 | 4;
    const nodes = [this.root(), ...this.root().descendants()];
    return this === other ? 0 : nodes.indexOf(this) < nodes.indexOf(other) ? 4 : 2;
  }
  click() { this.forbidden('click'); }
  dispatchEvent() { this.forbidden('dispatchEvent'); }
  submit() { this.forbidden('submit'); }
}

function response({ chunks = [png], length, status = 200, range = false, redirected = false, url = mediaUrl, body = true, fail = false, onRead = () => {} } = {}) {
  const stats = { reads: 0, cancelled: 0 };
  const cancel = async () => { stats.cancelled++; };
  let index = 0;
  return {
    status, redirected, url, stats,
    headers: {
      has: name => name.toLowerCase() === 'content-range' && range,
      get: name => name.toLowerCase() === 'content-length' && length !== undefined ? String(length) : null,
    },
    body: body ? {
      cancel,
      getReader: () => ({
        cancel,
        releaseLock() {},
        read: async () => {
          stats.reads++;
          onRead(index);
          if (fail) throw new Error('synthetic stream failure');
          return index < chunks.length ? { done: false, value: chunks[index++] } : { done: true };
        },
      }),
    } : null,
  };
}

function fixture({ origin = 'https://muse.ai', pathname = `/thread/${threadId}`, search = '', hash = '', framed = false, reply = response() } = {}) {
  const mutations = [];
  const requests = [];
  const forbidden = operation => { mutations.push(operation); throw new Error(`forbidden recovery operation: ${operation}`); };
  const node = (tag, attrs = {}) => new Element(tag, attrs, forbidden);
  class Textarea extends Element {
    get value() { return 'untouched synthetic draft'; }
    set value(_) { forbidden('textarea write'); }
  }
  const body = node('body');
  const form = node('form');
  const field = new Textarea('textarea', {}, forbidden);
  form.append(field, node('button', { 'data-testid': 'hatch-composer-send-button', 'aria-label': 'Send' }));
  const main = node('main');
  const user = node('div', { class: userClass });
  main.append(user);
  body.append(form, main);
  const document = {
    body,
    querySelectorAll: selector => body.querySelectorAll(selector),
    querySelector: selector => body.querySelector(selector),
    createElement: () => forbidden('createElement'),
  };
  const location = { origin, pathname, search, hash };
  const fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.body, undefined);
    assert.equal(options.headers, undefined);
    return reply;
  };
  const window = { document, location, fetch, __TAURI_INTERNALS__: { invoke: () => forbidden('native invoke') } };
  window.top = framed ? {} : window;
  const resume = vm.runInNewContext(script, {
    window, document, location, fetch, URL, HTMLTextAreaElement: Textarea,
    Node: { DOCUMENT_POSITION_DISCONNECTED: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 },
    btoa: value => Buffer.from(value, 'binary').toString('base64'),
    Event: class {},
  });
  assert.equal(typeof resume, 'function');
  function attachment({ before = false, owner = 'agent', mode = 'image', tag = mode === 'video' ? 'video' : 'img', testid = `hatch-chat-attachment-presentation-${mode}`, src = mediaUrl, loaded = true } = {}) {
    const presentation = node('div', { 'data-testid': testid });
    const media = node(tag, { src: 'https://muse.ai/not-current.png' });
    Object.assign(media, { currentSrc: src, complete: loaded, naturalWidth: loaded ? 1 : 0, videoWidth: loaded ? 1 : 0 });
    presentation.append(media);
    let root = presentation;
    if (owner !== 'bare' && owner !== 'user') {
      if (owner !== 'agent') {
        const excluded = owner === 'group' ? node('div', { class: 'group/msg' }) : node(owner);
        excluded.append(root);
        root = excluded;
      }
      const agent = node('div', { class: 'hatch-agent-bubble-bg' });
      agent.append(root);
      root = agent;
    }
    if (owner === 'user') user.append(root);
    else {
      main.append(root);
      if (before) {
        main.children.pop();
        main.children.unshift(root);
      }
    }
    return media;
  }
  return {
    window, location, document, main, user, field, node, attachment, requests, mutations,
    start: (args = {}) => resume({ threadId, mode: 'image', limit: 1024, ...args }),
    poll: () => window.__museStudioPoll(),
    read: (offset, length) => window.__museStudioRead(offset, length),
  };
}

async function settle(f) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const status = f.poll();
    if (status !== 'waiting') return status;
    await new Promise(setImmediate);
  }
  return f.poll();
}

for (const mode of ['image', 'video']) {
  test(`recovery reads one ${mode} attachment without sending, fetching a transcript or changing the draft`, async () => {
    const f = fixture({ reply: response({ chunks: [png.subarray(0, 11), png.subarray(11)], url: mediaUrl }) });
    f.attachment({ mode });
    assert.equal(f.start({ mode }), 'started');
    assert.equal(f.read(0, png.length), '');
    assert.equal(await settle(f), `ready:${png.length}`);
    assert.deepEqual(Buffer.from(f.read(0, png.length), 'base64'), png);
    assert.deepEqual(Buffer.from(f.read(3, 7), 'base64'), png.subarray(3, 10));
    assert.equal(f.poll(), `ready:${png.length}`);
    assert.deepEqual(f.requests.map(request => request.url), [mediaUrl]);
    assert.deepEqual(f.mutations, []);
    assert.equal(f.field.value, 'untouched synthetic draft');
  });
}

test('old media, user references, composer/sidebar/group media and wrong presentation ids are ignored', async () => {
  const f = fixture();
  f.attachment({ before: true, src: 'https://muse.ai/old.png' });
  for (const owner of ['user', 'bare', 'form', 'aside', 'nav', 'group']) f.attachment({ owner });
  f.attachment({ mode: 'video', tag: 'img' });
  f.attachment({ testid: 'hatch-chat-attachment-presentation-image-preview' });
  assert.equal(f.start(), 'started');
  assert.equal(f.poll(), 'waiting');
  assert.equal(f.requests.length, 0);
  f.attachment();
  assert.equal(await settle(f), `ready:${png.length}`);
  assert.deepEqual(f.requests.map(request => request.url), [mediaUrl]);
  assert.deepEqual(f.mutations, []);
});

test('a single unloaded media item waits without fetching until its current source is ready', async () => {
  const f = fixture();
  const item = f.attachment({ loaded: false, src: '' });
  assert.equal(f.start(), 'started');
  assert.equal(f.poll(), 'waiting');
  assert.equal(f.requests.length, 0);
  Object.assign(item, { currentSrc: mediaUrl, complete: true, naturalWidth: 1 });
  assert.equal(await settle(f), `ready:${png.length}`);
});

test('multiple eligible media are ambiguous even if they share a URL or only one is loaded', () => {
  for (const second of [{}, { src: 'https://muse.ai/another.png' }, { loaded: false }]) {
    const f = fixture();
    f.attachment();
    f.attachment(second);
    const start = f.start();
    assert.equal(start === 'started' ? f.poll() : start, 'composer');
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.mutations, []);
  }
});

test('recovery requires exactly one user bubble', () => {
  for (const count of [0, 2]) {
    const f = fixture();
    if (count === 0) f.user.remove();
    else f.main.append(f.node('div', { class: userClass }));
    f.attachment();
    const start = f.start();
    assert.equal(start === 'started' ? f.poll() : start, 'composer');
    assert.equal(f.requests.length, 0);
  }
});

test('wrong origin, thread, new-thread route, path suffix or frame never starts recovery', () => {
  const contexts = [
    { origin: 'http://muse.ai' }, { origin: 'https://muse.ai.example.test' },
    { origin: 'https://muse.ai:8443' }, { origin: 'https://www.muse.ai' },
    { pathname: '/thread/another-thread' }, { pathname: '/thread/new' },
    { pathname: `/thread/${threadId}/` }, { pathname: `/thread/${threadId}/other` }, { framed: true },
  ];
  for (const context of contexts) {
    const f = fixture(context);
    f.attachment();
    assert.equal(f.start(), 'composer', JSON.stringify(context));
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.mutations, []);
  }
});

test('thread ids, modes and media limits are bounded before any fetch', () => {
  for (const id of ['', 'new', 'a/b', '../thread', 'a%2Fb', 'a?b', 'a#b', 'a b', '线程', 'a'.repeat(129), null, 12]) {
    const f = fixture({ pathname: `/thread/${id}` });
    assert.equal(f.start({ threadId: id }), 'composer', String(id));
    assert.equal(f.requests.length, 0);
  }
  for (const args of [
    ...[0, -1, 1.5, maxMedia + 1, Infinity, NaN, '1024', undefined].map(limit => ({ limit })),
    ...['audio', 'IMAGE', undefined].map(mode => ({ mode })),
  ]) {
    const f = fixture();
    assert.equal(f.start(args), 'composer');
    assert.equal(f.requests.length, 0);
  }

  const id = 'a'.repeat(128);
  assert.equal(fixture({ pathname: `/thread/${id}` }).start({ threadId: id, limit: maxMedia }), 'started');
});

test('underscore thread ids are valid and recovery has no send or draft-writing path', async () => {
  for (const id of ['thread_a-1', '_id', '-id']) {
    const f = fixture({ pathname: `/thread/${id}` });
    f.attachment();
    assert.equal(f.start({ threadId: id }), 'started');
    assert.equal(await settle(f), `ready:${png.length}`);
    assert.deepEqual(f.mutations, []);
    assert.deepEqual(f.requests.map(request => request.url), [mediaUrl]);
  }
  assert.doesNotMatch(script, /\.click\s*\(|\.submit\s*\(|\.value\s*=|dispatchEvent\s*\(/);
});

test('query/hash changes are not an exact recovery route and invalidate buffered media', async () => {
  for (const route of [{ search: '?other=1' }, { hash: '#other' }]) {
    const wrong = fixture(route);
    wrong.attachment();
    assert.equal(wrong.start(), 'composer');
    assert.equal(wrong.requests.length, 0);
    const f = fixture();
    f.attachment();
    assert.equal(f.start(), 'started');
    assert.equal(await settle(f), `ready:${png.length}`);
    Object.assign(f.location, route);
    assert.equal(f.read(0, 1), '');
    assert.equal(f.poll(), 'composer');
  }
});

test('only exact HTTPS or same-origin Muse blob currentSrc URLs may be fetched', async () => {
  const sources = [
    'https://third-party.example.test/result.png', 'https://muse.ai.example.test/result.png',
    'http://muse.ai/result.png', 'https://muse.ai:8443/result.png',
    'https://synthetic:credential@muse.ai/result.png', 'https://muse.ai@outside.example.test/result.png',
    'blob:null/synthetic-id', 'blob:https://outside.example.test/synthetic-id',
    'blob:http://muse.ai/synthetic-id', 'data:image/png;base64,AA==',
    'javascript:void(0)', '//muse.ai/result.png', '/result.png', 'not a URL',
  ];
  for (const src of sources) {
    const f = fixture();
    f.attachment({ src });
    assert.equal(f.start(), 'started');
    assert.equal(await settle(f), 'source', src);
    assert.equal(f.read(0, 1), '');
    assert.equal(f.requests.length, 0, src);
  }
});

test('recovers modern Muse groupable-bubble card with same-origin blob while ignoring distractors', async () => {
  const blobUrl = 'blob:https://muse.ai/00000000-0000-4000-8000-000000000001';
  const f = fixture({ reply: response({ url: blobUrl }) });
  // Distractors: bare image outside attachment presentation and status-avatar video.
  f.attachment({ owner: 'bare', src: 'https://muse.ai/bare.png' });
  const avatarWrap = f.node('div', { class: 'group/status-avatar' });
  const avatarVid = f.node('video', { src: 'blob:https://muse.ai/status-avatar' });
  Object.assign(avatarVid, { currentSrc: 'blob:https://muse.ai/status-avatar', videoWidth: 480 });
  avatarWrap.append(avatarVid);
  f.main.append(avatarWrap);

  // Target: hatch-chat-attachment-presentation-image > div > button.hatch-chat-groupable-bubble > img.
  const presentation = f.node('div', { 'data-testid': 'hatch-chat-attachment-presentation-image' });
  const inner = f.node('div');
  const btn = f.node('button', { class: 'hatch-chat-groupable-bubble bg-fill-secondary' });
  const img = f.node('img', { src: 'https://muse.ai/not-current.png' });
  Object.assign(img, { currentSrc: blobUrl, complete: true, naturalWidth: 1600, videoWidth: 0 });
  btn.append(img);
  inner.append(btn);
  presentation.append(inner);
  f.main.append(presentation);

  assert.equal(f.start(), 'started');
  assert.equal(await settle(f), `ready:${png.length}`);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, blobUrl);
  assert.deepEqual(Buffer.from(f.read(0, png.length), 'base64'), png);
  assert.deepEqual(f.mutations, []);
});

test('nested presentation-image inside user bubble stays excluded even with groupable-bubble button', async () => {
  const f = fixture();
  const presentation = f.node('div', { 'data-testid': 'hatch-chat-attachment-presentation-image' });
  const btn = f.node('button', { class: 'hatch-chat-groupable-bubble bg-fill-secondary' });
  const img = f.node('img', { src: 'blob:https://muse.ai/user-ref' });
  Object.assign(img, { currentSrc: 'blob:https://muse.ai/user-ref', complete: true, naturalWidth: 32, videoWidth: 0 });
  btn.append(img);
  presentation.append(btn);
  f.user.append(presentation);

  assert.equal(f.start(), 'started');
  assert.equal(f.poll(), 'waiting');
  assert.equal(f.requests.length, 0);
});

test('advertised and streamed oversize media are cancelled without exposing bytes or retrying', async () => {
  const replies = [
    response({ length: maxMedia + 1 }),
    response({ chunks: [Buffer.alloc(4), Buffer.alloc(1), Buffer.alloc(1)] }),
    response({ length: 1, chunks: [Buffer.alloc(5)] }),
  ];
  for (const reply of replies) {
    const f = fixture({ reply });
    f.attachment();
    assert.equal(f.start({ limit: 4 }), 'started');
    assert.equal(await settle(f), 'large');
    assert.equal(f.read(0, 1), '');
    assert.equal(f.poll(), 'large');
    assert.equal(f.requests.length, 1);
    assert.ok(reply.stats.cancelled > 0);
  }
  assert.equal(replies[0].stats.reads, 0);
  assert.equal(replies[1].stats.reads, 2);
});

test('partial responses, missing/empty bodies and stream failures never become ready', async () => {
  for (const options of [{ status: 206 }, { range: true }, { status: 500 }, { body: false }, { chunks: [] }, { fail: true }]) {
    const f = fixture({ reply: response(options) });
    f.attachment();
    assert.equal(f.start(), 'started');
    assert.equal(await settle(f), 'media', JSON.stringify(options));
    assert.equal(f.read(0, 1), '');
    assert.equal(f.poll(), 'media');
    assert.equal(f.requests.length, 1);
  }
});

test('redirected or mismatched response URLs are rejected without exposing bytes', async () => {
  for (const options of [{ redirected: true }, { status: 302 }, { url: 'https://outside.example.test/result.png' }, { url: 'https://muse.ai/not-current.png' }]) {
    const f = fixture({ reply: response(options) });
    f.attachment();
    assert.equal(f.start(), 'started');
    assert.ok(['source', 'media'].includes(await settle(f)));
    assert.equal(f.read(0, 1), '');
    assert.equal(f.requests.length, 1);
  }
});

test('base64 reads enforce integer offsets, exact bounds and the worker 48 KiB chunk limit', async () => {
  const bytes = Buffer.from(Array.from({ length: readChunk + 7 }, (_, index) => index % 256));
  const f = fixture({ reply: response({ chunks: [bytes] }) });
  f.attachment();
  assert.equal(f.start({ limit: bytes.length }), 'started');
  assert.equal(await settle(f), `ready:${bytes.length}`);
  for (const [offset, length] of [[-1, 1], [0.5, 1], [NaN, 1], [Infinity, 1], ['0', 1], [0, 0], [0, -1], [0, 1.5], [0, Infinity], [0, NaN], [0, '1'], [0, readChunk + 1], [bytes.length, 1], [bytes.length - 1, 2]]) {
    assert.equal(f.read(offset, length), '');
  }
  const first = f.read(0, readChunk);
  assert.equal(first.length, 65536);
  assert.deepEqual(Buffer.concat([Buffer.from(first, 'base64'), Buffer.from(f.read(readChunk, 7), 'base64')]), bytes);
});

test('navigation before polling cannot fetch the old thread media', () => {
  const f = fixture();
  f.attachment();
  assert.equal(f.start(), 'started');
  f.location.pathname = '/thread/another-thread';
  assert.equal(f.poll(), 'composer');
  assert.equal(f.read(0, 1), '');
  assert.equal(f.requests.length, 0);
});

test('navigation or ownership changes invalidate already buffered media before reads', async () => {
  const changes = [
    f => { f.location.pathname = '/thread/another-thread'; },
    f => { f.location.origin = 'https://outside.example.test'; },
    f => { f.window.top = {}; },
    f => { f.main.append(f.node('div', { class: userClass })); },
    f => { f.user.remove(); f.main.append(f.node('div', { class: userClass })); },
    f => { f.attachment(); },
    (f, media) => { f.user.append(media); },
    (f, media) => { media.currentSrc = 'https://muse.ai/changed.png'; },
  ];
  for (const change of changes) {
    const f = fixture();
    const media = f.attachment();
    assert.equal(f.start(), 'started');
    assert.equal(await settle(f), `ready:${png.length}`);
    change(f, media);
    assert.equal(f.read(0, 1), '');
    assert.equal(f.poll(), 'composer');
    assert.equal(f.requests.length, 1);
  }
});

test('a response arriving after navigation is cancelled instead of becoming readable', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const f = fixture({ reply: pending });
  f.attachment();
  assert.equal(f.start(), 'started');
  assert.equal(f.poll(), 'waiting');
  assert.equal(f.requests.length, 1);
  f.location.pathname = '/thread/another-thread';
  const reply = response();
  resolve(reply);
  await new Promise(setImmediate);
  assert.equal(f.poll(), 'composer');
  assert.equal(f.read(0, 1), '');
  assert.equal(reply.stats.reads, 0);
  assert.ok(reply.stats.cancelled > 0);
});

test('navigation during a stream cancels the reader and cannot publish partial bytes', async () => {
  let f;
  const reply = response({ chunks: [png.subarray(0, 5), png.subarray(5)], onRead: index => {
    if (index === 1) f.location.pathname = '/thread/another-thread';
  } });
  f = fixture({ reply });
  f.attachment();
  assert.equal(f.start(), 'started');
  assert.equal(await settle(f), 'composer');
  assert.equal(f.read(0, 5), '');
  assert.equal(reply.stats.reads, 2);
  assert.ok(reply.stats.cancelled > 0);
});

test('native generation handshake exposes the exact thread before fetching media and never resends', () => {
  const composer = readFileSync(path.join(__dirname, '../../src-tauri/src/creative/composer.js'), 'utf8');
  let sends = 0;
  let inputEvents = 0;
  const location = { origin: 'https://muse.ai', pathname: '/thread/new', search: '', hash: '' };
  class Textarea {
    get value() { return this.draft ?? ''; }
    set value(value) { this.draft = value; }
    dispatchEvent(event) { if (!event || event.type === 'input') inputEvents++; }
  }
  const field = new Textarea();
  field.isConnected = true;
  let users = [];
  const form = {
    tagName: 'FORM',
    querySelectorAll: () => [],
    querySelector: () => ({
      disabled: false,
      getAttribute: () => null,
      click: () => { sends++; location.pathname = '/thread/original_thread-1'; },
    }),
  };
  field.parentElement = form;
  const document = {
    body: {},
    querySelector: selector => selector === 'textarea:not(:disabled)' ? field : null,
    querySelectorAll: selector => {
      if (selector === 'div[class*="hatch-chat-groupable-bubble"][class*="chat-user-bubble"]') return users;
      throw Error('media must not be inspected before the thread is persisted');
    },
  };
  const window = {};
  window.top = window;
  const start = vm.runInNewContext(composer, {
    window, document, location, HTMLTextAreaElement: Textarea, Event: class { constructor(type) { this.type = type; } },
    performance: { now: () => 0 },
    fetch: () => { throw Error('media must not be fetched before the thread is persisted'); },
  });
  assert.equal(start({ prompt: 'synthetic prompt', mode: 'image', reference: null, limit: 1024 }), 'started');
  assert.equal(window.__museStudioPoll(null, true), 'submitted');
  assert.equal(window.__museStudioPoll(null, true), 'waiting');
  users = [{ isConnected: true, innerText: 'another prompt' }];
  assert.equal(window.__museStudioPoll(null, true), 'composer');
  users = [{ isConnected: true, innerText: 'synthetic prompt' }];
  assert.equal(window.__museStudioPoll(null, true), 'thread:original_thread-1');
  assert.equal(window.__museStudioPoll(null, true), 'waiting');
  location.pathname = '/thread/other_thread';
  assert.equal(window.__museStudioPoll('original_thread-1', true), 'composer');
  assert.equal(sends, 1);
  assert.equal(inputEvents, 1);
});

test('the manual recovery backend invokes only the read-only worker for the existing local task', () => {
  const backend = readFileSync(path.join(__dirname, '../../src-tauri/src/creative/recovery.rs'), 'utf8').split('#[cfg(test)]')[0];
  const worker = readFileSync(path.join(__dirname, '../../src-tauri/src/creative/worker.rs'), 'utf8');
  const recoveryWorker = worker.slice(worker.indexOf('pub(super) fn recover('));
  assert.match(backend, /creative_task_record/);
  assert.match(backend, /reserve_recovery\(&record\.account_id, id, mode\)/);
  assert.match(backend, /worker::recover\(/);
  assert.doesNotMatch(backend, /worker::run\(|start_creative\(|studio::open\(|Uuid::new_v4/);
  assert.match(recoveryWorker, /include_str!\("recovery\.js"\)/);
  assert.doesNotMatch(recoveryWorker, /composer\.js|button\.click|worker::run\(/);
});

test('a replaced composer document only captures an acknowledged submission with one matching user message', () => {
  const capture = readFileSync(path.join(__dirname, '../../src-tauri/src/creative/capture.js'), 'utf8');
  const mutations = [];
  const location = { origin: 'https://muse.ai', pathname: '/thread/original_thread-1', search: '', hash: '' };
  const user = { isConnected: true, innerText: 'synthetic prompt' };
  let users = [user];
  const document = { querySelectorAll: () => users };
  const window = {};
  window.top = window;
  const poll = vm.runInNewContext(capture, {
    window, document, location,
    fetch: () => { mutations.push('fetch'); throw Error('capture cannot fetch'); },
  });
  const args = { threadId: null, prompt: 'synthetic prompt', submitted: true };
  assert.equal(poll(args), 'thread:original_thread-1');
  assert.equal(poll({ ...args, submitted: false }), 'composer');
  assert.equal(poll({ ...args, threadId: 'original_thread-1' }), 'composer');
  users = [];
  assert.equal(poll(args), 'waiting');
  for (const invalid of [
    [user, user],
    [{ ...user, isConnected: false }],
    [{ ...user, innerText: 'another prompt' }],
    [{ ...user, innerText: 'old synthetic prompt with extra text' }],
  ]) {
    users = invalid;
    assert.equal(poll(args), 'composer');
  }
  users = [user];
  for (const pathname of ['/thread/new', '/thread/new/', '/thread/a/b', '/thread/a%2Fb']) {
    location.pathname = pathname;
    assert.equal(poll(args), 'composer');
  }
  location.pathname = '/thread/original_thread-1';
  location.search = '?other=1';
  assert.equal(poll(args), 'composer');
  location.search = '';
  location.origin = 'https://outside.example.test';
  assert.equal(poll(args), 'composer');
  assert.deepEqual(mutations, []);
});
