// From app: node tests/e2e/browser-download-probe.cjs <path to debug/muse-multiple.exe>
// Uses a process-scoped debug-only preauthorized folder; does not automate Windows dialogs.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('@playwright/test');

async function wait(label, fn) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(100);
  }
  throw Error(`Timed out: ${label}`);
}

(async () => {
  const bin = path.resolve(process.argv[2] || '');
  assert.equal(process.platform, 'win32');
  assert.equal(path.basename(bin), 'muse-multiple.exe');
  assert.equal(path.basename(path.dirname(bin)), 'debug');
  await fs.access(bin);
  const run = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'browser-download-'));
  const accountId = randomUUID();
  const workspace = path.join(run, 'workspace');
  const webview = path.join(run, 'webview');
  const body = Buffer.from('synthetic download bytes');
  const filename = `fixture-${randomUUID()}.docx`;
  const custom = path.join(run, 'Custom download folder');
  const fixture = http.createServer((req, res) => {
    if (req.url === '/file') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${filename}"` });
      res.end(body);
    } else { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<a href="/file" download>Download fixture</a>'); }
  });
  let server, native, browser;
  try {
    await fs.mkdir(workspace);
    await fs.mkdir(custom);
    await fs.writeFile(path.join(workspace, 'accounts.json'), JSON.stringify({ version: 1, accounts: [{ id: accountId, name: 'Synthetic', note: '', lastUsedAt: 0 }] }));
    fixture.listen(0, '127.0.0.1'); await once(fixture, 'listening');
    const url = `http://127.0.0.1:${fixture.address().port}/${accountId}`;
    const { preview } = await import('vite');
    server = await preview({ root: path.resolve(__dirname, '../..'), configFile: false, preview: { host: '127.0.0.1', port: 1420, strictPort: true } });
    native = spawn(bin, [], { env: { ...process.env, MUSE_MULTIPLE_M0_DATA_DIR: workspace, MUSE_MULTIPLE_M0_TEST_DOWNLOAD_FOLDER: custom, WEBVIEW2_USER_DATA_FOLDER: webview, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' }, stdio: ['ignore', 'inherit', 'inherit'] });
    await once(native, 'spawn');
    const port = await wait('isolated debug port', async () => {
      if (native.exitCode !== null) throw Error(`Native app exited ${native.exitCode}`);
      return Number((await fs.readFile(path.join(webview, 'EBWebView', 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
    });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true, isLocal: true });
    const pages = () => browser.contexts().flatMap(ctx => ctx.pages());
    const shell = await wait('local shell', () => pages().find(p => p.url().startsWith('http://127.0.0.1:1420/')));
    const invoke = (cmd, args) => shell.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);
    const snap = await invoke('workspace_snapshot');
    assert.deepEqual(snap.accounts.map(a => a.id), [accountId]);
    assert.equal(snap.settings.downloadDirectory, 'downloads');
    const act = action => invoke('workspace_action', { action });
    await act({ type: 'createTab', accountId, url });
    await shell.locator(`.account-row[data-id="${accountId}"]`).click();
    const page = await wait('account fixture', () => pages().find(p => p.url() === url));
    const [, chosen] = await Promise.all([delay(1000), act({ type: 'updateSettings', chooseFolder: true, settings: { ...snap.settings, downloadDirectory: 'custom' } })]);
    assert.equal(chosen.settings.customDownloadFolder, custom);
    const ordinaryUpdate = { type: 'updateSettings', settings: { ...snap.settings, downloadDirectory: 'custom', theme: 'dark' } };
    assert.equal((await act(ordinaryUpdate)).settings.customDownloadFolder, custom);
    for (const [setting, expected] of [['downloads', filename], ['downloads', filename.replace('.docx', ' (1).docx')], ['custom', filename]]) {
      if (setting === 'downloads') await act({ type: 'updateSettings', settings: { ...snap.settings, downloadDirectory: 'downloads' } });
      else await act(ordinaryUpdate);
      await page.locator('a').click();
      const folder = setting === 'custom' ? custom : path.join(workspace, 'fixture-downloads');
      await wait(expected, async () => (await fs.readFile(path.join(folder, expected))).equals(body));
      assert.deepEqual(await fs.readFile(path.join(folder, expected)), body);
    }
    const final = await invoke('workspace_snapshot');
    assert.equal(final.diagnostics.filter(d => d.accountId === accountId && d.code === 'download_saved').length, 3);
    assert.equal(JSON.parse(await fs.readFile(path.join(workspace, 'settings.json'), 'utf8')).customDownloadFolder, custom);
    await fs.rename(custom, `${custom}-moved`);
    await page.locator('a').click();
    await wait('missing custom folder denied', async () => (await invoke('workspace_snapshot')).diagnostics.some(d => d.code === 'download_denied'));
    assert.equal((await fs.readdir(path.join(workspace, 'fixture-downloads'))).length, 2);
    console.log(`PASS WebView2 ${browser.version()}: preauthorized custom temp folder, persisted settings, DOCX and duplicate filenames, exact bytes, deleted folder denied without fallback.`);
  } finally {
    await browser?.close();
    if (native?.pid && native.exitCode === null) { const stopped = once(native, 'exit'); native.kill(); await stopped; }
    await server?.close();
    fixture.closeAllConnections();
    if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
    await fs.rm(run, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
