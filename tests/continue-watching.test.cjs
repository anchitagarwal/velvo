const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup() {
 const data = new Map();
 const A = {
   pk: k => k+'_test', extend: Object.assign,
   store: {
     get: (k,d) => data.has(k) ? JSON.parse(data.get(k)) : d,
     set: (k,v) => data.set(k,JSON.stringify(v))
   }
 };
 const source = fs.readFileSync('app/js/core.js','utf8').split('  A.progress = ')[1].split('\n  };')[0];
 vm.runInNewContext('A.progress = '+source+'\n  };',{A});
 return A.progress;
}

test('hiding a movie or series preserves its resume point and unrelated data',()=>{
 const p=setup();
 p.put('m1',{type:'movie',id:1,t:130,dur:500});
 p.put('s2',{type:'series',id:2,epId:3,t:97,dur:600});
 p.put('e3',{t:97,dur:600});
 const before=p.all();
 assert.equal(p.continueList().length,2);
 assert.ok(p.hideFromContinue('m1'));
 assert.equal(p.continueList()[0].key,'s2');
 assert.ok(p.hideFromContinue('s2'));
 assert.equal(p.continueList().length,0);
 assert.deepEqual(p.all(),{m1:{...before.m1,hidden:true},s2:{...before.s2,hidden:true},e3:before.e3});
 assert.equal(p.hideFromContinue('e3'),false);
 assert.equal(p.hideFromContinue('m100'),false);
 p.put('m1',{t:140,hidden:false});
 assert.equal(p.continueList()[0].key,'m1');
});
