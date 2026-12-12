import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtime, nativeModules, plain, eq, defer, flush, runTests } from './test_creator_adapter.mjs';

export const cases = [];
const test = (name, fn) => cases.push({ name, fn });

// Confirmed instance state and a void-returning native controller. Changes only
// occur after the mock server ACK, never when a controller operation is queued.
function fixture(options = {}) {
  const r = runtime({ files: ['creator_background_guard.js', 'creator/00_core.js', 'creator/02_daily_tasks.js', 'creator/03_growth_tasks.js', 'creator/04_pvp_tools.js', 'creator/05_bridge.js'], resources: options.resources });
  const members = new Map(), formations = new Map(), weapons = new Map(), control = [], failures = [];
  for (let id = 1; id <= 34; id++) members.set(id, { instance_id: id, template_id: id === 1 ? 99000001 : 1000 + id, exp: 1000, level: 30, wakeup: 5, weapon_lv: 30, is_open_artifact: true, artifact_lv: 0, contract_lv: 2, force_lv: 35, ex_prop_type: 1, ex_prop_val: 5, ex_prop_type_temp: 0, ex_prop_val_temp: 0 });
  members.get(32).template_id = 1002; members.get(33).template_id = 1002;
  for (const f of [1, 2, 3, 4, 5, 10, 11, 12, 31, 32]) { formations.set(f, f === 1 ? Array.from({ length: 30 }, (_, i) => i + 1) : [1, f === 10 ? 34 : f === 11 ? 31 : f === 12 ? 33 : 30]); weapons.set(f, f === 1 ? 12 : 5); }
  const roster = { ready: true, capacity: 30, campCapacity: 100, currentFormation: 1,
    all: () => [...members.values()], get: id => members.get(id), order: f => (formations.get(f) || []).slice(), weapon: f => weapons.get(f) || 0,
    issue: f => new Set(formations.get(f)).size !== formations.get(f).length ? 'duplicate' : '', name: f => 'F' + f };
  Object.defineProperty(roster, 'count', { get: () => members.size }); r.player.roster = roster; r.port.roster = roster;
  Object.assign(r.controller, { order: roster.order });
  r.set('query_troop_info', {}); r.set('query_resource_list', {}); r.set('query_user_base_info', {});
  const stats = { calculate: () => ({ properties: { speed: 41, defense: 52, dodge: 63, authority: 74 }, power: 987654, propertyError: '', powerError: '' }), titleProperties: () => ({ properties: { speed: 4, defense: 5, dodge: 6, authority: 7 }, power: 321 }) };
  const catalog = { template: id => ({ ID: id, max_wakeup: 5, have_artifact: false, have_artifact_upgrade: false, can_upgrade_force: true }), name: id => 'Template ' + id };
  const rules = { formation: stats, maxLevel: () => 100, artifactRows: () => [], tables: new Map([['weapon_forge_extra', [{ extra_chance: 10 }]]]), contractInfo: () => ({}),
    quote(m, action, port, option) {
      const command = { level: 'alloc_mercenary_exp', wakeup: 'upgrade_mercenary_wakeup', forge: 'forge_mercenary_weapon', contract: 'sign_contract', force: 'upgrade_mercenary_force', property: 'change_mercenary_exproperty', artifact: m.is_open_artifact ? 'upgrade_mercenary_artifact' : 'open_mercenary_artifact' }[action];
      const body = { mercenary_id: m.instance_id };
      if (action === 'level') body.target_level = option;
      if (action === 'forge') body.extra_chance = option;
      if (action === 'property') body.is_replace = option === 1;
      if (action === 'artifact' && !m.is_open_artifact) body.open_type = option === 1 ? 'ticket' : 'normal';
      return { action, command, body, instance: m.instance_id, option, error: '', costs: [] };
    } };
  rules.destiny = { quote(port, action, weapon, formation) { return { action, weapon, formation, command: 'choose_destiny_weapon', body: { weapon_id: weapon, formation_id: formation }, error: '' }; } };
  const contextLoads = { catalog: 0, cultivation: 0, destiny: 0 };
  r.app.loadCatalog = async () => { contextLoads.catalog++; return catalog; };
  r.app.loadCultivation = async () => { contextLoads.cultivation++; return rules; };
  r.app.loadDestiny = async () => { contextLoads.destiny++; };
  r.contextLoads = contextLoads;
  r.app.researchRules = { track: (port, kind, branch) => ({ percent: kind * 10 + branch / 10 }) };
  // This access stub has no mutation or selection algorithm. Separate tests
  // check the adapter's protected-squad enforcement against hostile ACKs.
  r.modules.set('FormationAccess', { formationEditError: () => '', formationCandidateError: () => '' });
  r.modules.set('StoreRules', { StoreRules: class { findResource() { return null; } } });
  r.modules.set('MercenaryLibrary', { libraryPlan() { throw new Error('Unexpected recruitment'); } });
  function act(command, body, apply, outcomeKey, extra = {}) {
    assert.equal(r.controller.busy, false, 'native controller operations overlapped'); r.controller.busy = true;
    control.push({ command, body: plain(body) });
    const promise = r.session.gameplay(command, body).then(reply => {
      if (reply.result !== 'success' && reply.result !== 'forge_failure') throw new Error(command + ' bad ACK');
      for (const [key, value] of Object.entries(body)) if (reply[key] !== undefined) eq(reply[key], value, command + ' ACK ' + key);
      if (reply.result === 'success') apply?.();
      if (outcomeKey) r.controller[outcomeKey] = { sequence: (r.controller[outcomeKey]?.sequence || 0) + 1, result: reply.result, body: reply, ...extra };
    }).catch(error => { failures.push(String(error.message)); r.controller.message = String(error.message); r.controller.needsRefresh = true; }).finally(() => { r.controller.busy = false; });
    r.controller.lastPromise = promise; // diagnostic only; public methods return void
  }
  const commands = ['insert_formation', 'rest_mercenary', 'exchange_formation_pos', 'adjust_mercenary_position', 'change_formation', 'choose_destiny_weapon', 'alloc_mercenary_exp', 'upgrade_mercenary_wakeup', 'forge_mercenary_weapon', 'sign_contract', 'upgrade_mercenary_force', 'change_mercenary_exproperty', 'open_mercenary_artifact', 'upgrade_mercenary_artifact'];
  for (const command of commands) r.on(command, body => ({ result: 'success', ...body }));
  r.controller.insert = (f, id, position) => act('insert_formation', { formation_id: f, instance_id: id, position }, () => { const order = roster.order(f); order.splice(position - 1, 0, id); formations.set(f, order); });
  r.controller.replace = (f, from, to) => act('exchange_formation_pos', { formation_id: f, src_id: from, dest_id: to }, () => { formations.set(f, roster.order(f).map(id => id === from ? to : id)); });
  r.controller.rest = (f, id) => act('rest_mercenary', { formation_id: f, instance_id: id }, () => { const order = roster.order(f).filter(x => x !== id); assert.ok(order.length); formations.set(f, order); });
  r.controller.reorder = (f, ids) => act('adjust_mercenary_position', { formation_id: f, mercenary_id_list: ids, recommend_flag: false }, () => { eq(roster.order(f).sort((a, b) => a - b), [...ids].sort((a, b) => a - b), 'reorder must not change membership'); formations.set(f, [...ids]); });
  r.controller.switchFormation = f => act('change_formation', { formation_id: f }, () => { roster.currentFormation = f; });
  r.controller.destiny = plan => act(plan.command, plan.body, () => { weapons.set(plan.formation, plan.weapon); }, 'destinyOutcome', { action: plan.action, weapon: plan.weapon, formation: plan.formation });
  r.controller.cultivate = plan => act(plan.command, plan.body, () => {
    const m = members.get(plan.instance); switch (plan.action) {
      case 'level': m.level = plan.option; break; case 'wakeup': m.wakeup++; m.level = 30; break;
      case 'forge': m.weapon_lv++; break; case 'contract': m.contract_lv++; break; case 'force': m.force_lv++; break;
      case 'property': if (plan.option === 1) { m.ex_prop_type = m.ex_prop_type_temp; m.ex_prop_val = m.ex_prop_val_temp; } else { m.ex_prop_type_temp = 2; m.ex_prop_val_temp = 5; } break;
      case 'artifact': if (!m.is_open_artifact) m.is_open_artifact = true; else m.artifact_lv++; break;
    }
  }, 'cultivationOutcome', { instance: plan.instance, action: plan.action });
  r.set('query_social_info', { friends: [{ user_id: 'friend-1', name: 'Friend', last_online: 0, leader_mercenary: 1002 }], invitations: [], daily_friend_gift: [], send_gift_times: [] });
  r.rules = rules; r.roster = roster; r.members = members; r.formations = formations; r.weapons = weapons; r.control = control; r.failures = failures;
  r.protected = () => plain([...formations].filter(([id]) => id !== 1).map(([id, ids]) => [id, ids, weapons.get(id), ids.filter(x => x !== 1).map(x => members.get(x))]));
  return r;
}

