const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const element = (id, payload) => Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([0x80 + payload.length]), payload]);
const value = (id, n) => element(id, n < 256 ? Buffer.from([n]) : Buffer.from([n >> 8,n & 255]));
const group = (id,...parts) => element(id,Buffer.concat(parts));
function indexFixture() {
  return group('1c53bb6b', group('bb', value('b3',4000),
    group('b7',value('f7',1),value('f1',14),value('f0',20)),
    group('b7',value('f7',6),value('f1',14),value('f0',50),value('b2',800))));
}
function testApp() {
  const App = {};
  const path='app/js/mkv-subtitles.js';
  if(fs.existsSync(path))vm.runInNewContext(fs.readFileSync(path,'utf8'),{App,Uint8Array,XMLHttpRequest:function(){}});
  return App;
}

test('MKV index uses the selected track, timestamp scale, and bounded byte window', () => {
  const A = testApp();
  assert.equal(typeof A.readMkvTextIndex,'function');
  const frames=A.readMkvTextIndex(indexFixture(),{track:6,segmentStart:100,secondsPerTick:0.001},600);
  assert.equal(frames.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(frames[0])),{start:4,end:4.8,track:6,duration:800,offset:169,size:431});
  assert.deepEqual(Array.from(A.readMkvTextIndex(indexFixture(),{track:3,segmentStart:100,secondsPerTick:0.001},600)),[]);
});

test('reads UTF-8 subtitle text after a variable cluster header and verifies the block identity', () => {
  const A=testApp();
  const block=group('a0',element('a1',Buffer.concat([Buffer.from([0x86,0,0,0]),Buffer.from('<i>¡Hola!</i>')])),value('9b',800));
  const read=Buffer.concat([Buffer.alloc(5,0),block,Buffer.alloc(20,0)]);
  assert.equal(A.decodeMkvTextBlock(read,{track:6,duration:800},'S_TEXT/UTF8'),'¡Hola!');
  assert.throws(()=>A.decodeMkvTextBlock(read,{track:2,duration:800},'S_TEXT/UTF8'));
  assert.throws(()=>A.decodeMkvTextBlock(read,{track:6,duration:900},'S_TEXT/UTF8'));
});
