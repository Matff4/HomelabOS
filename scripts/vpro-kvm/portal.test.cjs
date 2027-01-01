// Called from TestPortalBrowser with a temporary loopback TLS server.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');

(async()=>{
    const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH});
    try{
        const page=await browser.newPage({ignoreHTTPSErrors:true});
        page.setDefaultTimeout(6000);
        const errors=[];
        page.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
        page.on('console',msg=>{if(msg.type()==='error')console.error(msg.text());});
        const base=process.argv[2];
        await page.goto(base);
        for(const [name,value] of Object.entries({username:'demo',password:'example',token:'123456'})){
            await page.fill('[name='+name+']',value);
        }
        await page.click('#signin button');
        await page.waitForSelector('#grid .card');
        assert.equal(await page.locator('.card').count(),4);
        assert.equal((await page.request.get(base+'/plugins/vPro-KVM/',{maxRedirects:0})).status(),200);
        assert.equal((await page.context().cookies()).length,1);
        await page.click('[href="/plugins/pve/"]');
        const frame=page.frameLocator('iframe');
        await frame.getByText('No cluster connected.').waitFor();
        await frame.getByText('Configuration Instructions',{exact:true}).click();
        await frame.getByText('VM.PowerMgmt',{exact:false}).first().waitFor();
        await frame.locator('[name=manage]').check();
        await frame.locator('html.light').waitFor();
        const submit=async fields=>{
            for(const [key,val] of Object.entries(fields))await frame.locator('[name='+key+']').fill(val);
            await frame.locator('#save').click();
        };
        await submit({name:'demo',url:'https://example.net',token_id:'user@pve!monitor',secret:'example'});
        await frame.getByText('Connected · 2 nodes · 12 guests').waitFor();
        assert.equal(await frame.locator('[name=secret]').inputValue(),'');
        await frame.locator('#remove').click();
        await frame.locator('#forget').click();
        await frame.getByText('Connection removed.').waitFor();
        await page.click('.back');
        await page.setViewportSize({width:390,height:840});
        await page.click('[href="/plugins/qdevice/"]');
        await frame.getByText('192.0.2.3:5403').waitFor();
        await frame.getByText('Configuration Instructions',{exact:true}).click();
        await frame.getByText('pvecm qdevice setup 192.0.2.3').waitFor();
        await submit({cluster:'lab-1',first:'192.0.2.1',second:'192.0.2.2'});
        await frame.locator('#peers').getByText('Connected',{exact:true}).waitFor();
        assert.match(await frame.locator('#ssh').innerText(),/root@192\.0\.2\.3 hostname/);
        assert.match(await frame.locator('aside').innerText(),/dev vmbr0 src 192\.0\.2\.10/);
        await page.click('.back');
        await page.click('[href="/plugins/vpro-amt/"]');
        await frame.locator('#media').click();
        const iso=Buffer.alloc(20*2048);
        iso.write('CD001',32769);
        await frame.locator('#file').setInputFiles({name:'Recovery 1.iso',mimeType:'application/octet-stream',buffer:iso});
        await frame.locator('#upload').click();
        await frame.getByText('Upload complete.').waitFor();
        assert.equal(await frame.locator('#images').inputValue(),'Recovery 1.iso');
        assert.equal(await frame.locator('#attach').textContent(),'Attach for 8 hours');
        await frame.locator('#long').check();
        assert.equal(await frame.locator('#attach').textContent(),'Attach for 48 hours');
        await frame.locator('#removeImage').click();
        await frame.locator('#yes').click();
        await frame.locator('#images:disabled').waitFor();
        await frame.locator('#mediaClose').click();
        const logout=page.waitForResponse(r=>r.url()===base+'/portal/logout');
        await page.click('#logout');
        assert.equal((await logout).status(),204);
        await page.waitForURL(base+'/',{waitUntil:'commit'});
        await page.waitForSelector('#signin');
        assert.equal((await page.request.get(base+'/plugins/qdevice/api/witness')).status(),401);
        assert.deepEqual(errors,[]);
    }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
