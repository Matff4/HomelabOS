// MeshCentral 1.3.2 browser API. Authentication stays in the same-origin session.
(() => {
'use strict';
const $ = id => document.getElementById(id);
const host = $('host'), screen = $('screen'), dialog = $('dialog');
const powers = ['Unknown','Powered on','Sleeping','Sleeping','Deep sleep','Hibernating','Soft off','Present','Off'];
let control, nodes = [], desk, live = false, capture = false, started, timer, pending = false;
const held = new Map(), modifiers = new Set();
let mask = 0, x = 0, y = 0;
const selected = () => nodes.find(n => n._id === host.value);
const secure = n => n && (n.intelamt.tls === 1 || n.intelamt.tls === true);
const send = data => control.send(JSON.stringify(data));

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
    $('power').disabled = !secure(n);
    $('connect').disabled = !secure(n);
    $('connect').textContent = desk ? 'Disconnect' : 'Connect';
    host.disabled = !!desk || !nodes.length;
}
function ready(message) {
    metadata();
    const n = selected();
    status('Disconnected');
    $('note').textContent = n ? 'MeshCentral · last reported state' : '';
    if (!n) return empty('No AMT hosts', 'Add an Intel AMT device in MeshCentral, then refresh this list.', 'Refresh', refresh);
    if (!secure(n)) return empty(n.name, 'Enable TLS on this device in MeshCentral, then refresh.', 'Refresh', refresh);
    empty(n.name, message || ([6,8].includes(n.pwr) ? 'Last reported off. Use Power to start this host. Connecting alone will not power it on.' : 'Open the Intel AMT console in view-only mode. Enable input when you’re ready.'), 'Connect to console', connect);
}
function refresh() {
    if (pending || control?.readyState !== WebSocket.OPEN) return;
    pending = true;
    send({action:'nodes', skip:0});
}
function list(groups) {
    pending = false;
    const previous = host.value;
    nodes = Object.values(groups).flatMap(group => Object.values(group))
        .filter(n => n.intelamt && n.name && /^node\/\/[\w@$-]+$/.test(n._id))
        .sort((a,b) => a.name.localeCompare(b.name));
    const next = nodes.find(n => n._id === previous);
    if (!secure(next)) {
        dialog.close();
        if (desk) stop();
    }
    host.replaceChildren(...nodes.map(n => new Option(n.name,n._id)));
    if (next) host.value = previous;
    if (next && !$('start').hidden && $('start').onclick === connect && secure(next)) {
        metadata();
        $('title').textContent = next.name;
        if (![6,8].includes(next.pwr) && $('detail').textContent.startsWith('Last reported off')) ready();
    }
    else if (!desk) ready();
    else metadata();
}
function session() {
    $('login').hidden = true;
    empty('Opening console','Checking your MeshCentral session…');
    status('Checking session','wait');
    const ws = control = new WebSocket('wss://' + location.host + '/control.ashx');
    pending = false;
    const timeout = setTimeout(() => { ws.close(); }, 15000);
    ws.onmessage = event => {
        if (ws !== control) return;
        let m;
        try { m = JSON.parse(event.data); } catch { return; }
        if (m.action === 'userinfo') refresh();
        if (m.action === 'nodes' && m.nodes) { clearTimeout(timeout); list(m.nodes); }
        if (m.action === 'ping') send({action:'pong'});
        if (m.action === 'close') ws.close();
    };
    ws.onclose = () => {
        clearTimeout(timeout);
        if (ws !== control) return;
        dialog.close();
        nodes = [];
        host.replaceChildren();
        stop();
        $('login').hidden = false;
        status('Session unavailable');
        empty('Sign in to continue','Open MeshCentral in a new tab. After signing in, return here and check the session.', 'Check session',session);
    };
}
host.onchange = () => ready();
setInterval(refresh,20000);
window.addEventListener('focus', () => { if (!$('login').hidden) session(); else refresh(); });
window.addEventListener('pagehide', () => { stop(); control.close(); });
window.addEventListener('pageshow', event => { if (event.persisted) session(); });

function stop(message) {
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
    screen.width = 0;
    $('empty').hidden = false;
    $('resolution').textContent = '';
    $('scale').disabled = $('input').disabled = true;
    ready(message);
}
function connect() {
    const n = selected();
    if (desk || !secure(n)) return;
    try {
        const video = CreateAmtRemoteDesktop('screen');
        const relay = desk = CreateAmtRedirect(video, null);
        started = Date.now();
        metadata();
        status('Connecting','wait');
        empty(n.name,'Opening the encrypted Intel AMT video relay…','Cancel', () => stop());
        timer = setInterval(() => {
            const seconds = Math.floor((Date.now() - started)/1000);
            $('note').textContent = (live ? 'Session ' : 'Waiting for AMT · ') + Math.floor(seconds/60) + 'm ' + seconds%60 + 's';
            if (!live && seconds >= 120) stop('AMT timed out. Check power, TLS redirection and the network before retrying.');
        },1000);
        video.onScreenSizeChange = (_,w,h) => {
            if (desk !== relay) return;
            screen.style.setProperty('--ratio',w/h);
            $('resolution').textContent = w + ' × ' + h;
        };
        relay.onStateChanged = (_,state) => {
            if (desk !== relay) return;
            if (state === 0) return stop('Session ended. Check host power, permissions and AMT redirection.');
            if (state !== 3) return;
            live = true;
            $('empty').hidden = true;
            screen.hidden = false;
            $('scale').disabled = $('input').disabled = false;
            status('Connected','live');
        };
        relay.Start(n._id,16995,'*','*',1);
        relay.socket.onclose = () => {
            if (desk === relay) stop('Relay closed. Check AMT power, TLS and KVM availability.');
        };
    } catch { stop('Console client unavailable. Check the MeshCentral session and client version.'); }
}
$('connect').onclick = () => desk ? stop() : connect();
$('scale').onclick = () => { $('scale').textContent = screen.classList.toggle('fit') ? '1:1' : 'Fit'; };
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
$('help').onclick = () => menu('Connected with a black screen?', 'Check host power first. For headless boots, enable display emulation in firmware if available, or leave an HDMI EDID emulator attached to the integrated display output before the next planned boot. Reconnecting cannot initialize a powered-down GPU.');
$('power').onclick = () => {
    const n = selected();
    if (!secure(n)) return;
    menu('Power · ' + n.name,'Last reported state — ' + (powers[n.pwr] || 'Unknown') + '. Verify the host before continuing.',
        [['Power on',302],['Reset',310],['Hard off',308]].map(([label,actiontype]) => [label,() =>
            menu(label + ' ' + n.name + '?', (n.host || n.name) + (actiontype === 302 ? ' will receive a power-on request.' : ' may immediately interrupt guests and lose unsaved data.'), [
                ['Confirm ' + label.toLowerCase(),() => {
                    if (selected()?._id !== n._id || !secure(selected()) || control.readyState !== WebSocket.OPEN) return;
                    send({action:'poweraction',nodeids:[n._id],actiontype});
                    menu('Request sent to MeshCentral','Verify the resulting power state. Delivery to the controller is not confirmed.');
                },'danger']
            ]), actiontype === 302 ? '' : 'danger']));
};

function pointer() {
    desk.m.send(String.fromCharCode(5,mask) + ShortToStr(x) + ShortToStr(y));
}
function release() {
    if (capture && live) {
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
    $('keyboard').disabled = $('shortcut').disabled = !capture;
    $('keys').hidden = true;
    $('keyboard').ariaPressed = 'false';
    if (capture) screen.focus();
}
$('input').onclick = () => input(!capture);
$('keyboard').onclick = () => {
    release();
    $('keys').hidden = !$('keys').hidden;
    $('keyboard').ariaPressed = String(!$('keys').hidden);
};
window.addEventListener('blur', () => input(false));
screen.onblur = release;
screen.oncontextmenu = e => e.preventDefault();
function mouse(e) {
    if (!capture || !live) return;
    if (e.type === 'pointerdown') { screen.focus(); screen.setPointerCapture(e.pointerId); }
    const rect = screen.getBoundingClientRect();
    const pos = (a,size) => Math.max(0,Math.min(size-1,Math.floor(a*size)));
    x = pos((e.clientX-rect.left)/rect.width,screen.width);
    y = pos((e.clientY-rect.top)/rect.height,screen.height);
    mask = (e.buttons & 1) | ((e.buttons & 2)<<1) | ((e.buttons & 4)>>1);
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
function chord(keys) {
    if (!live || !capture) return;
    const codes = keys.map(symbol);
    desk.m.sendkey([...codes.map(k => [k,1]),...codes.reverse().map(k => [k,0])]);
    release();
}
function confirmReset() {
    const target = desk;
    menu('Send Ctrl+Alt+Del to ' + selected().name + '?','This may immediately reboot the host.',[
        ['Send keys',() => { if (desk === target) chord(['Ctrl','Alt','Del']); },'danger']]);
}
$('shortcut').onclick = () => menu('Shortcuts · ' + selected().name,'Send a key sequence to the remote console.',[
    ...['Esc','F2','F11','F12','Del','Alt+Tab','Ctrl+Alt+F2'].map(label => [label,() => chord(label.split('+'))]),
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
session();
})();
