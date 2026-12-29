// Isolated browser checks for the packaged app. Never call a live DHCP service.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');

async function main() {
  const bundle = path.resolve(__dirname,'../../marketplace/releases/dhcp-1.0.0.tar.gz');
  const js = fs.readFileSync(path.resolve(__dirname,'../dist/sdk/homelabos-sdk.js'));
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:336}});
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    const state = {config:null,network:'192.0.2.10/24',running:false,enabled:false,leases:[]};
    let confirmations = 0;
    await page.route('**/*',route=>{
      const req=route.request(), url = new URL(req.url());
      if (url.pathname==='/sdk/homelabos-sdk.js') return route.fulfill({body:js,contentType:'text/javascript'});
      if (url.pathname.startsWith('/src/')) {
        const name = url.pathname.slice(1);
        const body = execFileSync('tar',['-xOf',bundle,name]);
        return route.fulfill({body,contentType:{'.js':'text/javascript','.css':'text/css','.html':'text/html'}[path.extname(name)]});
      }
      if (!url.pathname.startsWith('/api/plugins/dhcp/')) return route.abort();
      assert.equal(req.headers()['x-homelabos'],'console');
      if (url.pathname.endsWith('/prepare')) {
        const data=req.postDataJSON();
        if (data.action==='save') state.config=data.config;
        else return route.fulfill({json:{token:'test'}});
      }
      if (url.pathname.endsWith('/confirm')) {
        confirmations++;
        state.enabled=state.running=!state.running;
      }
      return route.fulfill({json:state});
    });
    await page.goto('http://127.0.0.1:8000/src/index.html?theme=light&accent=green');
    await page.locator('html.light').waitFor();
    await page.getByText('Stopped',{exact:true}).waitFor();
    assert(await page.isDisabled('#toggle'));
    for (const [name,val] of Object.entries({start:'192.0.2.100',end:'192.0.2.199',gateway:'192.0.2.1',dns:'192.0.2.2',minutes:'10'}))
      await page.fill('input[name="'+name+'"]',val);
    await page.click('#save');
    await page.getByText('Saved on the Pi.',{exact:false}).waitFor();
    assert.equal(state.config.minutes,10);
    assert.equal(state.running,false);
    assert.equal(await page.textContent('#capacity'),'100 addresses');
    assert(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight && document.documentElement.scrollWidth<=innerWidth));
    await page.click('#toggle');
    await page.click('#cancel');
    assert.equal(confirmations,0);
    await page.click('#toggle');
    await page.click('#confirm');
    await page.getByText('Running',{exact:true}).waitFor();
    await page.click('#toggle');
    await page.click('#confirm');
    await page.getByText('Stopped',{exact:true}).waitFor();
    assert.equal(confirmations,2);
    assert.deepEqual(errors,[]);
    console.log('Passed DHCP pool, mobile-height layout, start, cancel and stop checks');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