async function job(r, kind, payload, expectedOK = true) {
  const started = r.api.runCmd('pvp_' + kind + '_start', payload); assert.equal(started.ok, true, JSON.stringify(started));
  let result; await r.until(() => { result = r.api.runCmd('pvp_' + kind + '_status'); return result.done; }, kind + ' timed out', 400);
  assert.equal(result.ok, expectedOK, result.err || JSON.stringify(result));
  assert.deepEqual(r.failures, []); return result;
}
function runes(r, items, slots = [], other = []) {
  const info = { result: 'success', loadout_index: 1, cur_draw_platform_id: 1, rune_bag_level: 0, rune_temporary_list: [], rune_exchange_info: [{ quality: 5, cost: 0 }],
    rune_loadouts: [{ index: 1, slots: slots.length ? [...slots] : [0, 0, 0, 0, 0] }, { index: 2, slots: other.length ? [...other] : [0, 0, 0, 0, 0] }, { index: 3, slots: [0, 0, 0, 0, 0] }],
    rune_list: items.map(x => ({ exp: x.level === 20 ? 1900 : 0, locked: false, create_time: 1, ...x })) };
  function synchronize() { info.rune_list.forEach(x => { x.equip_pos = info.rune_loadouts[0].slots.indexOf(x.rune_id) + 1; x.equipped_loadouts = info.rune_loadouts.filter(page => page.slots.includes(x.rune_id)).map(page => page.index); }); r.set('query_rune_loadouts', info); }
  synchronize();
  r.tables.set('rune', [...new Set(items.map(x => x.template_id))].map(ID => ({ ID, type: 2, quality: 5, level_limit: 20 })));
  r.tables.set('rune_bag_buy', [{ ID: 0, capacity: 100, cost_num: 0 }]);
  r.on('equip_rune', body => {
    const page = info.rune_loadouts[0].slots, old = page.indexOf(body.rune_id); if (old >= 0) page[old] = 0;
    page[body.equip_pos - 1] = body.rune_id; synchronize(); return { result: 'success', ...body };
  });
  r.on('rune_exchange', body => { const a = info.rune_list.find(x => x.rune_id === body.rune_id), b = info.rune_list.find(x => x.rune_id === body.rune_id2); [a.level, b.level] = [b.level, a.level]; [a.exp, b.exp] = [b.exp, a.exp]; synchronize(); return { result: 'success', ...body }; });
  return { info, synchronize };
}
function formationTalentReply(r, request, overrides = {}) {
  const memberIdsSorted = r.roster.order(request.formationId).slice().sort((a, b) => a - b);
  const total = memberIdsSorted.length;
  return {
    request_id: request.request_id, formationId: request.formationId, result: 0, reason: 'success', operationId: '',
    memberRevision: 50, buildRevision: 45, memberIdsSorted,
    pool: { crit: 0, guard: 0, heal: total, universal: 0, total },
    rulesVersion: nativeModules().get('BattleV2TalentCatalog').BATTLE_V2_TALENT_RULESET,
    ranks: total ? { vital_guard: 1 } : {}, ...overrides
  };
}

