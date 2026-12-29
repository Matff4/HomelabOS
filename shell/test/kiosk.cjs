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
  const external = [];
  await page.route(/^https?:\/\//, route => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await page.clock.install();
  const panelActions = [];
  let failWake = false;
  await page.route('**/api/system/display/idle', route => {
    panelActions.push(route.request().postDataJSON().action);
    if (failWake && panelActions.at(-1) === 'wake') {
      failWake = false;
      return route.fulfill({json:{ok:false}});
    }
    return route.fulfill({ json: { ok: true } });
  });
  const fontRequests = [];
  page.on('request', request => {
    if (request.url().endsWith('.woff2')) fontRequests.push(request.url());
  });
  const [font] = await Promise.all([
    page.waitForResponse(r => r.url().startsWith(base + '/assets/material-symbols-rounded-') && r.url().endsWith('.woff2')),
    page.goto(base + '/?kiosk=true'),
  ]);
  assert.equal(font.status(), 200);
  assert.equal((await font.body()).subarray(0,4).toString(), 'wOF2');
  await page.waitForSelector('body[data-shell-ready]');
  const glyphs = await page.locator('#btn-power .material-symbols-rounded').evaluate(async power => {
    const family = getComputedStyle(power).fontFamily;
    const faces = await document.fonts.load('24px ' + family, power.textContent);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = '24px ' + family;
    const labels = new Set([...document.querySelectorAll('.material-symbols-rounded')].map(el => el.textContent));
    labels.add('settings');
    labels.add('lan');
    return {
      power: power.textContent, faces: faces.length,
      unshaped: [...labels].filter(label => Math.abs(ctx.measureText(label).width - 24) > 1),
    };
  });
  assert.deepEqual(glyphs, {power:'power_settings_new', faces:1, unshaped:[]});
  assert.deepEqual(fontRequests, [font.url()], 'the preload and stylesheet should share one local font request');
  const frame = page.frameLocator('.widget-iframe').first();
  assert.equal(await cursor(page.locator('#btn-edit')), 'none');
  assert.equal(await cursor(frame.locator('body')), 'none');
  await page.locator('.widget-unavailable-body').waitFor();
  const cdp = await page.context().newCDPSession(page);
  async function swipe(from,to,end='touchEnd',y=350) {
    for(const [type,x] of [['touchStart',from],['touchMove',(from+to)/2],['touchMove',to],[end,null]]) {
      await cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x===null ? [] : [{x,y}]});
    }
    await page.waitForTimeout(330);
    return page.locator('.workspace-pane').evaluateAll(panes=>panes.findIndex(el=>el.classList.contains('pane-active')));
  }
  assert.equal(await swipe(950,300),1,'left advances');
  assert.equal(await swipe(300,950,'touchCancel'),1,'cancel stays');
  assert.equal(await swipe(300,950),0,'right returns');
  const close = page.locator('#btn-app-close');
  for (const method of ['taskbar', 'sdk', 'taskbar']) {
    await page.locator('.grid-launcher-app .grid-launcher-hit').click();
    await close.waitFor();
    for (const id of ['edit','store','settings']) assert(!await page.locator('#btn-'+id).isVisible());
    const app = page.frameLocator('.app-overlay-frame');
    await app.locator('h1').waitFor();
    assert.equal(await cursor(app.locator('h1')), 'none');
    await frame.locator('body').evaluate(() => parent.postMessage({type:'CLOSE_APP'}, '*'));
    assert.equal(await close.isVisible(), true);
    if (method === 'sdk') {
      await page.clock.fastForward(90000);
      await app.locator('h1').tap();
      await page.clock.fastForward(40000);
      assert.equal(await page.locator('#display-idle').isVisible(), false);
    }
    if (method === 'sdk') await app.locator('body').evaluate(() => window.HomelabOS.closeApp());
    else await close.click();
    await close.waitFor({state: 'hidden'});
    assert.equal(await page.locator('.app-overlay, .app-context, .app-open').count(), 0);
    assert.equal(await page.locator('#os-title').innerText(), 'Homelab OS');
    assert(await page.locator('.stat-container').isVisible());
    for (const id of ['edit','store','settings']) assert(await page.locator('#btn-'+id).isVisible());
    assert(await page.locator('.workspace-viewport').isVisible());
  }
  await page.locator('#btn-store').click();
  for (const id of ['gpio-core','cpu-fan','database-core','smart-pdu','pve','agents']) {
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
  await page.locator('#btn-settings').click();
  await page.locator('.settings-tile').filter({hasText:'Appearance'}).click();
  await page.selectOption('#settings-form [name=theme]','light');
  await page.selectOption('#settings-form [name=accentColor]','green');
  await page.locator('button[form=settings-form]').click();
  await fan.locator('html.light').waitFor();
  assert.equal(await fan.locator('html').evaluate(el=>el.style.getPropertyValue('--accent')),'#a6e3a1');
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
  // Render the live and history widgets with deterministic meter data.
  await page.route('**/api/plugins/smart-pdu/status', route => route.fulfill({ json: {
    online:true, reading:{ts:1710000000,watts:81.3,amps:0.51,volts:240.5,kwh:5.29,
      hz:49.9,battery_v:4.21,pf:0.66,relay:'ON'}
  }}));
  await page.route('**/api/plugins/smart-pdu/history?*', route => route.fulfill({ json: {
    start:0,end:900,bucket:15,points:[{ts:891,watts:81.3,low:79,high:85,samples:1}]
  }}));
  const layoutUrl = base + '/api/layout';
  const original = await (await page.request.get(layoutUrl)).json();
  const tiles = ['pdu_live','pdu_history','pdu_cycle'].map((key,i) => ({
    instance_id:key, component_id:key, x:i*4, y:1, w:i===2?1:4, h:i===2?1:2, pane:0,config:{}
  }));
  assert((await page.request.put(layoutUrl, {data:[...original,...tiles]})).ok());
  await page.reload();
  await page.waitForSelector('body[data-shell-ready]');
  const beforeBar = await (await page.request.get(layoutUrl)).json();
  for (const height of ['big','medium']) {
    await page.locator('#btn-settings').click();
    await page.locator('.settings-tile').filter({hasText:'Appearance'}).click();
    await page.selectOption('#settings-form [name=barHeight]',height);
    await page.locator('button[form=settings-form]').click();
    await page.locator('body.bar-'+height).waitFor();
    for (const reload of [false,true]) {
      if (reload) await page.reload();
      await page.waitForSelector('body[data-shell-ready]');
      assert.equal(await page.getAttribute('body','data-grid-capacity'),'12x3');
      const rackCell = page.locator('iframe[title="Rack Power"]');
      assert(await rackCell.evaluate(el=>{
        const tile=el.closest('.grid-stack-item');
        const grid=tile.closest('.grid-stack');
        return tile.getAttribute('gs-y')==='1' && tile.getAttribute('gs-h')==='2' &&
          tile.getBoundingClientRect().bottom<=grid.closest('.grid-stage').getBoundingClientRect().bottom;
      }), 'third row stays visible after taskbar resize');
      assert.deepEqual(await (await page.request.get(layoutUrl)).json(),beforeBar);
    }
  }
  const rack = page.frameLocator('iframe[title="Rack Power"]');
  await rack.getByText('81.3', {exact:true}).waitFor();
  assert.equal(await rack.locator('html.light').evaluate(el=>el.style.getPropertyValue('--accent')),'#a6e3a1');
  const history = page.frameLocator('iframe[title="Power History"]');
  await history.getByText(/Peak 85/).waitFor();
  await history.getByRole('button',{name:'24h'}).click();
  await history.getByText('24h ago').waitFor();
  for (const widget of [rack, history]) {
    assert(await widget.locator('body').evaluate(el =>
      el.scrollWidth <= innerWidth && el.scrollHeight <= innerHeight));
  }
  // Inspect the actual canvas pixels and tile boundaries at LCD and desktop sizes.
  const tile = await page.context().browser().newPage();
  const points=Array.from({length:60},(_,i)=>({
    ts:i*15,watts:27+Math.sin(i*.9)*.45+Math.cos(i*.31)*.4,low:26,high:28,samples:1
  }));
  await tile.route('**/api/plugins/smart-pdu/history?*', r=>r.fulfill({json:{start:0,end:900,bucket:15,points}}));
  await tile.route('**/api/plugins/smart-pdu/status',r=>r.fulfill({json:{
    online:true, reading:{ts:1710000000,watts:27.6,amps:.244,volts:240.8,kwh:5.654,
      hz:50,battery_v:4.20,pf:.47,relay:'ON'}
  }}));
  for (const kind of ['live','history']) {
    await tile.goto(base+'/apps/smart-pdu/src/'+kind+'.html');
    for (const [width,height] of [[504,259],[406,162],[500,222],[720,300],...(kind==='live'?[[300,124]]:[])]) {
      await tile.setViewportSize({width,height});
      await tile.waitForFunction(()=> {
        const c = document.querySelector('canvas');
        return c.width===Math.round(c.clientWidth*devicePixelRatio) &&
          c.height===Math.round(c.clientHeight*devicePixelRatio) &&
          c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x);
      },null,{timeout:4000});
      assert(await tile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        document.documentElement.scrollHeight<=innerHeight+1 &&
        document.querySelector('canvas').clientHeight>=20), kind+' '+width+'x'+height);
      if(process.env.PREVIEW_DIR) await tile.screenshot({path:join(process.env.PREVIEW_DIR,kind+width+'.png')});
    }
  }
  await tile.close();
  const action = '**/api/plugins/smart-pdu/action/pdu_cycle';
  let cycles = 0;
  await page.route(action + '/prepare', route => route.fulfill({json:{
    token:'test-token',message:'Test rack power interruption for 20 seconds'
  }}));
  await page.route(action, route => {
    assert.deepEqual(route.request().postDataJSON(), {mode:'confirm',token:'test-token'});
    cycles++;
    return route.fulfill({json:{state:'Simulated'}});
  });
  const trigger = page.locator('.grid-launcher-hit[title="Cycle rack"]');
  const box = await trigger.boundingBox();
  const tapOverAction = () => page.touchscreen.tap(box.x + box.width/2, box.y + box.height/2);
  const shield = page.locator('#display-idle');
  await page.clock.fastForward(90000);
  await history.getByRole('button',{name:'1h',exact:true}).tap();
  await page.clock.fastForward(40000);
  assert.equal(await shield.isVisible(), false);
  await page.clock.fastForward(81000);
  assert.equal(await shield.getAttribute('data-state'), 'dim');
  assert.equal(await shield.evaluate(el => el.style.opacity), '0.8');
  await tapOverAction();
  await shield.waitFor({state:'hidden'});
  assert.equal(await page.locator('#modal-confirm').count(), 0);
  const slept = page.waitForResponse('**/api/system/display/idle');
  await page.clock.fastForward(301000);
  await page.locator('#display-idle[data-state=sleep]').waitFor();
  await slept;
  assert.equal(panelActions.at(-1), 'sleep');
  failWake = true;
  await tapOverAction();
  await page.waitForTimeout(600);
  assert.equal(await shield.getAttribute('data-state'), 'waking');
  await tapOverAction();
  await shield.waitFor({state:'hidden'});
  assert.equal(panelActions.at(-1), 'wake');
  assert.equal(await page.locator('#modal-confirm').count(), 0);
  assert.equal(cycles,0);
  await page.locator('#btn-settings').tap();
  for (const name of ['Appearance','System']) {
    await page.getByRole('button',{name,exact:true}).tap();
    await page.locator('.settings-back').tap();
  }
  await page.getByRole('button',{name:'Display',exact:true}).tap();
  assert(await page.locator('#settings-form').evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  await page.selectOption('[name=displaySleepSeconds]', '60');
  assert.equal(await page.locator('#settings-form').evaluate(el => el.checkValidity()),false);
  await page.selectOption('[name=displayDimSeconds]', '0');
  await page.selectOption('[name=displaySleepSeconds]', '0');
  await page.getByRole('button',{name:'Save',exact:true}).tap();
  await page.locator('#settings-form').waitFor({state:'hidden'});
  await page.clock.fastForward(301000);
  assert.equal(await shield.isVisible(),false);
  await trigger.click();
  await page.getByText(/interruption for 20 seconds/).waitFor();
  await page.getByRole('button',{name:'Cancel'}).click();
  assert.equal(cycles,0);
  await trigger.click();
  await page.locator('#modal-confirm').click();
  await page.locator('#modal-confirm').waitFor({state:'hidden'});
  assert.equal(cycles,1);
  await page.locator('#btn-store').click();
  await page.route('**/api/marketplace/catalog', route => route.abort());
  await page.locator('[data-tab=installed]').click();
  await page.locator('.store-installed-remove[data-id=cpu-fan]').click();
  await page.locator('#modal-confirm').click();
  await page.locator('.store-installed-remove[data-id=gpio-core]').waitFor();
  assert.equal(await page.locator('.store-installed-remove[data-id=cpu-fan]').count(), 0);
  await page.locator('.store-modal .modal-close-btn').click();
  await page.locator('#btn-settings').click();
  await page.locator('#pve-btn').click();
  const connection = page.frameLocator('iframe.plugin-settings');
  await connection.getByText('Connect a Proxmox VE cluster').waitFor();
  await connection.locator('[name=url]').fill('http://invalid.local');
  await connection.locator('[name=token_id]').fill('monitor@pve!test');
  await connection.locator('[name=secret]').fill('test-only');
  await connection.getByText('Test & save').click();
  await connection.getByText(/Check the HTTPS origin/).waitFor();
  assert.equal(await connection.locator('[name=secret]').inputValue(),'');
  await page.locator('.settings-back').click();
  await page.locator('#agents-btn').click();
  const agents = page.frameLocator('iframe.plugin-settings');
  await agents.locator('#agent-create').tap();
  const code = agents.locator('#agent-invite input');
  await code.waitFor();
  assert.equal((await code.inputValue()).length,64);
  await agents.locator('#agent-cancel').tap();
  await agents.locator('#agent-invite').waitFor({state:'hidden'});
  assert((await page.request.delete(base+'/api/plugins/agents')).ok());
  let network='ok', missed=0;
  await page.route('**/api/plugins/pve/status', route => {
    if(network==='fail'){missed++; return route.abort();}
    if(network==='deny') return route.fulfill({status:403});
    return route.fulfill({json:[{
    id:'monitor-1',name:'Rack A',last_seen:1700000000,cpu:.25,memory:.52,
    nodes:[{node:'pve01',status:'online',cpu:.25,mem:16*2**30,maxmem:32*2**30,
      disk:35*2**30,maxdisk:100*2**30,uptime:432000},
      {node:'pve02',status:'online',cpu:.51,mem:30*2**30,maxmem:48*2**30,
       disk:15*2**30,maxdisk:110*2**30,uptime:532000},
      {node:'pve-arm',status:'offline'}],
    storage:[{storage:'vault',shared:true,status:'available',disk:2**40,maxdisk:2**42}],
    guests:[{name:'router',vmid:100,type:'qemu',node:'pve01',status:'running',cpu:.1,
      mem:2**30,maxmem:4*2**30,uptime:21300},
      {name:'monitor',vmid:101,type:'lxc',node:'pve01',status:'running',cpu:.03,
        mem:115*2**20,maxmem:512*2**20,uptime:985}]
  }]});
  });
  const pve = ['cluster','node','guests','inventory'].map((key,i) => ({
    instance_id:key, component_id:'pve_'+key, x:i===3?0:i*4, y:i===3?2:0,
    w:i===3?1:4,h:i===3?1:2,pane:0,config:{}
  }));
  assert((await page.request.put(layoutUrl,{data:[...pve,original.find(i=>i.instance_id==='missing')].filter(Boolean)})).ok());
  await page.reload();
  await page.waitForSelector('body[data-shell-ready]');
  for(const [name,value] of [['Cluster','25%'],['Node','35%'],['Guests','VMs up']]){
    const widget=page.frameLocator('iframe[title="PVE '+name+'"]');
    await widget.getByText(value,{exact:true}).waitFor();
    assert(await widget.locator('body').evaluate(() => document.documentElement.scrollHeight<=innerHeight+1));
  }
  const cluster = page.frameLocator('iframe[title="PVE Cluster"]');
  network='fail';
  await page.clock.fastForward(5001);
  await page.waitForTimeout(200);
  assert(missed>0);
  assert(await cluster.getByText('25%',{exact:true}).isVisible());
  assert(!await cluster.getByRole('status').isVisible());
  await page.clock.fastForward(1200);
  await cluster.getByText(/Stale data/).waitFor();
  network='ok';
  await page.clock.fastForward(5100);
  await cluster.getByRole('status').waitFor({state:'hidden'});
  network='deny';
  await page.clock.fastForward(5100);
  await cluster.getByText(/View on kiosk/).waitFor();
  assert(!await cluster.getByText('25%',{exact:true}).isVisible());
  network='ok';
  await page.clock.fastForward(5100);
  await cluster.getByText('25%',{exact:true}).waitFor();
  if(process.env.PREVIEW_DIR) await page.screenshot({path:join(process.env.PREVIEW_DIR,'PVE-widgets.png')});
  await page.locator('.grid-launcher-app .grid-launcher-hit').click();
  const inv=page.frameLocator('.app-overlay-frame');
  await inv.getByText('pve01',{exact:true}).waitFor();
  await inv.getByRole('button',{name:'Guests'}).tap();
  await inv.getByText('router').waitFor();
  if(process.env.PREVIEW_DIR) await page.screenshot({path:join(process.env.PREVIEW_DIR,'PVE-guests.png')});
  await inv.getByRole('button',{name:'Storage'}).tap();
  await inv.getByText('Shared').waitFor();
  await close.tap();
  await close.waitFor({state:'hidden'});
  // Three independent instances, configured using the same UI as the LCD.
  const before = await (await page.request.get(layoutUrl)).json();
  // Only three columns remain. The default 4×2 must shrink to 3×2.
  const occupied = {...pve[0],w:9,h:3};
  assert((await page.request.put(layoutUrl,{data:[occupied]})).ok());
  await page.reload();
  await page.waitForSelector('body[data-shell-ready]');
  await page.locator('#btn-edit').click();
  await page.locator('#btn-add').click();
  await page.locator('.add-tile[data-id=pve_node]').click();
  await page.locator('iframe[title="PVE Node"]').waitFor();
  const fitted = await (await page.request.get(layoutUrl)).json();
  assert.equal(fitted.length,2);
  const added = fitted.find(i=>i.component_id==='pve_node');
  assert.deepEqual([added.x,added.y,added.w,added.h],[9,0,3,2]);
  assert((await page.request.put(layoutUrl,{data:[]})).ok());
  await page.reload();
  await page.waitForSelector('body[data-shell-ready]');
  await page.locator('#btn-edit').click();
  const names = ['pve01','pve02','pve-arm'];
  for(const [index,name] of names.entries()){
    await page.locator('#btn-add').click();
    await page.locator('.add-tile[data-id=pve_node]').click();
    await page.locator('.widget-settings-btn').nth(index).click();
    await page.locator('#widget-settings-form [name=node]').fill(name);
    await page.getByRole('button',{name:'Save',exact:true}).click();
    await page.locator('#widget-settings-form').waitFor({state:'hidden'});
  }
  const filled = await (await page.request.get(layoutUrl)).json();
  await page.locator('#btn-add').click();
  await page.locator('.add-tile[data-id=pve_node]').click();
  await page.getByText(/No space for PVE Node/).waitFor();
  assert.deepEqual(await (await page.request.get(layoutUrl)).json(),filled);
  await page.locator('#btn-edit').click();
  await page.reload();
  await page.waitForSelector('body[data-shell-ready]');
  await page.locator('#btn-settings').click();
  // Only explicitly declared plugin pages appear. Removing Agents also removes its tile.
  await page.locator('#pve-btn').waitFor();
  assert.deepEqual(await page.locator('.settings-tile').evaluateAll(buttons =>
    buttons.map(button => button.lastChild.textContent)), ['Appearance','System','Display','Proxmox VE']);
  await page.locator('.modal-close-btn').click();
  const monitors = page.frameLocator('iframe[title="PVE Node"]');
  for(const [index,name] of names.entries()){
    const monitor = monitors.nth(index);
    await monitor.getByText(name,{exact:true}).waitFor();
    assert.equal(await monitor.locator('html.light').evaluate(el=>el.style.getPropertyValue('--accent')),'#a6e3a1');
    assert.equal(await monitor.locator('svg').count(),3);
    await monitor.getByRole('img',{name:['CPU 25%','CPU 51%','CPU —'][index]}).waitFor();
  }
  if(process.env.PREVIEW_DIR) await page.screenshot({path:join(process.env.PREVIEW_DIR,'PVE-pinned.png')});
  assert((await page.request.put(layoutUrl,{data:before})).ok());
  await page.goto(base);
  await page.waitForSelector('body[data-shell-ready]');
  assert.equal(await page.locator('#display-idle').count(),0);
  assert.notEqual(await cursor(page.locator('#btn-edit')), 'none');
  assert.notEqual(await cursor(frame.locator('body')), 'none');
  await page.locator('.widget-unavailable-body').waitFor();
  const layout = await (await page.request.get(base + '/api/layout')).json();
  assert(layout.some(item => item.instance_id === 'missing'));
  assert(!layout.some(item => item.component_id === 'cpu_fan'));
  assert.deepEqual(external, [], 'kiosk should never need external assets');
  assert.deepEqual(errors, []);
}

async function main() {
  const data = mkdtempSync(join(tmpdir(), 'homelabos-e2e-'));
  const config = { paneCount:3, marketplaceUrl: pathToFileURL(join(root, 'marketplace/index.json')).href };
  writeFileSync(join(data, 'config.json'), JSON.stringify(config));
  writeFileSync(join(data, 'layout.json'), JSON.stringify([
    { instance_id: 'missing', component_id: 'offline_plugin', pane:0, x:9, y:0, w:1, h:1 },
    { instance_id: 'a', component_id: 'demo_app_panel', pane:0, x:0, y:0, w:1, h:1 },
    { instance_id: 'w', component_id: 'demo_widget_panel', pane:0, x:1, y:0, w:3, h:1 },
  ]));
  const child = spawn(existsSync(python) ? python : 'python', [
    '-m','uvicorn','core.app:create_app','--factory','--host','127.0.0.1','--port','0',
  ], { cwd: root, env: {...process.env, HOMELABOS_DATA_DIR:data, HOMELABOS_DEV:'true',
        HOMELABOS_APPS_DIR:join(root,'tests/fixtures/apps'),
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
