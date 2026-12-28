import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// Offline contract tests. Never load a browser profile, contact a server or build
// an executable. Native rules default to a versioned repository fixture; an
// explicit CREATOR_PUBLIC_BUNDLE override can audit another local public build.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NATIVE_FIXTURE = path.join(ROOT, 'tests/fixtures/creator-native-rules.js');
export const plain = x => x === undefined ? undefined : JSON.parse(JSON.stringify(x));
export const eq = (a, b, message) => assert.deepEqual(plain(a), plain(b), message);
export const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
export async function flush(n = 32) { for (let i = 0; i < n; i++) await Promise.resolve(); }

export class Clock {
  constructor() { this.time = Date.UTC(2026, 11, 4, 2); this.start = this.time; this.next = 1; this.jobs = new Map(); }
  set(fn, delay = 0, interval = false) { const id = this.next++; this.jobs.set(id, { fn, at: this.time + Math.max(1, Number(delay) || 0), interval: interval ? Math.max(1, delay) : 0 }); return id; }
  async advance(ms = 25) {
    const end = this.time + ms; let count = 0;
    while (true) {
      let next;
      for (const [id, job] of this.jobs) if (job.at <= end && (!next || job.at < next[1].at)) next = [id, job];
      if (!next) break;
      assert.ok(++count < 100000, 'fake timer runaway');
      const [id, job] = next; this.time = job.at;
      if (job.interval) job.at += job.interval; else this.jobs.delete(id);
      job.fn(); await flush();
    }
    this.time = end; await flush();
  }
}

let native;
export function nativeModules() {
  if (!native) native = loadNativeModules();
  return native;
}
export function loadNativeModules({ clock, activity = false } = {}) {
  const filename = process.env.CREATOR_PUBLIC_BUNDLE || NATIVE_FIXTURE;
  assert.ok(fs.existsSync(filename), 'Native Creator fixture missing: ' + filename);
  const definitions = new Map(), instances = new Map();
  const cc = { cclegacy: { _RF: { push() {}, pop() {} } } };
  // The game's shared Rollup Babel helper chunk is supplied by the engine.
  // These are language transforms, not substitute gameplay rules.
  const helpers = {
    extends: Object.assign,
    // The talent wire parser is synchronous, but its compiled client also
    // defines async read/save methods. Those methods are intentionally unused
    // by this fixture; keep their declarations loadable without emulating a
    // second async runtime in the test harness.
    asyncToGenerator() { return function () { throw new Error('Async native helper not exercised by this fixture'); }; },
    regeneratorRuntime() { return { mark: fn => fn }; },
    createForOfIteratorHelperLoose(value) { const iterator = value[Symbol.iterator](); return iterator.next.bind(iterator); },
    defineProperty(object, key, value) { Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true }); return object; },
    inheritsLoose(child, parent) { child.prototype = Object.create(parent.prototype, { constructor: { value: child, configurable: true, writable: true } }); Object.setPrototypeOf(child, parent); },
    wrapNativeSuper: Type => Type,
    createClass(Type, members, statics) { for (const [target, properties] of [[Type.prototype, members], [Type, statics]]) for (const p of properties || []) Object.defineProperty(target, p.key, { ...p, configurable: true, enumerable: false, ...(p.value ? { writable: true } : {}) }); return Type; }
  };
  const context = vm.createContext({ console, URL, TextDecoder, TextEncoder, Uint8Array,
    setTimeout: clock ? (fn, ms) => clock.set(fn, ms) : setTimeout,
    clearTimeout: clock ? id => clock.jobs.delete(id) : clearTimeout,
    System: { register(name, dependencies, declare) { definitions.set(name, { dependencies, declare }); } } });
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename, timeout: 5000 });
  if (!process.env.CREATOR_PUBLIC_BUNDLE) {
    const supplemental = path.join(ROOT, 'tests/fixtures/creator-supplemental-rules.js');
    vm.runInContext(fs.readFileSync(supplemental, 'utf8'), context, { filename: supplemental, timeout: 5000 });
    if (activity) {
      const activityFixture = path.join(ROOT, 'tests/fixtures/creator-activity-rules.js');
      vm.runInContext(fs.readFileSync(activityFixture, 'utf8'), context, { filename: activityFixture, timeout: 5000 });
    }
  }
  function get(name) {
    if (name === 'cc') return cc;
    if (name.endsWith('/rollupPluginModLoBabelHelpers.js')) return helpers;
    if (!name.startsWith('chunks://')) name = 'chunks:///_virtual/' + name.replace(/\.ts$/, '') + '.ts';
    if (instances.has(name)) return instances.get(name);
    const def = definitions.get(name); if (!def) return undefined;
    const out = {}; instances.set(name, out);
    const registration = def.declare((key, value) => { if (typeof key === 'object') return Object.assign(out, key); out[key] = value; return value; }, { id: name, meta: { url: name } });
    def.dependencies.forEach((dependency, index) => {
      const resolved = dependency.startsWith('.') ? new URL(dependency, name).href : dependency;
      const value = get(resolved); if (!value) { instances.delete(name); throw new Error(`Native dependency missing ${resolved} for ${name}`); }
      registration.setters[index]?.(value);
    });
    registration.execute(); return out;
  }
  return { get, filename, metadata: context.__CREATOR_NATIVE_FIXTURE_META, activityMetadata: context.__CREATOR_ACTIVITY_FIXTURE_META, loaded: () => [...instances.keys()] };
}

const EMPTY = new Set(('query_daily query_liveness_info query_mail_info query_vip query_resource_list query_troop_info query_user_base_info query_mining_info query_mining_project query_escort_info query_escort_times query_mine_info query_all_mine_rewards query_cultivation_info query_arena_rival query_vanity_maze_states query_vanity_troop query_vanity_goods query_guild query_guild_boss_info query_destiny_weapon query_weapon_star_info query_rune_loadouts query_rune_info query_social_info query_bag_info query_merchant query_resource_recycle query_carnival_config query_carnival_info query_adventure_maze_list take_check_in_reward escort_receive_reward escort_start get_mining_project_reward query_cave_event_config_info query_campaign_info query_expedition collect_dummy').split(' '));
const BODY = {
  dig_block: ['position', 'open_random_event'], collect_mine: ['x', 'y'], query_golem_info: ['x', 'y'], use_tnt: [],
  use_mining_tool: ['resource_id', 'num'], refresh_mining_area: ['golem_lv'],
  take_daily_prayer: ['index'], take_daily_alchemy: ['index'], open_mail: ['id'], take_vip_reward: ['vip_type'],
  add_mining_project: ['id'], challenge_arena_rival: ['rival_pos'], solve_cave_event: ['cave_type', 'cave_lv'], challenge_cave_boss: [], unlock_cave_boss: [],
  mine_receive_reward: ['mine_index'], mine_start: ['mine_index', 'mine_level'], guild_boss_challenge: ['boss_id'], guild_boss_reward: ['boss_id'], guild_boss_buy_ticket: ['count'],
  merchant_reset: ['merchant_type'], challenge_cave_boss: [], unlock_cave_boss: [],
  expedition_fight: ['enemy_id'], query_campaign_level: ['campaign_id'], battle_campaign: ['level_id'], buy_campaign_overtime: [],
  get_liveness_reward: ['liveness_id'], get_activity_reward: ['index'],
  take_fund_profit: ['key', 'step', 'exchange_id'], take_carnival_reward: ['key', 'step', 'exchange_id'],
  add_material: ['materials'], resource_recycle_click_finish: ['click_times'],
  upgrade_rune: ['rune_id', 'exp_rune_id_list'], rune_exchange: ['rune_id', 'rune_id2'], equip_rune: ['rune_id', 'equip_pos'],
  weapon_star_upgrade: ['weapon_id', 'upgrade_type'], challenge_friend: ['user_id'], query_store_info: ['time_stamp'],
  merchant_exchange: ['order_id', 'merchant_type'], merchant_soul_chip: [], recruit_mercenary: ['door_type'],
  send_gift: ['user_id'], escort_refresh_tramcar: ['refresh_type'], cultivate: ['cultivation_type', 'coefficient_type'],
  alloc_mercenary_exp: ['mercenary_id', 'target_level'], forge_mercenary_weapon: ['mercenary_id', 'extra_chance'], upgrade_mercenary_wakeup: ['mercenary_id'],
  sign_contract: ['mercenary_id'], upgrade_mercenary_force: ['mercenary_id'], change_mercenary_exproperty: ['mercenary_id', 'is_replace'],
  open_mercenary_artifact: ['mercenary_id', 'open_type'], upgrade_mercenary_artifact: ['mercenary_id'],
  choose_destiny_weapon: ['weapon_id', 'formation_id'], query_formation_talents: ['formationId', 'request_id'],
  buy_store_goods: ['goods_id', 'num'], vanity_exchange_goods: ['good_id', 'num'], buy_cave_challenge: ['cave_type'],
  query_mine_times: [], query_mine_rob_target_list: [], query_tramcar_list: [], query_rob_target_list: [],
  escort_refresh_rob_target_list: ['refresh_type'], escort_rob_target: ['target_user_id'],
  mine_rob_target: ['rob_type', 'target_user_id', 'mine_index', 'id', 'report_id']
};
export function validateBody(command, body) {
  const fields = BODY[command] || (EMPTY.has(command) ? [] : null);
  if (fields) eq(Object.keys(body).sort(), fields.slice().sort(), `${command} exact body keys`);
  if (command === 'dig_block') { eq(Object.keys(body.position).sort(), ['x', 'y']); assert.equal(typeof body.open_random_event, 'boolean'); }
  if (command === 'take_vip_reward') assert.equal(body.vip_type, 1, 'only Creator VIP type 1 is evidenced');
  if (command === 'use_mining_tool') { assert.ok([25, 26, 27, 29, 55].includes(body.resource_id)); assert.ok(Number.isInteger(body.num) && body.num >= 1 && body.num <= 5); }
  if (command === 'equip_rune') assert.ok(Number.isInteger(body.equip_pos) && body.equip_pos >= 1 && body.equip_pos <= 5);
  if (command === 'resource_recycle_click_finish') assert.ok(Number.isInteger(body.click_times) && body.click_times >= 0 && body.click_times <= 100);
}

export function runtime(options = {}) {
  const clock = options.clock || new Clock(), packets = [], faults = [], responses = new Map(), tables = new Map(), components = new Map();
  const modules = new Map(), resources = new Map(Object.entries({ gold_coin: 100000000, blood_diamond: 1000, soul_chip: 5000, tnt: 10, demon_medal: 0, guild_boss_ticket: 0, junior_tool: 0, intermediate_tool: 0, senior_tool: 0, ultimate_tool: 0, fatecrystal: 0, ...options.resources }));
  const data = new Map(); let inFlight = 0, maxInFlight = 0, mounted = true;
  const gameplayListeners = new Set();
  const player = { ownId: 'character-7', resources, resource: key => resources.get(key), module: name => data.get(name), runeControlPending: false };
  const session = { player, playerId: player.ownId, serverId: 30, state: { phase: 'ready', connection: null }, gateway: { isConnected: true }, serverChoices: [{ id: 30, name: 'Test' }], auth: { openid: 'account-distinct' }, publicDefinitions: { tables: {} }, now: () => clock.time / 1000 };
  if (options.observeGameplay === true) session.observeGameplay = handler => { gameplayListeners.add(handler); return () => gameplayListeners.delete(handler); };
  const port = { roster: player.roster, state: session.state, module: player.module, resource: player.resource, now: session.now, userId: () => player.ownId, serverId: () => session.serverId, battlePoint: () => 123456, leaderName: () => 'OfflineFixture' };
  const controller = { port, busy: false, suspended: false, needsRefresh: false };
  const app = { session, liveRoster: controller, hidden: true };
  class CreatorGameApp {} class MiningView {} class BattleView {}
  const miningView = { backgrounded: true };
  components.set(CreatorGameApp, [app]); components.set(MiningView, [miningView]); components.set(BattleView, []);
  modules.set('CreatorGameApp', { CreatorGameApp }); modules.set('MiningView', { MiningView }); modules.set('BattleView', { BattleView });
  const game = { _paused: false, _pausedByEngine: false, count: 0, stepCount: 0,
    _updateCallback() { this.count++; }, _pacer: { onTick() {} },
    step() { this.stepCount++; }, resumeByEngine() { if (this._pausedByEngine) { this._pausedByEngine = false; this._paused = false; } } };
  const scene = { getComponentsInChildren: type => mounted ? components.get(type) || [] : [], children: [] };
  const cc = { director: { getScene: () => mounted ? scene : null }, game, JsonAsset: class {}, resources: {
    get: key => tables.has(key.split('/').pop()) ? { json: { rows: tables.get(key.split('/').pop()) } } : null,
    load(key, type, cb) { cb(new Error('Unloaded fixture table ' + key)); }
  } };
  const document = {}; Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  const natives = options.native === false ? null : options.nativeModules || nativeModules();
  const system = { resolve: x => x, get(name) { if (name === 'cc') return cc; const short = name.replace('chunks:///_virtual/', '').replace(/\.ts$/, ''); return modules.has(short) ? modules.get(short) : natives?.get(name); } };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...args) { super(...(args.length ? args : [clock.time])); } static now() { return clock.time; } }
  const messages = [];
  const context = vm.createContext({ console, URL, Uint8Array, TextEncoder, TextDecoder, Date: FakeDate,
    performance: { now: () => clock.time - clock.start }, document, System: system, cc,
    setTimeout: (fn, ms) => clock.set(fn, ms), clearTimeout: id => clock.jobs.delete(id),
    setInterval: (fn, ms) => clock.set(fn, ms, true), clearInterval: id => clock.jobs.delete(id),
    chrome: { webview: { postMessage: message => messages.push(plain(message)) } },
    addEventListener() {}, removeEventListener() {}, requestAnimationFrame: fn => clock.set(() => fn(clock.time - clock.start), 16), cancelAnimationFrame: id => clock.jobs.delete(id)
  }); context.window = context; context.globalThis = context;
  session.gameplay = port.send = async (command, input) => {
    const body = plain(input || {}); packets.push({ command, body, at: clock.time }); inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      validateBody(command, body);
      const handler = responses.get(command);
      let result;
      if (handler) result = await handler(body, { command, player, session, app, data, resources });
      else if (data.has(command + '_ret')) result = plain(data.get(command + '_ret'));
      else throw new Error('Unfixture RPC: ' + command);
      if (result === undefined) throw new Error('Fixture did not return a reply: ' + command);
      const replyName = command === 'take_fund_profit' ? 'take_carnival_reward_ret' : command === 'buy_campaign_overtime' ? 'campaign_overtime_ret' : command + '_ret';
      if (result && result.__envelope) return result.__envelope;
      data.set(replyName, plain(result)); return plain(result);
    } catch (error) { faults.push({ command, error: String(error.message || error) }); throw error; }
    finally { inFlight--; }
  };
  const files = options.files || ['creator_background_guard.js', ...['00_core', '01_mining', '02_daily_tasks', '03_growth_tasks', '05_bridge'].map(x => 'creator/' + x + '.js')];
  const overrides = options.overrides || {};
  for (const relative of files) {
    const filename = path.join(ROOT, 'src', relative);
    const source = overrides[relative] === undefined ? fs.readFileSync(filename, 'utf8') : overrides[relative];
    vm.runInContext(source, context, { filename, timeout: 5000 });
  }
  const C = context.__MWA_CREATOR, api = context.__MWA_APP;
  C?.disposeBridge?.(); // Drive ticks explicitly; timer tests exercise the background guard itself.
  const rt = { clock, context, C, api, cc, game, app, controller, session, player, port, data, resources, tables, modules, miningView, packets, faults, messages,
    get inFlight() { return inFlight; }, get maxInFlight() { return maxInFlight; }, mount(value) { mounted = value; },
    emitGameplay: (name, body) => { for (const handler of [...gameplayListeners]) handler(name, body); },
    on: (name, handler) => responses.set(name, typeof handler === 'function' ? handler : () => plain(handler)),
    set: (name, value) => data.set(name.endsWith('_ret') ? name : name + '_ret', plain(value)),
    calls: command => packets.filter(p => p.command === command),
    async until(predicate, message = 'operation did not settle', attempts = 240) { for (let i = 0; i < attempts; i++) { await flush(); if (predicate()) return; await clock.advance(25); } throw new Error(message + ': ' + JSON.stringify(api?.snapshot?.().detail)); }
  };
  return rt;
}

export async function task(rt, name, payload = {}, expectedError = false) {
  const started = rt.api.runCmd('start_' + name, payload);
  assert.ok(started === true || started?.ok === true, `${name} did not start: ${JSON.stringify(started)}`);
  let result;
  await rt.until(() => { result = rt.api.runCmd((name === 'mine_collect' ? 'mine' : name) + '_step'); return result?.done; }, name + ' did not settle');
  if (expectedError) assert.equal(result.error, true, `${name} should reject invalid state: ${JSON.stringify(result)}`);
  else assert.notEqual(result.error, true, `${name}: ${result.message}`);
  return result;
}

export const tests = [];
export const test = (name, fn) => tests.push({ name, fn });
export async function runTests(cases, label) {
  let failures = 0;
  for (const { name, fn } of cases) {
    try { await fn(); console.log('PASS ' + name); }
    catch (error) { failures++; console.error('FAIL ' + name + '\n  ' + String(error.stack || error).split('\n').slice(0, 7).join('\n  ')); }
  }
  console.log(`${label}: ${cases.length - failures}/${cases.length} passed; ${failures} failed (offline; no live RPC)`);
  if (failures) process.exitCode = 1;
  return failures;
}

const simple = (options = {}) => runtime({ files: ['creator_background_guard.js', 'creator/00_core.js', 'creator/05_bridge.js'], ...options });
test('default native rules are reproducible repository fixtures', () => {
  if (process.env.CREATOR_PUBLIC_BUNDLE) return;
  const source = nativeModules();
  assert.equal(source.filename, path.join(ROOT, 'tests/fixtures/creator-native-rules.js'));
  assert.equal(source.metadata.engine, 'Cocos Creator 3.8.8');
  assert.equal(source.metadata.source_sha256, '030c0d32978c5cc4182a9c5ce0e0124b1ccc92ae6e19a5a0de9ec5e29a965077');
  assert.match(source.metadata.talent_wire_source_sha256, /^[0-9a-f]{64}$/);
  assert.equal(source.metadata.modules.length, 17);
});
test('bridge identity, ready and exact C# snapshot DTO', () => {
  const r = runtime(), a = r.api; assert.equal(a.version, '1.1.10'); assert.equal(a.backend, 'creator-3.8.8'); assert.equal(a.ready(), true);
  const s = a.snapshot(); for (const key of ['ready', 'backend', 'enabled', 'status', 'detail', 'stats', 'mining', 'mine', 'miningStats', 'miningWait', 'miningRoute', 'dailyReview', 'guildBossDone', 'encounterClearDays', 'spendTotal', 'auditSeq', 'logs', 'logSeq', 'logEpoch', 'allLogs', 'cfg', 'appCfg']) assert.ok(key in s, 'missing DTO ' + key);
  eq(Object.keys(s.stats).sort(), ['boss', 'chest', 'dig', 'golem', 'lose', 'mine', 'win']); assert.doesNotThrow(() => JSON.stringify(s));
  r.mount(false); assert.equal(a.ready(), false); assert.equal(a.start().ok, false);
});
test('incremental logs use sequence plus epoch and bounded ring', () => {
  const r = simple(); r.C.log('first'); const s = r.api.snapshot(); r.C.log('second');
  eq(r.api.snapshot(s.logSeq, s.logEpoch).logs.map(x => x.text), ['second']);
  assert.equal(r.api.snapshot(s.logSeq, -1).logs.length, 2);
  for (let i = 0; i < 450; i++) r.C.log('line ' + i);
  assert.equal(r.api.snapshot().logs.length, 400); assert.equal(r.api.snapshot().logSeq, 452);
});
test('option validation rejects unknown/prototype and clamps semantic bounds', () => {
  const r = simple(); const a = r.api;
  assert.equal(a.setOption('unknown', 1), false); assert.equal(a.setOptions([]), false);
  a.setOptions(JSON.parse('{"__proto__":{"polluted":true},"autoMine":"true","horizontalStartDepth":-5,"mysticStoneThreshold":0,"battleReplaySpeed":130}'));
  const c = a.getConfig(); assert.equal(c.autoMine, false); assert.equal(c.horizontalStartDepth, 1); assert.equal(c.mysticStoneThreshold, 2); assert.equal(c.battleReplaySpeed, 100); assert.equal(c.polluted, undefined);
  a.setOptions({ reserveTnt: -10, refineReserve: -20, guildBossCount: Infinity });
  assert.ok(a.getConfig().reserveTnt >= 0, 'negative TNT reserve accepted'); assert.ok(a.getConfig().refineReserve >= 0, 'negative refining reserve accepted');
});
test('core login identity is character ID and research reports all twelve tracks', () => {
  const r = simple(); r.set('query_cultivation_info', { cultivation_states: Array.from({ length: 6 }, () => ({ coefficient1: 2, coefficient2: 4 })) });
  r.tables.set('cultivation', [{ ID: 1, cultivation_type: 1, level: 5 }]);
  const login = r.api.runCmd('login_state'); assert.equal(login.user_login, true); assert.equal(r.api.runCmd('harvest_account'), 'character-7');
  const b = r.api.runCmd('research_branches'); assert.equal(b.count, 12); assert.equal(b.list[0].level, 2); assert.equal(b.list[1].level, 4);
});
test('native overlay tables merge by ID without losing base fields', () => {
  const r = simple(); r.tables.set('fixture', [{ ID: 1, a: 4, b: 8 }]); r.session.publicDefinitions.tables.fixture = [{ ID: 1, b: 9 }, { ID: 2, b: 3 }];
  eq(r.C.getTable('fixture').rows, [{ ID: 1, a: 4, b: 9 }, { ID: 2, b: 3 }]);
});
test('core transport rejects a session change while preserving audit', async () => {
  const r = simple(), pending = defer(); r.on('query_resource_list', () => pending.promise);
  const promise = r.C.rpc('query_resource_list', {}); await flush(); r.session.serverId = 99; pending.resolve({ result: 'success' });
  await assert.rejects(promise, /账号|会话/); assert.equal(r.C.auditRows[0].dir, 'out');
});
test('core transport does not accept a mismatched reply envelope', async () => {
  const r = simple(); r.on('take_vip_reward', { __envelope: { name: 'open_mail_ret', body: { result: 'success' } } });
  await assert.rejects(r.C.rpc('take_vip_reward', { vip_type: 1 }), /匹配|reply|回包|命令/);
});
test('native void controller completion waits for a new correlated outcome', async () => {
  const r = simple(); r.controller.gameplay = plan => { r.controller.busy = true; r.clock.set(() => { r.controller.busy = false; r.controller.gameplayOutcome = { sequence: 1, id: plan.id, body: { result: 'success' } }; }, 50); };
  let finished = false; const p = r.C.runPlan({ id: 'probe-1', name: 'probe', body: {}, finish() { finished = true; } });
  await flush(); assert.equal(finished, false); await r.clock.advance(100); await p; assert.equal(finished, true);
});
test('background guard clears native app/mining hidden flags and steps stalled engine', async () => {
  const r = simple(), bg = r.context.__MWA_BACKGROUND; assert.equal(r.context.document.hidden, false); assert.equal(r.context.document.visibilityState, 'visible');
  bg.setBackgroundBoost(true); bg.setBackgroundState(true, false); assert.equal(r.app.hidden, false); assert.equal(r.miningView.backgrounded, false);
  await r.clock.advance(180); assert.ok(r.game.stepCount > 0); assert.ok(bg.getStats().fallbackFrames > 0); assert.equal(bg.getStats().errors, 0);
});
test('background guard respects intentional pause and throttles idle extreme mode', async () => {
  const r = simple(), bg = r.context.__MWA_BACKGROUND;
  bg.setBackgroundBoost(true); bg.setBackgroundState(true, false); r.game._paused = true; await r.clock.advance(300); assert.equal(r.game.stepCount, 0);
  r.game._pausedByEngine = true; bg.pulse(); assert.equal(r.game._paused, false);
  bg.setBackgroundBoost(false); bg.setExtremePerformance(true, true, false); bg.setBackgroundState(true, true);
  for (let i = 0; i < 30; i++) { r.game._updateCallback(); await r.clock.advance(10); }
  assert.ok(bg.getStats().skippedNativeFrames > 20); assert.ok(r.game.count <= 2);
});

