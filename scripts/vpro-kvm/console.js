// MeshCentral 1.3.2 browser API. Authentication stays in the same-origin session.
(() => {
'use strict';
const $ = id => document.getElementById(id);
async function appearance() {
    try {
        const response = await fetch('appearance',{cache:'no-store'});
        if (!response.ok) return;
        const {light,accent} = await response.json();
        if (!/^#[a-f0-9]{6}$/i.test(accent)) return;
        const root = document.documentElement;
        root.classList.toggle('light',light === true);
        root.style.setProperty('--accent',accent);
    } catch { /* Keep the last host palette during a temporary outage. */ }
}
appearance();
setInterval(appearance,10000);
const host = $('host'), screen = $('screen'), dialog = $('dialog');
const powers = ['Unknown','Powered on','Sleeping','Sleeping','Deep sleep','Hibernating','Soft off','Present','Off'];
let powerPending = false;
let account = '';
let nodes = [], desk, live = false, capture = false, started, timer, pending = false;
const held = new Map(), modifiers = new Set();
let mask = 0, x = 0, y = 0;
const selected = () => nodes.find(n => n._id === host.value);
const secure = n => n && (n.intelamt.tls === 1 || n.intelamt.tls === true);


function status(label, kind = '') {
    $('status').className = kind;
    $('status').textContent = label;
}
function empty(title, detail, action, callback) {
    $('title').textContent = title;
    $('detail').textContent = detail;
    $('start').hidden = !action;
    $('start').textContent = action || '';
    $('start').onclick = callback;
}
function metadata() {
    const n = selected();
    $('info').textContent = n ? [powers[n.pwr] || 'Power unknown', n.host, n.intelamt.ver && 'ME ' + n.intelamt.ver].filter(Boolean).join('  ·  ') : '';
    $('power').disabled = powerPending || !secure(n);
    $('connect').disabled = !secure(n);
    $('depth').disabled = $('redraw').disabled = $('reopen').disabled = !live || !!terminal;
    $('connect').textContent = desk ? 'Disconnect' : boot ? 'Cancel recovery' : 'Connect';
    $('media').disabled = !secure(n) || $('library').hidden;
    $('mode').disabled = !!desk || !!boot;
    host.disabled = !!desk || !!boot || !nodes.length;
}
function preference() {
    return 'hos.input.' + JSON.stringify([account, host.value, $('mode').value]);
}
function preferredInput() {
    try { return !!account && localStorage.getItem(preference()) === 'on'; }
    catch { return false; }
}
function ready(message) {
    metadata();
    const n = selected();
    status('Disconnected');
    $('note').textContent = n ? 'Last reported state' : '';
    if (!n) return empty('No AMT hosts', 'Use Settings → Add host to enroll your first Intel AMT device.', 'Refresh', refresh);
    if (!secure(n)) return empty(n.name, 'TLS must be enabled for this controller.', 'Refresh', refresh);
    const initial = preferredInput() ? 'Input will be enabled.' : 'Starts in view-only mode.';
    if ($('mode').value === 'serial') return empty(n.name, message || initial + ' Firmware or Linux must send text to the AMT serial port.', 'Connect serial', connect);
    empty(n.name, message || ([6,8].includes(n.pwr) ? 'Last reported off. Use Power to start this host. Connecting alone will not power it on.' : 'Open the Intel AMT console. ' + initial), 'Connect to console', connect);
}
let authorized = false, media = null, generation = 0;
const admin = $('admin');
window.urlvars = {};
async function api(path, fields = {}) {
    const res = await fetch(path,{method:'POST',body:new URLSearchParams(fields),cache:'no-store',redirect:'error',
        signal:path === 'power' ? AbortSignal.timeout(20000) : undefined});
    if (res.status === 401 && path !== 'login') lock();
    if (!res.ok) throw new Error('Request failed');
    return res.status === 200 ? res.json() : {};
}
function lock() {
    generation++;
    account = '';
    closeMenus();
    pending = authorized = false;
    dialog.close();
    admin.close();
    media = null;
    nodes = [];
    host.replaceChildren();
    stop();
    document.body.classList.add('locked');
    $('discStatus').textContent='';
    $('settings').classList.remove('mounted');
    $('submit').disabled = false;
}
async function refresh(initial = false) {
    if (pending || (!authorized && initial !== true)) return;
    pending = true;
    const current = generation;
    try {
        const data = await api('hosts');
        if (current !== generation) return;
        authorized = true;
        if (data.enroll) {
            openAdmin('enroll');
            const challenge = await api('authenticator');
            if (current === generation && admin.open) $('secret').textContent = challenge.secret;
            return;
        }
        account = data.account || '';
        document.body.classList.remove('locked');
        $('library').hidden = $('upload').hidden = !data.library;
        list([data.hosts]);
        discStatus();

    } catch {
        if (current === generation) {
            if (admin.open) $('adminError').textContent = 'Could not load authenticator setup.';
            else if (!authorized) { lock(); $('error').textContent = 'Console unavailable. Please try again.'; }
            else $('note').textContent = 'Host information may be stale';
        }
    } finally { if (current === generation) pending = false; }
}
$('signin').onsubmit = async e => {
    e.preventDefault();
    $('submit').disabled = true;
    $('error').textContent = '';
    try {
        const fields = new FormData(e.target);
        e.target.elements.password.value = e.target.elements.token.value = '';
        await api('login', fields);
        await refresh(true);
    } catch {
        $('error').textContent = 'Sign-in failed. Check your username, password and current authenticator code.';
    } finally { $('submit').disabled = false; }
};
async function logout() {
    lock();
    $('submit').disabled = true;
    try { await api('logout'); $('error').textContent = ''; }
    catch { $('error').textContent = 'Could not confirm sign-out. Close the browser and retry when connected.'; }
    finally { $('submit').disabled = false; }
}
$('logout').onclick = logout;
function openAdmin(id) {
    release();
    $('adminError').textContent = '';
    for (const f of admin.querySelectorAll('form')) f.hidden = f.id !== id;
    if (!admin.open) admin.showModal();
}
admin.onclose = () => {
    if (transfer) { const xhr = transfer; transfer = null; xhr.abort(); }
    busy(false);
    $('transfer').textContent = '';
    $('saved').replaceChildren();
    $('secret').textContent = '';
    for (const f of admin.querySelectorAll('form')) f.reset();
    if (!$('enroll').hidden && authorized && document.body.classList.contains('locked')) logout();
};
for (const b of admin.querySelectorAll('.cancel')) b.onclick = () => admin.close();
$('enroll').onsubmit = async e => {
    e.preventDefault();
    try {
        await api('verify',new FormData(e.target));
        $('enroll').hidden = true;
        admin.close();
        await refresh();
    } catch { $('adminError').textContent = 'Verification failed. Enter a fresh six-digit code.'; }
};
async function groups() {
    const data = await api('groups');
    $('groups').replaceChildren(...data.groups.map(g => new Option(g.name,g._id)));
}
$('manage').onclick = async () => {
    openAdmin('addhost');
    try { await groups(); } catch { $('adminError').textContent = 'Could not load host groups.'; }
};
$('newGroup').onclick = async () => {
    const name = window.prompt('New Intel AMT group name');
    if (!name?.trim()) return;
    try { await api('new-group',{name}); await groups(); }
    catch { $('adminError').textContent = 'Could not create group. Check your permissions.'; }
};
$('addhost').onsubmit = async e => {
    e.preventDefault();
    const fields = new FormData(e.target);
    if (!fields.get('group')) { $('adminError').textContent = 'Create a group first.'; return; }
    e.target.elements.password.value = '';
    e.submitter.disabled = true;
    try {
        await api('add',fields);
        admin.close();
        await refresh();
    } catch { $('adminError').textContent = 'Check the management address, group and your permissions.'; }
    finally { e.submitter.disabled = false; }
};
$('password').onclick = () => openAdmin('changePassword');
$('changePassword').onsubmit = async e => {
    e.preventDefault();
    const fields = new FormData(e.target);
    if (fields.get('new') !== fields.get('confirm') || fields.get('new') === fields.get('current')) {
        $('adminError').textContent = 'Use a different password and make sure both copies match.';
        return;
    }
    fields.delete('confirm');
    e.submitter.disabled = true;
    try {
        await api('password',fields);
        lock();
        $('error').textContent = 'Password changed. Sign in with your new password.';
    } catch {
        $('adminError').textContent = 'Could not change password. Check the current password and password requirements.';
    } finally { e.submitter.disabled = false; e.target.reset(); }
};

let transfer;
function busy(active) {
    for (const b of $('iso').querySelectorAll('input,select,button:not(.cancel)')) b.disabled = active;
    $('removeIso').disabled = active || !$('saved').value;
}
async function library(preselect='') {
    const data = await api('iso-list');
    const choices = data.images.map(f => new Option(f.name + ' · ' + Math.ceil(f.size/1048576) + ' MiB', f.name));
    $('saved').replaceChildren(new Option('Choose a saved image',''),...choices);
    $('saved').value = preselect;
    $('removeIso').disabled = !$('saved').value;
    $('capacity').textContent = (data.used/2**30).toFixed(2) + ' / ' + data.limit/2**30 + ' GiB';
}
function transferImage(action,name,body=null) {
    const session = generation;
    $('adminError').textContent = '';
    busy(true);
    return new Promise((resolve,reject) => {
        const xhr = transfer = new XMLHttpRequest();
        xhr.open('POST','iso-'+action);
        xhr.setRequestHeader('X-ISO-Name',name);
        xhr.responseType = 'blob';
        const label = {save:'Uploading',read:'Loading',delete:'Deleting'}[action];
        $('transfer').textContent = label + '…';
        (body ? xhr.upload : xhr).onprogress = e => {
            if (e.lengthComputable) $('transfer').textContent = label + ' · ' + Math.floor(e.loaded/e.total*100) + '%';
        };
        xhr.onloadend = () => {
            if (transfer !== xhr || session !== generation) return reject(new Error('Cancelled'));
            transfer = null;
            busy(false);
            $('transfer').textContent = '';
            if (xhr.status === 401) lock();
            if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response);
            reject(new Error(({409:'Image is mounted, already exists or an upload is active.',415:'Expected an ISO 9660 image.',507:'Insufficient space in the library.'})[xhr.status] || 'Image transfer failed.'));
        };
        xhr.send(body);
    });
}
$('image').onchange = () => { $('saved').value = ''; $('removeIso').disabled = true; };
$('saved').onchange = () => { $('image').value = ''; $('removeIso').disabled = !$('saved').value; };
$('upload').onclick = async () => {
    const f = $('image').files[0];
    if (!f || !/^[a-z0-9][a-z0-9._ +()-]{0,117}\.iso$/i.test(f.name) || f.size >= 2**31 || f.size%2048) {
        $('adminError').textContent = 'Choose a local ISO under 2 GiB with a short, plain filename.';
        return;
    }
    try {
        await transferImage('save',f.name,f);
        $('image').value = '';
        await library(f.name);
        $('transfer').textContent = 'Saved on Pi. Select Attach ISO to use it.';
    } catch (err) { $('adminError').textContent = err.message; }
};
$('removeIso').onclick = async () => {
    const name = $('saved').value;
    if (!name || !confirm('Delete '+name+' from the shared recovery library?')) return;
    try { await transferImage('delete',name); await library(); }
    catch (err) { $('adminError').textContent = err.message; }
};
let awaitingMedia = false;
async function discStatus() {
    const id = host.value, token = generation;
    if (awaitingMedia || !authorized || !secure(selected()) || $('library').hidden) return;
    awaitingMedia = true;
    try {
        const {mount} = await api('iso-status',{id});
        if (token !== generation || host.value !== id) return;
        const previous = media;
        media = mount && {...mount,id};
        $('settings').classList.toggle('mounted', !!media);
        $('discStatus').textContent = media ? media.name + ' · ' + media.state + ' · ' +
            Math.max(0, Math.ceil((Date.parse(media.expires)-Date.now())/60000)) + ' min left' : '';
        if (!media && previous?.id===id && previous.state !== 'detaching') $('discStatus').textContent='ISO relay ended';
    } catch { if (authorized) $('discStatus').textContent = 'Media status unavailable'; }
    finally { awaitingMedia = false; }
}
setInterval(discStatus,5000);
async function manageMedia(action,disc) {
    try {
        await api('iso-'+action,{id:disc.id,name:disc.name});
        if (action==='detach') disc.state='detaching';
        await discStatus();
    } catch { if (authorized) menu('Media request failed','Check the current host and disc.'); }
}
$('media').onclick = async () => {
    const id=host.value;
    await discStatus();
    if (!authorized || id!==host.value) return;
    if (media?.id === id) {
        const disc = media;
        return menu(selected().name + ' · ' + disc.name,'Auto-detach at ' + new Date(disc.expires).toLocaleString() + '. Extending sets 48 hours from now.',[
            ['Extend to 48 hours',()=>manageMedia('extend',disc)],
            ['Detach ISO',()=>menu('Detach '+disc.name+'?', 'This can interrupt an installation or recovery.',[
                ['Detach',()=>manageMedia('detach',disc),'danger']]),'danger']
        ]);
    }
    $('isoTarget').textContent = 'Attach ISO · ' + selected().name;
    $('iso').dataset.host = id;
    openAdmin('iso');
    try { await library(); } catch { $('adminError').textContent = 'Could not load shared library.'; }
};
$('iso').onsubmit = async e => {
    e.preventDefault();
    const id=e.target.dataset.host, name=$('saved').value;
    if (!name || id!==host.value) { $('adminError').textContent='Select a saved ISO or save a local image first.'; return; }
    busy(true);
    try {
        await api('iso-attach',{id,name,hours:$('duration').value});
        media = {id,name,state:'connecting'};
        admin.close();
        await discStatus();
    } catch { $('adminError').textContent='Unable to attach. Check for an existing mount and retry.'; }
    finally { busy(false); }
};
function list(groups) {
    pending = false;
    const previous = host.value;
    const wasOff = [6,8].includes(selected()?.pwr);
    nodes = Object.values(groups).flatMap(group => Object.values(group))
        .filter(n => n.intelamt && n.name && /^node\/\/[\w@$-]+$/.test(n._id))
        .sort((a,b) => a.name.localeCompare(b.name));
    const next = nodes.find(n => n._id === previous);
    if (!secure(next)) {
        cancelBoot();
        dialog.close();
        if (desk) stop();
        media = null;
    }
    host.replaceChildren(...nodes.map(n => new Option(n.name,n._id)));
    if (next) host.value = previous;
    if (wasOff && next?.pwr === 1 && live && !terminal && !boot && !hasPicture()) watchBoot(false);
    if (next && !$('start').hidden && $('start').onclick === connect && secure(next)) {
        metadata();
        $('title').textContent = next.name;
        if (![6,8].includes(next.pwr) && $('detail').textContent.startsWith('Last reported off')) ready();
    }
    else if (!desk && !boot) ready();
    else metadata();
}
host.onchange = () => {
    cancelBoot();
    media=null;
    $('settings').classList.remove('mounted');
    $('discStatus').textContent='';
    ready();
    discStatus();
};
setInterval(() => { if (!admin.open) refresh(); },20000);
window.addEventListener('focus', () => { if (!admin.open) refresh(); });
window.addEventListener('pagehide', lock);
window.addEventListener('pageshow', event => { if (event.persisted) refresh(true); });

// MeshCentral 1.3.2 RFB adapter. Keep the upstream files shared with MeshCentral intact.
// Intel AMT can carry a full 4096 × 2160 frame at 8 bits per pixel.
let depth = 1;
function configureVideo(video) {
    video.bpp = depth;
    $('depth').textContent = depth === 1 ? 'Use 16-bit color' : 'Use 8-bit detail';
    video.decimationMode = 1; // Ask AMT to preserve fine text even at high resolutions.
    video.useZLib = true;
    // The pinned decoder requires this callback to parse extension replies.
    video.onKvmData = () => {};
    video.kvmExtChanged = cmd => {
        if (cmd === 1 && desk?.m === video) layoutVideo();
    };
    // Start() resets the pinned inflater to expect a zlib header. AMT may
    // instead begin directly with a raw DEFLATE block. Decide once per stream.
    const start = video.Start;
    video.Start = () => {
        start();
        const inflater = video.inflate;
        const inflate = inflater.inflate.bind(inflater);
        inflater.inflate = data => {
            const header = (data.charCodeAt(0) << 8) | data.charCodeAt(1);
            if ((header & 0x0f00) !== 0x0800 || header > 0x78ff || header % 31 !== 0)
                inflater.inflateReset(-15);
            inflater.inflate = inflate;
            return inflate(data);
        };
    };
    const send = video.send, decode = video.ProcessBinaryData;
    let first = true, idleRequest;
    video.send = packet => {
        if (packet.charCodeAt(0) === 3) clearTimeout(idleRequest);
        if (packet.charCodeAt(0) === 3 && first) {
            first = false;
            packet = packet[0] + '\0' + packet.slice(2); // Initial request must include unchanged pixels.
        }
        send(packet);
    };
    video.ProcessBinaryData = bytes => {
        decode(bytes);
        // An update containing zero rectangles strands the decoder at 100.
        // Consume any following messages already in the same WebSocket frame.
        if (video.state !== 100) return;
        const buffered = !!video.acc?.byteLength;
        do {
            video.state = 4;
            if (video.acc?.byteLength) decode(new Uint8Array(0));
        } while (video.state === 100);
        if (!buffered && !video.acc && video.state === 4) {
            clearTimeout(idleRequest);
            idleRequest = setTimeout(() => {
                if (desk?.m === video && live && video.state === 4 && !video.acc)
                    requestFrame(true);
            },100);
        }
    };
}
function requestFrame(incremental = false) {
    if (!live || terminal || !screen.width || !screen.height) return;
    desk.m.send(String.fromCharCode(3,Number(incremental),0,0,0,0) +
        ShortToStr(screen.width) + ShortToStr(screen.height));
}
const viewport = screen.parentElement;
function layoutVideo() {
    if (screen.hidden || !screen.width || !screen.height) return;
    const mode = $('scale').value;
    const fit = mode === 'fit';
    viewport.style.overflow = fit ? 'hidden' : 'auto';
    const scale = fit ? Math.min(viewport.clientWidth/screen.width,viewport.clientHeight/screen.height) : Number(mode);
    screen.style.width = Math.floor(screen.width*scale) + 'px';
    screen.style.height = Math.floor(screen.height*scale) + 'px';
    const reduced = desk?.m.kvmExt?.decimationState;
    $('resolution').classList.toggle('reduced',reduced === 1);
    $('help').textContent = reduced === 1 ? 'Missing pixels?' : 'Video help';
    $('resolution').textContent = screen.width + ' × ' + screen.height + ' · ' + Math.round(100*scale) + '% · ' +
        (depth*8) + '-bit · ' + (reduced === 1 ? `AMT downsampling (${screen.width*2} × ${screen.height*2} source)` : reduced === 0 ? 'AMT full detail' : 'Detail unknown');
    if (fit) viewport.scrollTo(0,0);
}
new ResizeObserver(layoutVideo).observe(viewport);

// Recover the video connection only. Never replay a power command or touch IDER.
let boot;
function cancelBoot() {
    clearInterval(boot?.timer);
    boot = null;
}
function hasPicture() {
    // Sample only during boot, locally. Never persist or transmit the console image.
    const probe = document.createElement('canvas');
    probe.width = 256;
    probe.height = 144;
    const ctx = probe.getContext('2d');
    ctx.drawImage(screen,0,0,probe.width,probe.height);
    return ctx.getImageData(0,0,probe.width,probe.height).data.some((v,i) => i%4!==3 && v>16);
}
function reopenVideo() {
    if (!desk || terminal) return;
    stop(undefined,true);
    connect();
}
function relayEnded(message) {
    // Drop held keys locally. The socket may already have gone away.
    const wasLive = live;
    live = false;
    // A blank 800 × 600 placeholder may drop every 30 s. It must not
    // restart an expired recovery window forever.
    if (!boot && wasLive && authorized && !terminal && secure(selected()) &&
        (!desk.recoveryExhausted || hasPicture()))
        watchBoot(false);
    if (!boot || boot.id !== host.value || terminal || boot.retries >= 10) return stop(message);
    boot.picture = false;
    boot.retryAt = Date.now() + Math.min(8000,1000 * (boot.retries + 1));
    stop(undefined,true);
    status('Waiting for video','wait');
    empty(selected().name,'Video dropped. Retrying automatically. Power controls remain available.',
        'Cancel recovery', () => stop());
}
function watchBoot(clearOld = true) {
    cancelBoot();
    const id = host.value;
    if (!desk || terminal) return;
    const since = Date.now();
    const state = boot = {id,retries:0,picture:false,retryAt:since+5000};
    if (live && clearOld) screen.getContext('2d').clearRect(0,0,screen.width,screen.height);
    requestFrame();
    let nextDraw = since+1500;
    state.timer = setInterval(() => {
        if (state !== boot) return;
        const now = Date.now();
        if (!authorized || id !== host.value || terminal) return cancelBoot();
        if (now-since >= 120000) {
            cancelBoot();
            if (!desk || !live) return stop('Video recovery timed out. Check host power and reconnect.');
            if (!state.picture && hasPicture()) state.picture = true;
            if (!state.picture) {
                desk.recoveryExhausted = true;
                status('No picture · check display','wait');
            }
            return metadata();
        }
        // Keep watching for relay loss after POST, GRUB and OS mode changes.
        // Leave static screens alone once a picture arrives.
        if (state.picture) return;
        if (live && now >= nextDraw) {
            if (hasPicture()) {
                state.picture = true;
                state.blankRetry = false;
                return status('Connected','live');
            }
            status('Connected · blank frame','wait');
            nextDraw = now+3000;
            // Keep a responsive black relay alive through POST. Replacing it
            // every few seconds can drop input right when setup becomes visible.
            if (now < state.retryAt || state.blankRetry) requestFrame();
        }
        if (now < state.retryAt || repeatUntil || state.retries >= 10) return;
        if (live && state.blankRetry) return;
        // The controller can take a minute to negotiate TLS from S5.
        // Leave an in-progress handshake to its own timeout or socket close.
        if (desk && !live) return;
        if (live) state.blankRetry = true;
        state.retries++;
        state.retryAt = now+12000;
        if (desk) reopenVideo();
        else connect();
    },500);
}
$('depth').onclick = () => {
    if (!live || terminal) return;
    depth = depth === 1 ? 2 : 1;
    cancelBoot();
    reopenVideo();
};
$('redraw').onclick = () => requestFrame();
$('reopen').onclick = () => { cancelBoot(); reopenVideo(); };

function closeMenus() {
    for (const panel of document.querySelectorAll('.pop:popover-open')) panel.hidePopover();
}
for (const trigger of document.querySelectorAll('[popovertarget]')) {
    const panel = trigger.popoverTargetElement;
    panel.onbeforetoggle = e => {
        if (e.newState !== 'open') return;
        release();
        const rect = trigger.getBoundingClientRect();
        panel.style.right = Math.max(6, Math.min(innerWidth-222, innerWidth-rect.right))+'px';
        panel.style.top = Math.min(innerHeight-panel.childElementCount*48-20,rect.bottom+6)+'px';
    };
    panel.addEventListener('click', closeMenus, true);
}
window.addEventListener('resize',closeMenus);
$('mfa').onclick = () => menu('Multi-factor authentication','Authenticator enabled for ' + account +
    '. An authenticator code is required at sign-in. Contact your administrator before changing devices.');

let terminal, resize, serialHint;
function serialModule() {
    terminal = new Terminal({disableStdin:true,scrollback:3000,fontSize:15,theme:{background:'#000000',foreground:'#e4e6f4'}});
    const fit = new FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.onData(text => {
        if (!live || !capture || !terminal || desk?.protocol !== 1) return;
        const bytes = new TextEncoder().encode(text);
        // Keep writes small for the AMT serial buffer.
        for (let i=0;i<bytes.length;i+=128) desk.send(String.fromCharCode(...bytes.subarray(i,i+128)));
    });
    terminal.open($('serial'));
    resize = new ResizeObserver(() => { if (terminal && !$('serial').hidden) fit.fit(); });
    resize.observe($('serial'));
    return {
        protocol:1,
        xxStateChange() {},
        ProcessBinaryData(bytes) {
            if (!bytes.length || !terminal) return;
            clearTimeout(serialHint);
            $('resolution').textContent = 'Receiving serial data';
            terminal.write(new Uint8Array(bytes));
        }
    };
}
$('mode').onchange = () => { cancelBoot(); ready(); };
function stop(message, recovering = false) {
    if (!recovering) {
        cancelBoot();
        closeMenus();
    }
    clearTimeout(serialHint);
    resize?.disconnect();
    terminal?.dispose();
    terminal = resize = null;
    $('serial').hidden = true;
    $('serial').replaceChildren();
    clearInterval(timer);
    input(false);
    const old = desk;
    desk = null;
    live = false;
    if (old) {
        old.onStateChanged = null;
        // Suppress upstream's automatic TLS 1.0 retry, also on early cancel.
        if (old.socket) old.socket.onclose = old.socket.onmessage = old.socket.onopen = null;
        old.Stop();
    }
    screen.hidden = true;
    viewport.style.overflow = 'auto';
    screen.width = 0;
    $('empty').hidden = false;
    $('resolution').textContent = '';
    $('resolution').classList.remove('reduced');
    $('help').textContent = 'Video help';
    $('scale').disabled = $('input').disabled = true;
    ready(message);
}
function connect() {
    const n = selected();
    if (desk || !secure(n)) return;
    try {
        const serial = $('mode').value === 'serial';
        const video = serial ? serialModule() : CreateAmtRemoteDesktop('screen');
        if (!serial) configureVideo(video);
        const relay = desk = CreateAmtRedirect(video, null);
        started = Date.now();
        metadata();
        status('Connecting','wait');
        empty(n.name,serial ? 'Opening Intel AMT Serial over LAN…' : 'Opening the encrypted Intel AMT video relay…','Cancel', () => stop());
        timer = setInterval(() => {
            const seconds = Math.floor((Date.now() - started)/1000);
            $('note').textContent = (live ? 'Session ' : 'Waiting for AMT · ') + Math.floor(seconds/60) + 'm ' + seconds%60 + 's';
            if (!live && seconds >= 120) stop('AMT timed out. Check power, TLS redirection and the network before retrying.');
        },1000);
        video.onScreenSizeChange = () => {
            if (desk !== relay) return;
            // MeshCentral 1.3.2 passes the original ServerInit dimensions on resize.
            video.ScreenWidth = screen.width;
            video.ScreenHeight = screen.height;
            relay.recoveryExhausted = false;
            if (boot) {
                boot.picture = false;
                boot.retryAt = Math.max(boot.retryAt,Date.now()+5000);
            }
            delete video.kvmExt.decimationState;
            video.sendKvmExtCmd(1);
            layoutVideo();
        };
        relay.onStateChanged = (_,state) => {
            if (desk !== relay) return;
            if (state === 0) return relayEnded('Session ended. Check host power, permissions and AMT redirection.');
            if (state !== 3) return;
            live = true;
            metadata();
            $('empty').hidden = true;
            if (serial) {
                $('serial').hidden = false;
                $('input').disabled = false;
                status('Serial connected','live');
                input(preferredInput());
                serialHint = setTimeout(() => {
                    $('resolution').textContent = 'No data yet. Check host serial redirection or enable input and press Enter.';
                },6000);
                return;
            }
            screen.hidden = false;
            $('scale').disabled = $('input').disabled = false;
            layoutVideo();
            input(preferredInput());
            status('Connected','live');
        };
        relay.Start(n._id,16995,'*','*',1);
        relay.socket.onclose = () => {
            if (desk === relay) relayEnded('Relay closed. Check AMT power, TLS and KVM availability.');
        };
    } catch { stop('Console client unavailable. Check the session and client version.'); }
}
$('connect').onclick = () => desk || boot ? stop() : connect();
$('scale').onchange = () => { layoutVideo(); if (capture) screen.focus(); };
$('full').onclick = async () => {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
    catch { $('note').textContent = 'Fullscreen unavailable'; }
};

function menu(title, description, choices = []) {
    release();
    $('heading').textContent = title;
    $('description').textContent = description;
    $('options').replaceChildren();
    for (const [label,action,style] of [['Close'],...choices]) {
        const button = document.createElement('button');
        button.textContent = label;
        button.className = style || '';
        button.onclick = () => { dialog.close(); action?.(); };
        $('options').append(button);
    }
    if (!dialog.open) dialog.showModal();
}
$('help').onclick = () => desk?.m.kvmExt?.decimationState === 1 ?
    menu('AMT is skipping pixels', 'AMT is halving both dimensions before the image reaches the browser. Zoom cannot restore missing strokes. Try a larger host console font, a 1920 × 1080 host mode or an HDMI emulator limited to 1080p. These changes apply on the managed machine.') :
    menu('Blank or unreadable video?',
    'Check host power and connect the HDMI emulator before boot. For small text use 8-bit detail and 100% or 200% zoom. If AMT reports downsampling, use a 1080p host display mode or 1080p-only emulator. Zoom cannot restore missing pixels. Refresh or reconnect video under Settings.');
$('power').onclick = () => {
    const n = selected();
    if (!secure(n) || powerPending) return;
    const actions = [['Power on',302],['Power on to BIOS',311],['Reset to BIOS',312],['Reset',310],['Hard off',308]];
    menu('Power · ' + n.name,'Last reported state — ' + (powers[n.pwr] || 'Unknown') + '. Verify the host before continuing.',
        actions.map(([label,op]) => {
            const bios = op === 311 || op === 312;
            const start = op === 302 || op === 311;
            const warning = (start ? ' will receive a power-on request. Use only if powered off.' :
                ' may immediately interrupt guests and lose unsaved data.') +
                (bios ? ' AMT will request BIOS/UEFI setup for this boot only. Firmware support is required.' : '');
            return [label,() => menu(label + ' ' + n.name + '?', (n.host || n.name) + warning, [
                ['Confirm ' + label.toLowerCase(),async () => {
                    if (powerPending || selected()?._id !== n._id || !secure(selected())) return;
                    const current = generation;
                    powerPending = true;
                    cancelBoot();
                    if (op === 308 && !terminal) stop();
                    if (bios && !desk && $('mode').value === 'video') connect();
                    if (op !== 308 && desk && !terminal) watchBoot();
                    metadata();
                    try {
                        await api('power',{id:n._id,op});
                        if (current !== generation || host.value !== n._id) return;
                        if (boot) status(label + ' requested' + (boot.picture ? '' : ' · waiting for video'),'wait');
                        else menu('Power request sent','Verify the resulting power state before retrying.');
                    } catch {
                        if (current === generation && authorized) menu('Request unconfirmed','Check permissions and host state before retrying.');
                    } finally {
                        powerPending = false;
                        metadata();
                    }
                },'danger']
            ]), start ? '' : 'danger'];
        }));
};

function pointer() {
    desk.m.send(String.fromCharCode(5,mask) + ShortToStr(x) + ShortToStr(y));
}
let moveFrame = 0;
function release() {
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    stopRepeat();
    endTap();
    if (capture && live && desk?.protocol === 2) {
        for (const k of [...held.values()].reverse()) desk.m.sendkey(k,0);
        if (mask) { mask = 0; pointer(); }
    }
    mask = 0;
    held.clear();
    modifiers.clear();
    for (const b of $('keys').querySelectorAll('[aria-pressed]')) b.ariaPressed = 'false';
}
function input(enabled) {
    release();
    capture = live && enabled;
    $('input').ariaPressed = String(capture);
    $('input').textContent = capture ? 'Input on' : 'View only';
    $('keyboard').disabled = $('shortcut').disabled = !capture || !!terminal;
    $('keys').hidden = true;
    $('keyboard').ariaPressed = 'false';
    if (terminal) {
        terminal.options.disableStdin = !capture;
        if (capture) terminal.focus();
    } else if (capture && !dialog.open && !admin.open) screen.focus({preventScroll:true});
}
$('input').onclick = () => {
    input(!capture);
    try { if (account) localStorage.setItem(preference(),capture ? 'on' : 'off'); } catch {}
};
$('keyboard').onclick = () => {
    release();
    $('keys').hidden = !$('keys').hidden;
    $('keyboard').ariaPressed = String(!$('keys').hidden);
    screen.focus({preventScroll:true});
};
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
screen.onblur = release;
screen.oncontextmenu = e => e.preventDefault();
function mouse(e) {
    if (!capture || !live) return;
    if (e.type === 'pointerdown') { stopRepeat(); endTap(); screen.focus({preventScroll:true}); screen.setPointerCapture(e.pointerId); }
    const rect = screen.getBoundingClientRect();
    const pos = (a,size) => Math.max(0,Math.min(size-1,Math.floor(a*size)));
    x = pos((e.clientX-rect.left)/rect.width,screen.width);
    y = pos((e.clientY-rect.top)/rect.height,screen.height);
    mask = (e.buttons & 1) | ((e.buttons & 2)<<1) | ((e.buttons & 4)>>1);
    if (e.type === 'pointermove') {
        // Coalesce high-rate motion only. Never delay mouse buttons or key events.
        if (!moveFrame) moveFrame = requestAnimationFrame(() => {
            moveFrame = 0;
            if (live && capture) pointer();
        });
        return;
    }
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    pointer();
}
screen.onpointermove = screen.onpointerdown = screen.onpointerup = mouse;
screen.onpointercancel = release;
screen.onwheel = e => {
    if (!capture) return;
    e.preventDefault();
    mouse(e);
    const saved = mask;
    mask |= e.deltaY < 0 ? 8 : 16;
    pointer();
    mask = saved;
    pointer();
};
const symbols = {Esc:0xff1b,Tab:0xff09,Enter:0xff0d,Backspace:0xff08,Del:0xffff,Space:32,
    Home:0xff50,End:0xff57,'←':0xff51,'↑':0xff52,'→':0xff53,'↓':0xff54,
    Shift:0xffe1,Ctrl:0xffe3,Alt:0xffe9,Super:0xffeb,PageUp:0xff55,PageDown:0xff56,Insert:0xff63};
const names = {Escape:'Esc',Control:'Ctrl',Meta:'Super',Delete:'Del',ArrowLeft:'←',ArrowRight:'→',ArrowUp:'↑',ArrowDown:'↓'};
for (let i=1;i<=12;i++) symbols['F'+i] = 0xffbd+i;
const symbol = label => symbols[label] || (label.length === 1 ? label.charCodeAt(0) : 0);
screen.onkeydown = e => {
    if (!capture) return;
    e.preventDefault();
    stopRepeat();
    endTap();
    if (e.ctrlKey && e.altKey && e.key === 'Delete') return confirmReset();
    const k = symbol(names[e.key] || e.key);
    if (!k || k > 255 && e.key.length === 1 || e.repeat) return;
    held.set(e.code,k);
    desk.m.sendkey(k,1);
};
screen.onkeyup = e => {
    if (!capture) return;
    e.preventDefault();
    if (held.has(e.code)) desk.m.sendkey(held.get(e.code),0);
    held.delete(e.code);
};
let tap = null, repeatTimer, repeatUntil = 0;
function endTap() {
    if (!tap) return;
    const {relay,codes,timer} = tap;
    tap = null;
    clearTimeout(timer);
    if (relay === desk && live) relay.m.sendkey(codes.slice().reverse().map(k => [k,0]));
}
function tapKeys(keys) {
    if (!live || !capture || terminal) return;
    endTap();
    const codes = keys.map(symbol);
    desk.m.sendkey(codes.map(k => [k,1]));
    // Firmware polls the virtual keyboard. Make the press observable across polls.
    tap = {relay:desk,codes,timer:setTimeout(endTap,90)};
}
function chord(keys) {
    release();
    tapKeys(keys);
    if (capture) screen.focus({preventScroll:true});
}
function stopRepeat() {
    clearInterval(repeatTimer);
    repeatUntil = 0;
    $('stopKeys').hidden = true;
}
function repeatDel() {
    if (!live || !capture || terminal || document.hidden) return;
    release();
    repeatUntil = Date.now()+12000;
    $('stopKeys').hidden = false;
    const tick = () => {
        if (!capture || !live || Date.now() >= repeatUntil || document.hidden) return release();
        $('stopKeys').textContent = 'Stop Del · ' + Math.ceil((repeatUntil-Date.now())/1000) + 's';
        tapKeys(['Del']);
    };
    repeatTimer = setInterval(tick,350);
    tick();
}
$('stopKeys').onclick = release;
function confirmReset() {
    const target = desk;
    menu('Send Ctrl+Alt+Del to ' + selected().name + '?','This may immediately reboot the host.',[
        ['Send keys',() => { if (desk === target) chord(['Ctrl','Alt','Del']); },'danger']]);
}
$('shortcut').onclick = () => menu('Shortcuts · ' + selected().name,'Send a key sequence to the remote console.',[
    ...['Esc','F2','F11','F12','Del','Alt+Tab','Ctrl+Alt+F2'].map(label => [label,() => chord(label.split('+'))]),
    ['Repeat Del · 12s',repeatDel],
    ['Ctrl+Alt+Del',confirmReset,'danger']]);
for (const labels of ['Esc F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 Del','1 2 3 4 5 6 7 8 9 0 - = Backspace',
    'Tab q w e r t y u i o p [ ] \\', "a s d f g h j k l ; ' Enter", 'Shift z x c v b n m , . / ↑ End','Ctrl Super Alt Space Home ← ↓ →']) {
    const row = document.createElement('div');
    row.className = 'row';
    for (const label of labels.split(' ')) {
        const b = document.createElement('button');
        b.textContent = label.length === 1 ? label.toUpperCase() : label;
        if (label.length > 3) b.className = label === 'Space' ? 'space' : 'wide';
        const modifier = ['Shift','Ctrl','Alt','Super'].includes(label);
        if (modifier) b.ariaPressed = 'false';
        b.onclick = () => {
            if (!capture) return;
            if (modifier) {
                if (modifiers.has(label)) modifiers.delete(label); else modifiers.add(label);
                b.ariaPressed = String(modifiers.has(label));
            } else if (label === 'Del' && modifiers.has('Ctrl') && modifiers.has('Alt')) confirmReset();
            else chord([...modifiers,label]);
        };
        row.append(b);
    }
    $('keys').append(row);
}
refresh(true);
})();
