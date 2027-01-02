// Set PLUGIN_ROOT to the plugins directory, BROWSER_PATH to a Chromium executable.
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 400 } });
    page.setDefaultTimeout(4000);
    const errors = [],
      writes = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const size = 2 ** 40;
    const task = {
      id: 3,
      name: 'Photos',
      source: ['tank/photos'],
      target: 'offsite/photos',
      direction: 'PUSH',
      enabled: true,
      state: 'FINISHED',
    };
    const data = {
      online: true,
      configured: true,
      manage: true,
      system: { hostname: 'nas', version: '25.10.10' },
      tasks: [task],
      storage: {
        pools: [
          {
            name: 'tank',
            healthy: true,
            status: 'ONLINE',
            size: 24 * size,
            free: 8 * size,
            allocated: 16 * size,
          },
        ],
        members: [{ name: 'sdc', pool: 'tank', status: 'ONLINE', errors: [0, 0, 0] }],
      },
      datasets: [
        'tank',
        'tank/media',
        'tank/photos',
        'tank/docs',
        'tank/work',
        'tank/test',
        'tank/<svg onload=alert()>',
      ].map((name, i) => ({ name, used: (16 * size) / 2 ** i, own: size, available: 8 * size })),
      disks: [{ name: 'sdc', model: 'ST8000', size: 8 * size }],
      alerts: [],
      temps: { sdc: 38 },
      das: {
        slots: Array.from({ length: 8 }, (_, i) =>
          i === 4
            ? null
            : {
                model: 'WDC WD80EFAX',
                device: 'sd' + String.fromCharCode(i + 99),
                gb: 8001,
                celsius: 33 + i,
                phy: i,
                suffix: 'A13C',
              },
        ),
        fans: [{ rpm: 1270 }, { rpm: 1240 }],
        hba: 51,
      },
      network: ['enp1s0', 'enp2s0'].map((name) => ({
        name,
        rx: 124000000,
        tx: 12000000,
        link: 'UP',
        points: Array.from({ length: 60 }, (_, i) => [12 + 9 * Math.sin(i / 5), 4 + 2 * Math.cos(i)]),
      })),
    };
    const cards = [
      ['bays', '8Bay DAS', 4, 3, 1, 1],
      ['pools', 'Storage pools', 4, 2, 5, 1],
      ['datasets', 'Datasets', 4, 2, 9, 1],
      ['network', 'NAS traffic', 4, 1, 5, 3],
      ['health', 'Disk health', 3, 1, 9, 3],
    ];
    await page.route('**/*', (r) => {
      const url = new URL(r.request().url()),
        id = url.pathname;
      if (id === '/')
        return r.fulfill({
          contentType: 'text/html',
          body:
            '<style>body{display:grid;grid-template-columns:repeat(12,1fr);grid-template-rows:repeat(3,1fr);gap:10px;padding:12px;margin:0;height:340px;box-sizing:border-box;background:#11111b;color:#cdd6f4;font:15px system-ui}article{background:#1e1e2e;border-radius:10px;overflow:hidden}h3{margin:0;background:#45475a;padding-left:13px;font:600 15px/35px system-ui}iframe{display:block;width:100%;height:calc(100% - 35px);border:0}</style>' +
            cards
              .map(
                ([name, title, w, h, x, y]) =>
                  '<article style="grid-area:' +
                  y +
                  '/' +
                  x +
                  '/span ' +
                  h +
                  '/span ' +
                  w +
                  '"><h3>' +
                  title +
                  '</h3><iframe src="/truenas/src/' +
                  name +
                  '.html"></iframe></article>',
              )
              .join(''),
        });
      if (id === '/sdk/homelabos-sdk.js')
        return r.fulfill({
          contentType: 'application/javascript',
          body: "window.HomelabOS={getConfig:()=>({})};document.documentElement.style.setProperty('--accent','#a6e3a1');",
        });
      if (id.endsWith('/status')) return r.fulfill({ json: data });
      if (id.startsWith('/api/')) {
        writes.push(r.request().postDataJSON());
        return r.fulfill({ json: id.endsWith('prepare') ? { task, token: 'one-use' } : { job: 13 } });
      }
      return r.fulfill({ path: path.join(process.env.PLUGIN_ROOT, id.slice(1)) });
    });
    const base = 'http://127.0.0.1/';
    await page.goto(base);
    const [rack, pool, dataset, net, health] = page.frames().slice(1);
    await pool.getByText('67%').waitFor();
    await rack.getByText('7 of 8 bays').waitFor();
    await net.getByText(/992 Mb/).waitFor();
    await dataset.getByText('tank/docs').waitFor();
    await health.getByText('ZFS online').waitFor();
    if (process.env.PREVIEW) await page.screenshot({ path: process.env.PREVIEW + '.png' });
    for (const frame of page.frames().slice(1)) {
      assert.equal(
        await frame.evaluate(() => document.querySelector('main').scrollWidth <= innerWidth),
        true,
        frame.url(),
      );
    }
    await rack.getByLabel('Bay 4').click();
    await rack.getByText(/Empty/).waitFor();
    await net.locator('select').selectOption('enp2s0');
    await page.goto(base + 'truenas/src/app.html?theme=light');
    await page.locator('.card').first().waitFor();
    if (process.env.PREVIEW) await page.screenshot({ path: process.env.PREVIEW + '-app.png' });
    for (const [tab, txt] of [
      ['Pools', 'Allocated'],
      ['Datasets', 'Own data'],
      ['Disk health', 'ST8000'],
      ['SMART', 'No active alerts'],
      ['Traffic', '992 Mb'],
      ['8Bay', 'of 8 bays'],
      ['Replication', 'Run…'],
    ]) {
      await page.locator('nav').getByText(tab, { exact: true }).click();
      await page.getByText(txt).first().waitFor();
    }
    await page.getByText('Run…').click();
    await page.getByText('Run now').waitFor();
    await page.getByText('Cancel').click();
    assert.deepEqual(writes, [{ id: 3 }]);
    await page.getByText('Run…').click();
    await page.getByText('Run now').click();
    await page.getByText(/Job 13/).waitFor();
    assert.deepEqual(writes, [{ id: 3 }, { id: 3 }, { token: 'one-use' }]);
    await page.addInitScript(() => {
      window.portal = async (route, method, data) => {
        if (method === 'PUT') window.sent = data;
        return method === 'PUT' ? { pools: 1 } : { configured: false };
      };
    });
    await page.goto(base + 'truenas/src/web.html');
    await page.locator('[name=url]').fill('https://nas.example');
    await page.locator('[name=secret]').fill('temporary-test-key');
    await page.locator('[name=manage]').check();
    await page.locator('#save').click();
    await page.getByText(/Key saved/).waitFor();
    assert.equal(await page.inputValue('[name=secret]'), '');
    assert.equal(await page.evaluate(() => sent.manage), true);
    assert.deepEqual(errors, []);
    console.log('TrueNAS dashboard, app, confirmation and portal form OK');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
