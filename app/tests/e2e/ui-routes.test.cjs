// Built shell and real route markup; native IPC is mocked and off-origin requests are blocked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const config = require('../../src-tauri/tauri.conf.json');

async function shell(browser, mode, hasAccount = true) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: mode, reducedMotion: 'reduce' });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://tauri.localhost' || !/^\/(?:assets\/[\w.-]+)?$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: path.join(__dirname, '../../dist', url.pathname === '/' ? 'index.html' : url.pathname.slice(1)), headers: { 'content-security-policy': config.app.security.csp } });
  });
  await page.addInitScript(account => {
    const id = '20000000-0000-4000-8000-000000000001';
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async (command, args) => {
      if (command === 'workspace_snapshot') return { revision: 1, accounts: account ? [{ id, name: '测试账号', note: '', lastUsedAt: 0 }] : [], tabs: [], runtimes: [], diagnostics: [], activeAccountId: null, gateStatus: 'synthetic', settings: { theme: 'system', closeBehavior: 'exit', autoSleepMinutes: 15, uiZoomPercent: 100, webZoomPercent: 100, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } } };
      if (command === 'workspace_action') {
        if (args.action.type !== 'activateAccount' || args.action.accountId !== id) throw new Error('Unexpected workspace action');
        return { ...await window.__TAURI_INTERNALS__.invoke('workspace_snapshot'), revision: 2, activeAccountId: id };
      }
      if (command === 'workspace_layout_begin') return 0;
      if (command === 'account_organization_snapshot') return { version: 1, entries: [] };
      if (command === 'workdata_device_summary') return { deviceId: id, pairingCode: 'fixture', peers: [{ deviceId: '20000000-0000-4000-8000-000000000002', fingerprint: 'fixture' }] };
      if (command === 'workdata_revoke' || command.startsWith('creative_generate')) throw new Error('Unexpected write');
    } };
  }, hasAccount);
  await page.goto('http://tauri.localhost');
  await expect(page.locator('.home-command-actions [data-action=add-account]')).toBeEnabled();
  return page;
}

async function route(page, action) {
  const creative = ['creative-image', 'creative-video', 'video-canvas', 'creative-library'].includes(action);
  await page.locator(`.sidebar [data-action="${creative ? 'open-creative-hub' : 'open-tools-hub'}"]`).click();
  await page.locator(`.hub-tabs-bar [data-action="${action}"]`).click();
}

const color = (locator, property) => locator.evaluate((el, prop) => getComputedStyle(el)[prop], property);
function contrast(a, b) {
  const luminance = rgb => rgb.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
  const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (hi + .05) / (lo + .05);
}

