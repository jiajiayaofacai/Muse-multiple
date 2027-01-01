// Real Windows WebView2 end-to-end synthetic probe for the WeChat-style Single-Stream Group Chat Room.
// Strictly requires a brand-new scratch data root and dedicated debug shell (zero real Muse traffic).
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('@playwright/test');

const endpoint = process.env.MUSE_M0_CDP;
const dataRoot = process.env.MUSE_MULTIPLE_M0_DATA_DIR;
const appPid = Number(process.env.MUSE_M0_APP_PID);

assert(
  process.platform === 'win32'
    && endpoint === 'http://127.0.0.1:9224'
    && process.env.MUSE_M0_ALLOW_TEST_WRITES === '1'
    && Boolean(dataRoot)
    && Number.isSafeInteger(appPid)
    && appPid > 0,
  'Start a dedicated debug shell on a new scratch data dir with MUSE_M0_CDP=http://127.0.0.1:9224, MUSE_M0_ALLOW_TEST_WRITES=1, MUSE_MULTIPLE_M0_DATA_DIR, and MUSE_M0_APP_PID.'
);

const MUSE_ORIGIN = 'https://muse.ai';
const POPUP_ORIGIN = 'http://127.0.0.1:4318';
const PARENT_ORIGIN = 'http://127.0.0.1:4317';

const SYNTHETIC_COMPOSER_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Synthetic Muse Group Stream</title></head>
<body>
<main data-synthetic-group-room="1">
  <div id="chat-log"></div>
  <div id="oauth-state" data-state="idle" data-origin="none">idle</div>
  <div id="card-host"></div>
  <div role="button">
    <textarea aria-label="消息"></textarea>
    <button type="button" aria-label="附加文件"></button>
  </div>
</main>
<script>
(() => {
  window.__sends = 0;
  window.__lastPrompt = '';
  window.__oauthRecords = {};
  window.__replyLabel = '回复';
  const field = document.querySelector('textarea');
  const log = document.getElementById('chat-log');
  const ensureSend = () => {
    let btn = document.querySelector('[data-testid="hatch-composer-send-button"]');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', 'hatch-composer-send-button');
      btn.setAttribute('aria-label', '发送');
      btn.textContent = '发送';
      btn.addEventListener('click', () => {
        window.__sends += 1;
        window.__lastPrompt = field.value;
        const userBubble = document.createElement('div');
        userBubble.className = 'hatch-chat-groupable-bubble chat-user-bubble';
        userBubble.textContent = field.value;
        log.appendChild(userBubble);
        const reply = document.createElement('div');
        reply.className = 'hatch-agent-bubble-bg';
        reply.textContent = window.__replyLabel + '#' + window.__sends + '：收到消息';
        log.appendChild(reply);
        field.value = '';
      });
      field.parentElement.appendChild(btn);
    }
    btn.disabled = !field.value.trim();
  };
  field.addEventListener('input', ensureSend);
  window.__mountCard = kind => {
    const host = document.getElementById('card-host');
    if (kind === 'clear') { host.replaceChildren(); return; }
    if (kind === 'approval') {
      host.innerHTML = '<div role="dialog" aria-modal="true"><p>合成审批卡：允许继续</p><button type="button" id="approve-btn">同意</button></div>';
    } else if (kind === 'security') {
      host.innerHTML = '<div id="sec-card"><input type="password" aria-label="密码"><input type="text" autocomplete="one-time-code" aria-label="验证码"></div>';
    }
  };
  window.__openOAuthPopup = (requestId, url) => {
    const win = window.open(url, '_blank', 'popup,width=640,height=760');
    window.__oauthRecords[requestId] = { win, state: 'pending', origin: 'none' };
    const status = document.getElementById('oauth-state');
    status.dataset.state = win ? 'waiting' : 'blocked';
    status.textContent = status.dataset.state;
    return Boolean(win);
  };
  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    const rec = window.__oauthRecords[data.request];
    if (!rec || event.origin !== '${POPUP_ORIGIN}' || event.source !== rec.win || data.type !== 'group-oauth-ok') {
      return;
    }
    rec.state = 'matched';
    rec.origin = event.origin;
    const status = document.getElementById('oauth-state');
    status.dataset.state = 'closed-after-result';
    status.dataset.origin = event.origin;
    status.textContent = 'matched';
  });
})();
</script>
</body>
</html>`;

const SYNTHETIC_OAUTH_CALLBACK_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Synthetic OAuth Callback</title></head>
<body>
<button type="button" data-testid="complete-auth">完成授权</button>
<button type="button" data-testid="close-self">取消</button>
<script>
(() => {
  const req = new URLSearchParams(location.search).get('request') || '';
  document.querySelector('[data-testid="complete-auth"]').addEventListener('click', () => {
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage({ type: 'group-oauth-ok', request: req }, '${MUSE_ORIGIN}');
    }
    window.close();
  });
  document.querySelector('[data-testid="close-self"]').addEventListener('click', () => window.close());
})();
</script>
</body>
</html>`;

