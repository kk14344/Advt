import fs from 'node:fs';
import assert from 'node:assert/strict';
import {dailyFixture, task, runTests, eq} from './test_creator_adapter.mjs';

const options=process.argv[2]?{files:['bundle.js'],overrides:{'bundle.js':fs.readFileSync(process.argv[2],'utf8')}}:{};
const cases=[],test=(name,fn)=>cases.push({name,fn});
const material=(ID,name,temperature,lower_limit,upper_limit)=>({ID,name,temperature,lower_limit,upper_limit});
const copper=material(7,'copper',10,2,4),tin=material(10,'tin',10,2,4),gold=material(11,'gold',20,4,8);
function kiln({heat=0,progress=0,stock={},table=[copper,tin,gold],ratio=0.3}={}){
  const r=dailyFixture(options),until=r.until;
  r.until=(fn,msg)=>until(fn,msg,5000);
  r.C.cfg.refineReserve=1000;
  for(const [key,n] of Object.entries(stock))r.resources.set(key,n);
  r.tables.set('resource',table);
  const update=()=>{const v={result:'success',temperature:heat,process:progress,reward_list:[]};r.set('query_resource_recycle',v);return v;};
  update();
  r.on('add_material',({materials})=>{
    const [{type,num}]=materials, m=table.find(x=>x.ID===type);
    const left=r.resources.get(m.name)-num;assert.ok(left>=1000);
    r.resources.set(m.name,left);heat+=m.temperature*num/5;
    assert.ok(heat<=10000.0001,'Overheated');
    progress=Math.min(10000,progress+m.temperature*num/5*ratio);
    return update();
  });
  r.on('resource_recycle_click_finish',b=>{
    assert.equal(b.click_times,100);assert.equal(progress,10000);progress=0;update();
    return {result:'success',reward_list:[]};
  });
  r.adds=()=>r.calls('add_material').map(x=>x.body.materials[0]);
  r.run=(fail=false)=>task(r,'daily',{refineOnly:true},fail);
  return r;
}
test('stock surplus wins instead of first ID; never breaks reserve',async()=>{
  const r=kiln({stock:{copper:1001,tin:8000,gold:1000}}),out=await r.run();
  eq(r.adds(),[{type:10,num:5000}]);assert.equal(r.resources.get('copper'),1001);
  assert.match(out.dailyReport.rows[0].detail,/tin×5000/);
});
test('higher progress per heat wins over plentiful less efficient material',async()=>{
  const r=kiln({stock:{copper:8000,tin:6000},table:[copper,material(10,'tin',10,4,8)]});
  await r.run();eq(r.adds(),[{type:10,num:5000}]);
});
test('never widen allowlist to other recipe resources',async()=>{
  const r=kiln({stock:{copper:1000,tin:999,gold:1000},table:[copper,tin,gold,material(30,'other',5,15,20)]});
  const out=await r.run();eq(r.adds(),[]);assert.equal(out.harvest.refine.seconds,0);
});
test('near-full furnace uses smaller top-ups, confirms settlement then reuses heat capacity',async()=>{
  const r=kiln({progress:9900,heat:3000,stock:{tin:8000}});
  const out=await r.run(),batches=r.adds();
  assert.equal(batches[0].num,125);assert.ok(batches[1].num<125);
  const at=r.packets.findIndex(x=>x.command==='resource_recycle_click_finish');
  assert.ok(at>0&&r.packets.slice(at+1).some(x=>x.command==='add_material'));
  assert.equal(r.calls('resource_recycle_click_finish').length,1);
  assert.match(out.dailyReport.rows[0].detail,/结算 1 次/);
  assert.equal(r.resources.get('tin'),4500);
});
test('realistic 9249 progress and 4770.95 heat saves tin before the first settlement',async()=>{
  const r=kiln({progress:9249,heat:4770.95,stock:{tin:10000}});
  await r.run();const packets=r.packets.slice(0,r.packets.findIndex(x=>x.command==='resource_recycle_click_finish'));
  const n=packets.filter(p=>p.command==='add_material').reduce((sum,p)=>sum+p.body.materials[0].num,0);
  assert.ok(n>=1252&&n<=1253,'Expected 1252-1253 tin, got '+n);
  assert.equal(r.calls('resource_recycle_click_finish').length,1);
});
test('fractional heat tail fits small unit while large one cannot fit',async()=>{
  const r=kiln({progress:1200,heat:9997.5,stock:{copper:1002,gold:9999}});
  await r.run();eq(r.adds(),[{type:7,num:1}]);
});
test('finish sooner on cooling than waiting for ten percent heat',async()=>{
  const r=kiln({progress:9900,heat:10000,stock:{tin:9000}});
  const out=await r.run();eq(r.adds(),[]);assert.equal(out.harvest.refine.seconds,1500);assert.equal(out.harvest.refine.estimated,true);
});
test('original full hot start settles once and reschedules',async()=>{
  const r=kiln({progress:10000,heat:10000,stock:{tin:9000}});
  const out=await r.run();assert.equal(r.calls('resource_recycle_click_finish').length,1);assert.equal(out.harvest.refine.seconds,27003);
});
test('stock exhausted waits for materials with no wakeup loop',async()=>{
  const r=kiln({stock:{tin:1001,gold:1002}});
  const out=await r.run();assert.equal(out.harvest.refine.seconds,0);
  assert.equal(r.resources.get('tin'),1000);assert.equal(r.resources.get('gold'),1000);
});
test('zero progress after confirmed deduction stops rather than refeeding',async()=>{
  const r=kiln({stock:{tin:1002,gold:1003},ratio:0});const out=await r.run(true);
  assert.equal(r.adds().length,1);assert.equal(out.dailyReport.rows[0].retry,false);
});
test('missing inventory readback never repeats a small batch',async()=>{
  const r=kiln({progress:9940,stock:{tin:6000}});
  r.on('add_material',()=>{const v={result:'success',temperature:20,process:9960,reward_list:[]};r.set('query_resource_recycle',v);return v;});
  const out=await r.run(true);assert.equal(r.adds().length,1);assert.equal(out.dailyReport.rows[0].retry,false);
});
test('only probe on request even if stock is available',async()=>{
  const r=kiln({stock:{tin:8000}});
  await task(r,'daily',{refineOnly:true,refineProbeOnly:true});eq(r.adds(),[]);
});
await runTests(cases,'Adaptive refining');
