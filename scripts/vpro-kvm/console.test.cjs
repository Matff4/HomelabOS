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
            const name = path.basename(url.pathname);
            if (name === 'iso-save') {
                assert.equal(route.request().headers()['x-iso-name'],'test.iso');
                return route.fulfill({status:204});
            }
            if (name === 'iso-read') throw Error('Browser must not read the ISO');
            const file = url.pathname.endsWith('/') ? path.join(__dirname,'index.html') :
                name === 'console.js' ? path.join(__dirname,name) : path.join(process.env.MESH_PUBLIC,name.endsWith('.css')?'styles':'scripts',name);
            return route.fulfill({path:file,headers:{'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' wss://console.test"}});
        });
        await p.addInitScript(() => {
            window.requests = [];
            window.powers = [];
            window.fetch = async (path,options) => {
                requests.push(path);
                if (path === 'appearance') return Response.json({light:true,accent:'#a6e3a1'});
                if (path === 'iso-status') return Response.json({mount:window.mount || null});
                if (path === 'iso-attach') {
                    window.mount = {name:options.body.get('name'),state:'attached',expires:new Date(Date.now()+Number(options.body.get('hours'))*3600000)};
                    return new Response(null,{status:202});
                }
                if (path === 'iso-extend') { window.mount.expires=new Date(Date.now()+48*3600000);return new Response(null,{status:204}); }
                if (path === 'iso-detach') { window.mount=null;return new Response(null,{status:204}); }
                if (path === 'login' && options.body.get('password') !== 'sample') return new Response(null,{status:401});
                if (path === 'login') { window.signed = true; return new Response(null,{status:204}); }
                if (path === 'logout') { window.signed = false; return new Response(null,{status:204}); }
                if (!window.signed) return new Response(null,{status:401});
                if (path === 'hosts' && !window.enrolled) return Response.json({enroll:true});
                if (path === 'authenticator') return Response.json({secret:'TEST-KEY'});
                if (path === 'verify') { window.enrolled = true; return new Response(null,{status:204}); }
                if (path === 'iso-list') return Response.json({images:[{name:'test.iso',size:40960}],used:40960,limit:8*2**30});
                if (path === 'hosts') return Response.json({account:'fixture',library:true,hosts:[
                    {_id:'node//a',name:'PVE-01',pwr:6,intelamt:{tls:1}},
                    {_id:'node//b',name:'PVE-02',pwr:1,intelamt:{tls:0}}
                ]});
                if (path === 'power') {
                    powers.push([options.body.get('id'),options.body.get('op')]);
                    return new Response(null,{status:202});
                }
                if (path === 'groups') return Response.json({groups:[{_id:'mesh//test',name:'Lab'}]});
                throw new Error('Unexpected request');
            };
            window.framesSent = [];
            window.WebSocket = class {
                static OPEN = 1;
                constructor(url) {
                    this.url = url;
                    window.relay = this;
                    this.readyState = 1;
                    setTimeout(() => {
                        this.onopen?.({}); this.opened = true;

                    },0);
                }
                close() { this.readyState = 3; setTimeout(() => this.onclose?.(),0); }
                receive(data) { this.onmessage({data:new Uint8Array(data).buffer}); }
                send(data) {
                    if (typeof data !== 'string') return framesSent.push([...new Uint8Array(data)]);
                    throw new Error('Unexpected control message');
                }
            };
        });
        await p.goto('https://console.test/plugins/vPro-KVM/');
        await p.waitForSelector('html.light #submit:enabled');
        assert.equal(await p.evaluate(()=>document.documentElement.style.getPropertyValue('--accent')),'#a6e3a1');
        if (process.env.PREVIEW) await p.screenshot({path:process.env.PREVIEW.replace('kvm-preview','kvm-login')});
        await p.fill('[name=username]','fixture');
        await p.fill('#signin [name=password]','incorrect');
        await p.click('#submit');
        await p.waitForSelector('#error:not(:empty)');
        await p.fill('#signin [name=password]','sample');
        await p.click('#submit');
        await p.waitForSelector('#secret:not(:empty)');
        await p.fill('#enroll input','123456');
        await p.click('#enroll .primary');
        await p.waitForSelector('#connect:enabled');
        await p.click('#settings');
        await p.click('#manage');
        await p.waitForSelector('#groups option',{state:'attached'});
        await p.click('#addhost .cancel');
        await p.selectOption('#host','node//b');
        assert(await p.isDisabled('#connect'));
        await p.selectOption('#host','node//a');
        if (process.env.PREVIEW) await p.screenshot({path:process.env.PREVIEW});
        await p.click('#power');
        await p.getByText('Reset to BIOS',{exact:true}).click();
        await p.getByText('Close',{exact:true}).click();
        assert.equal(await p.evaluate(() => requests.includes('power')),false);
        await p.click('#connect');
        assert(await p.isDisabled('#host'));
        assert.equal(await p.evaluate(() => relay.url),'wss://console.test/plugins/vPro-KVM/webrelay.ashx?p=2&host=node//a&port=16995&tls=1&serverauth=1');
        // Simulate authenticated redirection and a 800 x 600 RFB display.
        const handshake = () => p.evaluate(() => {
            relay.receive([0x41,0,0,0,0,0,0,0]);
            relay.receive(new TextEncoder().encode('RFB 003.008\n'));
            relay.receive([1,1]);
            relay.receive([0,0,0,0]);
            relay.receive([3,32,2,88,...Array(20).fill(0)]);
        });
        await handshake();
        await p.waitForSelector('#screen');
        assert.deepEqual(await p.evaluate(()=>framesSent.find(f=>f[0]===3)), [3,0,0,0,0,0,3,32,2,88]);
        assert(await p.evaluate(()=>framesSent.some(f=>f[0]===6 && f.at(-2)===2 && f.at(-1)===1)));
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
        await p.waitForTimeout(140);
        assert.deepEqual(await p.evaluate(() => framesSent.slice(-2).map(f=>[f.length,f[1]])),[[16,1],[16,0]]);
        await p.click('#keyboard');
        await p.evaluate(()=>window.dispatchEvent(new Event('blur')));
        assert.equal(await p.textContent('#input'),'Input on');
        await p.click('#shortcut');
        await p.getByText('Repeat Del · 12s',{exact:true}).click();
        await p.waitForSelector('#stopKeys');
        await p.waitForTimeout(500);
        await p.click('#stopKeys');
        const delFrames = () => p.evaluate(()=>framesSent.filter(f=>f[0]===4 && f[7]===255).map(f=>f[1]));
        const pressed = await delFrames();
        assert(pressed.length >= 4 && pressed.at(-1) === 0);
        await p.waitForTimeout(400);
        assert.deepEqual(await delFrames(),pressed);
        assert(await p.evaluate(()=>framesSent.some(f=>f.length===20 && f[0]===0 && f[4]===8)));
        await p.click('#power');
        await p.getByText('Power on to BIOS',{exact:true}).click();
        await p.getByText('Confirm power on to bios',{exact:true}).click();
        assert.deepEqual(await p.evaluate(()=>powers),[['node//a','311']]);
        // Power-on never returns pixels. Only the video socket should be replaced.
        await p.evaluate(()=>window.oldRelay = relay);
        await p.waitForFunction(()=>relay!==oldRelay && relay.opened,null,{timeout:8500});
        // A slow S5 handshake must not be killed at the former 18 second mark.
        await p.evaluate(()=>{window.realNow=Date.now; window.pendingRelay=relay; Date.now=()=>realNow()+30000;});
        await p.waitForTimeout(650);
        assert(await p.evaluate(()=>relay===pendingRelay && relay.readyState===1));
        await p.evaluate(()=>{ Date.now=realNow; });
        await handshake();
        await p.waitForSelector('#screen');
        assert.equal(await p.textContent('#input'),'Input on');
        assert.equal(await p.evaluate(()=>requests.filter(x=>x==='power').length),1);
        assert.deepEqual(await delFrames(),pressed);
        // A stable black relay should not be interrupted repeatedly during POST.
        await p.evaluate(()=>{window.oldRelay=relay; window.realNow=Date.now; Date.now=()=>realNow()+17000;});
        await p.getByText('Connected · blank frame',{exact:true}).waitFor();
        assert(await p.evaluate(()=>relay===oldRelay));
        // A visible splash must not disarm recovery for the later boot handoff.
        await p.evaluate(()=>relay.receive([0,0,0,1, 0,0,0,0,0,8,0,8,0,0,0,0,...Array(64).fill(255)]));
        await p.waitForTimeout(3300);
        await p.evaluate(()=>{ Date.now=realNow; });
        await p.evaluate(()=>{window.oldRelay = relay; relay.close();});
        await p.waitForSelector('#screen',{state:'hidden'});
        await p.click('#power');
        await p.waitForFunction(()=>relay!==oldRelay && relay.opened);
        await handshake();
        await p.getByText('Close',{exact:true}).click();
        assert.deepEqual(await p.evaluate(()=>powers),[['node//a','311']]);
        assert.equal(await p.textContent('#input'),'Input on');
        // An empty update followed by DesktopSize in the same receive buffer.
        await p.evaluate(()=>relay.receive([0,0,0,0, 0,0,0,1, 0,0,0,0, 8,0,4,56, 255,255,255,33]));
        assert.match(await p.textContent('#resolution'),/^2048 × 1080/);
        assert.match(await p.textContent('#resolution'),/8-bit · Detail unknown/);
        await p.evaluate(()=>relay.receive([3,0,0,0,0,0,0,14,...new TextEncoder().encode('\0KvmExtCmd\0'),1,2,1]));
        assert.match(await p.textContent('#resolution'),/AMT downsampling .*4096 × 2160 source/);
        assert.equal(await p.textContent('#help'),'Missing pixels?');
        const ratio = await p.evaluate(()=> {
            const c=document.querySelector('#screen'), rect=c.getBoundingClientRect();
            const parent=c.parentElement;
            if(rect.width>parent.clientWidth || rect.height>parent.clientHeight) return 0;
            return rect.width/rect.height;
        });
        assert(Math.abs(ratio-2048/1080)<.01);
        await p.evaluate(()=> {
            // One white RGB332 pixel at the bottom right corner.
            relay.receive([0,0,0,1, 7,255,4,55,0,1,0,1,0,0,0,0,255]);
        });
        assert.equal(await p.evaluate(()=>document.querySelector('#screen').getContext('2d').getImageData(2047,1079,1,1).data[3]),255);
        await p.selectOption('#scale','2');
        assert.equal((await p.locator('#screen').boundingBox()).width,4096);
        await p.selectOption('#scale','fit');
        // A compressed solid-color ZRLE tile exercises the negotiated video path.
        const zlib = require('node:zlib');
        const tile = async block => p.evaluate(bytes=>relay.receive([0,0,0,1, 0,0,0,0, 0,8,0,8,0,0,0,16,0,0,0,bytes.length,...bytes]),[...block]);
        const block = zlib.deflateRawSync(Buffer.from([1,224]), {finishFlush:zlib.constants.Z_SYNC_FLUSH});
        await tile(block);
        assert(await p.evaluate(()=>document.querySelector('#screen').getContext('2d').getImageData(1,1,1,1).data[0]>200));
        await p.click('#settings');
        await p.click('#redraw');
        assert.deepEqual(await p.evaluate(()=>framesSent.at(-1)),[3,0,0,0,0,0,8,0,4,56]);
        // Full resolution is a separate firmware-reported mode, independent of CSS zoom.
        await p.evaluate(()=> {
            relay.receive([0,0,0,1, 0,0,0,0,16,0,8,112,255,255,255,33]);
            relay.receive([3,0,0,0,0,0,0,14,...new TextEncoder().encode('\0KvmExtCmd\0'),1,1,0]);
            relay.receive([0,0,0,1, 15,255,8,111,0,1,0,1,0,0,0,0,255]);
        });
        assert.match(await p.textContent('#resolution'),/^4096 × 2160 .*AMT full detail/);
        assert.equal(await p.textContent('#help'),'Video help');
        assert.equal(await p.evaluate(()=>document.querySelector('#screen').getContext('2d').getImageData(4095,2159,1,1).data[3]),255);
        await p.click('#input');
        await p.click('#settings');
        await p.click('#depth');
        await p.waitForFunction(()=>relay.opened);
        await handshake();
        assert.equal(await p.textContent('#input'),'View only');
        assert.match(await p.textContent('#resolution'),/16-bit/);
        await tile(zlib.deflateSync(Buffer.from([1,0,248]), {finishFlush:zlib.constants.Z_SYNC_FLUSH}));
        assert(await p.evaluate(()=>document.querySelector('#screen').getContext('2d').getImageData(1,1,1,1).data[0]>200));
        if (process.env.PREVIEW) await p.screenshot({path:process.env.PREVIEW});
        await p.click('#power');
        await p.getByText('Reset to BIOS',{exact:true}).click();
        await p.getByText('Confirm reset to bios',{exact:true}).click();
        assert.deepEqual(await p.evaluate(()=>powers),[['node//a','311'],['node//a','312']]);
        await p.evaluate(()=>{Date.now=()=>realNow()+125000;});
        await p.getByText('No picture · check display',{exact:true}).waitFor();
        await p.evaluate(()=>{Date.now=realNow; window.oldRelay=relay; relay.close();});
        await p.getByText('Connect',{exact:true}).waitFor();
        assert.equal(await p.textContent('#status'),'Disconnected');
        await p.click('#connect');
        await p.waitForFunction(()=>relay!==oldRelay && relay.opened);
        await handshake();
        await p.setViewportSize({width:390,height:844});
        assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
        await p.click('#connect');
        assert(await p.isHidden('#screen'));
        assert.equal(await p.textContent('#connect'),'Connect');
        assert(await p.isEnabled('#host'));
        assert(await p.isHidden('#keys'));
        await p.click('#settings');
        await p.click('#media');
        await p.setInputFiles('#image',{name:'test.iso',mimeType:'application/octet-stream',buffer:Buffer.alloc(2048)});
        await p.click('#upload');
        await p.getByText('Saved on Pi.',{exact:false}).waitFor();
        assert.equal(await p.inputValue('#saved'),'test.iso');
        assert.equal(await p.inputValue('#duration'),'8');
        await p.click('#iso .primary');
        await p.getByText('480 min left',{exact:false}).waitFor();
        await p.click('#settings');
        await p.click('#media');
        await p.getByText('Extend to 48 hours',{exact:true}).click();
        await p.getByText('2880 min left',{exact:false}).waitFor();
        await p.click('#settings');
        await p.click('#media');
        await p.getByText('Detach ISO',{exact:true}).click();
        await p.getByText('Detach',{exact:true}).click();
        await p.selectOption('#mode','serial');
        await p.click('#connect');
        await p.waitForFunction(() => relay.opened && relay.readyState === 1);
        assert.equal(await p.evaluate(() => framesSent.at(-1)[4]),83);
        await p.evaluate(() => {
            relay.receive([0x21,...Array(22).fill(0)]);
            relay.receive([0x2a,0,0,0,0,0,0,0,5,0,108,111,103,105,110]);
        });
        await p.waitForSelector('#serial .xterm');
        assert.equal(await p.textContent('#status'),'Serial connected');
        const beforeKey = await p.evaluate(() => framesSent.length);
        await p.click('#serial');
        await p.keyboard.press('Enter');
        assert.equal(await p.evaluate(() => framesSent.length),beforeKey);
        await p.click('#input');
        await p.keyboard.press('Enter');
        assert.equal(await p.evaluate(() => framesSent.at(-1)[0]),0x28);
        await p.click('#connect');
        await p.click('#account');
        await p.click('#mfa');
        await p.getByText('Authenticator enabled',{exact:false}).waitFor();
        await p.click('#options button');
        await p.click('#account');
        await p.click('#password');
        await p.fill('#changePassword [name=current]','sample');
        await p.fill('#changePassword [name=new]','test-new-password');
        await p.fill('#changePassword [name=confirm]','test-new-different');
        await p.click('#changePassword .primary');
        await p.waitForSelector('#adminError:not(:empty)');
        await p.click('#changePassword .cancel');
        await p.click('#account');
        await p.click('#logout');
        await p.waitForSelector('#signin');
        assert(await p.isDisabled('#power'));
        assert.deepEqual(errors,[]);
        console.log('Console browser checks passed');
    } finally { await browser.close(); }
})().catch(err => {console.error(err); process.exitCode = 1; });