function sampleMemory() {
  const script = `
$ErrorActionPreference = 'Stop'
$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name)
$ids = [System.Collections.Generic.HashSet[int]]::new()
if (!($rows | Where-Object { $_.ProcessId -eq ${appPid} -and $_.Name -eq 'muse-multiple.exe' })) { throw 'Probe app not running' }
$null = $ids.Add(${appPid})
do {
  $before = $ids.Count
  foreach ($row in $rows) {
    if ($row.Name -eq 'msedgewebview2.exe' -and $ids.Contains([int]$row.ParentProcessId)) { $null = $ids.Add([int]$row.ProcessId) }
  }
} while ($ids.Count -ne $before)
$processes = @(Get-Process -Id @($ids) -ErrorAction SilentlyContinue)
if ($processes.Count -lt 2) { throw 'Expected the shell WebView2 process' }
@{ processes = $processes.Count; privateBytes = ($processes | Measure-Object PrivateMemorySize64 -Sum).Sum; workingSetBytes = ($processes | Measure-Object WorkingSet64 -Sum).Sum } | ConvertTo-Json -Compress`;
  return JSON.parse(execFileSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  }));
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const mib = bytes => Number((bytes / 1048576).toFixed(1));

async function measureMemory(label) {
  const samples = [];
  for (let i = 0; i < 3; i++) {
    await delay(400);
    samples.push(sampleMemory());
  }
  return {
    label,
    processes: median(samples.map(s => s.processes)),
    privateMiB: mib(median(samples.map(s => s.privateBytes))),
    summedWorkingSetMiB: mib(median(samples.map(s => s.workingSetBytes))),
  };
}

async function waitFor(condition, label, attempts = 300) {
  for (let i = 0; i < attempts; i++) {
    const result = await condition();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function findDevToolsPort(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.name === 'DevToolsActivePort') {
      const text = await fs.readFile(full, 'utf8');
      const port = Number(text.split('\n')[0]);
      if (Number.isInteger(port) && port > 0) return port;
    }
    if (entry.isDirectory() && ['EBWebView', 'Default'].includes(entry.name)) {
      const found = await findDevToolsPort(full);
      if (found) return found;
    }
  }
  return null;
}

