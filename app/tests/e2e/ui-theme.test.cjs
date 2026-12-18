const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const app = path.join(__dirname, '../..');
const cssFiles = [
  'src/shell/workspace.css',
  'src/features/account-organizer.css',
  'src/features/task-history.css',
  'src/features/creative-workbench.css',
  'src/features/creative-library.css',
  'src/features/local-task-queue.css',
  'src/features/device-transfer.css',
  'src/features/workdata-transfer-panel.css',
  'src/features/video-canvas.css',
];
const fixture = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UI theme fixture</title></head><body><div class="workspace-shell" id="shell"><header class="topbar"><strong class="brand">Muse-multiple</strong><button class="top-link active">工作台</button></header><aside class="sidebar"><button class="nav-button active">首页</button></aside><main class="workspace"><section class="page-view"><div class="page"><header class="page-heading"><div class="eyebrow">LOCAL WORKSPACE</div><h1>本机功能视觉检查</h1></header><section class="account-organizer-page"><h1>账号整理</h1><div class="account-organizer-toolbar"><label>标签<input value="合成标签"></label><button class="primary">保存</button></div><article class="account-organizer-row">合成账号</article></section><section class="task-history-page"><h1>任务历史</h1><div class="task-history-sections"><article>合成任务</article></div></section><section class="creative-page"><h1>创意工作台</h1><form class="creative-generate-form"><textarea>合成提示</textarea><button class="primary">生成</button></form></section><section class="creative-library-page"><h1>创意素材库</h1><form><label>标题<input></label><label>内容<textarea></textarea></label></form><article data-library-id="fixture">收藏</article></section><section class="local-task-queue"><h1>本机队列</h1><form><label>计划<input type="text"></label></form><div class="queue-list"><article>队列记录</article></div></section><section class="device-transfer-page"><h1>设备迁移</h1><article class="transfer-card"><label>迁移包<input></label></article></section><section class="workdata-transfer-panel"><h1>工作数据</h1><article class="workdata-card"><label>口令<input type="password"></label></article></section><section class="group-collaboration-page"><h1>协作组</h1><article class="group-card">协作内容</article></section><section class="video-canvas-page"><header class="canvas-heading"><h1>视频画布</h1></header><div class="canvas-toolbar"><button>节点</button></div><div class="canvas-viewport"><article class="canvas-node"><header>素材</header><div class="canvas-node-body"><textarea>内容</textarea></div></article></div></section></div></section></main></div></body></html>`;

test('native workspace feature surfaces share light/dark tokens and fit narrow layouts', { timeout: 30_000 }, async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(fixture);
  for (const file of cssFiles) await page.addStyleTag({ path: path.join(app, file) });
  const light = await page.evaluate(() => {
    const read = selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return { background: style.backgroundColor, radius: style.borderRadius, border: style.borderColor };
    };
    return {
      surfaces: ['.account-organizer-row', '.task-history-sections article', '.creative-generate-form',
        '.creative-library-page [data-library-id]', '.queue-list article', '.transfer-card',
        '.workdata-card', '.group-card', '.canvas-node'].map(read),
      inputRadius: getComputedStyle(document.querySelector('.account-organizer-toolbar input')).borderRadius,
    };
  });
  for (const [index, surface] of light.surfaces.entries()) {
    assert.equal(surface.background, 'rgb(255, 255, 255)', `light surface ${index}`);
    assert.equal(surface.radius, '12px', `light radius ${index}`);
    assert.equal(surface.border, 'rgb(229, 234, 242)', `light border ${index}`);
  }
  assert.equal(light.inputRadius, '8px');
  await page.locator('#shell').evaluate(shell => { shell.dataset.theme = 'dark'; });
  await page.mouse.move(1270, 890);
  await page.waitForTimeout(250);
  const dark = await page.evaluate(() => ({
    surface: getComputedStyle(document.querySelector('.account-organizer-row')).backgroundColor,
    canvas: getComputedStyle(document.querySelector('.canvas-node')).backgroundColor,
    text: getComputedStyle(document.querySelector('.creative-library-page')).color,
    primary: getComputedStyle(document.querySelector('.account-organizer-page .primary')).backgroundColor,
  }));
  assert.equal(dark.surface, 'rgb(32, 39, 53)');
  assert.equal(dark.canvas, 'rgb(32, 39, 53)');
  assert.equal(dark.text, 'rgb(219, 227, 242)');
  assert.equal(dark.primary, 'rgb(69, 91, 184)');
  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await page.evaluate(() => ({
    libraryColumns: getComputedStyle(document.querySelector('.creative-library-page form')).gridTemplateColumns,
    organizerColumns: getComputedStyle(document.querySelector('.account-organizer-row')).gridTemplateColumns,
    overflow: document.documentElement.scrollWidth > innerWidth,
  }));
  assert.match(narrow.libraryColumns, /^\d+(\.\d+)?px$/);
  assert.equal(narrow.organizerColumns.split(' ').length, 1);
  assert.equal(narrow.overflow, false);
  assert.deepEqual(errors, []);
});

test('workspace and body-level native dialogs follow workspace light/dark theme', { timeout: 30_000 }, async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div class="workspace-shell" id="shell"></div><dialog class="workspace-dialog"><button class="primary">壳确认</button></dialog>');
  for (const file of cssFiles) await page.addStyleTag({ path: path.join(app, file) });
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.className = 'device-transfer-confirm';
    dialog.innerHTML = '<h1>确认迁移</h1><form method="dialog"><button class="primary">确认</button></form>';
    document.body.append(dialog);
    dialog.showModal();
  });
  await page.mouse.move(1270, 700);
  const light = await page.evaluate(() => {
    const read = selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return { background: style.backgroundColor, text: style.color };
    };
    return {
      transfer: read('.device-transfer-confirm'),
      transferPrimary: getComputedStyle(document.querySelector('.device-transfer-confirm .primary')).backgroundColor,
      shell: read('.workspace-dialog'),
      shellPrimary: getComputedStyle(document.querySelector('.workspace-dialog .primary')).backgroundColor,
    };
  });
  assert.deepEqual(light.transfer, { background: 'rgb(255, 255, 255)', text: 'rgb(41, 52, 73)' });
  assert.equal(light.transferPrimary, 'rgb(82, 110, 219)');
  assert.deepEqual(light.shell, { background: 'rgb(255, 255, 255)', text: 'rgb(41, 52, 73)' });
  assert.equal(light.shellPrimary, 'rgb(82, 110, 219)');
  await page.locator('#shell').evaluate(shell => { shell.dataset.theme = 'dark'; });
  await page.waitForFunction(() => {
    const transfer = getComputedStyle(document.querySelector('.device-transfer-confirm .primary')).backgroundColor;
    const shell = getComputedStyle(document.querySelector('.workspace-dialog .primary')).backgroundColor;
    return transfer === 'rgb(69, 91, 184)' && shell === 'rgb(69, 91, 184)';
  }, null, { timeout: 2000 });
  const dark = await page.evaluate(() => {
    const read = selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return { background: style.backgroundColor, text: style.color };
    };
    return {
      transfer: read('.device-transfer-confirm'),
      transferPrimary: getComputedStyle(document.querySelector('.device-transfer-confirm .primary')).backgroundColor,
      shell: read('.workspace-dialog'),
      shellPrimary: getComputedStyle(document.querySelector('.workspace-dialog .primary')).backgroundColor,
    };
  });
  assert.deepEqual(dark.transfer, { background: 'rgb(32, 39, 53)', text: 'rgb(219, 227, 242)' });
  assert.equal(dark.transferPrimary, 'rgb(69, 91, 184)');
  assert.deepEqual(dark.shell, { background: 'rgb(32, 39, 53)', text: 'rgb(219, 227, 242)' });
  assert.equal(dark.shellPrimary, 'rgb(69, 91, 184)');
});
