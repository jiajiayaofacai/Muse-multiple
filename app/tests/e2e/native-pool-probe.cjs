// Measure only the app process tree for a newly launched synthetic WebView2 session.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('@playwright/test');

const endpoint = 'http://127.0.0.1:9224';
const appPid = Number(process.env.MUSE_M0_APP_PID);
assert(process.platform === 'win32' && Number.isSafeInteger(appPid) && appPid > 0
  && process.env.MUSE_M0_CDP === endpoint && process.env.MUSE_MULTIPLE_M0_DEBUG === '1'
  && process.env.MUSE_MULTIPLE_M0_DATA_DIR && process.env.MUSE_M0_ALLOW_TEST_WRITES === '1',
'Start a dedicated debug app with a new scratch data directory before measuring.');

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
  return JSON.parse(execFileSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 15_000, windowsHide: true }));
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const mib = bytes => Number((bytes / 1048576).toFixed(1));

(async () => {
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 8000 });
  try {
    const shell = browser.contexts().flatMap(context => context.pages()).find(page => page.url() === 'http://127.0.0.1:1420/');
    assert(shell, 'Expected the isolated Vite shell');
    await shell.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__), null, { timeout: 8000 });
    const snapshot = () => shell.evaluate(() => window.__TAURI_INTERNALS__.invoke('workspace_snapshot'));
    const act = action => shell.evaluate(input => window.__TAURI_INTERNALS__.invoke('workspace_action', { action: input }), action);
    const initial = await snapshot();
    assert.equal(initial.accounts.length, 0, 'Use a new scratch profile');
    assert.equal(initial.tabs.length, 0);
    const accounts = [];
    for (const count of [0, 2, 5, 10]) {
      const coldOpen = [];
      while (accounts.length < count) {
        const id = (await act({ type: 'createAccount', accountIdentifier: `pool-${accounts.length + 1}`, name: `合成测量 ${accounts.length + 1}`, note: '' })).accounts.at(-1).id;
        accounts.push(id);
        const started = performance.now();
        await act({ type: 'createTab', accountId: id, url: 'http://127.0.0.1:4317/parent' });
        coldOpen.push(performance.now() - started);
      }
      for (let attempt = 0;; attempt++) {
        const state = await snapshot();
        assert.equal(state.tabs.length, count);
        if (state.tabs.every(tab => tab.loadState === 'ready')) break;
        assert(attempt < 100, 'All synthetic account pages must become ready');
        await delay(100);
      }
      const warmSwitch = [];
      if (count) {
        for (const accountId of [accounts[0], accounts.at(-1), accounts[0], accounts.at(-1), accounts[0], accounts.at(-1)]) {
          const started = performance.now();
          assert.equal((await act({ type: 'activateAccount', accountId })).activeAccountId, accountId);
          warmSwitch.push(performance.now() - started);
        }
      }
      const samples = [];
      for (let sample = 0; sample < 3; sample++) {
        await delay(400);
        samples.push(sampleMemory());
      }
      console.log(JSON.stringify({
        accounts: count, webviews: count, processes: median(samples.map(sample => sample.processes)),
        privateMiB: mib(median(samples.map(sample => sample.privateBytes))),
        summedWorkingSetMiB: mib(median(samples.map(sample => sample.workingSetBytes))),
        createViewIpcMs: coldOpen.length ? Math.round(median(coldOpen)) : null,
        switchIpcMs: warmSwitch.length ? Math.round(median(warmSwitch)) : null,
        scope: 'synthetic local pages; IPC round trip, not paint or real Muse authentication',
      }));
    }

    const original = await snapshot();
    const candidates = [];
    for (const name of ['合成预热 A', '合成预热 B', '合成预热 C']) {
      candidates.push((await act({ type: 'createAccount', accountIdentifier: `prewarm-${candidates.length + 1}`, name, note: '' })).accounts.at(-1).id);
    }
    const [a, b, c] = candidates;
    const prewarm = accountId => act({ type: 'prewarmAccount', accountId });
    const warmTabs = state => state.tabs.filter(tab => tab.purpose === 'prewarm');
    const block = accountId => shell.evaluate(async id => {
      try { await window.__TAURI_INTERNALS__.invoke('workspace_action', { action: { type: 'prewarmAccount', accountId: id } }); return null; }
      catch (error) { return error.code; }
    }, accountId);
    await prewarm(a);
    let state = await prewarm(b);
    assert.equal(state.activeAccountId, original.activeAccountId);
    assert.deepEqual(warmTabs(state).map(tab => tab.accountId), [a, b]);
    assert(warmTabs(state).every(tab => tab.displayUrl === 'about:blank'));
    assert.equal(warmTabs(await prewarm(a)).length, 2, 'Repeating the request creates no extra view');
    for (const accountId of [a, b]) await act({ type: 'setKeepAwake', accountId, enabled: true });
    assert.equal(await block(c), 'prewarm_capacity_protected');
    assert.deepEqual(warmTabs(await snapshot()).map(tab => tab.accountId), [a, b]);
    await act({ type: 'setKeepAwake', accountId: a, enabled: false });
    const eligibleBefore = warmTabs(await snapshot()).map(tab => ({ loadState: tab.loadState, displayUrl: tab.displayUrl }));
    assert.equal(await block(c), null, `Expected an eligible blank slot: ${JSON.stringify(eligibleBefore)}`);
    state = await snapshot();
    assert.deepEqual(warmTabs(state).map(tab => tab.accountId), [b, c], 'Evict only the eligible unused slot');
    assert.deepEqual(state.tabs.filter(tab => tab.purpose !== 'prewarm').map(tab => tab.id), original.tabs.map(tab => tab.id));
    const reused = warmTabs(state).find(tab => tab.accountId === c).id;
    state = await act({ type: 'createTab', accountId: c, url: 'http://127.0.0.1:4317/parent' });
    assert.equal(state.runtimes.find(runtime => runtime.accountId === c).activeTabId, reused);
    assert.equal(state.tabs.find(tab => tab.id === reused).purpose, 'normal');
    assert.deepEqual(warmTabs(state).map(tab => tab.accountId), [b]);
    console.log('PASS real WebView2 blank prewarm limit, protected capacity, unrelated tab retention, and same-account reuse');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack); process.exit(1); });
