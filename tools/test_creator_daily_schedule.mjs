// Exercise the exact payload embedded by either desktop build, or use the source modules.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Clock, dailyFixture, descriptorController, nativeModules, task, eq, runTests} from './test_creator_adapter.mjs';

const bundle = process.argv[2], options = bundle ? {files:['bundle.js'], overrides:{'bundle.js':fs.readFileSync(bundle,'utf8')}} : {};
const cases = [], test = (name,fn) => cases.push({name,fn});
const scope = ['prayer','alchemy'], prices = [0,30,60];
function fixture(cfg = {}, native = false, hour = 10) {
  const clock = new Clock();
  clock.time = clock.start = Date.UTC(2026,11,4,hour-8);
  const r = dailyFixture({...options,clock});
  r.api.setOptions(cfg);
  const daily = r.data.get('query_daily_ret');
  daily.daily_data.forEach((d,i) => d.prayer_pay = d.alchemy_pay = prices[i]);
  const Rules = nativeModules().get('DailyRules').DailyRules;
  if (native) {
    descriptorController(r);
    r.tables.set('liveness', [{ID:1,liveness_id:1,condition_count:1}]);
    r.tables.set('liveness_value_reward', [{ID:7,need_liveness:50}]);
  }
  for (const name of scope) r.on('take_daily_'+name, ({index}) => {
    const key = name+'_info', state = r.data.get('query_daily_ret');
    const amount = native ? new Rules(r.port,{}).quote(name,index).amount : 1;
    const info = {mark:index, level:state[key].level + (index===3?2:1), param:amount};
    state[key]=info;
    r.resources.set('blood_diamond',r.resources.get('blood_diamond')-prices[index-1]);
    return {result:'success',[key]:info};
  });
  r.on('take_check_in_reward', () => {
    const d = r.data.get('query_daily_ret'), hour=((r.session.now()+28800)%86400)/3600;
    d.check_in_mark |= hour<12?1:hour<18?2:4;
    return {result:'success',mark:d.check_in_mark,check_in_count:++d.check_in_count};
  });
  return r;
}
function takes(r) {return r.packets.filter(p=>p.command.startsWith('take_daily_')).map(p=>[p.command.slice(11),p.body.index]);}
for(const native of [false,true]) for(const [xp,gold] of [[1,1],[1,3],[2,1],[3,2],[2,3],[3,3]]) {
  test((native?'native':'direct')+' tiers '+xp+'/'+gold+' and same-day deduplication',async()=>{
    const r=fixture({dailyPrayerTier:xp,dailyAlchemyTier:gold},native);
    const result=await task(r,'daily',{scope});
    assert.ok(!result.partial,JSON.stringify(result.dailyReport));
    eq(takes(r),[['prayer',xp],['alchemy',gold]]);
    assert.equal(r.resources.get('blood_diamond'),1000-prices[xp-1]-prices[gold-1]);
    if(native)assert.ok(r.controller.gameplayOutcome);
    await task(r,'daily',{scope});
    assert.equal(takes(r).length,2);
  });
}
test('old gold tier does not opt experience into spending',async()=>{
  const r=fixture({dailyAlchemyTier:3}); await task(r,'daily',{scope});
  eq(takes(r),[['prayer',1],['alchemy',3]]);
});
test('disabled wishes remain off even at paid tiers',async()=>{
  const r=fixture({dailyPrayerTier:3,dailyAlchemyTier:3,dailyFreePrayer:false,dailyFreeAlchemy:false});
  await task(r,'daily',{scope}); eq(takes(r),[]);
});
test('malformed selections never default to paid',async()=>{
  for(const x of [0,4,-1,2.5,'3',true,null]){
    const r=fixture({dailyPrayerTier:x,dailyAlchemyTier:x});
    assert.equal(r.C.cfg.dailyAlchemyTier,1);assert.equal(r.C.cfg.dailyPrayerTier,1);
  }
});
for(const reason of ['price','balance','budget','expired','level','switched','empty']){
  test('hold paid wish for '+reason,async()=>{
    const r=fixture({dailyAlchemyTier:3}), d=r.data.get('query_daily_ret');
    if(reason==='price') d.daily_data[2].alchemy_pay=61;
    if(reason==='level') d.alchemy_info.level=119;
    if(reason==='balance') r.resources.set('blood_diamond',59);
    if(reason==='budget') r.C.cfg.spendBudget=59;
    if(reason==='expired') d.daily_clear_time-=86400;
    if(reason==='empty') r.on('query_daily',{});
    if(reason==='switched') r.on('query_resource_list',()=>{r.C.cfg.dailyAlchemyTier=2;return {};});
    const result=await task(r,'daily',{scope:['alchemy']});eq(takes(r),[]);assert.ok(result.partial);
  });
}
for(const outcome of ['badACK','badDebit','lost']){
  test('no replay on '+outcome,async()=>{
    const r=fixture({dailyPrayerTier:2,dailyAlchemyTier:3});
    r.on('take_daily_prayer',()=>{
      if(outcome==='lost')throw new Error('receipt missing');
      const info={mark:outcome==='badACK'?1:2,level:2,param:1};
      r.data.get('query_daily_ret').prayer_info=info;
      return {result:'success',prayer_info:info};
    });
    const result=await task(r,'daily',{scope},true);
    assert.equal(result.dailyReport.rows[0].retry,false);
    assert.equal(result.dailyReport.rows[1].status,'未执行');
    assert.equal(r.api.runCmd('start_daily',{scope})?.ok,false);
    eq(takes(r),[['prayer',2]]);
  });
}
test('read-only error does not discard the remaining queue',async()=>{
  const r=fixture({dailyAlchemyTier:3});let count=0;
  r.on('query_daily',()=>{if(!count++)throw Error('offline read failed');return r.data.get('query_daily_ret');});
  const res=await task(r,'daily',{scope});eq(takes(r),[['alchemy',3]]);assert.equal(res.dailyReport.rows[0].retry,true);
});
for(const hour of [0,12,18])test('UTC+8 slot '+hour+' signs first then executes enabled daily items',async()=>{
  const r=fixture({dailyAlchemyTier:3,dailyCheckinAll:false,dailyTask1:false}, false, hour);
  r.data.get('query_daily_ret').daily_clear_time=r.session.now();
  r.set('query_mail_info',{mail_list:[]});
  const res=await task(r,'daily',{scope:['mail_enabled',...scope],checkinOnly:false,scheduledCheckin:true,unattended:true});
  eq(res.dailyReport.rows.map(x=>x.key),['checkin_all','mail_enabled','prayer','alchemy']);
  eq(takes(r),[['prayer',1],['alchemy',3]]);
  assert.equal(r.data.get('query_daily_ret').check_in_mark,hour===0?1:hour===12?2:4);
  await task(r,'daily',{scope,scheduledCheckin:true});assert.equal(r.calls('take_check_in_reward').length,1);
});
test('task 1 retry uses its report key when activity-page sign is off',async()=>{
  const r=fixture({dailyTask1:true,dailyCheckinAll:false});await task(r,'daily',{scope:['checkin_all']});
  assert.equal(r.calls('take_check_in_reward').length,1);
});
test('daily arena never buys opponents',async()=>{
  const r=fixture({arenaAllowBloodRefresh:true});
  r.set('query_arena_rival',{rival:Array.from({length:9},()=>({state:true})),challenge_num:3,refresh_time:r.session.now()+60});
  await task(r,'daily',{scope:['5']});assert.equal(r.calls('query_arena_rival').length,1);assert.equal(r.calls('refresh_arena_rival').length,0);
});
test('timed rune upgrade uses equipped target without a dialog or draw',async()=>{
  const r=fixture();
  r.tables.set('rune',[{ID:1,level_limit:20,quality:5,out_exp:100,type:0}]);
  const state={loadout_index:1,rune_temporary_list:[],rune_loadouts:[{index:1,slots:[10,0,0,0,0]},{index:2,slots:[0,0,0,0,0]},{index:3,slots:[0,0,0,0,0]}],rune_list:[
    {rune_id:10,template_id:1,level:1,exp:0,equip_pos:1,locked:false,equipped_loadouts:[1]},
    {rune_id:11,template_id:1,level:1,exp:0,equip_pos:0,locked:false,equipped_loadouts:[]}]};
  r.set('query_rune_loadouts',state);
  r.on('upgrade_rune',body=>{
    const rune_info={...state.rune_list[0],exp:100};
    r.set('query_rune_loadouts',{...state,rune_list:[rune_info]});
    return {result:'success',...body,rune_info};
  });
  const res=await task(r,'daily',{scope:['13'],unattended:true});
  assert.match(res.dailyReport.rows[0].detail,/强化 1 次/);assert.equal(r.calls('upgrade_rune')[0].body.rune_id,10);assert.equal(r.calls('draw_rune').length,0);
});
await runTests(cases,'Daily schedule and wishes');
