const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
const box=(t,...parts)=>{const b=Buffer.concat(parts);return Buffer.concat([u32(b.length+8),Buffer.from(t),b]);};
const full=(t,...parts)=>box(t,Buffer.alloc(4),...parts);
function track(handler,codec,lang='eng',name='English',version=0){
 const mdhd=Buffer.alloc(version?36:24);mdhd[0]=version;mdhd.writeUInt32BE(1000,version?20:12);
 const code=[...lang].reduce((v,c)=>(v<<5)|(c.charCodeAt(0)-96),0);mdhd.writeUInt16BE(code,version?32:20);
 return box('trak',box('mdia',box('mdhd',mdhd),full('hdlr',u32(0),Buffer.from(handler),Buffer.alloc(12),Buffer.from(name+'\0')),box('minf',box('stbl',full('stsd',u32(1),box(codec,Buffer.alloc(8)))))));
}
function fixture({large=false,extended=false,tracks}={}){
 const ftyp=box('ftyp',Buffer.from('isom'),u32(0));
 const size=extended?2**32+100:large?2119401848:32;
 const mdat=extended?Buffer.concat([u32(1),Buffer.from('mdat'),u32(1),u32(100)]):Buffer.concat([u32(size),Buffer.from('mdat')]);
 const moov=box('moov',...(tracks||[track('soun','mp4a'),track('sbtl','tx3g'),track('text','text','und','Chapters')]));
 return {segments:[[0,ftyp],[ftyp.length,mdat],[ftyp.length+size,moov]],total:ftyp.length+size+moov.length};
}
function setup(file,mode){
 const requests=[];let downloaded=0;
 class XHR{
  open(){} setRequestHeader(k,v){this.range=v;}getResponseHeader(k){return k.toLowerCase()==='content-range'?this.cr:null;}
  abort(){this.aborted=true;}
  send(){
   const [,a,z]=/bytes=(\d+)-(\d+)/.exec(this.range);const start=+a,end=Math.min(+z,file.total-1);requests.push([start,end]);
   if(mode==='error'){this.onerror();return;}
   const b=Buffer.alloc(Math.max(0,end-start+1));for(const [offset,data]of file.segments){const lo=Math.max(start,offset),hi=Math.min(end+1,offset+data.length);if(hi>lo)data.copy(b,lo-start,lo-offset,hi-offset);}
   this.status=mode==='ignored'?200:206;this.cr=`bytes ${mode==='mismatch'?start+1:start}-${end}/${file.total}`;
   this.response=b.buffer.slice(b.byteOffset,b.byteOffset+b.length);downloaded+=b.length;
   if(this.onprogress)this.onprogress({loaded:mode==='oversized'?32*1024*1024:b.length});
   if(!this.aborted)this.onload();
  }
 }
 const App={};const code=fs.existsSync('app/js/mp4.js')?fs.readFileSync('app/js/mp4.js','utf8'):'';
 vm.runInNewContext(code,{App,XMLHttpRequest:XHR,Uint8Array,Math,isFinite});
 return {App,requests,get downloaded(){return downloaded;}};
}
function probe(s){return new Promise(resolve=>{assert.equal(typeof s.App.probeMP4,'function','MP4 probing must exist');s.App.probeMP4('https://example.invalid/movie',resolve);});}
test('finds trailing MP4 tracks without downloading mdat and excludes chapter text',async()=>{
 const s=setup(fixture({large:true})),r=await probe(s);assert.equal(r.status,'tamam');assert.equal(r.audio[0].codec,'mp4a');assert.equal(r.subs.length,1);assert.equal(r.subs[0].codec,'tx3g');assert.equal(r.subs[0].lang,'eng');assert.equal(r.subs[0].name,'English');assert.ok(s.downloaded<4096);
});
test('handles extended-size mdat and version 1 language metadata',async()=>{const s=setup(fixture({extended:true,tracks:[track('sbtl','tx3g','hin','Hindi',1)]})),r=await probe(s);assert.equal(r.subs[0].lang,'hin');assert.ok(s.requests.some(x=>x[0]>2**32));});
test('confirmed MP4 without subtitles returns successful empty list',async()=>{const r=await probe(setup(fixture({tracks:[track('soun','mp4a')]})));assert.equal(r.status,'tamam');assert.equal(r.subs.length,0);});
for(const mode of ['ignored','mismatch','oversized','error'])test('rejects '+mode+' range response',async()=>{assert.equal((await probe(setup(fixture(),mode))).status,'hata');});
test('unsupported signature is distinct from read failure',async()=>{assert.equal((await probe(setup({total:32,segments:[[0,Buffer.alloc(32)]]}))).status,'yok');});
test('rejects oversized metadata before fetching it',async()=>{const f=fixture();const off=f.segments[2][0];f.segments[2]=[off,Buffer.concat([u32(32*1024*1024),Buffer.from('moov')])];f.total=off+32*1024*1024;const s=setup(f);assert.equal((await probe(s)).status,'hata');assert.ok(s.downloaded<1000);});
test('rejects truncated child box rather than reporting no subtitles',async()=>{const f=fixture();f.segments[2]=[f.segments[2][0],box('moov',u32(5000),Buffer.from('trak'))];f.total=f.segments[2][0]+f.segments[2][1].length;assert.equal((await probe(setup(f))).status,'hata');});

test('indexes timed text samples with an initial empty movie edit', async () => {
 const elst=full('elst',u32(2),u32(500),u32(0xffffffff),u32(65536),u32(3000),u32(0),u32(65536));
 const mdhd=Buffer.alloc(24);mdhd.writeUInt32BE(1000,12);
 const stbl=box('stbl',full('stsd',u32(1),box('tx3g',Buffer.alloc(8))),
  full('stts',u32(2),u32(1),u32(1000),u32(1),u32(2000)),
  full('stsc',u32(1),u32(1),u32(2),u32(1)),
  full('stsz',u32(0),u32(2),u32(2),u32(7)),
  full('stco',u32(1),u32(25)));
 const t=box('trak',box('edts',elst),box('mdia',box('mdhd',mdhd),
  full('hdlr',u32(0),Buffer.from('sbtl'),Buffer.alloc(12)),box('minf',stbl)));
 const f=fixture({tracks:[t]});const off=f.segments[2][0];
 const mvhd=Buffer.alloc(20);mvhd.writeUInt32BE(1000,12);
 f.segments[2][1]=box('moov',box('mvhd',mvhd),t);f.total=off+f.segments[2][1].length;
 const result=await probe(setup(f));
 assert.deepEqual(JSON.parse(JSON.stringify(result.subs[0].samples)),[{start:1.5,end:3.5,offset:27,size:7}]);
});

test('uses sniffed headers to read a front moov with just one range',()=>{
 const f=fixture(), head=f.segments[0][1], moov=f.segments[2][1];
 const file={segments:[[0,head],[head.length,moov]],total:head.length+moov.length+512};
 const s=setup(file);let result;
 s.App.probeMP4('test',r=>result=r,Buffer.concat([head,moov.subarray(0,16)]),file.total);
 assert.equal(result.subs.length,1);
 assert.deepEqual(s.requests,[[head.length,head.length+moov.length-1]]);
});
test('complete front metadata in the sniff buffer needs no more reads',()=>{
 const f=fixture(), head=Buffer.concat([f.segments[0][1],f.segments[2][1]]);
 const s=setup(f);let result;
 s.App.probeMP4('test',r=>result=r,head,f.total);
 assert.equal(result.audio.length,1);
 assert.equal(s.requests.length,0);
});