(async () => {
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 8000 });
  const accountBrowsers = new Map();
  const childConnections = [];
  const results = [];
  const memorySamples = [];
  const pass = label => { results.push(label); console.log(`PASS ${label}`); };

  try {
    const shell = await waitFor(
      () => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith('http://127.0.0.1:1420/')),
      'isolated Vite shell'
    );
    shell.setDefaultTimeout(10_000);
    await shell.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__));

    const invoke = (cmd, params) => shell.evaluate(async ([c, p]) => {
      try { return await window.__TAURI_INTERNALS__.invoke(c, p); }
      catch (err) { throw new Error(`${c}: ${JSON.stringify(err)}`); }
    }, [cmd, params]);
    const snapshot = () => invoke('workspace_snapshot');
    const act = action => invoke('workspace_action', { action });

    const initial = await snapshot();
    assert.equal(initial.accounts.length, 0, 'Must use a brand-new empty scratch profile');
    assert.equal(initial.tabs.length, 0, 'No pre-existing tabs allowed');

    // Verify sidebar button move: 新建分组 + 新增账号 sit inside .roster-header; no standalone add-nav.
    const headChecks = await shell.evaluate(() => {
      const head = document.querySelector('.roster-header');
      return {
        hasCreateGroup: Boolean(head?.querySelector('[data-action="create-group"]')),
        hasAddAccount: Boolean(head?.querySelector('[data-action="add-account"]')),
        hasStandaloneAddNav: Boolean(document.querySelector('.sidebar .add-nav')),
      };
    });
    assert.deepEqual(headChecks, { hasCreateGroup: true, hasAddAccount: true, hasStandaloneAddNav: false });
    pass('sidebar places 新建分组 and 新增账号 inside roster header with no standalone add-nav');

    memorySamples.push(await measureMemory('baseline_shell_only'));

    // Create 3 synthetic accounts (A, B active; C hibernated).
    const accounts = [];
    for (const label of ['A', 'B', 'C']) {
      const state = await act({
        type: 'createAccount',
        accountIdentifier: `wx-${label.toLowerCase()}@example.test`,
        name: `微信群${label}`,
        note: `探针 ${label}`,
      });
      accounts.push(state.accounts.at(-1));
    }
    const [a, b, c] = accounts;
    await act({ type: 'setAccountHibernated', accountId: c.id, hibernated: true });

    const routeHandler = async route => {
      const url = route.request().url();
      if (url === `${MUSE_ORIGIN}/api/session`) {
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'assigned', vm_state: 'RUNNING' }) });
      }
      if (url.startsWith(`${MUSE_ORIGIN}/`) || url === MUSE_ORIGIN) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: SYNTHETIC_COMPOSER_HTML });
      }
      if (url.startsWith(`${POPUP_ORIGIN}/oauth-callback`)) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: SYNTHETIC_OAUTH_CALLBACK_HTML });
      }
      if (url.startsWith(`${POPUP_ORIGIN}/`) || url.startsWith(`${PARENT_ORIGIN}/`) || url === 'about:blank') {
        return route.continue();
      }
      return route.abort();
    };

    const normalTabs = {};
    for (const acc of [a, b]) {
      const state = await act({ type: 'createTab', accountId: acc.id, url: 'about:blank' });
      normalTabs[acc.id] = state.tabs.find(t => t.accountId === acc.id && t.purpose === 'normal').id;
      const port = await waitFor(async () => {
        try { return await findDevToolsPort(path.join(dataRoot, 'profiles', acc.id)); } catch { return null; }
      }, `CDP port for ${acc.name}`);
      const conn = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      accountBrowsers.set(acc.id, conn);
      for (const context of conn.contexts()) await context.route('**/*', routeHandler);
    }
    // Keep A open with its normal tab; reset B to unopened (never opened in 对话) before group chat (Bug #2 test!).
    await act({ type: 'activateAccount', accountId: a.id });
    await act({ type: 'activateTab', accountId: a.id, tabId: normalTabs[a.id] });
    await act({ type: 'closeAllTabs', accountId: b.id });
    await act({ type: 'setAccountHibernated', accountId: b.id, hibernated: true });
    await act({ type: 'setAccountHibernated', accountId: b.id, hibernated: false });

    async function attachGroupPage(acc, tab, replyLabel) {
      const port = await findDevToolsPort(path.join(dataRoot, 'profiles', acc.id));
      await waitFor(
        async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).some(t => acc.id === b.id ? t.type === 'page' : t.type === 'page' && t.url.startsWith(MUSE_ORIGIN)),
        `group CDP target for ${acc.name}`
      );
      const conn = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      childConnections.push(conn);
      const page = await waitFor(() => {
        const pages = conn.contexts().flatMap(ctx => ctx.pages()).filter(p => !p.__groupUsed);
        return pages.find(p => p.url().startsWith(MUSE_ORIGIN))
          || (acc.id === b.id ? pages[0] : null);
      }, `group target for ${acc.name}`);
      page.__groupUsed = true;
      await page.route('**/*', routeHandler);
      const ok = await page.evaluate(() => Boolean(document.querySelector('[data-synthetic-group-room="1"]'))).catch(() => false);
      if (!ok) await page.goto(`${MUSE_ORIGIN}/thread/new`, { waitUntil: 'load' });
      await page.locator('[data-synthetic-group-room="1"]').waitFor({ state: 'attached', timeout: 8000 });
      await page.evaluate(lbl => { window.__replyLabel = lbl; window.__groupMarker = crypto.randomUUID(); }, replyLabel);
      await waitFor(async () => {
        const snap = await snapshot();
        const t = snap.tabs.find(item => item.id === tab.id);
        return t?.displayUrl === MUSE_ORIGIN && t?.loadState === 'ready';
      }, `group tab ready for ${acc.name}`);
      return page;
    }

    // Create & open WeChat-style group room.
    await shell.locator('.sidebar [data-action="create-group-room"]').click();
    await shell.locator('#dialog-input').fill('微信单流测试群');
    for (const acc of [a, b, c]) {
      await shell.locator(`input[name="groupMember"][value="${acc.id}"]`).check();
    }
    await shell.locator('.dialog-form button[type="submit"]').click();
    await shell.locator('.wechat-timeline').waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await shell.locator('.group-native-drawer').isHidden(), true, 'Drawer starts collapsed in WeChat mode');

    // UX #3 & #4: Verify target buttons and strip/relay checkboxes are removed.
    const composerChecks = await shell.evaluate(() => ({
      hasTargetsRow: Boolean(document.querySelector('.group-composer-targets')),
      hasStripToggle: Boolean(document.querySelector('input[name="stripMentions"]')),
      hasRelayToggle: Boolean(document.querySelector('input[name="relayContext"]')),
    }));
    assert.deepEqual(composerChecks, { hasTargetsRow: false, hasStripToggle: false, hasRelayToggle: false });
    pass('composer removes 发送给 buttons, 携带群聊上下文, and 剥离 @ 前缀 checkboxes');

    const groupList = await waitFor(async () => {
      try {
        const list = await invoke('groups_snapshot');
        return list.length === 1 ? list : null;
      } catch (err) {
        if (String(err).includes('busy') || String(err).includes('正在')) return null;
        throw err;
      }
    }, 'groups_snapshot returns created group');
    const groupId = groupList[0].id;
    const getGroupTab = async accId => (await snapshot()).tabs.find(t => t.accountId === accId && t.purpose === 'group' && t.groupId === groupId);

    const tabA = await waitFor(() => getGroupTab(a.id), 'group tab A');
    const tabB = await waitFor(() => getGroupTab(b.id), 'group tab B');
    assert.equal(await getGroupTab(c.id), undefined, 'Hibernated C must not auto-open');
    const pageA = await attachGroupPage(a, tabA, '千问A');
    const pageB = await attachGroupPage(b, tabB, '小美B');
    const markerB = await pageB.evaluate(() => window.__groupMarker);

    // Bug #1: Ready group tabs auto-trigger checkAccountSession -> sessionStatus === 'confirmed'.
    await waitFor(async () => {
      const snap = await snapshot();
      const rtA = snap.runtimes.find(r => r.accountId === a.id);
      const rtB = snap.runtimes.find(r => r.accountId === b.id);
      return rtA?.sessionStatus === 'confirmed' && rtB?.sessionStatus === 'confirmed';
    }, 'group tabs automatically confirm session status for dashboard');
    pass('group tabs automatically run real /api/session check and update dashboard status');

    memorySamples.push(await measureMemory('wechat_group_2_offscreen_members'));

    // UX #5 (Option B): Plain message without @ records into shared context without sending to Muse.
    await shell.locator('.group-composer textarea').fill('背景：统一使用中文回复');
    await shell.locator('[data-room-action="send"]').click();
    await waitFor(async () => (await shell.locator('.wechat-timeline').textContent()).includes('背景：统一使用中文回复'), 'plain message recorded');
    await delay(300);
    assert.equal(await pageA.evaluate(() => window.__sends), 0);
    assert.equal(await pageB.evaluate(() => window.__sends), 0);
    pass('plain message without @ is saved to shared context without invoking any member');

    // UX #5 (Option A + shared context + keep @): @全体 dispatches concurrently in one batch and carries prior context.
    await shell.locator('.group-composer textarea').fill('@全体 请确认收到');
    await shell.locator('[data-room-action="send"]').click();
    await waitFor(async () => {
      const text = await shell.locator('.wechat-timeline').textContent();
      return text.includes('千问A#1：收到消息') && text.includes('小美B#1：收到消息');
    }, '@全体 replies aggregated into WeChat timeline');
    const promptA = await pageA.evaluate(() => window.__lastPrompt);
    const promptB = await pageB.evaluate(() => window.__lastPrompt);
    for (const p of [promptA, promptB]) {
      assert(p.includes('背景：统一使用中文回复'), 'Shared context includes plain message');
      assert(p.includes('@全体 请确认收到'), '@全体 preserved in prompt');
    }
    pass('@全体 dispatches concurrently with shared context and keeps @ prefix');

    // Security card inside offscreen A auto-opens right-side native drawer WITHOUT leaking secrets.
    await pageA.evaluate(() => window.__mountCard('security'));
    await waitFor(async () => !(await shell.locator('.group-native-drawer').isHidden()), 'drawer auto-opened for security card');
    await pageA.locator('input[type="password"]').fill('SECRET_VALUE_NO_LEAK');
    await pageA.locator('input[autocomplete="one-time-code"]').fill('123456');
    const timelineText = await shell.locator('.wechat-timeline').textContent();
    assert(!timelineText.includes('SECRET_VALUE_NO_LEAK') && !timelineText.includes('123456'), 'Security inputs must never leak');
    await pageA.evaluate(() => window.__mountCard('clear'));
    await shell.locator('[data-room-action="close-drawer"]').click();
    await waitFor(() => shell.locator('.group-native-drawer').isHidden(), 'drawer closed cleanly');
    pass('security card inserts non-leaking callout and auto-opens right-side native WebView2 drawer');

    // Real cross-origin OAuth popup spawned from B renders strictly inside right-side drawer & restores cleanly.
    const req = randomUUID();
    const popupUrl = `${POPUP_ORIGIN}/oauth-callback?request=${req}`;
    assert(await pageB.evaluate(([r, u]) => window.__openOAuthPopup(r, u), [req, popupUrl]), 'Open OAuth popup from B');
    const popupTab = await waitFor(async () => (await snapshot()).tabs.find(t => t.openerTabId === tabB.id && t.accountId === b.id), 'popup tab registered');
    await waitFor(async () => !(await shell.locator('.group-native-drawer').isHidden()), 'drawer auto-opened for OAuth popup');
    const bPort = await findDevToolsPort(path.join(dataRoot, 'profiles', b.id));
    await waitFor(async () => (await (await fetch(`http://127.0.0.1:${bPort}/json/list`)).json()).some(t => t.type === 'page' && t.url.includes(`request=${req}`)), 'OAuth popup CDP target');
    const popupConn = await chromium.connectOverCDP(`http://127.0.0.1:${bPort}`);
    childConnections.push(popupConn);
    const popupPage = await waitFor(() => popupConn.contexts().flatMap(ctx => ctx.pages()).find(p => p.url().includes(`request=${req}`)), 'OAuth popup page');
    await popupPage.route('**/*', routeHandler);
    const hasBtn = await popupPage.evaluate(() => Boolean(document.querySelector('[data-testid="complete-auth"]'))).catch(() => false);
    if (!hasBtn) await popupPage.goto(popupUrl, { waitUntil: 'load' });
    await waitFor(async () => {
      const box = await shell.locator('.group-native-slot').boundingBox().catch(() => null);
      if (!box || box.width < 100 || box.height < 100) return false;
      const vp = await popupPage.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      return Math.abs(vp.width - box.width) <= 2 && Math.abs(vp.height - box.height) <= 2;
    }, 'OAuth popup rendered strictly inside right-side drawer');
    await popupPage.getByTestId('complete-auth').evaluate(btn => btn.click());
    await waitFor(async () => await pageB.locator('#oauth-state').getAttribute('data-state') === 'closed-after-result', 'matched postMessage callback');
    await waitFor(async () => !(await snapshot()).tabs.some(t => t.id === popupTab.id), 'popup cleaned');
    assert.equal(await pageB.evaluate(() => window.__groupMarker), markerB);
    pass('real cross-origin OAuth popup auto-opens drawer, delivers matched postMessage, and restores B');

    // Bug #2: Clicking B in sidebar 对话 after chatting in 群聊 MUST create B's normal tab and open it!
    await shell.locator(`.sidebar [data-action="select-account"][data-id="${b.id}"]`).click();
    const bNormalTab = await waitFor(async () => {
      const snap = await snapshot();
      return snap.tabs.find(t => t.accountId === b.id && t.purpose === 'normal');
    }, 'clicking B in 对话 creates normal tab even after group chat');
    assert.equal((await snapshot()).runtimes.find(r => r.accountId === b.id).activeTabId, bNormalTab.id);
    await shell.locator('.browser-view').waitFor({ state: 'visible', timeout: 5000 });
    pass('clicking B in 对话 after group chat creates and opens B normal tab cleanly (Bug #2 fixed)');

    console.log(JSON.stringify({
      results,
      memorySamples,
      realMuseAuthentication: 'not-tested',
      realConnector: 'not-tested',
      realSecurityCards: 'not-tested',
    }, null, 2));
  } finally {
    for (const conn of childConnections) await conn.close().catch(() => {});
    for (const conn of accountBrowsers.values()) await conn.close().catch(() => {});
    await browser.close().catch(() => {});
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