export function miningFixture(extra = {}) {
  const r = runtime({ resources: extra.resources });
  // Exercise the adapter's explicit no-mounted-MiningView fallback separately
  // from the real rules used in the native-module tests.
  r.modules.set('MiningWorld', null);
  r.modules.set('MiningStream', null);
  const info = { result: 'success', cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 1, dig_endtime: 0, refresh_time: 1, block_list: [{ x: 0, y: 0, kind: 1 }], ...extra.info };
  r.set('query_mining_info', info); r.set('query_bag_info', { max_count: 30, item_list: [] });
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', [
    { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 1 },
    { ID: 3, collect_type: 1, destroy_level: 1, need_time1: 10, tnt_count: 1 }, { ID: 20, collect_type: 0, destroy_level: 10, need_time1: 1000, tnt_count: 2 },
    { ID: 27, collect_type: 2, destroy_level: 1, need_time1: 0 }, { ID: 28, collect_type: 2, destroy_level: 1, need_time1: 0 }
  ]);
  r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
  r.on('dig_block', body => { info.cur_position = body.position; info.cur_block_type = 1; info.dig_count--; info.block_list = [{ ...body.position, kind: 1 }]; r.set('query_mining_info', info); return { result: 'success', cur_position: body.position, block_list: info.block_list }; });
  r.info = info;
  r.pumpMining = async () => { r.C.cfg.enabled = true; r.C.tickOnce(); await flush(); await r.clock.advance(50); r.C.tickOnce(); await flush(); };
  return r;
}
test('mining uses zero-origin coordinates and ignores unseen/disconnected tempting cells', async () => {
  const r = miningFixture({ info: { block_list: [{ x: 0, y: 0, kind: 1 }, { x: -1, y: 0, kind: 2 }, { x: 10, y: 10, kind: 3 }] } });
  await r.pumpMining(); eq(r.calls('dig_block')[0]?.body, { position: { x: -1, y: 0 }, open_random_event: true }); assert.equal(r.maxInFlight, 1);
});
test('active treasure hunt steers away from natural exploration and settles beside its cell', async () => {
  const r = miningFixture({ info: { dig_depth: 10 } });
  const event = { event_type: 3, occupy_type: 2, position: { x: -6, y: 0 }, end_time: r.session.now() + 600 };
  const map = new Map([['0:0', { x: 0, y: 0, kind: 1 }], ['1:0', { x: 1, y: 0, kind: 2 }]]);
  for (let x = -1; x >= -6; x--) map.set(x + ':0', { x, y: 0, kind: 2 });
  r.info.random_event_list = [event];
  r.info.block_list = Array.from(map.values());
  r.set('query_mining_info', r.info);
  Object.assign(r.C.cfg, { enabled: true, autoMine: true, autoTreasureEvent: true, autoGolem: false,
    autoBoss: false, workshopShallowMining: false, horizontalMining: false, autoUseMiningBag: false, autoUseEarthHeart: false });
  const dug = [], finished = [];
  r.on('dig_block', body => {
    const p = body.position; dug.push({ x: p.x, y: p.y });
    map.set(p.x + ':' + p.y, { x: p.x, y: p.y, kind: 1 });
    r.info.cur_position = p; r.info.cur_block_type = 1; r.info.dig_count--;
    r.info.block_list = Array.from(map.values()); r.set('query_mining_info', r.info);
    return { result: 'success', cur_position: p, dig_count: r.info.dig_count, block_list: r.info.block_list };
  });
  const originalMod = r.C.mod;
  r.C.mod = name => name === 'MiningEncounters' ? { MiningEncounters: class {
    finish(current) { return { id: 'hunt.finish', name: 'finish_random_event', body: { random_event: current }, reads: [], validate() {} }; }
  } } : originalMod(name);
  r.on('finish_random_event', body => {
    finished.push(body.random_event);
    r.info.random_event_list = []; r.set('query_mining_info', r.info);
    return { result: 'success', random_event: body.random_event };
  });

  // First tick reads the initial snapshot. The next action must head west,
  // against the normal eastward exploration bias, and must never dig the map cell.
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  await r.clock.advance(40); r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  assert.equal(dug[0]?.x, -1, 'hunt guidance must beat the ordinary exploration direction');
  assert.notDeepEqual(dug[0], event.position);
  assert.equal(r.C.miningRuntime.status, '前往藏宝图');
  assert.equal(r.C.miningRuntime.route.reason, 'active_treasure_hunt');

  for (let i = 1; i < 8 && !finished.length; i++) {
    await r.clock.advance(40); r.C.tickOnce(); await flush();
    if (r.C.miningRuntime.pending) await r.until(() => !r.C.miningRuntime.pending);
  }
  assert.deepEqual(dug.slice(0, 5).map(p => p.x), [-1, -2, -3, -4, -5]);
  assert.ok(!dug.some(p => p.x === event.position.x && p.y === event.position.y), 'never dig the treasure event cell');
  assert.equal(finished.length, 1, 'settle the hunt as soon as its adjacent tunnel is connected');
  assert.equal(finished[0].position.x, event.position.x);
});
test('expired or disabled treasure hunts leave ordinary exploration in control', async () => {
  for (const [enabled, remaining] of [[true, -1], [true, 60], [false, 600]]) {
    const r = miningFixture({ info: { block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 2 }, { x: -1, y: 0, kind: 2 }] } });
    r.info.random_event_list = [{ event_type: 3, position: { x: -5, y: 0 }, end_time: r.session.now() + remaining }];
    r.set('query_mining_info', r.info);
    Object.assign(r.C.cfg, { autoTreasureEvent: enabled, horizontalMining: false, workshopShallowMining: false });
    await r.pumpMining();
    eq(r.calls('dig_block')[0]?.body.position, { x: 1, y: 0 });
    assert.equal(r.calls('finish_random_event').length, 0);
  }
});
test('mining kill-first route digs the connected blocker before richer visible ore', async () => {
  const r = miningFixture({ info: { golem_num: 2, block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 2 }, { x: 2, y: 0, kind: 27 }, { x: 0, y: 1, kind: 3 }] } });
  await r.pumpMining(); eq(r.calls('dig_block')[0]?.body.position, { x: 1, y: 0 });
});
test('mining horizontal band wins over deep exploration when enabled', async () => {
  const r = miningFixture({ info: { dig_depth: 200, block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 2 }, { x: 0, y: 1, kind: 2 }] } });
  Object.assign(r.C.cfg, { horizontalMining: true, horizontalStartDepth: 150, horizontalBandMinY: 0, horizontalBandMaxY: 0 });
  await r.pumpMining(); eq(r.calls('dig_block')[0]?.body.position, { x: 1, y: 0 });
});
test('pending ore collects with bare x/y and never starts a second mutation', async () => {
  const r = miningFixture({ info: { cur_position: { x: 0, y: -2 }, cur_block_type: 3, has_pending_ore: true } });
  const pending = defer(); r.on('collect_mine', () => pending.promise); await r.pumpMining();
  eq(r.calls('collect_mine')[0].body, { x: 0, y: -2 }); for (let i = 0; i < 5; i++) r.C.tickOnce(); assert.equal(r.calls('collect_mine').length, 1);
  r.C.cfg.enabled = false; pending.resolve({ result: 'success' }); await flush();
});
test('TNT long-ore shortcut respects reserve and sends an empty Creator body', async () => {
  const r = miningFixture({ resources: { tnt: 3 }, info: { has_pending_ore: true, cur_block_type: 3, dig_endtime: Date.UTC(2026, 11, 4, 2) / 1000 + 60 } });
  Object.assign(r.C.cfg, { useTntOnLong: true, reserveTnt: 3 }); r.on('use_tnt', { result: 'success' });
  await r.pumpMining(); assert.equal(r.calls('use_tnt').length, 0);
  r.C.cfg.reserveTnt = 2; await r.clock.advance(300); r.C.tickOnce(); await flush(); eq(r.calls('use_tnt')[0]?.body, {});
});
test('sealed nightmare with TNT disabled and no live golems causes no paid action', async () => {
  const r = miningFixture({ info: { block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 20 }, { x: 2, y: 0, kind: 28 }, { x: 3, y: 0, kind: 20 }, { x: 2, y: 1, kind: 20 }, { x: 2, y: -1, kind: 20 }] } });
  r.C.cfg.autoMiningTnt = false; await r.pumpMining(); assert.equal(r.calls('dig_block').length, 0); assert.equal(r.calls('use_tnt').length, 0); assert.equal(r.calls('query_golem_info').length, 0);
});
test('invalid mining ACK does not increase dig stats or blindly resend', async () => {
  const r = miningFixture({ info: { block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 2 }] } }); r.on('dig_block', { result: 'success', cur_position: { x: 99, y: 99 } });
  await r.pumpMining(); await flush(); assert.equal(r.C.statsSummary().dig, 0); assert.equal(r.C.miningRuntime.needsSync, true); assert.equal(r.calls('dig_block').length, 1);
});
test('Official event table serves golem, chest and boss mining targets', async () => {
  async function run(kind, info, extraRows) {
    const r = miningFixture({ info: { ...info, block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind }] } });
    const rows = r.tables.get('mining_dig_info').filter(row => Number(row.ID) !== kind).concat(extraRows);
    r.tables.set('mining_dig_info', rows); r.C.tables.mining_dig_info = rows; if (r.C.tableMerges) delete r.C.tableMerges.mining_dig_info;
    r.tables.set('event', [{ ID: 88, need_resource_id: '', need_num: '' }]);
    for (const name of ['query_adventure_maze_list', 'query_resource_list', 'query_troop_info', 'query_user_base_info']) r.set(name, {});
    r.on('query_golem_info', { result: 'success', cur_position: { x: 1, y: 0 }, event_id: 88, endtime: 0 });
    r.on('solve_adventure_event', { result: 'success', event_id: 88, is_winner: true });
    if (kind === 40) {
      await r.pumpMining();
      assert.equal(r.calls('query_golem_info').length, 0, 'chest master switch is off');
      r.C.cfg.autoChest = true;
      await r.clock.advance(1600);
    }
    await r.pumpMining(); await r.until(() => r.calls('solve_adventure_event').length > 0 && r.C.miningRuntime.pending === false);
    return r;
  }
  const golem = await run(27, {}, [{ ID: 27, collect_type: 2, destroy_level: 1, need_time1: 0 }]);
  const chest = await run(40, {}, [{ ID: 40, collect_type: 2, destroy_level: 1, need_time1: 0 }]);
  const r = miningFixture({ info: { boss_pos: { x: 1, y: 0 }, boss_time: 9999999999 } });
  const rows = r.tables.get('mining_dig_info').map(row => Number(row.ID) === 3 ? { ...row, collect_type: 2 } : row);
  r.tables.set('mining_dig_info', rows); r.C.tables.mining_dig_info = rows; if (r.C.tableMerges) delete r.C.tableMerges.mining_dig_info;
  r.tables.set('event', [{ ID: 88, need_resource_id: '', need_num: '' }]);
  for (const name of ['query_adventure_maze_list', 'query_resource_list', 'query_troop_info', 'query_user_base_info']) r.set(name, {});
  r.on('query_golem_info', { result: 'success', cur_position: { x: 1, y: 0 }, event_id: 88, endtime: 0 });
  r.on('solve_adventure_event', { result: 'success', event_id: 88, is_winner: true });
  r.info.block_list = [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 3 }]; r.set('query_mining_info', r.info);
  await r.pumpMining(); await r.until(() => r.calls('solve_adventure_event').length > 0 && r.C.miningRuntime.pending === false);
  assert.ok(golem.C.statsSummary().golem > 0); assert.ok(chest.C.statsSummary().chest > 0); assert.ok(r.C.statsSummary().boss > 0);
});
test('Official resource table names mining stats without resource_info', () => {
  const r = runtime(); r.tables.set('resource', [{ ID: 7, name: 'copper' }]); r.C.miningRuntime.resources = { 7: 3 };
  eq(r.C.miningStats().list, [{ id: 7, num: 3, name: 'copper' }]);
});
test('Official Creator module set excludes PvP tools and keeps version 1.1.10', () => {
  const r = runtime();
  assert.equal(r.api.version, '1.1.10'); assert.equal('pvp_deploy_start' in r.C.ops, false); assert.equal(typeof r.C.ops.daily_step, 'function');
});

export function dailyFixture(extra = {}) {
  const r = runtime(extra);
  r.set('query_resource_list', {}); r.set('query_troop_info', {}); r.set('query_bag_info', { max_count: 100, item_list: [] });
  r.set('query_daily', { check_in_mark: 0, check_in_count: 2, check_in_count_next: 0, daily_num: 0, daily_clear_time: r.session.now(), gold_recruit_cost: 100,
    prayer_info: { mark: 0, level: 1, param: 0 }, alchemy_info: { mark: 0, level: 1, param: 0 },
    daily_list: Array.from({ length: 3 }, () => ({ reward_type: 2, param1: 1, param2: 100 })),
    daily_data: Array.from({ length: 3 }, () => ({ prayer_pay: 0, alchemy_pay: 0, prayer_num: 1, alchemy_num: 1, prayer_icon: 'prayer.png', alchemy_icon: 'alchemy.png' })) });
  r.set('query_liveness_info', { current_activity: 100, liveness_list: [], receive_list: [] });
  return r;
}
test('daily exact free check-in, prayer, alchemy, mail and VIP type1 bodies', async () => {
  const r = dailyFixture(); r.set('query_mail_info', { mail_list: [{ id: 901, mark_read: false }, { id: 902, mark_read: true }] });
  r.set('query_vip', { vip_list: [{ end_time: r.session.now() + 3600, reward_mark: 1 }] });
  r.on('take_check_in_reward', { result: 'success', mark: 1, check_in_count: 3 }); r.on('take_daily_prayer', { result: 'success', prayer_info: { mark: 1, level: 2 } }); r.on('take_daily_alchemy', { result: 'success', alchemy_info: { mark: 1, level: 2 } });
  r.on('open_mail', body => { const snapshot = plain(r.data.get('query_mail_info_ret')); snapshot.mail_list.find(row => row.id === body.id).mark_read = true; r.set('query_mail_info', snapshot); return { result: 'success', id: body.id }; });
  r.on('take_vip_reward', () => { const snapshot = plain(r.data.get('query_vip_ret')); snapshot.vip_list[0].reward_mark = 2; r.set('query_vip', snapshot); return { result: 'success' }; });
  await task(r, 'daily', { scope: ['dailyCheckinAll', 'dailyFreePrayer', 'dailyFreeAlchemy', 'dailyMail', 'dailyVipReward'] });
  for (const command of ['take_check_in_reward', 'take_daily_prayer', 'take_daily_alchemy', 'open_mail', 'take_vip_reward']) assert.equal(r.calls(command).length, 1, command);
  eq(r.calls('open_mail')[0].body, { id: 901 }); eq(r.calls('take_vip_reward')[0].body, { vip_type: 1 });
});
test('daily refuses paid prayer/alchemy and already-read mail', async () => {
  const r = dailyFixture(), d = r.data.get('query_daily_ret'); d.daily_data.forEach(x => { x.prayer_pay = 50; x.alchemy_pay = 100; });
  const result = await task(r, 'daily', { scope: ['dailyFreePrayer', 'dailyFreeAlchemy'] });
  assert.equal(r.calls('take_daily_prayer').length, 0); assert.equal(r.calls('take_daily_alchemy').length, 0); assert.equal(result.partial, true);
});
test('daily rejects a check-in ACK that does not advance the slot and count', async () => {
  const r = dailyFixture(); r.on('take_check_in_reward', { result: 'success', mark: 0, check_in_count: 2 }); await task(r, 'daily', { scope: ['dailyCheckinAll'] }, true);
});
test('native DailyRules treats receive_list as claimable and validates removal', async () => {
  const r = dailyFixture(); const Type = nativeModules().get('DailyRules').DailyRules;
  r.tables.set('liveness_value_reward', [{ ID: 7, need_liveness: 50 }]);
  r.set('query_liveness_info', { current_activity: 100, liveness_list: [], receive_list: [7] });
  const rules = new Type(r.port, { liveness: { rows: [] }, liveness_value_reward: { rows: r.tables.get('liveness_value_reward') } });
  const plan = rules.claimThreshold(7); eq(plan.body, { index: 7 }); assert.equal(plan.check?.() || '', '');
  plan.validate({ result: 'success', index: 7 });
  assert.throws(() => plan.verify?.(), /进度|领取|状态|变化|确认|同步/);
  r.set('query_liveness_info', { current_activity: 100, liveness_list: [], receive_list: [] }); assert.doesNotThrow(() => plan.verify?.());
});
test('workshop collection uses queue head and empty claim body', async () => {
  const r = dailyFixture(); r.set('query_mining_info', { project_list: [{ id: 77, endtime: r.session.now() - 1 }], project_max_count: 1 });
  r.on('get_mining_project_reward', () => { r.set('query_mining_info', { project_list: [], project_max_count: 1 }); return { result: 'success', id: 77 }; });
  await task(r, 'workshop', { mode: 'collect' }); eq(r.calls('get_mining_project_reward')[0].body, {});
});
test('an omitted empty workshop queue can produce and verify an order', async () => {
  const r = dailyFixture({resources:{tnt:20}}), info = {project_max_count:1, dig_depth:150, dig_count:100};
  r.set('query_mining_info',info); r.tables.set('mining_quarry',[{ID:9,need_layer:150,need_time:120,dig_count:1,tnt_count:1}]);
  r.C.cfg.reserveTnt=0;
  r.on('add_mining_project',({id})=>{info.project_list=[{id,endtime:r.session.now()+60}];r.set('query_mining_info',info);return {result:'success',id};});
  await task(r,'workshop',{mode:'both'});eq(r.calls('add_mining_project').map(x=>x.body.id),[9]);
});
test('workshop refuses production below reserved TNT', async () => {
  const r = dailyFixture(); r.set('query_mining_info', { project_list: [], project_max_count: 1, dig_depth: 150, dig_count: 100 });
  r.tables.set('mining_quarry', [{ ID: 9, need_layer: 150, need_time: 120, dig_count: 1, tnt_count: 3 }]); r.C.cfg.reserveTnt = 8;
  const result = await task(r, 'workshop', { mode: 'produce' }); assert.equal(result.partial, true); assert.equal(r.calls('add_mining_project').length, 0);
});
test('mine collection uses mine_index rather than coordinate mining RPC', async () => {
  const r = dailyFixture(); const info = { mine_info_list: [{ mine_index: 1, status: 3 }, { mine_index: 2, status: 0 }, { mine_index: 3, status: 0 }] };
  r.set('query_mine_info', info); r.set('query_all_mine_rewards', { all_mine_rewards: [] }); r.set('query_cultivation_info', { cultivation_states: Array.from({ length: 6 }, () => ({ coefficient1: 0, coefficient2: 0 })) });
  r.on('mine_receive_reward', body => { info.mine_info_list[0].status = 0; r.set('query_mine_info', info); return { result: 'success', mine_index: body.mine_index }; });
  await task(r, 'mine_collect'); eq(r.calls('mine_receive_reward')[0].body, { mine_index: 1 }); assert.equal(r.calls('collect_mine').length, 0);
});
test('arena only challenges unbeaten positions and respects available count', async () => {
  const r = dailyFixture(); r.modules.set('ArenaRules', null); const info = { rival: Array.from({ length: 9 }, (_, i) => ({ state: i !== 2 })), challenge_num: 1, refresh_time: r.session.now() + 60 };
  r.set('query_arena_rival', info); r.on('challenge_arena_rival', body => { info.challenge_num--; info.rival[body.rival_pos - 1].state = true; r.set('query_arena_rival', info); return { result: 'success', ...body }; });
  await task(r, 'arena'); eq(r.calls('challenge_arena_rival')[0].body, { rival_pos: 3 });
});
test('guild boss uses tickets and validates lossless decimal-string HP', async () => {
  const r = dailyFixture(); r.resources.set('guild_boss_ticket', 1); r.set('query_guild', { guild_info: { guild_id: 'guild-1' } });
  const info = { boss_id: 2, boss_reset_time: r.session.now() + 999, attack_count: 0 }; r.set('query_guild_boss_info', info);
  r.on('guild_boss_challenge', body => { info.attack_count++; r.set('query_guild_boss_info', info); return { result: 'success', ...body, boss_bp: '9007199254740993' }; });
  await task(r, 'guild_boss', { count: 1 }); eq(r.calls('guild_boss_challenge')[0].body, { boss_id: 2 });
});
test('ore packs batch max five, exact resource echo and observed debit', async () => {
  const r = dailyFixture(); r.resources.set('junior_tool', 7);
  r.on('use_mining_tool', body => { r.resources.set('junior_tool', r.resources.get('junior_tool') - body.num); return { result: 'success', ...body }; });
  await task(r, 'orepacks'); eq(r.calls('use_mining_tool').map(x => x.body.num), [5, 2]);
});
test('ore packs reject missing or mismatched resource_id before another consumption', async () => {
  const r = dailyFixture(); r.resources.set('junior_tool', 7); r.on('use_mining_tool', { result: 'success', resource_id: 26, num: 5 });
  await task(r, 'orepacks', {}, true); assert.equal(r.calls('use_mining_tool').length, 1);
});
test('mining boss does not repeatedly fight a surviving boss', async () => {
  const r = dailyFixture(); r.resources.set('demon_medal', 4); r.set('query_mining_info', { cave_boss_lv: 2, cave_boss_end_time: r.session.now() + 900 });
  r.on('challenge_cave_boss', { result: 'success', cave_boss_lv: 2, cave_boss_bp: 100 });
  const result = await task(r, 'mining_boss', { count: 10 }); assert.equal(result.partial, true); assert.equal(r.calls('challenge_cave_boss').length, 1);
});
test('push stops before resource-consuming events without five bag slots', async () => {
  const r = dailyFixture(); r.set('query_bag_info', { max_count: 4, item_list: [] }); r.set('query_adventure_maze_list', { cur_maze_id: 9, maze_list: [{ id: 9, event_is_finish: false, event_time: 10, box_num: 0 }] });
  r.tables.set('adventure_maze', [{ ID: 9, event_id: 88, event_time: 1 }]); r.tables.set('adventure_event', [{ ID: 88, need_resource_id: '1', need_num: '10' }]);
  const result = await task(r, 'push', { count: 1 }); assert.equal(result.partial, true); assert.equal(r.calls('solve_adventure_event').length, 0);
});
test('cancel and task replacement serialize unresolved account writes', async () => {
  const r = dailyFixture(), pending = defer(); r.set('query_mining_info', { project_list: [{ id: 1, endtime: 0 }], project_max_count: 1 }); r.on('get_mining_project_reward', () => pending.promise);
  assert.equal(r.api.runCmd('start_workshop', { mode: 'collect' }), true); await r.until(() => r.calls('get_mining_project_reward').length === 1);
  r.api.cancelTask(); const next = r.api.runCmd('start_orepacks'); await flush(80); assert.equal(r.maxInFlight, 1); assert.equal(r.calls('query_resource_list').length, 0);
  pending.resolve({ result: 'success', id: 1 }); await r.until(() => r.inFlight === 0); await flush(80);
  if (next !== true && next?.ok !== true) { await r.until(() => !r.C.bridgeTaskDraining); assert.equal(r.api.runCmd('start_orepacks'), true); }
  await r.until(() => r.api.runCmd('orepacks_step').done); assert.equal(r.calls('get_mining_project_reward').length, 1);
});
test('rune growth never consumes locked or another-loadout rune material', async () => {
  const r = dailyFixture(); r.tables.set('rune', [{ ID: 1, level_limit: 20, quality: 5, out_exp: 100, type: 0 }]);
  r.set('query_rune_loadouts', { loadout_index: 1, rune_temporary_list: [], rune_loadouts: [{ index: 1, slots: [10, 0, 0, 0, 0] }, { index: 2, slots: [12, 0, 0, 0, 0] }, { index: 3, slots: [0, 0, 0, 0, 0] }], rune_list: [
    { rune_id: 10, template_id: 1, level: 1, exp: 0, equip_pos: 1, locked: false, equipped_loadouts: [1] },
    { rune_id: 11, template_id: 1, level: 1, exp: 0, equip_pos: 0, locked: true, equipped_loadouts: [] },
    { rune_id: 12, template_id: 1, level: 1, exp: 0, equip_pos: 0, locked: false, equipped_loadouts: [2] }
  ] });
  await task(r, 'rune', { upgradeOnly: true }); assert.equal(r.calls('upgrade_rune').length, 0);
});

