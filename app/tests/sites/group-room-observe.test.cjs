const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = readFileSync(path.join(__dirname, '../../src-tauri/src/browser/group-room-observe.js'), 'utf8');
let Window;
before(async () => { ({ Window } = await import('happy-dom')); });

function setupPage(t, { pathname = '/thread/abc_1', html = '', search = '', hash = '', readyState = 'complete' } = {}) {
  const dom = new Window({ url: `https://muse.ai${pathname}${search}${hash}` });
  t.after(() => dom.happyDOM.close());
  const doc = dom.document;
  Object.defineProperty(doc, 'readyState', { value: readyState, configurable: true });
  doc.body.innerHTML = html || '<main></main>';
  for (const el of doc.querySelectorAll('*')) {
    el.checkVisibility = () => !el.closest('[hidden],[inert],[aria-hidden="true"]');
  }
  const win = {
    top: null,
    location: { origin: 'https://muse.ai', pathname, search, hash },
    document: doc,
    URL,
    Date,
    Number,
  };
  win.top = win;
  win.window = win;
  const run = () => JSON.parse(vm.runInNewContext(script, win));
  return { doc, win, run };
}

test('group-room-observe reads latest agent bubble text, counts, generating flag, and media attachments', t => {
  const ctx = setupPage(t, {
    html: `<main>
      <div class="hatch-chat-groupable-bubble chat-user-bubble">你好</div>
      <div class="hatch-agent-bubble-bg">第一条回复</div>
      <div class="hatch-chat-groupable-bubble chat-user-bubble">第二问</div>
      <div class="hatch-agent-bubble-bg">
        第二条回复内容
        <div data-testid="hatch-chat-attachment-presentation-image"><img src="https://muse.ai/img.png"></div>
      </div>
      <button data-testid="hatch-composer-stop-button">停止</button>
    </main>`,
  });
  const res = ctx.run();
  assert.equal(res.ready, true);
  assert.equal(res.generating, true);
  assert.equal(res.userCount, 2);
  assert.equal(res.agentCount, 2);
  assert.ok(res.latestText.includes('第二条回复内容'));
  assert.equal(res.mediaCount, 1);
  assert.deepEqual(res.mediaKinds, ['image']);
  assert.equal(res.interactiveCard, null);
});

test('group-room-observe detects security card without leaking password or OTP values', t => {
  const ctx = setupPage(t, {
    html: `<main>
      <div role="dialog"><input type="password" value="TOP_SECRET_PASS"><input autocomplete="one-time-code" value="998877"></div>
    </main>`,
  });
  const res = ctx.run();
  assert.equal(res.ready, true);
  assert.equal(res.interactiveCard, 'security');
  assert.ok(!res.cardSummary.includes('TOP_SECRET_PASS'));
  assert.ok(!res.cardSummary.includes('998877'));
});

test('group-room-observe detects approval dialog and connector card buttons', t => {
  const approvalCtx = setupPage(t, {
    html: '<main><div role="dialog" aria-modal="true"><p>允许读取日历吗？</p><button>允许</button></div></main>',
  });
  const approvalRes = approvalCtx.run();
  assert.equal(approvalRes.interactiveCard, 'approval');
  assert.ok(approvalRes.cardSummary.includes('允许读取日历'));

  const connectorCtx = setupPage(t, {
    html: '<main><div class="hatch-agent-bubble-bg"><p>需要连接 Notion</p><button>去授权</button></div></main>',
  });
  const connectorRes = connectorCtx.run();
  assert.equal(connectorRes.interactiveCard, 'connector');
});

test('group-room-observe fails closed on invalid route, query string, or incomplete readyState', t => {
  for (const opts of [
    { pathname: '/library/media' },
    { pathname: '/thread/abc', search: '?x=1' },
    { pathname: '/thread/abc', readyState: 'loading' },
  ]) {
    const res = setupPage(t, opts).run();
    assert.equal(res.ready, false);
    assert.equal(res.latestText, '');
  }
});

test('group-room-observe captures bounded same-origin blob thumbnails and ignores untrusted origins', t => {
  const ctx = setupPage(t, {
    html: `<main>
      <div class="hatch-agent-bubble-bg">
        <p>给你生成好了</p>
        <div data-testid="hatch-chat-attachment-presentation-image"><img id="good-img" src="blob:https://muse.ai/1111"></div>
        <div data-testid="hatch-chat-attachment-presentation-image"><img id="bad-img" src="https://evil.example.test/x.png"></div>
      </div>
    </main>`,
  });
  for (const img of ctx.doc.querySelectorAll('img')) {
    Object.defineProperty(img, 'complete', { value: true });
    Object.defineProperty(img, 'naturalWidth', { value: 640 });
    Object.defineProperty(img, 'naturalHeight', { value: 320 });
    Object.defineProperty(img, 'currentSrc', { value: img.getAttribute('src') });
  }
  const origCreate = ctx.doc.createElement.bind(ctx.doc);
  ctx.doc.createElement = tag => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = () => ({ drawImage() {} });
      el.toDataURL = type => type === 'image/jpeg' ? 'data:image/jpeg;base64,AAAA' : 'data:image/png;base64,AAAA';
    }
    return el;
  };
  const res = ctx.run();
  assert.equal(res.ready, true);
  assert.equal(res.mediaCount, 2);
  assert.deepEqual(res.mediaPreviews, ['data:image/jpeg;base64,AAAA']);
});
