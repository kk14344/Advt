/** Offline Battle V2 adapter. Gameplay is executed by the pinned native modules. */
import fs from 'node:fs';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import {nativeModule} from './native/runtime.mjs';

const {BattleV2Kernel} = nativeModule('BattleV2Kernel');
const {BattleV2LegacyCompiler} = nativeModule('BattleV2LegacyCompiler');
const catalog = nativeModule('BattleV2TalentCatalog');
const formation = nativeModule('FormationTalentState');
const {v2ActionTalentFamilies} = nativeModule('BattleV2LegacyCompiler');
const PROPS = ['speed', 'defense', 'dodge', 'authority'];
export const RULES = Object.freeze(nativeModule('BattleV2Rules').confirmedBattleV2Rules(
  {maxEvents: 50000, maxDeathTransitions: 1000}, {simultaneousDeath: 'draw', turnLimitResult: 'draw'}));

export function validateTalents(value, styles) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw Error('Battle V2 天赋必须为对象');
  if (value.rulesVersion !== catalog.BATTLE_V2_TALENT_RULESET) throw Error('Battle V2 天赋规则版本不匹配');
  const pool = formation.computeFormationTalentPool(styles);
  if (!value.pool || Object.keys(value.pool).length !== 5 ||
      Object.entries(pool).some(([key, number]) => !Number.isSafeInteger(value.pool[key]) || value.pool[key] !== number))
    throw Error('天赋点数池与当前阵容流派不一致，请重新读取或配点');
  const ranks = catalog.normalizeTalentRanks(value.ranks);
  const error = formation.validateTalentRanks(ranks, pool);
  if (error) throw Error(error);
  return {rulesVersion: catalog.BATTLE_V2_TALENT_RULESET, pool, ranks, ...formation.talentUsage(ranks, pool)};
}