test('native recycle daily path reserves inventory and emits real add/finish commands', async () => {
  const r = dailyFixture(); r.resources.set('copper', 1010); r.C.cfg.refineReserve = 1000;
  r.tables.set('resource', [{ ID: 7, name: 'copper', temperature: 20, lower_limit: 1, upper_limit: 10 }]);
  r.set('query_resource_recycle', { result: 'success', temperature: 0, process: 9900 });
  r.on('add_material', body => { r.resources.set('copper', r.resources.get('copper') - body.materials[0].num); const reply = { result: 'success', temperature: 40, process: 10000, reward_list: [] }; r.set('query_resource_recycle', reply); return reply; });
  r.on('resource_recycle_click_finish', () => { r.set('query_resource_recycle', { result: 'success', temperature: 40, process: 0 }); return { result: 'success', reward_list: [] }; });
  assert.equal(r.api.runCmd('start_daily', { refineOnly: true }), true);
  await r.until(() => r.C.activeTask.refineClickCount > 0);
  await r.clock.advance(29900);
  assert.equal(r.calls('resource_recycle_click_finish').length, 0);
  await r.until(() => r.C.activeTask.status !== 'running');
  assert.equal(r.api.runCmd('daily_step').error, false);
  eq(r.calls('resource_recycle_click_finish').map(row => row.body.click_times), [100]);
  eq(r.calls('add_material').map(x => x.body), [{ materials: [{ type: 7, num: 10 }] }]);
  assert.ok(Number.isInteger(r.calls('resource_recycle_click_finish')[0]?.body.click_times)); assert.equal(r.resources.get('copper'), 1000);
  assert.equal(r.calls('resource_recycle').length, 0, 'resource_recycle is not a Creator command');
});
test('visible recycle stage receives touches and owns the single settlement', async () => {
  const r = dailyFixture();
  r.tables.set('resource', [{ ID: 7, temperature: 20, lower_limit: 1, upper_limit: 10 }]);
  r.set('query_resource_recycle', { result: 'success', temperature: 10000, process: 10000 });
  const view = { stage: 'clicking', clicks: 0, node: { activeInHierarchy: true }, rules: { now: r.session.now },
    touch: { emit(event) {
      if (event === 'begin' && !view.deadline) view.deadline = r.session.now() + 30;
      if (event === 'end') view.clicks++;
    } }
  };
  const find = r.C.findComponents;
  r.C.findComponents = name => name === 'RecycleView' ? [view] : find(name);
  r.cc.Node = { EventType: { TOUCH_START: 'begin', TOUCH_END: 'end' } };
  r.api.runCmd('start_daily', { refineOnly: true });
  await r.until(() => view.deadline);
  await r.clock.advance(30100);
  assert.equal(view.clicks, 100);
  r.set('query_resource_recycle', { result: 'success', temperature: 10, process: 0 });
  await r.until(() => r.C.activeTask.status !== 'running');
  assert.equal(r.api.runCmd('daily_step').error, false);
  assert.equal(r.calls('resource_recycle_click_finish').length, 0);
});
test('exhausted escort clears the scheduled trip even when purchase is unavailable', async () => {
  for (const paid of [false, true]) {
    const r = dailyFixture();
    r.C.cfg.cartBuyEscort = paid;
    r.resources.set('blood_diamond', 0);
    for (const key of ['tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob']) r.tables.set(key, [{ ID: 1, cost: 100 }]);
    r.modules.set('EscortRules', { EscortRules: class {
      query() { return { id: 'query', name: 'query_escort_info', body: {}, readonly: true }; }
    } });
    r.set('query_escort_info', { escort_info: { status: 1, tramcar_id: 1 } });
    r.set('query_escort_times', { escort_times: { remain_escort: 0, buy_escort: 0 } });
    const result = await task(r, 'escort_followup');
    assert.equal(result.harvest.escort.seconds, 0);
    assert.equal(result.cartReview.pending, false);
    assert.equal(r.calls('escort_start').length + r.calls('escort_buy_escort_times').length, 0);
    if (paid) assert.match(result.message, /血钻不足/);
  }
});
test('native recycle rejects malformed reward evidence and sends no finish', async () => {
  const r = dailyFixture(); r.resources.set('copper', 1010); r.C.cfg.refineReserve = 1000;
  r.tables.set('resource', [{ ID: 7, name: 'copper', temperature: 20, lower_limit: 1, upper_limit: 10 }]); r.set('query_resource_recycle', { result: 'success', temperature: 0, process: 9900 });
  r.on('add_material', { result: 'success', temperature: 40, process: 10000, reward_list: [{ reward_type: 2, param1: 7, param2: -10 }] });
  await task(r, 'daily', { refineOnly: true }, true); assert.equal(r.calls('resource_recycle_click_finish').length, 0);
});
test('escort claims an ended trip and starts only a free existing-car trip', async () => {
  const r = dailyFixture(); r.modules.set('EscortRules', null);
  const trip = { status: 3, tramcar_id: 2, escort_beg_time: r.session.now() - 100, escort_end_time: r.session.now() - 1, auto_refresh_tramcar: 1 };
  const times = { remain_escort: 1 };
  r.set('query_escort_info', { escort_info: trip }); r.set('query_escort_times', { escort_times: times });
  r.on('escort_receive_reward', () => { trip.status = 1; r.set('query_escort_info', { escort_info: trip }); return { result: 'success', escort_info: trip }; });
  r.on('escort_start', () => { trip.status = 2; trip.escort_end_time = r.session.now() + 300; times.remain_escort--; r.set('query_escort_info', { escort_info: trip }); r.set('query_escort_times', { escort_times: times }); return { result: 'success', escort_info: trip }; });
  await task(r, 'escort_followup'); eq(r.calls('escort_receive_reward')[0].body, {}); eq(r.calls('escort_start')[0].body, {});
  assert.ok(!r.packets.some(x => /buy_escort|refresh_rob/.test(x.command)));
});
test('mystery shop refuses spending before a matched budget reservation ACK', async () => {
  const r = dailyFixture(); r.C.cfg.dailyMysteryShop = true;
  r.api.setMysteryProducts(['2:7']);
  r.set('query_merchant', { reset_time: r.session.now() + 1000, order_list: [{ order_id: 7, merchant_type: 2, is_done: false, need_type1: 2, need_num1: 50, reward_info: [{ reward_type: 2, param1: 7, param2: 1 }] }] });
  r.on('merchant_exchange', body => ({ result: 'success', ...body }));
  assert.equal(r.api.runCmd('start_daily', { scope: ['mystery_shop_enabled'] }), true);
  await r.until(() => !!r.C.mysteryBudget); assert.equal(r.calls('merchant_exchange').length, 0);
  const q = r.C.mysteryBudget;
  assert.equal(r.context.__MWA_MYSTERY_ACK(q.generation, q.token + 1, q.operation, 'ok', 50), false);
  assert.equal(r.calls('merchant_exchange').length, 0);
  assert.equal(r.context.__MWA_MYSTERY_ACK(q.generation, q.token, q.operation, 'denied', 0), true);
  await r.until(() => r.api.runCmd('daily_step').done); assert.equal(r.calls('merchant_exchange').length, 0);
});
test('destiny validates old-star ACK and new-star snapshot separately', async () => {
  const r = dailyFixture(); r.resources.set('fatecrystal', 1); r.set('query_destiny_weapon', { weapon_level: 0, weapon_ids: [1] });
  const info = { weapon_star_can_upgrade: true, weapon_star_info_list: Array.from({ length: 12 }, (_, i) => ({ weapon_id: i + 1, star_level: 0, exp: 0 })) };
  r.set('query_weapon_star_info', info); r.tables.set('weapon_star_upgrade', [{ ID: 1, weapon_id: 1, level: 0, cost_id: 92, cost_num: 1, suc_min_exp: 1, get_exp: 1 }]);
  r.on('weapon_star_upgrade', body => { info.weapon_star_info_list[0].star_level = 1; r.resources.set('fatecrystal', 0); r.set('query_weapon_star_info', info); return { result: 'success', ...body, star_level: 0, is_upgrade: true, is_crit: false, exp: 0 }; });
  await task(r, 'destiny'); eq(r.calls('weapon_star_upgrade')[0]?.body, { weapon_id: 1, upgrade_type: 'auto' });
});
test('Creator special reply routes unwrap campaign and carnival envelopes', async () => {
  const r = simple();
  r.on('buy_campaign_overtime', { __envelope: { name: 'campaign_overtime_ret', body: { result: 'success', challenge_num: 5 } } });
  r.on('take_fund_profit', { __envelope: { name: 'take_carnival_reward_ret', body: { result: 'success', key: 'fund', step: 1, exchange_id: 0 } } });
  eq(await r.C.rpc('buy_campaign_overtime', {}), { result: 'success', challenge_num: 5 });
  eq(await r.C.rpc('take_fund_profit', { key: 'fund', step: 1, exchange_id: 0 }), { result: 'success', key: 'fund', step: 1, exchange_id: 0 });
});
test('all documented bridge command names are actually registered', () => {
  const r = runtime({ files: ['creator/00_core.js', 'creator/01_mining.js', 'creator/02_daily_tasks.js', 'creator/03_growth_tasks.js', 'creator/04_pvp_tools.js', 'creator/05_bridge.js'] });
  const names = ('login_state sign_in enter_server harvest_account research_branches set_guild_boss_done_days set_encounter_clear_days spend_reset_day spend_reset_session audit_tail compat_report mystery_budget_ack ack_contract_capture start_daily start_daily_unfinished start_daily_encounter_resume daily_step daily_report start_escort_followup escort_followup_step start_mine_collect mine_step start_arena arena_step start_void void_step start_workshop workshop_step start_guild_boss guild_boss_step start_void_exchange void_exchange_step start_rune rune_step start_destiny destiny_step start_orepacks orepacks_step start_mining_boss mining_boss_step start_push push_step pvp_deploy_start pvp_deploy_status pvp_deploy_cleanup pvp_runes_start pvp_runes_status pvp_runes_cleanup pvp_friends pvp_battle_start pvp_battle_status pvp_battle_stop pvp_talents_start pvp_talents_status pvp_talents_cleanup start_merc_gear start_merc_grow start_merc_contract start_merc_wash merc_step pvp_snapshot').split(' ');
  for (const op of names) assert.equal(typeof r.C.ops[op], 'function', op);
});

export const battleFixture = { result: 'success', is_winner: true, battle_property: '100:100#100:0#0:0#1:2:3:4;1:2:3:4;1:2:3:4;1:2:3:4;|66,20|66,20&1&0&1&0$0$0~0~0^0,0,0,0,0,0,0,0,0,0,0,0^0,0,0,0,0,0,0,0,0,0,0,0', battle_record: [1, 0, 0, 0, 0] };
test('native CaveRules daily path uses cave_type/cave_lv and exhausts only free attempts', async () => {
  const r = dailyFixture();
  r.C.cfg.spendAllowCaveBuy = false;
  const info = { dig_count: 100, cave_levels: [1, 1, 1, 1, 1], cave_challenge_nums: [1, 0, 0, 0, 0] };
  r.set('query_mining_info', info);
  r.set('query_cave_event_config_info', { cave_open_config: Array.from({ length: 7 }, (_, i) => ({ day: i + 1, cave_types: [1, 2, 3, 4, 5] })) });
  const world = { port: r.port, generation: 1, now: r.session.now, snapshot: info, consume() { this.snapshot = r.data.get('query_mining_info_ret'); }, result(reply) { assert.equal(reply.result, 'success'); }, query() { return { id: 'fixture.world.query', name: 'query_mining_info', body: {}, readonly: true, validate() { world.consume(); } }; } };
  r.app.miningWorld = world;
  r.tables.set('cave_event', Array.from({ length: 5 }, (_, i) => ({ ID: i + 1, cave_type: i + 1, level: 1, pickaxe_count: 1, bp_limit: 1 })));
  r.on('solve_cave_event', body => { info.cave_challenge_nums[body.cave_type - 1]--; r.set('query_mining_info', info); return { ...battleFixture, ...body }; });
  await task(r, 'daily', { scope: ['10'] });
  eq(r.calls('solve_cave_event').map(x => x.body), [{ cave_type: 1, cave_lv: 1 }]); assert.equal(r.calls('buy_cave_challenge').length, 0);
});
test('daily troll caves verify all three state decrements independently of check-in', async () => {
  const r = dailyFixture();
  r.C.cfg.spendAllowCaveBuy = false;
  const info = { dig_count: 100, cave_levels: [1, 1, 1, 1, 1], cave_challenge_nums: [0, 0, 1, 1, 1] };
  r.set('query_mining_info', info);
  r.set('query_cave_event_config_info', { cave_open_config: Array.from({ length: 7 }, (_, i) => ({ day: i + 1, cave_types: [1, 2, 3, 4, 5] })) });
  const world = { port: r.port, generation: 1, now: r.session.now, snapshot: info, consume() { this.snapshot = r.data.get('query_mining_info_ret'); }, result(reply) { assert.equal(reply.result, 'success'); }, query() { return { id: 'fixture.world.query', name: 'query_mining_info', body: {}, readonly: true, validate() { world.consume(); } }; } };
  r.app.miningWorld = world;
  r.tables.set('cave_event', Array.from({ length: 5 }, (_, i) => ({ ID: i + 1, cave_type: i + 1, level: 1, pickaxe_count: 1, bp_limit: 1 })));
  r.on('solve_cave_event', body => { info.cave_challenge_nums[body.cave_type - 1]--; r.set('query_mining_info', info); return { ...battleFixture, ...body }; });
  await task(r, 'daily', { scope: ['9'] });
  eq(r.calls('solve_cave_event').map(x => x.body), [3,4,5].map(t=>({cave_type:t,cave_lv:1}))); assert.equal(r.calls('query_daily').length, 0);
});