// V1 fixture is parsed by the actual Creator BattlePayload module, including
// four weapon/star integers. It is not accepted merely because is_winner exists.
const property = '100:100#100:0#0:0#1:2:3:4;1:2:3:4;1:2:3:4;1:2:3:4;|66,20|66,20&1&0&1&0$0$0~0~0^0,0,0,0,0,0,0,0,0,0,0,0^0,0,0,0,0,0,0,0,0,0,0,0';
function validBattle(winner = true) { return { result: 'success', user_id: 'friend-1', is_winner: winner, leader_name: 'Friend', template_id_list: [1002], battle_property: property, battle_record: [1, 0, 0, 0, 0] }; }

test('real native battle parser accepts the golden fixture and rejects malformed report', () => {
  const parser = nativeModules().get('BattlePayload'); assert.ok(parser.parseBattlePayload(validBattle(), 'win'));
  assert.throws(() => parser.parseBattlePayload({ ...validBattle(), battle_version: 2, battle_report: '{}' }, 'win'));
});
test('deployment matches duplicate templates to distinct instances and protects all other squads', async () => {
  const r = fixture(), saved = r.protected();
  const result = await job(r, 'deploy', { fid: 1, slots: [{ id: 99000001 }, { id: 1002 }, { id: 1002 }], weapon_id: 7, full_auto: false });
  eq(r.roster.order(1), [1, 2, 32]); eq(r.protected(), saved); assert.equal(r.roster.weapon(1), 7);
  eq(result.result.base_stats, { speed: 41, defense: 52, dodge: 63, authority: 74 }); assert.equal(r.maxInFlight, 1);
  assert.ok(!r.control.some(x => x.command === 'alloc_mercenary_exp'));
  eq(r.control.find(x => x.command === 'adjust_mercenary_position').body, { formation_id: 1, mercenary_id_list: [1, 2, 32], recommend_flag: false });
});
test('deployment rejects invalid target squad and over-capacity payload without writes', async () => {
  for (const payload of [{ fid: 10, slots: [{ id: 99000001 }] }, { fid: 1, slots: Array.from({ length: 31 }, () => ({ id: 1002 })) }]) {
    const r = fixture(); await job(r, 'deploy', payload, false); assert.equal(r.control.length, 0);
  }
});
test('deployment never trains an instance shared with a protected mine formation', async () => {
  const r = fixture(); r.members.get(34).level = 1;
  const saved = r.protected(); await job(r, 'deploy', { fid: 1, slots: [{ id: 99000001 }, { id: 1034 }], full_auto: true }, false);
  eq(r.protected(), saved); assert.ok(!r.control.some(x => x.body.mercenary_id === 34));
});
test('deploy cleanup keeps owner locked until unresolved controller ACK settles', async () => {
  const r = fixture(), pending = defer(); r.on('adjust_mercenary_position', () => pending.promise);
  r.api.runCmd('pvp_deploy_start', { fid: 1, slots: [{ id: 99000001 }, { id: 1002 }], full_auto: false });
  await r.until(() => r.calls('adjust_mercenary_position').length === 1);
  const stop = r.api.runCmd('pvp_deploy_cleanup'); assert.equal(stop.stopped, true); assert.equal(r.C.pvpTaskActive, true);
  assert.equal(r.api.runCmd('pvp_runes_start', { runes: [1, 2, 3, 4, 5] }).ok, false);
  pending.resolve({ result: 'success' }); await r.until(() => r.api.runCmd('pvp_deploy_status').done); assert.equal(r.C.pvpTaskActive, false);
});
test('lossless rune setup preserves qualified equipped copies and equips five distinct slots', async () => {
  const r = fixture(); const items = Array.from({ length: 5 }, (_, i) => ({ rune_id: 101 + i, template_id: 66 + i, level: 20 }));
  const state = runes(r, items, [101, 0, 0, 0, 0]);
  await job(r, 'runes', { runes: items.map(x => [x.template_id, 20]) });
  eq(state.info.rune_loadouts[0].slots, [101, 102, 103, 104, 105]); assert.equal(r.calls('upgrade_rune').length, 0); assert.equal(r.calls('rune_exchange').length, 0);
  eq(r.calls('equip_rune').map(x => x.body.equip_pos), [2, 3, 4, 5]);
});
test('lossless rune setup swaps only an unprotected equal-quality level20 donor', async () => {
  const r = fixture(); const items = [{ rune_id: 101, template_id: 66, level: 1 }, { rune_id: 109, template_id: 80, level: 20 }, ...[67, 68, 69, 70].map((id, i) => ({ rune_id: 102 + i, template_id: id, level: 20 }))];
  const state = runes(r, items); const before = plain(state.info.rune_list);
  await job(r, 'runes', { runes: [66, 67, 68, 69, 70] });
  eq(r.calls('rune_exchange')[0].body, { rune_id: 101, rune_id2: 109 }); assert.equal(r.calls('upgrade_rune').length, 0);
  assert.equal(state.info.rune_list.reduce((sum, x) => sum + x.exp, 0), before.reduce((sum, x) => sum + x.exp, 0));
});
test('lossless rune setup refuses a locked or other-page donor without consuming it', async () => {
  for (const locked of [true, false]) {
    const r = fixture(); const items = [{ rune_id: 101, template_id: 66, level: 1 }, { rune_id: 109, template_id: 80, level: 20, locked }, ...[67, 68, 69, 70].map((id, i) => ({ rune_id: 102 + i, template_id: id, level: 20 }))];
    const state = runes(r, items, [], locked ? [] : [109, 0, 0, 0, 0]), saved = plain(state.info);
    await job(r, 'runes', { runes: [66, 67, 68, 69, 70] }, false); eq(state.info, saved); assert.equal(r.calls('rune_exchange').length, 0); assert.equal(r.calls('upgrade_rune').length, 0);
  }
});
test('rune setup rejects malformed successful ACK before further mutations', async () => {
  const r = fixture(); runes(r, [66, 67, 68, 69, 70].map((template_id, i) => ({ rune_id: 101 + i, template_id, level: 20 })));
  r.on('equip_rune', body => ({ result: 'success', rune_id: body.rune_id + 100, equip_pos: body.equip_pos }));
  await job(r, 'runes', { runes: [66, 67, 68, 69, 70] }, false); assert.equal(r.calls('equip_rune').length, 1);
});
test('friends bridge is synchronously serializable and performs read-only refresh', async () => {
  const r = fixture(), value = r.api.runCmd('pvp_friends'); eq(value, [{ uid: 'friend-1', name: 'Friend' }]); await flush();
  assert.equal(r.calls('query_social_info').length, 1); eq(r.api.runCmd('pvp_friends'), value);
});
test('friend battles are strictly single-in-flight across delayed ACKs', async () => {
  const r = fixture(), pending = defer(); let n = 0;
  r.on('challenge_friend', () => ++n === 1 ? pending.promise : validBattle(false));
  assert.equal(r.api.runCmd('pvp_battle_start', { uid: 'friend-1', count: 3 }).ok, true);
  await r.until(() => r.calls('challenge_friend').length === 1); await r.clock.advance(15000);
  assert.equal(r.calls('challenge_friend').length, 1); assert.equal(r.api.runCmd('pvp_battle_status').in_flight, 1);
  pending.resolve(validBattle(true)); await r.until(() => r.api.runCmd('pvp_battle_status').done);
  const status = r.api.runCmd('pvp_battle_status'); assert.equal(status.ok, true, status.err); assert.equal(status.wins, 1); assert.equal(status.losses, 2); assert.equal(r.maxInFlight, 1);
});
test('battle stop neither resends unresolved challenge nor unlocks another PvP job early', async () => {
  const r = fixture(), pending = defer(); r.on('challenge_friend', () => pending.promise);
  r.api.runCmd('pvp_battle_start', { uid: 'friend-1', count: 5 }); await r.until(() => r.calls('challenge_friend').length === 1);
  r.api.runCmd('pvp_battle_stop'); await r.clock.advance(20000); assert.equal(r.calls('challenge_friend').length, 1); assert.equal(r.C.pvpTaskActive, true);
  const rejected = r.api.runCmd('start_merc_gear'); assert.ok(rejected === false || rejected.ok === false); pending.resolve(validBattle());
  await r.until(() => r.api.runCmd('pvp_battle_status').done); assert.equal(r.C.pvpTaskActive, false); assert.equal(r.api.runCmd('pvp_battle_status').wins, 0);
});
test('cancelled challenge with a resolved ACK quarantines the result and blocks retry', async () => {
  const r = fixture(), pending = defer(), id = 'cancelled-battle-1';
  r.on('challenge_friend', () => pending.promise);
  assert.equal(r.api.runCmd('pvp_battle_start', { request_id: id, uid: 'friend-1', count: 5 }).ok, true);
  await r.until(() => r.calls('challenge_friend').length === 1);
  r.api.runCmd('pvp_battle_stop', { request_id: id });
  pending.resolve(validBattle(true));
  await r.until(() => r.api.runCmd('pvp_battle_status', { request_id: id }).done);
  assert.equal(r.api.runCmd('pvp_battle_status', { request_id: id }).wins, 0);
  assert.equal(r.C.pvpNeedsReload(), true);
  const retry = r.api.runCmd('pvp_battle_start', { request_id: 'cancelled-battle-2', uid: 'friend-1', count: 1 });
  assert.equal(retry.ok, false); assert.match(retry.err, /重新加载/);
  assert.equal(r.calls('challenge_friend').length, 1);
});
test('cancelling a battle before sending the challenge leaves it safe to restart', async () => {
  const r = fixture(), pending = defer();
  r.on('query_social_info', () => pending.promise);
  assert.equal(r.api.runCmd('pvp_battle_start', { uid: 'friend-1', count: 1 }).ok, true);
  await r.until(() => r.calls('query_social_info').length === 1);
  r.api.runCmd('pvp_battle_stop');
  pending.resolve({ result: 'success', friends: [{ user_id: 'friend-1' }] });
  await r.until(() => r.api.runCmd('pvp_battle_status').done);
  assert.equal(r.calls('challenge_friend').length, 0);
  r.on('challenge_friend', validBattle());
  const restarted = await job(r, 'battle', { uid: 'friend-1', count: 1 });
  assert.equal(restarted.wins, 1);
});
test('battle rejects numeric winner, mismatched friend UID and malformed V2 without counting losses', async () => {
  for (const response of [{ ...validBattle(), is_winner: 1 }, { ...validBattle(), user_id: 'wrong-friend' }, { ...validBattle(), battle_version: 2, battle_report: '{}' }]) {
    const r = fixture(); r.on('challenge_friend', response); const status = await job(r, 'battle', { uid: 'friend-1', count: 2 }, false);
    assert.equal(status.total, 0); assert.equal(r.calls('challenge_friend').length, 1);
  }
});
test('battle rejects a nonfriend/self target before challenge dispatch', async () => {
  for (const uid of ['not-friend', 'character-7']) { const r = fixture(); await job(r, 'battle', { uid }, false); assert.equal(r.calls('challenge_friend').length, 0); }
});
test('battle result preserves the first complete validated original reply', async () => {
  const r = fixture(), first = validBattle(true), second = { ...validBattle(false), leader_name: 'Changed' };
  let n = 0; r.on('challenge_friend', () => (++n === 1 ? first : second));
  const result = await job(r, 'battle', { uid: 'friend-1', count: 2 });
  eq(result.result.sample, first); eq(result.sample, first);
});
test('gear scope covers owned mercenaries and never treats leader template as an instance', async () => {
  const r = fixture(); r.members.get(32).weapon_lv = 29;
  assert.equal(r.api.runCmd('start_merc_gear'), true); await r.until(() => r.api.runCmd('merc_step').done);
  const s = r.api.runCmd('merc_step'); assert.equal(s.ok, true, s.err); eq(r.calls('forge_mercenary_weapon').map(x => x.body), [{ mercenary_id: 32, extra_chance: 10 }]);
  assert.equal(r.calls('query_troop_info').length, 2, 'refresh the visible troop after the target completes');
  assert.equal(s.result.forge, 1);
});
test('gear reports level milestones and refreshes once after completing each target', async () => {
  const r = fixture(); r.formations.set(1, [1, 32]); r.members.get(32).weapon_lv = 0;
  assert.equal(r.api.runCmd('start_merc_gear'), true);
  const phases = new Set(); let state;
  for (let i = 0; i < 5000 && !(state && state.done); i++) {
    await flush(); state = r.api.runCmd('merc_step');
    if (state.phase) phases.add(state.phase);
    if (!state.done) await r.clock.advance(25);
  }
  assert.ok(state && state.done, 'gear job should settle');
  assert.equal(state.ok, true, state.err);
  assert.ok([...phases].some(phase => /forge 5\/30/.test(phase)), [...phases].join('\n'));
  assert.ok([...phases].some(phase => /forge 25\/30/.test(phase)), [...phases].join('\n'));
  assert.equal(r.members.get(32).weapon_lv, 30);
  assert.equal(r.calls('query_troop_info').length, 2, 'one initial read plus one post-mercenary refresh');
  assert.equal(state.result.forge, 30);
});
test('mercenary jobs reuse matching static rules and reload them when definitions change', async () => {
  const r = fixture(); r.session.published = { revision: 1 };
  r.members.get(32).weapon_lv = 29;
  assert.equal(r.api.runCmd('start_merc_gear'), true);
  await r.until(() => r.api.runCmd('merc_step').done);
  eq(r.contextLoads, { catalog: 1, cultivation: 1, destiny: 1 });

  r.members.get(2).contract_lv = 1;
  assert.equal(r.api.runCmd('start_merc_contract'), true);
  await r.until(() => r.api.runCmd('merc_step').done);
  eq(r.contextLoads, { catalog: 1, cultivation: 1, destiny: 1 });
  assert.equal(r.calls('query_troop_info').length, 3, 'refresh for each job and once after a changed gear target');

  r.session.published.revision = 2;
  r.members.get(3).contract_lv = 1;
  assert.equal(r.api.runCmd('start_merc_contract'), true);
  await r.until(() => r.api.runCmd('merc_step').done);
  eq(r.contextLoads, { catalog: 2, cultivation: 2, destiny: 2 });
});
test('grow finishes levels then contracts only current-formation nonleaders', async () => {
  const r = fixture(); r.members.get(32).level = 99; r.members.get(2).contract_lv = 1; r.members.get(32).contract_lv = 1;
  assert.equal(r.api.runCmd('start_merc_grow'), true); await r.until(() => r.api.runCmd('merc_step').done, 'grow completion', 400);
  const s = r.api.runCmd('merc_step'); assert.equal(s.ok, true, s.err); assert.equal(r.members.get(32).level, 100); assert.equal(r.members.get(32).contract_lv, 1); assert.equal(r.members.get(2).contract_lv, 2);
  assert.ok(r.calls('alloc_mercenary_exp').every(x => x.body.mercenary_id !== 1));
});
test('contract targets current formation and wash accepts matching temporary property', async () => {
  const r = fixture(); r.members.get(2).contract_lv = 1;
  assert.equal(r.api.runCmd('start_merc_contract'), true); await r.until(() => r.api.runCmd('merc_step').done); assert.equal(r.api.runCmd('merc_step').ok, true);
  r.members.get(2).ex_prop_type = 1; r.members.get(2).ex_prop_type_temp = 2; r.members.get(2).ex_prop_val_temp = 6;
  // Isolate two members so the wash test checks only the intended acceptance.
  r.formations.set(1, [1, 2]); assert.equal(r.api.runCmd('start_merc_wash', { wash: 'defense', target: 5 }), true);
  await r.until(() => r.api.runCmd('merc_step').done); assert.equal(r.api.runCmd('merc_step').ok, true);
  eq(r.calls('change_mercenary_exproperty').map(x => x.body), [{ mercenary_id: 2, is_replace: true }]);
});
test('complete pvp_snapshot matches simulator schema with base stats and percentage research', async () => {
  const r = fixture(); runes(r, [66, 67, 68, 69, 70].map((template_id, i) => ({ rune_id: 101 + i, template_id, level: 20 })), [101, 102, 103, 104, 105]);
  // Read-only prewarm loads the same rule context as production, without routing
  // through a fake export or setting private adapter cache variables.
  for (const name of ['query_destiny_weapon', 'query_weapon_star_info', 'query_title', 'query_cultivation_info']) r.set(name, {});
  r.C.tickOnce(); await r.until(() => !r.C.pvpTaskActive);
  const snapshot = r.api.runCmd('pvp_snapshot', { fid: 1 });
  assert.equal(snapshot.incomplete, undefined, JSON.stringify(snapshot));
  eq(Object.keys(snapshot).sort(), ['capabilities', 'cultivation', 'cur_fid', 'name', 'runes', 'slots', 'stats_override', 'title_bonus', 'weapon', 'weapon_id']);
  eq(snapshot.capabilities, { deploy_dry_run: true, deploy_reuse_options: true, job_request_id: true, formation_talents: true }); assert.equal(snapshot.cur_fid, 1);
  assert.equal(snapshot.weapon, snapshot.weapon_id); assert.equal(snapshot.slots.length, 30); assert.equal(snapshot.slots[0].id, 99000001); assert.equal(snapshot.slots[0].wash, '');
  eq(snapshot.runes, [[66, 20], [67, 20], [68, 20], [69, 20], [70, 20]]);
  eq(snapshot.cultivation[0], [10.1, 10.2]); eq(snapshot.stats_override, { speed: 41, defense: 52, dodge: 63, authority: 74, max_bp: 987654 }); eq(snapshot.title_bonus, { speed: 4, defense: 5, dodge: 6, authority: 7, bp: 321 });
});
test('formation talents use the native wire validator, bind the read to one formation and never save', async () => {
  const r = fixture(), requestIds = [];
  r.on('query_formation_talents', body => {
    requestIds.push(body.request_id);
    eq(Object.keys(body).sort(), ['formationId', 'request_id']);
    return formationTalentReply(r, body);
  });
  const id = 'talent-read-1';
  const accepted = r.api.runCmd('pvp_talents_start', { request_id: id, formationId: 1 });
  assert.equal(accepted.ok, true); assert.equal(accepted.request_id, id);
  let state; await r.until(() => { state = r.api.runCmd('pvp_talents_status', { request_id: id }); return state.done; });
  assert.equal(state.ok, true, state.err); assert.equal(state.request_id, id);
  assert.equal(requestIds.length, 1); assert.ok(Number.isSafeInteger(requestIds[0]) && requestIds[0] > 0);
  eq(r.calls('query_formation_talents')[0].body, { formationId: 1, request_id: requestIds[0] });
  eq(state.result.pool, { crit: 0, guard: 0, heal: 30, universal: 0, total: 30 });
  eq(state.result.ranks, { vital_guard: 1 }); assert.equal(state.result.nodes[0].name, '生机护体');
  assert.equal(state.result.used, 1); assert.equal(state.result.remaining.heal, 29);
  assert.equal(r.calls('save_formation_talents').length, 0);
  assert.equal(r.api.runCmd('pvp_talents_cleanup', { request_id: id }).matched, true);
  assert.equal(r.api.runCmd('pvp_talents_status', { request_id: 'another-job' }).matched, false);
});
test('formation talent query supports native extended formation IDs', async () => {
  const r = fixture(); r.on('query_formation_talents', body => formationTalentReply(r, body));
  const value = await job(r, 'talents', { formationId: 10 });
  assert.equal(value.result.formationId, 10); eq(value.result.memberIdsSorted, [1, 34]);
  assert.equal(value.result.pool.total, 2);
});
test('formation talent query rejects stale membership, wrong response identity and changed rules', async () => {
  const cases = [
    r => ({ memberIdsSorted: [1, 2, 3] }),
    r => ({ formationId: 2 }),
    r => ({ rulesVersion: 'old-rules' })
  ];
  for (const make of cases) {
    const r = fixture(); r.on('query_formation_talents', body => formationTalentReply(r, body, make(r)));
    const result = await job(r, 'talents', { formationId: 1 }, false);
    assert.match(result.err, /天赋|formation|规则|阵容/i);
    assert.equal(r.calls('query_formation_talents').length, 1);
    assert.equal(r.calls('save_formation_talents').length, 0);
  }
});
test('extended snapshot includes complete protected formations and current-formation rune bag', async () => {
  const r = fixture(); r.formations.set(2, Array.from({ length: 30 }, (_, i) => i + 1));
  runes(r, [66, 67, 68, 69, 70].map((template_id, i) => ({ rune_id: 101 + i, template_id, level: 20 })), [101, 102, 103, 104, 105]);
  for (const name of ['query_destiny_weapon', 'query_weapon_star_info', 'query_title', 'query_cultivation_info']) r.set(name, {});
  r.C.tickOnce(); await r.until(() => !r.C.pvpTaskActive);
  r.rules.formation.calculate = (port, fid) => ({ properties: { speed: fid === 1 ? 41 : 99, defense: 52, dodge: 63, authority: 74 }, power: 987654, propertyError: '', powerError: '' });
  const snap = r.api.runCmd('pvp_snapshot', { fid: 2, include_bag: true, include_protected: true });
  assert.equal(snap.ok, undefined, JSON.stringify(snap));
  assert.equal(snap.stats_override.speed, 99);
  assert.equal(snap.incomplete, undefined, JSON.stringify(snap));
  assert.equal(snap.bag.cur_fid, 1); eq(snap.bag.cur_stats, { speed: 41, defense: 52, dodge: 63, authority: 74 });
  assert.equal(snap.bag.bag_used, 5); assert.equal(snap.bag.bag_cap, 100); assert.equal(snap.bag.lv20_total, 5);
  eq(snap.bag.counts, { '66': 1, '67': 1, '68': 1, '69': 1, '70': 1 }); eq(snap.bag.equipped, [66,67,68,69,70].map((tid) => ({ tid, lv: 20 })));
  for (const f of [1,2,3,4,5,10,11,12,31,32]) assert.ok(snap.protected_formations['f'+f], 'missing F'+f);
  assert.equal(snap.protected_formations.f12.rows[0][0], 1);
});
test('extended snapshot refuses an incomplete protected formation set', async () => {
  const r = fixture(); for (const name of ['query_destiny_weapon','query_weapon_star_info','query_title','query_cultivation_info']) r.set(name, {});
  r.C.tickOnce(); await r.until(() => !r.C.pvpTaskActive); r.roster.order = f => f === 12 ? undefined : (r.formations.get(f) || []).slice();
  const snap = r.api.runCmd('pvp_snapshot', { include_protected: true }); assert.equal(snap.ok, false); assert.match(snap.err, /F12/);
});
test('dry-run is query-only and honors ready reuse and reuse options', async () => {
  const r = fixture(), before = r.protected();
  const result = await job(r, 'deploy', { fid: 2, dry_run: true, full_auto: false, setup_runes: false,
    slots: [{ id: 99000001 }, { id: 1002 }], reuse: true, reuse_idle: false });
  eq(result.result.plan.map(row => [row.tier, row.inst]), [[1,1],[1,2]]);
  assert.equal(result.result.read_only, true); assert.equal(result.result.stats.reused_tier1, 2);
  assert.equal(r.control.length, 0); assert.deepEqual(r.protected(), before);
  assert.ok(r.calls('query_troop_info').length); assert.equal(r.calls('challenge_friend').length, 0);
});
test('request_id binds all pvp job reads and cleanup and rejects replay', async () => {
  const r = fixture(), id = 'test-request-1';
  const accepted = r.api.runCmd('pvp_deploy_start', { request_id: id, fid: 1, slots: [{ id: 99000001 }, { id: 1002 }], full_auto: false });
  assert.equal(accepted.request_id, id); assert.equal(accepted.ok, true);
  const duplicate = r.api.runCmd('pvp_deploy_start', { request_id: id, fid: 1, slots: [{ id: 99000001 }], full_auto: false });
  assert.equal(duplicate.request_id, id, JSON.stringify(duplicate)); assert.equal(r.calls('query_troop_info').length, 0);
  const wrong = r.api.runCmd('pvp_deploy_cleanup', { request_id: 'old-request' }); assert.equal(wrong.matched, false);
  assert.equal(r.api.runCmd('pvp_deploy_status', { request_id: 'old-request' }).matched, false);
  assert.equal(r.api.runCmd('pvp_deploy_cleanup', { request_id: id }).request_id, id);
  await r.until(() => r.api.runCmd('pvp_deploy_status', { request_id: id }).done);
  const replay = r.api.runCmd('pvp_deploy_start', { request_id: id, fid: 1, slots: [{ id: 99000001 }], full_auto: false });
  assert.equal(replay.ok, false); assert.equal(replay.matched, false);
  const nextId = 'next-request-2';
  assert.equal(r.api.runCmd('pvp_deploy_start', { request_id: nextId, fid: 1, slots: [{ id: 99000001 }], full_auto: false }).request_id, nextId);
  const oldCleanup = r.api.runCmd('pvp_deploy_cleanup', { request_id: id }); assert.equal(oldCleanup.matched, false);
  await r.until(() => r.api.runCmd('pvp_deploy_status', { request_id: nextId }).done);
  assert.equal(r.api.runCmd('pvp_deploy_status', { request_id: nextId }).stopped, false);
});
test('request_id binding covers runes, battle and mercenary start/step/cleanup', async () => {
  const r = fixture(), runeItems = [66,67,68,69,70].map((template_id, i) => ({ rune_id: 201 + i, template_id, level: 20 }));
  runes(r, runeItems);
  const runeId = 'runes-job-1', acceptedRune = r.api.runCmd('pvp_runes_start', { request_id: runeId, runes: [66,67,68,69,70] });
  assert.equal(acceptedRune.request_id, runeId); assert.equal(r.api.runCmd('pvp_runes_cleanup', { request_id: 'wrong' }).matched, false);
  await r.until(() => r.api.runCmd('pvp_runes_status', { request_id: runeId }).done);
  assert.equal(r.api.runCmd('pvp_runes_status', { request_id: runeId }).ok, true);
  const battleId = 'battle-job-1'; r.on('challenge_friend', validBattle(true));
  assert.equal(r.api.runCmd('pvp_battle_start', { request_id: battleId, user_id: 'friend-1', count: 1 }).request_id, battleId);
  await r.until(() => r.api.runCmd('pvp_battle_status', { request_id: battleId }).done);
  assert.equal(r.api.runCmd('pvp_battle_status', { request_id: 'wrong' }).matched, false);
  const mercId = 'merc-job-1';
  assert.equal(r.api.runCmd('start_merc_gear', { request_id: mercId }).request_id, mercId);
  await r.until(() => r.api.runCmd('merc_step', { request_id: mercId }).done);
  assert.equal(r.api.runCmd('merc_step', { request_id: 'wrong' }).matched, false);
  assert.equal(r.api.runCmd('merc_cleanup', { request_id: 'wrong' }).matched, false);
  assert.equal(r.api.runCmd('merc_cleanup', { request_id: mercId }).request_id, mercId);
});
test('friend troop UID query is asynchronous, validated and never challenges', async () => {
  const r = fixture(), uid = 'friend-1', troop = { result: 'success', user_id: uid, template_id_list: [99000001,1002], battle_point: 1234,
    speed: 1, defense: 2, dodge: 3, authority: 4 };
  r.on('query_friend_troop', body => { eq(body, { user_id: uid, reason: 0 }); return troop; });
  eq(r.api.runCmd('pvp_friends', { user_id: uid }), { pending: true });
  let value; await r.until(() => { value = r.api.runCmd('pvp_friends', { user_id: uid }); return !!value.troop || value.ok === false; });
  eq(value, { troop }); assert.equal(r.calls('challenge_friend').length, 0); assert.equal(r.calls('query_friend_troop').length, 1);
});
test('friend troop query rejects malformed identity or stat payload', async () => {
  const r = fixture(); r.on('query_friend_troop', () => ({ result: 'success', user_id: 'wrong', template_id_list: [1002], battle_point: 1, speed: 1, defense: 1, dodge: 1, authority: 1 }));
  r.api.runCmd('pvp_friends', { user_id: 'friend-1' }); let value;
  await r.until(() => { value = r.api.runCmd('pvp_friends', { user_id: 'friend-1' }); return value.ok === false; });
  assert.match(value.err, /好友|阵容|回包/); assert.equal(r.calls('challenge_friend').length, 0);
});
test('snapshot flags incomplete teams and pending writes instead of inventing fillers', () => {
  const r = fixture(); r.formations.set(1, [1, 2]); const result = r.api.runCmd('pvp_snapshot'); assert.ok(result.incomplete.length); assert.equal(result.slots.length, 2);
  r.controller.busy = true; assert.ok(r.api.runCmd('pvp_snapshot').incomplete.some(x => /写入/.test(x)));
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runTests(cases, 'Creator PvP');
