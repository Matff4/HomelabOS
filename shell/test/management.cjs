// Run with PLUGIN_ROOT pointing at the plugin catalog's plugins/ directory.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
    const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH});
    try{
        const p=await browser.newPage({viewport:{width:1280,height:320}});
        p.setDefaultTimeout(5000);
        const errors=[],commands=[];
        p.on('pageerror',e=>errors.push(e.message));
        await p.route('**/*',async r=>{
            const url=new URL(r.request().url()), parts=url.pathname.split('/');
            if(url.hostname!=='test.invalid')return r.abort();
            if(parts[1]==='sdk')return r.fulfill({body:''});
            if(parts[1]==='api'){
                const op=parts.at(-1);
                if(['operations','status'].includes(op)){
                    const clusters=[{name:'Lab',last_seen:123456,
                    storage:[{storage:'vault',status:'available',node:'node-a',disk:90,maxdisk:100}],
                    nodes:[{node:'node-a',status:'online'}],
                    guests:[{vmid:100,type:'qemu',status:'running',node:'node-a',name:'test-vm'}]
                    }];
                    return r.fulfill({json:op==='status'?clusters:{manage:true,jobs:[{action:'backup',vmid:100,type:'qemu',done:true,result:'Completed'}],clusters}});
                }
                if(op==='targets')return r.fulfill({json:[{id:'vault',free:20*2**30}]});
                commands.push([op,r.request().postDataJSON()]);
                return r.fulfill({json:{ticket:'fixture'}});
            }
            return r.fulfill({path:path.join(process.env.PLUGIN_ROOT,parts[1],'src',parts.at(-1))});
        });
        for(const [app,action] of [['management','Reboot'],['backups','Back up now']]){
            await p.goto('https://test.invalid/pve/'+app+'.html');
            await p.getByText(action,{exact:true}).first().click();
            await p.waitForSelector('dialog[open]');
            assert.match(await p.textContent('#question'),/test-vm on node-a/);
            if(app==='backups')assert.match(await p.textContent('#warning'),/vault/);
            await p.click('#cancel');
            assert.equal(commands.at(-1)[0],'prepare');
            await p.getByText(action,{exact:true}).first().click();
            await p.click('#confirm');
            await p.getByText('Task submitted.',{exact:false}).waitFor();
            assert.deepEqual(commands.at(-1),['execute',{ticket:'fixture'}]);
            assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
        }
        await p.setViewportSize({width:380,height:160});
        for(const [view,caption] of [['storage','Fullest 90%'],['tasks','Complete 1/1']]){
            await p.goto('https://test.invalid/pve/'+view+'.html');
            await p.locator('svg[aria-label="'+caption+'"]').waitFor();
            assert.equal(await p.locator('svg').count(),3);
            assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
        }
        await p.setViewportSize({width:1280,height:320});
        await p.addInitScript(()=>{
            window.portal=async r=>{
                if(r==='hosts')return [{slot:'fixture',ip:'192.0.2.1'}];
                if(r==='boot')return {event:'UEFI setup',timestamp:1700000000};
                if(r==='inventory')throw Error('Inventory timeout');
                return {power:'On'};
            };
            window.sent=[];
            window.portalStream=m=>{if(m.bytes)sent.push(Array.from(new Uint8Array(m.bytes)));};
        });
        await p.goto('https://test.invalid/vpro-amt/web.html');
        await p.getByText('Last POST · UEFI setup',{exact:false}).waitFor();
        assert.equal(await p.textContent('#state'),'On');
        for(const name of ['Power on to UEFI','Hard reset to UEFI','Power cycle to UEFI']){
            await p.click('#power');
            await p.getByText(name,{exact:true}).click();
            assert((await p.textContent('#impact')).includes('UEFI setup'));
            await p.click('#cancel');
        }
        await p.click('#toggle');
        await p.evaluate(()=>{
            const push=detail=>window.dispatchEvent(new CustomEvent('portal-frame',{detail}));
            push(JSON.stringify({width:200,height:100}));
            push(new Uint8Array([0,0,0,0,0,1,0,1,0,248]).buffer);
        });
        assert.deepEqual(await p.evaluate(()=>Array.from(document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data)),[255,0,0,255]);
        await p.keyboard.press('Delete');
        assert.equal(await p.evaluate(()=>sent.length),0);
        await p.click('#input');
        await p.keyboard.press('F12');
        assert.deepEqual(await p.evaluate(()=>sent.slice(-2)),[[4,1,0,0,0,0,255,201],[4,0,0,0,0,0,255,201]]);
        await p.click('#keyboard');
        await p.getByText('Delete',{exact:true}).click();
        await p.waitForFunction(()=>sent.length>=4);
        assert.deepEqual(await p.evaluate(()=>sent.slice(-2)),[[4,1,0,0,0,0,255,255],[4,0,0,0,0,0,255,255]]);
        await p.setViewportSize({width:1280,height:800});
        const resize=(width,height)=>p.evaluate(detail=>{
            window.dispatchEvent(new CustomEvent('portal-frame',{detail:JSON.stringify(detail)}));
        },{width,height});
        const checkFit=async()=>{
            await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            const view=await p.locator('#frame').boundingBox();
            const image=await p.locator('canvas').boundingBox();
            assert(Math.abs(image.x+image.width/2-view.x-view.width/2)<1,'Fit must center UEFI horizontally');
            assert(Math.abs(image.y+image.height/2-view.y-view.height/2)<1,'Fit must center UEFI vertically');
            assert(Math.abs(image.width-image.height*4/3)<2);
            assert(image.width<=view.width && image.height<=view.height);
        };
        await resize(1024,768);
        await checkFit();
        await p.click('#keyboard');
        assert(await p.isHidden('#keys'));
        await p.setViewportSize({width:1920,height:1080});
        await checkFit();
        await p.click('#full');
        await p.waitForFunction(()=>!!document.fullscreenElement);
        await checkFit();
        await p.click('#full');
        await p.waitForFunction(()=>!document.fullscreenElement);
        await p.setViewportSize({width:780,height:960});
        await checkFit();
        await p.setViewportSize({width:1280,height:800});
        await p.click('#keyboard');
        await resize(4096,2160);
        assert.equal(await p.inputValue('#scale'),'fit');
        await p.evaluate(()=>window.dispatchEvent(new CustomEvent('portal-frame',{detail:'{"decimated":true}'})));
        assert.equal(await p.locator('#capture,#reading,option[value=text]').count(),0);
        await p.selectOption('#scale','2');
        const display=p.locator('canvas');
        assert.equal((await display.boundingBox()).width,8192);
        await p.click('#area');
        assert.equal(await p.getAttribute('#input','aria-pressed'),'false');
        const packets=await p.evaluate(()=>sent.length);
        const overview=await display.boundingBox();
        assert(overview.width<=1280 && overview.height<800);
        const x=overview.x+overview.width/2,y=overview.y+overview.height/2;
        await p.mouse.move(x-60,y-35);
        await p.mouse.down();
        await p.mouse.move(x+60,y+35);
        assert(await p.isVisible('#region'));
        await p.mouse.up();
        assert.equal(await p.inputValue('#scale'),'region');
        const area=await display.boundingBox();
        const viewport=await p.locator('#frame').boundingBox();
        assert(area.width>8192 && Math.abs(area.x+area.width/2-(viewport.x+viewport.width/2))<20);
        await p.mouse.down();
        await p.mouse.move(x-40,y-35);
        await p.mouse.up();
        assert(Math.abs((await display.boundingBox()).x-area.x+100)<2);
        assert.equal(await p.evaluate(()=>sent.length),packets);
        await p.selectOption('#scale','1');
        assert.equal((await display.boundingBox()).width,4096);
        await p.selectOption('#scale','fit');
        await resize(800,600);
        assert.equal(await p.inputValue('#scale'),'fit');
        assert((await display.boundingBox()).height<=await p.locator('#frame').evaluate(f=>f.clientHeight));
        await p.evaluate(()=>{
            const old=portal;
            window.ops=[];
            window.portalStream=m=>ops.push(m.stream);
            window.portal=async(route,method,data)=>{
                if(route==='prepare')return {ticket:'example'};
                if(route==='power'){ops.push(route);return {job:'id'};}
                if(route==='status'&&data.job)return {accepted:true};
                return old(route);
            };
        });
        await p.click('#power');
        await p.click('[data-action=reset_uefi]');
        await p.click('#confirm');
        await p.waitForFunction(()=>window.ops.includes('open'),null,{timeout:10000});
        assert.deepEqual(await p.evaluate(()=>ops),['close','power','open']);
        await resize(800,600);
        assert.equal(await p.getAttribute('#input','aria-pressed'),'false');
        const pixel=value=>p.evaluate(v=>window.dispatchEvent(new CustomEvent('portal-frame',{
            detail:new Uint8Array([0,0,0,0,0,1,0,1,0,v]).buffer
        })),value);
        await pixel(0);
        await p.locator('#blank').waitFor({timeout:7000});
        assert.equal(await p.evaluate(()=>retryUntil),0);
        await pixel(248);
        assert(await p.isHidden('#blank'));
        await p.evaluate(()=>window.dispatchEvent(new CustomEvent('portal-frame',{detail:'closed'})));
        await p.waitForFunction(()=>ops.filter(op=>op==='open').length===2);
        assert.deepEqual(await p.evaluate(()=>ops),['close','power','open','close','open']);
        await resize(800,600);
        assert.equal(await p.getAttribute('#input','aria-pressed'),'false');
        await p.click('#toggle');
        assert(await p.isHidden('canvas'));
        assert.deepEqual(errors,[]);
        console.log('Simulated guest, backup, pixel, keyboard and disconnect tests passed');
    }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