function voidFixture(state = 2) {
  const r = dailyFixture(), Type = nativeModules().get('VanityRules').VanityRules;
  const weekday = new Type(r.port, { vanity_maze: { rows: [] }, vanity_pay: { rows: [] } }).week();
  r.tables.set('vanity_maze', [{ ID: 1, week: weekday, map_id: 1, boss_id: 44, debut_num: 1 }]); r.tables.set('vanity_pay', [{ ID: 1, consume: 1 }]);
  r.set('query_vanity_maze_states', { states: [state], finish: false }); r.set('query_vanity_troop', { troop: [7], mercenarys: [{ instance_id: 7, template_id: 1002, battle_num: 2 }], reduce_search_times: 1 });
  r.port.applyVanitySnapshots = (old, changes) => { const mapping = { maze: 'query_vanity_maze_states_ret', troop: 'query_vanity_troop_ret', records: 'query_vanity_play_back_info_ret' }; for (const key of Object.keys(mapping)) if (changes[key]) r.data.set(mapping[key], changes[key]); return true; };
  return r;
}
test('native void challenge finish commits new maze and troop state', async () => {
  const r = voidFixture(); r.on('vanity_challenge', { ...battleFixture, maze_id: 1, boss_id: 44 });
  await task(r, 'void'); assert.equal(r.data.get('query_vanity_maze_states_ret').finish, true); assert.equal(r.data.get('query_vanity_troop_ret').mercenarys[0].battle_num, 1);
  eq(r.calls('vanity_challenge')[0]?.body, { maze_id: 1 });
});
test('native void recruit executes onSend before validating and commits its snapshot', async () => {
  const r = voidFixture(3); r.on('get_vanity_mercenary', { result: 'success', maze_id: 1, maze_state: 4, mercenary_list: [{ instance_id: 8, template_id: 1003, battle_num: 3 }] });
  await task(r, 'void'); assert.equal(r.data.get('query_vanity_maze_states_ret').finish, true); assert.equal(r.data.get('query_vanity_troop_ret').mercenarys.length, 2);
});
test('mounted MiningWorld dig and collect skip redundant mining queries in one planning tick', async () => {
  const r = runtime();
  const tiles = new Map();
  for (let x = -12; x <= 12; x++) for (let y = -12; y <= 12; y++) tiles.set(x + ':' + y, { x, y, kind: x === 0 && y === 0 ? 1 : 2 });
  const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 1, dig_endtime: 0, refresh_time: 1, has_pending_ore: false, block_list: [{ x: 0, y: 0, kind: 1 }] };
  const world = {
    generation: 1, revision: 0, snapshot,
    stream: { revision: 0, tiles, get(x, y) { return (tiles.get(x + ':' + y) || {}).kind; }, loaded() { return true; } },
    consume() {}, pendingOre() { return this.snapshot.has_pending_ore; }, acceptSnapshot(value) { this.snapshot = value; },
    dig(p) { return { id: 'world.dig.' + p.x + '.' + p.y, name: 'dig_block', body: { position: { x: p.x, y: p.y }, open_random_event: true }, validate() { world.snapshot.dig_count--; world.revision++; } }; },
    collect() { return { id: 'world.collect', name: 'collect_mine', body: { x: world.snapshot.cur_position.x, y: world.snapshot.cur_position.y }, validate() { world.snapshot.has_pending_ore = false; world.revision++; } }; }
  };
  r.miningView.world = world;
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', [{ ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 1 }]);
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, cur_block_type: 1, dig_count: 29, dig_endtime: 0, block_list: [{ ...body.position, kind: 1 }] }));
  r.on('collect_mine', { result: 'success' });
  r.C.cfg.enabled = true; r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  const baseline = r.calls('query_mining_info').length;
  assert.equal(baseline, 1);
  assert.equal(r.calls('dig_block').length, 0);
  await r.clock.advance(50); r.C.tickOnce(); await flush();
  await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  assert.ok(tiles.size >= 500); assert.equal(r.calls('query_mining_info').length, baseline);
  await r.clock.advance(50);
  world.snapshot.has_pending_ore = true; world.snapshot.cur_block_type = 3; world.snapshot.dig_endtime = 0;
  r.C.tickOnce(); await flush();
  await r.until(() => r.calls('collect_mine').length === 1 && !r.C.miningRuntime.pending);
  assert.equal(r.calls('query_mining_info').length, baseline);
});
test('observed controller gameplay counts thirty blood diamonds once', async () => {
  const r = dailyFixture({ observeGameplay: true });
  assert.equal(r.C.ensureReady(), true); assert.equal(r.C.hasGameplayObserver(), true);
  r.controller.gameplay = plan => {
    r.controller.busy = true; r.resources.set('blood_diamond', r.resources.get('blood_diamond') - 30);
    r.emitGameplay(plan.name, plan.body);
    r.clock.set(() => { r.controller.busy = false; r.controller.gameplayOutcome = { sequence: 1, id: plan.id, body: { result: 'success' } }; }, 10);
  };
  r.C.taskRuntime.start('audit', st => r.C.taskRuntime.plan(st, { id: 'spend-30', name: 'guild_boss_buy_ticket', body: { count: 1 } }), {});
  await r.until(() => r.C.activeTask?.status !== 'running');
  assert.equal(r.C.spend.session, 30); assert.equal(r.C.spend.total, 30);
});
test('low-load task delay spaces consecutive mining-tool writes by 450 ms', async () => {
  const original = fs.readFileSync(path.join(ROOT, 'src/creator/02_daily_tasks.js'), 'utf8');
  const patched = original.replace('var TASK_STEP_DELAY_SEC = 0.03;', 'var TASK_STEP_DELAY_SEC = 0.45;');
  assert.notEqual(patched, original);
  const r = dailyFixture({ overrides: { 'creator/02_daily_tasks.js': patched } }); r.resources.set('junior_tool', 7);
  r.on('use_mining_tool', body => { r.resources.set('junior_tool', r.resources.get('junior_tool') - body.num); return { result: 'success', ...body }; });
  await task(r, 'orepacks');
  const writes = r.calls('use_mining_tool'); assert.equal(writes.length, 2);
  assert.ok(writes[1].at - writes[0].at >= 450);
});
test('arena blood refresh completes eighteen challenges with one refresh', async () => {
  const rival = () => ({ state: false, leader_name: 'rival', battle_point: 1, template_id_list: [1001], speed: 0, defense: 0, dodge: 0, authority: 0 });
  const r = dailyFixture(); const info = { rival: Array.from({ length: 9 }, rival), challenge_num: 18, win_num: 0, prize_status: 0, refresh_time: Math.floor(r.session.now()) + 60 };
  r.C.cfg.arenaAllowBloodRefresh = true; r.set('query_arena_rival', info);
  r.on('refresh_arena_rival', () => { info.rival = Array.from({ length: 9 }, rival); info.win_num = 0; info.refresh_time = Math.floor(r.session.now()) + 60; r.set('query_arena_rival', info); return { result: 'success', rival: info.rival, challenge_num: info.challenge_num, refresh_time: info.refresh_time }; });
  r.on('challenge_arena_rival', body => { info.challenge_num--; info.win_num++; info.rival[body.rival_pos - 1].state = true; r.set('query_arena_rival', info); return { result: 'success', ...body, challenge_num: info.challenge_num, win_num: info.win_num }; });
  await task(r, 'arena', { count: 2 });
  assert.equal(r.calls('challenge_arena_rival').length, 18); assert.equal(r.calls('refresh_arena_rival').length, 1);
});
test('mine research mask zero claims completed slots without dispatching', async () => {
  const r = dailyFixture(); r.C.cfg.mineResearchMask = 0;
  const info = { mine_info_list: [{ mine_index: 1, status: 3 }, { mine_index: 2, status: 0 }, { mine_index: 3, status: 0 }] };
  r.set('query_mine_info', info); r.set('query_all_mine_rewards', { all_mine_rewards: [] }); r.set('query_cultivation_info', { cultivation_states: Array.from({ length: 6 }, () => ({ coefficient1: 0, coefficient2: 0 })) });
  r.on('mine_receive_reward', body => { info.mine_info_list.find(slot => slot.mine_index === body.mine_index).status = 0; r.set('query_mine_info', info); return { result: 'success', mine_index: body.mine_index }; });
  await task(r, 'mine_collect');
  eq(r.calls('mine_receive_reward').map(call => call.body), [{ mine_index: 1 }]); assert.equal(r.calls('mine_start').length, 0);
  assert.equal(r.calls('query_cultivation_info').length, 0, 'no selected research means no cultivation read');
  assert.equal(r.calls('query_mine_info').length, 2, 'the claim readback is reused for the final completion estimate');
});
test('native MiningWorld animationUntil and 5ms remain guard avoid 2s resync penalties', async () => {
  const r = runtime();
  const tiles = new Map([['0:0', { x: 0, y: 0, kind: 1 }], ['1:0', { x: 1, y: 0, kind: 2 }], ['2:0', { x: 2, y: 0, kind: 2 }]]);
  const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 1, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 0, animationUntil: 0, snapshot,
    stream: { revision: 0, tiles, events: [], get(x, y) { return (tiles.get(x + ':' + y) || {}).kind; }, loaded() { return true; } },
    consume() {}, pendingOre() { return this.snapshot.has_pending_ore; },
    dig(p) {
      if (world.animationUntil > r.session.now() || world.snapshot.dig_endtime > r.session.now()) throw new Error('正在挖掘中，请稍候');
      return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() {
        tiles.set(p.x + ':' + p.y, { x: p.x, y: p.y, kind: 1 });
        world.snapshot.cur_position = p; world.snapshot.dig_count--; world.animationUntil = r.session.now() + 0.12; world.revision++;
      } };
    },
    collect() {
      if (world.snapshot.dig_endtime > r.session.now()) throw new Error('正在挖掘中，请等待采集完成');
      return { id: 'world.collect', name: 'collect_mine', body: world.snapshot.cur_position, validate() { world.snapshot.has_pending_ore = false; world.snapshot.dig_endtime = 0; } };
    }
  };
  r.miningView.world = world; r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', [{ ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 1 }]);
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: world.snapshot.dig_count - 1 }));
  r.on('collect_mine', { result: 'success' });
  r.C.cfg.enabled = true; r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
  r.C.tickOnce(); await flush(); await r.clock.advance(50);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  await r.clock.advance(50); r.C.tickOnce(); await flush();
  assert.equal(r.C.miningRuntime.needsSync, false); assert.equal(r.calls('dig_block').length, 1);
  await r.clock.advance(90); r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 2 && !r.C.miningRuntime.pending);
  world.snapshot.has_pending_ore = true; world.snapshot.dig_endtime = r.session.now() + 0.005;
  await r.clock.advance(50); world.snapshot.dig_endtime = r.session.now() + 0.005;
  r.C.tickOnce(); await flush(); assert.equal(r.calls('collect_mine').length, 0); assert.equal(r.C.miningRuntime.needsSync, false);
  await r.clock.advance(10); r.C.tickOnce(); await flush(); await r.until(() => r.calls('collect_mine').length === 1 && !r.C.miningRuntime.pending);
});
test('mature mine reward covers research shortage and prevents redundant dispatch', async () => {
  const r = dailyFixture(); r.C.cfg.mineResearchMask = 1; r.resources.set('copper', 0);
  r.tables.set('cultivation', [{ cultivation_type: 1, level: 1, resource_ids: '7', cost_nums: '10' }]);
  r.tables.set('mine', [{ ID: 1, battle_point: 1, full_time: 10 }]);
  r.port.roster = { order: () => [10, 20] }; r.app.nativeRosterContext = async () => ({ mining: {}, rules: { formation: { calculate: () => ({ power: 999 }) } } });
  const info = { mine_info_list: [{ mine_index: 1, status: 3, mine_level: 1 }, { mine_index: 2, status: 1, mine_level: 0 }, { mine_index: 3, status: 1, mine_level: 0 }] };
  r.set('query_mine_info', info);
  r.set('query_all_mine_rewards', { all_mine_rewards: [{ mine_index: 2, mine_level: 1, all_resource_list: [{ part_resource_list: [{ resource_id: 7, resource_num: 10 }] }] }] });
  r.set('query_cultivation_info', { cultivation_states: Array.from({ length: 6 }, () => ({ coefficient1: 0, coefficient2: 0 })) });
  r.on('mine_receive_reward', body => { info.mine_info_list[0].status = 1; r.resources.set('copper', 10); r.set('query_mine_info', info); return { result: 'success', mine_index: body.mine_index }; });
  await task(r, 'mine_collect');
  eq(r.calls('mine_receive_reward').map(call => call.body), [{ mine_index: 1 }]); assert.equal(r.calls('mine_start').length, 0);
});
test('mature status-2 mine with zero end_time uses beg_time plus full_time before dispatch', async () => {
  const r = dailyFixture(); r.C.cfg.mineResearchMask = 1; r.resources.set('copper', 0);
  r.tables.set('cultivation', [{ cultivation_type: 1, level: 1, resource_ids: '7', cost_nums: '10' }]);
  r.tables.set('mine', [{ ID: 1, battle_point: 1, full_time: 10 }]);
  r.port.roster = { order: () => [10, 20] }; r.app.nativeRosterContext = async () => ({ mining: {}, rules: { formation: { calculate: () => ({ power: 999 }) } } });
  const info = { mine_info_list: [{ mine_index: 1, status: 2, mine_level: 1, beg_time: Math.floor(r.session.now()) - 3600, end_time: 0 }, { mine_index: 2, status: 1, mine_level: 0 }, { mine_index: 3, status: 1, mine_level: 0 }] };
  r.set('query_mine_info', info);
  r.set('query_all_mine_rewards', { all_mine_rewards: [{ mine_index: 2, mine_level: 1, all_resource_list: [{ part_resource_list: [{ resource_id: 7, resource_num: 10 }] }] }] });
  r.set('query_cultivation_info', { cultivation_states: Array.from({ length: 6 }, () => ({ coefficient1: 0, coefficient2: 0 })) });
  r.on('mine_receive_reward', body => { info.mine_info_list[0].status = 1; r.resources.set('copper', 10); r.set('query_mine_info', info); return { result: 'success', mine_index: body.mine_index }; });
  await task(r, 'mine_collect');
  eq(r.calls('mine_receive_reward').map(call => call.body), [{ mine_index: 1 }]); assert.equal(r.calls('mine_start').length, 0);
});
test('large mine completes route search in one tick, caches multi-step route, and fast-paths expired server dig_endtime', async () => {
  const r = runtime();
  const tiles = new Map();
  for (let y = 0; y < 80; y++) {
    for (let x = -25; x < 25; x++) {
      const empty = y < 40 || (x >= -5 && x <= 5 && y < 60);
      tiles.set(x + ':' + y, { x, y, kind: empty ? 1 : 2 });
    }
  }
  tiles.set('9:59', { x: 9, y: 59, kind: 27 });
  const blocks = new Map([
    [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
    [2, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }],
    [27, { ID: 27, collect_type: 2, destroy_level: 1, need_time1: 0 }]
  ]);
  const snapshot = { cur_position: { x: 0, y: 59 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 50, dig_max_count: 50, golem_num: 1, golem_lv: 10, dig_depth: 60, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
    block: k => blocks.get(k),
    pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }),
    duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
    stream: { revision: 1, tiles, events: [], get: (x, y) => (tiles.get(x + ':' + y) || {}).kind, loaded: () => true },
    consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count }),
    dig(p) {
      if (world.animationUntil > r.session.now()) throw new Error('正在挖掘中，请稍候');
      return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() {
        tiles.set(p.x + ':' + p.y, { x: p.x, y: p.y, kind: 1 });
        world.snapshot.cur_position = p; world.snapshot.dig_count--; world.animationUntil = r.session.now() + 0.25; world.revision++;
      } };
    }
  };
  r.miningView.world = world; r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', Array.from(blocks.values()));
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: world.snapshot.dig_count - 1, dig_endtime: 1, block_list: '' }));
  r.C.cfg.enabled = true; r.C.cfg.autoGolem = true; r.C.cfg.autoMine = true; r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
  r.C.tickOnce(); await flush(); await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  assert.notEqual(r.C.miningRuntime.status, '规划目标通路');
  assert.equal(world.animationUntil, 0);
  assert.ok(r.C.miningRuntime.cachedPlan && r.C.miningRuntime.cachedPlan.path.length === 3);
  await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 2 && !r.C.miningRuntime.pending);
  eq(r.calls('dig_block').map(c => c.body.position), [{ x: 6, y: 59 }, { x: 7, y: 59 }]);
  // A cached route must be discarded when the effective long-ore limit is
  // tightened below the duration of its next ordinary ore step.
  const cachedBeforeLimitChange = r.C.miningRuntime.cachedPlan;
  r.C.cfg.maxDigTime = 0.1;
  await r.clock.advance(40);
  r.C.tickOnce(); await flush();
  assert.notEqual(r.C.miningRuntime.cachedPlan, cachedBeforeLimitChange, 'tightening maxDigTime must invalidate the old route');
});
test('time_limit rejection flips respectAnimationUntil fallback without 2s resync stall', async () => {
  const r = runtime();
  const tiles = new Map([['0:0', { x: 0, y: 0, kind: 1 }], ['1:0', { x: 1, y: 0, kind: 2 }], ['2:0', { x: 2, y: 0, kind: 2 }]]);
  const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 1, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot,
    stream: { revision: 1, tiles, events: [], get: (x, y) => (tiles.get(x + ':' + y) || {}).kind, loaded: () => true },
    consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count }),
    dig(p) {
      return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() {} };
    }
  };
  r.miningView.world = world; r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', [{ ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }]);
  r.set('query_mining_info', snapshot);
  r.on('dig_block', () => ({ result: 'time_limit' }));
  r.C.cfg.enabled = true; r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
  r.C.tickOnce(); await flush(); await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  assert.equal(r.C.miningRuntime.respectAnimationUntil, true);
  assert.equal(r.C.miningRuntime.needsSync, false);
});
test('timed ore keeps countdown even when dig_block_ret returns sentinel dig_endtime 1', async () => {
  const r = runtime();
  const tiles = new Map([['0:0', { x: 0, y: 0, kind: 1 }], ['1:0', { x: 1, y: 0, kind: 10 }]]);
  const blocks = new Map([
    [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
    [10, { ID: 10, collect_type: 1, destroy_level: 1, need_time1: 1, output_resource_id: 7 }]
  ]);
  const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 1, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
    block: k => blocks.get(k), pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }), duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
    stream: { revision: 1, tiles, events: [], get: (x, y) => (tiles.get(x + ':' + y) || {}).kind, loaded: () => true },
    consume() {}, pendingOre: () => snapshot.has_pending_ore, recovery: () => ({ count: snapshot.dig_count }),
    dig(p) {
      return { id: 'world.dig.ore', name: 'dig_block', body: { position: p, open_random_event: true }, validate() {
        snapshot.cur_position = p; snapshot.cur_block_type = 10; snapshot.has_pending_ore = true;
        snapshot.dig_count--; world.animationUntil = r.session.now() + 1.05; snapshot.dig_endtime = world.animationUntil; world.revision++;
      } };
    },
    collect() {
      return { id: 'world.collect', name: 'collect_mine', body: snapshot.cur_position, validate() { snapshot.has_pending_ore = false; snapshot.dig_endtime = 0; tiles.set('1:0', { x: 1, y: 0, kind: 1 }); } };
    }
  };
  r.miningView.world = world; r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', Array.from(blocks.values()));
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: snapshot.dig_count - 1, dig_endtime: 1 }));
  r.on('collect_mine', { result: 'success' });
  r.C.cfg.enabled = true; r.C.cfg.autoMine = true; r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
  r.C.tickOnce(); await flush(); await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  assert.ok(snapshot.dig_endtime > r.session.now());
  await r.clock.advance(50); r.C.tickOnce(); await flush();
  assert.equal(r.calls('collect_mine').length, 0);
  await r.clock.advance(1100); r.C.tickOnce(); await flush(); await r.until(() => r.calls('collect_mine').length === 1 && !r.C.miningRuntime.pending);
});
test('BattleView auto-skip finishes V2, multi-step V1, and active loading battles then calls close', () => {
  const r = simple();
  let v2Closed = 0, v2Skipped = 0, v1Closed = 0, v1Steps = 0, loadClosed = 0, parkedClosed = 0;
  const v2 = {
    started: true, ended: false, skip: false, closed: false,
    skipToEnd() { v2Skipped++; this.skip = true; this.ended = true; },
    close() { v2Closed++; this.closed = true; }
  };
  const v1 = {
    started: true, ended: false, skip: false, closed: false,
    replay: { turns: 0, complete: false },
    skipToEnd() { this.skip = true; this.advanceLegacySkip(); },
    advanceLegacySkip() { v1Steps++; this.replay.turns += 32; if (this.replay.turns >= 96) { this.replay.complete = true; this.ended = true; } },
    close() { v1Closed++; this.closed = true; }
  };
  const loadingActive = {
    started: false, ended: false, closed: false,
    options: { onExit() {} }, node: { activeInHierarchy: true },
    close() { loadClosed++; this.closed = true; }
  };
  const parkedInactive = {
    started: false, ended: false, closed: false,
    options: undefined, node: { activeInHierarchy: false },
    close() { parkedClosed++; this.closed = true; }
  };
  const views = [v2, v1, loadingActive, parkedInactive];
  r.C.findComponents = name => name === 'BattleView' ? views : [];
  r.C.cfg.autoSkipBattle = false;
  r.C.trySkipBattle();
  assert.equal(v2Skipped, 0); assert.equal(v2Closed, 0); assert.equal(v1Closed, 0); assert.equal(loadClosed, 0);
  r.C.cfg.autoSkipBattle = true;
  r.C.trySkipBattle();
  assert.equal(v2Skipped, 1); assert.equal(v2Closed, 1);
  assert.equal(v1Steps, 3); assert.equal(v1Closed, 1);
  assert.equal(loadClosed, 1); assert.equal(parkedClosed, 0);
});
test('toggling skipOneDemonKeyChest invalidates cached route to chest 44 and avoids TNT spend', async () => {
  const r = runtime();
  const tiles = new Map([
    ['0:0', { x: 0, y: 0, kind: 1 }],
    ['1:0', { x: 1, y: 0, kind: 2 }],
    ['2:0', { x: 2, y: 0, kind: 20 }],
    ['3:0', { x: 3, y: 0, kind: 44 }]
  ]);
  const blocks = new Map([
    [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
    [2, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }],
    [20, { ID: 20, collect_type: 0, destroy_level: 1, need_time1: 0.2, tnt_count: 1 }],
    [44, { ID: 44, collect_type: 2, destroy_level: 1, need_time1: 0 }]
  ]);
  const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 5, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
    block: k => blocks.get(k), pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }), duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
    stream: { revision: 1, tiles, events: [], get: (x, y) => (tiles.get(x + ':' + y) || {}).kind, loaded: () => true },
    consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count }),
    connected(p) { return [[p.x - 1, p.y], [p.x + 1, p.y], [p.x, p.y - 1], [p.x, p.y + 1]].some(([x, y]) => tiles.get(x + ':' + y)?.kind === 1); },
    dig(p) {
      return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() {
        tiles.set(p.x + ':' + p.y, { x: p.x, y: p.y, kind: 1 }); snapshot.cur_position = p; snapshot.dig_count--; world.revision++;
      } };
    }
  };
  r.miningView.world = world; r.resources.set('tnt', 5);
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', Array.from(blocks.values()));
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: snapshot.dig_count - 1, dig_endtime: 1 }));
  Object.assign(r.C.cfg, { enabled: true, autoMine: false, autoChest: true, autoChest44: true, skipOneDemonKeyChest: false, autoMiningTnt: true, autoUseMiningBag: false, autoUseEarthHeart: false });
  r.C.tickOnce(); await flush(); await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  eq(r.calls('dig_block')[0].body.position, { x: 1, y: 0 });
  assert.ok(r.C.miningRuntime.cachedPlan && r.C.miningRuntime.cachedPlan.target.kind === 44);
  r.C.cfg.skipOneDemonKeyChest = true;
  await r.clock.advance(50); r.C.tickOnce(); await flush();
  assert.equal(r.calls('dig_block').length, 1);
  assert.equal(r.C.miningRuntime.cachedPlan, null);
});
test('workshop shallow mining explores 20-60 fog-of-war over revealed ores and skips slow >8s ores', async () => {
  const r = runtime();
  const tiles = new Map();
  // Dug shaft y=30..35 at x=0 and surrounding known blocks so sidewall ore (1,31) has low fog gain,
  // while tunnel tip (5,35) has high radius-2 fog gain; (6,35) is a 12s slow ore (> maxDigTime=8).
  for (let y = 28; y <= 37; y++) for (let x = -2; x <= 5; x++) tiles.set(x + ':' + y, { x, y, kind: 2 });
  for (let y = 30; y <= 35; y++) tiles.set('0:' + y, { x: 0, y, kind: 1 });
  for (let x = 1; x <= 4; x++) tiles.set(x + ':35', { x, y: 35, kind: 1 });
  tiles.set('1:31', { x: 1, y: 31, kind: 10 }); // revealed copper ore on old sidewall
  tiles.set('5:34', { x: 5, y: 34, kind: 11 }); // 12s slow ore
  tiles.set('5:35', { x: 5, y: 35, kind: 2 });  // frontier tunnel tip with maximum radius-2 fog gain
  const blocks = new Map([
    [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
    [2, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }],
    [10, { ID: 10, collect_type: 1, destroy_level: 1, need_time1: 1 }],
    [11, { ID: 11, collect_type: 1, destroy_level: 1, need_time1: 12 }]
  ]);
  const snapshot = { cur_position: { x: 0, y: 31 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 120, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
    block: k => blocks.get(k), pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }), duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
    stream: { revision: 1, tiles, events: [], get: (x, y) => (tiles.get(x + ':' + y) || {}).kind, loaded: () => true },
    consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count }),
    dig(p) { return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() { snapshot.cur_position = p; } }; }
  };
  r.miningView.world = world;
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', Array.from(blocks.values()));
  r.tables.set('mining_quarry', [{ ID: 1, need_layer: 120, need_time: 120 }, { ID: 2, need_layer: 180, need_time: 120 }]);
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: 29, dig_endtime: 1 }));
  Object.assign(r.C.cfg, { enabled: true, autoMine: true, workshopShallowMining: true, workshopDepth: 150, workshopMinutes: 120, allowLongOre: false, autoUseMiningBag: false, autoUseEarthHeart: false });
  r.C.tickOnce(); await flush(); await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  eq(r.calls('dig_block')[0].body.position, { x: 5, y: 35 });
  assert.equal(r.C.miningRuntime.status, '浅层刷怪 (20–60 层)');
});
test('free pending random encounter is accepted while costly occupancy encounter is refused under refuseEvents', async () => {
  const acceptedFlags = [];
  const r = miningFixture({
    info: {
      random_event_list: [
        { event_id: 101, event_type: 2, pick_cost: 0, is_pending: true, end_time: 0 }
      ]
    }
  });
  const origMod = r.C.mod;
  r.C.mod = name => name === 'MiningEncounters' ? {
    MiningEncounters: class {
      accept(ev, acceptFlag) { acceptedFlags.push({ id: ev.event_id, accept: acceptFlag }); return { id: 'enc.' + ev.event_id, name: 'choose_random_event', body: { accept: acceptFlag }, validate() {} }; }
      finish(ev) { return { id: 'enc.fin.' + ev.event_id, name: 'finish_random_event', body: {}, validate() {} }; }
    }
  } : origMod(name);
  r.on('choose_random_event', () => {
    const info = Object.assign({}, r.data.get('query_mining_info_ret'));
    info.random_event_list = info.random_event_list[0]?.event_id === 101
      ? [{ event_id: 102, event_type: 1, pick_cost: 5, is_pending: true, end_time: 0 }]
      : [];
    r.set('query_mining_info', info);
    return { result: 'success' };
  });
  Object.assign(r.C.cfg, { enabled: true, refuseEvents: true, autoTreasureEvent: true });
  await r.pumpMining();
  await r.clock.advance(100); await r.pumpMining();
  eq(acceptedFlags, [{ id: 101, accept: true }, { id: 102, accept: false }]);
});
test('cooling golem does not count as cleared or indefinitely block reachable exploration', async () => {
  for (const autoMine of [true, false]) {
    const r = miningFixture({ info: { golem_num: 1, block_list: [
      { x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 27 }, { x: 0, y: 1, kind: 2 }
    ] } });
    r.C.cfg.autoMine = autoMine;
    r.tables.set('event', [{ ID: 88 }]);
    r.on('query_golem_info', body => ({ result: 'success', cur_position: body, event_id: 88, endtime: 0 }));
    r.set('query_adventure_maze_list', { event_cd_list: [{ id: 88, cd_time: r.session.now() + 120 }] });
    await r.pumpMining();
    for (let i = 0; i < 10 && !r.calls('dig_block').length; i++) {
      await r.clock.advance(1000);
      await r.pumpMining();
    }
    assert.equal(r.C.statsSummary().golem, 0);
    assert.equal(r.calls('query_golem_info').length, 1);
    assert.equal(r.calls('solve_adventure_event').length, 0);
    eq(r.calls('dig_block').map(call => call.body.position), autoMine ? [{ x: 0, y: 1 }] : []);
  }
});
test('unloaded golem_positions requests golem chunk once without hot-looping when loaded', async () => {
  const r = runtime();
  const tiles = new Map([['0:0', { x: 0, y: 0, kind: 1 }], ['1:0', { x: 1, y: 0, kind: 2 }]]);
  const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 1, golem_lv: 1, dig_depth: 10, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  let golemLoaded = false, requests = 0;
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot,
    stream: {
      revision: 1, tiles, events: [],
      get: (x, y) => (tiles.get(x + ':' + y) || {}).kind,
      loaded: rect => rect.left > 50 ? golemLoaded : true,
      expire() {},
      request(pos) { requests++; return { request_id: requests, center: pos }; },
      receive() { golemLoaded = true; },
      fail() {}
    },
    consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count })
  };
  r.miningView.world = world;
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', [{ ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }]);
  r.set('query_mining_info', snapshot);
  r.set('query_mining_block_info', { golem_positions: [{ x: 80, y: 20 }] });
  r.on('query_mining_block_info', req => ({ result: 'success', request_id: req.request_id, golem_positions: [{ x: 80, y: 20 }] }));
  Object.assign(r.C.cfg, { enabled: true, autoGolem: true, autoMine: true, autoUseMiningBag: false, autoUseEarthHeart: false });
  r.C.tickOnce(); await flush(); await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('query_mining_block_info').length === 1 && !r.C.miningRuntime.pending);
  assert.equal(requests, 1);
  // Once loaded, ticking again within backoff must not hot-loop query_mining_block_info or query_mining_info.
  await r.clock.advance(100); r.C.tickOnce(); await flush();
  assert.equal(r.calls('query_mining_block_info').length, 1);
  assert.equal(r.calls('query_mining_info').length, 1);
});
test('blocking reward popups and MiningView.playing state auto-close/recover during automation only', () => {
  const r = simple();
  let destroyed = [];
  function makeNode(name, children = []) {
    const node = { name, active: true, activeInHierarchy: true, children, destroy() { destroyed.push(name); } };
    return node;
  }
  const mailPopup = makeNode('MailOriginalRewards');
  const recyclePopup = makeNode('OriginalRecycleOutcome');
  const hotPopup = makeNode('OriginalHotRewards');
  const manualToast = makeNode('OriginalPrompt');
  const miningRoot = makeNode('MiningViewNode', [mailPopup]);
  const mapNode = { active: false }, districtNode = { active: false };
  const miningComp = { node: miningRoot, playing: true, quarryOpen: false, caveOpen: false, map: mapNode, district: districtNode, getChildByName: () => null };
  miningRoot.getChildByName = () => null;
  const encResNode = makeNode('NativeMiningEncounter');
  const encPendingNode = makeNode('NativeMiningEncounter');
  const scene = { name: 'Scene', active: true, children: [miningRoot, recyclePopup, hotPopup, manualToast, encResNode, encPendingNode] };
  r.cc.director = { getScene: () => scene };
  r.cc.isValid = (n, _strict) => !!n;
  r.C.findComponents = name => name === 'CreatorGameApp' ? [r.app] : name === 'BattleView' ? [] : name === 'MiningView' ? [miningComp] : name === 'MiningEncounterView' ? [{ node: encResNode, result: { result: 'success' } }, { node: encPendingNode, result: null, ongoing: false }] : [];
  // Idle manual mode: nothing auto-closed.
  r.C.cfg.enabled = false; r.C.taskActive = false; r.C.popupAutoCloseUntil = 0;
  assert.equal(r.C.dismissBlockingPopups(), 0);
  r.C.recoverUiInteraction();
  assert.equal(miningComp.playing, true);
  // Active automation: closes reward/result AND pending encounter popups, drains
  // encounter/inbox queues, and suppresses popup entry hooks without killing
  // OriginalPrompt, while leaving manual UI hooks untouched when idle.
  r.C.cfg.enabled = true;
  r.C.tickOnce();
  assert.ok(destroyed.includes('MailOriginalRewards'));
  assert.ok(destroyed.includes('OriginalRecycleOutcome'));
  assert.ok(destroyed.includes('OriginalHotRewards'));
  assert.equal(encResNode.active, false);
  assert.equal(encPendingNode.active, false);
  assert.ok(!destroyed.includes('OriginalPrompt'));
  assert.equal(miningComp.playing, false);
  assert.equal(mapNode.active, true);
  assert.equal(districtNode.active, true);
});
test('daily and mining popup hooks suppress modals during active automation only', async () => {
  const r = runtime();
  let encounterShown = 0, claimShown = 0, lootShown = 0, mailRewardShown = 0;
  const mailMod = { showMailRewards() { mailRewardShown++; return Promise.resolve('manual'); }, showVanityPointReward() { mailRewardShown++; return Promise.resolve('manual'); } };
  function MV() {} MV.prototype.openEvent = () => Promise.resolve(); MV.prototype.showEncounter = () => { encounterShown++; };
  function EV() {} EV.prototype.claimPanel = () => { claimShown++; return Promise.resolve('manual'); };
  function AV() {} AV.prototype.loot = () => { lootShown++; return Promise.resolve('manual'); };
  r.modules.set('MailRewardView', mailMod);
  r.modules.set('MiningView', { MiningView: MV });
  r.modules.set('EscortView', { EscortView: EV });
  r.modules.set('AdventureView', { AdventureView: AV });
  const tramNode = { name: 'OriginalTramcarClaim', active: true, children: [], destroy() { this.active = false; } };
  const mineNode = { name: 'OriginalMineClaim', active: true, children: [], destroy() { this.active = false; } };
  const mvComp = Object.assign(new MV(), { randomResults: [{ event: { id: 1 } }], getChildByName: () => null });
  r.player.miningResults = { queue: [{ event: { id: 2 } }], peek() { return this.queue[0]; }, shift() { return this.queue.shift(); } };
  r.cc.director = { getScene: () => ({ name: 'Scene', active: true, children: [tramNode, mineNode] }) };
  r.cc.isValid = n => !!n;
  r.C.findComponents = name => name === 'CreatorGameApp' ? [r.app] : name === 'MiningView' ? [mvComp] : [];
  // Idle manual mode: hooks pass through and nodes are preserved.
  r.C.cfg.enabled = false; r.C.taskActive = false; r.C.popupAutoCloseUntil = 0;
  r.C.tickOnce();
  mvComp.showEncounter();
  await new EV().claimPanel();
  await new AV().loot();
  await mailMod.showMailRewards();
  assert.equal(encounterShown, 1); assert.equal(claimShown, 1); assert.equal(lootShown, 1); assert.equal(mailRewardShown, 1);
  assert.equal(tramNode.active, true); assert.equal(mineNode.active, true);
  // Active daily task mode: suppresses all modal triggers, destroys tramcar/mine claim nodes, drains queues.
  r.C.taskActive = true;
  r.C.tickOnce();
  mvComp.showEncounter();
  await new EV().claimPanel();
  await new AV().loot();
  await mailMod.showMailRewards();
  assert.equal(encounterShown, 1); assert.equal(claimShown, 1); assert.equal(lootShown, 1); assert.equal(mailRewardShown, 1);
  assert.equal(tramNode.active, false); assert.equal(mineNode.active, false);
  assert.equal(mvComp.randomResults.length, 0);
  assert.equal(r.player.miningResults.queue.length, 0);
});
test('dailyRewards handles omitted empty receive_list from live server without aborting daily', async () => {
  const r = runtime();
  r.tables.set('liveness', [{ ID: 1, liveness_id: 1, condition_count: 1, active_value: 10 }]);
  r.tables.set('liveness_value_reward', [{ ID: 1, activity_value: 30 }]);
  r.set('query_daily', { check_in_mark: 7, check_in_count: 1, daily_list: [], check_in_count_reward: [], daily_data: [], prayer_info: { mark: 1, level: 1, param: 0 }, alchemy_info: { mark: 1, level: 1, param: 0 }, daily_num: 1, daily_clear_time: 1000, gold_recruit_cost: 99999999 });
  r.set('query_liveness_info', { current_activity: 130, liveness_list: [{ liveness_id: 1, completion_count: 3, is_reward: true, reward_info: [] }] });
  r.set('query_mining_info', { event_count: 0, random_event_list: [] });
  r.C.cfg.dailyMail = false; r.C.cfg.dailyGiftAll = false; r.C.cfg.dailyVipReward = false; r.C.cfg.dailyGoldSummon = false;
  r.C.cfg.dailyGuildBoss = false; r.C.cfg.dailyVoidChallenge = false; r.C.cfg.dailyVoidExchange = false; r.C.cfg.dailyEvents = false;
  r.C.cfg.dailyMarketExchange = false; r.C.cfg.dailyMysteryShop = false; r.C.cfg.dailyActivityRewards = false; r.C.cfg.dailyIncludeMine = false;
  r.C.cfg.dailyRefine = false;
  for (let i = 1; i <= 15; i++) if (i !== 1) r.C.cfg['dailyTask' + i] = false;
  const out = await task(r, 'daily');
  assert.equal(out.done, true);
  assert.equal(out.error, false);
});
test('C.runPlan captures matching outcome ID across concurrent readOnly outcomes', async () => {
  const r = runtime();
  const listeners = new Set();
  r.controller.subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  r.controller.busy = false;
  r.controller.readOnlyBusy = false;
  r.controller.gameplayOutcome = { sequence: 10, id: 'init' };
  r.controller.gameplay = plan => {
    r.controller.busy = true;
    r.controller.readOnlyBusy = true;
    setTimeout(() => {
      r.controller.gameplayOutcome = { sequence: 11, id: plan.id, body: { result: 'success', event_id: 99 } };
      for (const fn of listeners) fn();
      // Concurrent read overwrites gameplayOutcome before controller becomes completely idle.
      r.controller.gameplayOutcome = { sequence: 12, id: 'mining.region.bg', body: { result: 'success' } };
      r.controller.busy = false;
      r.controller.readOnlyBusy = false;
      for (const fn of listeners) fn();
    }, 10);
  };
  const reply = await r.C.runPlan({ id: 'mining.event.query', name: 'query_golem_info', body: { x: 1, y: 2 }, readonly: true });
  assert.equal(reply.event_id, 99);
});

