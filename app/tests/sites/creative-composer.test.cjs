// Synthetic DOM tests for Muse Video 2 / Image 2 composer.js upgrades.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const composerScript = readFileSync(path.join(__dirname, '../../src-tauri/src/creative/composer.js'), 'utf8');
const threadId = '10000000-0000-4000-8000-000000000002';

function makeEnv({ mode = 'video', prompt = '生成一段霓虹雨夜镜头', bodyText = '', agentText = '', withViewer = false, withHighRes = false, withBuiltIn = false } = {}) {
  let clicks = 0;
  let viewerCloses = 0;
  let dialogOpen = withBuiltIn;
  let fileCount = 0;
  let currentPath = '/thread/new';
  let userText = '';
  let sent = false;

  const sendButton = {
    disabled: false,
    getAttribute: () => null,
    click() {
      sent = true;
      clicks += 1;
      currentPath = `/thread/${threadId}`;
      userText = field.value || prompt;
    },
  };
  const fileInput = {
    files: null,
    dispatchEvent() {
      fileCount = this.files?.items?.length ?? this.files?.length ?? 0;
    },
  };
  const form = {
    tagName: 'FORM',
    parentElement: null,
    querySelector(sel) {
      if (sel.includes('input[type="file"]')) return fileInput;
      if (sel.includes('send-button')) return sendButton;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('button[aria-label]') && fileCount > 0) {
        return [{ ariaLabel: 'Remove attachment' }];
      }
      return [];
    },
  };
  const field = {
    isConnected: true,
    disabled: false,
    parentElement: form,
    dispatchEvent() {},
  };
  function FakeTextarea() {}
  FakeTextarea.prototype = {};
  Object.defineProperty(FakeTextarea.prototype, 'value', {
    get() { return this._v || ''; },
    set(v) { this._v = v; },
  });
  Object.setPrototypeOf(field, FakeTextarea.prototype);

  const userBubble = {
    isConnected: true,
    get innerText() { return userText; },
    compareDocumentPosition: () => 4,
    closest: () => null,
  };
  const agentBubble = agentText ? {
    innerText: agentText,
    textContent: agentText,
    querySelector: () => null,
  } : null;

  const viewerVideo = {
    currentSrc: 'https://muse.ai/video-full.mp4',
    src: 'https://muse.ai/video-full.mp4',
    videoWidth: 1280,
  };
  const wrapper = withViewer ? {
    closest: () => null,
    querySelector: () => null,
    click() { dialogOpen = true; },
  } : null;
  const thumbImg = withHighRes ? {
    complete: true,
    naturalWidth: 400,
    naturalHeight: 400,
    currentSrc: 'https://muse.ai/thumb.png',
    src: 'https://muse.ai/thumb.png',
    closest: () => null,
    click() { dialogOpen = true; },
  } : null;
  const highResImg = {
    complete: true,
    naturalWidth: 2048,
    naturalHeight: 2048,
    currentSrc: 'https://muse.ai/full.png',
    src: 'https://muse.ai/full.png',
  };
  const dialog = {
    innerText: withBuiltIn ? 'Built-in image generation tool request' : '',
    textContent: withBuiltIn ? 'Built-in image generation tool request' : '',
    querySelectorAll(sel) {
      if (sel.includes('button')) {
        return [{
          innerText: withBuiltIn ? 'Confirm' : 'Close',
          textContent: withBuiltIn ? 'Confirm' : 'Close',
          getAttribute: () => withBuiltIn ? 'Confirm' : 'Close',
          click() {
            if (withBuiltIn) { clicks += 1; dialogOpen = false; }
            else { viewerCloses += 1; dialogOpen = false; }
          },
        }];
      }
      if (sel === 'img') return dialogOpen && withHighRes ? [highResImg] : [];
      return [];
    },
  };

  const payload = Buffer.alloc(60 * 1024, 0x41);
  const doc = {
    body: {
      get innerText() { return bodyText; },
      get textContent() { return bodyText; },
    },
    querySelector(sel) {
      if (sel.includes('textarea:not(:disabled)')) return field;
      if (sel.includes('dialog[open] video') || sel.includes('[role="dialog"] video')) return dialogOpen && withViewer ? viewerVideo : null;
      if (sel.includes('dialog[open]')) return dialogOpen ? dialog : null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('chat-user-bubble')) return sent ? [userBubble] : [];
      if (sel.includes('hatch-agent-bubble-bg')) return agentBubble ? [agentBubble] : [];
      if (sel.includes('data-hatch-video-wrapper')) return wrapper ? [wrapper] : [];
      if (sel.includes('presentation-image')) return thumbImg ? [thumbImg] : [];
      if (sel.includes('[role="dialog"] img')) return dialogOpen && withHighRes ? [highResImg] : [];
      if (sel.includes('[role="dialog"]')) return dialogOpen ? [dialog] : [];
      return [];
    },
    dispatchEvent() { viewerCloses += 1; dialogOpen = false; },
  };
  const win = { top: null };
  win.top = win;
  const ctx = {
    window: win,
    document: doc,
    location: { origin: 'https://muse.ai', get pathname() { return currentPath; } },
    HTMLTextAreaElement: FakeTextarea,
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    Event: class { constructor(type) { this.type = type; } },
    KeyboardEvent: class { constructor(type, opts) { this.type = type; this.opts = opts; } },
    File: class { constructor(parts, name, opts) { this.parts = parts; this.name = name; this.type = opts?.type; } },
    DataTransfer: class {
      constructor() {
        this.items = { list: [], add(f) { this.list.push(f); } };
      }
      get files() { return this.items.list; }
    },
    URL,
    performance: { now: () => 100 },
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    fetch: async () => ({
      status: 200,
      headers: { has: () => false, get: () => String(payload.length) },
      body: {
        cancel: async () => {},
        getReader() {
          let done = false;
          return {
            async read() {
              if (done) return { done: true };
              done = true;
              return { done: false, value: payload };
            },
          };
        },
      },
    }),
  };
  const start = vm.runInNewContext(composerScript, ctx);
  return {
    start,
    win,
    payload,
    getClicks: () => clicks,
    getViewerCloses: () => viewerCloses,
    getFileCount: () => fileCount,
  };
}

