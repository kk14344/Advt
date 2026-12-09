import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {nativeModule} from './native/runtime.mjs';
import {NativeSimulator, RULES, usable} from './battle_v2_runner.mjs';

const cat = nativeModule('BattleV2TalentCatalog');
const {BattleV2Kernel} = nativeModule('BattleV2Kernel');
const {v2PercentBuffDefinition} = nativeModule('BattleV2BuffCatalog');
const {BattleV2Talents} = nativeModule('BattleV2Talents');
const clone = value => JSON.parse(JSON.stringify(value));
const melee = {ID:1000001, name:'普通攻击', effect_type:1, param:100, trigger_chance:100};
const critical = {ID:1000002, name:'暴击', effect_type:2, param:200, trigger_chance:100};
const pure = {ID:1000003, name:'纯粹', effect_type:13, param:100, trigger_chance:100};
const heal = {ID:1000004, name:'恢复', effect_type:9, param:100, trigger_chance:100};
const zeroCultivation = Array.from({length:6}, () => [0,0]);
const team = (skills = [melee], ranks = {}) => ({max_bp:10000, shield:0, speed:50, defense:50,
  dodge:0, authority:0, defense_before_enemy_debuff:50, resist_lethal_num:0,
  permanent_seals:{}, coop_skill_ids:{}, skills, cultivation:clone(zeroCultivation), talents:{ranks}});
const simulator = (rows = [melee, critical, pure, heal], buffers = []) => new NativeSimulator({active:rows, buffers});
const state = () => ({openingMaxHp:10000,maxHp:10000,hp:10000,four:[50,50,0,0],originalFour:[50,50,0,0],buffs:[],
  dead:false,deathId:0,turnCount:0,skillUses:{},lastSkill:null,lethal:{charges:0,retainHp:1}});

// Isolated effect tests use a test-only rank seam after construction, so unrelated
// prerequisite talents cannot conceal an arithmetic or ordering regression.
function isolated(left = {}, right = {}) {
  const states = [state(),state()], shields = [], heals = [], injuries = [], clears = [], dodges = [];
  const talents = new BattleV2Talents({}, states, {team:i=>states[i],
    shield:(...args)=>shields.push(args), heal:(...args)=>heals.push(args), injury:(...args)=>injuries.push(args),
    clear:(...args)=>clears.push(args), dodge:(...args)=>dodges.push(args), reflect(){}});
  talents.ranks = [left,right]; talents.enabled = true;
  return {talents,states,shields,heals,injuries,clears,dodges};
}

function allocation(target) {
  const ranks = {};
  for (const school of target.schools) {
    let spent = 0;
    for (const node of cat.BATTLE_V2_TALENTS.filter(n => n.branch === school && n.unlockPoints < target.unlockPoints &&
      !['capstone','mastery'].includes(n.tier)).sort((a,b)=>a.unlockPoints-b.unlockPoints)) {
      const rank = Math.min(node.maxRank, Math.max(0,target.unlockPoints-spent));
      if (rank) { ranks[node.id] = rank; spent += rank * node.cost; }
    }
    assert.ok(spent >= target.unlockPoints, target.id);
  }
  ranks[target.id] = target.maxRank;
  return cat.validatedTalentRanks(ranks);
}

test('all 51 maximum-rank nodes run through native compilation, kernel and report validation', () => {
  const sim = simulator();
  const seen = new Set();
  for (const node of cat.BATTLE_V2_TALENTS) {
    const ranks = allocation(node);
    // Includes three mastery trees, both capstones of each branch and all hybrids.
    const result = sim.duel([team([critical,heal,pure].map(row=>({...row,times_limit:1})),ranks), team([melee])],17,'left',true);
    assert.equal(result.battle_v2_report.version,2,node.id);
    assert.ok(result.events.length > 0,node.id);
    seen.add(node.id);
  }
  assert.equal(seen.size,51);
});

test('opening native shield uses max with iron curtain, then domain and mastery exactly once', () => {
  const ranks = {iron_curtain:3,royal_resistance:2,defense_floor:3,blood_verdict:3,sacred_damage_cap:4,
    royal_wound:4,shield_reinforcement:2,royal_domain:1,guard_mastery:5};
  cat.validatedTalentRanks(ranks);
  const left = {...team([pure],ranks),shield:1000};
  const right = {...team([pure]),shield:4000};
  const result = simulator().duel([left,right],1,'left',true);
  assert.equal(result.a_effective.shield,9100); // (max(1000,3500)+3500)*1.30
  assert.equal(result.b_effective.shield,4000);
  assert.deepEqual(left.shield,1000);
});

test('F2 healing mastery, lock charges, same-turn protection and spring recovery', () => {
  const f2 = JSON.parse(fs.readFileSync(new URL('./examples/current_f2_battle_v2.json',import.meta.url),'utf8'));
  const ranks = f2.battle_v2_talents.ranks;
  const fatal = {ID:1000009,name:'双段致死',effect_type:13,param:100,trigger_chance:100,
    gm_combo_effects:[{effect_type:13,param:10000},{effect_type:13,param:10000}]};
  const result = simulator([melee,heal,fatal]).duel([team([heal],ranks),team([fatal])],2,'right',true);
  assert.equal(result.a_effective.lethal_charges,2);
  const damage = result.battle_v2_report.events.filter(e=>e.kind==='damage'&&e.target===0);
  assert.equal(damage.filter(e=>e.data.protectedBy==='lethal').length,2);
  assert.ok(damage.some(e=>e.data.protectedBy==='lethal_turn_guard'));
  const heals = result.battle_v2_report.events.filter(e=>e.kind==='heal'&&e.target===0);
  // Agile footwork resolves before lock recovery; its growing dodge also raises
  // the native healing factor (1 + dodge / 200).
  assert.equal(heals[0].data.applied,3900); // 20% × (1+100/200) × 1.3
  assert.ok(heals.some(e=>e.data.applied===6500)); // 20% × (1+300/200) × 1.3
  assert.ok(heals.some(e=>e.data.applied===9750)); // second lock: 30% × 2.5 × 1.3
});

