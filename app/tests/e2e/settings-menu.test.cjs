// Production shell in isolated Edge, with local mock IPC and GitHub responses. No Tauri process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const config = require('../../src-tauri/tauri.conf.json');

const shell = 'http://tauri.localhost';
const latest = 'https://api.github.com/repos/jiajiayaofacai/Muse-multiple/releases/latest';
test('settings update and proxy form, and account-scoped dropdown', async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
  const errors = [];
  page.on('dialog', dialog => dialog.message().startsWith('探测账号') ? dialog.accept() : dialog.dismiss());
  page.on('pageerror', error => errors.push(error.message));
  let requests = 0;
  let finishCheck;
  const waitForManualCheck = new Promise(resolve => { finishCheck = resolve; });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.href === latest) {
      requests++;
      if (requests === 2) await waitForManualCheck;
      return route.fulfill({ status: requests === 1 ? 404 : 200, headers: { 'access-control-allow-origin': '*' }, ...(requests > 1 ? { json: { tag_name: 'v999.0.0', draft: false, prerelease: false } } : {}) });
    }
    if (url.origin !== shell || !/^\/(?:assets\/[\w.-]+)?$/.test(url.pathname)) return route.abort();
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    return route.fulfill({ path: path.join(__dirname, '../../dist', name), headers: { 'content-security-policy': config.app.security.csp } });
  });
  await page.addInitScript(() => {
    const snapshot = { revision: 1, accounts: ['A', 'B'].map(id => ({ id, name: id, note: '', lastUsedAt: 0 })), tabs: [{ id: 'tab-a', accountId: 'A', openerTabId: null, purpose: 'normal', title: 'Muse', displayUrl: 'https://muse.ai', loadState: 'ready', canGoBack: false, canGoForward: false }], runtimes: [{ accountId: 'A', lifecycle: 'background', sessionStatus: 'unknown', activeTabId: 'tab-a', protectionReasons: [] }, { accountId: 'B', lifecycle: 'sleeping', sessionStatus: 'unknown', activeTabId: null, protectionReasons: [] }], diagnostics: [], activeAccountId: null, gateStatus: 'synthetic', settings: { closeBehavior: 'exit', theme: 'light', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } } };
    window.isTauri = true;
    window.testActions = [];
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === 'workspace_snapshot') return structuredClone(snapshot);
        if (command === 'workspace_layout_begin') return 0;
        if (command === 'workspace_action') {
          window.testActions.push(args.action);
          if (args.action.type === 'updateSettings') snapshot.settings = args.action.settings;
          if (args.action.type === 'checkAccountSession') {
            Object.assign(snapshot.runtimes.find(item => item.accountId === args.action.accountId), {
              sessionStatus: 'confirmed', sessionCheckedAt: Date.now(),
              museProfile: { displayName: '测试昵称', avatarDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=' },
              quota: { state: 'available', remainingPercent: 37, checkedAt: Date.now(), safeMessage: null },
            });
            const { museProfile } = snapshot.runtimes.find(item => item.accountId === args.action.accountId);
            Object.assign(snapshot.accounts.find(item => item.id === args.action.accountId), { name: '本地名称', accountIdentifier: 'legacy-qq-fixture-012345678901234567890@qq.com', avatarDataUrl: museProfile.avatarDataUrl });
          }
          ++snapshot.revision;
          return structuredClone(snapshot);
        }
      },
    };
  });
  await page.goto(shell);
  await expect(page.locator('.account-row .account-probe-summary')).toHaveCount(0);
  await expect(page.locator('#account-list')).not.toContainText(/账号[：:]|名称[：:]|额度[：:]|尚未查询|查询中|已过期|未知|未填写/);
  await expect(page.locator('.recent-card').first()).not.toContainText(/登录状态|认证进行中|需要重新认证/);
  await page.locator('.recent-card').first().click();
  const activeAccountRow = page.locator('.account-row[aria-current="page"]');
  await expect(activeAccountRow).toContainText('A');
  await expect(activeAccountRow).not.toContainText(/当前|后台|登录状态|认证进行中|需要重新认证/);
  await expect(activeAccountRow).not.toHaveAttribute('title', /当前|后台/);
  const accountMenuButton = page.getByRole('button', { name: 'A 的账号操作' });
  await expect(accountMenuButton.locator('svg circle')).toHaveCount(3);
  await page.locator('.top-actions [data-action="dashboard"]').click();
  await expect(page.locator('.overview-table')).toContainText('登录状态未检查');
  await expect(page.locator('body')).not.toContainText(/参考接口|非官方/);
  const museGear = page.getByRole('button', { name: 'A 的账号操作' });
  await museGear.click();
  const museMenu = page.getByRole('menu', { name: 'A 的账号操作' });
  await museMenu.getByRole('menuitem', { name: '探测账号' }).click();
  const probeAction = (await page.evaluate(() => window.testActions)).find(action => action.type === 'checkAccountSession');
  assert.deepEqual(probeAction, { type: 'checkAccountSession', accountId: 'A', tabId: 'tab-a' });
  const rowA = page.locator('.account-row[data-id="A"]');
  const rowB = page.locator('.account-row[data-id="B"]');
  await expect(rowA.getByText('本地名称', { exact: true })).toBeVisible();
  await expect(rowA.getByText('37%', { exact: false })).toBeVisible();
  await expect(rowA.locator('.account-identifier')).toHaveText('legacy-qq-fixture-012345678901234567890@qq.com');
  await expect(rowA.locator('.account-probe-summary')).toHaveText('37%');
  await expect(rowA).not.toContainText(/账号[：:]|名称[：:]|额度[：:]/);
  const emailLayout = await rowA.locator('.account-identifier').evaluate(node => ({ whiteSpace: getComputedStyle(node).whiteSpace, wrap: getComputedStyle(node).overflowWrap, fits: node.scrollWidth <= node.clientWidth + 1 }));
  assert.deepEqual(emailLayout, { whiteSpace: 'normal', wrap: 'anywhere', fits: true });
  await expect(rowA.locator('img')).toBeVisible();
  await expect(rowA).not.toContainText('测试昵称');
  await expect.poll(() => rowA.locator('img').evaluate(img => img.naturalWidth)).toBe(1);
  await expect(rowB).not.toContainText(/37%|本地名称|测试昵称/);
  await expect(page.locator('.overview-table')).toContainText('余量 37%');
  await expect(page.locator('dialog')).not.toHaveAttribute('open', '');
  const gear = page.getByRole('button', { name: 'B 的账号操作' });
  await gear.click();
  const menu = page.getByRole('menu', { name: 'B 的账号操作' });
  await expect(menu).toBeVisible();
  await expect(page.locator('dialog')).not.toHaveAttribute('open', '');
  assert.equal(await gear.locator('svg').evaluate(node => getComputedStyle(node).width), '14px');
  await page.keyboard.press('Escape');
  await expect(gear).toBeFocused();
  await expect(menu).toBeHidden();
  await gear.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('名称（可选）', { exact: true })).toHaveValue('B');
  const identifier = page.getByLabel('账号（必填）', { exact: true });
  await expect(identifier).toHaveValue('');
  await expect(page.getByLabel('备注（可选）', { exact: true })).toHaveValue('');
  await page.locator('.dialog-form button[type="submit"]').click();
  await expect(page.locator('#dialog-error')).toContainText('账号');
  await expect(identifier).toBeFocused();
  await page.getByRole('button', { name: '取消', exact: true }).last().click();
  await gear.click();
  await menu.getByRole('menuitem', { name: '删除此账号' }).click(); // Auto-dismiss confirmation.
  assert.deepEqual(await page.evaluate(() => window.testActions), [{ type: 'activateAccount', accountId: 'A' }, { type: 'checkAccountSession', accountId: 'A', tabId: 'tab-a' }, { type: 'detectAccountProfile', accountId: 'A', tabId: 'tab-a' }, { type: 'refreshQuota', accountId: 'A', tabId: 'tab-a' }]);
  await gear.click();
  await page.locator('.sidebar [data-action="settings"]').click();
  await expect(menu).toBeHidden();
  const status = page.locator('#update-status');
  await expect(status).toContainText('未找到公开的正式版本');
  assert.equal(requests, 1);
  const host = page.getByRole('textbox', { name: '代理主机或完整地址' });
  const protocol = page.getByRole('combobox', { name: '代理协议' });
  const left = page.locator('.proxy-fields strong');
  const fontSize = locator => locator.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  assert.ok(await fontSize(protocol) <= await fontSize(left));
  await host.fill('https://06h138kvrbmd7fafcf2akmt6hel716ljut6la5ii3s4g79hm6j61iess84.crisp.bringyour.com:7161');
  const check = page.getByRole('button', { name: '立即检查' });
  await check.click();
  await expect(check).toBeDisabled();
  finishCheck();
  await expect(status).toContainText('发现新版本');
  await expect(host).toHaveValue('https://06h138kvrbmd7fafcf2akmt6hel716ljut6la5ii3s4g79hm6j61iess84.crisp.bringyour.com:7161');
  await page.getByRole('checkbox', { name: '启用' }).check();
  const save = page.getByRole('button', { name: '保存设置' });
  await save.click();
  await expect(page.locator('.settings-save-status')).toContainText('已保存');
  const saved = (await page.evaluate(() => window.testActions)).find(action => action.type === 'updateSettings');
  assert.deepEqual(saved.settings.proxy, { enabled: true, scheme: 'https', host: '06h138kvrbmd7fafcf2akmt6hel716ljut6la5ii3s4g79hm6j61iess84.crisp.bringyour.com', port: 7161 });
  assert.deepEqual(errors, []);
});
