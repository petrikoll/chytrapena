import { performance } from 'node:perf_hooks';
const names=['Customers','Messages','Threads'];
export async function benchmark(read,base,clock=()=>performance.now()) {
 const samples=Object.fromEntries([...names,'batch','serialTotal'].map(n=>[n,[]]));
 const counts=Object.fromEntries(names.map(n=>[n,[]]));
 const batchCounts=Object.fromEntries(names.map(n=>[n,[]]));
 const count=(v,n)=>{if(typeof v?.range!=='string'||v.range.split('!')[0].replaceAll("'",'')!==n||!Array.isArray(v.values)||!v.values[0]?.some(x=>typeof x==='string'&&x.trim()))throw new Error('Invalid sheet');return v.values.slice(1).filter(r=>r.some(x=>x!==''&&x!=null)).length;};
 const timed=async(path)=>{const t=clock();const v=await read(base+path);return [v,Math.round(clock()-t)];};
 for(let i=0;i<5;i++){
 let sum=0;
 for(const n of names){const [v,ms]=await timed('/values/'+n+'?valueRenderOption=UNFORMATTED_VALUE');counts[n].push(count(v,n));samples[n].push(ms);sum+=ms;}
 samples.serialTotal.push(sum);
 const q=new URLSearchParams({valueRenderOption:'UNFORMATTED_VALUE'});for(const n of names)q.append('ranges',n);
 const [v,ms]=await timed('/values:batchGet?'+q);if(v.valueRanges?.length!==3)throw new Error('Invalid batch');
 names.forEach((n,j)=>batchCounts[n].push(count(v.valueRanges[j],n)));samples.batch.push(ms);
 }
 const stats=Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,{samplesMs:v,minMs:Math.min(...v),meanMs:Math.round(v.reduce((a,b)=>a+b,0)/v.length),maxMs:Math.max(...v)}]));
 return {ok:true,build:'M7-RENDER-02',iterations:5,requests:20,stats,counts,batchCounts};
}