test('injury resistance multiplies, full mastery caps it, safeguard ignores next injury', () => {
  const h=isolated({purifying_spring:2,immortal_throne:1});
  h.states[0].buffs=[{kind:'shield',remaining:null,shield:100}];
  assert.ok(Math.abs(h.talents.injury(0,0.8)-0.448)<1e-12); // .8 × .7 × .8
  h.talents.ranks[0].healing_mastery=5;
  assert.equal(h.talents.injury(0,0.8),0.35);
  h.talents.side(0).nextHeal=true;
  assert.equal(h.talents.injury(0,0.8),0);
});

test('overflow shield only triggers on crossing 100%, eternal shield has its cap', () => {
  const h=isolated({overflow_guard:3,eternal_breath:1});
  h.states[0].hp=11000;h.talents.afterHeal(0,9000,2000);
  assert.deepEqual(h.shields,[[0,2000]]);
  h.talents.afterHeal(0,10500,500);assert.equal(h.shields.length,1);
  h.states[0].hp=30000;h.talents.afterHeal(0,10000,20000);
  assert.deepEqual(h.shields.at(-1),[0,6000]);
  assert.equal(h.talents.status(0,1,'poison',2),'immune');
});

test('opening charges add, defense floor uses defense before enemy debuffs, second wind is conditional', () => {
  const h=isolated({defense_floor:3,guard_mastery:5,desperate_safeguard:3,undying_spring:1,fate_blades:1,second_wind:2});
  h.talents.defenseBaseline=[800,50];
  assert.equal(h.talents.openingCharges(0),3);
  assert.equal(h.talents.defense(0,-50),520); // (55%+10%) × 800
  h.states[0].hp=2999;assert.equal(h.talents.selection(0).healChancePoints,6);
  h.states[0].hp=3000;assert.equal(h.talents.selection(0).healChancePoints,0);
});

test('narrow escape, royal-domain first-control immunity and steadfast duration shortening', () => {
  const h=isolated({royal_domain:1,steadfast:4});h.talents.beginTurn(1);
  h.states[0].buffs=[{kind:'shield',remaining:null,shield:100}];
  assert.equal(h.talents.status(0,1,'timed_seal',3),'immune');
  assert.equal(h.talents.status(0,1,'timed_seal',3),2);
  assert.equal(h.talents.status(0,1,'timed_seal',3),3);
  h.talents.side(0).escapeTurn=h.talents.globalTurn;
  assert.equal(h.talents.status(0,1,'injury',2),'immune');
});

test('native skill copy retains combo history, DOT and expiry use the native pipeline', () => {
  const combo={ID:1000010,name:'先回复再纯粹',effect_type:13,param:100,trigger_chance:100,
    buffer_id:1,gm_combo_effects:[{effect_type:9,param:25},{effect_type:13,param:150}]};
  const copy={ID:1000011,name:'复制',effect_type:14,param:100,trigger_chance:100};
  const buffers=[{ID:1,name:'poison',type:1,start:'end',factor:10,turn_times:2,chance:100}];
  const r=simulator([melee,combo,copy],buffers).duel([team([combo]),team([copy])],1,'left',true);
  assert.ok(r.battle_v2_report.events.some(e=>e.kind==='damage'&&e.data.source==='poison'));
  assert.ok(r.events.some(e=>e.skill_id===copy.ID&&e.effective_skill_id===combo.ID));
  assert.ok(r.battle_v2_report.events.some(e=>e.kind==='buff_remove'&&e.data.reason==='expire'));
});

test('seals keep strict probability bounds and slot limits', () => {
  const mine=state(),enemy=state(),row={...critical,trigger_chance:7};
  mine.buffs=[{kind:'timed_seal',remaining:1,seal:{effectType:2,lowerChance:7,upperChance:0}}];
  assert.equal(usable(row,0,1,mine,enemy,{},false,false,{}),true);
  assert.equal(usable({...row,trigger_chance:8},0,1,mine,enemy,{},false,false,{}),false);
  assert.equal(usable({...row,times_limit:1},0,1,mine,enemy,{0:1},false,false,{}),false);
});

test('ratio swap is recorded separately from actual damage and healing', () => {
  const swap={ID:1000012,name:'比例互换',effect_type:17,param:0,trigger_chance:100};
  const r=simulator([melee,swap]).duel([team([melee]),team([swap])],1,'left',true);
  assert.ok(r.events.some(e=>e.hp_ratio_swapped));
  assert.ok(r.events.every(e=>e.dmg_to_enemy>=0&&e.self_heal>=0));
  assert.ok(r.events.some(e=>e.hp_ratio_swapped&&e.enemy_hp_delta>0&&e.dmg_to_enemy===0));
});
