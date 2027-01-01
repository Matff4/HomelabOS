// Run from the gateway directory after installing the pinned library files.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const {join} = require('node:path');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync(join(os.tmpdir(),'test-disc-'));
const file = join(dir,'fixture.iso');
const contents = Buffer.alloc(20*2048,0x71);
contents.write('CD001',32769);
fs.writeFileSync(file,contents);
const direct=process.argv.includes('--direct');
const child = spawn(process.execPath,[join(__dirname,'ider.cjs'),file,...(direct?['--direct']:[])],{stdio:['pipe','pipe','inherit']});
const timer = setTimeout(()=>child.kill(),5000);
let pending=Buffer.alloc(0),phase=direct?4:0;
function send(frame){
    const header=Buffer.alloc(4);
    header.writeUInt32BE(frame.length);
    child.stdin.write(Buffer.concat([header,Buffer.from(frame)]));
}
child.stdout.on('data',data=>{
    pending=Buffer.concat([pending,data]);
    while(pending.length>=4){
        const len=pending.readUInt32BE();
        if(pending.length<4+len)return;
        const b=pending.subarray(4,4+len);
        pending=pending.subarray(4+len);
        switch(phase++){
            case 0:assert.equal(b.subarray(4).toString(),'IDER');send([0x11,...Array(12).fill(0)]);break;
            case 1:assert.equal(b[0],0x13);send([0x14,0,0,0,0,1,0,0,0,4]);break;
            case 2:{
                assert.equal(b[4],4);
                const challenge=[3,...Buffer.from('lab'),3,...Buffer.from('abc'),4,...Buffer.from('auth')];
                send([0x14,1,0,0,4,challenge.length,0,0,0,...challenge]);break;
            }
            case 3:assert.equal(b[4],4);send([0x14,0,0,0,4,0,0,0,0]);break;
            case 4:{
                assert.equal(b[0],0x40);
                const open=Buffer.alloc(30);open[0]=0x41;open[17]=open[19]=8;send(open);break;
            }
            case 5:{
                assert.equal(b[0],0x48);
                assert.equal(b[9],9);
                if(direct){
                    const reply=Buffer.from([0x49,0,0,0,1,0,0,0,3,1,0,0,0]);
                    send(reply.subarray(0,8));send(reply.subarray(8));
                }
                break;
            }
            case 6:{
                assert.equal(len,0);
                const read=Buffer.alloc(28);
                read[0]=0x50;read[4]=direct?2:1;read[14]=0xb0;read[16]=0x28;read[21]=16;read[24]=1;
                send(read);break;
            }
            case 7:
                assert.equal(b[0],0x54);
                assert(b.subarray(-2048).equals(contents.subarray(32768,34816)));
                child.stdin.end();break;
        }
    }
});
child.on('close',code=>{
    clearTimeout(timer);
    fs.unlinkSync(file);fs.rmdirSync(dir);
    assert.equal(code,0);assert.equal(phase,8);
    console.log('IDER handshake and ISO sector read passed');
});
