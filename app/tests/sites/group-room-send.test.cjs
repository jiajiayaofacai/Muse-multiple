const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = readFileSync(path.join(__dirname, '../../src-tauri/src/browser/group-room-send.js'), 'utf8');
let Window;
before(async () => { ({ Window } = await import('happy-dom')); });

function setupPage(t, { pathname = '/thread/new', html = '', mountSendAfterInput = false, search = '', hash = '' } = {}) {
  const dom = new Window({ url: `https://muse.ai${pathname}${search}${hash}` });
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  Object.defineProperty(doc, 'readyState', { value: 'complete', configurable: true });
  doc.body.innerHTML = html || `<main><div role="button"><textarea aria-label="消息"></textarea><button aria-label="附加文件"></button></div></main>`;
  let clicks = 0;
  const bindButtons = () => {
    for (const btn of doc.querySelectorAll('button')) {
      if (btn.__bound) continue;
      btn.__bound = true;
      btn.addEventListener('click', () => { clicks += 1; });
    }
  };
  bindButtons();
  const field = doc.querySelector('textarea');
  if (field && mountSendAfterInput) {
    field.addEventListener('input', () => {
      if (!doc.querySelector('[data-testid="hatch-composer-send-button"]')) {
        const btn = doc.createElement('button');
        btn.setAttribute('data-testid', 'hatch-composer-send-button');
        btn.setAttribute('aria-label', '发送');
        btn.checkVisibility = () => !btn.closest('[hidden],[inert],[aria-hidden="true"]');
        field.parentElement.appendChild(btn);
        bindButtons();
      }
    });
  }
  for (const el of doc.querySelectorAll('*')) {
    el.checkVisibility = () => !el.closest('[hidden],[inert],[aria-hidden="true"]');
  }
  const win = {
    top: null,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
    Event: dom.Event,
    location: { origin: 'https://muse.ai', pathname, search, hash },
    document: doc,
    Date,
    Number,
  };
  win.top = win;
  win.window = win;
  const run = args => vm.runInNewContext(script, win)(args);
  return { doc, win, run, getClicks: () => clicks, field };
}

test('group-room-send supports form-less modern Muse composer with dynamically mounted send button and never double clicks', t => {
  const ctx = setupPage(t, { pathname: '/thread/new', mountSendAfterInput: true });
  const init = ctx.run({ nonce: 'n1', prompt: '你好群聊', expiresAt: Date.now() + 5000 });
  assert.equal(init, 'prepared');
  assert.equal(ctx.field.value, '你好群聊');
  assert.equal(ctx.win.__museGroupRoomPoll('n1'), 'dispatched');
  assert.equal(ctx.win.__museGroupRoomPoll('n1'), 'dispatched');
  assert.equal(ctx.getClicks(), 1);
});

test('group-room-send allows main chat / and persisted /thread/<id> routes', t => {
  for (const p of ['/', '/thread/abc_123-xyz']) {
    const ctx = setupPage(t, { pathname: p, mountSendAfterInput: true });
    assert.equal(ctx.run({ nonce: 'n2', prompt: '测试路由', expiresAt: Date.now() + 5000 }), 'prepared');
    assert.equal(ctx.win.__museGroupRoomPoll('n2'), 'dispatched');
    assert.equal(ctx.getClicks(), 1);
  }
});

test('group-room-send blocks on modal dialogs, password/OTP inputs, and active stop button', t => {
  const blockers = [
    '<div role="dialog">审批卡片</div>',
    '<input type="password">',
    '<input autocomplete="one-time-code">',
    '<button data-testid="hatch-composer-stop-button">停止</button>',
  ];
  for (const blocker of blockers) {
    const ctx = setupPage(t, { html: `<main>${blocker}<div><textarea></textarea></div></main>` });
    assert.equal(ctx.run({ nonce: 'n3', prompt: 'hi', expiresAt: Date.now() + 5000 }), 'busy_or_modal');
    assert.equal(ctx.field.value, '');
  }
});

test('group-room-send refuses to overwrite existing drafts or attached files', t => {
  const draftCtx = setupPage(t, { html: `<main><div><textarea></textarea></div></main>` });
  draftCtx.field.value = '未发送草稿';
  assert.equal(draftCtx.run({ nonce: 'n4', prompt: '新消息', expiresAt: Date.now() + 5000 }), 'draft_exists');
  assert.equal(draftCtx.field.value, '未发送草稿');

  const attachCtx = setupPage(t, { html: `<main><div><textarea></textarea><button aria-label="移除附件"></button></div></main>` });
  assert.equal(attachCtx.run({ nonce: 'n5', prompt: '新消息', expiresAt: Date.now() + 5000 }), 'draft_exists');
});

test('group-room-send rejects invalid routes, query strings, and wrong nonce', t => {
  const queryCtx = setupPage(t, { pathname: '/thread/new', search: '?a=1' });
  assert.equal(queryCtx.run({ nonce: 'n6', prompt: 'hi', expiresAt: Date.now() + 5000 }), 'not_ready');
  const otherCtx = setupPage(t, { pathname: '/library/media' });
  assert.equal(otherCtx.run({ nonce: 'n7', prompt: 'hi', expiresAt: Date.now() + 5000 }), 'not_ready');
  const okCtx = setupPage(t, { pathname: '/', mountSendAfterInput: true });
  assert.equal(okCtx.run({ nonce: 'good', prompt: 'hi', expiresAt: Date.now() + 5000 }), 'prepared');
  assert.equal(okCtx.win.__museGroupRoomPoll('wrong'), 'not_ready');
  assert.equal(okCtx.getClicks(), 0);
});
