// Dedicated scratch-only native work-data integration. Never reads real browser profiles.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('@playwright/test');

const exe = process.env.MUSE_M0_NATIVE_EXE;
const scratch = process.env.PI_SCRATCH_DIR;
const endpoint = 'http://127.0.0.1:9224';
assert(process.platform === 'win32' && scratch && path.isAbsolute(scratch)
  && exe && path.isAbsolute(exe) && path.basename(exe) === 'muse-multiple.exe'
  && path.basename(path.dirname(exe)) === 'debug' && process.env.MUSE_M0_ALLOW_TEST_WRITES === '1',
'Explicit debug EXE, PI_SCRATCH_DIR and MUSE_M0_ALLOW_TEST_WRITES=1 required.');
const devicePassphrase = 'synthetic-native-device-password';
const passphrase = 'synthetic-native-package-password';
const results = [];
const passed = label => { results.push(label); console.log(`PASS ${label}`); };
const fingerprint = (a, b) => createHash('sha256').update(`workdata-pair-v1\0${[a, b].map(code => code.split(':').slice(0, 3).join(':')).sort().join('\0')}`).digest('hex').slice(0, 32).toUpperCase();
async function portOpen() {
  try { return (await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(800) })).ok; }
  catch { return false; }
}
async function waitFor(condition, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await condition()) return;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}
async function withApp(root, run) {
  assert.equal(await portOpen(), false, 'Never attach to an existing native shell');
  await fs.mkdir(root, { recursive: true });
  const child = spawn(exe, [], { cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore', env: {
    ...process.env, MUSE_MULTIPLE_M0_DEBUG: '1', MUSE_MULTIPLE_M0_DATA_DIR: root,
  } });
  let launchError;
  child.once('error', error => { launchError = error; });
  let browser;
  try {
    await waitFor(async () => {
      if (launchError) throw launchError;
      assert.equal(child.exitCode, null, 'Dedicated process exited before CDP became ready');
      return await portOpen();
    }, 'scratch shell CDP');
    browser = await chromium.connectOverCDP(endpoint);
    const pages = () => browser.contexts().flatMap(context => context.pages());
    await waitFor(() => pages().some(page => page.url() === 'http://127.0.0.1:1420/'), 'local Vite shell');
    const shell = pages().find(page => page.url() === 'http://127.0.0.1:1420/');
    shell.setDefaultTimeout(10_000);
    await shell.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__));
    const invoke = (cmd, args) => shell.evaluate(([command, params]) => window.__TAURI_INTERNALS__.invoke(command, params), [cmd, args]);
    const act = action => invoke('workspace_action', { action });
    await run({ shell, invoke, act });
    assert.equal((await invoke('workspace_snapshot')).tabs.length, 0, 'Work-data transfer must not open account pages');
  } finally {
    if (browser) await browser.close();
    child.kill();
    await waitFor(async () => !await portOpen(), 'owned shell shutdown');
  }
}
(async () => {
  const root = await fs.mkdtemp(path.join(scratch, 'native-workdata-'));
  const sourceRoot = path.join(root, 'source');
  const targetRoot = path.join(root, 'target');
  let source, target, sourceAccount, targetAccount, unrelated, signedEnvelope, secondEnvelope, payload;
  await withApp(sourceRoot, async ({ invoke, act }) => {
    assert.equal((await invoke('workspace_snapshot')).accounts.length, 0);
    sourceAccount = (await act({ type: 'createAccount', accountIdentifier: 'transfer-source' })).accounts.at(-1);
    source = await invoke('workdata_device_summary', { devicePassphrase });
    await assert.rejects(invoke('workdata_device_summary', { devicePassphrase: 'wrong-synthetic-password' }));
  });
  await withApp(targetRoot, async ({ invoke, act }) => {
    assert.equal((await invoke('workspace_snapshot')).accounts.length, 0);
    targetAccount = (await act({ type: 'createAccount', accountIdentifier: 'transfer-target', name: '合成映射目标', note: '' })).accounts.at(-1);
    unrelated = (await act({ type: 'createAccount', accountIdentifier: 'transfer-unrelated', name: '合成无关账号', note: '' })).accounts.at(-1);
    target = await invoke('workdata_device_summary', { devicePassphrase });
    await assert.rejects(invoke('workdata_pair', { localCode: target.pairingCode, peerCode: source.pairingCode, fingerprint: 'F'.repeat(32), devicePassphrase }));
    await invoke('workdata_pair', { localCode: target.pairingCode, peerCode: source.pairingCode, fingerprint: fingerprint(source.pairingCode, target.pairingCode), devicePassphrase });
    passed('target pairs only after matching signed identity fingerprint; wrong password and fingerprint fail');
  });
  await withApp(sourceRoot, async ({ invoke }) => {
    const reopened = await invoke('workdata_device_summary', { devicePassphrase });
    assert.equal(reopened.deviceId, source.deviceId);
    assert.notEqual(reopened.pairingCode, source.pairingCode);
    assert.equal(fingerprint(reopened.pairingCode, target.pairingCode), fingerprint(source.pairingCode, target.pairingCode));
    source = reopened;
    await invoke('workdata_pair', { localCode: source.pairingCode, peerCode: target.pairingCode, fingerprint: fingerprint(source.pairingCode, target.pairingCode), devicePassphrase });
    payload = { version: 1,
      accounts: [{ accountId: sourceAccount.id, accountName: sourceAccount.name, tags: ['合成迁移'], groupName: '合成组', pinned: true, sortOrder: 2 }],
      favorites: [{ id: randomUUID(), kind: 'prompt', title: '合成迁移收藏', prompt: 'Synthetic transfer prompt only', tags: [], fileName: null, mime: null, blobSize: 0, blobBase64: null, createdAt: Date.now(), updatedAt: Date.now() }],
      groups: [{ id: randomUUID(), name: '合成迁移协作组', members: [{ accountId: sourceAccount.id, role: '合成审阅' }], sharedContext: 'Synthetic context only', createdAt: Date.now(), updatedAt: Date.now() }],
    };
    const exported = data => invoke('workdata_export', { targetDeviceId: target.deviceId, payloadJson: JSON.stringify(data), passphrase, devicePassphrase });
    await assert.rejects(exported({ ...payload, accounts: [...payload.accounts, { ...payload.accounts[0], accountId: randomUUID() }] }));
    signedEnvelope = await exported(payload);
    secondEnvelope = await exported(payload);
    for (const text of [payload.favorites[0].prompt, payload.groups[0].sharedContext, devicePassphrase, passphrase]) assert(!signedEnvelope.includes(text));
    passed('source identity survives restart; export validates every local UUID and excludes plaintext content/passwords');
  });
  await withApp(targetRoot, async ({ shell, invoke }) => {
    const reopened = await invoke('workdata_device_summary', { devicePassphrase });
    assert.equal(reopened.deviceId, target.deviceId);
    assert.equal(reopened.peers.length, 1);
    const previewArgs = { signedEnvelope, passphrase };
    const forged = JSON.parse(signedEnvelope); forged.envelope += 'x';
    await assert.rejects(invoke('workdata_preview', { ...previewArgs, signedEnvelope: JSON.stringify(forged) }));
    const preview = await invoke('workdata_preview', previewArgs);
    const mapping = [{ sourceAccountId: sourceAccount.id, targetAccountId: targetAccount.id }];
    await assert.rejects(invoke('workdata_import_confirm', { previewId: preview.previewId, mapping, confirmed: false }));
    await assert.rejects(invoke('workdata_import_confirm', { previewId: preview.previewId, mapping: [{ ...mapping[0], targetAccountId: randomUUID() }], confirmed: true }));
    assert.equal((await invoke('groups_snapshot')).length, 0);
    await shell.locator('.app-dock [data-action="open-tools-hub"]').click();
    await shell.locator('.hub-tabs-bar [data-action="device-transfer"]').click();
    await shell.locator('#workdata-device-pass').fill(devicePassphrase);
    await shell.locator('[data-workdata-unlock] button').click();
    await shell.locator('[data-local-pairing-code]').waitFor();
    await shell.locator('#workdata-envelope').fill(signedEnvelope);
    await shell.locator('#workdata-import-pass').fill(passphrase);
    await shell.locator('[data-workdata-preview] button').click();
    await shell.locator('[data-source-map]').selectOption(targetAccount.id);
    await shell.locator('[data-workdata-import]').click();
    await shell.locator('dialog[open] button[value="cancel"]').click();
    assert.equal((await invoke('groups_snapshot')).length, 0);
    await shell.locator('[data-workdata-import]').click();
    await shell.locator('dialog[open] button[value="confirm"]').click();
    await shell.waitForFunction(() => document.querySelector('.workdata-status')?.textContent.includes('已导入 1 个账号映射、1 项收藏和 1 个协作组'));
    const groups = await invoke('groups_snapshot');
    assert.equal(groups.length, 1);
    assert.equal(groups[0].members[0].accountId, targetAccount.id);
    const organization = await invoke('account_organization_snapshot');
    assert.deepEqual(organization.entries.find(entry => entry.accountId === targetAccount.id).tags, ['合成迁移']);
    assert.deepEqual(organization.entries.find(entry => entry.accountId === unrelated.id).tags, []);
    const library = await shell.evaluate(async () => (await import('/src/features/creative-library.ts')).exportLibraryForTransfer());
    assert.equal(library.length, 1);
    assert.equal(library[0].record.prompt, payload.favorites[0].prompt);
    await assert.rejects(invoke('workdata_preview', previewArgs));
    passed('native UI cancellation makes no writes; confirmed mapping merges library/groups/organization without touching unrelated account');
    passed('successful commit prevents replay of the same signed package');
    const revoked = await invoke('workdata_revoke', { peerDeviceId: source.deviceId, devicePassphrase });
    assert.equal(revoked.peers.length, 0);
    await assert.rejects(invoke('workdata_preview', { signedEnvelope: secondEnvelope, passphrase }));
    assert.equal((await invoke('groups_snapshot')).length, 1);
    passed('revocation blocks a new package from that source without deleting imported data');
  });
  console.log(JSON.stringify({ results, scope: 'one machine, two fresh synthetic scratch app profiles, sequential restarts', loginTransfer: 'not-implemented', realMuseAuthentication: 'not-tested', physicalTwoDeviceAcceptance: 'not-tested' }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