// A deterministic local RNG; it does not claim to reproduce the server RNG stream.
function randomStream(seed) {
  let state = seed >>> 0;
  return () => { state += 0x6D2B79F5; let t = state; t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const integer = (rng, max) => 1 + Math.floor(rng() * max);

function initialTeam(team) {
  return {openingMaxHp: team.max_bp, maxHp: team.max_bp, hp: team.max_bp,
    four: PROPS.map(p => team[p]), originalFour: PROPS.map(p => team[p]), buffs: [],
    dead: false, deathId: 0, turnCount: 0, skillUses: {}, lastSkill: null,
    lethal: {charges: team.resist_lethal_num, retainHp: 1}};
}

const activeBuffs = state => state.buffs.filter(b => b.remaining === null || b.remaining > 0);
function sealed(row, mine, permanent) {
  if (row.trigger_chance >= 101) return false;
  return permanent[String(row.effect_type)] || activeBuffs(mine).some(b => b.kind === 'timed_seal' &&
    (!b.seal.effectType || b.seal.effectType === row.effect_type) &&
    (!b.seal.lowerChance || row.trigger_chance > b.seal.lowerChance) &&
    (!b.seal.upperChance || row.trigger_chance < b.seal.upperChance));
}

export function usable(row, index, turn, mine, enemy, uses, lastHit, enemyLastHit, permanent) {
  const myPercent = 100 * mine.hp / mine.maxHp, foePercent = 100 * enemy.hp / enemy.maxHp;
  if (row.times_limit > 0 && row.times_limit < 999 && (uses[index] || 0) >= row.times_limit) return false;
  if (row.turn_cond1 && turn <= row.turn_cond1 || row.turn_cond2 && turn >= row.turn_cond2) return false;
  if (row.self_bp_cond1 && myPercent <= row.self_bp_cond1 || row.self_bp_cond2 && myPercent >= row.self_bp_cond2) return false;
  if (row.enemy_bp_cond1 && foePercent <= row.enemy_bp_cond1 || row.enemy_bp_cond2 && foePercent >= row.enemy_bp_cond2) return false;
  if (row.turn_cond3 === 1 && !lastHit || row.turn_cond3 === 2 && lastHit ||
      row.turn_cond3 === 3 && !enemyLastHit || row.turn_cond3 === 4 && enemyLastHit) return false;
  if (row.cur_bp_cond === 1 && mine.hp <= enemy.hp || row.cur_bp_cond === 2 && mine.hp >= enemy.hp ||
      row.cur_bp_cond === 3 && mine.hp !== enemy.hp) return false;
  return !sealed(row, mine, permanent);
}

export class NativeSimulator {
  constructor(config) {
    this.config = config;
    this.compiler = new BattleV2LegacyCompiler({active: {rows: config.active}, buffers: {rows: config.buffers}, h5BuffCompatibility: true});
    this.rows = new Map(config.active.map(row => [row.ID, row]));
    this.families = new Map();
  }

  compile(actor, skill, miss, teams, previous, bufferIds = [0, 0, 0]) {
    return this.compiler.compile({actor, skill, sharedMiss: miss, bufferIds, exhaust: 0,
      cultivation: [teams[actor].cultivation, teams[1 - actor].cultivation], previous,
      selfProtection: {bypassShield: false, bypassLethal: false}});
  }

  family(row, teams) {
    if (!this.families.has(row.ID)) this.families.set(row.ID,
      v2ActionTalentFamilies(this.compile(0, row.ID, false, teams).action));
    return this.families.get(row.ID);
  }

  duel(teams, seed, forcedFirst, trace = false) {
    const rng = randomStream(seed);
    const options = {leftTalents: teams[0].talents, rightTalents: teams[1].talents,
      defenseBeforeEnemyDebuff: teams.map(t => t.defense_before_enemy_debuff)};
    const definitions = [...this.compiler.buffDefinitions(), ...teams.map((team, side) => ({
      id: 'native-opening-shield-' + side, kind: 'shield', duration: null,
      value: {basis: 'flat', constant: team.shield, perLevel: 0}, dispellable: true, immuneable: true}))];
    const kernel = new BattleV2Kernel(teams.map(initialTeam), definitions, RULES, [], options);
    for (const side of [0, 1]) if (teams[side].shield > 0) {
      // Use the kernel's setup path so native shield/iron curtain/domain are combined once.
      kernel.applySetup(side, 'native-opening-shield-' + side, 1, null);
    }
    const initial = kernel.snapshot();
    let actor = forcedFirst === 'left' ? 0 : forcedFirst === 'right' ? 1 :
      initial[0].four[0] === initial[1].four[0] ? integer(rng, 2) - 1 : initial[0].four[0] > initial[1].four[0] ? 0 : 1;
    let turn = 1;
    const uses = [{}, {}], lastHit = [false, false], history = [undefined, undefined], events = [];
    for (let round = 1; round <= 160 && !kernel.outcome(); round++, actor = 1 - actor) {
      let selected, compiled, miss = false;
      const actionTurn = turn;
      const before = kernel.snapshot();
      const nativeEvents = kernel.runPlanned(actor, (state, bonus = {}) => {
        const mine = state[actor], enemy = state[1 - actor], team = teams[actor];
        let roll = integer(rng, 100);
        selected = this.rows.get(1000001);
        for (const [index, row] of team.skills.entries()) {
          if (!usable(row, index, turn, mine, enemy, uses[actor], lastHit[actor], lastHit[1 - actor], team.permanent_seals)) continue;
          const family = this.family(row, teams);
          roll -= row.trigger_chance + (family.critical ? bonus.criticalChancePoints || 0 : 0) +
            (family.recovery ? bonus.healChancePoints || 0 : 0);
          if (roll <= 0) { selected = row; uses[actor][index] = (uses[actor][index] || 0) + 1; break; }
        }
        const probe = this.compile(actor, selected.ID, false, teams, history[1 - actor]);
        const dodge = Math.ceil(enemy.four[2] / (100 + enemy.four[2]) * 1000);
        miss = probe.requiresDodge && integer(rng, 1000) <= dodge;
        const bufferIds = ['buffer_id', 'buffer_id2', 'buffer_id3'].map(key => {
          const id = selected[key], buffer = this.config.buffers.find(b => b.ID === id);
          return buffer && integer(rng, 100) <= buffer.chance ? id : 0;
        });
        compiled = this.compile(actor, selected.ID, miss, teams, history[1 - actor], bufferIds);
        return compiled.action;
      });
      if (compiled) {
        history[actor] = compiled.history;
        lastHit[actor] = !miss;
        if (compiled.common.applied) turn = Math.max(1, turn + compiled.common.turnFixed);
      }
      if (trace) {
        const after = kernel.snapshot(), effectiveId = compiled?.common.effectiveSkill || 1000001;
        const row = this.rows.get(effectiveId) || selected || this.rows.get(1000001);
        events.push({round, turn: actionTurn, actor: actor ? 'B' : 'A', skill_id: selected?.ID || 0,
          effective_skill_id: effectiveId, skill_name: selected?.name || '行动取消', effect_type: row.effect_type,
          is_coop: !!teams[actor].coop_skill_ids[String(selected?.ID)], is_dodge: miss,
          dmg_to_enemy: nativeEvents.filter(e=>e.kind==='damage'&&e.target===1-actor).reduce((sum,e)=>sum+e.data.hpLoss,0),
          self_heal: nativeEvents.filter(e=>e.kind==='heal'&&e.target===actor).reduce((sum,e)=>sum+e.data.applied,0),
          self_hp_delta: after[actor].hp-before[actor].hp,
          enemy_hp_delta: after[1-actor].hp-before[1-actor].hp,
          hp_ratio_swapped: nativeEvents.some(e=>e.kind==='ratio_swap'),
          sealed: nativeEvents.some(e => e.kind === 'buff_apply' && e.data.definition === 'h5-timed_seal'),
          seal_turn: row.seal_turn || 0, seal_cond1: row.seal_cond1 || 0, seal_cond2: row.seal_cond2 || 0,
          a_bp: after[0].hp, b_bp: after[1].hp,
          a_shield: shieldOf(after[0]), b_shield: shieldOf(after[1])});
      }
      turn++;
    }
    if (!kernel.outcome()) kernel.finishTurnLimit();
    return {winner: kernel.outcome() === 'win' ? 'A' : kernel.outcome() === 'lose' ? 'B' : 'Draw',
      rounds: events.length, a_effective: effective(initial[0]), b_effective: effective(initial[1]), events,
      ...(trace ? {battle_v2_report: kernel.report()} : {})};
  }

  series(teams, runs, seed) {
    const result = {wins: 0, losses: 0, draws: 0};
    for (let i = 0; i < runs; i++) {
      const r = this.duel(teams, seed + i);
      result[r.winner === 'A' ? 'wins' : r.winner === 'B' ? 'losses' : 'draws']++;
    }
    return result;
  }
}

const shieldOf = state => state.buffs.filter(b => b.kind === 'shield').reduce((sum, b) => sum + b.shield, 0);
const effective = state => ({max_bp: state.maxHp, ...Object.fromEntries(PROPS.map((p, i) => [p, state.four[i]])), shield: shieldOf(state), lethal_charges: state.lethal.charges});

export function handle(request) {
  if (request.op === 'validate') return validateTalents(request.talents, request.styles);
  if (request.op === 'catalog') return {rulesVersion: catalog.BATTLE_V2_TALENT_RULESET, pointLimit: catalog.TALENT_POINT_LIMIT, talents: catalog.BATTLE_V2_TALENTS};
  const simulator = new NativeSimulator(request.config);
  if (request.op === 'trace') return simulator.duel(request.teams, request.seed, request.forced_first, true);
  if (request.op !== 'series') throw Error('Unknown Battle V2 operation');
  const left = simulator.series(request.teams, request.runs, request.seed);
  const right = request.symmetric ? simulator.series([request.teams[1], request.teams[0]], request.runs, request.seed + 1337) : null;
  const wins = left.wins + (right?.losses || 0), losses = left.losses + (right?.wins || 0), draws = left.draws + (right?.draws || 0);
  const total = request.runs * (right ? 2 : 1);
  return {wins, losses, draws, total, winrate: (wins + draws / 2) / total,
    ...(right ? {a_as_left: left, a_as_right: {wins: right.losses, losses: right.wins, draws: right.draws}} : {})};
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  // JSON lines protocol keeps configuration and public battle data off command lines.
  for await (const line of readline.createInterface({input: process.stdin, crlfDelay: Infinity})) {
    try { console.log(JSON.stringify({ok: true, result: handle(JSON.parse(line))})); }
    catch (error) { console.log(JSON.stringify({ok: false, error: error.message})); }
  }
}
