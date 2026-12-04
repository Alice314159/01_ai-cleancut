const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('mobile/android/assets/offline.html','utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
new vm.Script(script);
const start=script.indexOf('function pcmWav('),end=script.indexOf('\nfunction refreshAudio',start);
const sandbox={Blob,ArrayBuffer,DataView,Math,Array};vm.createContext(sandbox);vm.runInContext(script.slice(start,end)+';this.encode=pcmWav',sandbox);
(async()=>{const audio={numberOfChannels:2,length:3,sampleRate:48000,getChannelData:c=>c===0?new Float32Array([-1,0,1]):new Float32Array([.5,-.5,2])};const bytes=await sandbox.encode(audio).arrayBuffer(),view=new DataView(bytes);assert.equal(bytes.byteLength,56);assert.equal(view.getUint32(24,true),48000);assert.equal(view.getUint16(22,true),2);assert.equal(view.getUint32(40,true),12);assert.equal(view.getInt16(44,true),-32768);assert.equal(view.getInt16(46,true),16384);assert.equal(view.getInt16(52,true),32767);assert.equal(view.getInt16(54,true),32767);assert.ok(!/fetch\(|XMLHttpRequest|WebSocket/.test(script));console.log('PASS: script syntax, stereo PCM16 WAV headers/interleaving/clipping, no network requests');})().catch(e=>{console.error(e);process.exitCode=1});