test('poisoned reward receipt is reset and the chest event is retried once', async () => {
  const r = miningFixture({ info: { golem_num: 1, block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 27 }] } });
  let cancels = 0, poisoned = true;
  r.port.mailRewards = { cancel() { cancels++; poisoned = false; } };
  r.tables.set('adventure_event', [{ ID: 6000001, event_type: 4 }]);
  let prepareCalls = 0;
  r.on('query_golem_info', body => ({ result: 'success', cur_position: body, event_id: 6000001, endtime: 0 }));
  r.set('query_adventure_maze_list', { event_cd_list: [], event_fail_time_list: [] });
  r.set('query_bag_info', { max_count: 30, item_list: [] });
  r.set('query_resource_list', {});
  r.on('dig_block', body => {
    prepareCalls++;
    if (poisoned) throw new Error('奖励明细暂未完整读取');
    // Mirror the real server: a solved event tile becomes empty air.
    r.info.cur_position = body.position; r.info.cur_block_type = 1;
    r.info.block_list = [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 1 }];
    r.set('query_mining_info', r.info);
    return { result: 'success', cur_position: body.position, block_list: '0,0,1|1,0,1|' };
  });
  r.on('solve_adventure_event', body => ({ result: 'success', event_id: body.event_id }));
  r.set('query_troop_info', {});
  r.set('query_user_base_info', { battle_point: 1000 });
  Object.assign(r.C.cfg, { enabled: true, autoGolem: true, autoMine: true });
  await r.pumpMining();
  await r.clock.advance(100); r.C.tickOnce(); await flush();
  await r.until(() => !r.C.miningRuntime.pending && r.C.miningRuntime.stats.golem >= 1, 'chest retry did not complete');
  assert.ok(cancels >= 1, 'poisoned receipt must be reset');
  assert.ok(prepareCalls >= 2, 'event must be retried after resetting the receipt');
  assert.equal(r.C.miningRuntime.stats.golem, 1, 'retry must recover the chest');
});

test('reward receipt reset failure never loops the event retry', async () => {
  const r = miningFixture({ info: { golem_num: 1, block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 27 }] } });
  let cancels = 0;
  r.port.mailRewards = { cancel() { cancels++; throw new Error('cancel failed'); } };
  r.tables.set('adventure_event', [{ ID: 6000001, event_type: 4 }]);
  let prepareCalls = 0;
  r.on('query_golem_info', body => ({ result: 'success', cur_position: body, event_id: 6000001, endtime: 0 }));
  r.set('query_adventure_maze_list', { event_cd_list: [], event_fail_time_list: [] });
  r.set('query_bag_info', { max_count: 30, item_list: [] });
  r.set('query_resource_list', {});
  r.on('dig_block', () => { prepareCalls++; throw new Error('奖励明细暂未完整读取'); });
  r.on('solve_adventure_event', body => ({ result: 'success', event_id: body.event_id }));
  Object.assign(r.C.cfg, { enabled: true, autoGolem: true, autoMine: true });
  await r.pumpMining();
  await r.clock.advance(100); r.C.tickOnce(); await flush();
  await r.clock.advance(3000); r.C.tickOnce(); await flush();
  assert.ok(prepareCalls <= 4, 'a permanently poisoned receipt must not retry forever: ' + prepareCalls);
});

test('C.rpc falls back to the module cache when the decoded reply body is empty', async () => {
  const r = runtime();
  r.set('query_mail_info', { mail_list: [{ id: 7, mail_type: 1, detail_id: 0, extra_num: 1, create_time: 1, source: 0, mark_read: false }] });
  r.session.gameplay = async name => ({ name: name + '_ret', body: {}, session: 1 });
  const reply = await r.C.rpc('query_mail_info', {});
  assert.ok(Array.isArray(reply.mail_list), 'empty decoded body must fall back to the module cache: ' + JSON.stringify(reply));
  assert.equal(reply.mail_list.length, 1);
});

test('a missing mail_list is treated as an empty inbox and does not abort the daily', async () => {
  const r = dailyFixture();
  r.set('query_mail_info', {});
  r.on('take_check_in_reward', { result: 'success', mark: 1, check_in_count: 3 });
  const out = await task(r, 'daily', { scope: ['dailyMail', 'dailyCheckinAll'] });
  assert.equal(out.done, true);
  assert.equal(out.error, false, 'an empty mail reply must not fail the whole daily: ' + JSON.stringify(out));
  assert.equal(r.calls('open_mail').length, 0);
  // The following step must still have run.
  assert.equal(r.calls('take_check_in_reward').length, 1, 'later daily steps must still execute');
  const mailRow = out.dailyReport.rows.find(row => row.name === 'dailyMail');
  assert.equal(mailRow.status, '部分完成');
  assert.ok(mailRow.retry, 'the skipped mail step must be marked retryable');
});

test('a missing friends list is treated as empty and does not abort the daily', async () => {
  const r = dailyFixture();
  r.set('query_social_info', {});
  r.on('take_check_in_reward', { result: 'success', mark: 1, check_in_count: 3 });
  const out = await task(r, 'daily', { scope: ['dailyGiftAll', 'dailyCheckinAll'] });
  assert.equal(out.done, true);
  assert.equal(out.error, false, 'an empty social reply must not fail the whole daily: ' + JSON.stringify(out));
  assert.equal(r.calls('send_gift').length, 0);
  assert.equal(r.calls('take_check_in_reward').length, 1, 'later daily steps must still execute');
  // The guard itself must run: without it the loop throws a TypeError on the
  // undefined friends array and the step degrades to 未确认.
  const giftRow = out.dailyReport.rows.find(row => row.name === 'dailyGiftAll');
  assert.equal(giftRow.status, '部分完成', 'the empty-list guard must handle the reply: ' + JSON.stringify(giftRow));
  assert.ok(giftRow.detail.includes('好友列表'), 'the skip reason must be recorded: ' + giftRow.detail);
});

test('a step that already sent a write still aborts the daily', async () => {
  const r = dailyFixture();
  r.set('query_mail_info', { mail_list: [{ id: 901, mark_read: false }] });
  // open_mail succeeds, then the post-write assertion fails: an uncertain
  // consumptive write must stop the sequence, not be recorded and skipped.
  r.on('open_mail', () => ({ result: 'success', id: 999 }));
  const out = await task(r, 'daily', { scope: ['dailyMail', 'dailyCheckinAll'] }, true);
  assert.equal(out.error, true, 'a post-write validation failure must abort: ' + JSON.stringify(out));
  assert.equal(r.calls('take_check_in_reward').length, 0, 'no later step may run after an uncertain write');
  const mailRow = out.dailyReport.rows.find(row => row.name === 'dailyMail');
  assert.equal(mailRow.status, '未确认');
  assert.equal(out.dailyReport.rows.find(row=>row.key==='checkin_all').retry, true);
  assert.equal(mailRow.retry, false, 'an uncertain write must not be marked retryable');
});

