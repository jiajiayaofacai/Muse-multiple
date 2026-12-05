// Isolated composer contract test. Every request is intercepted; this is not live Muse.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const prompt = 'Synthetic coastal landscape';
const entry = 'https://muse.ai/thread/new';

test('fresh studio thread submits once and returns only the new picture', { timeout: 40000 }, async t => {
  const browser = await chromium.launch({ channel: 'msedge' });
  t.after(() => browser.close());
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await ctx.route('**/*', route => {
    if (route.request().url() === entry) return route.fulfill({ contentType: 'text/html', body: '<form><textarea></textarea><button type="button" aria-label="Send">Send</button></form><main></main>' });
    if (route.request().url() === 'https://muse.ai/generated.png') return route.fulfill({ contentType: 'image/png', body: png });
    return route.abort();
  });
  await page.goto(entry);
  const composer = await readFile(path.join(__dirname, '../../src-tauri/src/creative/composer.js'), 'utf8');
  const args = JSON.stringify({ prompt, mode: 'image', reference: null, limit: 100000 });
  await page.locator('textarea').fill('existing draft');
  assert.equal(await page.evaluate(`${composer}(${args})`), 'composer');
  await page.locator('textarea').fill('');
  await page.evaluate(() => {
    window.sends = 0;
    document.querySelector('button').onclick = () => {
      window.sends++;
      const main = document.querySelector('main');
      main.innerHTML = '<div class="hatch-chat-groupable-bubble chat-user-bubble"></div><div class="hatch-agent-bubble-bg"><div data-testid="hatch-chat-attachment-presentation-image"><img src="/generated.png"></div></div>';
      main.firstChild.textContent = document.querySelector('textarea').value;
      history.replaceState({}, '', '/thread/fixture');
    };
  });
  assert.equal(await page.evaluate(`${composer}(${args})`), 'started');
  await page.waitForFunction(expected => window.__museStudioPoll() === expected, `ready:${png.length}`, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.sends), 1);
  assert.deepEqual(Buffer.from(await page.evaluate(n => window.__museStudioRead(0, n), png.length), 'base64'), png);
});
