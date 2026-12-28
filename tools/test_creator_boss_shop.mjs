import fs from 'node:fs';
import assert from 'node:assert/strict';
import {dailyFixture, task, runTests, eq, flush} from './test_creator_adapter.mjs';

const options=process.argv[2]?{files:['bundle.js'],overrides:{'bundle.js':fs.readFileSync(process.argv[2],'utf8')}}:{};
const cases=[],test=(name,fn)=>cases.push({name,fn});
function fixture() {
  const r=dailyFixture(options);
  const until=r.until;r.until=(fn,message)=>until(fn,message,1200);
  r.player.ownId='77000001_2';
  return r;
}
const guildDaily={scope:['guild_boss']};
function guild(){
  const r=fixture();
  r.set('query_guild',{guild_info:{guild_id:35}});
  r.info={boss_reset_time:Math.floor(r.session.now())+3600,boss_id:3,kill_boss_record:[1,2],buy_count:6,attack_count:0};
  r.resources.set('guild_boss_ticket',8);
  r.on('query_guild_boss_info',()=>r.info);
  r.on('guild_boss_reward',body=>{(r.info.reward_state_list ||= []).push(body.boss_id);return {...body,result:'success'};});
  r.fight=body=>{
    r.info.attack_count++;
    r.resources.set('guild_boss_ticket',r.resources.get('guild_boss_ticket')-1);
    return {...body,attack_count:r.info.attack_count,boss_bp:'9259907094240184',result:'success'};
  };
  r.on('guild_boss_challenge',r.fight);
  return r;
}
test('guild claims old and fresh kills, repeated daily claims new chest without another challenge or ticket purchase',async()=>{
  const r=guild();r.info.reward_state_list=[2];r.info.buy_count=4;
  r.on('guild_boss_buy_ticket',({count})=>({buy_count:r.info.buy_count+=count,result:'success'}));
  r.on('guild_boss_challenge',body=>{r.info.kill_boss_record.push(3);r.info.boss_id=4;return {...r.fight(body),boss_bp:'0'};});
  const first=await task(r,'daily',guildDaily);
  assert.match(first.dailyReport.rows[0].detail,/新领 2/);
  assert.equal(first.guildBossDone.account,r.player.ownId);
  eq(r.calls('guild_boss_reward').map(t=>t.body.boss_id),[1,3]);
  r.info.kill_boss_record.push(4);r.info.boss_id=5;
  await task(r,'daily',guildDaily);await task(r,'daily',guildDaily);
  eq(r.info.reward_state_list,[2,1,3,4]);
  assert.equal(r.calls('guild_boss_challenge').length,1);
  eq(r.calls('guild_boss_buy_ticket').map(x=>x.body),[{count:2}]);
});
test('guild empty repeated fields and a fully cleared week, then the same IDs in a new week',async()=>{
  const r=guild();Object.assign(r.info,{boss_id:15,kill_boss_record:Array.from({length:15},(_,i)=>i+1),kill_boss_count:15,buy_count:0});
  await task(r,'daily',guildDaily);
  assert.equal(r.calls('guild_boss_reward').length,15);
  assert.equal(r.calls('guild_boss_challenge').length+r.calls('guild_boss_buy_ticket').length,0);
  for(const job of r.clock.jobs.values())job.at+=7*86400000;
  r.clock.time+=7*86400000;r.info.boss_reset_time+=604800;delete r.info.reward_state_list;
  await task(r,'daily',guildDaily);assert.equal(r.calls('guild_boss_reward').length,30);
});
test('guild stops across a weekly rollover during claim',async()=>{
  const r=guild();r.on('guild_boss_reward',b=>{r.info.boss_reset_time+=604800;return {...b,result:'success'};});
  const out=await task(r,'daily',guildDaily,true);
  assert.match(out.message,/周次/);assert.equal(r.calls('guild_boss_reward').length,1);assert.equal(r.calls('guild_boss_challenge').length,0);
});
for(const bad of ['wrong boss','missing readback','duplicate record','expired week']){
  test('guild rejects '+bad+' before further actions',async()=>{
    const r=guild();r.info.buy_count=0;
    if(bad==='expired week')r.info.boss_reset_time=1;
    if(bad==='duplicate record')r.info.kill_boss_record.push(2);
    r.on('guild_boss_reward',b=>({boss_id:bad==='wrong boss'?2:b.boss_id,result:'success'}));
    const x=await task(r,'daily',guildDaily,['wrong boss','missing readback'].includes(bad));
    assert.ok(x.partial);assert.equal(r.calls('guild_boss_challenge').length+r.calls('guild_boss_buy_ticket').length,0);
    assert.ok(r.calls('guild_boss_reward').length<=1);
    if(r.calls('guild_boss_reward').length)assert.equal(x.dailyReport.rows[0].retry,false);
  });
}
test('manual guild recovers rejected attempts without counting them, no ticket buy',async()=>{
  const r=guild();let attempts=0;
  r.on('guild_boss_challenge',b=>++attempts<3?{...b,result:'failure'}:r.fight(b));
  const out=await task(r,'guild_boss',{count:3});assert.equal(attempts,5);
  assert.equal(out.guildBossDone.account,r.player.ownId);assert.match(out.message,/挑战 3 次/);
  assert.equal(r.calls('guild_boss_buy_ticket').length,0);
});
test('guild rejection with ticket drift cannot retry',async()=>{
  const r=guild();r.on('guild_boss_challenge',b=>{r.resources.set('guild_boss_ticket',7);return {...b,result:'failure'};});
  await task(r,'guild_boss',{count:4},true);assert.equal(r.calls('guild_boss_challenge').length,1);
});
test('guild persistent failure is bounded',async()=>{
  const r=guild();r.on('guild_boss_challenge',b=>({...b,result:'failure'}));
  const out=await task(r,'guild_boss',{count:5});assert.ok(out.partial);
  assert.equal(r.calls('guild_boss_challenge').length,5);assert.ok(!out.guildBossDone);
});
test('guild unconfirmed write never retried',async()=>{
  const r=guild();r.on('guild_boss_challenge',()=>{throw Error('timeout');});
  await task(r,'guild_boss',{count:3},true);assert.equal(r.calls('guild_boss_challenge').length,1);
});
function mining(){
  const r=fixture();r.resources.set('demon_medal',6);
  r.info={cave_boss_lv:31,cave_boss_bp:0,cave_boss_end_time:r.session.now()+999};
  r.on('query_mining_info',()=>r.info);
  r.on('challenge_cave_boss',()=>{r.resources.set('demon_medal',r.resources.get('demon_medal')-2);return {...r.info,result:'success'};});
  return r;
}
test('mine can repeat at cap with same timer and two medals per win',async()=>{
  const r=mining();const out=await task(r,'mining_boss',{count:6});
  assert.equal(r.calls('challenge_cave_boss').length,3);assert.match(out.message,/击败 3 次/);
});
test('mine without medal change halts after first uncertain reply',async()=>{
  const r=mining();r.on('challenge_cave_boss',{...r.info,result:'success'});
  await task(r,'mining_boss',{count:3},true);assert.equal(r.calls('challenge_cave_boss').length,1);
});
test('mine unlock once and verify changing level',async()=>{
  const r=mining();r.info.cave_boss_lv=0;r.resources.set('demon_medal',154);
  r.on('unlock_cave_boss',()=>{r.info.cave_boss_lv=1;r.resources.set('demon_medal',4);return {...r.info,result:'success'};});
  r.on('challenge_cave_boss',()=>{r.resources.set('demon_medal',r.resources.get('demon_medal')-2);r.info.cave_boss_lv++;return {...r.info,result:'success'};});
  await task(r,'mining_boss',{count:3});assert.equal(r.calls('unlock_cave_boss').length,1);assert.equal(r.calls('challenge_cave_boss').length,2);
});
for (const why of ['bag','medal','expired','daily done']){
  test('mine skips when '+why,async()=>{
    const r=mining();
    if(why==='bag')r.set('query_bag_info',{max_count:4,item_list:[]});
    if(why==='medal')r.resources.set('demon_medal',1);
    if(why==='expired')r.info.cave_boss_end_time=1;
    if(why==='daily done')r.set('query_liveness_info',{liveness_list:[{liveness_id:12,completion_count:1,is_reward:true}]});
    await task(r,'daily',{scope:['12']});assert.equal(r.calls('challenge_cave_boss').length,0);
  });
}
const item=(id=201,price=1000,key=10000031)=>({merchant_type:2,order_id:id,is_done:false,need_type1:2,need_num1:price,need_type2:0,need_num2:0,reward_info:[{reward_type:1,param1:key,param2:1}]});
function shop(){
  const r=fixture();r.resources.set('blood_diamond',5000);
  r.api.setOptions({dailyMysteryShop:false,mysteryRefreshLimit:0});
  r.api.setMysteryProducts(['1:10000031']);
  r.info={reset_time:r.session.now()+999,buy_refresh_times:0,order_list:[item(),item(202,500,10000008)]};
  r.on('query_merchant',()=>r.info);
  r.on('merchant_exchange',b=>{
    const order=r.info.order_list.find(v=>v.order_id===b.order_id);order.is_done=true;
    r.resources.set('blood_diamond',r.resources.get('blood_diamond')-order.need_num1);
    return {...b,result:'success'};
  });
  r.on('merchant_reset',b=>{r.info.order_list=[item(203)];r.info.buy_refresh_times++;r.resources.set('blood_diamond',r.resources.get('blood_diamond')-50*r.info.buy_refresh_times);return {...b,...r.info,result:'success'};});
  return r;
}
async function runShop(r,mode='buy',deny=false){
  const requests=[],ledger={buy:0,refresh:0};
  assert.equal(r.api.runCmd('start_daily',mode==='daily'?{scope:['mystery_shop_enabled']}:{shopMode:mode}),true);
  for(let i=0;i<160;i++){
    await flush();const s=r.api.runCmd('daily_step');
    const q=s.mysteryBudget;
    if(q&&!q.acknowledged){
      requests.push(q);assert.equal(q.account,r.player.ownId);
      const denied=q.operation==='reserve'&&(deny||(q.kind==='refresh'&&q.amount>r.C.cfg.mysteryRefreshLimit));
      if(!denied)ledger[q.kind]+=q.operation==='refund'?-q.amount:q.amount;
      assert.ok(r.context.__MWA_MYSTERY_ACK(q.generation,q.token,q.operation,denied?'cap':'ok',ledger[q.kind]));
    }
    if(s.done)return {...s,ledger,requests};
    await r.clock.advance(100);
  }
  throw Error('shop stalled');
}
test('manual preview is read-only with daily disabled',async()=>{
  const r=shop(),out=await runShop(r,'preview');
  assert.match(out.message,/神秘之石×1 1000钻/);assert.match(out.message,/魂晶全套礼包/);
  eq(r.packets.map(x=>x.command),['query_merchant']);assert.equal(out.requests.length,0);
});
for(const mode of ['buy','daily']){
  test('zero refresh still buys selected current shelf '+mode,async()=>{
    const r=shop();r.api.setOptions({dailyMysteryShop:mode==='daily',mysteryRefreshLimit:0});
    const out=await runShop(r,mode);assert.equal(out.error,false);assert.equal(out.ledger.buy,1000);
    eq(r.calls('merchant_exchange').map(x=>x.body),[{order_id:201,merchant_type:2}]);
    assert.equal(r.calls('merchant_reset').length,0);assert.match(out.dailyReport.rows[0].detail,/购买 1 单/);
  });
  test('three refreshes cost 300 with single limit 150 '+mode,async()=>{
    const r=shop();r.api.setOptions({dailyMysteryShop:mode==='daily',mysteryRefreshLimit:150});
    const out=await runShop(r,mode);
    eq(out.ledger,{buy:4000,refresh:300});eq(out.requests.filter(q=>q.kind==='refresh').map(q=>q.amount),[50,100,150]);
    assert.match(out.dailyReport.rows[0].detail,/下次刷新 200 钻/);
  });
}
for(const why of ['empty','below first price','denied','disabled','blocked','insufficient after refresh']){
  test('shop no paid refresh when '+why,async()=>{
    const r=shop();r.api.setOptions({mysteryRefreshLimit:150});
    if(why==='empty')r.api.setMysteryProducts([]);
    if(why==='below first price'){r.info.order_list.shift();r.api.setOptions({mysteryRefreshLimit:49});}
    if(why==='blocked')r.resources.set('blood_diamond',990);
    if(why==='insufficient after refresh'){r.info.order_list.shift();r.resources.set('blood_diamond',1049);}
    const out=await runShop(r,why==='disabled'?'daily':'buy',why==='denied');
    assert.equal(out.error,false);assert.equal(r.calls('merchant_reset').length+r.calls('merchant_exchange').length,0);
  });
}
test('refresh under a per-action cap then shop every new shelf',async()=>{
  const r=shop();r.info.order_list.shift();r.api.setOptions({mysteryRefreshLimit:100});
  const out=await runShop(r);
  eq(out.ledger,{buy:2000,refresh:150});eq(r.calls('merchant_reset').map(x=>x.body),[{merchant_type:2},{merchant_type:2}]);
  eq(r.calls('merchant_exchange').map(x=>x.body.order_id),[203,203]);
});
test('legacy cumulative settings never enable paid refresh',async()=>{
  const r=shop();r.api.setOptions({mysteryBuyBudget:0,mysteryRefreshBudget:900});
  const out=await runShop(r);eq(out.ledger,{buy:1000,refresh:0});
});
test('new quote after refresh request stops without charge',async()=>{
  const r=shop();r.info.order_list.shift();r.api.setOptions({mysteryRefreshLimit:50});
  r.on('query_merchant',()=>{if(r.calls('query_merchant').length>1)r.info.buy_refresh_times=1;return r.info;});
  const out=await runShop(r);eq(out.ledger,{buy:0,refresh:0});assert.equal(r.calls('merchant_reset').length,0);
});
for(const why of ['price','refused','timeout','wrong echo','readback']){
  test('shop settlement '+why,async()=>{
    const r=shop();
    if(why==='price')r.on('query_merchant',()=>{if(r.calls('query_merchant').length>1)r.info.order_list[0].need_num1=999;return r.info;});
    else r.on('merchant_exchange',b=>{if(why==='timeout')throw Error('timeout');return {...b,result:why==='refused'?'failure':'success',order_id:why==='wrong echo'?205:b.order_id};});
    const out=await runShop(r);
    const refund=['price','refused'].includes(why);
    assert.equal(out.ledger.buy,refund?0:1000);assert.equal(out.error,!refund);
    assert.equal(r.calls('merchant_exchange').length,why==='price'?0:1);
    if(refund)assert.equal(out.requests[1].token,out.requests[0].token);
    else assert.equal(out.dailyReport.rows[0].retry,false);
  });
}
test('daily mine runs once while the trial is uncompleted',async()=>{
  const r=mining();r.set('query_liveness_info',{liveness_list:[{liveness_id:12,completion_count:0,is_reward:false}]});
  const out=await task(r,'daily',{scope:['12']});assert.equal(r.calls('challenge_cave_boss').length,1);
  assert.match(out.dailyReport.rows[0].detail,/击败 1 次/);
});
test('guild reward-only daily still collects all 14 pending chests from saved done day',async()=>{
  const r=guild();
  Object.assign(r.info,{boss_id:15,kill_boss_record:Array.from({length:14},(_,i)=>i+1),kill_boss_count:14,attack_count:3});
  r.api.runCmd('set_guild_boss_done_days',{days:{[r.player.ownId]:Math.floor((r.session.now()+28800)/86400)}});
  const out=await task(r,'daily',guildDaily);assert.match(out.dailyReport.rows[0].detail,/新领 14/);
  assert.equal(r.calls('guild_boss_reward').length,14);assert.equal(r.calls('guild_boss_challenge').length,0);
});
test('disabled shop does not affect ordinary market or purchase paid orders',async()=>{
  const r=shop();r.info.order_list.push({...item(105,50),merchant_type:5});
  await task(r,'daily',{scope:['market_exchange']});assert.equal(r.calls('merchant_exchange').length,0);
});
test('all selected duplicate offers purchased with no purchase cap',async()=>{
  const r=shop();r.info.order_list=[item(201),item(202),item(203)];r.api.setOptions({mysteryRefreshLimit:0});
  const out=await runShop(r,'buy');assert.equal(out.ledger.buy,3000);
  eq(r.calls('merchant_exchange').map(x=>x.body.order_id),[201,202,203]);
  assert.equal(r.calls('merchant_reset').length,0);
});
test('manual procurement never issues normal market, guild or unrelated daily actions',async()=>{
  const r=shop();r.info.order_list.push({...item(105,50),merchant_type:5,need_type1:1});
  const out=await runShop(r,'buy');assert.equal(out.error,false);
  eq([...new Set(r.packets.map(p=>p.command))],['query_merchant','query_resource_list','merchant_exchange']);
  assert.equal(r.C.cfg.dailyMysteryShop,false);
});
test('success receipt then changed shelf cannot confirm the original order',async()=>{
  const r=shop();r.on('merchant_exchange',b=>{r.info.reset_time++;r.info.order_list=[{...item(),is_done:true}];return {...b,result:'success'};});
  const out=await runShop(r);assert.equal(out.error,true);assert.equal(out.ledger.buy,1000);
  assert.equal(out.dailyReport.rows[0].retry,false);
});
test('shop validates refresh price at count 12 before sending',async()=>{
  const r=shop();r.info.order_list.shift();r.info.buy_refresh_times=12;r.api.setOptions({mysteryRefreshLimit:650});
  const out=await runShop(r,'buy');
  eq(out.ledger,{buy:1000,refresh:650});assert.equal(r.calls('merchant_reset').length,1);
  assert.equal(out.requests.find(q=>q.kind==='refresh').amount,650);
});
await runTests(cases,'Creator guild, mining boss and mystery shop');