test('daily claims live-shaped activity thresholds before possible mail failure', async () => {
  const r=dailyFixture(), info={current_activity:85,liveness_list:[],receive_list:[1,2,3]};
  r.set('query_liveness_info',info);
  r.on('get_activity_reward', ({index})=>{assert.ok(info.receive_list.includes(index));info.receive_list=info.receive_list.filter(i=>i!==index);r.set('query_liveness_info',info);return {result:'success',index};});
  r.set('query_mail_info',{mail_list:[{id:901,mark_read:false}]});r.on('open_mail',{result:'success',id:902});
  await task(r,'daily',{},true);
  eq(r.calls('get_activity_reward').map(x=>x.body.index),[1,2,3]);
  eq(r.data.get('query_liveness_info_ret').receive_list,[]);
});
test('official friend list with omitted empty gift record sends once and confirms the recipient', async()=>{
  const r=dailyFixture(), social={friends:[{user_id:'u'}],send_gift_times:[0],max_daily_friendship_pt:1000,daily_friendship_pt:50};
  r.set('query_social_info',social); r.on('send_gift',({user_id})=>{social.daily_friend_gift=[user_id];r.set('query_social_info',social);return {result:'success',user_id};});
  await task(r,'daily',{scope:['gift_all']});eq(r.calls('send_gift').map(x=>x.body.user_id),['u']);
});
test('daily campaign and expedition fight with current opponents and verified counters',async()=>{
  const r=dailyFixture();
  const campaign={cur_campaign_id:3,challenge_num:1,end_time:r.session.now()+1200};
  const expedition={season_begin_time:10,reduce_challenge_times:2,reduce_search_times:1};
  const descriptor=(name,body={},readonly=false)=>({id:name,name,body,readonly});
  r.modules.set('CampaignRules',{CampaignRules:class {
    query(){return descriptor('query_campaign_info',{},true);} gate(){return '';}
    fight(level_id){return descriptor('battle_campaign',{level_id});}
  }});
  r.modules.set('ExpeditionRules',{ExpeditionRules:class {
    query(){return descriptor('query_expedition',{},true);} gate(){return '';}
    state(){return {...expedition};} enemies(){return [{enemy_id:1}];} refresh(){return descriptor('refresh_expedition_search');}
    fight(enemy){return descriptor('expedition_fight',enemy);}
  }});
  r.tables.set('pvp_ladder_grouping',[{ID:1}]);r.tables.set('pvp_ladder_num',[{ID:1}]);
  r.set('query_campaign_info',campaign);r.set('query_campaign_level',{level_info_list:[{level_id:7,status:'open',next_battle_time:0}]});
  r.on('battle_campaign',()=>{campaign.challenge_num--;r.set('query_campaign_info',campaign);return {result:'success',is_winner:true};});
  r.on('refresh_expedition_search',()=>{expedition.reduce_search_times--;return {result:'success'};});
  r.set('query_expedition',{result:'success'});r.on('expedition_fight',()=>{expedition.reduce_challenge_times--;return {result:'success'};});
  await task(r,'daily',{scope:['events_enabled']});
  eq(r.calls('battle_campaign').map(x=>x.body.level_id),[7]);eq(r.calls('expedition_fight').map(x=>x.body.enemy_id),[1,1]);assert.equal(expedition.reduce_search_times,0);
  assert.equal(campaign.challenge_num,0);assert.equal(expedition.reduce_challenge_times,0);
});
test('first read failure still permits the next daily step', async () => {
  const r = dailyFixture();
  r.on('query_mail_info', () => { throw new Error('mail data unavailable'); });
  r.on('take_check_in_reward', { result: 'success', mark: 1, check_in_count: 3 });
  const out = await task(r, 'daily', { scope: ['dailyMail', 'dailyCheckinAll'] });
  assert.equal(out.dailyReport.rows[0].retry, true);
  assert.equal(r.calls('take_check_in_reward').length, 1);
});
test('escort receipt issue needs matching target and exact spent attempt before continuing', async () => {
  for (const mode of ['unconfirmed', 'receipt_issue', 'stale_list']) {
    const confirmed = mode !== 'unconfirmed';
    const r = dailyFixture();
    for (const key of ['tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob']) r.tables.set(key, [{ ID: 1 }]);
    r.set('query_escort_info', {escort_info:{refresh_rob_target_time:r.session.now()+900}});
    r.set('query_escort_times', {escort_times:{remain_rob:2}});
    r.set('query_rob_target_list', {rob_target_list:[{user_id:'u',escort_end_time:r.session.now()+60,tramcar_id:3}]});
    r.modules.set('EscortRules', {EscortRules: class {
      query(){return {name:'query_escort_info',id:'escort.query',readonly:true};}
      rob(){return {name:'escort_rob_target',id:'escort.rob.u',body:{target_user_id:'u'}};}
    }});
    let submitted=0, sequence=0;
    r.controller.gameplay = p => {
      const out = {id:p.id,sequence:++sequence,body:{result:'success'}};
      if (!p.readonly) {
        submitted++; out.body.target_user_id='u'; out.body.is_winner=true;
        if (mode !== 'stale_list') out.receipt={issue:'领取确认与奖励明细不一致'};
      }
      r.controller.gameplayOutcome=out;
    };
    r.on('query_escort_times', {escort_times:{remain_rob:confirmed?1:2}});
    const out=await task(r,'daily',{scope:['14','rewards']}, !confirmed);
    assert.equal(submitted,1);
    assert.equal(out.dailyReport.rows.find(row=>row.key==='rewards').status, confirmed ? '已处理' : '未执行');
  }
});
test('a read-only step failure is recorded and the daily continues', async () => {
  const r = dailyFixture();
  // A pre-write read failure: no mutation was dispatched, so the step may be
  // recorded and the remaining daily tasks must still run.
  r.on('query_vip', () => { throw new Error('活动状态尚未同步'); });
  r.on('take_check_in_reward', { result: 'success', mark: 1, check_in_count: 3 });
  const out = await task(r, 'daily', { scope: ['dailyVipReward', 'dailyCheckinAll'] });
  assert.equal(out.done, true);
  assert.equal(r.calls('take_check_in_reward').length, 1, 'a read-only failure must not abort later steps: ' + JSON.stringify(out));
  const vipRow = out.dailyReport.rows.find(row => row.name === 'dailyVipReward');
  assert.ok(vipRow, 'the failed step must still be reported');
  assert.notEqual(vipRow.status, '已处理');
  assert.ok(vipRow.retry, 'a recoverable read failure must be retryable');
});
test('exploration ignores unloaded chunk-edge fake fog and expands boundary only when loaded fog dries up', async () => {
  function setupWorld(interiorHasFog) {
    const r = runtime();
    const tiles = new Map();
    const regions = [{ left: -40, right: 40, top: 0, bottom: 80 }];
    // Horizontal dug tunnel from x=-39..9 at y=40 with revealed walls above/below.
    for (let x = -40; x <= 10; x++) {
      for (let dy = -2; dy <= 2; dy++) tiles.set(x + ':' + (40 + dy), { x, y: 40 + dy, kind: 2 });
    }
    for (let x = -39; x <= 9; x++) tiles.set(x + ':40', { x, y: 40, kind: 1 });
    // (-40, 40) sits right on left=-40 edge (5 unloaded neighbors x<-40);
    // (10, 40) sits inside loaded region. When interiorHasFog=true, x>10 is genuine fog;
    // when interiorHasFog=false, fill x=11..12 so interior has 0 real fog.
    if (!interiorHasFog) {
      for (let x = 11; x <= 12; x++) {
        for (let dy = -2; dy <= 2; dy++) tiles.set(x + ':' + (40 + dy), { x, y: 40 + dy, kind: 2 });
      }
      for (let x = -40; x <= 12; x++) {
        for (const dy of [-3, 3, -4, 4]) tiles.set(x + ':' + (40 + dy), { x, y: 40 + dy, kind: 2 });
      }
    }
    const blocks = new Map([
      [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
      [2, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }]
    ]);
    const snapshot = { cur_position: { x: 0, y: 40 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 150, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
    const requested = [];
    const world = {
      generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
      block: k => blocks.get(k), pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }), duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
      stream: {
        revision: 1, tiles, events: [], regions,
        get: (x, y) => (tiles.get(x + ':' + y) || {}).kind,
        loaded: rect => regions.some(rg => rect.left >= rg.left && rect.right <= rg.right && rect.top >= rg.top && rect.bottom <= rg.bottom),
        expire() {},
        request(pos) { const req = { position: pos, half_width: 40, half_height: 40, request_id: 91 }; requested.push(req); return req; },
        receive() {}, fail() {}
      },
      consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count }),
      dig(p) { return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() { snapshot.cur_position = p; } }; }
    };
    r.miningView.world = world;
    r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
    r.tables.set('mining_dig_info', Array.from(blocks.values()));
    r.tables.set('mining_quarry', [{ ID: 1, need_layer: 120, need_time: 120 }]);
    r.set('query_mining_info', snapshot);
    r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: 29, dig_endtime: 1 }));
    r.on('query_mining_block_info', body => ({ request_id: body.request_id, is_finish_query: true }));
    Object.assign(r.C.cfg, { enabled: true, autoMine: true, workshopShallowMining: true, workshopDepth: 150, workshopMinutes: 120, allowLongOre: false, autoUseMiningBag: false, autoUseEarthHeart: false });
    return { r, requested };
  }
  // Case A: real loaded fog at (10,40) MUST beat fake chunk-edge fog at (-40,40).
  const a = setupWorld(true);
  a.r.C.tickOnce(); await flush(); await a.r.clock.advance(40);
  a.r.C.tickOnce(); await flush(); await a.r.until(() => a.r.calls('dig_block').length === 1 && !a.r.C.miningRuntime.pending);
  eq(a.r.calls('dig_block')[0].body.position, { x: 10, y: 40 });
  // Case B: when loaded interior has 0 real fog, fetch boundary region around (-40,40) instead of blindly digging it.
  const b = setupWorld(false);
  b.r.C.tickOnce(); await flush(); await b.r.clock.advance(40);
  b.r.C.tickOnce(); await flush(); await b.r.until(() => b.r.calls('query_mining_block_info').length === 1 && !b.r.C.miningRuntime.pending);
  assert.equal(b.r.calls('dig_block').length, 0);
  eq(b.r.calls('query_mining_block_info')[0].body.position, { x: -40, y: 40 });
});
test('exploration sticks to active tunnel tip instead of jumping 29 tiles away, and switches when tip dries up', async () => {
  function runCase(tipHasRealFog) {
    const r = runtime();
    const tiles = new Map();
    const regions = [{ left: -40, right: 40, top: 0, bottom: 80 }];
    // Horizontal corridor at y=37 connecting x=-11..17, plus vertical tunnel at x=17 down to y=54.
    for (let x = -12; x <= 19; x++) {
      for (let dy = -2; dy <= 2; dy++) tiles.set(x + ':' + (37 + dy), { x, y: 37 + dy, kind: 2 });
    }
    for (let x = -11; x <= 17; x++) tiles.set(x + ':37', { x, y: 37, kind: 1 });
    for (let y = 38; y <= 55; y++) {
      for (let dx = -2; dx <= 2; dx++) tiles.set((17 + dx) + ':' + y, { x: 17 + dx, y, kind: 2 });
    }
    for (let y = 38; y <= 54; y++) tiles.set('17:' + y, { x: 17, y, kind: 1 });
    // Clear fog ahead of (-12, 37) (leftward x=-13..-14 empty = 5 real fog tiles).
    // At tip (17, 55): if tipHasRealFog=true, fill (16,56) so (17,55) has exactly 3 real fog tiles
    // ((17,56),(17,57),(18,56) -> >= 3, so tunnel stickiness keeps us on the active tunnel instead of jumping);
    // if tipHasRealFog=false, fill y=56..57 so tip drops to 0 real fog and MUST switch!
    if (tipHasRealFog) {
      tiles.set('16:56', { x: 16, y: 56, kind: 2 });
    } else {
      for (let y = 56; y <= 57; y++) for (let dx = -2; dx <= 2; dx++) tiles.set((17 + dx) + ':' + y, { x: 17 + dx, y, kind: 2 });
    }
    const blocks = new Map([
      [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
      [2, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }]
    ]);
    const snapshot = { cur_position: { x: 17, y: 54 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 150, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
    const world = {
      generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
      block: k => blocks.get(k), pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }), duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
      stream: {
        revision: 1, tiles, events: [], regions,
        get: (x, y) => (tiles.get(x + ':' + y) || {}).kind,
        loaded: rect => regions.some(rg => rect.left >= rg.left && rect.right <= rg.right && rect.top >= rg.top && rect.bottom <= rg.bottom)
      },
      consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count }),
      dig(p) { return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() { snapshot.cur_position = p; } }; }
    };
    r.miningView.world = world;
    r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
    r.tables.set('mining_dig_info', Array.from(blocks.values()));
    r.tables.set('mining_quarry', [{ ID: 1, need_layer: 120, need_time: 120 }]);
    r.set('query_mining_info', snapshot);
    r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: 29, dig_endtime: 1 }));
    Object.assign(r.C.cfg, { enabled: true, autoMine: true, workshopShallowMining: true, workshopDepth: 150, workshopMinutes: 120, allowLongOre: false, autoUseMiningBag: false, autoUseEarthHeart: false });
    // Mirror live log state: exploreDir = -1 (previously came from right) while digging straight down at (17, 54).
    r.C.miningRuntime.exploreTip = { x: 17, y: 54 };
    r.C.miningRuntime.exploreDir = -1;
    r.C.miningRuntime.exploreVec = { dx: 0, dy: 1 };
    return r;
  }
  const stay = runCase(true);
  stay.C.tickOnce(); await flush(); await stay.clock.advance(40);
  stay.C.tickOnce(); await flush(); await stay.until(() => stay.calls('dig_block').length === 1 && !stay.C.miningRuntime.pending);
  eq(stay.calls('dig_block')[0].body.position, { x: 17, y: 55 });

  const switchTip = runCase(false);
  switchTip.C.tickOnce(); await flush(); await switchTip.clock.advance(40);
  switchTip.C.tickOnce(); await flush(); await switchTip.until(() => switchTip.calls('dig_block').length === 1 && !switchTip.C.miningRuntime.pending);
  eq(switchTip.calls('dig_block')[0].body.position, { x: -12, y: 37 });
});
test('exploration avoids slow >1s non-gem ores when instant-dig blocks can still reveal fog', async () => {
  const r = runtime();
  const tiles = new Map();
  const regions = [{ left: -40, right: 40, top: 0, bottom: 80 }];
  for (let x = -2; x <= 4; x++) for (let y = 32; y <= 38; y++) tiles.set(x + ':' + y, { x, y, kind: 2 });
  for (let x = 0; x <= 3; x++) tiles.set(x + ':35', { x, y: 35, kind: 1 });
  // (4, 35) is a 4s non-gem slow ore with 5 fog tiles ahead (x=5..6 empty);
  // (3, 36) is 0.2s dirt with only 2 fog tiles (y=37 at x=2,3), so ONLY the slow-ore penalty makes (3,36) win.
  tiles.set('4:35', { x: 4, y: 35, kind: 10 });
  tiles.set('3:36', { x: 3, y: 36, kind: 2 });
  tiles.set('5:36', { x: 5, y: 36, kind: 2 });
  tiles.delete('3:37'); tiles.delete('2:37'); // exactly 2 real fog tiles around (3,36)
  const blocks = new Map([
    [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
    [2, { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 0.2 }],
    [10, { ID: 10, collect_type: 1, destroy_level: 1, need_time1: 4 }]
  ]);
  const snapshot = { cur_position: { x: 3, y: 35 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 150, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
    block: k => blocks.get(k), pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }), duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
    stream: {
      revision: 1, tiles, events: [], regions,
      get: (x, y) => (tiles.get(x + ':' + y) || {}).kind,
      loaded: rect => regions.some(rg => rect.left >= rg.left && rect.right <= rg.right && rect.top >= rg.top && rect.bottom <= rg.bottom)
    },
    consume() {}, pendingOre: () => false, recovery: () => ({ count: snapshot.dig_count }),
    dig(p) { return { id: 'world.dig.' + p.x, name: 'dig_block', body: { position: p, open_random_event: true }, validate() { snapshot.cur_position = p; } }; }
  };
  r.miningView.world = world;
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', Array.from(blocks.values()));
  r.tables.set('mining_quarry', [{ ID: 1, need_layer: 120, need_time: 120 }]);
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: 29, dig_endtime: 1 }));
  Object.assign(r.C.cfg, { enabled: true, autoMine: true, workshopShallowMining: true, workshopDepth: 150, workshopMinutes: 120, allowLongOre: false, autoUseMiningBag: false, autoUseEarthHeart: false });
  r.C.tickOnce(); await flush(); await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  eq(r.calls('dig_block')[0].body.position, { x: 3, y: 36 });
});
test('escort cartUpgradeMax uses auto sync, free random refreshes, and repeatable specify on 2nd+ trips, with safe <500 diamond fallback', async () => {
  const r = dailyFixture();
  r.C.cfg.cartUpgradeMax = true;
  for (const key of ['tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob']) r.tables.set(key, [{ ID: 1 }]);
  r.resources.set('blood_diamond', 500);
  const trip = { status: 1, tramcar_id: 0, auto_refresh_tramcar: 1, escort_beg_time: 0, escort_end_time: 0 };
  const times = { remain_escort: 1, buy_escort: 0, refresh_tramcar: 2, buy_specify_tramcar: 1 };
  const descriptor = (name, body = {}, readonly = false) => ({ id: name, name, body, readonly });
  r.modules.set('EscortRules', {
    EscortRules: class {
      query() { return descriptor('query_escort_info', {}, true); }
      refresh(type) { return descriptor('escort_refresh_tramcar', { refresh_type: type }); }
      start() { return descriptor('escort_start', {}); }
    }
  });
  const sync = () => { r.set('query_escort_info', { escort_info: trip }); r.set('query_escort_times', { escort_times: times }); };
  sync();
  r.on('escort_refresh_tramcar', ({ refresh_type }) => {
    if (refresh_type === 'auto') { trip.tramcar_id = 1; trip.auto_refresh_tramcar = 0; }
    else if (refresh_type === 'random') { trip.tramcar_id = 2; times.refresh_tramcar++; }
    else if (refresh_type === 'specify') { trip.tramcar_id = 4; times.buy_specify_tramcar++; r.resources.set('blood_diamond', r.resources.get('blood_diamond') - 500); }
    sync();
    return { result: 'success', refresh_type, tramcar_id: trip.tramcar_id };
  });
  r.on('escort_start', () => { trip.status = 2; trip.escort_end_time = r.session.now() + 300; times.remain_escort--; sync(); return { result: 'success', escort_info: trip }; });
  await task(r, 'escort_followup');
  eq(r.calls('escort_refresh_tramcar').map(c => c.body.refresh_type), ['auto', 'random', 'specify']);
  assert.equal(trip.tramcar_id, 4);
  assert.equal(r.calls('escort_start').length, 1);

  // Insufficient blood diamonds (<500) after free refreshes logs a note and launches the current tier instead of failing.
  const r2 = dailyFixture();
  r2.C.cfg.cartUpgradeMax = true;
  for (const key of ['tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob']) r2.tables.set(key, [{ ID: 1 }]);
  r2.resources.set('blood_diamond', 100);
  const t2 = { status: 1, tramcar_id: 2, auto_refresh_tramcar: 0, escort_beg_time: 0, escort_end_time: 0 };
  const tm2 = { remain_escort: 1, buy_escort: 0, refresh_tramcar: 3, buy_specify_tramcar: 1 };
  r2.modules.set('EscortRules', {
    EscortRules: class {
      query() { return descriptor('query_escort_info', {}, true); }
      refresh(type) { return descriptor('escort_refresh_tramcar', { refresh_type: type }); }
      start() { return descriptor('escort_start', {}); }
    }
  });
  r2.set('query_escort_info', { escort_info: t2 }); r2.set('query_escort_times', { escort_times: tm2 });
  r2.on('escort_start', () => { t2.status = 2; t2.escort_end_time = r2.session.now() + 300; tm2.remain_escort--; r2.set('query_escort_info', { escort_info: t2 }); return { result: 'success', escort_info: t2 }; });
  const out2 = await task(r2, 'escort_followup');
  assert.equal(r2.calls('escort_refresh_tramcar').length, 0);
  assert.equal(r2.calls('escort_start').length, 1);
  assert.match(out2.message, /血钻不足500/);
});
test('campaign buys overtime, targets new > highest ready open stage, and converts exp to score', async () => {
  const r = dailyFixture();
  r.resources.set('blood_diamond', 200);
  const campaign = { cur_campaign_id: 9, challenge_num: 1, exp: 0, score: 0, end_time: r.session.now() + 1200 };
  const ot = { cost: 50, amount: 1, left: 1 };
  let buffReq = 100;
  const levels = [
    { level_id: 1, status: 'open', next_battle_time: 0 },
    { level_id: 12, status: 'open', next_battle_time: 0 },
    { level_id: 13, status: 'new', next_battle_time: 0 },
    { level_id: 14, status: 'open', next_battle_time: r.session.now() + 300 }
  ];
  const d = (name, body = {}, readonly = false) => ({ id: name, name, body, readonly });
  r.modules.set('CampaignRules', {
    CampaignRules: class {
      query() { return d('query_campaign_info', {}, true); }
      gate() { return ''; }
      detail(k) { return d({ levels: 'query_campaign_level', buffs: 'query_campaign_buff', overtime: 'query_campaign_overtime' }[k] || ('query_campaign_' + k), { campaign_id: campaign.cur_campaign_id }, true); }
      overtime() { return { ...ot }; }
      buy() { return d('buy_campaign_overtime'); }
      buffs() { return { rows: [{ type: 6, req_exp: buffReq }], extra: [0, 0, 0, 0, 0] }; }
      buff(type) { return d('convert_campaign_exp', { convert_id: type }); }
      fight(level_id) { return d('battle_campaign', { level_id }); }
    }
  });
  r.tables.set('pvp_ladder_grouping', [{ ID: 1 }]); r.tables.set('pvp_ladder_num', [{ ID: 1 }]);
  r.set('query_campaign_info', campaign);
  r.set('query_campaign_level', { level_info_list: levels });
  r.set('query_campaign_overtime', { req_value: ot.cost, reward_value: ot.amount, limit_count: ot.left });
  r.set('query_campaign_buff', { buff_info_list: [{ type: 6, level: 0, req_exp: buffReq, cur_value: 0, next_value: 10 }], evo_info_list: [0, 0, 0, 0, 0] });
  r.on('buy_campaign_overtime', () => { ot.left--; campaign.challenge_num++; r.resources.set('blood_diamond', 150); r.set('query_campaign_info', campaign); return { result: 'success', challenge_num: campaign.challenge_num, limit_count: ot.left }; });
  r.on('battle_campaign', ({ level_id }) => {
    campaign.challenge_num--; campaign.exp += 60;
    const hit = levels.find(x => x.level_id === level_id);
    if (hit && hit.status === 'new') hit.status = 'open';
    if (hit) hit.next_battle_time = r.session.now() + 300;
    r.set('query_campaign_info', campaign);
    r.set('query_campaign_level', { level_info_list: levels });
    return { result: 'success', is_winner: true };
  });
  r.on('convert_campaign_exp', () => { campaign.exp -= buffReq; campaign.score += 50; r.set('query_campaign_info', campaign); return { result: 'success', exp: campaign.exp }; });
  r.set('query_expedition', { result: 'season_not_open' });
  r.modules.set('ExpeditionRules', { ExpeditionRules: class { query() { return d('query_expedition', {}, true); } gate() { return ''; } } });
  await task(r, 'daily', { scope: ['campaign'] });
  assert.equal(r.calls('buy_campaign_overtime').length, 1);
  eq(r.calls('battle_campaign').map(x => x.body.level_id), [13, 12]);
  eq(r.calls('convert_campaign_exp').map(x => x.body.convert_id), [6]);
});
test('nativePush and runPush switch across unlocked difficulties, bypass bp_limit, and continue on defeat', async () => {
  // 1) Native AdventureRules push: finishes Diff 1 (101) -> loses once on Diff 2 (102) -> switches to Diff 3 (103) -> wins 103 -> retries & wins 102 -> moves to Area 14 Diff 1 (111).
  const r = dailyFixture();
  r.resources.set('gold_coin', 10000);
  r.set('query_bag_info', { max_count: 50, item_list: [] });
  const area = new Array(20).fill(0); area[12] = 7; area[13] = 1; // Area 13 unlocks diff 1/2/3; Area 14 unlocks diff 1
  const meta = {
    101: { area: 13, diff: 1, event_id: 201 },
    102: { area: 13, diff: 2, event_id: 202 },
    103: { area: 13, diff: 3, event_id: 203 },
    109: { area: 13, diff: 3, event_id: 209 }, // will trigger bp_limit
    111: { area: 14, diff: 1, event_id: 211 }
  };
  const snap = {
    current: 101, capacity: 10, area, cooldowns: [], failures: [], quickUsed: 0, signature: 's1', received: r.session.now(),
    mazes: [
      { id: 101, first: 1, finished: true, eventTime: 10, boxes: 0, boxTime: 0 },
      { id: 102, first: 1, finished: false, eventTime: 10, boxes: 0, boxTime: 0 },
      { id: 103, first: 1, finished: false, eventTime: 10, boxes: 0, boxTime: 0 },
      { id: 109, first: 1, finished: false, eventTime: 10, boxes: 0, boxTime: 0 },
      { id: 111, first: 1, finished: false, eventTime: 10, boxes: 0, boxTime: 0 }
    ]
  };
  let losses102 = 0;
  const advRules = {
    area: id => meta[id].area,
    difficulty: id => meta[id].diff,
    unlocked: (s, a, df) => ((s.area[a - 1] || 0) & (1 << (df - 1))) !== 0,
    maze: id => ({ ID: id, event_id: meta[id].event_id, event_time: 1 }),
    row: (_t, evId) => ({ ID: evId, fail_cd: 0 }),
    snapshot: () => snap,
    progress: (_port, s) => ({ boxes: 0, eventReady: true, cooldown: 0 }),
    battleQuote: () => ({ costs: [{ id: 1, count: 10, balance: 10000 }] }),
    query: () => ({ id: 'adv.q', name: 'query_adventure_maze_list', body: {}, readonly: true }),
    enter: (_port, id) => ({ id: 'adv.enter.' + id, name: 'enter_adventure_maze', body: { maze_id: id } }),
    solve: () => ({ id: 'adv.solve.' + snap.current, name: 'solve_adventure_event', body: { event_id: meta[snap.current].event_id } })
  };
  r.app.nativeRosterContext = async () => ({ adventure: advRules, rules: {}, controller: r.controller });
  r.set('query_adventure_maze_list', { cur_maze_id: 101, maze_list: [] });
  r.on('enter_adventure_maze', ({ maze_id }) => {
    if (maze_id === 109) return { result: 'bp_limit', maze_id };
    snap.current = maze_id;
    return { result: 'success', maze_id };
  });
  r.on('solve_adventure_event', ({ event_id }) => {
    if (event_id === 202 && losses102 === 0) {
      losses102++;
      return { result: 'battle_failure', is_winner: false, event_id };
    }
    const target = snap.mazes.find(m => meta[m.id].event_id === event_id);
    if (target) target.finished = true;
    return { result: 'success', is_winner: true, event_id };
  });
  await task(r, 'push', { count: 20 });
  assert.ok(r.calls('enter_adventure_maze').some(x => x.body.maze_id === 109), 'should attempt 109 and skip past bp_limit');
  assert.deepEqual(r.calls('solve_adventure_event').map(x => x.body.event_id), [202, 203, 211, 202]);
  assert.ok(snap.mazes.filter(m => m.id !== 109).every(m => m.finished));

  // 2) runPush RPC fallback with area_list + adventure_income + adventure_maze + fail_cd=0 retry.
  const r2 = dailyFixture();
  r2.resources.set('gold_coin', 10000);
  r2.set('query_bag_info', { max_count: 50, item_list: [] });
  r2.tables.set('adventure_income', [
    { ID: 51, area_id: 7, difficulty: 1 },
    { ID: 52, area_id: 7, difficulty: 2 }
  ]);
  r2.tables.set('adventure_maze', [
    { ID: 701, income_id: 51, event_id: 801, event_time: 1 },
    { ID: 702, income_id: 52, event_id: 802, event_time: 1 }
  ]);
  r2.tables.set('adventure_event', [
    { ID: 801, need_resource_id: '1', need_num: '10', fail_cd: 0 },
    { ID: 802, need_resource_id: '1', need_num: '10', fail_cd: 0 }
  ]);
  const areaMask = [0, 0, 0, 0, 0, 0, 3]; // Area 7 diff 1 & 2 unlocked
  const state = {
    cur_maze_id: 701,
    area_list: areaMask,
    maze_list: [
      { id: 701, event_is_finish: true, event_time: 10, box_num: 0 },
      { id: 702, event_is_finish: false, event_time: 10, box_num: 0 }
    ]
  };
  let lost702 = 0;
  r2.on('query_adventure_maze_list', () => state);
  r2.on('enter_adventure_maze', ({ maze_id }) => { state.cur_maze_id = maze_id; return { result: 'success', maze_id }; });
  r2.on('solve_adventure_event', ({ event_id }) => {
    if (event_id === 802 && lost702 === 0) { lost702++; return { result: 'battle_failure', is_winner: false, event_id }; }
    if (event_id === 802) state.maze_list[1].event_is_finish = true;
    return { result: 'success', is_winner: true, event_id };
  });
  await task(r2, 'push', { count: 10 });
  assert.deepEqual(r2.calls('enter_adventure_maze').map(x => x.body.maze_id), [702]);
  assert.deepEqual(r2.calls('solve_adventure_event').map(x => x.body.event_id), [802, 802]);
  assert.equal(state.maze_list[1].event_is_finish, true);
});

for (const [native, recovers] of [[false, false], [false, true], [true, false], [true, true]]) {
  const expected = recovers ? 'recovers on a fresh snapshot' : 'stops repeated already-solved replies';
  test(`${native ? 'native' : 'fallback'} push ${expected}`, async () => {
    const r = dailyFixture();
    const maze = { ID: 701, event_id: 801, event_time: 1 };
    r.tables.set('adventure_maze', [maze]);
    r.tables.set('adventure_event', [{ ID: 801, need_resource_id: '1', need_num: '10' }]);
    let finished = false;
    r.on('query_adventure_maze_list', () => {
      if (recovers && r.calls('solve_adventure_event').length === 1) finished = true;
      return { result: 'success', cur_maze_id: 701, maze_list: [{ id: 701, event_is_finish: finished, event_time: 10, box_num: 0 }] };
    });
    if (native) {
      const adventure = {
        snapshot: () => ({ current: 701, mazes: [{ id: 701, finished }] }),
        progress: () => ({ boxes: 0, eventReady: true }),
        maze: () => maze,
        battleQuote: () => ({ costs: [] }),
        query: () => ({ id: 'adv.query', name: 'query_adventure_maze_list', body: {}, readonly: true }),
        solve: () => ({ id: 'adv.solve', name: 'solve_adventure_event', body: { event_id: 801 } })
      };
      r.app.nativeRosterContext = async () => ({ adventure, rules: {}, controller: r.controller });
      descriptorController(r);
    }
    r.on('solve_adventure_event', body => {
      assert.ok(r.calls('solve_adventure_event').length <= 3, 'must stop sending challenge requests');
      return { result: 'already_solved', ...body };
    });
    const result = await task(r, 'push', { count: 20 });
    assert.equal(result.partial, !recovers);
    if (!recovers) assert.match(result.message, /连续未同步/);
    assert.equal(r.calls('solve_adventure_event').length, recovers ? 1 : 3);
    assert.equal(r.calls('query_adventure_maze_list').length, recovers ? 2 : 3);
  });
}

test('native submission pre-send rejection reports the callback without a write or timeout lock', async () => {
  const r=dailyFixture();
  r.controller.gameplay=(p,fail)=>{r.controller.busy=true;r.clock.set(()=>{r.controller.busy=false;fail?.(new Error('任务条件已变化'));},10);};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'probe.reject',name:'take_check_in_reward',body:{},check:()=>''}),{});
  const st=r.C.activeTask;
  await r.clock.advance(100);
  assert.equal(st.status,'error'); assert.match(st.message,/任务条件已变化/); assert.equal(st.writesTotal,0);
  assert.equal(r.calls('take_check_in_reward').length,0); assert.equal(r.api.runCmd('start_orepacks'),true);
});
test('native submission read-local failure receives a callback instead of suspending the controller', async () => {
  const r=dailyFixture();
  r.controller.gameplay=(p,fail)=>{if(!fail){r.controller.suspended=true;r.controller.message='本次操作结果未确认';return;}fail(new Error('只读查询暂不可用'));};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'probe.read',name:'query_resource_list',body:{},readonly:true,reportReadFailureLocally:true}),{});
  const st=r.C.activeTask;await r.clock.advance(100);
  assert.equal(st.status,'error');assert.match(st.message,/只读查询暂不可用/);assert.equal(r.controller.suspended,false);assert.equal(st.writesTotal,0);
});
test('daily RPC dispatch guard cancels queued writes before the core transport sends', async () => {
  for(const change of ['cancel','day']) {
    const r=dailyFixture(),blocked=defer();r.on('query_merchant',()=>blocked.promise);
    const blocker=r.C.rpc('query_merchant',{});await flush();
    r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.rpc(st,'take_check_in_reward',{}),{});
    const st=r.C.activeTask;await flush(80);
    if(change==='cancel')r.api.cancelTask();else r.clock.time+=86400000;
    blocked.resolve({result:'success',order_list:[]});await blocker;await flush(100);
    assert.equal(r.calls('take_check_in_reward').length,0,change);assert.equal(st.writesTotal,0,change);
  }
});
test('native submission old account timeout cannot lock another account and remains blocked on return', async () => {
  const r=dailyFixture();r.controller.gameplay=p=>{p.onSend?.();r.controller.busy=true;};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'probe.pending',name:'take_check_in_reward',body:{}}),{});
  const old=r.C.activeTask;await flush(80);r.api.cancelTask();
  r.session.playerId='character-8';r.player.ownId='character-8';r.controller.busy=false;
  await r.clock.advance(61000);
  assert.notEqual(old.status,'running');assert.equal(r.api.runCmd('start_orepacks'),true);
  await r.until(()=>r.api.runCmd('orepacks_step').done);
  r.session.playerId='character-7';r.player.ownId='character-7';
  const refused=r.api.runCmd('start_orepacks');assert.ok(refused===false||refused?.ok===false,'original owner still needs explicit recovery');
});
test('native submission cancellation retains ownership until a sent write settles', async () => {
  const r=dailyFixture();let sentPlan;
  r.controller.gameplay=p=>{p.onSend?.();sentPlan=p;r.controller.busy=true;};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'probe.pending',name:'take_check_in_reward',body:{}}),{});
  const old=r.C.activeTask;await flush(80);r.api.cancelTask();await r.clock.advance(100);
  assert.equal(old.status,'running');assert.equal(old.writesTotal,1);
  r.controller.gameplayOutcome={id:sentPlan.id,sequence:1,body:{result:'success'}};r.controller.busy=false;
  await r.clock.advance(100);assert.equal(old.status,'cancelled');assert.equal(r.calls('take_check_in_reward').length,0);
});
test('native submission successful ACK with failed receipt remains unconfirmed and is never replayed', async () => {
  const r=dailyFixture();let sends=0;
  r.controller.gameplay=p=>{p.onSend?.();sends++;r.controller.gameplayOutcome={id:p.id,sequence:sends,body:{result:'success'},receipt:{issue:'奖励收据尚未确认'}};};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'probe.receipt',name:'take_check_in_reward',body:{}}),{});
  const st=r.C.activeTask;await r.clock.advance(100);
  assert.equal(st.status,'error');assert.match(st.message,/奖励收据尚未确认/);assert.equal(sends,1);
});

test('native queued descriptors recheck cancel, day, server and character immediately before send', async () => {
  for (const change of ['cancel','day','server','character']) {
    const r=dailyFixture();let queued,fail;
    r.controller.gameplay=(p,f)=>{queued=p;fail=f;r.controller.busy=true;};
    r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'queued',name:'take_check_in_reward',body:{},check:()=>''}),{});
    const st=r.C.activeTask;await flush(80);assert.ok(queued);
    if(change==='cancel')r.api.cancelTask();
    if(change==='day')r.port.now=()=>r.session.now()+86400;
    if(change==='server')r.session.serverId=31;
    if(change==='character')r.player.ownId='character-8'; // Session may still cache the old playerId.
    const reason=queued.check();assert.ok(reason,change);fail(new Error(reason));r.controller.busy=false;
    await r.clock.advance(100);assert.notEqual(st.status,'running',change);assert.equal(st.writesTotal,0,change);
    assert.equal(r.calls('take_check_in_reward').length,0,change);
  }
});
test('native epoch reset quarantines only the unresolved owner including across server days', async () => {
  const r=dailyFixture();r.controller.epoch=1;
  r.controller.gameplay=p=>{p.onSend();r.controller.busy=true;};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'epoch',name:'take_check_in_reward',body:{}}),{});
  const st=r.C.activeTask;await flush(80);r.controller.epoch++;r.controller.busy=false;
  await r.clock.advance(100);assert.equal(st.status,'error');
  r.port.now=()=>r.session.now()+86400;
  assert.equal(r.api.runCmd('start_orepacks').ok,false,'new day does not clear an unresolved mutation');
  r.session.serverId=31;assert.equal(r.api.runCmd('start_orepacks'),true,'different server is not quarantined');
  await r.until(()=>r.api.runCmd('orepacks_step').done);
  r.session.serverId=30;assert.equal(r.api.runCmd('start_orepacks').ok,false);
});
test('native timed-out pre-send job can never dispatch after its task has ended', async () => {
  const r=dailyFixture();let queued;
  r.controller.gameplay=p=>{queued=p;r.controller.busy=true;};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'late',name:'take_check_in_reward',body:{},check:()=>''}),{});
  const st=r.C.activeTask;await flush(80);await r.clock.advance(61000);
  assert.equal(st.status,'error');assert.equal(st.writesTotal,0);
  assert.match(queued.check(),/取消/);assert.throws(()=>queued.onSend(),/取消/);
  assert.equal(r.calls('take_check_in_reward').length,0);
});
test('native descriptor lifecycle preserves hooks and records ACK versus verification failure', async () => {
  for(const bad of [false,true]) {
    const r=dailyFixture(),hooks=[];descriptorController(r);
    r.on('take_check_in_reward',{result:'success'});
    r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{
      id:'lifecycle',name:'take_check_in_reward',body:{},
      check:()=>{hooks.push('check');return '';},onSend:()=>hooks.push('send'),
      validate:()=>hooks.push('ack'),reads:[],verify:()=>{hooks.push('verify');if(bad)throw new Error('状态读回不一致');},
      finish:()=>hooks.push('finish')
    }),{});
    const st=r.C.activeTask;await r.clock.advance(100);
    assert.equal(st.writesTotal,1);assert.equal(r.calls('take_check_in_reward').length,1);
    assert.ok(hooks.indexOf('send')<hooks.indexOf('ack'));assert.ok(hooks.indexOf('ack')<hooks.indexOf('verify'));
    assert.equal(hooks.includes('finish'),!bad);assert.equal(st.status,bad?'error':'done');
    assert.ok(r.C.auditRows.some(row=>row.dir==='ack'&&row.name==='take_check_in_reward'));
    if(bad)assert.ok(r.C.auditRows.some(row=>row.dir==='error'&&row.result.stage==='verify'&&row.result.sent===true));
  }
});

