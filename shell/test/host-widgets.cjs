// Run with PLUGIN_ROOT set to the marketplace plugins directory.
const {chromium}=require('playwright');
const path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH});
 try{
  const page=await browser.newPage({viewport:{width:963,height:200}});
  page.setDefaultTimeout(4500);
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  let pve={quorate:true,name:'Matff-Homelab',nodes:[{name:'pve-01',id:'1',online:true},{name:'pve-02',id:'2',online:true}]};
  const peers=[{ip:'192.0.2.1',id:'1'},{ip:'192.0.2.2',id:'2'}];
  let witness={watch:null,status:{clusters:1,groups:{'Matff-Homelab':peers}}};
  const stats={uptime_seconds:324963,cpu_percent:31.6,mem_percent:10.7};
  const fan={rpm:3254,temp_c:56.478,duty:54,manual:null};
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url()),id=url.pathname;
    if(id==='/')return r.fulfill({contentType:'text/html',body:'<style>body{display:flex;gap:12px;margin:0;background:#11111b}section{border-radius:11px;overflow:hidden;background:#1e1e2e}h3{margin:0;background:#45475a;color:#cdd6f4;font:600 15px/35px system-ui;padding-left:14px}iframe{display:block;border:0;width:310px;height:165px}</style>'+['cpu-fan','uptime','qdevice'].map((p,i)=>'<section><h3>'+['CPU Fan','Uptime','QDevice'][i]+'</h3><iframe src="/'+p+'/src/widget.html?kiosk=true&accent=green"></iframe></section>').join('')});
    if(id==='/sdk/homelabos-sdk.js')return r.fulfill({contentType:'application/javascript',body:"window.HomelabOS={getConfig:()=>({title:'Host uptime'}),subscribe:(name,fn)=>window.dispatchStats=fn};document.documentElement.style.setProperty('--accent','#a6e3a1');"});
    if(id.endsWith('/quorum'))return r.fulfill({json:pve});
    if(id.endsWith('/witness'))return r.fulfill({json:witness});
    if(id.endsWith('/stats'))return r.fulfill({json:stats});
    if(id.startsWith('/api/plugins/cpu-fan/')){
      if(id.endsWith('/control')){fan.manual=r.request().postDataJSON().duty;writes.push(fan.manual);}
      return r.fulfill({json:fan});
    }
    return r.fulfill({path:path.join(process.env.PLUGIN_ROOT,id.slice(1))});
  });
  await page.goto('http://127.0.0.1/');
  const [f,u,q]=page.frames().slice(1);
  await f.getByText('3254').waitFor();
  await u.locator('#days').getByText('3').waitFor();
  await q.getByText('Quorate',{exact:true}).waitFor();
  assert.match(await q.innerText('#health'),/2\/2/);
  await u.evaluate(s=>{
    let now=0;
    Object.defineProperty(performance,'now',{value:()=>now});
    for(let i=0;i<31;i++){
      now+=2000;
      dispatchStats({...s,uptime_seconds:300000+i*2,cpu_percent:15+i*19%36});
    }
    window.expire=()=>{now+=11000;tick();};
  },stats);
  assert.match(await u.getAttribute('#line','d'),/ L/);
  const resize=async(w,h)=>page.evaluate(([w,h])=>{
    document.querySelectorAll('iframe').forEach((el,i)=>{el.style.width=(i===1&&h<100?190:w)+'px';el.style.height=h+'px';});
  },[w,h]);
  for(const light of [false,true]){
    await page.evaluate(light=>{
      for(const e of document.querySelectorAll('section')){
        e.style.background=light?'#eff1f5':'#1e1e2e';
        e.querySelector('h3').style.cssText=light?'background:#dce0e8;color:#303549':'';
        const root=e.querySelector('iframe').contentDocument.documentElement;
        root.classList.toggle('light',light);
        root.style.setProperty('--accent-ink',light?'#3c6550':'#a6e3a1');
      }
    },light);
    for(const [w,h] of [[310,165],[273,140],[285,65],[270,48],[480,238]]){
      await resize(w,h);
      for(const frame of [f,u,q]){
        const bad=await frame.evaluate(()=>[...document.querySelectorAll('button,small,strong,b,#mode,#health,#detail,svg')].filter(el=>{
           const r=el.getBoundingClientRect();
           return r.width&&r.height&&(r.x<-.5||r.y<-.5||r.bottom>innerHeight+.5||r.right>innerWidth+.5);
        }).map(el=>el.id||el.tagName));
        assert.deepEqual(bad,[],frame.url()+' '+h+'px: '+bad);
      }
      if(w===310&&process.env.PREVIEW)await page.screenshot({path:process.env.PREVIEW+(light?'-light':'')+'.png'});
    }
  }
  await resize(310,165);
  await f.getByText('75%',{exact:true}).click();
  await f.getByText('Manual · 75%').waitFor();
  await f.getByText('Auto',{exact:true}).click();
  await f.getByText('Automatic PWM').waitFor();
  assert.deepEqual(writes,[75,null]);
  await f.evaluate(()=>render({fault:'No tach pulses',rpm:0,duty:100,temp_c:48,manual:null}));
  assert.equal(await f.innerText('#mode'),'No tach pulses');
  await u.evaluate(()=>expire());
  await u.getByText('Host stats unavailable').waitFor();
  const state=async(w,p)=>q.evaluate(([w,p])=>{display(w,p);return [document.querySelector('#state').textContent,document.querySelector('#health').textContent];},[w,p]);
  assert.equal((await state(witness,{...pve,quorate:false}))[0],'No quorum');
  assert.equal((await state(witness,null))[0],'Quorum unknown');
  assert.deepEqual(await state(null,pve),['Quorate','Witness unavailable']);
  assert.deepEqual(await state({...witness,watch:{cluster:'other'}},pve),['Quorum unknown','Cluster names differ']);
  const offline={...pve,nodes:[pve.nodes[0],{...pve.nodes[1],online:false}]};
  assert.match((await state(witness,offline))[1],/Node offline/);
  peers.pop();
  assert.deepEqual(await state(witness,pve),['Quorate','Witness · 1/2 connected']);
  assert.deepEqual(errors,[]);
  console.log('Witness, quorum, fan, uptime and responsive theme checks passed');
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
