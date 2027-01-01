'use strict';
const $ = id=>document.getElementById(id);
let theme = {accent:'#89b4fa',light:false};
let port, account, active, video, generation=0, pending=false;
const icons = {
    desktop_windows:'M3 4h18v13H3z M8 21h8 M12 17v4 M7 9l2 2-2 2 M12 13h4',
    hub:'M9 3h6v5H9z M3 16h6v5H3z M15 16h6v5h-6z M12 8v4 M6 16v-4h12v4',
    balance:'M12 3v17 M5 6h14 M8 21h8 M5 6l-4 9h8z M19 6l-4 9h8z',
    apps:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z'
};
function clear() {
    document.body.classList.remove('direct');
    generation++;
    active=account=null;
    video?.close();video=null;
    port?.close(); port=null;
    $('workspace').replaceChildren(); $('grid').replaceChildren();
    $('account').textContent=$('secret').textContent='';
    $('apps').hidden=$('app').hidden=$('logout').hidden=$('enroll').hidden=true;
    $('auth').hidden=$('signin').hidden=false;
    $('signin').reset(); $('enroll').reset();
}
async function request(path,method='GET',body,headers={}) {
    const res=await fetch(path,{method,body,redirect:'error',cache:'no-store',
        headers:typeof body==='string'?{'Content-Type':'application/json'}:headers,signal:AbortSignal.timeout(body instanceof File?900000:22000)});
    if (res.status===401) {
        clear();
        throw Error(path==='/portal/login'?'Check your username, password and authenticator code.':'Sign in again to continue.');
    }
    if (!res.ok) {
        if(path.startsWith('/plugins/vpro-amt/api/iso-')){
            const reasons={400:'Choose a sector-aligned ISO under 2 GiB with a simple .iso filename.',403:'Check the selected AMT host.',404:'Image or storage service unavailable.',409:'The image already exists, is in use, or the drive has changed. Refresh and retry.',415:'The file is missing its ISO 9660 signature.',507:'Check free space and the 8 GiB library limit.'};
            throw Error(reasons[res.status]||'ISO service unavailable.');
        }
        const data=await res.json().catch(()=>({}));
        throw Error(typeof data.detail==='string' ? data.detail : 'Request failed. Check service availability and permissions.');
    }
    return [202,204].includes(res.status)?null:res.json();
}
async function appearance(){
    try {
        theme=await request('/portal/appearance');
        document.documentElement.classList.toggle('light',theme.light);
        document.documentElement.style.setProperty('--accent',theme.accent);
        port?.postMessage({theme});
    } catch {}
}
function address(app) {
    return '/plugins/'+(app.id==='vpro-kvm'?'vPro-KVM':app.id)+'/';
}
function tile(app) {
    const a=document.createElement('a');
    a.className='card'; a.href=address(app);
    a.innerHTML='<div class="row"><svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg><span aria-hidden="true">↗</span></div><h2></h2><p></p>';
    a.querySelector('path').setAttribute('d',icons[app.icon]||icons.apps);
    a.querySelector('h2').textContent=app.name;
    a.querySelector('p').textContent=app.description;
    return a;
}
function open(app) {
    if (active===app.id) return;
    active=app.id;
    document.body.classList.toggle('direct',app.id==='vpro-amt');
    $('app').hidden=false;
    $('heading').textContent=app.name;
    const iframe=document.createElement('iframe');
    iframe.title=app.name;
    iframe.sandbox='allow-scripts allow-forms';
    if(app.id==='vpro-amt')iframe.allowFullscreen=true;
    iframe.src=address(app)+'view';
    iframe.onload=()=>{
        if (active!==app.id) return;
        port?.close();
        const channel=new MessageChannel();
        const current=port=channel.port1;
        current.onmessage=async({data})=>{
            if (current!==port || !data) return;
            if (data.stream && app.id==='vpro-amt'){
                if(data.stream==='close'){video?.close();video=null;}
                if(data.stream==='open' && /^[a-z0-9-]{1,32}$/.test(data.slot)){
                    video?.close();
                    const socket=video=new WebSocket('wss://'+location.host+'/plugins/vpro-amt/screen?slot='+data.slot);
                    socket.binaryType='arraybuffer';
                    socket.onmessage=e=>{
                        if(socket!==video)return;
                        current.postMessage({stream:e.data},e.data instanceof ArrayBuffer?[e.data]:[]);
                    };
                    socket.onclose=()=>{if(socket===video){video=null;current.postMessage({stream:'closed'});}};
                }
                if(data.stream==='input' && video?.readyState===1 && data.bytes instanceof ArrayBuffer)
                    video.send(data.bytes);
                return;
            }
            if (Number.isFinite(data.height)) {
                if(app.id==='vpro-amt')return;
                iframe.style.height=Math.min(3000,Math.max(340,data.height+12))+'px';return;
            }
            const {id,route,method,body}=data;
            if (!Number.isSafeInteger(id) || typeof route!=='string') return;
            if(app.id==='vpro-amt' && /^iso-(list|save|delete|attach|extend|detach)$/.test(route)){
                try {
                    const path=address(app)+'api/'+route;
                    let result;
                    if(route==='iso-list')result=await request(path);
                    else if(route==='iso-save'||route==='iso-delete'){
                        const upload=route==='iso-save';
                        if(upload && !(body instanceof File))throw Error('Choose an ISO file.');
                        result=await request(path,'POST',upload?body:null,{'X-ISO-Name':body.name});
                    }else{
                        result=await request(path,'POST',new URLSearchParams({id:body.slot,name:body.name,hours:body.hours||'8'}));
                    }
                    current.postMessage({id,body:result});
                }catch(e){current.postMessage({id,error:e.message});}
                return;
            }
            if (!Object.hasOwn(app.routes||{},route) ||
                !app.routes[route].includes(method)) return;
            try {
                const result=await request(address(app)+'api/'+route,method,
                    ['POST','PUT'].includes(method)?JSON.stringify(body):undefined);
                current.postMessage({id,body:result});
            } catch(e) { current.postMessage({id,error:e.message}); }
        };
        // A sandbox without allow-same-origin has an opaque origin.
        iframe.contentWindow.postMessage({type:'portal'},'*',[channel.port2]);
        current.postMessage({theme});
    };
    $('workspace').replaceChildren(iframe);
}
async function refresh(){
    const stamp=generation;
    const session=await request('/portal/session');
    if(stamp!==generation) return;
    $('notice').textContent='';
    $('logout').hidden=false;
    if(session.enroll){
        $('auth').hidden=$('enroll').hidden=false; $('signin').hidden=true;
        const setup=await request('/portal/authenticator','POST',new URLSearchParams());
        if(stamp===generation) $('secret').textContent=setup.secret;
        return;
    }
    if(account && session.account!==account){location.reload();return;}
    account=session.account;
    $('account').textContent=account; $('auth').hidden=true; $('secret').textContent='';
    if(location.pathname==='/'){
        $('apps').hidden=false;
        $('grid').replaceChildren(...session.apps.map(tile));
        if(!session.apps.length) $('grid').textContent='No web apps available for this account.';
    }else{
        const chosen=session.apps.find(app=>address(app)===location.pathname);
        if (!chosen){location.replace('/');return;}
        open(chosen);
    }
}
async function submit(e){
    e.preventDefault();
    const form=e.target, button=form.querySelector('button');
    const data=new URLSearchParams(new FormData(form));
    form.reset(); button.disabled=true; pending=true;
    try {
        await request(form.id==='signin'?'/portal/login':'/portal/verify','POST',data);
        await refresh();
    } catch(error){$('notice').textContent=error.message;}
    finally{button.disabled=pending=false;}
}
$('signin').onsubmit=$('enroll').onsubmit=submit;
$('logout').onclick=async()=>{
    clear();
    try {await request('/portal/logout','POST',new URLSearchParams());location.replace('/');}
    catch {$('notice').textContent='Sign-out unconfirmed. Close the browser and retry.';}
};
function check(){
    if(pending)return;
    appearance();
    refresh().catch(error=>{
        if(error.message!=='Sign in again to continue.') $('notice').textContent=error.message;
    });
}
window.addEventListener('pageshow',e=>{if(e.persisted){clear();check();}});
window.addEventListener('focus',()=>{if(account)check();});
setInterval(()=>{if(account)check();},30000);
check();