test('core native mining plan checks the stop guard again after native enqueue', async () => {
  const r=runtime();let queued,failed;
  r.C.cfg.enabled=true;r.controller.gameplay=(p,fail)=>{queued=p;failed=fail;r.controller.busy=true;};
  const job=r.C.runPlan({id:'mine.stop',name:'use_tnt',body:{},check:()=>''},()=>r.C.cfg.enabled).catch(e=>e);
  await flush();r.api.stop();const reason=queued.check();assert.ok(reason,'stopped native job must reject before send');
  failed(new Error(reason));r.controller.busy=false;await r.clock.advance(25);
  assert.match((await job).message,/停止|取消|变化/);assert.equal(r.calls('use_tnt').length,0);
});
test('core fallback mining plan checks stop guard at core RPC dispatch', async () => {
  const r=runtime(),blocked=defer();let enabled=true;
  r.on('query_merchant',()=>blocked.promise);r.on('use_tnt',{result:'success'});
  const blocker=r.C.rpc('query_merchant',{});await flush();
  const job=r.C.runPlan({id:'mine.stop',name:'use_tnt',body:{}},()=>enabled).catch(e=>e);
  await flush();enabled=false;blocked.resolve({result:'success'});await blocker;await flush();
  const failure=await job;assert.equal(r.calls('use_tnt').length,0);assert.match(failure.message,/停止|取消|变化/);
});
test('core native unresolved write quarantine is owner-scoped and shared with daily tasks', async () => {
  const r=dailyFixture();r.controller.epoch=1;
  r.controller.gameplay=p=>{p.onSend?.();r.controller.busy=true;};
  const old=r.C.runPlan({id:'mine.pending',name:'use_tnt',body:{},check:()=>''}).catch(e=>e);
  await flush();r.controller.epoch++;r.controller.busy=false;await r.clock.advance(100);
  assert.match((await old).message,/会话|变化/);
  assert.equal(r.api.runCmd('start_orepacks')?.ok,false,'daily cannot bypass unresolved mining write');
  r.player.ownId='character-8';r.session.playerId='character-8';
  assert.equal(r.api.runCmd('start_orepacks'),true);await r.until(()=>r.api.runCmd('orepacks_step').done);
  r.player.ownId='character-7';r.session.playerId='character-7';
  assert.equal(r.api.runCmd('start_orepacks')?.ok,false);
});
test('daily native unresolved write quarantine also blocks mining but not another owner', async () => {
  const r=dailyFixture();r.controller.gameplay=p=>{p.onSend();r.controller.busy=true;};
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'daily.pending',name:'take_check_in_reward',body:{}}),{});
  await flush(80);r.player.ownId='character-8';r.session.playerId='character-8';r.controller.busy=false;await r.clock.advance(100);
  assert.equal(r.api.start().ok,true);r.api.stop();
  r.player.ownId='character-7';r.session.playerId='character-7';assert.equal(r.api.start().ok,false);
});

function caveSelectionFixture({ power = 55000, free = 2, picks = 100, open = [1, 5] } = {}) {
  const r = dailyFixture(); r.port.battlePoint = () => power; r.C.cfg.spendAllowCaveBuy = false;
  const info = { dig_count: picks, cave_levels: [12,12,12,12,12], cave_challenge_nums: [free,free,free,free,free], cave_buy_challenge_nums: [3,3,3,3,3] };
  r.set('query_mining_info', info);
  // Friday in the fixture clock is server weekday 6 (Sunday = 1).
  r.set('query_cave_event_config_info', { cave_open_config: Array.from({ length: 7 }, (_, i) => ({ day: i + 1, cave_types: i === 5 ? open : [] })) });
  const world = { port:r.port, generation:1, now:r.session.now, snapshot:info,
    consume() { this.snapshot = r.data.get('query_mining_info_ret'); }, result(reply) { assert.equal(reply.result,'success'); },
    query() { return { id:'fixture.world.query', name:'query_mining_info', body:{}, readonly:true, validate() { world.consume(); } }; } };
  r.app.miningWorld = world;
  r.tables.set('cave_event', Array.from({length:60}, (_,i) => ({ ID:i+1, cave_type:Math.floor(i/12)+1, level:i%12+1, pickaxe_count:1, bp_limit:(i%12+1)*10000 })));
  r.on('solve_cave_event', body => { info.cave_challenge_nums[body.cave_type-1]--; info.dig_count--; r.set('query_mining_info',info); return {...battleFixture,...body}; });
  return r;
}
test('cave selection downshifts unlocked level 12 to highest power-eligible level on actual server weekday', async () => {
  const r = caveSelectionFixture();
  await task(r,'daily',{scope:['9']});
  eq(r.calls('solve_cave_event').map(p=>p.body), [{cave_type:5,cave_lv:5},{cave_type:5,cave_lv:5}]);
  assert.equal(r.calls('buy_cave_challenge').length,0);
});
test('cave selection respects separate configured caps for troll and underground tasks', async () => {
  const r = caveSelectionFixture({free:1}); r.C.cfg.dailyTrollLevel=3; r.C.cfg.dailyUndergroundLevel=2;
  await task(r,'daily',{scope:['9','10']});
  eq(r.calls('solve_cave_event').map(p=>p.body), [{cave_type:5,cave_lv:3},{cave_type:1,cave_lv:2}]);
});
test('cave selection skips underpowered types without abandoning another open type', async () => {
  const r = caveSelectionFixture({free:1,open:[3,4]});
  r.tables.get('cave_event').forEach(row=>{ if(row.cave_type===3) row.bp_limit=999999; });
  const out = await task(r,'daily',{scope:['9']});
  eq(r.calls('solve_cave_event').map(p=>p.body), [{cave_type:4,cave_lv:5}]); assert.equal(out.partial,true);
});
test('cave selection never buys attempts without an eligible fight, bag space or durability', async () => {
  for (const reason of ['power','bag','picks','unknown_power']) {
    const r = caveSelectionFixture({free:0,power:reason==='power'?0:55000,picks:reason==='picks'?0:100});
    r.C.cfg.spendAllowCaveBuy=true;
    if(reason==='unknown_power') r.port.battlePoint=()=>NaN;
    if(reason==='bag') r.set('query_bag_info',{max_count:4,item_list:[]});
    await task(r,'daily',{scope:['9']});
    assert.equal(r.calls('buy_cave_challenge').length,0,reason); assert.equal(r.calls('solve_cave_event').length,0,reason);
  }
});

test('cave selection verifies paid attempt debit and exhausts the three-purchase bound', async () => {
  const r=caveSelectionFixture({free:1,open:[5]}); r.C.cfg.spendAllowCaveBuy=true;
  r.on('buy_cave_challenge',body=>{
    const info=r.data.get('query_mining_info_ret'),idx=body.cave_type-1;
    const price=[20,40,60][3-info.cave_buy_challenge_nums[idx]];
    info.cave_buy_challenge_nums[idx]--; info.cave_challenge_nums[idx]++;
    r.resources.set('blood_diamond',r.resources.get('blood_diamond')-price);
    r.set('query_mining_info',info); return {result:'success',...body};
  });
  // Keep the handler bound to the same authoritative snapshot after purchases.
  r.on('solve_cave_event',body=>{
    const info=r.data.get('query_mining_info_ret'); info.cave_challenge_nums[body.cave_type-1]--; info.dig_count--;
    r.set('query_mining_info',info); return {...battleFixture,...body};
  });
  await task(r,'daily',{scope:['9']});
  assert.equal(r.calls('buy_cave_challenge').length,3); assert.equal(r.calls('solve_cave_event').length,4);
  assert.equal(r.resources.get('blood_diamond'),880);
});

function voidShopFixture(goods, points=10000) {
  const r = dailyFixture({resources:{vanity_adventure:points}});
  r.set('query_vanity_goods',{result:'success',items:goods});
  r.on('vanity_exchange_goods',body=>{
    const row=goods.find(row=>row.good_id===body.good_id); row.cur_count+=body.num;
    r.resources.set('vanity_adventure',r.resources.get('vanity_adventure')-row.price*body.num);
    r.set('query_vanity_goods',{result:'success',items:goods}); return {result:'success',...body};
  });
  return r;
}
const shopGood=(id,resourceId,extra={})=>({good_id:id,price:10,max_count:2,cur_count:0,reward_list:[{reward_type:2,param1:resourceId,param2:1}],...extra});
test('void shop default switches buy ordinary and flash-gold goods but exclude optional gold/purple souls', async () => {
  const r=voidShopFixture([shopGood(1,97),shopGood(2,96),shopGood(3,95),shopGood(4,30)]);
  await task(r,'void_exchange');
  eq(r.calls('vanity_exchange_goods').map(p=>p.body),[{good_id:1,num:2},{good_id:4,num:2}]);
});
test('void shop enabled soul switches include their corresponding goods in daily automation', async () => {
  const r=voidShopFixture([shopGood(1,97),shopGood(2,96),shopGood(3,95),shopGood(4,30)]);
  r.C.cfg.voidExchangeGoldSoul=true; r.C.cfg.voidExchangePurpleSoul=true;
  await task(r,'daily',{scope:['dailyVoidExchange']});
  eq(r.calls('vanity_exchange_goods').map(p=>p.body.good_id),[1,2,3,4]);
});
test('void shop gold and purple switches are independent', async () => {
  for(const gold of [false,true]) {
    const r=voidShopFixture([shopGood(1,96),shopGood(2,95),shopGood(3,30)]);
    r.C.cfg.voidExchangeGoldSoul=gold; r.C.cfg.voidExchangePurpleSoul=!gold;
    await task(r,'void_exchange'); eq(r.calls('vanity_exchange_goods').map(p=>p.body.good_id),[gold?1:2,3]);
  }
});
test('void shop item-form optional souls obey switches while flash-gold and ordinary items remain eligible', async () => {
  const goods=[1,2,3,4].map(id=>shopGood(id,30,{reward_list:[{reward_type:1,param1:id+100,param2:1}]}));
  const r=voidShopFixture(goods);
  r.tables.set('item',[{ID:101,name:'金色灵魂碎片'},{ID:102,name:'紫色灵魂碎片'},{ID:103,name:'闪金灵魂碎片'},{ID:104,name:'普通道具'}]);
  await task(r,'void_exchange');
  eq(r.calls('vanity_exchange_goods').map(p=>p.body.good_id),[3,4]);
});
test('void shop bounds count by current points, finite stock and native 500 batch cap', async () => {
  for(const [max,points,expected] of [[0,100,0],[10,35,3],[-1,10000,500]]) {
    const r=voidShopFixture([shopGood(1,30,{max_count:max})],points);
    await task(r,'void_exchange');
    eq(r.calls('vanity_exchange_goods').map(p=>p.body.num),expected?[expected]:[]);
  }
});
test('void shop rejects malformed or duplicate goods before any exchange', async () => {
  for(const goods of [[shopGood(1,30),shopGood(1,31)],[shopGood(1,30,{reward_list:[]})],[shopGood(1,30,{price:0})],[shopGood(1,30,{reward_list:[{reward_type:2,param1:30,param2:-1}]})]]) {
    const r=voidShopFixture(goods); await task(r,'void_exchange',{},true);
    assert.equal(r.calls('vanity_exchange_goods').length,0);
  }
});
test('void shop reuses readback stock and refreshed points before buying the next good', async () => {
  const goods=[shopGood(1,30),shopGood(2,31),shopGood(3,32)],r=voidShopFixture(goods,35);
  r.on('vanity_exchange_goods',body=>{
    const row=goods.find(row=>row.good_id===body.good_id); row.cur_count+=body.num;
    if(body.good_id===1) goods[1].cur_count=goods[1].max_count;
    r.resources.set('vanity_adventure',r.resources.get('vanity_adventure')-row.price*body.num);
    r.set('query_vanity_goods',{result:'success',items:goods}); return {result:'success',...body};
  });
  await task(r,'void_exchange'); eq(r.calls('vanity_exchange_goods').map(p=>p.body),[{good_id:1,num:2},{good_id:3,num:1}]);
});
test('void shop mixed rewards cannot bypass disabled soul switches', async () => {
  const r=voidShopFixture([shopGood(1,30,{reward_list:[{reward_type:2,param1:30,param2:1},{reward_type:2,param1:96,param2:1}]})]);
  await task(r,'void_exchange'); assert.equal(r.calls('vanity_exchange_goods').length,0);
});
export function descriptorController(r) {
  // Execute real native descriptors, not adapter-specific substitute rules. This
  // models only the controller queue contract; no game server or browser is used.
  const listeners=new Set(); let sequence=0;
  r.controller.subscribe=fn=>{listeners.add(fn);return ()=>listeners.delete(fn);};
  r.controller.gameplay=(p,onFailure)=>{
    r.controller.busy=true;
    Promise.resolve().then(async()=>{
      const error=p.check?.(); if(error) throw new Error(error);
      p.onSend?.(); const body=await r.port.send(p.name,p.body||{}); p.validate?.(body);
      for(const read of p.reads||[]) {const body=await r.port.send(read.name,read.body||{});read.validate?.(body);}
      p.verify?.(); r.controller.gameplayOutcome={id:p.id,sequence:++sequence,body};
    }).catch(error=>{r.controller.suspended=true;r.controller.message=error.message;onFailure?.(error);})
      .finally(()=>{r.controller.busy=false;for(const listener of listeners)listener();});
  };
}
test('cave selection runs real challenge descriptors through the native-controller queue contract', async () => {
  const r=caveSelectionFixture({free:1}); descriptorController(r);
  await task(r,'daily',{scope:['9']}); eq(r.calls('solve_cave_event').map(p=>p.body),[{cave_type:5,cave_lv:5}]);
});
test('void shop native-controller path validates ACK before readback and never replays a mismatched target', async () => {
  for(const mismatch of [false,true]) {
    const r=voidShopFixture([shopGood(1,30),shopGood(2,31)]); descriptorController(r);
    if(mismatch) r.on('vanity_exchange_goods',()=>({result:'success',good_id:99,num:2}));
    await task(r,'void_exchange',{},mismatch);
    assert.equal(r.calls('vanity_exchange_goods').length,mismatch?1:2);
    if(mismatch) {
      const refused=r.api.runCmd('start_void_exchange');
      assert.equal(refused?.ok,false);assert.match(refused.err,/虚空兑换回包不一致/);
    }
  }
});
test('void shop stale stock or currency confirmation stops without replay or later purchases', async () => {
  for(const stale of ['stock','points']) {
    const goods=[shopGood(1,30),shopGood(2,31)],r=voidShopFixture(goods);
    r.on('vanity_exchange_goods',body=>{
      if(stale!=='stock') {goods[0].cur_count+=body.num;r.set('query_vanity_goods',{result:'success',items:goods});}
      if(stale!=='points') r.resources.set('vanity_adventure',r.resources.get('vanity_adventure')-20);
      return {result:'success',...body};
    });
    await task(r,'void_exchange',{},true); assert.equal(r.calls('vanity_exchange_goods').length,1,stale);
  }
});

test('core native queue ignores unrelated newer read-only outcomes until the matching operation settles', async()=>{
  const r=dailyFixture();let queued;
  r.controller.gameplay=p=>{queued=p;r.controller.busy=true;};
  const job=r.C.runPlan({id:'wanted',name:'use_tnt',body:{},check:()=>''}).catch(e=>e);await flush();
  r.controller.gameplayOutcome={id:'background.read',sequence:1,body:{result:'success'}};r.controller.busy=false;await r.clock.advance(20);
  queued.onSend();r.controller.gameplayOutcome={id:'wanted',sequence:2,body:{result:'success'}};await r.clock.advance(20);
  const result=await job;assert.equal(result.result,'success');
});
test('core fallback rechecks native preflight at actual RPC dispatch', async()=>{
  const r=dailyFixture(),blocked=defer();let allowed=true,sends=0;
  r.on('collect_dummy',()=>blocked.promise);const blocker=r.C.rpc('collect_dummy',{});await flush();
  const job=r.C.runPlan({id:'fallback',name:'use_tnt',body:{},check:()=>allowed?'':'报价已变化',onSend:()=>sends++}).catch(e=>e);
  await flush();allowed=false;blocked.resolve({result:'success'});await blocker;await flush();
  assert.match((await job).message,/报价已变化/);assert.equal(sends,0);assert.equal(r.calls('use_tnt').length,0);
});
test('daily fallback descriptor cannot run onSend or dispatch after queued preflight changed', async()=>{
  const r=dailyFixture(),blocked=defer();let allowed=true,sends=0;
  r.on('collect_dummy',()=>blocked.promise);const blocker=r.C.rpc('collect_dummy',{});await flush();
  r.C.taskRuntime.start('probe',st=>r.C.taskRuntime.plan(st,{id:'fallback',name:'use_tnt',body:{},check:()=>allowed?'':'报价已变化',onSend:()=>sends++}),{});
  await flush(100);allowed=false;blocked.resolve({result:'success'});await blocker;await r.clock.advance(100);
  const result=r.C.taskRuntime.step('probe');assert.equal(result.error,true);assert.match(result.message,/报价已变化/);assert.equal(sends,0);assert.equal(r.calls('use_tnt').length,0);
});
test('core C.runPlan post-send suspension keeps account quarantined after reconnect clears suspended', async()=>{
  const r=dailyFixture();
  r.controller.gameplay=p=>{r.controller.busy=true;p.onSend?.();r.clock.set(()=>{r.controller.busy=false;r.controller.suspended=true;r.controller.message='本次操作结果未确认';},10);};
  const job=r.C.runPlan({id:'mine.tnt',name:'use_tnt',body:{},check:()=>''}).catch(e=>e);
  await r.clock.advance(25);
  const err=await job;
  assert.match(err.message,/本次操作结果未确认/);
  assert.ok(r.C.nativeRecoveryRequired());
  // Clearing native suspended after reconnect must not unlock another write on the same account.
  r.controller.suspended=false;
  const retryErr=await r.C.runPlan({id:'mine.tnt.2',name:'use_tnt',body:{},check:()=>''}).catch(e=>e);
  assert.match(retryErr.message,/本次操作结果未确认/);
});

test('MiningView.battle hook skips native replay rendering only during active automation with autoSkipBattle', async () => {
  const r = runtime();
  const MV = r.modules.get('MiningView').MiningView;
  let nativeCalls = 0;
  MV.prototype.battle = async function () { nativeCalls++; };
  const mv = Object.assign(new MV(), {
    preparedReward: { receipt: { entries: [{ id: 1 }] } },
    pendingSolve: true,
    playing: true,
    quarryOpen: false,
    caveOpen: false,
    map: { active: false },
    district: { active: false }
  });
  r.C.tickOnce();
  // 1) Active automation + autoSkipBattle: bypass native battle & restore map/district.
  r.C.cfg.enabled = true;
  r.C.cfg.autoSkipBattle = true;
  await mv.battle({ body: { result: 'success' } });
  assert.equal(nativeCalls, 0);
  assert.equal(mv.preparedReward, undefined);
  assert.equal(mv.pendingSolve, false);
  assert.equal(mv.playing, false);
  assert.equal(mv.map.active, true);
  assert.equal(mv.district.active, true);
  // 2) Do not clobber map/district while quarry or cave overlay is open.
  mv.quarryOpen = true;
  mv.map.active = false;
  mv.district.active = false;
  await mv.battle({ body: { result: 'success' } });
  assert.equal(nativeCalls, 0);
  assert.equal(mv.map.active, false);
  assert.equal(mv.district.active, false);
  // 3) Disabled autoSkipBattle or idle automation preserves native battle replay.
  r.C.cfg.autoSkipBattle = false;
  await mv.battle({ body: { result: 'success' } });
  assert.equal(nativeCalls, 1);
  r.C.cfg.autoSkipBattle = true;
  r.C.cfg.enabled = false;
  await mv.battle({ body: { result: 'success' } });
  assert.equal(nativeCalls, 2);
});

function mountedWorldMiningFixture(tileList, extraInfo = {}) {
  const r = runtime({ resources: { gold_coin: 100000 } });
  descriptorController(r);
  r.modules.set('MiningWorld', null);
  r.modules.set('MiningStream', null);
  const rows = [
    { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 },
    { ID: 2, collect_type: 0, destroy_level: 1, need_time1: 1 },
    { ID: 27, collect_type: 2, destroy_level: 1, need_time1: 0 },
    { ID: 40, collect_type: 5, destroy_level: 1, need_time1: 0 }
  ];
  r.tables.set('mining_dig_info', rows);
  r.C.tables.mining_dig_info = rows;
  if (r.C.tableMerges) delete r.C.tableMerges.mining_dig_info;
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('event', [{ ID: 88, need_resource_id: '1', need_num: '100' }]);
  r.tables.set('resource', [{ ID: 1, name: 'gold_coin' }]);
  r.set('query_resource_list', { result: 'success' });
  r.set('query_adventure_maze_list', { result: 'success', event_cd_list: [], event_fail_time_list: [] });
  r.set('query_bag_info', { result: 'success', max_count: 30, item_list: [] });
  r.set('query_troop_info', { result: 'success' });
  r.set('query_user_base_info', { result: 'success' });

  const serverTiles = new Map(tileList.map(t => [t.x + ':' + t.y, { ...t }]));
  const info = {
    result: 'success', cur_position: { x: 0, y: 0 }, cur_block_type: 1,
    pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 2, golem_lv: 1,
    dig_depth: 10, dig_endtime: 0, refresh_time: 1, ...extraInfo
  };
  r.set('query_mining_info', info);

  let reqSeq = 0;
  const stream = {
    tiles: new Map(tileList.map(t => [t.x + ':' + t.y, { ...t }])),
    events: [],
    regionsLoaded: true,
    reset() { this.tiles.clear(); this.regionsLoaded = false; },
    set(x, y, kind) { this.tiles.set(x + ':' + y, { x, y, kind }); },
    loaded() { return this.regionsLoaded; },
    expire() {},
    fail() {},
    request(pos) { return { request_id: ++reqSeq, left: pos.x - 20, right: pos.x + 20, top: pos.y - 20, bottom: pos.y + 20 }; },
    receive(ret) {
      this.regionsLoaded = true;
      for (const b of ret.block_list || []) this.set(b.x, b.y, b.kind);
    }
  };
  const world = {
    generation: 1,
    animationUntil: 0,
    snapshot: plain(info),
    stream,
    event: null,
    pendingOre: () => false,
    recovery: () => ({ count: world.snapshot.dig_count }),
    consume() {
      const latest = r.data.get('query_mining_info_ret');
      if (latest) {
        world.snapshot = plain(latest);
        // Mirror native MiningWorld.acceptSnapshot: re-seed cur_position into stream.tiles
        // even when stream.regionsLoaded is false after solveMonster.validate() reset.
        stream.set(world.snapshot.cur_position.x, world.snapshot.cur_position.y, world.snapshot.cur_block_type || 1);
      }
    },
    queryMonster(pos) {
      return {
        id: 'mining.event.query', name: 'query_golem_info', body: { x: pos.x, y: pos.y }, readonly: true,
        validate(res) { world.event = { id: res.event_id, position: { x: pos.x, y: pos.y }, kind: serverTiles.get(pos.x + ':' + pos.y)?.kind || 27, generation: world.generation, deadline: res.endtime || 0 }; }
      };
    },
    prepareMonster() {
      const ev = world.event;
      const isChest = ev.kind === 40;
      return {
        id: 'mining.event.prepare', name: 'dig_block',
        body: { position: { x: ev.position.x, y: ev.position.y }, open_random_event: true },
        reads: isChest
          ? [{ name: 'query_mining_info', body: {} }, { name: 'query_resource_list', body: {} }, { name: 'query_bag_info', body: {} }, { name: 'query_troop_info', body: {} }]
          : [{ name: 'query_resource_list', body: {} }, { name: 'query_user_base_info', body: {} }, { name: 'query_bag_info', body: {} }, { name: 'query_troop_info', body: {} }],
        validate() {
          world.snapshot.cur_position = { ...ev.position };
          if (isChest) {
            stream.set(ev.position.x, ev.position.y, 1);
            world.snapshot.cur_block_type = 1;
          }
        }
      };
    },
    solveMonster() {
      const ev = world.event;
      return {
        id: 'mining.event.solve.' + ev.id, name: 'solve_adventure_event', body: { event_id: ev.id },
        reads: [
          { name: 'query_mining_info', body: {} },
          { name: 'query_resource_list', body: {} },
          { name: 'query_adventure_maze_list', body: {} },
          { name: 'query_bag_info', body: {} },
          { name: 'query_troop_info', body: {} },
          { name: 'query_user_base_info', body: {} }
        ],
        validate() { stream.reset(); world.animationUntil = 0; }
      };
    }
  };
  r.miningView.world = world;
  Object.assign(r.C.cfg, {
    enabled: true, autoMine: true, autoGolem: true, autoBoss: false,
    autoChest: true, autoChest40: true, autoUseMiningBag: false, autoUseEarthHeart: false, autoEnter: false
  });
  r.on('query_golem_info', body => ({ result: 'success', cur_position: body, event_id: 88, endtime: 0 }));
  r.on('dig_block', body => {
    const k = body.position.x + ':' + body.position.y;
    const prev = serverTiles.get(k);
    info.cur_position = { ...body.position };
    info.dig_count--;
    if (prev && prev.kind === 40) {
      serverTiles.set(k, { ...body.position, kind: 1 });
      info.cur_block_type = 1;
    } else {
      info.cur_block_type = prev ? prev.kind : 27;
    }
    r.set('query_mining_info', info);
    return { result: 'success', cur_position: body.position, block_list: [] };
  });
  r.on('solve_adventure_event', body => {
    const p = info.cur_position;
    serverTiles.set(p.x + ':' + p.y, { ...p, kind: 1 });
    info.cur_block_type = 1;
    info.golem_num = Math.max(0, info.golem_num - 1);
    r.set('query_mining_info', info);
    return { result: 'success', event_id: body.event_id, is_winner: true };
  });
  r.on('query_mining_block_info', body => ({
    result: 'success', request_id: body.request_id, block_list: Array.from(serverTiles.values())
  }));
  return { r, world, stream, info, serverTiles };
}

