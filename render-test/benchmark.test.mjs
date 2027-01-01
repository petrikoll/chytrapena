import {test} from 'node:test';
import assert from 'node:assert/strict';
import {benchmark} from './benchmark.mjs';
const names=['Customers','Messages','Threads'];
const sheet=n=>({range:n+'!A1:B4',values:[['id'],['private'],[],['id2']]});
test('20 reads, fixed ranges, timing and counts only',async()=>{let ticks=0;const calls=[];const result=await benchmark(async u=>{calls.push(u);ticks+=10;return u.includes('batchGet')?{valueRanges:names.map(sheet)}:sheet(names.find(n=>u.includes('/'+n+'?')));},'fixed',()=>ticks);assert.equal(calls.length,20);assert.equal(calls.filter(u=>u.includes('batchGet')).length,5);assert.deepEqual(result.counts.Customers,[2,2,2,2,2]);assert.deepEqual(result.batchCounts.Threads,[2,2,2,2,2]);assert.equal(result.stats.serialTotal.meanMs,30);assert.equal(result.stats.batch.meanMs,10);assert.ok(!JSON.stringify(result).includes('private'));});
test('bad sheet rejected',async()=>{await assert.rejects(benchmark(async()=>({range:'Other!A1',values:[['id']]}),'fixed'));});
