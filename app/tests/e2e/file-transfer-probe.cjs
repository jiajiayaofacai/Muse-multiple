// Run from app after npm run build: node tests/e2e/file-transfer-probe.cjs <debug/muse-multiple.exe>
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('@playwright/test');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const name = 'synthetic-pixel.png';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function waitFor(label, fn) {
  const end = Date.now() + 25000;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await delay(150);
  }
  throw Error(`Timed out: ${label}`);
}

async function main() {
  assert.equal(process.platform, 'win32');
  const bin = path.resolve(process.argv[2] || '');
  assert.equal(path.basename(bin), 'muse-multiple.exe');
  assert.equal(path.basename(path.dirname(bin)), 'debug', 'Only debug builds honor the isolated workspace');
  assert.ok((await fs.readFile(bin)).includes(Buffer.from('fixture-documents')), 'Rebuild the debug binary with the isolated download fixture before running');
  const app = path.resolve(__dirname, '../..');
  const run = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'file-transfer-'));
  const accountId = randomUUID();
  const workspace = path.join(run, 'workspace');
  const webview = path.join(run, 'webview');
  const file = path.join(run, name);
  const receipts = {};
  let attachmentRequests = 0;
  let edge, native, shellServer, browser;
  const fixture = http.createServer(async (req, res) => {
    try {
      const [route, client] = req.url.split('/').slice(1);
      if (route === accountId && ['edge', 'webview'].includes(client) && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<form method="post" enctype="multipart/form-data" action="/receipt/${client}"><input type="file" name="file" required><button>Upload</button></form><a href="/${accountId}/download">Download</a>`);
      } else if (route === accountId && client === 'download' && req.method === 'GET') {
        attachmentRequests++;
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Disposition': `attachment; filename="${name}"`, 'Content-Length': png.length, 'Cache-Control': 'no-store' });
        res.end(png);
      } else if (route === 'receipt' && ['edge', 'webview'].includes(client) && req.method === 'POST') {
        assert.ok(Number(req.headers['content-length']) < 4096);
        const form = await new Response(req, { headers: { 'content-type': req.headers['content-type'] } }).formData();
        const upload = form.get('file');
        const data = Buffer.from(await upload.arrayBuffer());
        receipts[client] = { filename: upload.name, type: upload.type, bytes: data.length, sha256: hash(data) };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(receipts[client]));
      } else { res.writeHead(404); res.end(); }
    } catch { res.writeHead(400); res.end('invalid fixture request'); }
  });
  try {
    await fs.mkdir(workspace);
    // If a regression skips the app callback, even WebView2's fallback must stay off the user's Downloads.
    const fallback = path.join(run, 'fallback');
    const profile = path.join(webview, 'EBWebView', 'Default');
    await fs.mkdir(fallback);
    await fs.mkdir(profile, { recursive: true });
    await fs.writeFile(path.join(profile, 'Preferences'), JSON.stringify({ download: { default_directory: fallback, prompt_for_download: false } }));
    await fs.writeFile(path.join(workspace, 'accounts.json'), JSON.stringify({ version: 1, accounts: [{ id: accountId, name: 'Synthetic', note: '', lastUsedAt: 0 }] }));
    await fs.writeFile(file, png);
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const origin = `http://127.0.0.1:${fixture.address().port}`;
    const url = client => `${origin}/${accountId}/${client}`;
    const upload = async (page, client) => {
      // Use a pathname, not a fabricated File object or mocked network request.
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('input[type=file]').click()]);
      await chooser.setFiles(file);
      const [receipt] = await Promise.all([page.waitForResponse(`${origin}/receipt/${client}`), page.getByRole('button', { name: 'Upload' }).click()]);
      assert.equal(receipt.status(), 200);
      assert.deepEqual(await receipt.json(), { filename: name, type: 'image/png', bytes: png.length, sha256: hash(png) });
      console.log(client, receipts[client]);
    };
    edge = await chromium.launchPersistentContext(path.join(run, 'edge'), { channel: 'msedge', headless: false });
    const comparison = await edge.newPage();
    await comparison.goto(url('edge'));
    await upload(comparison, 'edge');
    const edgeVersion = edge.browser().version();
    await edge.close(); edge = null;

    // Own the shell origin too: refuse to attach to an unrelated server on 1420.
    const { preview } = await import('vite');
    shellServer = await preview({ root: app, configFile: false, preview: { host: '127.0.0.1', port: 1420, strictPort: true } });
    native = spawn(bin, [], { env: { ...process.env, MUSE_MULTIPLE_M0_DATA_DIR: workspace, MUSE_MULTIPLE_M0_DEBUG: '0',
      WEBVIEW2_USER_DATA_FOLDER: webview, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' }, stdio: 'ignore' });
    await once(native, 'spawn');
    const port = await waitFor('debug port inside unique WebView2 profile', async () => {
      assert.equal(native.exitCode, null, 'isolated application exited');
      try { return Number((await fs.readFile(path.join(webview, 'EBWebView', 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true, isLocal: true });
    const pages = () => browser.contexts().flatMap(ctx => ctx.pages());
    const shell = await waitFor('local shell', () => pages().find(p => p.url().startsWith('http://127.0.0.1:1420/')));
    const invoke = (cmd, args) => shell.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);
    const snapshot = await invoke('workspace_snapshot');
    assert.deepEqual(snapshot.accounts.map(a => a.id), [accountId]);
    assert.equal(snapshot.settings.downloadDirectory, 'downloads');
    await shell.locator('.app-dock [data-action="settings"]').click();
    await shell.locator('select[name="downloadDirectory"]').selectOption('documents');
    await shell.locator('.settings-form button[type="submit"]').click();
    await waitFor('saved documents preference', async () => (await invoke('workspace_snapshot')).settings.downloadDirectory === 'documents');
    const act = action => invoke('workspace_action', { action });
    const state = await act({ type: 'createTab', accountId, url: url('webview') });
    assert.deepEqual(state.tabs.map(t => t.accountId), [accountId]);
    await shell.locator(`.account-row[data-id="${accountId}"]`).click();
    const tab = await waitFor('native account tab', () => pages().find(p => p.url() === url('webview')));
    await upload(tab, 'webview');
    assert.deepEqual(receipts.edge, receipts.webview);
    await tab.goto(url('webview'));
    const documents = path.join(workspace, 'fixture-documents');
    const names = [name, 'synthetic-pixel (1).png'];
    let lastDownloadId = 0;
    for (const expected of names) {
      await tab.getByRole('link', { name: 'Download' }).click();
      lastDownloadId = await waitFor(`native download of ${expected}`, async () => {
        const state = await invoke('workspace_snapshot');
        const entry = state.diagnostics.find(d => d.id > lastDownloadId && d.accountId === accountId && d.code.startsWith('download_'));
        if (!entry) return false;
        assert.equal(entry.code, 'download_saved');
        return entry.id;
      });
      assert.deepEqual(await fs.readFile(path.join(documents, expected)), png);
    }
    assert.equal(attachmentRequests, 2);
    assert.deepEqual((await fs.readdir(documents)).sort(), [...names].sort());
    const files = [];
    for (const filename of names) {
      const saved = await fs.readFile(path.join(documents, filename));
      assert.deepEqual(saved, png);
      files.push({ filename, bytes: saved.length, sha256: hash(saved) });
    }
    assert.deepEqual(await fs.readdir(fallback), []);
    console.log(JSON.stringify({ edge: edgeVersion, webview2: browser.version(), sameFile: true,
      nativeDownload: { directory: 'fixture-documents', attachmentRequests, files }, realMuse: 'not-tested' }));
  } finally {
    await browser?.close();
    if (native?.pid && native.exitCode === null) { const exited = once(native, 'exit'); native.kill(); await exited; }
    await edge?.close();
    await shellServer?.close();
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
    await fs.rm(run, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
