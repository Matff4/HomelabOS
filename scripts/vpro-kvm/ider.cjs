// One process per disc. The gateway owns the authenticated connection.
// Only length-prefixed binary redirection frames cross stdin/stdout.
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const {join} = require('node:path');
const dir = join(__dirname, 'ider');
const direct = process.argv[3] === '--direct';
function meshLink(drive) {
    const client = vm.createContext({Uint8Array, ArrayBuffer, DataView, clearInterval});
    for (const name of ['common-0.0.1.js','amt-0.2.0.js','amt-redir-ws-0.1.0.js']) {
        vm.runInContext(fs.readFileSync(join(dir,name),'utf8'),client,{filename:name});
    }
    const link = client.CreateAmtRedirect(drive, null);
    link.user = link.pass = '*';
    return link;
}
const drive = require(join(dir,'amt-ider-module.js')).CreateAmtRemoteIder();
if (drive.diskSetup(null,process.argv[2]) !== 0) process.exit(2);
drive.iderStart = 0; // Present on next boot. Never initiate a power action.
drive.ProcessBinaryData = bytes => drive.ProcessData(Buffer.from(bytes));
// Direct mode receives an already authenticated, pinned AMT stream.
const link = direct ? (drive.parent = {}) : meshLink(drive);
link.Stop = () => process.exit(1);
function send(data) {
    const payload = Buffer.from(data,'latin1');
    const header = Buffer.alloc(4);
    header.writeUInt32BE(payload.length);
    process.stdout.write(header);
    if (!process.stdout.write(payload)) process.stdin.pause();
}
process.stdout.on('drain', () => process.stdin.resume());
link.directSend = link.xxSend = send;
let pending = Buffer.alloc(0), ready = false;
if (direct) {
    // OPEN_SESSION alone does not confirm the requested drive. Inspect the
    // complete feature reply at the codec's own packet boundary (TLS splits
    // and combines packets). A failed REGS_TOGGLE must end the session.
    const processFrame = drive.ProcessDataEx;
    drive.ProcessDataEx = function () {
        const packet = drive.acc;
        const consumed = processFrame();
        if (consumed === 13 && packet[0] === 0x49 && packet[8] === 3) {
            if (packet.readUInt32LE(9) !== 1) link.Stop();
            if (!ready) send(Buffer.alloc(0));
            ready = true;
        }
        return consumed;
    };
}
process.stdin.on('end', () => process.exit(0));
process.stdin.on('data', chunk => {
    pending = Buffer.concat([pending,chunk]);
    while (pending.length >= 4) {
        const length = pending.readUInt32BE();
        if (length > 1048576) process.exit(3);
        if (pending.length < length + 4) return;
        const frame = Uint8Array.from(pending.subarray(4,length+4));
        pending = pending.subarray(4+length);
        if (direct) drive.ProcessData(Buffer.from(frame));
        else link.xxOnMessage({data:frame.buffer});
        if (!direct && !ready && drive.iderinfo) {
            ready = true;
            send(Buffer.alloc(0)); // OPEN_SESSION response received
        }
    }
});
if (direct) drive.Start();
else link.xxOnSocketConnected();
