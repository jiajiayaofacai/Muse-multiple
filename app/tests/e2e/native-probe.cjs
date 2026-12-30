// Connect only to an explicitly launched M0 WebView2 instance with a scratch data root.
const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const dataRoot = process.env.MUSE_MULTIPLE_M0_DATA_DIR;
const endpoint = process.env.MUSE_M0_CDP;
if (!endpoint || !dataRoot || process.env.MUSE_M0_ALLOW_TEST_WRITES !== '1') {
  throw new Error('Set MUSE_M0_CDP and MUSE_M0_ALLOW_TEST_WRITES=1 only for a dedicated scratch-data M0 process.');
}
(async () => {
  const browser = await chromium.connectOverCDP(endpoint);
  console.log('Connected to dedicated M0 shell');
  const accountBrowsers = new Map();
  const pages = () => browser.contexts().flatMap(context => context.pages());
  const waitFor = async (condition, label) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const result = await condition();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out: ${label}`);
  };
  const shell = await waitFor(() => pages().find(page => /^(http:\/\/(127\.0\.0\.1:1420|tauri\.localhost)|tauri:\/\/localhost)\//.test(page.url())), 'dedicated local shell page');
  assert(shell, 'Dedicated M0 local shell must be open');
  shell.setDefaultTimeout(8000);
  await shell.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__));
  const invoke = (command, args) => shell.evaluate(([cmd, params]) => window.__TAURI_INTERNALS__.invoke(cmd, params), [command, args]);
  const snapshot = () => invoke('workspace_snapshot');
  const act = action => invoke('workspace_action', { action });
  const site = 'http://127.0.0.1:4317/parent';
  const results = [];
  const passed = label => { results.push(label); console.log(`PASS ${label}`); };
  const initial = await snapshot();
  assert.equal(initial.accounts.length, 0, 'Use a new empty scratch profile for this probe');
  assert(initial.diagnostics.some(entry => entry.code === 'login_verification_pending'));
  assert(!initial.diagnostics.some(entry => entry.code === 'authentication_gate_blocked'));
  assert.doesNotMatch(initial.gateStatus, /^BLOCKED/);
  passed('ordinary inline login is pending verification, not globally blocked by connector support');
  const settingsProbe = await act({ type: 'updateSettings', settings: { ...initial.settings, theme: 'dark', uiZoomPercent: 110 } });
  assert.equal(settingsProbe.settings.theme, 'dark');
  assert.equal(settingsProbe.settings.uiZoomPercent, 110);
  await act({ type: 'updateSettings', settings: initial.settings });
  passed('settings validate and persist a synthetic theme/zoom preference');
  const accounts = [];
  for (const name of ['M0 合成 A', 'M0 合成 B']) {
    const created = await act({ type: 'createAccount', accountIdentifier: `native-${accounts.length + 1}`, name, note: `备注 ${name}` });
    accounts.push(created.accounts.at(-1));
  }
  const [a, b] = accounts;
  assert.equal(a.note, '备注 M0 合成 A');
  const newTab = async account => {
    const state = await act({ type: 'createTab', accountId: account.id, url: site });
    const tab = state.tabs.at(-1);
    await shell.locator(`.sidebar [data-action="select-account"][data-id="${account.id}"]`).click();
    await shell.waitForFunction(id => document.querySelector(`.sidebar [data-action="select-account"][data-id="${id}"]`)?.getAttribute('aria-current') === 'page', account.id);
    if (!accountBrowsers.has(account.id)) {
      const findPort = async directory => {
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
          const file = path.join(directory, entry.name);
          if (entry.name === 'DevToolsActivePort') return Number((await fs.readFile(file, 'utf8')).split('\n')[0]);
          if (entry.isDirectory() && ['EBWebView', 'Default'].includes(entry.name)) {
            const port = await findPort(file);
            if (port) return port;
          }
        }
        return null;
      };
      const port = await waitFor(async () => {
        try { return await findPort(path.join(dataRoot, 'profiles', account.id)); } catch { return null; }
      }, 'per-account debug port');
      accountBrowsers.set(account.id, await chromium.connectOverCDP(`http://127.0.0.1:${port}`));
    }
    const accountBrowser = accountBrowsers.get(account.id);
    const page = await waitFor(() => accountBrowser.contexts().flatMap(context => context.pages()).find(page => page.url() === site && !page.__probeUsed), 'native test site page');
    page.__probeUsed = true;
    page.setDefaultTimeout(8000);
    await page.getByTestId('page-status').filter({ hasText: 'ready' }).waitFor({ state: 'attached', timeout: 5000 });
    return { tab, page };
  };
  const first = await newTab(a);
  const profilePathA = path.join(dataRoot, 'profiles', a.id);
  const renamed = await act({ type: 'updateAccount', accountId: a.id, name: 'M0 合成 A · 改名', note: '更新后的合成备注' });
  assert.equal(renamed.accounts.find(account => account.id === a.id).name, 'M0 合成 A · 改名');
  assert.equal(renamed.accounts.find(account => account.id === a.id).note, '更新后的合成备注');
  assert.equal(a.id, first.tab.accountId);
  assert((await fs.stat(profilePathA)).isDirectory());
  const restoredName = await act({ type: 'updateAccount', accountId: a.id, name: 'M0 合成 A', note: '备注 M0 合成 A' });
  assert.equal(restoredName.accounts.find(account => account.id === a.id).id, a.id);
  passed('account rename/note update preserves stable ID and profile directory');
  await first.page.getByTestId('account-select').selectOption('A');
  await first.page.getByTestId('write-storage').evaluate(button => button.click());
  await first.page.waitForFunction(() => document.querySelector('[data-testid="indexeddb-value"]').textContent === 'A');
  assert.equal(await first.page.getByTestId('local-value').textContent(), 'A');
  passed('native account A stores synthetic identity');
  const second = await newTab(b);
  await second.page.getByTestId('read-storage').evaluate(button => button.click());
  await second.page.waitForFunction(() => document.querySelector('[data-testid="storage-status"]').dataset.state === 'read');
  for (const key of ['cookie-value', 'local-value', 'indexeddb-value']) {
    assert.notEqual(await second.page.getByTestId(key).textContent(), 'A', `B must not see A ${key}`);
  }
  await second.page.getByTestId('account-select').selectOption('B');
  await second.page.getByTestId('write-storage').evaluate(button => button.click());
  await second.page.waitForFunction(() => document.querySelector('[data-testid="indexeddb-value"]').textContent === 'B');
  passed('native A/B profiles isolate Cookie, localStorage and IndexedDB');
  const same = await newTab(a);
  await same.page.getByTestId('read-storage').evaluate(button => button.click());
  await same.page.waitForFunction(() => document.querySelector('[data-testid="indexeddb-value"]').textContent === 'A');
  for (const key of ['cookie-value', 'local-value', 'indexeddb-value']) assert.equal(await same.page.getByTestId(key).textContent(), 'A');
  passed('same account tabs reuse the correct browsing profile');
  const beforeBlankTab = await snapshot();
  await shell.locator('.tabbar [data-action="new-tab"]').click();
  // Native registration precedes WebView creation and selection. Assert the result of the completed action.
  await shell.waitForFunction(() => document.querySelector('.tabbar')?.closest('[aria-busy]')?.getAttribute('aria-busy') === 'false');
  const blankCreated = await waitFor(async () => {
    const state = await snapshot();
    const tab = state.tabs.find(item => item.accountId === a.id && !beforeBlankTab.tabs.some(old => old.id === item.id));
    return tab && state.tabs.length === beforeBlankTab.tabs.length + 1 ? { state, tab } : null;
  }, 'plus button creates one native blank tab');
  assert.equal(blankCreated.tab.displayUrl, 'about:blank');
  assert.equal(blankCreated.tab.purpose, 'normal');
  assert.equal(blankCreated.state.runtimes.find(runtime => runtime.accountId === a.id).activeTabId, blankCreated.tab.id);
  assert(await shell.locator('dialog.workspace-dialog').isHidden(), 'adding a tab must not show a URL prompt');
  const addressBar = shell.locator('.address-form input');
  await waitFor(async () => await addressBar.inputValue() === '', 'blank tab leaves the address field ready');
  const typedUrl = 'http://127.0.0.1:4317/parent?typed-navigation=1';
  await addressBar.fill(typedUrl);
  await addressBar.press('Enter');
  const accountBrowser = accountBrowsers.get(a.id);
  const typedPage = await waitFor(() => accountBrowser.contexts().flatMap(context => context.pages()).find(page => page.url() === typedUrl && !page.__typedProbeUsed), 'typed URL native target');
  typedPage.__typedProbeUsed = true;
  await waitFor(() => typedPage.evaluate(() => document.querySelector('[data-testid="page-status"]')?.dataset.state === 'ready'), 'typed page body rendered');
  assert.equal(await typedPage.getByTestId('page-status').textContent(), 'ready');
  const typedState = await waitFor(async () => {
    const state = await snapshot();
    const tab = state.tabs.find(item => item.id === blankCreated.tab.id);
    return tab?.loadState === 'ready' && tab.title === '合成父站' ? { state, tab } : null;
  }, 'native tab title and load state');
  assert.equal(typedState.tab.displayUrl, 'http://127.0.0.1:4317');
  assert.equal(await typedPage.locator('h1').textContent(), '合成父站：不是 Muse 登录');
  await waitFor(async () => {
    const slot = await shell.locator('.native-slot').boundingBox();
    const viewport = await typedPage.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const body = await typedPage.locator('body').boundingBox();
    return slot && body && body.height > 0 && Math.abs(slot.width - viewport.width) <= 1 && Math.abs(slot.height - viewport.height) <= 1;
  }, 'typed native page content has visible viewport bounds');
  assert(await shell.locator('.error-banner').isHidden());
  await act({ type: 'closeTab', accountId: a.id, tabId: blankCreated.tab.id });
  await waitFor(async () => !(await snapshot()).tabs.some(tab => tab.id === blankCreated.tab.id), 'typed navigation tab closes');
  passed('plus creates a prompt-free blank tab; typing a URL renders page content in the reserved native viewport');
  const denied = await same.page.evaluate(async () => {
    if (!window.__TAURI_INTERNALS__) return 'bridge-unavailable';
    try { await window.__TAURI_INTERNALS__.invoke('workspace_snapshot'); return 'unexpected-success'; }
    catch { return 'denied'; }
  });
  assert.notEqual(denied, 'unexpected-success');
  passed(`remote management access: ${denied}`);
  const marker = await same.page.evaluate(() => { window.__nativeProbeRetained = crypto.randomUUID(); return window.__nativeProbeRetained; });
  const beforePopup = await snapshot();
  await shell.locator(`.sidebar [data-action="select-account"][data-id="${b.id}"]`).click();
  await shell.waitForFunction(id => document.querySelector(`.sidebar [data-action="select-account"][data-id="${id}"]`)?.getAttribute('aria-current') === 'page', b.id);
  const accountEndpoint = async account => {
    const contents = await fs.readFile(path.join(dataRoot, 'profiles', account.id, 'EBWebView', 'DevToolsActivePort'), 'utf8');
    return `http://127.0.0.1:${Number(contents.split('\n')[0])}`;
  };
  const childConnections = [];
  const click = (page, id) => page.getByTestId(id).evaluate(button => button.click());
  const freshPage = async (account, matches) => {
    const endpoint = await accountEndpoint(account);
    await waitFor(async () => (await (await fetch(`${endpoint}/json/list`)).json()).some(target => target.type === 'page' && matches(target.url)), 'native child target');
    const connection = await chromium.connectOverCDP(endpoint);
    childConnections.push(connection);
    return waitFor(() => connection.contexts().flatMap(context => context.pages()).find(page => matches(page.url())), 'native child page');
  };
  const gone = async child => {
    await waitFor(async () => !(await snapshot()).tabs.some(tab => tab.id === child.tab.id), 'child registry cleanup');
    const endpoint = await accountEndpoint(child.account);
    await waitFor(async () => !(await (await fetch(`${endpoint}/json/list`)).json()).some(target => target.url === child.page.url()), 'native child target cleanup');
  };
  const open = async parent => {
    const old = await parent.page.getByTestId('popup-record').count();
    await click(parent.page, 'open-popup');
    await waitFor(async () => await parent.page.getByTestId('popup-record').count() === old + 1, 'real WindowProxy record');
    const row = parent.page.getByTestId('popup-record').nth(old);
    const request = await row.getAttribute('data-request-id');
    const page = await freshPage(parent.account, value => value.includes(`request=${request}`));
    await waitFor(() => page.evaluate(() => document.querySelector('[data-testid="page-status"]')?.dataset.state === 'ready'), 'child fixture ready');
    assert(await page.evaluate(() => Boolean(window.opener)));
    const tab = (await snapshot()).tabs.find(tab => tab.openerTabId === parent.tab.id && tab.accountId === parent.account.id);
    assert(tab, 'child belongs to real source account/tab');
    assert.equal(tab.purpose, 'normal', 'generic popup is not guessed to be authentication');
    return { account: parent.account, tab, page, row };
  };
  const complete = async (child, parent) => {
    await click(child.page, 'complete-auth');
    await waitFor(async () => await child.row.getAttribute('data-state') === 'closed-after-result', 'matched callback then native close');
    assert.equal(await child.row.getAttribute('data-source'), 'matched');
    assert.equal(await child.row.getAttribute('data-origin'), 'http://127.0.0.1:4318');
    await gone(child);
    const state = await snapshot();
    assert.equal(state.runtimes.find(runtime => runtime.accountId === parent.account.id).activeTabId, parent.tab.id);
    for (const runtime of state.runtimes) assert.equal(runtime.sessionStatus, 'unknown');
  };
  const parentA = { ...same, account: a };
  const parentB = { ...second, account: b };
  const child = await open(parentA);
  const opened = await snapshot();
  assert.equal(opened.activeAccountId, b.id, 'background A request must not switch active B');
  assert.equal(opened.tabs.length, beforePopup.tabs.length + 1);
  assert.equal(opened.gateStatus, beforePopup.gateStatus);
  assert.equal(await child.page.getByTestId('cookie-value').textContent(), 'A');
  assert.equal(await child.page.getByTestId('local-value').textContent(), 'missing', 'cross-origin storage is not copied');
  assert.notEqual(await same.page.getByTestId('connection-status').getAttribute('data-state'), 'connected-synthetic');
  const childAccess = await child.page.evaluate(async () => {
    try { await window.__TAURI_INTERNALS__.invoke('workspace_snapshot'); return 'allowed'; } catch { return 'denied'; }
  });
  assert.equal(childAccess, 'denied');
  await complete(child, parentA);
  assert.equal((await snapshot()).activeAccountId, b.id);
  passed('background A true child preserves opener/profile, rejects remote management, and callbacks/self-close without switching B or fabricating login');
  const bChild = await open(parentB);
  assert.equal(await bChild.page.getByTestId('cookie-value').textContent(), 'B');
  await complete(bChild, parentB);
  passed('B authorization child reuses only B profile');
  const outer = await open(parentA);
  const inner = await open(outer);
  await complete(inner, outer);
  assert.equal(await outer.row.getAttribute('data-result'), 'pending');
  await complete(outer, parentA);
  passed('nested native child callback is delivered only to its immediate opener');
  const cancelled = await open(parentA);
  await click(cancelled.page, 'close-self');
  await waitFor(async () => await cancelled.row.getAttribute('data-state') === 'closed-without-result', 'cancel is not connection success');
  await gone(cancelled);
  assert.equal(await same.page.getByTestId('connection-status').getAttribute('data-state'), 'pending');
  passed('native cancellation cleans child and never produces synthetic connection success');
  await same.page.evaluate(() => { window.__blankProbe = window.open('about:blank', '_blank'); });
  const blankTab = await waitFor(async () => (await snapshot()).tabs.find(tab => tab.openerTabId === same.tab.id), 'about:blank tab');
  await same.page.evaluate(() => { window.__blankProbe.location = 'http://127.0.0.1:4318/popup'; });
  const blankPage = await freshPage(a, value => value === 'http://127.0.0.1:4318/popup');
  assert(await blankPage.evaluate(() => Boolean(window.opener)));
  await click(blankPage, 'close-self');
  await gone({ tab: blankTab, page: blankPage, account: a });
  assert(await same.page.evaluate(() => window.__blankProbe.closed));
  passed('about:blank true WindowProxy supports subsequent opener navigation and native close');
  const articleUrl = 'http://127.0.0.1:4317/parent?article=synthetic';
  await same.page.evaluate(value => { window.__articleProbe = window.open(value, '_blank'); }, articleUrl);
  const articleTab = await waitFor(async () => (await snapshot()).tabs.find(tab => tab.openerTabId === same.tab.id), 'ordinary article tab');
  const articlePage = await freshPage(a, value => value === articleUrl);
  await waitFor(() => articlePage.evaluate(() => document.querySelector('[data-testid="page-status"]')?.dataset.state === 'ready'), 'article fixture ready');
  assert.equal(articleTab.accountId, a.id);
  assert.equal(articleTab.purpose, 'normal');
  assert.equal(await articlePage.getByTestId('local-value').textContent(), 'A');
  await act({ type: 'closeTab', accountId: a.id, tabId: articleTab.id });
  await gone({ tab: articleTab, page: articlePage, account: a });
  passed('ordinary article window stays a normal source-account tab and shell close destroys it');
  const beforeDenied = await snapshot();
  const diagnosticBaseline = Math.max(0, ...beforeDenied.diagnostics.map(entry => entry.id));
  await same.page.evaluate(() => { window.open('ftp://127.0.0.1/synthetic-denied', '_blank'); });
  const deniedState = await waitFor(async () => {
    const state = await snapshot();
    return state.diagnostics.some(entry => entry.id > diagnosticBaseline && entry.code === 'new_window_blocked' && entry.accountId === a.id) && state;
  }, 'unsafe-scheme source diagnostic');
  assert.equal(deniedState.tabs.length, beforeDenied.tabs.length);
  assert.equal(deniedState.activeAccountId, b.id);
  assert.equal(deniedState.gateStatus, beforeDenied.gateStatus);
  assert(await shell.locator('.account-notice').isHidden(), 'B does not display A rejection history');
  passed('unsupported-scheme request is denied without tab creation or changing B/login state');
  await shell.locator(`.sidebar [data-action="select-account"][data-id="${a.id}"]`).click();
  await shell.locator('.account-notice').waitFor({ state: 'visible' });
  assert.match(await shell.locator('.account-notice').textContent(), /M0 合成 A/);
  await shell.locator('.app-dock [data-action="console"]').click();
  await shell.locator('#workspace-console').waitFor({ state: 'visible' });
  await waitFor(() => shell.evaluate(() => {
    const slot = document.querySelector('.native-slot').getBoundingClientRect();
    const notice = document.querySelector('.account-notice').getBoundingClientRect();
    const consolePanel = document.querySelector('#workspace-console').getBoundingClientRect();
    return slot.width > 0 && slot.height > 0 && notice.bottom <= slot.top + 0.01 && slot.bottom <= consolePanel.top + 0.01;
  }), 'notice/console DOM separation');
  await waitFor(async () => {
    const slot = await shell.locator('.native-slot').boundingBox();
    const viewport = await same.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    return slot && Math.abs(slot.width - viewport.width) <= 1 && Math.abs(slot.height - viewport.height) <= 1;
  }, 'actual native viewport follows reserved slot');
  assert(await shell.locator('.error-banner').isHidden());
  assert.equal(await same.page.evaluate(() => window.__nativeProbeRetained), marker, 'popup/console must not reload source');
  await shell.locator('.app-dock [data-action="console"]').click();
  passed('popup lifecycle and console retain original page and native viewport layout');
  const orphan = await open(parentA);
  await click(orphan.page, 'close-opener');
  await waitFor(async () => !(await snapshot()).tabs.some(tab => tab.id === same.tab.id), 'source closes first');
  assert(await orphan.page.evaluate(() => !window.opener || window.opener.closed));
  await click(orphan.page, 'close-self');
  await gone(orphan);
  assert(!(await snapshot()).tabs.some(tab => tab.id === same.tab.id), 'closing orphan must not resurrect source');
  assert.equal(await second.page.getByTestId('local-value').textContent(), 'B');
  passed('source-first native close and orphan cleanup do not revive source or affect B');
  for (const connection of childConnections) await connection.close();
  await act({ type: 'closeTab', accountId: a.id, tabId: first.tab.id });
  const state = await snapshot();
  // First activation may have created an initial Muse tab: close it, too.
  for (const tab of state.tabs.filter(tab => tab.accountId === a.id)) await act({ type: 'closeTab', accountId: a.id, tabId: tab.id });
  await act({ type: 'activateAccount', accountId: b.id });
  await act({ type: 'activateAccount', accountId: a.id });
  assert.equal((await snapshot()).tabs.filter(tab => tab.accountId === a.id).length, 0);
  passed('closing the last native tab does not delete account or revive tabs');
  const c = (await act({ type: 'createAccount', accountIdentifier: 'native-3', name: 'M0 合成 C', note: '生命周期测试' })).accounts.at(-1);
  const guarded = await newTab(c);
  await act({ type: 'activateAccount', accountId: b.id });
  const sleepAction = { type: 'sleepAccount', accountId: c.id, automatic: false };
  const sleepError = () => shell.evaluate(async action => {
    try { await window.__TAURI_INTERNALS__.invoke('workspace_action', { action }); return null; }
    catch (error) { return error.code; }
  }, sleepAction);
  assert.equal(await sleepError(), 'sleep_activity_unknown', 'unrecognized local page must not be destroyed');
  assert((await snapshot()).tabs.some(tab => tab.id === guarded.tab.id));
  const activityRoute = 'https://muse.ai/thread/e16-activity';
  await guarded.page.route('**/*', route => route.request().url() === activityRoute
    ? route.fulfill({ contentType: 'text/html', body: '<title>Synthetic activity</title><form><textarea>synthetic draft</textarea><button type="button" data-testid="composer-send-button" disabled>Send</button></form>' })
    : route.abort());
  await guarded.page.goto(activityRoute);
  await waitFor(async () => (await snapshot()).tabs.some(tab => tab.id === guarded.tab.id
    && tab.displayUrl === 'https://muse.ai' && tab.loadState === 'ready'), 'synthetic background composer ready');
  assert.equal(await sleepError(), 'sleep_page_active');
  await guarded.page.evaluate(() => {
    document.querySelector('textarea').value = '';
    const marker = document.createElement('span');
    marker.dataset.testid = 'composer-attachment';
    document.querySelector('form').append(marker);
  });
  assert.equal(await sleepError(), 'sleep_page_active');
  await guarded.page.evaluate(() => document.querySelector('[data-testid="composer-attachment"]').remove());
  await act({ type: 'setKeepAwake', accountId: c.id, enabled: true });
  assert.equal(await sleepError(), 'account_protected');
  await act({ type: 'setKeepAwake', accountId: c.id, enabled: false });
  assert((await snapshot()).tabs.some(tab => tab.id === guarded.tab.id));
  passed('unknown pages, drafts, attachments and manual pins block native sleep without touching B');
  const asleep = await act({ type: 'sleepAccount', accountId: c.id, automatic: false });
  assert.equal(asleep.runtimes.find(runtime => runtime.accountId === c.id).lifecycle, 'sleeping');
  assert(!asleep.tabs.some(tab => tab.id === guarded.tab.id));
  assert((await fs.stat(path.join(dataRoot, 'profiles', c.id))).isDirectory());
  await accountBrowsers.get(c.id).close();
  accountBrowsers.delete(c.id);
  const awake = await act({ type: 'createTab', accountId: c.id, url: 'about:blank' });
  assert.equal(awake.runtimes.find(runtime => runtime.accountId === c.id).lifecycle, 'active');
  await act({ type: 'closeAllTabs', accountId: c.id });
  assert.equal((await snapshot()).tabs.filter(tab => tab.accountId === c.id).length, 0);
  assert((await fs.stat(path.join(dataRoot, 'profiles', c.id))).isDirectory());
  let deleted = false;
  for (let attempt = 0; attempt < 5 && !deleted; attempt++) {
    try {
      const deletedState = await act({ type: 'deleteAccount', accountId: c.id });
      deleted = !deletedState.accounts.some(account => account.id === c.id);
    } catch {
      const stillRegistered = (await snapshot()).accounts.some(account => account.id === c.id);
      assert(stillRegistered, 'failed deletion must retain the account record');
      assert((await fs.stat(path.join(dataRoot, 'profiles', c.id))).isDirectory());
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  assert(deleted, 'retry after profile handle release should remove the synthetic account');
  const deletedSnapshot = await snapshot();
  if (deletedSnapshot.diagnostics.some(entry => entry.code === 'profile_cleanup_pending')) {
    await act({ type: 'retryProfileCleanup' });
  }
  assert(!(await snapshot()).accounts.some(account => account.id === c.id));
  assert(!(await fs.readdir(dataRoot)).some(name => name.startsWith(`pending-profile-delete-${c.id}-`)));
  assert((await snapshot()).accounts.some(account => account.id === b.id));
  passed('manual sleep/wake, close-all retention, cleanup retry, and UUID-scoped deletion preserve unrelated B');
  const probeTab = second;
  await act({ type: 'activateTab', accountId: b.id, tabId: probeTab.tab.id });
  const identifier = 'agent-b@example.test';
  await act({ type: 'updateAccount', accountId: b.id, accountIdentifier: identifier, name: b.name, note: b.note });
  const source = 'https://muse.ai';
  const chunk = '/_next/static/chunks/subscription-fixture.js';
  const actionId = 'fedcba9876543210fedcba9876543210';
  const name = '原生合成昵称';
  let signedIn = true;
  let quotaReads = 0;
  const png = Buffer.from(await probeTab.page.evaluate(() => document.createElement('canvas').toDataURL('image/png').split(',')[1]), 'base64');
  // All page requests in this test are fulfilled locally or rejected. No Muse traffic or login.
  await probeTab.page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== source) return route.abort();
    if (url.pathname === '/api/session') return route.fulfill(signedIn
      ? { json: { status: 'assigned', vm_state: 'RUNNING', viewer: { name: 'Not the agent' } } }
      : { status: 401, body: '' });
    if (url.pathname === '/fixture.png') return route.fulfill({ contentType: 'image/png', body: png });
    if (url.pathname === chunk) return route.fulfill({ contentType: 'application/javascript', body: `/* createServerReference("${actionId}",a,void 0,b,"fetchSubscriptionAction") */` });
    if (url.pathname === '/thread/group-synthetic') return route.fulfill({ contentType: 'text/html', body: '<title>Synthetic group receiver</title><form><textarea></textarea><button type="button" disabled data-testid="composer-send-button">Send</button></form><script>window.syntheticSends=0;document.querySelector("textarea").addEventListener("input",()=>{document.querySelector("button").disabled=false});document.querySelector("button").addEventListener("click",()=>{++window.syntheticSends;document.querySelector("textarea").value=""});</script>' });
    if (url.pathname === '/' && request.method() === 'GET') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<meta charset="utf-8"><title>Synthetic profile</title><main data-hatch-boot-surface><header><button aria-label="${name}（你的 Muse）"><img alt="智能体虚拟形象" src="/fixture.png"></button></header><button data-testid="hatch-dock-more" aria-label="更多">更多</button><div role="menu" hidden><button role="menuitem"><span>设置</span></button></div><div role="dialog" hidden><nav><button type="button" data-nav="general">通用</button></nav><section data-section="usage" hidden><h2>使用情况</h2><div role="progressbar" aria-valuenow="63"></div><p>已使用 63%</p></section><button aria-label="关闭">×</button></div></main><script>window.syntheticPanel={opens:0,closes:0};(function(){var menu=document.querySelector('[role="menu"]');var dialog=document.querySelector('[role="dialog"]');var section=document.querySelector('[data-section="usage"]');document.querySelector('[data-testid="hatch-dock-more"]').addEventListener('click',function(){menu.hidden=false});document.querySelector('[role="menuitem"]').addEventListener('click',function(){menu.hidden=true;dialog.hidden=false;window.syntheticPanel.opens+=1});document.querySelector('[data-nav="general"]').addEventListener('click',function(){section.hidden=false});document.querySelector('[aria-label="关闭"]').addEventListener('click',function(){dialog.hidden=true;window.syntheticPanel.closes+=1})})();</script><script src="${chunk}"></script>` });
    if (url.pathname === '/' && request.headers()['next-action'] === actionId) {
      ++quotaReads;
      return route.fulfill({ contentType: 'text/x-component', body: '1:{"usage":{"percentUsed":63}}' });
    }
    return route.abort();
  });
  await probeTab.page.goto(source);
  await waitFor(async () => (await snapshot()).tabs.find(tab => tab.id === probeTab.tab.id)?.displayUrl === source, 'synthetic Muse tab registered');
  const rowA = shell.locator(`.account-row[data-id="${a.id}"]`);
  const rowB = shell.locator(`.account-row[data-id="${b.id}"]`);
  const probeFromMenu = async () => {
    shell.once('dialog', dialog => dialog.message().startsWith('探测账号') ? dialog.accept() : dialog.dismiss());
    await shell.locator(`.account-menu-trigger[data-id="${b.id}"]`).click();
    await shell.getByRole('menuitem', { name: '探测账号' }).click();
  };
  const savedAccounts = async () => JSON.parse(await fs.readFile(path.join(dataRoot, 'accounts.json'), 'utf8')).accounts;
  const untouchedA = (await savedAccounts()).find(entry => entry.id === a.id);
  assert.equal(untouchedA.name, a.name);
  await probeFromMenu();
  await waitFor(async () => (await rowB.locator('.account-probe-summary').textContent()) === '37%', 'known native balance shown without a label');
  await waitFor(async () => (await rowB.locator('.account-name').textContent()) === name, 'agent name replaces B display name');
  assert((await rowB.textContent()).includes(identifier));
  await waitFor(() => rowB.evaluate(row => row.querySelector('img')?.naturalWidth === 40), 'native PNG thumbnail decoded');
  assert.doesNotMatch(await rowA.textContent(), /37%|原生合成昵称/);
  assert.equal(quotaReads, 0, 'the settings panel is the primary quota source');
  assert.deepEqual(await probeTab.page.evaluate(() => window.syntheticPanel), { opens: 1, closes: 1 });
  assert.equal(await probeTab.page.evaluate(() => document.querySelector('[role="dialog"]').hidden), true);
  const stored = (await savedAccounts()).find(entry => entry.id === b.id);
  assert.equal(stored.name, name);
  assert.equal(stored.note, b.note);
  assert.equal(stored.accountIdentifier, identifier);
  assert.equal(stored.avatarDataUrl, await rowB.locator('img').getAttribute('src'));
  assert.deepEqual((await savedAccounts()).find(entry => entry.id === a.id), untouchedA);
  assert(!(await rowB.textContent()).includes(b.note));
  const probed = (await snapshot()).runtimes.find(r => r.accountId === b.id);
  assert.equal(probed.sessionStatus, 'confirmed');
  assert.equal(probed.profileStatus, 'available');
  assert(probed.profileMessage.includes('名称和头像'));
  passed('owner-labelled page control updates B on disk with a decoded thumbnail and leaves A and B metadata intact');
  const syntheticGroupId = await shell.evaluate(() => crypto.randomUUID());
  await invoke('group_save', { group: { id: syntheticGroupId, name: 'Native synthetic delivery', sharedContext: 'Synthetic local context', members: [{ accountId: b.id, role: 'Synthetic receiver' }], createdAt: 0, updatedAt: 0 } });
  const message = 'Synthetic explicit delivery';
  const [groupPreview] = await invoke('group_prepare_messages', { groupId: syntheticGroupId, message, recipients: [b.id] });
  await probeTab.page.goto(`${source}/thread/group-synthetic`);
  const receiverReady = () => waitFor(async () => (await snapshot()).tabs.some(tab => tab.id === probeTab.tab.id && tab.loadState === 'ready'), 'synthetic group receiver ready');
  await receiverReady();
  const prepareDelivery = () => invoke('group_delivery_prepare', { groupId: syntheticGroupId, accountId: b.id, message, expectedPrompt: groupPreview.prompt });
  const sendError = (deliveryId, confirmed = true) => shell.evaluate(async args => {
    try { await window.__TAURI_INTERNALS__.invoke('group_delivery_send', args); return null; }
    catch (error) { return error.code; }
  }, { deliveryId, confirmed });
  const pendingDelivery = await prepareDelivery();
  assert.equal(pendingDelivery.accountId, b.id);
  assert.equal(pendingDelivery.tabId, probeTab.tab.id);
  assert.equal(pendingDelivery.prompt, groupPreview.prompt);
  assert.equal(await sendError(pendingDelivery.id, false), 'group_delivery_stale');
  assert.equal(await probeTab.page.evaluate(() => window.syntheticSends), 0);
  assert.equal((await invoke('group_delivery_send', { deliveryId: pendingDelivery.id, confirmed: true })).status, 'dispatched');
  assert.equal(await probeTab.page.evaluate(() => window.syntheticSends), 1);
  assert.equal(await sendError(pendingDelivery.id), 'group_delivery_stale');
  const beforeReload = await prepareDelivery();
  await probeTab.page.reload();
  await receiverReady();
  assert.equal(await sendError(beforeReload.id), 'group_delivery_stale');
  assert.equal(await probeTab.page.evaluate(() => window.syntheticSends), 0);
  const beforeDraft = await prepareDelivery();
  await probeTab.page.locator('textarea').fill('Synthetic unsaved user draft');
  assert.equal((await invoke('group_delivery_send', { deliveryId: beforeDraft.id, confirmed: true })).status, 'blocked');
  assert.equal(await probeTab.page.locator('textarea').inputValue(), 'Synthetic unsaved user draft');
  assert.equal(await probeTab.page.evaluate(() => window.syntheticSends), 0);
  assert.equal((await snapshot()).accounts.find(account => account.id === a.id).name, a.name);
  const deliveryLedger = JSON.parse(await fs.readFile(path.join(dataRoot, 'collaboration-attempts.json'), 'utf8'));
  assert.equal(deliveryLedger.attempts.length, 2);
  assert(!JSON.stringify(deliveryLedger).includes(message));
  passed('native explicit group delivery clicks only B once; cancel/replay/reload/draft fail closed and attempt log excludes prompt');
  await probeTab.page.goto(source);
  await receiverReady();
  signedIn = false;
  await probeFromMenu();
  await waitFor(async () => (await snapshot()).runtimes.find(item => item.accountId === b.id)?.sessionStatus === 'reauthRequired', 'synthetic 401 applied');
  await waitFor(async () => (await rowB.locator('.account-probe-summary').count()) === 0, '401 hides unavailable balance');
  assert.doesNotMatch(await rowB.textContent(), /37%/);
  assert.equal(await rowB.locator('.account-name').textContent(), name);
  assert.equal(await rowB.locator('img').getAttribute('src'), stored.avatarDataUrl);
  assert.deepEqual((await savedAccounts()).find(entry => entry.id === b.id), stored);
  assert.deepEqual((await savedAccounts()).find(entry => entry.id === a.id), untouchedA);
  passed('401 clears stale quota and authentication status but retains saved account details');
  console.log(JSON.stringify({ results, inlineLogin: 'pending-real-user-verification', connectorNewWindows: 'native-synthetic-verified', realMuseAuthentication: 'not-tested', realConnector: 'not-tested' }, null, 2));
  for (const accountBrowser of accountBrowsers.values()) await accountBrowser.close();
  await browser.close();
})().catch(error => { console.error(error.stack); process.exit(1); });
