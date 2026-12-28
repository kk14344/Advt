import fs from 'node:fs';
import assert from 'node:assert/strict';
import {dailyFixture, task, runTests, eq} from './test_creator_adapter.mjs';
const options=process.argv[2]?{files:['bundle.js'],overrides:{'bundle.js':fs.readFileSync(process.argv[2],'utf8')}}:{};
const cases=[], test=(name,fn)=>cases.push({name,fn});
function rune(rune_id,exp=0,template_id=1,locked=false){
  return {rune_id,template_id,level:1+Math.floor(exp/1000),exp,create_time:1,equip_pos:0,locked,equipped_loadouts:[]};
}
function fixture({crystals=200,bag=[rune(90,200),rune(10,300)],pages=[[90,10],[],[]],capacity=100,count=10,after,fail,temporary=[],quality=1}={}){
  const r=dailyFixture(options),until=r.until;
  r.until=(fn,msg)=>until(fn,msg,5000);
  r.tables.set('rune',[5,6].map((quality,i)=>({ID:i+1,quality,level_limit:5,out_exp:100,type:0})));
  r.tables.set('rune_draw',[{ID:1,cost_num:10}]);
  r.tables.set('rune_bag_buy',[{ID:1,capacity}]);
  r.tables.set('rune_exp',Array.from({length:5},(_,i)=>({ID:i+1,need_exp_5:i*1000,need_exp_6:i*1000})));
  r.tables.set('resource',[{ID:54,key:'crystal'}]);
  r.resources.set('crystal',crystals);
  const state={result:'success',cur_draw_platform_id:1,rune_bag_level:1,loadout_index:1,rune_list:bag,rune_temporary_list:temporary,rune_exchange_info:[],
    rune_loadouts:pages.map((ids,i)=>({index:i+1,slots:ids.concat(Array(5-ids.length).fill(0))}))};
  function save(){
    for(const item of state.rune_list){
      item.equipped_loadouts=state.rune_loadouts.filter(x=>x.slots.includes(item.rune_id)).map(x=>x.index);
      item.equip_pos=state.rune_loadouts[state.loadout_index-1].slots.indexOf(item.rune_id)+1;
    }
    r.set('query_rune_loadouts',state);
  }
  save();
  let serial=1000;
  r.on('draw_rune',body=>{
    const ten=body.draw_type==='ten_times';
    eq(body,{draw_type:ten?'ten_times':'once',go_to_area_4:false});
    assert.equal(state.rune_temporary_list.length,0);
    const cost=ten?100:10;
    assert.ok(r.resources.get('crystal')>=cost);
    if(fail!=='balance')r.resources.set('crystal',r.resources.get('crystal')-cost);
    state.rune_temporary_list=Array.from({length:ten?count:1},()=>rune(serial++,0,quality));
    save();
    return {result:'success',...body,cur_draw_platform_id:1,draw_records:state.rune_temporary_list.map(rune_info=>({new_platform_id:1,rune_info}))};
  });
  r.on('rune_one_key_receive',body=>{
    eq(body,{is_auto_compose:false});
    const moved=fail==='receive'?[]:state.rune_temporary_list.splice(0,capacity-state.rune_list.length);
    state.rune_list.push(...moved);save();
    return {result:'success',...body,move_rune_id_list:moved.map(x=>x.rune_id),exp_rune_id_list:[]};
  });
  r.on('upgrade_rune',body=>{
    const target=state.rune_list.find(x=>x.rune_id===body.rune_id);
    assert.ok(target.equip_pos>0);
    const materials=state.rune_list.filter(x=>body.exp_rune_id_list.includes(x.rune_id));
    assert.ok(materials.length>0&&materials.length<=10&&materials.every(x=>!x.locked&&!x.equipped_loadouts.length));
    const thresholds=r.tables.get('rune_exp').map(row=>row['need_exp_'+(target.template_id===1?5:6)]);
    const exp=Math.min(thresholds.at(-1),target.exp+materials.reduce((n,x)=>n+100+x.exp,0));
    const rune_info={...target,exp,level:thresholds.filter(v=>exp>=v).length};
    if(fail!=='readback'){
      Object.assign(target,rune_info);
      state.rune_list=state.rune_list.filter(x=>!materials.includes(x));
      after?.(state,r.calls('upgrade_rune').length);
      save();
    }
    return {result:'success',...body,rune_info:fail==='ack'?{...rune_info,rune_id:999}:rune_info};
  });
  r.up=()=>r.calls('upgrade_rune').map(x=>x.body);
  r.ids=()=>r.up().map(x=>x.rune_id);
  r.run=(args={continuous:true})=>task(r,'rune',args,!!fail);
  return r;
}
test('continuous ten-pulls finish each batch before the next draw and re-rank by level and exp',async()=>{
  const r=fixture({crystals:300}),res=await r.run({continuous:true,manualTarget:true,target:10,rune_id:10});
  eq(r.ids(),[90,10,90]);assert.match(res.message,/强化 3 次/);
  eq(r.packets.filter(x=>!x.command.startsWith('query_')).map(x=>x.command),Array(3).fill(['draw_rune','rune_one_key_receive','upgrade_rune']).flat());
  assert.equal(r.C.ops.choose_rune_target,undefined);
});
test('same level, same exp breaks ties by slot, not rune ID',async()=>{
  const r=fixture({bag:[rune(10),rune(90)]});await r.run({unattended:true});eq(r.ids(),[90]);assert.equal(r.resources.get('crystal'),100);
});
test('five actual rewards from a ten draw do not mix with old stock',async()=>{
  const r=fixture({bag:[rune(90),rune(10,100),rune(15)],count:5});await r.run({manualTarget:true});
  eq(r.up(),[{rune_id:90,exp_rune_id_list:[1000,1001,1002,1003,1004]}]);
});
test('leftover singles re-rank within the same level',async()=>{
  const r=fixture({crystals:125,bag:[rune(90,40),rune(10,90)],count:1});await r.run();
  eq(r.calls('draw_rune').map(x=>x.body.draw_type),['ten_times','once','once']);eq(r.ids(),[90,10,90]);assert.equal(r.resources.get('crystal'),5);
});
test('switching active page changes target between batches',async()=>{
  const r=fixture({pages:[[90],[10],[]],after:(s)=>{s.loadout_index=2;}});await r.run();eq(r.ids(),[90,10]);
});
test('rank first by level, even across different quality exp curves',async()=>{
  const r=fixture({bag:[{...rune(90,1300),level:1},rune(10,1000,2)]});
  r.tables.get('rune_exp').forEach((row,i)=>row.need_exp_5=i*2000);
  await r.run({});eq(r.ids(),[90]);
});
test('daily task 13 protects locked, flash gold and other loadouts; re-ranks after 10 feeds',async()=>{
  const r=fixture({bag:[rune(90),rune(10,300),rune(7,0,1,true),rune(8),rune(9,0,2),...Array.from({length:12},(_,i)=>rune(i+20))],pages:[[90,10],[8],[]]});
  r.C.cfg.runeUseFlashGold=false;
  r.set('query_daily',{...r.data.get('query_daily_ret'),check_in_mark:0x7fffffff});
  const res=await task(r,'daily',{scope:['13'],unattended:true,scheduledCheckin:true});
  eq(r.ids(),[90,10]);eq(r.up().map(x=>x.exp_rune_id_list.length),[10,2]);
  assert.equal(r.calls('draw_rune').length,0);assert.match(res.dailyReport.rows.find(row=>row.key==='13').detail,/使用 12 枚/);
});
test('protected flash gold rewards are not fed',async()=>{
  const r=fixture({quality:2});r.C.cfg.runeUseFlashGold=false;await r.run({});eq(r.ids(),[]);
});
test('near cap splits excess and stops drawing after all targets are maxed',async()=>{
  const r=fixture({bag:[rune(90,3900),rune(10,3900)]});await r.run();eq(r.ids(),[90,10]);
  eq(r.up().map(x=>x.exp_rune_id_list.length),[1,1]);assert.equal(r.calls('draw_rune').length,1);
});
test('partial bag space drains the pending batch before drawing again',async()=>{
  const r=fixture({capacity:7,crystals:100});await r.run();eq(r.ids(),[90,10]);eq(r.up().map(x=>x.exp_rune_id_list.length),[5,5]);
});
test('no current equipment means no draw',async()=>{
  const r=fixture({pages:[[],[90,10],[]]});await r.run();assert.equal(r.calls('draw_rune').length,0);eq(r.ids(),[]);
});
test('full bag without safe feeds stops without extra spend',async()=>{
  const r=fixture({capacity:2});await r.run();assert.equal(r.calls('draw_rune').length,0);eq(r.ids(),[]);
});
for(const fail of ['balance','receive','ack','readback'])test('uncertain '+fail+' blocks repeat draw or upgrade',async()=>{
  const r=fixture({fail});await r.run();assert.equal(r.calls('draw_rune').length,1);assert.equal(r.up().length,['ack','readback'].includes(fail)?1:0);
});
test('daily manual entry uses current material stock, no draw or chooser',async()=>{
  const r=fixture({bag:[rune(90,900),rune(10,800),rune(7)]});
  await task(r,'daily',{scope:['13'],manualTarget:true});
  eq(r.ids(),[10]);assert.equal(r.calls('draw_rune').length,0);
});
test('single draw after emptying a full bag still upgrades the draw',async()=>{
  const r=fixture({bag:[rune(90,10),rune(10,90),rune(7)],capacity:3,count:1});
  await r.run({continuous:false});eq(r.ids(),[90,10]);assert.equal(r.calls('draw_rune').length,1);
});
test('temporary inventory is moved without composition before an upgrade-only run',async()=>{
  const r=fixture({temporary:[rune(47),rune(48)]});
  await r.run({upgradeOnly:true});eq(r.up(),[{rune_id:90,exp_rune_id_list:[47,48]}]);
  assert.equal(r.calls('draw_rune').length,0);
});
test('locked equipped target is upgradeable but locked stock is never fed',async()=>{
  const r=fixture({bag:[rune(90,100,1,true),rune(10,800),rune(24,0,1,true),rune(26)],crystals:0});
  await r.run();eq(r.up(),[{rune_id:90,exp_rune_id_list:[26]}]);
});
test('flash gold opt-in only allows unprotected flash gold material',async()=>{
  const r=fixture({bag:[rune(90),rune(10),rune(7,0,2),rune(8,0,2,true),rune(9,0,2)],pages:[[90,10],[9],[]]});
  r.C.cfg.runeUseFlashGold=true;await r.run({upgradeOnly:true});
  eq(r.up(),[{rune_id:90,exp_rune_id_list:[7]}]);
});
await runTests(cases,'Smart rune upgrade');
