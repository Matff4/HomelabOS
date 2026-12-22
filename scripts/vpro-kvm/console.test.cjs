// Run with Playwright and MESH_PUBLIC pointing to MeshCentral 1.3.2's public directory.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
(async () => {
    const browser = await chromium.launch({executablePath:process.env.BROWSER_PATH});
    try {
        const p = await browser.newPage({viewport:{width:1280,height:720}});
        p.setDefaultTimeout(4000);
        const errors = [];
        p.on('pageerror', e => { errors.push(e); console.error(e); });
        await p.route('**/*', route => {
            const url = new URL(route.request().url());
            const file = url.pathname.startsWith('/scripts/') ?
                path.join(process.env.MESH_PUBLIC,url.pathname) :
                path.join(__dirname,url.pathname.endsWith('/') ? 'index.html' : 'console.js');
            return route.fulfill({path:file,headers:{'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src wss://console.test"}});
        });
        await p.addInitScript(() => {
            window.requests = [];
            window.framesSent = [];
            window.WebSocket = class {
                static OPEN = 1;
                constructor(url) {
                    this.url = url;
                    if (url.endsWith('control.ashx')) window.ctrl = this;
                    else window.relay = this;
                    this.readyState = 1;
                    setTimeout(() => {
                        this.onopen?.({});
                        if (this === window.ctrl) this.onmessage({data:'{"action":"userinfo"}'});
                    },0);
                }
                close() { this.readyState = 3; setTimeout(() => this.onclose?.(),0); }
                receive(data) { this.onmessage({data:new Uint8Array(data).buffer}); }
                send(data) {
                    if (typeof data !== 'string') return framesSent.push([...new Uint8Array(data)]);
                    const m = JSON.parse(data);
                    requests.push(m);
                    if (m.action === 'nodes') this.onmessage({data:JSON.stringify({action:'nodes',nodes:{lab:[
                        {_id:'node//a',name:'PVE-01',pwr:6,intelamt:{tls:1}},
                        {_id:'node//b',name:'PVE-02',pwr:1,intelamt:{tls:0}}
                    ]}})});
                }
            };
        });
        await p.goto('https://console.test/plugins/vPro-KVM/');
        await p.waitForSelector('#connect:enabled');
        await p.selectOption('#host','node//b');
        assert(await p.isDisabled('#connect'));
        await p.selectOption('#host','node//a');
        if (process.env.PREVIEW) await p.screenshot({path:process.env.PREVIEW});
        await p.click('#power');
        await p.getByText('Power on',{exact:true}).click();
        await p.getByText('Close',{exact:true}).click();
        assert.equal(await p.evaluate(() => requests.some(m => m.action === 'poweraction')),false);
        await p.click('#connect');
        assert(await p.isDisabled('#host'));
        assert.equal(await p.evaluate(() => relay.url),'wss://console.test/plugins/vPro-KVM/webrelay.ashx?p=2&host=node//a&port=16995&tls=1&serverauth=1');
        // Simulate authenticated redirection and a 1024 x 768 RFB display.
        await p.evaluate(() => {
            relay.receive([0x41,0,0,0,0,0,0,0]);
            relay.receive(new TextEncoder().encode('RFB 003.008\n'));
            relay.receive([1,1]);
            relay.receive([0,0,0,0]);
            relay.receive([4,0,3,0,...Array(20).fill(0)]);
        });
        await p.waitForSelector('#screen');
        assert.equal(await p.textContent('#status'),'Connected');
        const count = await p.evaluate(() => framesSent.length);
        await p.click('#screen');
        await p.keyboard.press('a');
        assert.equal(await p.evaluate(() => framesSent.length),count);
        await p.click('#input');
        await p.click('#screen');
        assert.equal(await p.evaluate(() => framesSent.at(-1)[0]),5);
        await p.keyboard.down('Control');
        await p.click('#keyboard');
        assert.deepEqual(await p.evaluate(() => framesSent.slice(-2).map(f => f[1])),[1,0]);
        await p.locator('#keys').getByText('Ctrl',{exact:true}).click();
        await p.locator('#keys').getByText('A',{exact:true}).click();
        assert.equal(await p.evaluate(() => framesSent.at(-1).length),32);
        await p.setViewportSize({width:390,height:844});
        assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
        await p.click('#connect');
        assert(await p.isHidden('#screen'));
        assert(await p.isHidden('#keys'));
        await p.evaluate(() => ctrl.close());
        await p.waitForSelector('#login');
        assert(await p.isDisabled('#power'));
        assert.deepEqual(errors,[]);
        console.log('Console browser checks passed');
    } finally { await browser.close(); }
})().catch(err => {console.error(err); process.exitCode = 1; });
