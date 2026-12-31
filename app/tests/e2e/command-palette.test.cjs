// Built shell and command palette E2E; native IPC is mocked and off-origin requests are blocked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const config = require('../../src-tauri/tauri.conf.json');

async function openShell(browser, hasAccount = false) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, colorScheme: 'light', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.href === 'https://api.github.com/repos/jiajiayaofacai/Muse-multiple/releases/latest') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tag_name: 'v0.7.0', draft: false, prerelease: false, assets: [] }) });
    }
    if (url.origin !== 'http://tauri.localhost' || !/^\/(?:assets\/[\w.-]+)?$/.test(url.pathname)) return route.abort();
    return route.fulfill({
      path: path.join(__dirname, '../../dist', url.pathname === '/' ? 'index.html' : url.pathname.slice(1)),
      headers: { 'content-security-policy': config.app.security.csp },
    });
  });
  await page.addInitScript(account => {
    const id = '20000000-0000-4000-8000-000000000001';
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async command => {
        if (command === 'workspace_snapshot') {
          return {
            revision: 1,
            accounts: account ? [{ id, name: '合成账号', accountIdentifier: 'demo@example.test', note: '', lastUsedAt: 1 }] : [],
            tabs: [],
            runtimes: [],
            diagnostics: [],
            activeAccountId: null,
            gateStatus: 'synthetic',
            settings: { theme: 'light', closeBehavior: 'exit', autoSleepMinutes: 15, uiZoomPercent: 100, webZoomPercent: 100, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
          };
        }
        if (command === 'workspace_layout_begin') return 0;
        if (command === 'groups_snapshot') return [];
        if (command === 'audit_snapshot') return { available: true, records: [] };
        if (command === 'memory_metrics_snapshot') {
          return { sampledAt: Date.now(), available: true, totalProcessCount: 0, totalPrivateMiB: 0, totalWorkingSetMiB: 0, accounts: [] };
        }
        if (command === 'workspace_action') {
          return { revision: 2, accounts: [], tabs: [], runtimes: [], diagnostics: [], activeAccountId: null, gateStatus: 'synthetic', settings: { theme: 'dark', closeBehavior: 'exit', autoSleepMinutes: 15, uiZoomPercent: 100, webZoomPercent: 100, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } } };
        }
      },
    };
  }, hasAccount);
  await page.goto('http://tauri.localhost');
  await expect(page.locator('.home-command-actions [data-action=add-account]')).toBeEnabled();
  return { page, errors };
}

test('global Ctrl+K command palette', { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());

  await t.test('opens with zero accounts, navigates to dashboard, toggles theme and closes on Escape', async () => {
    const { page, errors } = await openShell(browser, false);
    try {
      await page.keyboard.press('Control+k');
      const palette = page.locator('.command-palette:modal');
      await expect(palette).toBeVisible();
      await expect(palette.locator('.command-palette-input')).toBeFocused();

      await palette.locator('.command-palette-input').fill('仪表盘');
      await page.keyboard.press('Enter');
      await expect(palette).toHaveCount(0);
      await expect(page.locator('.dashboard-page')).toBeVisible();

      await page.keyboard.press('Control+k');
      await expect(palette).toBeVisible();
      await palette.locator('.command-palette-input').fill('深曜');
      await page.keyboard.press('Enter');
      await expect(page.locator('.workspace-shell')).toHaveAttribute('data-theme', 'dark');

      await page.keyboard.press('Control+k');
      await expect(palette).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(palette).toHaveCount(0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
});