test('production shell theme and controls', { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  await t.test('enabled navigation text contrasts with the top bar', async () => {
    const page = await shell(browser, 'light');
    try {
      const ratio = contrast(await color(page.locator('.top-actions [data-action=dashboard]'), 'color'), await color(page.locator('.topbar'), 'backgroundColor'));
      assert.ok(ratio >= 4.5, `navigation contrast ${ratio.toFixed(2)}:1`);
    } finally { await page.close(); }
  });
  await t.test('narrow library search and form fit the real page scrollport', async () => {
    const page = await shell(browser, 'light');
    try {
      await route(page, 'creative-library');
      await page.setViewportSize({ width: 390, height: 844 });
      const widths = await page.locator('.page-view').evaluate(el => ({ viewport: el.clientWidth, content: el.scrollWidth, searchRight: el.querySelector('[data-library-search]').getBoundingClientRect().right, pageRight: el.getBoundingClientRect().left + el.clientWidth }));
      assert.ok(widths.content <= widths.viewport + 1 && widths.searchRight <= widths.pageRight + 1, JSON.stringify(widths));
    } finally { await page.close(); }
  });
  await t.test('account dialog fields use the dark palette and retain keyboard focus', async () => {
    const page = await shell(browser, 'dark');
    try {
      await page.locator('.home-command-actions [data-action=add-account]').click();
      const dialog = page.locator('.workspace-dialog:modal');
      await expect(dialog.locator('#dialog-account')).toBeFocused();
      for (const field of ['#dialog-account', '#dialog-input', '#dialog-note']) {
        await expect(dialog.locator(field)).toHaveCSS('background-color', 'rgb(21, 26, 36)');
        await expect(dialog.locator(field)).toHaveCSS('color', 'rgb(226, 232, 245)');
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    } finally { await page.close(); }
  });
  await t.test('cancel on the real migration dialog remains readable on hover', async () => {
    const page = await shell(browser, 'dark');
    try {
      await route(page, 'device-transfer');
      await page.locator('#workdata-device-pass').fill('ui-fixture-only');
      await page.locator('[data-workdata-unlock] button').click();
      await page.locator('[data-workdata-revoke]').click();
      const cancel = page.locator('.device-transfer-confirm:modal [value=cancel]');
      await expect(cancel).toBeFocused();
      await cancel.hover();
      const ratio = contrast(await color(cancel, 'color'), await color(cancel, 'backgroundColor'));
      assert.ok(ratio >= 4.5, `cancel hover contrast ${ratio.toFixed(2)}:1`);
      await cancel.click();
      await expect(page.locator('.device-transfer-confirm')).toHaveCount(0);
    } finally { await page.close(); }
  });
  await t.test('device transfer relocks and remounts after visiting an account', async () => {
    const page = await shell(browser, 'light');
    try {
      await route(page, 'device-transfer');
      await page.locator('#workdata-device-pass').fill('ui-fixture-only');
      await page.locator('[data-workdata-unlock] button').click();
      await expect(page.locator('[data-workdata-revoke]')).toBeVisible();
      await page.locator('.account-row[data-action=select-account]').click();
      await expect(page.locator('.page-view')).toBeHidden();
      await route(page, 'device-transfer');
      await expect(page.locator('#workdata-device-pass')).toBeVisible();
      await expect(page.locator('#workdata-device-pass')).toHaveValue('');
      await expect(page.locator('[data-workdata-revoke]')).toHaveCount(0);
    } finally { await page.close(); }
  });
  await t.test('account rows stay on one line and compact navigation keeps only icons', async () => {
    const page = await shell(browser, 'light');
    try {
      const long = 'very-long-account-0123456789012345678901234567890123456789@example.test';
      await page.addInitScript(({ id, long }) => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        window.__TAURI_INTERNALS__.invoke = async (command, args) => {
          const snapshot = await invoke(command, args);
          if (command !== 'workspace_snapshot' || !snapshot.accounts.length) return snapshot;
          return { ...snapshot, accounts: [{ id, name: '合成名称', accountIdentifier: long, note: '', lastUsedAt: 0 }],
            runtimes: [{ accountId: id, lifecycle: 'background', sessionStatus: 'unknown', workspaceStatus: 'unknown', vmState: 'UNKNOWN', activeTabId: null, protectionReasons: [], quota: { state: 'available', remainingPercent: 37, checkedAt: Date.now(), safeMessage: null }, profileStatus: 'unavailable' }] };
        };
      }, { id: '20000000-0000-4000-8000-000000000001', long });
      await page.reload();
      await expect(page.locator('.account-identifier')).toHaveText(long);
      const line = await page.locator('.account-identifier').evaluate(el => {
        const style = getComputedStyle(el);
        return { whiteSpace: style.whiteSpace, overflow: style.overflow, textOverflow: style.textOverflow, height: el.getBoundingClientRect().height, lineHeight: style.lineHeight === 'normal' ? parseFloat(style.fontSize) * 1.4 : parseFloat(style.lineHeight), width: el.getBoundingClientRect().width, scrollWidth: el.scrollWidth };
      });
      assert.deepEqual({ whiteSpace: line.whiteSpace, overflow: line.overflow, textOverflow: line.textOverflow }, { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
      assert.ok(line.height <= line.lineHeight + 1 && line.scrollWidth > line.width, JSON.stringify(line));
      const second = await page.locator('.account-detail').evaluate(el => ({
        names: [...el.children].map(item => item.className), left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right,
        name: el.querySelector('.account-name').getBoundingClientRect().left, quota: el.querySelector('.account-probe-summary').getBoundingClientRect().left,
      }));
      assert.deepEqual(second.names, ['account-name', 'account-probe-summary']);
      assert.ok(second.name >= second.left && second.quota > second.name && second.right > second.quota);
      await expect(page.locator('.account-probe-summary')).toHaveText('37%');
      await page.locator('.sidebar [data-action="collapse-sidebar"]').click();
      await expect(page.locator('.account-menu-trigger').first()).toBeHidden();
      await expect(page.locator('.account-search')).toBeHidden();
      await expect(page.locator('.account-row .avatar').first()).toBeVisible();
      await expect(page.locator('.sidebar [data-action="collapse-sidebar"]')).toBeVisible();
      await page.locator('.sidebar [data-action="collapse-sidebar"]').click();
      await expect(page.locator('.account-menu-trigger').first()).toBeVisible();
      await expect(page.locator('.account-search')).toBeVisible();
    } finally { await page.close(); }
  });
  await t.test('primary actions, disabled queue and organizer hover use distinct states', async () => {
    const page = await shell(browser, 'light', false);
    try {
      await route(page, 'creative-library');
      await expect(page.locator('[data-library-save]')).toHaveCSS('background-color', 'rgb(59, 91, 219)');
      await route(page, 'local-queue');
      const add = page.locator('[data-queue-add]');
      await expect(add).toBeDisabled();
      assert.ok(parseFloat(await color(add, 'opacity')) < 1);
      await route(page, 'account-organizer');
      const button = page.locator('[data-org-import]');
      const normal = await color(button, 'backgroundColor');
      await button.hover();
      assert.notEqual(await color(button, 'backgroundColor'), normal);
    } finally { await page.close(); }
  });
});