test('composer injects multiple references and reports ATTACH_REJECT_RE immediately', () => {
  const env = makeEnv({ bodyText: 'File too large (exceeds size limit)' });
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  assert.equal(env.start({
    mode: 'image',
    prompt: '合成测试',
    references: [
      { kind: 'image', dataUrl: png, fileName: 'a.png' },
      { kind: 'image', dataUrl: png, fileName: 'b.png' },
    ],
    limit: 1024 * 1024,
  }), 'started');
  assert.equal(env.getFileCount(), 2);
  assert.equal(env.win.__museStudioPoll(null, true), 'attach_reject');
});

test('composer detects 7-day weekly, 24h and region video limits and refusal fast', () => {
  for (const [text, expected] of [
    ['You have reached your weekly video limit over the past 7 days', 'video_weekly_limit'],
    ['24-hour video generation limit reached', 'video_24h_limit'],
    ['Video generation is not available in your region', 'video_region_limit'],
  ]) {
    const env = makeEnv({ mode: 'video', bodyText: text });
    assert.equal(env.start({ mode: 'video', prompt: '视频测试', limit: 1024 * 1024 }), 'started');
    assert.equal(env.win.__museStudioPoll(null, true), 'submitted');
    assert.equal(env.win.__museStudioPoll(null, true), `thread:${threadId}`);
    assert.equal(env.win.__museStudioPoll(threadId, true), expected);
  }
  const refusal = makeEnv({ mode: 'image', agentText: 'I cannot generate this image due to policy.' });
  assert.equal(refusal.start({ mode: 'image', prompt: '测试', limit: 1024 * 1024 }), 'started');
  assert.equal(refusal.win.__museStudioPoll(null, true), 'submitted');
  assert.equal(refusal.win.__museStudioPoll(null, true), `thread:${threadId}`);
  assert.equal(refusal.win.__museStudioPoll(threadId, true), 'refusal');
});

test('composer extracts lazy video viewer and reads 60 KiB payload without stack overflow', async () => {
  const env = makeEnv({ mode: 'video', withViewer: true });
  assert.equal(env.start({ mode: 'video', prompt: '视频查看器测试', limit: 1024 * 1024 }), 'started');
  assert.equal(env.win.__museStudioPoll(null, true), 'submitted');
  assert.equal(env.win.__museStudioPoll(null, true), `thread:${threadId}`);
  assert.equal(env.win.__museStudioPoll(threadId, true), 'waiting');
  assert.equal(env.win.__museStudioPoll(threadId, true), 'waiting');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(env.win.__museStudioPoll(threadId, true), `ready:${env.payload.length}`);
  assert.ok(env.getViewerCloses() >= 1);
  const chunk = Buffer.from(env.win.__museStudioRead(0, 48 * 1024), 'base64');
  assert.equal(chunk.length, 48 * 1024);
  assert.equal(chunk[0], 0x41);
});

test('composer upgrades #62 thumbnail image to high-res viewer and confirms built-in channel once', async () => {
  const env = makeEnv({ mode: 'image', withHighRes: true, withBuiltIn: true });
  assert.equal(env.start({ mode: 'image', prompt: '高清图测试', limit: 1024 * 1024 }), 'started');
  assert.equal(env.win.__museStudioPoll(null, true), 'submitted');
  assert.equal(env.win.__museStudioPoll(null, true), `thread:${threadId}`);
  // Clicks built-in channel confirm once and opens high-res image viewer.
  assert.equal(env.win.__museStudioPoll(threadId, true), 'waiting');
  assert.equal(env.getClicks(), 2);
});
