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
            window.portal=async r=>r==='hosts'?[{slot:'fixture',ip:'192.0.2.1'}]:{power:'On',model:'Test',kvm:'6'};
            window.sent=[];
            window.portalStream=m=>{if(m.bytes)sent.push(Array.from(new Uint8Array(m.bytes)));};
        });
        await p.goto('https://test.invalid/vpro-amt/web.html');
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
        await p.click('#toggle');
        assert(await p.isHidden('canvas'));
        assert.deepEqual(errors,[]);
        console.log('Simulated guest, backup, pixel, keyboard and disconnect tests passed');
    }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