test('golem transition strips prepareMonster reads, reloads region in the same turn, and skips warm pre-reads', async () => {
  const { r, stream } = mountedWorldMiningFixture([
    { x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 27 }, { x: 2, y: 0, kind: 27 }
  ], { golem_num: 2 });
  // Initial sync tick (query_mining_info).
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  await r.clock.advance(40);
  // Golem #1: single eventTarget turn.
  const start1 = r.packets.length;
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  const cmds1 = r.packets.slice(start1).map(p => p.command);
  const digIdx1 = cmds1.indexOf('dig_block'), solveIdx1 = cmds1.indexOf('solve_adventure_event');
  assert.ok(digIdx1 >= 0 && solveIdx1 > digIdx1, 'golem #1 must run dig_block then solve_adventure_event');
  // Opt #2: zero redundant prepareMonster.reads between dig_block and solve_adventure_event.
  assert.deepEqual(cmds1.slice(digIdx1 + 1, solveIdx1), [], 'prepareMonster.reads must be stripped before solveMonster');
  // Opt #4: region() reloads inside the same eventTarget turn even though consumeWorld re-seeded cur_position.
  assert.ok(cmds1.slice(solveIdx1 + 1).includes('query_mining_block_info'), 'region must reload in the same turn after solveMonster');
  assert.equal(stream.loaded(), true, 'stream must already be loaded before the next tick');
  assert.ok(stream.tiles.size >= 3, 'all 40x40 tiles should be populated in the same turn');

  // Golem #2 (within 60s warm cache): Opt #1 must skip all 3 serial pre-reads before dig_block.
  await r.clock.advance(100);
  const start2 = r.packets.length;
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  const cmds2 = r.packets.slice(start2).map(p => p.command);
  const qIdx2 = cmds2.indexOf('query_golem_info'), digIdx2 = cmds2.indexOf('dig_block');
  assert.ok(qIdx2 >= 0 && digIdx2 > qIdx2, 'golem #2 must run query_golem_info then dig_block');
  assert.deepEqual(cmds2.slice(qIdx2 + 1, digIdx2), [], 'warm cache must skip maze/bag/resource pre-reads before dig_block');
  assert.equal(r.C.statsSummary().golem, 2);

  // Safety check: when cached bag free slots drop below 8, Opt #1 must still refresh query_bag_info.
  r.set('query_bag_info', { result: 'success', max_count: 10, item_list: [1, 2, 3] });
  r.miningView.world.snapshot.golem_num = 1;
  r.data.get('query_mining_info_ret').golem_num = 1;
  stream.set(3, 0, 27);
  await r.clock.advance(100);
  const start3 = r.packets.length;
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  const cmds3 = r.packets.slice(start3).map(p => p.command);
  const qIdx3 = cmds3.indexOf('query_golem_info'), digIdx3 = cmds3.indexOf('dig_block');
  assert.ok(cmds3.slice(qIdx3 + 1, digIdx3).includes('query_bag_info'), 'low free bag space must still refresh query_bag_info');
});

test('chest transition drops query_troop_info from prepareMonster.reads and skips redundant post-chest query', async () => {
  const { r } = mountedWorldMiningFixture([
    { x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 40 }
  ], { golem_num: 0 });
  // Initial sync tick.
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  await r.clock.advance(40);
  const start = r.packets.length;
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  const cmds = r.packets.slice(start).map(p => p.command);
  assert.equal(cmds.filter(c => c === 'dig_block').length, 1);
  assert.equal(cmds.filter(c => c === 'solve_adventure_event').length, 0);
  assert.equal(cmds.filter(c => c === 'query_troop_info').length, 0, 'chest prepareMonster must drop cached query_troop_info');
  assert.equal(cmds.filter(c => c === 'query_mining_info').length, 1, 'chest must rely on prepareMonster read without extra query()');
  assert.equal(r.C.statsSummary().chest, 1);
});

test('cachedPlan retains route across non-priority fog reveals and hands off directly to eventTarget', async () => {
  const r = miningFixture({
    info: { golem_num: 1, block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 2 }, { x: 2, y: 0, kind: 27 }] }
  });
  r.tables.set('event', [{ ID: 88, need_resource_id: '', need_num: '' }]);
  for (const name of ['query_adventure_maze_list', 'query_resource_list', 'query_troop_info', 'query_user_base_info']) r.set(name, {});
  r.on('query_golem_info', body => ({ result: 'success', cur_position: body, event_id: 88, endtime: 0 }));
  r.on('solve_adventure_event', { result: 'success', event_id: 88, is_winner: true });
  r.on('dig_block', body => {
    r.info.cur_position = body.position;
    r.info.cur_block_type = 1;
    r.info.dig_count--;
    // Digging (1,0) reveals a benign dirt cell (1,1) in native wire string format, growing tiles().size from 3 to 4.
    const revealed = body.position.x === 1 && body.position.y === 0
      ? '1,0,1|1,1,2|'
      : `${body.position.x},${body.position.y},1|`;
    r.info.block_list = revealed;
    r.set('query_mining_info', r.info);
    return { result: 'success', cur_position: body.position, block_list: revealed };
  });
  Object.assign(r.C.cfg, { enabled: true, autoMine: true, autoGolem: true, autoBoss: false });
  // Tick 1: initial query.
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  // Tick 2: route to (2,0) via 1-stone tunnel (1,0) -> saves cachedPlan & keeps it alive across reveal of (1,1).
  await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  assert.equal(r.calls('dig_block').length, 1);
  assert.ok(r.C.miningRuntime.cachedPlan, '1-step event route must persist in cachedPlan');
  assert.equal(r.C.miningRuntime.cachedPlan.tilesSize, 4, 'non-priority reveal must refresh cachedPlan.tilesSize');
  // Tick 3: direct cachedPlan handoff to eventTarget without falling back to searchRoutes.
  let fallbackSearchCalled = false;
  r.C.miningRuntime.search = { next() { fallbackSearchCalled = true; return { done: true, value: null }; } };
  r.C.miningRuntime.searchGeneration = r.C.miningRuntime.generation;
  await r.clock.advance(40);
  r.C.tickOnce(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  assert.equal(fallbackSearchCalled, false, 'direct cachedPlan handoff must skip searchRoutes');
  assert.equal(r.calls('query_golem_info').length, 1);
  assert.equal(r.calls('solve_adventure_event').length, 1);
  assert.equal(r.C.miningRuntime.route.cuts, 0);
  assert.equal(r.C.statsSummary().golem, 1);

  // Safety check: revealing an equal/higher-priority target (another golem) must still invalidate cachedPlan.
  const r2 = miningFixture({
    info: { golem_num: 2, block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 2 }, { x: 2, y: 0, kind: 27 }] }
  });
  r2.on('dig_block', body => {
    r2.info.cur_position = body.position;
    r2.info.cur_block_type = 1;
    r2.info.dig_count--;
    const revealed = [{ x: 1, y: 0, kind: 1 }, { x: 1, y: 1, kind: 27 }];
    r2.info.block_list = revealed;
    r2.set('query_mining_info', r2.info);
    return { result: 'success', cur_position: body.position, block_list: revealed };
  });
  Object.assign(r2.C.cfg, { enabled: true, autoMine: true, autoGolem: true, autoBoss: false });
  r2.C.tickOnce(); await flush(); await r2.until(() => !r2.C.miningRuntime.pending);
  await r2.clock.advance(40);
  r2.C.tickOnce(); await flush(); await r2.until(() => !r2.C.miningRuntime.pending);
  assert.equal(r2.C.miningRuntime.cachedPlan, null, 'revealing another golem must invalidate cachedPlan');
});

test('sub-second non-ore and <=0.2s ore clear local animation padding on expired server dig_endtime while >=1s and NaN stay intact', async () => {
  async function runCase(kind, row, hasPendingOre) {
    const r = runtime();
    const tiles = new Map([['0:0', { x: 0, y: 0, kind: 1 }], ['1:0', { x: 1, y: 0, kind }]]);
    const blocks = new Map([[1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }]]);
    if (row) blocks.set(kind, row);
    const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 1, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
    const world = {
      generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
      block: k => blocks.get(k) || { ID: k, collect_type: 0, destroy_level: 1 },
      pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }),
      duration: k => (blocks.get(k) || {}).need_time1 || 0.2,
      stream: { revision: 1, tiles, events: [], get: (x, y) => (tiles.get(x + ':' + y) || {}).kind, loaded: () => true },
      consume() {}, pendingOre: () => snapshot.has_pending_ore, recovery: () => ({ count: snapshot.dig_count }),
      dig(p) {
        return { id: 'world.dig.' + kind, name: 'dig_block', body: { position: p, open_random_event: true }, validate() {
          snapshot.cur_position = p; snapshot.dig_count--;
          snapshot.cur_block_type = hasPendingOre ? kind : 1;
          snapshot.has_pending_ore = hasPendingOre;
          const wait = Number.isFinite(row && row.need_time1) ? row.need_time1 + 0.05 : 0.25;
          world.animationUntil = r.session.now() + wait;
          snapshot.dig_endtime = hasPendingOre ? world.animationUntil : 0;
          if (!hasPendingOre) tiles.set('1:0', { x: 1, y: 0, kind: 1 });
        } };
      },
      collect() {
        return { id: 'world.collect', name: 'collect_mine', body: snapshot.cur_position, validate() { snapshot.has_pending_ore = false; snapshot.dig_endtime = 0; world.animationUntil = 0; tiles.set('1:0', { x: 1, y: 0, kind: 1 }); } };
      }
    };
    r.miningView.world = world;
    r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
    r.tables.set('mining_dig_info', Array.from(blocks.values()));
    r.set('query_mining_info', snapshot);
    r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: snapshot.dig_count - 1, dig_endtime: 1 }));
    r.on('collect_mine', { result: 'success' });
    r.C.cfg.enabled = true; r.C.cfg.autoMine = true; r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
    r.C.tickOnce(); await flush(); await r.clock.advance(40);
    r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
    return { r, world, snapshot };
  }
  const fastRock = await runCase(5, { ID: 5, collect_type: 0, destroy_level: 1, need_time1: 0.35 }, false);
  assert.equal(fastRock.world.animationUntil, 0, '0.35s non-ore should clear local animationUntil when server dig_endtime expired');
  const slowRock = await runCase(6, { ID: 6, collect_type: 0, destroy_level: 1, need_time1: 1 }, false);
  assert.ok(slowRock.world.animationUntil > slowRock.r.session.now(), '>=1s non-ore must keep animationUntil');
  const nanRock = await runCase(7, { ID: 7, collect_type: 0, destroy_level: 1 }, false);
  assert.ok(nanRock.world.animationUntil > nanRock.r.session.now(), 'missing/NaN need_time must not clear animationUntil');
  const smallOre = await runCase(8, { ID: 8, collect_type: 1, destroy_level: 1, need_time1: 0.2, output_resource_id: 7 }, true);
  assert.equal(smallOre.world.animationUntil, 0, '0.2s ore should drop local padding when server dig_endtime expired');
  assert.equal(smallOre.snapshot.dig_endtime, 0);
  smallOre.r.C.tickOnce(); await flush(); await smallOre.r.until(() => smallOre.r.calls('collect_mine').length === 1 && !smallOre.r.C.miningRuntime.pending);
});

test('fast mining continuation uses kickMiningTick without full UI scans and falls back on errors', async () => {
  const r = miningFixture({ info: { block_list: [{ x: 0, y: 0, kind: 1 }, { x: 1, y: 0, kind: 2 }, { x: 2, y: 0, kind: 2 }] } });
  let fastKicks = 0, slowKicks = [], uiScans = 0;
  r.C.kickMiningTick = () => { fastKicks++; };
  r.C.kickTick = d => { slowKicks.push(d); };
  const origDismiss = r.C.dismissBlockingPopups, origRecover = r.C.recoverUiInteraction;
  r.C.dismissBlockingPopups = () => { uiScans++; return origDismiss(); };
  r.C.recoverUiInteraction = () => { uiScans++; return origRecover(); };
  r.C.cfg.enabled = true;
  // Query tick -> completes cleanly with waitDelay=0 -> uses kickMiningTick.
  r.C.miningTickOnly(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  assert.equal(uiScans, 0, 'miningTickOnly must bypass full UI popup/recovery scans');
  assert.equal(fastKicks, 1, 'successful zero-delay mining op must schedule kickMiningTick');
  assert.deepEqual(slowKicks, []);
  // Error tick -> must fall back to kickTick(backoff) and never kickMiningTick.
  r.on('dig_block', () => ({ result: 'time_limit' }));
  r.C.miningTickOnly(); await flush(); await r.until(() => !r.C.miningRuntime.pending);
  assert.equal(fastKicks, 1, 'errored op must not trigger kickMiningTick');
  assert.equal(slowKicks.length, 1, 'errored op must fall back to kickTick');
  assert.ok(slowKicks[0] >= 100);
});

test('low-load mining interval (800ms) keeps animation padding and skips fast kickMiningTick', async () => {
  const miningSrc = fs.readFileSync(path.join(ROOT, 'src/creator/01_mining.js'), 'utf8')
    .replace('var MINING_ACTION_INTERVAL_MS = 30;', 'var MINING_ACTION_INTERVAL_MS = 800;');
  const r = runtime({ overrides: { 'creator/01_mining.js': miningSrc } });
  const tiles = new Map([['0:0', { x: 0, y: 0, kind: 1 }], ['1:0', { x: 1, y: 0, kind: 8 }]]);
  const blocks = new Map([
    [1, { ID: 1, collect_type: 0, destroy_level: 0, need_time1: 0 }],
    [8, { ID: 8, collect_type: 1, destroy_level: 1, need_time1: 0.2, output_resource_id: 7 }]
  ]);
  const snapshot = { cur_position: { x: 0, y: 0 }, cur_block_type: 1, pickaxe_id: 1, dig_count: 30, dig_max_count: 50, golem_num: 0, golem_lv: 1, dig_depth: 1, dig_endtime: 0, refresh_time: 1, has_pending_ore: false };
  const world = {
    generation: 1, revision: 1, animationUntil: 0, snapshot, blocks,
    block: k => blocks.get(k), pick: () => ({ ID: 1, efficiency: 1, destroy_level: 10 }), duration: () => 0.2,
    stream: { revision: 1, tiles, events: [], get: (x, y) => (tiles.get(x + ':' + y) || {}).kind, loaded: () => true },
    consume() {}, pendingOre: () => snapshot.has_pending_ore, recovery: () => ({ count: snapshot.dig_count }),
    dig(p) {
      return { id: 'world.dig.ll', name: 'dig_block', body: { position: p, open_random_event: true }, validate() {
        snapshot.cur_position = p; snapshot.dig_count--; snapshot.cur_block_type = 8; snapshot.has_pending_ore = true;
        world.animationUntil = r.session.now() + 0.25; snapshot.dig_endtime = world.animationUntil;
      } };
    }
  };
  r.miningView.world = world;
  r.tables.set('mining_pickaxe', [{ ID: 1, efficiency: 1, destroy_level: 10 }]);
  r.tables.set('mining_dig_info', Array.from(blocks.values()));
  r.set('query_mining_info', snapshot);
  r.on('dig_block', body => ({ result: 'success', cur_position: body.position, dig_count: snapshot.dig_count - 1, dig_endtime: 1 }));
  let fastKicks = 0, slowKicks = [];
  r.C.kickMiningTick = () => { fastKicks++; };
  r.C.kickTick = d => { slowKicks.push(d); };
  r.C.cfg.enabled = true; r.C.cfg.autoMine = true; r.C.cfg.autoUseMiningBag = false; r.C.cfg.autoUseEarthHeart = false;
  r.C.tickOnce(); await flush(); await r.clock.advance(900);
  r.C.tickOnce(); await flush(); await r.until(() => r.calls('dig_block').length === 1 && !r.C.miningRuntime.pending);
  assert.ok(world.animationUntil > r.session.now(), 'low-load must retain animationUntil');
  assert.ok(snapshot.dig_endtime > r.session.now(), 'low-load must retain ore dig_endtime');
  assert.equal(fastKicks, 0, 'low-load must never call kickMiningTick');
  assert.ok(slowKicks.some(d => d >= 700), 'low-load must keep 800ms spacing');
});

test('bridge kickMiningTick invokes miningTickOnly asynchronously and stops after disposeBridge', async () => {
  const r = runtime();
  // Re-evaluate 05_bridge.js to restore an active bridge instance (with real setTimeout fallback if MessageChannel absent).
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/creator/05_bridge.js'), 'utf8'), r.context, { filename: '05_bridge.js' });
  let fastTicks = 0;
  r.C.cfg.enabled = true;
  r.C.miningTickOnly = () => { fastTicks++; };
  r.C.kickMiningTick();
  assert.equal(fastTicks, 0, 'kickMiningTick must be asynchronous');
  await r.clock.advance(10);
  assert.equal(fastTicks, 1, 'kickMiningTick must invoke miningTickOnly once');
  r.C.kickMiningTick();
  r.C.disposeBridge();
  await r.clock.advance(10);
  assert.equal(fastTicks, 1, 'disposed bridge must drop queued kickMiningTick');
});

test('guildBossDone and encounterClearDays stay plain JSON maps across snapshot and step replies', async () => {
  const r = dailyFixture();
  assert.equal(Array.isArray(r.C.guildBossDone), false);
  assert.equal(Array.isArray(r.C.encounterClearDays), false);
  r.api.runCmd('set_guild_boss_done_days', { days: [] });
  r.api.runCmd('set_encounter_clear_days', { days: [] });
  assert.equal(Array.isArray(r.C.guildBossDone), false);
  assert.equal(Array.isArray(r.C.encounterClearDays), false);
  r.set('query_mining_info', { event_count: 0, random_event_list: [] });
  const enc = await task(r, 'daily', { scope: ['11'] });
  const roleKey = `${r.session.serverId}:${r.player.ownId}`;
  assert.equal(typeof enc.encounterClearDays[roleKey], 'number');
  const snap = JSON.parse(JSON.stringify(r.api.snapshot()));
  assert.equal(snap.encounterClearDays[roleKey], enc.encounterClearDays[roleKey]);
});

test('stop and cancelTask arm popupAutoCloseUntil when non-autoMine mining targets are active', () => {
  const r = runtime();
  r.C.cfg.enabled = true; r.C.cfg.autoMine = false; r.C.cfg.autoGolem = true;
  r.C.popupAutoCloseUntil = 0;
  r.api.stop();
  assert.ok(r.C.popupAutoCloseUntil > r.clock.time, 'stop() must extend popup auto-close for autoGolem-only mode');
  r.C.cfg.enabled = true; r.C.cfg.autoGolem = false; r.C.cfg.autoChest = true; r.C.cfg.autoChest40 = true;
  r.C.popupAutoCloseUntil = 0;
  r.api.cancelTask();
  assert.ok(r.C.popupAutoCloseUntil > r.clock.time, 'cancelTask() must extend popup auto-close for autoChest-only mode');
});

test('setOptions accepts maxDigTime and clamps daily/mining numeric bounds', () => {
  const r = simple();
  assert.equal(r.api.setOption('maxDigTime', 15), true);
  assert.equal(r.api.getConfig().maxDigTime, 15);
  r.api.setOptions({ maxDigTime: 0, dailyAlchemyTier: 9, dailyTrollLevel: 99, dailyUndergroundLevel: -3, horizontalBandMinY: -5, horizontalBandMaxY: 99999, workshopDepth: 0, workshopMinutes: 9999 });
  const c = r.api.getConfig();
  assert.equal(c.maxDigTime, 1);
  assert.equal(c.dailyAlchemyTier, 1, 'invalid input must never enable paid wishes');
  assert.equal(c.dailyTrollLevel, 12);
  assert.equal(c.dailyUndergroundLevel, 0);
  assert.equal(c.horizontalBandMinY, 0);
  assert.equal(c.horizontalBandMaxY, 9999);
  assert.equal(c.workshopDepth, 1);
  assert.equal(c.workshopMinutes, 1440);
});

test('dailyMysteryShop emits its own retry key and retries independently via start_daily_unfinished', async () => {
  const r = dailyFixture({ resources: { blood_diamond: 500 } });
  r.C.cfg.dailyMarketExchange = false;
  r.C.cfg.dailyMysteryShop = true;
  r.api.setMysteryProducts(['2:58']);
  let queries = 0;
  r.on('query_merchant', () => {
    queries++;
    if (queries === 1) return { reset_time: 100, buy_refresh_times: 0, ext_soul_chip_flag: true, order_list: [{ order_id: 9, merchant_type: 2, is_done: false, need_type1: 2, need_num1: 50, need_type2: 0, need_num2: 0, reward_info: [{ reward_type: 2, param1: 58, param2: 1 }] }] };
    // Second read changes reset_time to trigger quote-change note -> retry=true.
    return { reset_time: 200, buy_refresh_times: 0, ext_soul_chip_flag: true, order_list: [] };
  });
  async function runDailyWithAck(cmd, payload) {
    assert.equal(r.api.runCmd(cmd, payload), true);
    for (let i = 0; i < 80; i++) {
      await flush();
      const s = r.api.runCmd('daily_step', {});
      if (s.mysteryBudget && !s.mysteryBudget.acknowledged) {
        r.context.__MWA_MYSTERY_ACK(s.mysteryBudget.generation, s.mysteryBudget.token, s.mysteryBudget.operation, 'ok', 200);
      }
      if (s.done) return s;
      await r.clock.advance(150);
    }
    throw new Error('daily did not settle');
  }
  const first = await runDailyWithAck('start_daily', { scope: ['mystery_shop_enabled'] });
  const row = first.dailyReport.rows.find(x => x.key === 'mystery_shop_enabled');
  assert.ok(row && row.retry === true, 'mystery shop note must record retryable mystery_shop_enabled row');
  const beforeCalls = r.calls('query_merchant').length;
  const retryOut = await runDailyWithAck('start_daily_unfinished', { account: first.dailyReport.account, day: first.dailyReport.day, scope: ['mystery_shop_enabled'] });
  assert.ok(retryOut.done);
  assert.ok(r.calls('query_merchant').length > beforeCalls, 'retrying mystery_shop_enabled must re-run mystery shop');
});
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runTests(tests, 'Creator adapter');
