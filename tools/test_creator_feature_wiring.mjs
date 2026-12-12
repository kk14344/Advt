import assert from 'node:assert/strict';
import { dailyFixture, miningFixture, task, eq, flush, runTests, nativeModules, battleFixture, descriptorController } from './test_creator_adapter.mjs';

// No game account, browser profile or live RPC is used. Real native rule
// descriptors come from the public-client fixtures, not from adapter replicas.
const tests = [], test = (name, fn) => tests.push({ name, fn });
function guardsFixture({ attempts = 1 } = {}) {
  const r = dailyFixture(), keys = nativeModules().get('ResourceTypes').RESOURCE_KEYS;
  r.C.cfg.mineResearchMask = 1; r.C.cfg.dailyMineGuards = true;
  r.resources.set(keys[7], 0); r.resources.set(keys[8], 0);
  r.tables.set('cultivation', [{ ID:1, cultivation_type:1, level:1, resource_ids:'7|8', cost_nums:'1000|10' }]);
  r.tables.set('mine', [{ ID:1 }, { ID:2 }]);
  const times = { remain_rob:attempts, remain_refresh_target:0, refresh_reward:0, buy_rob:0, buy_refresh_target:0 };
  r.set('query_mine_times', { mine_times:times });
  r.set('query_cultivation_info', { cultivation_states:Array.from({length:6},()=>({coefficient1:0,coefficient2:0})) });
  r.set('query_mine_info', { mine_info_list:[1,2,3].map(mine_index=>({mine_index,mine_level:1,status:0,beg_time:0,end_time:0})) });
  r.set('query_all_mine_rewards', { all_mine_rewards:[1,2,3].flatMap(mine_index=>[1,2].map(mine_level=>({mine_index,mine_level,all_resource_list:[{part_resource_list:mine_level===1?[{resource_id:7,resource_num:900}]:[{resource_id:7,resource_num:1000},{resource_id:8,resource_num:10}]}]}))) });
  const target = (user_id, mine_level, battle_point=100) => ({user_id,mine_index:1,mine_level,battle_point,be_robbed_times:0,beg_time:r.session.now()-100,end_time:r.session.now()+1000,guard_time:0,troop_info:{template_id_list:[1]}});
  const targets = [target('mostly-copper',1,1),target('both-shortages',2,100)];
  r.set('query_mine_rob_target_list',{result:'success',rob_target_list:targets});
  r.on('mine_rob_target', body=>{ times.remain_rob--;r.set('query_mine_times',{mine_times:times});return {...battleFixture,...body}; });
  return Object.assign(r,{guardTimes:times,guardTargets:targets,guardTarget:target});
}
test('mine guards consume only existing attempts and rank normalized research shortages', async()=>{
  const r=guardsFixture(); await task(r,'daily',{scope:['mine_guards']});
  eq(r.calls('mine_rob_target').map(p=>p.body),[{rob_type:'rob',target_user_id:'both-shortages',mine_index:1,id:0,report_id:0}]);
  assert.ok(!r.packets.some(p=>/buy|refresh_mine/.test(p.command)));
});
test('mine guard switch and empty research mask cause zero guard mutations', async()=>{
  for(const reason of ['disabled','no-research','stocked','no-attempts']) {
    const r=guardsFixture({attempts:reason==='no-attempts'?0:1});
    if(reason==='disabled') r.C.cfg.dailyMineGuards=false;
    if(reason==='no-research') r.C.cfg.mineResearchMask=0;
    if(reason==='stocked') {const k=nativeModules().get('ResourceTypes').RESOURCE_KEYS;r.resources.set(k[7],1000);r.resources.set(k[8],10);}
    await task(r,'daily',{scope:['mine_guards']});assert.equal(r.calls('mine_rob_target').length,0,reason);
  }
});
test('mine guards exclude self, protected, expired and fully robbed targets', async()=>{
  const r=guardsFixture(), invalid=[r.guardTarget(r.player.ownId,2),r.guardTarget('protected',2),r.guardTarget('expired',2),r.guardTarget('exhausted',2)];
  invalid[1].guard_time=10000;invalid[2].end_time=r.session.now()-1;invalid[3].be_robbed_times=3;
  r.set('query_mine_rob_target_list',{result:'success',rob_target_list:invalid});
  await task(r,'daily',{scope:['mine_guards']});assert.equal(r.calls('mine_rob_target').length,0);
});
test('mine guards re-read attempts and never retry the same trip', async()=>{
  const r=guardsFixture({attempts:3});await task(r,'daily',{scope:['mine_guards']});
  eq(r.calls('mine_rob_target').map(p=>p.body.target_user_id),['both-shortages','mostly-copper']);
  assert.ok(r.calls('query_mine_times').length>=3);
});
test('mine guards reject wrong ACK or stale attempts without another fight', async()=>{
  for(const error of ['ack','attempts']) {
    const r=guardsFixture({attempts:2});
    r.on('mine_rob_target',body=>({...battleFixture,...body,...(error==='ack'?{target_user_id:'wrong'}:{})}));
    await task(r,'daily',{scope:['mine_guards']},true);assert.equal(r.calls('mine_rob_target').length,1,error);
  }
});
test('mine guards use native controller descriptor lifecycle', async()=>{
  const r=guardsFixture();descriptorController(r);await task(r,'daily',{scope:['mine_guards']});assert.equal(r.calls('mine_rob_target').length,1);
});
function escortFixture({cooldown=true,diamonds=1000,enabled=true}={}) {
  const r=dailyFixture({resources:{blood_diamond:diamonds}});r.C.cfg.cartPaidTargetRefresh=enabled;
  for(const name of ['tramcar','tramcar_buy_escort','tramcar_buy_rob']) r.tables.set(name,[{ID:1}]);
  const trip={status:1,tramcar_id:3,escort_beg_time:0,escort_end_time:0,refresh_rob_target_time:cooldown?r.session.now()+1000:0,auto_refresh_tramcar:1};
  const times={remain_escort:0,remain_rob:1,refresh_tramcar:0,refresh_rob_target:0,buy_specify_tramcar:0,buy_escort:0,buy_rob:0};
  const good={pos:1,user_id:'fresh-cart',leader_name:'Fixture',template_id:1,tramcar_id:4,battle_point:100,escort_beg_time:r.session.now()-10,escort_end_time:r.session.now()+1000};
  r.set('query_escort_info',{escort_info:trip});r.set('query_escort_times',{escort_times:times});
  r.set('query_tramcar_list',{tramcar_list:[1,2,3,4].map(id=>({id,rewards:[{reward_type:2,param1:1,param2:100}]}))});r.set('query_rob_target_list',{rob_target_list:[]});
  r.on('escort_refresh_rob_target_list',body=>{if(body.refresh_type==='immediately')r.resources.set('blood_diamond',r.resources.get('blood_diamond')-200);trip.refresh_rob_target_time=r.session.now()+1000;times.refresh_rob_target++;r.set('query_escort_info',{escort_info:trip});r.set('query_escort_times',{escort_times:times});r.set('query_rob_target_list',{rob_target_list:[good]});return {result:'success',...body,refresh_rob_target_time:trip.refresh_rob_target_time,rob_target_list:[good]};});
  r.on('escort_rob_target',body=>{times.remain_rob--;r.set('query_escort_times',{escort_times:times});return {...battleFixture,...body,target_info:{template_id_list:[1]}};});
  return Object.assign(r,{escortTrip:trip,escortTimes:times});
}
test('cart target refresh honors paid switch and exact native 200-diamond mode', async()=>{
  const r=escortFixture();await task(r,'daily',{scope:['14']});
  eq(r.calls('escort_refresh_rob_target_list').map(p=>p.body),[{refresh_type:'immediately'}]);assert.equal(r.resources.get('blood_diamond'),800);assert.equal(r.calls('escort_rob_target').length,1);
});
test('cart refresh remains free after cooldown even with paid option disabled', async()=>{
  const r=escortFixture({cooldown:false,enabled:false});await task(r,'daily',{scope:['14']});eq(r.calls('escort_refresh_rob_target_list').map(p=>p.body),[{refresh_type:'normal'}]);assert.equal(r.resources.get('blood_diamond'),1000);
});
test('cart paid refresh refuses disabled switch, insufficient balance or budget', async()=>{
  for(const reason of ['disabled','balance','budget']) {
    const r=escortFixture({enabled:reason!=='disabled',diamonds:reason==='balance'?199:1000});if(reason==='budget')r.C.cfg.spendBudget=199;
    await task(r,'daily',{scope:['14']});assert.equal(r.calls('escort_refresh_rob_target_list').length,0,reason);
  }
});
test('cart refresh stale resource debit or incorrect mode stops without replay', async()=>{
  for(const error of ['debit','mode']) {
    const r=escortFixture();r.on('escort_refresh_rob_target_list',()=>({result:'success',refresh_type:error==='mode'?'normal':'immediately',refresh_rob_target_time:Math.floor(r.session.now())+1000,rob_target_list:[]}));
    await task(r,'daily',{scope:['14']},true);assert.equal(r.calls('escort_refresh_rob_target_list').length,1,error);assert.equal(r.calls('escort_rob_target').length,0);
  }
});
test('cart paid refresh is bounded when refreshed targets never qualify', async()=>{
  const r=escortFixture({diamonds:10000});r.on('escort_refresh_rob_target_list',body=>{r.resources.set('blood_diamond',r.resources.get('blood_diamond')-200);return {result:'success',...body,refresh_rob_target_time:Math.floor(r.session.now())+1000,rob_target_list:[]};});
  await task(r,'daily',{scope:['14']});assert.ok(r.calls('escort_refresh_rob_target_list').length>0);assert.ok(r.calls('escort_refresh_rob_target_list').length<=3);
});
test('cart paid refresh works through the native controller queue contract',async()=>{const r=escortFixture();descriptorController(r);await task(r,'daily',{scope:['14']});assert.equal(r.calls('escort_rob_target').length,1);});
function earthFixture({all=false,picks=0,cap=20,count=3,stack=false}={}) {
  const r=dailyFixture();r.C.cfg.earthUseAll=all;r.C.cfg.autoUseMiningBag=false;
  const info={project_list:[],project_max_count:1,dig_depth:150,dig_count:picks,dig_max_count:cap};
  const bag={max_count:100,item_list:stack?[{item_id:100,template_id:6000005,count}]:Array.from({length:count},(_,i)=>({item_id:100+i,template_id:6000005,count:1}))};
  r.set('query_mining_info',info);r.set('query_bag_info',bag);r.tables.set('mining_quarry',[{ID:9,need_layer:150,need_time:120,dig_count:2,tnt_count:0}]);
  r.on('use_item',body=>{const row=bag.item_list.find(x=>x.item_id===body.item_id);row.count--;bag.item_list=bag.item_list.filter(x=>x.count>0);info.dig_count=Math.min(cap,info.dig_count+3);r.set('query_bag_info',bag);r.set('query_mining_info',info);return {result:'success',...body};});
  r.on('add_mining_project',body=>{info.dig_count-=2;info.project_list.push({id:body.id,endtime:r.session.now()+100});r.set('query_mining_info',info);return {result:'success',...body};});return Object.assign(r,{earthInfo:info,earthBag:bag});
}
test('earthUseAll consumes every acknowledged heart only when refill was needed', async()=>{
  for(const all of [false,true]) {const r=earthFixture({all});await task(r,'workshop',{mode:'produce'});assert.equal(r.calls('use_item').length,all?3:1);assert.equal(r.calls('add_mining_project').length,1);}
  const r=earthFixture({all:true,picks:2});await task(r,'workshop',{mode:'produce'});assert.equal(r.calls('use_item').length,0);
});
test('earthUseAll respects stack count, auto-use switch and durability cap', async()=>{
  const stacked=earthFixture({all:true,stack:true});await task(stacked,'workshop',{mode:'produce'});eq(stacked.calls('use_item').map(p=>p.body),[{item_id:100},{item_id:100},{item_id:100}]);
  const capped=earthFixture({all:true,cap:5});await task(capped,'workshop',{mode:'produce'});assert.equal(capped.calls('use_item').length,2);
  const disabled=earthFixture({all:true});disabled.C.cfg.autoUseEarthHeart=false;await task(disabled,'workshop',{mode:'produce'});assert.equal(disabled.calls('use_item').length,0);
});
test('earth refill stale bag or unchanged durability cannot consume another item', async()=>{
  for(const error of ['bag','picks','ack']) {
    const r=earthFixture({all:true});r.on('use_item',body=>{if(error!=='bag'){r.earthBag.item_list.shift();r.set('query_bag_info',r.earthBag);}if(error!=='picks'){r.earthInfo.dig_count+=3;r.set('query_mining_info',r.earthInfo);}return {result:'success',item_id:error==='ack'?999:body.item_id};});
    await task(r,'workshop',{mode:'produce'},true);assert.equal(r.calls('use_item').length,1,error);assert.equal(r.calls('add_mining_project').length,0);
  }
});
test('autoEnter uses native mining entrance only while enabled and not in another task', async()=>{
  const r=miningFixture();let calls=0;r.miningView.mapMode=false;r.miningView.node={activeInHierarchy:true};r.miningView.openDistrict=async()=>{calls++;r.miningView.mapMode=true;};r.miningView.backgrounded=false;
  r.C.cfg.enabled=true;r.C.cfg.autoEnter=true;await r.C.tickOnce();await flush(100);assert.equal(calls,1);
});
test('autoEnter disabled waits at entrance without changing view or mining', async()=>{
  const r=miningFixture();let calls=0;r.miningView.mapMode=false;r.miningView.node={activeInHierarchy:true};r.miningView.openDistrict=async()=>{calls++;};r.miningView.backgrounded=false;
  r.C.cfg.enabled=true;r.C.cfg.autoEnter=false;await r.C.tickOnce();await flush(100);assert.equal(calls,0);assert.equal(r.calls('dig_block').length,0);assert.match(r.C.statusInfo().status,/进入矿区/);
});
test('autoEnter does not repeatedly navigate or compete with a running daily task', async()=>{
  const r=miningFixture();let calls=0;r.miningView.mapMode=false;r.miningView.node={activeInHierarchy:true};r.miningView.backgrounded=false;r.miningView.openDistrict=async()=>{calls++;};
  r.C.cfg.enabled=true;r.C.cfg.autoEnter=true;await r.C.tickOnce();await flush(100);await r.C.tickOnce();await flush(100);assert.equal(calls,1);
  r.C.activeTask={status:'running'};await r.clock.advance(4500);await r.C.tickOnce();await flush(100);assert.equal(calls,1);
});
test('cart paid target refresh also honors the remaining total spend budget',async()=>{
  const r=escortFixture({diamonds:10000});r.C.cfg.spendBudget=400;
  r.on('escort_refresh_rob_target_list',body=>{r.resources.set('blood_diamond',r.resources.get('blood_diamond')-200);return {result:'success',...body,refresh_rob_target_time:Math.floor(r.session.now())+1000,rob_target_list:[]};});
  await task(r,'daily',{scope:['14']});assert.equal(r.calls('escort_refresh_rob_target_list').length,2);assert.equal(r.C.spendTotal(),400);
});
test('mine guards reject malformed reward or target data before consuming attempts',async()=>{
  for(const error of ['rewards','targets','research']) {
    const r=guardsFixture();
    if(error==='rewards')r.set('query_all_mine_rewards',{all_mine_rewards:[]});
    if(error==='targets')r.set('query_mine_rob_target_list',{result:'success',rob_target_list:[{...r.guardTargets[0],guard_time:-1}]});
    if(error==='research')r.C.cfg.mineResearchMask=4096;
    const out=await task(r,'daily',{scope:['mine_guards']});assert.equal(r.calls('mine_rob_target').length,0);assert.equal(out.partial,true,error);
  }
});
test('mine guards stop immediately when readback resources cover the selected research',async()=>{
  const r=guardsFixture({attempts:2}),keys=nativeModules().get('ResourceTypes').RESOURCE_KEYS;
  r.on('mine_rob_target',body=>{r.guardTimes.remain_rob--;r.set('query_mine_times',{mine_times:r.guardTimes});r.resources.set(keys[7],1000);r.resources.set(keys[8],10);return {...battleFixture,...body};});
  await task(r,'daily',{scope:['mine_guards']});assert.equal(r.calls('mine_rob_target').length,1);
});
test('daily cave shortage refills before challenge and honors earthUseAll',async()=>{
  const r=earthFixture({all:true});r.earthInfo.cave_levels=[1,1,1,1,1];r.earthInfo.cave_challenge_nums=[0,0,1,0,0];r.earthInfo.cave_buy_challenge_nums=[0,0,0,0,0];r.set('query_mining_info',r.earthInfo);
  r.tables.set('cave_event',[{ID:1,cave_type:3,level:1,pickaxe_count:2,bp_limit:1}]);r.set('query_cave_event_config_info',{cave_open_config:Array.from({length:7},(_,i)=>({day:i+1,cave_types:i===5?[3]:[]}))});
  const world={port:r.port,now:r.session.now,generation:1,snapshot:r.earthInfo,consume(){this.snapshot=r.data.get('query_mining_info_ret');},result(reply){assert.equal(reply.result,'success');},query(){return {id:'world.query',name:'query_mining_info',body:{},readonly:true,validate(){world.consume();}};}};r.app.miningWorld=world;r.C.cfg.spendAllowCaveBuy=false;
  r.on('solve_cave_event',body=>{const info=r.data.get('query_mining_info_ret');info.cave_challenge_nums[2]--;info.dig_count-=2;r.set('query_mining_info',info);return {...battleFixture,...body};});
  await task(r,'daily',{scope:['9']});assert.equal(r.calls('use_item').length,3);assert.equal(r.calls('solve_cave_event').length,1);assert.ok(r.packets.findIndex(p=>p.command==='use_item')<r.packets.findIndex(p=>p.command==='solve_cave_event'));
});
test('earth refill verifies mining bag debit and never wastes bags after hearts reached the target',async()=>{
  const r=earthFixture({all:true,count:1});r.C.cfg.autoUseMiningBag=true;r.resources.set('ultimate_tool',10);await task(r,'workshop',{mode:'produce'});assert.equal(r.calls('use_item').length,1);assert.equal(r.calls('use_mining_tool').length,0);
  const b=earthFixture({count:0});b.C.cfg.autoUseMiningBag=true;b.resources.set('ultimate_tool',2);b.on('use_mining_tool',body=>{b.resources.set('ultimate_tool',2-body.num);b.earthInfo.dig_count+=5*body.num;b.set('query_mining_info',b.earthInfo);return {result:'success',...body};});await task(b,'workshop',{mode:'produce'});assert.equal(b.calls('use_mining_tool').length,1);
});
test('autoEnter opens the native mining tab from main but never from an unrelated panel',async()=>{
  for(const main of [true,false]) {const r=miningFixture();let calls=0;r.app.mainVisible=main;r.app.openMining=async()=>{calls++;r.app.mainVisible=false;};r.C.cfg.enabled=true;await r.C.tickOnce();await flush(100);assert.equal(calls,main?1:0);}
});
await runTests(tests,'Creator feature wiring');
