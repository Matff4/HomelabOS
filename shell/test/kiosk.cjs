// Run against an isolated API and data directory. No real Pi outputs are used.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync, existsSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const { once } = require('node:events');
const assert = require('node:assert/strict');

const root = resolve(__dirname, '../..');
const python = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const cursor = locator => locator.evaluate(el => getComputedStyle(el).cursor);

async function test(page, base) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(7500);
  await page.route('https://fonts.**/*', route => route.abort());
  await page.goto(base + '/?kiosk=true');
  await page.waitForSelector('body[data-shell-ready]');
  const frame = page.frameLocator('.widget-iframe').first();
  assert.equal(await cursor(page.locator('#btn-edit')), 'none');
  assert.equal(await cursor(frame.locator('body')), 'none');
  await page.locator('.widget-unavailable-body').waitFor();
  const close = page.locator('#btn-app-close');
  for (const method of ['taskbar', 'sdk', 'taskbar']) {
    await page.locator('.grid-launcher-app .grid-launcher-hit').click();
    await close.waitFor();
    const app = page.frameLocator('.app-overlay-frame');
    await app.locator('h1').waitFor();
    assert.equal(await cursor(app.locator('h1')), 'none');
    await frame.locator('body').evaluate(() => parent.postMessage({type:'CLOSE_APP'}, '*'));
    assert.equal(await close.isVisible(), true);
    if (method === 'sdk') await app.locator('body').evaluate(() => window.HomelabOS.closeApp());
    else await close.click();
    await close.waitFor({state: 'hidden'});
    assert.equal(await page.locator('.app-overlay, .app-context, .app-open').count(), 0);
    assert.equal(await page.locator('#os-title').innerText(), 'Homelab OS');
    assert(await page.locator('.stat-container').isVisible());
    assert(await page.locator('.workspace-viewport').isVisible());
  }
  await page.locator('#btn-store').click();
  for (const id of ['gpio-core','cpu-fan']) {
    await page.locator('[data-action=install][data-id="' + id + '"]').click();
    await page.locator('#modal-confirm').click();
    await page.locator('[data-action=installed][data-id="' + id + '"]').waitFor();
  }
  await page.locator('.store-modal .modal-close-btn').click();
  await page.locator('#btn-edit').click();
  await page.locator('#btn-add').click();
  await page.locator('.add-tile[data-id=cpu_fan]').click();
  const fan = page.frameLocator('iframe[title="CPU Fan"]');
  await fan.locator('#controls').waitFor();
  await page.locator('#btn-edit').click();
  const button = fan.getByRole('button', {name:'75%'});
  await button.click();
  await fan.locator('button[aria-pressed=true]').filter({hasText:'75%'}).waitFor();
  assert.equal(await cursor(button), 'none');
  await fan.getByRole('button', {name:'Auto'}).click();
  await fan.locator('button[aria-pressed=true]').filter({hasText:'Auto'}).waitFor();
  assert(await fan.locator('body').evaluate(el =>
    el.scrollHeight <= innerHeight && el.scrollWidth <= innerWidth &&
    document.querySelector('#controls').getBoundingClientRect().bottom <= innerHeight
  ), 'Fan controls must fit on a single row tile');
  await page.locator('#btn-store').click();
  await page.route('**/api/marketplace/catalog', route => route.abort());
  await page.locator('[data-tab=installed]').click();
  await page.locator('.store-installed-remove[data-id=cpu-fan]').click();
  await page.locator('#modal-confirm').click();
  await page.locator('.store-installed-remove[data-id=gpio-core]').waitFor();
  assert.equal(await page.locator('.store-installed-remove[data-id=cpu-fan]').count(), 0);
  await page.goto(base);
  await page.waitForSelector('body[data-shell-ready]');
  assert.notEqual(await cursor(page.locator('#btn-edit')), 'none');
  assert.notEqual(await cursor(frame.locator('body')), 'none');
  await page.locator('.widget-unavailable-body').waitFor();
  const layout = await (await page.request.get(base + '/api/layout')).json();
  assert(layout.some(item => item.instance_id === 'missing'));
  assert(!layout.some(item => item.component_id === 'cpu_fan'));
  assert.deepEqual(errors, []);
}

async function main() {
  const data = mkdtempSync(join(tmpdir(), 'homelabos-e2e-'));
  const config = { marketplaceUrl: pathToFileURL(join(root, 'marketplace/index.json')).href };
  writeFileSync(join(data, 'config.json'), JSON.stringify(config));
  writeFileSync(join(data, 'layout.json'), JSON.stringify([
    { instance_id: 'missing', component_id: 'offline_plugin', pane:0, x:9, y:0, w:1, h:1 },
    { instance_id: 'a', component_id: 'demo_app_panel', pane:0, x:0, y:0, w:1, h:1 },
    { instance_id: 'w', component_id: 'demo_widget_panel', pane:0, x:1, y:0, w:3, h:1 },
  ]));
  const child = spawn(existsSync(python) ? python : 'python', [
    '-m','uvicorn','core.app:create_app','--factory','--host','127.0.0.1','--port','0',
  ], { cwd: root, env: {...process.env, HOMELABOS_DATA_DIR:data, HOMELABOS_DEV:'true',
        HOMELABOS_PLUGINS_DIR:join(data,'plugins'), HOMELABOS_DISPLAY_WIDTH:'1280',
        HOMELABOS_DISPLAY_HEIGHT:'400'} });
  let browser;
  try {
    const base = await new Promise((ok, fail) => {
      child.on('error', fail);
      child.on('exit', code => fail(Error('uvicorn exited ' + code)));
      child.stderr.on('data', data => {
        const url = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
        if (url) ok(url[0]);
        else process.stderr.write(data);
      });
    });
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
    const page = await browser.newPage({ viewport: {width:1280, height:400}, hasTouch:true });
    await test(page, base);
    console.log('Passed kiosk, app lifecycle, marketplace, offline removal and desktop checks');
  } finally {
    await browser?.close();
    if (child.exitCode === null && child.pid) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    rmSync(data, {recursive:true, force:true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
