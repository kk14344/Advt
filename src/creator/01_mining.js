(function () {
  'use strict';
  var C = window.__MWA_CREATOR = window.__MWA_CREATOR || {};
  var MINING_ACTION_INTERVAL_MS = 30;
  var TREASURE_HUNT_MIN_ROUTE_REMAIN_SEC = 60;
  if (C.miningRuntime) return;
  var M = C.miningRuntime = {
    state: 'idle', pending: false, next: 0, snapshot: null, tiles: new Map(), generation: 0,
    stats: { dig: 0, golem: 0, boss: 0, win: 0, lose: 0, chest: 0, mine: 0 },
    picks: 0, strength: 0, bp: 0, session: Date.now() % 2147483646 + 1, failed: new Map(), resources: {}, spent: {},
    status: '已暂停', detail: '', route: null, wait: null, followPosition: ''
  };
  var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  var FOG_OFFS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
  function resetExploreState() { M.exploreTip = null; M.exploreDir = 1; M.exploreVec = null; M.exploreRow = null; M.shallowReqAt = 0; M.exploreReqAt = 0; M.golemStallAt = 0; }
  function key(p) { return p.x + ':' + p.y; }
  function pos(p) { return p && Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= -2147483648 && p.x <= 2147483647 && p.y >= -2147483648 && p.y <= 2147483647; }
  function seconds() { var s = C.getSession(); return s && s.now ? s.now() : Date.now() / 1000; }
  function nowMs() { return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now(); }
  function setStatus(text, detail) { M.status = text; M.detail = detail || ''; }
  function followMiningCamera() {
    if (!C.cfg.followMiningCamera) { M.followPosition = ''; return; }
    var s = M.snapshot;
    if (!s || !pos(s.cur_position)) return;
    var views = C.findComponents ? C.findComponents('MiningView') : [];
    for (var i = 0; i < views.length; i++) {
      var view = views[i];
      if (!view || typeof view.centerOn !== 'function' || view.playing || view.cover || view.leaving) continue;
      if (view.entered === false && view.mapMode === false) continue;
      var camera = view.camera;
      var drifted = !!camera && (Math.abs(Number(camera.x) - s.cur_position.x) > 1 || Math.abs(Number(camera.y) - s.cur_position.y) > 1);
      if (key(s.cur_position) === M.followPosition && !drifted) continue;
      try { view.centerOn({ x: s.cur_position.x, y: s.cur_position.y }); M.followPosition = key(s.cur_position); } catch (e) { C.log('镜头跟随失败：' + String(e && e.message || e)); }
      break;
    }
  }
  function table(name) { return C.getTable(name).rows; }
  function block(kind) { return M.world && M.world.block ? M.world.block(kind) : table('mining_dig_info').find(function (r) { return Number(r.ID) === Number(kind); }); }
  function kind(p) { var stream = M.world && M.world.stream || M.stream; if (stream) return stream.get(p.x, p.y); var t = M.tiles.get(key(p)); return t && t.kind; }
  function neighbors(p) { return dirs.map(function (d) { return { x: p.x + d[0], y: p.y + d[1] }; }).filter(pos); }
  function connected(p) {
    if (M.reachable && typeof M.reachable.hasXY === 'function') {
      return (kind({ x: p.x + 1, y: p.y }) === 1 && M.reachable.hasXY(p.x + 1, p.y))
        || (kind({ x: p.x - 1, y: p.y }) === 1 && M.reachable.hasXY(p.x - 1, p.y))
        || (kind({ x: p.x, y: p.y + 1 }) === 1 && M.reachable.hasXY(p.x, p.y + 1))
        || (kind({ x: p.x, y: p.y - 1 }) === 1 && M.reachable.hasXY(p.x, p.y - 1));
    }
    return neighbors(p).some(function (n) { return kind(n) === 1 && (!M.reachable || M.reachable.has(key(n))); });
  }
  function markReachable(x, y) {
    if (!M.reachable) return;
    if (typeof M.reachable.addXY === 'function') M.reachable.addXY(x, y);
    else if (typeof M.reachable.add === 'function') M.reachable.add(x + ':' + y);
  }
  function tntStock() { return Math.max(0, C.resource('tnt') - Math.max(0, Number(C.cfg.reserveTnt) || 0)); }
  function rowByResource(id) { var m = C.mod('ResourceTypes'); return m && m.RESOURCE_KEYS && m.RESOURCE_KEYS[id] || ({ 25: 'junior_tool', 26: 'intermediate_tool', 27: 'senior_tool', 28: 'tnt', 29: 'ultimate_tool', 55: 'crystal_bag' })[id]; }
  function rawNeedTime(k) {
    var b = block(k);
    var pick = M.world && M.world.pick ? M.world.pick() : table('mining_pickaxe').find(function (p) { return Number(p.ID) === Number(M.snapshot && M.snapshot.pickaxe_id); });
    var eff = pick && pick.efficiency || 1;
    if (!b) return NaN;
    var v = b['need_time' + eff];
    if (v === undefined) v = b.need_time1;
    return Number(v);
  }
  function duration(k) {
    if (M.world && M.world.duration) return M.world.duration(k);
    var raw = rawNeedTime(k);
    return Number.isFinite(raw) && raw > 0 ? raw : 0.2;
  }
  function mapMutations(raw) {
    if (!raw) return;
    var rows;
    if (typeof raw === 'string') {
      var decoder = C.mod('MiningStream');
      rows = decoder && decoder.decodeMiningMutations ? decoder.decodeMiningMutations(raw) : Array.from(raw.matchAll(/(-?\d+),(-?\d+),(\d+)\|/g), function (m) { return { x: Number(m[1]), y: Number(m[2]), kind: Number(m[3]) }; });
    } else if (Array.isArray(raw)) rows = raw;
    else rows = Object.keys(raw).reduce(function (all, y) { Object.keys(raw[y] || {}).forEach(function (x) { all.push({ x: Number(x), y: Number(y), kind: Number(raw[y][x]) }); }); return all; }, []);
    rows.forEach(function (p) { var k = Number(p.kind || p.block_type); if (pos(p) && Number.isInteger(k) && k > 0 && k < 255) { if (M.stream && !M.world) M.stream.set(p.x, p.y, k); else M.tiles.set(key(p), { x: p.x, y: p.y, kind: k }); } });
  }
  function accept(raw) {
    if (!raw || !pos(raw.cur_position)) throw new Error('矿区快照缺少有效 cur_position');
    ['pickaxe_id', 'dig_count', 'dig_max_count', 'golem_num', 'golem_lv', 'dig_depth', 'dig_endtime', 'refresh_time'].forEach(function (k) { if (!Number.isSafeInteger(raw[k]) || raw[k] < 0) throw new Error('矿区快照字段无效: ' + k); });
    if (!table('mining_pickaxe').some(function (r) { return Number(r.ID) === raw.pickaxe_id; })) throw new Error('等待矿镐配置表');
    if (M.snapshot && M.snapshot.refresh_time !== raw.refresh_time) { M.generation++; M.tiles.clear(); if (M.stream) M.stream.reset(); M.failed.clear(); M.search = null; M.route = null; M.cachedPlan = null; M.reachable = null; M.frontier = null; M.gridMeta = null; M.refillBlocked = false; M.eventMazeAt = M.eventBagAt = M.eventResAt = 0; resetExploreState(); }
    M.snapshot = Object.assign({}, raw); M.sampleAt = seconds(); mapMutations(raw.block_list);
    var p = raw.cur_position, k = Number(raw.cur_block_type) || (raw.has_pending_ore ? kind(p) : 1) || 1;
    if (M.stream) { M.stream.set(p.x, p.y, k); M.stream.syncEvents(raw.random_event_list || []); } else M.tiles.set(key(p), { x: p.x, y: p.y, kind: k });
  }
  function character() { var s = C.getSession(), p = C.getPlayer(); return String(s && s.serverId) + ':' + String(p && p.ownId || s && s.playerId || ''); }
  function discover() {
    var session = C.getSession(), app = C.getApp(), view = C.findComponents('MiningView')[0];
    if (M.owner !== session || M.character !== character()) {
      if (M.ownedWorld && M.ownedWorld.dispose) M.ownedWorld.dispose();
      if (typeof M.stopStream === 'function') M.stopStream();
      M.owner = session; M.character = character(); M.world = M.ownedWorld = M.stream = null; M.snapshot = M.lastRaw = null; M.tiles.clear(); M.search = M.reachable = M.route = M.cachedPlan = M.frontier = M.gridMeta = M.wait = null; M.failed.clear(); M.generation++; resetExploreState();
      M.refillBlocked = M.resetBlocked = M.uncertain = M.respectAnimationUntil = false; M.needsSync = true; M.nightmareUntil = 0; M.lastRegion = 0; M.enterAfter = 0; M.eventMazeAt = M.eventBagAt = M.eventResAt = 0;
      M.stats = { dig: 0, golem: 0, boss: 0, win: 0, lose: 0, chest: 0, mine: 0 }; M.picks = M.strength = M.bp = 0; M.resources = {}; M.spent = {}; M.session = M.session % 2147483646 + 1;
    }
    if (view && view.world) M.world = view.world;
    else {
      var mod = C.mod('MiningWorld'), port = app && app.liveRoster && app.liveRoster.port;
      if (!M.ownedWorld && mod && mod.MiningWorld && port && table('mining_pickaxe').length && table('mining_dig_info').length) {
        var tables = {}; ['mining_dig_info', 'mining_pickaxe', 'mining_refresh_info'].forEach(function (n) { tables[n] = C.getTable(n); });
        M.ownedWorld = new mod.MiningWorld(port, tables, {}, function () { return C.cfg.autoTreasureEvent === true; });
        M.ownedWorld.start();
      }
      M.world = M.ownedWorld;
    }
    if (M.world) {
      M.world.consume();
      if (M.world.snapshot) { if (M.generation !== M.world.generation) { M.search = M.reachable = M.cachedPlan = M.frontier = M.gridMeta = null; M.failed.clear(); resetExploreState(); } M.snapshot = M.world.snapshot; M.generation = M.world.generation; }
    } else {
      var streamMod = C.mod('MiningStream');
      if (!M.stream && streamMod && streamMod.MiningStream) {
        M.stream = new streamMod.MiningStream();
        if (session && session.observeGameplay) M.stopStream = session.observeGameplay(function (name, body) { if (M.owner === session && name === 'query_mining_block_info_ret') M.stream.receive(body); });
      }
      var raw = C.moduleData('query_mining_info_ret'); if (raw && raw !== M.lastRaw) { accept(raw); M.lastRaw = raw; }
    }
    return M.snapshot;
  }
  function observeResources(before) {
    var types = C.mod('ResourceTypes'), keys = types && types.RESOURCE_KEYS || {};
    Object.keys(before).forEach(function (k) {
      var delta = C.resource(k) - before[k];
      var resourceId = Number(Object.keys(keys).find(function (id) { return keys[id] === k; }));
      if (delta < 0 && resourceId) M.spent[resourceId] = (M.spent[resourceId] || 0) - delta;
      if (delta > 0) { var id = Number(Object.keys(keys).find(function (id) { return keys[id] === k; })); if (id) M.resources[id] = (M.resources[id] || 0) + delta; }
      if (k === 'contract_stone' && delta > 0 && M.snapshot) { var p = M.snapshot.cur_position; C.contractCaptures.push({ id: C.captureSeq = (C.captureSeq || 0) + 1, amount: delta, x: p.x, y: p.y, generation: M.character + ':' + M.session }); }
    });
  }
  function balances() { var p = C.getPlayer(), out = {}; if (p && p.resources && p.resources.forEach) p.resources.forEach(function (v, k) { out[k] = Number(v); }); return out; }
  function launch(state, action, after) {
    if (M.pending) return false;
    M.pending = true; M.state = state; M.started = Date.now(); var owner = C.getSession(), who = character(), before = balances();
    var token = M.operation = { owner: owner, character: who }, hadError = false;
    Promise.resolve().then(function () { if (!C.cfg.enabled || !validToken(token)) return; return action(); }).then(function (reply) {
      if (!validToken(token)) return;
      observeResources(before); if (after) after(reply);
      var nextAction = MINING_ACTION_INTERVAL_MS > 30 ? Date.now() + MINING_ACTION_INTERVAL_MS : 0;
      M.next = Math.max(M.next || 0, nextAction);
    }).catch(function (e) {
      if (!validToken(token)) return;
      hadError = true;
      C.lastError = String(e && e.message || e);
      M.search = null; M.cachedPlan = null;
      if (!M.respectAnimationUntil && (C.lastError.indexOf('time_limit') >= 0 || C.lastError.indexOf('正在挖掘中') >= 0)) {
        M.respectAnimationUntil = true;
        M.next = Date.now() + 120;
        return;
      }
      if (C.lastError.indexOf('原生控制器正在处理') >= 0) {
        M.next = Date.now() + 120;
        return;
      }
      setStatus('等待矿区同步', C.lastError); C.log(state + ': ' + C.lastError);
      M.next = Date.now() + 2000;
      if (M.target) M.failed.set(key(M.target), Date.now() + (M.target.kind === 28 && C.cfg.waitNightmareCooldown ? 120000 : 15000));
      // A mutation timeout is ambiguous. Never retry a paid action until a fresh read succeeds.
      M.needsSync = true;
    }).finally(function () {
      if (M.operation === token) {
        M.operation = null; M.pending = false; M.state = 'idle';
        if (!M.pending && C.cfg.enabled) {
          var waitDelay = Math.max(0, (M.next || 0) - Date.now());
          if (!hadError && MINING_ACTION_INTERVAL_MS <= 30 && waitDelay === 0 && typeof C.kickMiningTick === 'function') {
            C.kickMiningTick();
          } else if (typeof C.kickTick === 'function') {
            C.kickTick(waitDelay);
          }
        }
      }
    });
    return true;
  }
  function validToken(token) { return !token || token.owner === C.getSession() && token.character === character(); }
  async function mutate(name, body) {
    var token = M.operation, generation = M.generation, dispatched = false;
    function valid() { return validToken(token) && (!token || C.cfg.enabled) && generation === M.generation; }
    if (!valid()) throw new Error('挖矿已停止或矿区已变化');
    M.uncertain = true;
    try { var ret = await C.rpc(name, body, function () { if (!valid()) return false; dispatched = true; return true; }); M.uncertain = false; return ret; }
    catch (e) { if (!dispatched) M.uncertain = false; throw e; }
  }
  async function query() {
    var owner = C.getSession(), who = character();
    var r = await C.rpc('query_mining_info', {});
    if (owner !== C.getSession() || who !== character()) return;
    if (M.world) { M.world.consume(); if (r && r.cur_position && (!M.world.snapshot || !C.moduleData('query_mining_info_ret'))) M.world.acceptSnapshot(r); M.snapshot = M.world.snapshot; M.generation = M.world.generation; }
    else accept(r && r.cur_position ? r : C.moduleData('query_mining_info_ret'));
    M.needsSync = false; M.lastQuery = Date.now(); return M.snapshot;
  }
  function consumeWorld(w) {
    w.consume();
    if (w.snapshot) { M.snapshot = w.snapshot; M.generation = w.generation; }
    M.lastQuery = Date.now();
  }
  function success(r, name) { if (!r || r.result !== undefined && r.result !== 'success') throw new Error(name + ': ' + (r && r.result || '回包缺失')); return r; }
  async function execute(plan) {
    var token = M.operation, generation = M.generation;
    function valid() { return validToken(token) && (!token || C.cfg.enabled) && generation === M.generation; }
    if (!valid()) throw new Error('挖矿已停止或矿区已变化');
    var r = await C.runPlan(plan, valid);
    if (r && r.result !== 'battle_failure') success(r, plan.name);
    return r;
  }
  async function region(center, radius) {
    var stream = M.world && M.world.stream || M.stream; if (!stream) return;
    stream.expire(seconds());
    // The engine keeps only four windows and solveMonster resets the whole
    // stream, so a narrow loaded() pre-check here mostly causes stale maps.
    // stream.request() already de-duplicates covered windows safely.
    var request = stream.request(center || M.snapshot.cur_position, radius || 40, radius || 40, seconds());
    if (!request) return;
    try { var ret = await C.rpc('query_mining_block_info', request); if (ret && ret.request_id) stream.receive(ret); if (M.world) M.world.consume(); M.lastRegion = Date.now(); }
    catch (e) { stream.fail(request.request_id, String(e)); throw e; }
  }
  function maxDigSec() { return Math.max(1, Number(C.cfg.maxDigTime) || 8); }
  function isGemKind(k) { return k === 8 || k === 19 || k === 21 || k === 22 || k === 23 || k === 24; }
  function allowedChest(k) { return C.cfg.autoChest && k >= 40 && k <= 48 && C.cfg['autoChest' + k] === true; }
  function targetRank(t) {
    var b = block(t.kind); if (!b) return -1;
    if ((t.kind === 27 || t.kind === 28) && C.cfg.autoGolem) return 0;
    if (M.snapshot.boss_pos && key(t) === key(M.snapshot.boss_pos) && M.snapshot.boss_time > 0 && C.cfg.autoBoss && Number(b.collect_type) >= 2) return 1;
    if (allowedChest(t.kind) && !(t.kind === 44 && C.cfg.skipOneDemonKeyChest)) return 2;
    if (Number(b.collect_type) >= 2 && C.cfg.autoTreasureEvent && !(t.kind >= 40 && t.kind <= 48) && t.kind !== 27 && t.kind !== 28) return 3;
    return -1;
  }
  function miningEvents() {
    var stream = M.world && M.world.stream || M.stream;
    if (stream && Array.isArray(stream.events)) return stream.events;
    var events = M.snapshot && M.snapshot.random_event_list;
    return Array.isArray(events) ? events : [];
  }
  function treasureHuntForRoute() {
    var s = M.snapshot;
    if (!C.cfg.enabled || !C.cfg.autoMine || C.cfg.autoTreasureEvent !== true
      || C.cfg.autoGolem && s && Number(s.golem_num) > 0) return null;
    var now = seconds(), events = miningEvents(), hunts = [];
    for (var i = 0; i < events.length; i++) {
      var event = events[i], deadline = Number(event && event.end_time);
      if (!event || Number(event.event_type) !== 3 || pendingEncounter(event) || !pos(event.position)
        || !Number.isSafeInteger(deadline) || deadline - now <= TREASURE_HUNT_MIN_ROUTE_REMAIN_SEC) continue;
      hunts.push(event);
    }
    hunts.sort(function (a, b) {
      var da = Math.abs(a.position.x - s.cur_position.x) + Math.abs(a.position.y - s.cur_position.y);
      var db = Math.abs(b.position.x - s.cur_position.x) + Math.abs(b.position.y - s.cur_position.y);
      return da - db || Number(a.end_time) - Number(b.end_time);
    });
    return hunts[0] || null;
  }
  function connectedTreasureHunt() {
    var now = seconds(), events = miningEvents();
    return events.find(function (event) {
      return event && event.event_type === 3 && !pendingEncounter(event) && Number(event.end_time) > now
        && pos(event.position) && connected(event.position);
    }) || null;
  }
  function treasureDistance(x, y, event) {
    return Math.max(0, Math.abs(x - event.position.x) + Math.abs(y - event.position.y) - 1);
  }
  function sealed(t) {
    if (t.kind !== 28 || C.cfg.autoMiningTnt || M.snapshot.golem_num !== 0) return false;
    var maxSec = maxDigSec();
    return neighbors(t).every(function (p) {
      var k = kind(p), b = block(k);
      var pick = M.world && M.world.pick ? M.world.pick() : table('mining_pickaxe').find(function (r) { return Number(r.ID) === M.snapshot.pickaxe_id; });
      return k === 20 || !!(b && pick && k !== 1 && Number(b.collect_type) < 2 && (Number(b.destroy_level) === 0 || Number(b.destroy_level) > Number(pick.destroy_level) || !C.cfg.allowLongOre && duration(k) > maxSec));
    });
  }
  function accessCost(t, blast) {
    if (t.kind === 1) return { cuts: 0, tnt: 0 };
    var b = block(t.kind), pick = M.world && M.world.pick ? M.world.pick() : table('mining_pickaxe').find(function (r) { return Number(r.ID) === M.snapshot.pickaxe_id; });
    if (!b || Number(b.collect_type) >= 2 || !pick || Number(b.destroy_level) <= 0 || t.kind !== 20 && Number(b.destroy_level) > Number(pick.destroy_level)) return null;
    var needsTnt = t.kind === 20 || !C.cfg.allowLongOre && duration(t.kind) > maxDigSec();
    if (needsTnt) return blast && C.cfg.autoMiningTnt && Number(b.tnt_count) > 0 ? { cuts: t.kind === 20 ? 0 : 1, tnt: Number(b.tnt_count) } : null;
    return { cuts: 1, tnt: 0 };
  }
  function heapPush(heap, node) { var i = heap.length; heap.push(node); while (i) { var p = (i - 1) >> 1; if (heap[p].score <= node.score) break; heap[i] = heap[p]; i = p; } heap[i] = node; }
  function heapPop(heap) { var first = heap[0], last = heap.pop(); if (heap.length) { var i = 0; while (i * 2 + 1 < heap.length) { var c = i * 2 + 1; if (c + 1 < heap.length && heap[c + 1].score < heap[c].score) c++; if (heap[c].score >= last.score) break; heap[i] = heap[c]; i = c; } heap[i] = last; } return first; }
  function tiles() { return M.world && M.world.stream ? M.world.stream.tiles : M.stream ? M.stream.tiles : M.tiles; }
  function share(p) { return neighbors(p).reduce(function (sum, p) { var k = kind(p); return sum + (!connected(p) && !(M.failed.get(key(p)) > Date.now()) ? k === 27 ? 5 : k === 28 ? 2 : allowedChest(k) ? 1 : 0 : 0); }, 0); }
  function buildKindTables(pick) {
    var blockByKind = new Array(256), rankByKind = new Int8Array(256), durByKind = new Float64Array(256);
    var normalCuts = new Int8Array(256), blastCuts = new Int8Array(256), blastTnt = new Int16Array(256);
    rankByKind.fill(-1); normalCuts.fill(-1); blastCuts.fill(-1);
    var rows = table('mining_dig_info'), effKey = 'need_time' + (pick && pick.efficiency || 1);
    var pickDestroy = pick ? Number(pick.destroy_level) : 0;
    var allowLong = !!C.cfg.allowLongOre, allowTnt = !!C.cfg.autoMiningTnt, maxSec = maxDigSec();
    var autoGolem = !!C.cfg.autoGolem, autoTreasure = !!C.cfg.autoTreasureEvent, skipDemon = !!C.cfg.skipOneDemonKeyChest;
    function registerKind(k, b) {
      if (!(k > 0 && k < 256) || !b) return;
      blockByKind[k] = b;
      var d = M.world && M.world.duration ? Number(M.world.duration(k)) : (Number(b[effKey]) || 0.2);
      if (!(d > 0)) d = 0.2;
      durByKind[k] = d;
      var ct = Number(b.collect_type) || 0, dl = Number(b.destroy_level) || 0, tc = Number(b.tnt_count) || 0;
      if ((k === 27 || k === 28) && autoGolem) rankByKind[k] = 0;
      else if (allowedChest(k) && !(k === 44 && skipDemon)) rankByKind[k] = 2;
      else if (ct >= 2 && autoTreasure && !(k >= 40 && k <= 48) && k !== 27 && k !== 28) rankByKind[k] = 3;
      if (k === 1) { normalCuts[k] = 0; blastCuts[k] = 0; blastTnt[k] = 0; return; }
      if (ct >= 2 || !pick || dl <= 0 || (k !== 20 && dl > pickDestroy)) return;
      var needsTnt = k === 20 || (!allowLong && d > maxSec);
      if (!needsTnt) { normalCuts[k] = 1; blastCuts[k] = 1; blastTnt[k] = 0; }
      else if (allowTnt && tc > 0) { blastCuts[k] = k === 20 ? 0 : 1; blastTnt[k] = tc; }
    }
    if (M.world && M.world.blocks && typeof M.world.blocks.forEach === 'function') {
      M.world.blocks.forEach(function (b, k) { registerKind(Number(k), b); });
    } else if (rows.length) {
      for (var i = 0; i < rows.length; i++) registerKind(Number(rows[i].ID), rows[i]);
    } else if (M.world && M.world.block) {
      for (var k = 1; k < 256; k++) { var wb = M.world.block(k); if (wb) registerKind(k, wb); }
    }
    return { blockByKind: blockByKind, rankByKind: rankByKind, durByKind: durByKind, normalCuts: normalCuts, blastCuts: blastCuts, blastTnt: blastTnt, pickDestroy: pickDestroy };
  }
  function reconstructPath(node) {
    var path = [];
    for (var cur = node; cur && cur.parent; cur = cur.parent) {
      if (cur.kind !== 1) path.push({ x: cur.x, y: cur.y, kind: cur.kind, blast: !!cur.blast });
    }
    path.reverse();
    return path;
  }
  function *searchRoutes() {
    var grid = tiles(), nowWall = Date.now(), live = Number(M.snapshot.golem_num) || 0;
    var pick = M.world && M.world.pick ? M.world.pick() : table('mining_pickaxe').find(function (r) { return Number(r.ID) === M.snapshot.pickaxe_id; });
    var kt = buildKindTables(pick);
    var rankByKind = kt.rankByKind, blockByKind = kt.blockByKind, blastCuts = kt.blastCuts, blastTnt = kt.blastTnt, durByKind = kt.durByKind;
    var origin = M.snapshot.cur_position, cx = origin.x, cy = origin.y;
    var bossPos = M.snapshot.boss_pos && M.snapshot.boss_time > 0 && C.cfg.autoBoss ? M.snapshot.boss_pos : null;
    var minX = cx, maxX = cx, minY = cy, maxY = cy, tileCount = 0;
    for (var t0 of grid.values()) {
      if (t0.x < minX) minX = t0.x; if (t0.x > maxX) maxX = t0.x;
      if (t0.y < minY) minY = t0.y; if (t0.y > maxY) maxY = t0.y;
      tileCount++;
    }
    var W = maxX - minX + 3, H = maxY - minY + 3, area = W * H;
    if (!tileCount || area <= 0 || area > 2500000) {
      // Sparse fallback for extreme coordinate spans.
      var sTargets = [], sFree = new Set(), sSeed = kind(origin) === 1 ? [origin] : neighbors(origin).filter(function (p) { return kind(p) === 1; });
      sSeed.forEach(function (p) { sFree.add(key(p)); });
      for (var si = 0; si < sSeed.length; si++) {
        neighbors(sSeed[si]).forEach(function (n) { if (kind(n) === 1 && !sFree.has(key(n))) { sFree.add(key(n)); sSeed.push(n); } });
      }
      M.reachable = sFree; M.frontier = null; M.gridMeta = null;
      for (var st of grid.values()) { var sr = targetRank(st); if (sr >= 0 && !sealed(st) && (M.failed.get(key(st)) || 0) <= nowWall && connected(st)) sTargets.push(Object.assign({ rank: sr, cuts: 0, tnt: 0, score: 0, first: null, path: [], share: 0 }, st)); }
      sTargets.sort(function (a, b) { return a.rank - b.rank || (b.kind === 27) - (a.kind === 27) || (Math.abs(a.x - cx) + Math.abs(a.y - cy)) - (Math.abs(b.x - cx) + Math.abs(b.y - cy)); });
      return sTargets[0] || null;
    }
    var ox = 1 - minX, oy = 1 - minY;
    var kindBuf = new Uint8Array(area), freeBuf = new Uint8Array(area), failedBuf = new Uint8Array(area);
    var targets = [], targetByIdx = new Map(), minTargetRank = 99;
    var hasFailed = false;
    if (M.failed.size) {
      M.failed.forEach(function (until, kStr) {
        if (until <= nowWall) return;
        hasFailed = true;
        var sep = kStr.indexOf(':');
        if (sep > 0) {
          var fx = Number(kStr.slice(0, sep)), fy = Number(kStr.slice(sep + 1));
          if (fx >= minX && fx <= maxX && fy >= minY && fy <= maxY) failedBuf[(fy + oy) * W + (fx + ox)] = 1;
        }
      });
    }
    for (var tile of grid.values()) {
      var tk = tile.kind;
      if (!(tk > 0 && tk < 256)) continue;
      var ti = (tile.y + oy) * W + (tile.x + ox);
      kindBuf[ti] = tk;
      var tr = rankByKind[tk];
      if (bossPos && tile.x === bossPos.x && tile.y === bossPos.y && Number((blockByKind[tk] || {}).collect_type) >= 2 && (tr < 0 || 1 < tr)) tr = 1;
      if (tr >= 0 && !failedBuf[ti]) {
        var entry = { x: tile.x, y: tile.y, kind: tk, rank: tr, idx: ti };
        targets.push(entry);
      }
    }
    var checkSealedNightmare = !C.cfg.autoMiningTnt && live === 0;
    var allowLong = !!C.cfg.allowLongOre, pickDestroy = kt.pickDestroy, maxSec = maxDigSec();
    function isSealedIdx(ti) {
      var offs = [1, -1, W, -W];
      for (var j = 0; j < 4; j++) {
        var nk = kindBuf[ti + offs[j]];
        if (nk === 20) continue;
        var nb = blockByKind[nk];
        if (!(nb && pick && nk !== 1 && Number(nb.collect_type) < 2 && (Number(nb.destroy_level) === 0 || Number(nb.destroy_level) > pickDestroy || (!allowLong && durByKind[nk] > maxSec)))) return false;
      }
      return true;
    }
    for (var i = 0; i < targets.length; i++) {
      var tg = targets[i];
      if (checkSealedNightmare && tg.kind === 28 && isSealedIdx(tg.idx)) continue;
      targetByIdx.set(tg.idx, tg);
      if (tg.rank < minTargetRank) minTargetRank = tg.rank;
    }
    // Fast Int32Array BFS over connected empty air cells (kind === 1).
    var queue = new Int32Array(Math.min(area, tileCount + 16));
    var qHead = 0, qTail = 0;
    var origIdx = (cy + oy) * W + (cx + ox);
    var offs = [1, -1, W, -W];
    if (kindBuf[origIdx] === 1) { freeBuf[origIdx] = 1; queue[qTail++] = origIdx; }
    else {
      for (var d0 = 0; d0 < 4; d0++) {
        var n0 = origIdx + offs[d0];
        if (kindBuf[n0] === 1 && !freeBuf[n0]) { freeBuf[n0] = 1; queue[qTail++] = n0; }
      }
    }
    var frontier = [], zeroCandidates = [], seenZero = new Set(), minZeroRank = 99;
    while (qHead < qTail) {
      var ci = queue[qHead++], boundary = false;
      for (var d1 = 0; d1 < 4; d1++) {
        var ni = ci + offs[d1], nk = kindBuf[ni];
        if (nk === 1) {
          if (!freeBuf[ni]) { freeBuf[ni] = 1; queue[qTail++] = ni; }
        } else if (nk > 1) {
          boundary = true;
          var zt = targetByIdx.get(ni);
          if (zt && !seenZero.has(ni)) {
            seenZero.add(ni);
            zeroCandidates.push(zt);
            if (zt.rank < minZeroRank) minZeroRank = zt.rank;
          }
        }
      }
      if (boundary) frontier.push(ci);
    }
    M.gridMeta = { kindBuf: kindBuf, freeBuf: freeBuf, W: W, H: H, ox: ox, oy: oy, minX: minX, maxX: maxX, minY: minY, maxY: maxY, generation: M.generation, normalCuts: kt.normalCuts, blockByKind: blockByKind, failedBuf: failedBuf };
    M.frontier = frontier;
    M.reachable = {
      hasXY: function (x, y) { return x >= minX && x <= maxX && y >= minY && y <= maxY && freeBuf[(y + oy) * W + (x + ox)] === 1; },
      addXY: function (x, y) { if (x >= minX && x <= maxX && y >= minY && y <= maxY) { var idx = (y + oy) * W + (x + ox); freeBuf[idx] = 1; kindBuf[idx] = 1; } },
      has: function (kStr) { var sep = kStr.indexOf(':'); if (sep <= 0) return false; var x = Number(kStr.slice(0, sep)), y = Number(kStr.slice(sep + 1)); return x >= minX && x <= maxX && y >= minY && y <= maxY && freeBuf[(y + oy) * W + (x + ox)] === 1; }
    };
    // Zero-dig fast path: immediately actionable target of the highest available priority cannot be beaten.
    if (zeroCandidates.length && minZeroRank <= minTargetRank) {
      var bestZero = null, bestZeroDist = Infinity;
      for (var zi = 0; zi < zeroCandidates.length; zi++) {
        var zc = zeroCandidates[zi];
        if (zc.rank !== minZeroRank) continue;
        var zd = Math.abs(zc.x - cx) + Math.abs(zc.y - cy);
        if (!bestZero || (zc.kind === 27 && bestZero.kind !== 27) || ((zc.kind === 27) === (bestZero.kind === 27) && zd < bestZeroDist)) {
          bestZero = zc; bestZeroDist = zd;
        }
      }
      if (bestZero) return { x: bestZero.x, y: bestZero.y, kind: bestZero.kind, rank: bestZero.rank, cuts: 0, tnt: 0, score: 0, first: null, path: [], share: 0 };
    }
    if (!targetByIdx.size || !frontier.length) return null;
    // Boundary-only Dijkstra with flat TypedArrays + parent pointers (zero path.concat / zero string keys).
    var maxTnt = C.cfg.autoMiningTnt ? Math.min(tntStock(), 32) : 0;
    var tntSaving = Math.max(1, Number(C.cfg.miningTntMinSaving) || 2);
    var postDepth = M.snapshot.dig_depth >= Number(C.cfg.horizontalStartDepth);
    var stride = maxTnt + 1;
    var useFlatDist = maxTnt === 0;
    var distBuf = useFlatDist ? new Int32Array(area) : null;
    if (distBuf) distBuf.fill(0x7fffffff);
    var distMap = useFlatDist ? null : new Map();
    var heap = [], candidates = [];
    for (var zj = 0; zj < zeroCandidates.length; zj++) {
      var zc2 = zeroCandidates[zj];
      candidates.push({ x: zc2.x, y: zc2.y, kind: zc2.kind, rank: zc2.rank, cuts: 0, tnt: 0, score: 0, first: null, parent: null });
    }
    for (var fi = 0; fi < frontier.length; fi++) {
      var fIdx = frontier[fi];
      var fy = Math.floor(fIdx / W) - oy, fx = (fIdx % W) - ox;
      if (useFlatDist) distBuf[fIdx] = 0; else distMap.set(fIdx * stride, 0);
      heapPush(heap, { idx: fIdx, x: fx, y: fy, cuts: 0, tnt: 0, score: 0, first: null, parent: null, kind: 1, blast: false });
    }
    var visited = 0, sliceStart = nowMs();
    var bestCandRank = minZeroRank, bestOrdinaryAtMinRank = Infinity;
    if (minZeroRank === minTargetRank) bestOrdinaryAtMinRank = 0;
    var earlyLimit = postDepth && minTargetRank === 0 ? 3 * (1 + live) : 0;
    while (heap.length && visited++ < 24000) {
      var node = heapPop(heap);
      var stateKey = useFlatDist ? node.idx : node.idx * stride + node.tnt;
      if ((useFlatDist ? distBuf[stateKey] : distMap.get(stateKey)) !== node.score) continue;
      if (bestCandRank === minTargetRank && node.score > Math.max(bestOrdinaryAtMinRank, earlyLimit)) break;
      var nIdx = node.idx;
      for (var d2 = 0; d2 < 4; d2++) {
        var ni2 = nIdx + offs[d2];
        var tg2 = targetByIdx.get(ni2);
        if (tg2) {
          candidates.push({ x: tg2.x, y: tg2.y, kind: tg2.kind, rank: tg2.rank, cuts: node.cuts, tnt: node.tnt, score: node.score, first: node.first, parent: node });
          if (tg2.rank < bestCandRank) { bestCandRank = tg2.rank; bestOrdinaryAtMinRank = node.tnt === 0 ? node.score : Infinity; }
          else if (tg2.rank === bestCandRank && node.tnt === 0 && node.score < bestOrdinaryAtMinRank) bestOrdinaryAtMinRank = node.score;
          if (tg2.rank <= minTargetRank || Number((blockByKind[tg2.kind] || {}).collect_type) >= 2) continue;        }
        var nk2 = kindBuf[ni2];
        if (!nk2 || (nk2 === 1 && freeBuf[ni2]) || failedBuf[ni2]) continue;
        var cCuts = blastCuts[nk2];
        if (cCuts < 0) continue;
        var cuts = node.cuts + cCuts, tnt = node.tnt + blastTnt[nk2];
        if (cuts > 32 || tnt > maxTnt) continue;
        var score = cuts * (1 + live) + tnt * tntSaving;
        var sk2 = useFlatDist ? ni2 : ni2 * stride + tnt;
        if (useFlatDist) { if (distBuf[sk2] <= score) continue; distBuf[sk2] = score; }
        else { var prevS = distMap.get(sk2); if (prevS !== undefined && prevS <= score) continue; distMap.set(sk2, score); }
        var nx = node.x + (d2 === 0 ? 1 : d2 === 1 ? -1 : 0);
        var ny = node.y + (d2 === 2 ? 1 : d2 === 3 ? -1 : 0);
        var isBlast = blastTnt[nk2] > 0;
        var step = nk2 !== 1 ? { x: nx, y: ny, kind: nk2, blast: isBlast } : null;
        heapPush(heap, { idx: ni2, x: nx, y: ny, cuts: cuts, tnt: tnt, score: score, first: node.first || step, parent: node, kind: nk2, blast: isBlast });
      }
      if ((visited & 4095) === 0 && nowMs() - sliceStart >= 12) { yield; sliceStart = nowMs(); }
    }
    if (!candidates.length) return null;
    // Compare TNT routes with an ordinary route to the same target; no speculative paid shortcut.
    var ordinary = new Map();
    for (var ci2 = 0; ci2 < candidates.length; ci2++) {
      var c0 = candidates[ci2];
      if (!c0.tnt) {
        var ck = c0.x + ':' + c0.y, cv = c0.cuts * (1 + live);
        if (!ordinary.has(ck) || cv < ordinary.get(ck)) ordinary.set(ck, cv);
      }
    }
    var filtered = [];
    for (var ci3 = 0; ci3 < candidates.length; ci3++) {
      var c1 = candidates[ci3];
      if (!c1.tnt) { filtered.push(c1); continue; }
      var ck1 = c1.x + ':' + c1.y;
      if (!ordinary.has(ck1) || ordinary.get(ck1) - c1.cuts * (1 + live) >= c1.tnt * tntSaving) filtered.push(c1);
    }
    if (!filtered.length) return null;
    var bestRankFinal = 99;
    for (var ci4 = 0; ci4 < filtered.length; ci4++) if (filtered[ci4].rank < bestRankFinal) bestRankFinal = filtered[ci4].rank;
    var topList = filtered.filter(function (c) { return c.rank === bestRankFinal; });
    if (postDepth) {
      var shareCache = new Map();
      topList.forEach(function (c) {
        if (!c.first) { c.share = 0; return; }
        var fk = c.first.x + ':' + c.first.y;
        if (!shareCache.has(fk)) shareCache.set(fk, share(c.first));
        c.share = shareCache.get(fk);
      });
    } else {
      topList.forEach(function (c) { c.share = 0; });
    }
    topList.sort(function (a, b) {
      return a.score - b.score || (b.kind === 27) - (a.kind === 27) || (postDepth ? b.share - a.share : 0) || a.tnt - b.tnt
        || ((Math.abs(a.x - cx) + Math.abs(a.y - cy)) - (Math.abs(b.x - cx) + Math.abs(b.y - cy)));
    });
    var best = topList[0];
    best.path = best.parent ? reconstructPath(best.parent) : [];
    // kex_pair2 early discount: an independent nearby ordinary golem lowers every subsequent cut's cost.
    if (postDepth && best && best.kind === 28 && live > 0 && best.cuts > 0 && best.cuts <= 3 && !best.tnt && !hasFailed && !best.path.some(function (p) { return neighbors(p).some(function (n) { return kind(n) === 27; }); })) {
      function distance(a, b) { return Math.abs(a.x - b.x) + Math.abs(a.y - b.y); }
      var early = topList.find(function (t) {
        if (!(t.kind === 27 && !t.tnt && t.cuts <= 2 && t.first && connected(t.first) && t.cuts * (live + 1) + best.cuts * live <= M.snapshot.dig_count)) return false;
        var tPath = t.path || (t.path = t.parent ? reconstructPath(t.parent) : []);
        return tPath.every(function (a) { return !a.blast && distance(a, best) > 1 && best.path.every(function (b) { return distance(a, b) > 1; }); }) && best.path.every(function (b) { return distance(t, b) > 1; });
      });
      if (early) best = early;
    }
    return best || null;
  }
  function workshopRequiredLayer() {
    var rows = table('mining_quarry');
    var cfgDepth = Math.max(1, Number(C.cfg.workshopDepth) || 150);
    var cfgMin = Math.max(1, Number(C.cfg.workshopMinutes) || 120);
    var best = 0;
    for (var i = 0; i < rows.length; i++) {
      var need = Number(rows[i].need_layer);
      if (Number.isFinite(need) && need <= cfgDepth && Number(rows[i].need_time) === cfgMin && need > best) best = need;
    }
    return best || cfgDepth;
  }
  function chooseExploration() {
    var depth = Number(M.snapshot.dig_depth) || 0, startDepth = Math.max(1, Number(C.cfg.horizontalStartDepth) || 150);
    var rawMinY = Number(C.cfg.horizontalBandMinY), rawMaxY = Number(C.cfg.horizontalBandMaxY);
    var customBand = Number.isFinite(rawMinY) && Number.isFinite(rawMaxY) && (rawMinY !== 120 || rawMaxY !== 150);
    var mode, bandMin = 20, bandMax = 60, targetDepth = startDepth;
    if (customBand) {
      mode = C.cfg.horizontalMining && depth >= startDepth ? 'band' : (C.cfg.horizontalMining ? 'descent' : 'layered');
      bandMin = Math.min(rawMinY, rawMaxY); bandMax = Math.max(rawMinY, rawMaxY);
    } else if (C.cfg.workshopShallowMining) {
      targetDepth = workshopRequiredLayer();
      mode = depth >= targetDepth ? 'shallow' : 'descent';
      bandMin = 20; bandMax = 60;
    } else if (C.cfg.horizontalMining) {
      mode = depth >= startDepth ? 'horizontal' : 'descent';
    } else {
      mode = 'layered';
    }
    var hunt = treasureHuntForRoute();
    var anchor = M.exploreTip && kind(M.exploreTip) === 1 ? M.exploreTip : M.snapshot.cur_position;
    var ax = anchor.x, ay = anchor.y, dir = M.exploreDir || 1, vec = M.exploreVec || null;
    if (mode === 'horizontal') {
      if (!Number.isFinite(M.exploreRow)) M.exploreRow = ay >= startDepth ? ay : startDepth;
    } else {
      M.exploreRow = null;
    }
    var avoidGems = (mode === 'horizontal' || mode === 'shallow' || mode === 'band') && !C.cfg.allowLongOre;
    var avoidSlow = !C.cfg.allowLongOre;
    var stream = M.world && M.world.stream || M.stream;
    var regions = stream && Array.isArray(stream.regions) && stream.regions.length ? stream.regions : null;
    function inLoadedRegion(x, y) {
      if (!regions) return true;
      for (var r = 0; r < regions.length; r++) {
        var rg = regions[r];
        if (x >= rg.left && x <= rg.right && y >= rg.top && y <= rg.bottom) return true;
      }
      return false;
    }
    function evalTile(tx, ty, nk, fogGain) {
      var dist = Math.abs(tx - ax) + Math.abs(ty - ay);
      var sec = duration(nk);
      var slow = avoidSlow && sec > 1;
      var gem = avoidGems && isGemKind(nk);
      if (hunt) {
        // Ignore mode-specific absolute-depth penalties while a hunt is active:
        // otherwise a deep coordinate could outweigh movement toward the hunt.
        var huntCost = treasureDistance(tx, ty, hunt) * 1000000;
        huntCost += Math.min(dist, 80) * 0.25 + sec * 0.5 - fogGain * 120;
        if (gem) huntCost += 5000;
        else if (slow) huntCost += 2000 + sec * 50;
        return huntCost;
      }
      var sc = -fogGain * 120 + sec * 0.5;
      if (gem) sc += 5000;
      else if (slow) sc += 2000 + sec * 50;
      var inBandForStick = mode === 'band' || mode === 'shallow' ? (ty >= bandMin && ty <= bandMax)
        : mode === 'horizontal' ? Math.abs(ty - M.exploreRow) <= 2
        : mode === 'layered';
      if (dist <= 2) {
        sc += dist * 0.5;
        if (inBandForStick && !gem && !slow && fogGain >= 3) sc -= 260;
        else if (inBandForStick && !gem && !slow && fogGain >= 1) sc -= 20;
        if (vec && (tx - ax) * vec.dx + (ty - ay) * vec.dy > 0) sc -= 16;
      } else {
        sc += 15 + Math.min(dist, 120) * 1.5;
      }
      if (mode === 'band' || mode === 'shallow') {
        var bandPenalty = ty < bandMin ? bandMin - ty : ty > bandMax ? ty - bandMax : 0;
        sc += bandPenalty * 200;
        if (ty >= bandMin && ty <= bandMax) {
          if (dist <= 2 && (tx - ax) * dir > 0) sc -= 8;
          sc += (ty - bandMin) * 0.05;
        }
      } else if (mode === 'horizontal') {
        sc += Math.abs(ty - M.exploreRow) * 40;
        if (dist <= 2 && (tx - ax) * dir > 0) sc -= 12;
        sc -= Math.abs(tx) * 0.05;
      } else if (mode === 'descent') {
        sc += -ty * 40 + Math.abs(tx - ax) * 0.4;
      } else {
        if (dist <= 2 && (tx - ax) * dir > 0) sc -= 8;
        sc += Math.abs(ty - ay) * 4;
      }
      return sc;
    }
    var best = null, bestScore = Infinity, bestFastFogGain = -1, bestEdge = null, bestEdgeScore = Infinity, hasInBand = false, minConnY = ay, minConnX = ax;
    var gm = M.gridMeta, fr = M.frontier;
    if (gm && fr && fr.length && gm.generation === M.generation) {
      var W = gm.W, ox = gm.ox, oy = gm.oy, minX = gm.minX, maxX = gm.maxX, minY = gm.minY, maxY = gm.maxY;
      var kb = gm.kindBuf, nc = gm.normalCuts, bbk = gm.blockByKind, fb = gm.failedBuf, offs = [1, -1, W, -W];
      var seen = new Set();
      for (var i = 0; i < fr.length; i++) {
        var ci = fr[i], cfy = Math.floor(ci / W) - oy, cfx = (ci % W) - ox;
        if (cfy < minConnY) { minConnY = cfy; minConnX = cfx; }
        for (var d = 0; d < 4; d++) {
          var ni = ci + offs[d];
          if (seen.has(ni) || fb[ni]) continue;
          var nk = kb[ni];
          if (nk <= 1 || nc[nk] < 0) continue;
          var ct = Number((bbk[nk] || {}).collect_type);
          if (ct !== 0 && ct !== 1) continue;
          seen.add(ni);
          var ty = Math.floor(ni / W) - oy, tx = (ni % W) - ox;
          if (hunt && tx === hunt.position.x && ty === hunt.position.y) continue;
          if (mode === 'shallow' && ty >= bandMin && ty <= bandMax) hasInBand = true;
          var fogGain = 0, unloadedNear = 0;
          for (var f = 0; f < FOG_OFFS.length; f++) {
            var ux = tx + FOG_OFFS[f][0], uy = ty + FOG_OFFS[f][1];
            if (ux < minX || ux > maxX || uy < minY || uy > maxY || kb[(uy + oy) * W + (ux + ox)] === 0) {
              if (inLoadedRegion(ux, uy)) fogGain++;
              else unloadedNear++;
            }
          }
          var sc = evalTile(tx, ty, nk, fogGain);
          var tileSlow = avoidSlow && duration(nk) > 1;
          var tileGem = avoidGems && isGemKind(nk);
          if (!tileSlow && !tileGem && fogGain > bestFastFogGain) bestFastFogGain = fogGain;
          if (sc < bestScore) { bestScore = sc; best = { x: tx, y: ty, kind: nk, mode: mode }; }
          if (unloadedNear > 0) {
            var edgeBandPen = (mode === 'band' || mode === 'shallow') ? (ty < bandMin ? bandMin - ty : ty > bandMax ? ty - bandMax : 0) * 200 : 0;
            var edgeSc = edgeBandPen + Math.abs(tx - ax) + Math.abs(ty - ay) - unloadedNear * 5 + (tileGem ? 5000 : tileSlow ? 2000 : 0);
            if (edgeSc < bestEdgeScore) { bestEdgeScore = edgeSc; bestEdge = { x: tx, y: ty }; }
          }
        }
      }
      if (!hunt && mode === 'shallow' && !hasInBand && minConnY > bandMax) {
        var reqY = Math.max(Math.floor((bandMin + bandMax) / 2), minConnY - 30);
        if (stream && Date.now() - (M.shallowReqAt || 0) >= 2000 && !stream.loaded({ left: minConnX - 10, right: minConnX + 10, top: Math.max(bandMin, reqY - 15), bottom: Math.min(minConnY, reqY + 15) })) {
          return { needRegion: { x: minConnX, y: reqY } };
        }
      }
      if (!hunt && bestEdge && bestFastFogGain <= 2 && stream && Date.now() - (M.exploreReqAt || 0) >= 2000
        && !stream.loaded({ left: bestEdge.x - 3, right: bestEdge.x + 3, top: bestEdge.y - 3, bottom: bestEdge.y + 3 })) {
        return { needRegion: { x: bestEdge.x, y: bestEdge.y }, boundary: true };
      }
      if (best && kind(best) === best.kind && connected(best)) {
        if (hunt) best.treasureHunt = hunt;
        return best;
      }
    }
    var options = [];
    tiles().forEach(function (t) {
      if (t.kind === 1 || hunt && t.x === hunt.position.x && t.y === hunt.position.y
        || !connected(t) || (M.failed.get(key(t)) || 0) > Date.now()) return;
      var cost = accessCost(t, false); if (!cost || cost.tnt) return;
      var ct = Number((block(t.kind) || {}).collect_type);
      if (ct !== 0 && ct !== 1) return;
      if (t.y < minConnY) { minConnY = t.y; minConnX = t.x; }
      if (mode === 'shallow' && t.y >= bandMin && t.y <= bandMax) hasInBand = true;
      var fogGain = 0, unloadedNear = 0;
      for (var f = 0; f < FOG_OFFS.length; f++) {
        var ux = t.x + FOG_OFFS[f][0], uy = t.y + FOG_OFFS[f][1];
        if (!kind({ x: ux, y: uy })) {
          if (inLoadedRegion(ux, uy)) fogGain++;
          else unloadedNear++;
        }
      }
      var tileSlow2 = avoidSlow && duration(t.kind) > 1;
      var tileGem2 = avoidGems && isGemKind(t.kind);
      if (!tileSlow2 && !tileGem2 && fogGain > bestFastFogGain) bestFastFogGain = fogGain;
      options.push({ p: { x: t.x, y: t.y, kind: t.kind, mode: mode }, score: evalTile(t.x, t.y, t.kind, fogGain), fogGain: fogGain });
      if (unloadedNear > 0) {
        var edgeBandPen2 = (mode === 'band' || mode === 'shallow') ? (t.y < bandMin ? bandMin - t.y : t.y > bandMax ? t.y - bandMax : 0) * 200 : 0;
        var edgeSc2 = edgeBandPen2 + Math.abs(t.x - ax) + Math.abs(t.y - ay) - unloadedNear * 5 + (tileGem2 ? 5000 : tileSlow2 ? 2000 : 0);
        if (edgeSc2 < bestEdgeScore) { bestEdgeScore = edgeSc2; bestEdge = { x: t.x, y: t.y }; }
      }
    });
    if (!hunt && mode === 'shallow' && !hasInBand && minConnY > bandMax) {
      var reqY2 = Math.max(Math.floor((bandMin + bandMax) / 2), minConnY - 30);
      if (stream && Date.now() - (M.shallowReqAt || 0) >= 2000 && !stream.loaded({ left: minConnX - 10, right: minConnX + 10, top: Math.max(bandMin, reqY2 - 15), bottom: Math.min(minConnY, reqY2 + 15) })) {
        return { needRegion: { x: minConnX, y: reqY2 } };
      }
    }
    options.sort(function (a, b) { return a.score - b.score; });
    if (!hunt && bestEdge && bestFastFogGain <= 2 && stream && Date.now() - (M.exploreReqAt || 0) >= 2000
      && !stream.loaded({ left: bestEdge.x - 3, right: bestEdge.x + 3, top: bestEdge.y - 3, bottom: bestEdge.y + 3 })) {
      return { needRegion: { x: bestEdge.x, y: bestEdge.y }, boundary: true };
    }
    if (!options[0]) return null;
    if (hunt) options[0].p.treasureHunt = hunt;
    return options[0].p;
  }
  function checkRevealedForRoute(rawBlockList) {
    if (!M.cachedPlan || !rawBlockList) return;
    var rows;
    if (typeof rawBlockList === 'string') {
      var decoder = C.mod('MiningStream');
      rows = decoder && decoder.decodeMiningMutations ? decoder.decodeMiningMutations(rawBlockList) : Array.from(rawBlockList.matchAll(/(-?\d+),(-?\d+),(\d+)\|/g), function (m) { return { x: Number(m[1]), y: Number(m[2]), kind: Number(m[3]) }; });
    } else if (Array.isArray(rawBlockList)) {
      rows = rawBlockList;
    } else return;
    for (var i = 0; i < rows.length; i++) {
      var rk = targetRank({ x: rows[i].x, y: rows[i].y, kind: Number(rows[i].kind || rows[i].block_type) });
      if (rk >= 0 && rk <= M.cachedPlan.target.rank) { M.cachedPlan = null; return; }
    }
    // No equal-or-higher-priority target appeared in the reveal; keep the route alive.
    M.cachedPlan.tilesSize = tiles().size;
  }
  async function dig(p) {
    var previous = M.snapshot.dig_count, b = block(kind(p));
    if (!connected(p) || kind(p) !== p.kind) throw new Error('挖掘通路已变化');
    if ((p.kind === 20 || p.blast) && (!C.cfg.autoMiningTnt || tntStock() < Number(b && b.tnt_count))) throw new Error('雷管保留量不足');
    var r;
    if (M.world) {
      r = await execute(M.world.dig({ x: p.x, y: p.y })); consumeWorld(M.world);
      var rawT = rawNeedTime(p.kind);
      var serverExpired = r && r.dig_endtime !== undefined && r.dig_endtime !== null && Number.isFinite(Number(r.dig_endtime)) && Number(r.dig_endtime) <= seconds();
      if (MINING_ACTION_INTERVAL_MS <= 30 && !M.respectAnimationUntil && serverExpired) {
        if (!M.snapshot.has_pending_ore) {
          // Non-ore blocks carry no pending timer when server dig_endtime expired
          // (e.g. sentinel 1). Clearing client-only 0.3-0.5s animation padding removes
          // idle waits; any server time_limit flips respectAnimationUntil automatically.
          if (Number.isFinite(rawT) && rawT < 1) M.world.animationUntil = 0;
        } else if (Number.isFinite(rawT) && rawT <= 0.2) {
          // Sub-second / instant ores (<= 0.2s) drop the local +50ms/200ms padding
          // while >= 1s timed ores keep their full countdown intact.
          M.world.animationUntil = 0;
          M.snapshot.dig_endtime = 0;
        }
      }
      if (p.kind !== 20 && !M.snapshot.has_pending_ore && Number.isSafeInteger(previous) && M.snapshot.dig_count === previous) await query();
    }
    else { r = success(await mutate('dig_block', { position: { x: p.x, y: p.y }, open_random_event: C.cfg.autoTreasureEvent === true }), 'dig_block'); if (!r.cur_position || key(r.cur_position) !== key(p)) throw new Error('挖掘回包位置不一致'); mapMutations(r.block_list); await query(); }
    if (!M.snapshot.has_pending_ore && kind(p) === 1) markReachable(p.x, p.y);
    checkRevealedForRoute(r && r.block_list);
    M.blastOre = p.blast && p.kind !== 20 ? { x: p.x, y: p.y, generation: M.generation } : null;
    M.stats.dig++; M.picks += Math.max(0, previous - M.snapshot.dig_count); M.strength += Number(b && b.strength_pt) || 0;
  }
  async function useTool(id, num) {
    if (M.world) { await execute(M.world.tool(id, num)); consumeWorld(M.world); }
    else { var r = success(await mutate('use_mining_tool', { resource_id: id, num: num }), 'use_mining_tool'); if (r.resource_id !== id || r.num !== num) throw new Error('矿工包回包不一致'); await query(); }
    if (!C.hasGameplayObserver || !C.hasGameplayObserver()) await C.rpc('query_resource_list', {});
  }
  function bagItem(template) { var bag = C.moduleData('query_bag_info_ret'); return bag && (bag.item_list || []).find(function (i) { return Number(i.template_id) === template && Number(i.count == null ? 1 : i.count) > 0; }); }
  async function refill() {
    if (C.cfg.autoUseEarthHeart && !C.moduleData('query_bag_info_ret')) await C.rpc('query_bag_info', {});
    var before = M.snapshot.dig_count, heart = C.cfg.autoUseEarthHeart && bagItem(6000005), refreshed = false;
    if (heart) { var r = success(await mutate('use_item', { item_id: heart.item_id }), 'use_item'); if (r.item_id !== heart.item_id) throw new Error('大地之心回包不一致'); await C.rpc('query_bag_info', {}); await C.rpc('query_resource_list', {}); }
    else if (C.cfg.autoUseMiningBag && C.resource('ultimate_tool') > 0) {
      // MiningWorld.tool accepts 1..5 packs per call and grants five picks
      // each. Always spend a full five-pack batch so a refill costs one round
      // trip instead of five; only trim when inventory itself is smaller.
      var batch = Math.max(1, Math.min(5, C.resource('ultimate_tool')));
      await useTool(29, batch); refreshed = true;
    }
    else { setStatus('矿镐不足', '等待恢复或补充矿工包'); M.next = Date.now() + 5000; return; }
    // useTool already committed a fresh snapshot; a second round trip only
    // delays the next dig.
    if (!refreshed) await query();
    if (M.snapshot.dig_count <= before) { M.refillBlocked = true; throw new Error('补充后矿镐未增加，停止重复消耗'); }
  }
  // MailRewardReceipts keeps one receipt per action. Once a receipt's entries
  // overflow the engine's 512-entry cap it keeps a permanent `issue`, so every
  // later reward read fails with "奖励明细暂未完整读取". Reset it so one bad
  // receipt cannot poison the rest of a long chest streak.
  function resetRewardReceipt() {
    try {
      var session = C.getSession(), roster = C.getRoster();
      var port = (roster && roster.port) || (session && session.port) || C.getPlayer();
      var receipts = port && port.mailRewards;
      if (!receipts || typeof receipts.cancel !== 'function') return false;
      receipts.cancel();
      return true;
    } catch (e) { return false; }
  }
  function rewardReceiptPoisoned(error) {
    var text = String(error && error.message || error);
    return text.indexOf('奖励明细') >= 0 || text.indexOf('奖励收据') >= 0 || text.indexOf('奖励实例') >= 0;
  }
  function eventCostsCoveredByCache(event, cooldowns) {
    var ids = String(event && event.need_resource_id || '').split('|').filter(Boolean).map(Number);
    var amounts = String(event && event.need_num || '').split('|').filter(Boolean).map(Number);
    if (ids.length !== amounts.length) return false;
    var failures = cooldowns && (cooldowns.event_fail_time_list || []).find(function (e) { return Number(e.id) === Number(event.ID); });
    var multiplier = Math.pow(2, Number(failures && failures.fail_time) || 0);
    return !ids.some(function (id, i) {
      var keyName = rowByResource(id);
      return !keyName || !Number.isSafeInteger(amounts[i] * multiplier) || C.resource(keyName) < amounts[i] * multiplier;
    });
  }
  async function eventTarget(t) {
    var w = M.world, generation = M.generation, info, solvedMonster = false, retried = false, completed = false;
    var isChest = Number((block(t.kind) || {}).collect_type) === 5;
    async function runEvent() {
    if (w) { await execute(w.queryMonster(t)); info = w.event && { event_id: w.event.id, endtime: w.event.deadline }; }
    else { info = success(await C.rpc('query_golem_info', { x: t.x, y: t.y }), 'query_golem_info'); if (!pos(info.cur_position) || key(info.cur_position) !== key(t)) throw new Error('矿区事件回包位置不一致'); }
    if (!info || !info.event_id || generation !== M.generation) throw new Error('矿区事件已变化');
    var event = table('adventure_event').find(function (r) { return Number(r.ID) === Number(info.event_id); })
      || table('event').find(function (r) { return Number(r.ID) === Number(info.event_id); });
    if (!event) C.getTable('event');
    if (!event) throw new Error('等待事件配置表');
    var nowMsVal = Date.now(), mazeRet = C.moduleData('query_adventure_maze_list_ret'), bagRet = C.moduleData('query_bag_info_ret'), resRet = C.moduleData('query_resource_list_ret');
    var bagFree = bagRet && Number.isSafeInteger(Number(bagRet.max_count)) ? Number(bagRet.max_count) - (Array.isArray(bagRet.item_list) ? bagRet.item_list.length : 0) : -1;
    var needMaze = !mazeRet || (t.kind === 28 && nowMsVal - (M.eventMazeAt || 0) > 15000) || (!isChest && nowMsVal - (M.eventMazeAt || 0) > 60000);
    var needBag = !bagRet || bagFree < 8 || nowMsVal - (M.eventBagAt || 0) > 60000;
    if (needMaze) { await C.rpc('query_adventure_maze_list', {}); M.eventMazeAt = Date.now(); mazeRet = C.moduleData('query_adventure_maze_list_ret'); }
    if (needBag) { await C.rpc('query_bag_info', {}); M.eventBagAt = Date.now(); }
    var needRes = !resRet || !eventCostsCoveredByCache(event, mazeRet) || nowMsVal - (M.eventResAt || 0) > 60000;
    if (needRes) { await C.rpc('query_resource_list', {}); M.eventResAt = Date.now(); }
    var cooldowns = mazeRet, cd = cooldowns && (cooldowns.event_cd_list || []).find(function (e) { return Number(e.id) === Number(info.event_id); });
    if (cd && Number(cd.cd_time) > seconds()) {
      M.failed.set(key(t), Date.now() + (Number(cd.cd_time) - seconds()) * 1000);
      if (t.kind === 28) M.nightmareUntil = Number(cd.cd_time);
      setStatus('矿区目标冷却', '重新选择可用通路');
      return;
    }
    if (info.endtime > 0 && info.endtime <= seconds()) throw new Error('事件已过期');
    if (!C.cfg.enabled || targetRank(t) < 0) return;
    if (w) {
      var prepPlan = w.prepareMonster(event);
      if (prepPlan && Array.isArray(prepPlan.reads) && prepPlan.reads.length) {
        if (!isChest) {
          // solveMonster immediately follows and refreshes all 6 modules in one batch.
          prepPlan = Object.assign({}, prepPlan, { reads: [] });
        } else if (C.moduleData('query_troop_info_ret')) {
          // Chest claims do not alter troop formations; drop heavy query_troop_info.
          prepPlan = Object.assign({}, prepPlan, {
            reads: prepPlan.reads.filter(function (rd) { return rd && rd.name !== 'query_troop_info'; })
          });
        }
      }
      await execute(prepPlan);
      if (isChest) { M.eventBagAt = M.eventResAt = Date.now(); }
      if (!C.cfg.enabled || w.generation !== generation) return;
      (C.findComponents ? C.findComponents('MiningView') : []).forEach(function (mv) {
        if (mv && mv.pendingSolve) { mv.pendingSolve = false; mv.preparedReward = undefined; }
      });
      // collect_type 5 resolves during prepare; other event types have a separate battle ACK.
      if (!isChest) {
        var r = await execute(w.solveMonster()); solvedMonster = true; M.eventMazeAt = M.eventBagAt = M.eventResAt = Date.now(); recordBattle(r); if (r.result === 'battle_failure') { M.failed.set(key(t), Date.now() + 120000); consumeWorld(w); return; }
      }
      if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
    } else {
      await C.rpc('query_bag_info', {}); M.eventBagAt = Date.now(); var bag = C.moduleData('query_bag_info_ret');
      if (!bag || bag.max_count - (bag.item_list || []).length < 5) throw new Error('事件需要5个背包空位');
      var ids = String(event.need_resource_id || '').split('|').filter(Boolean).map(Number), amounts = String(event.need_num || '').split('|').filter(Boolean).map(Number);
      var failures = cooldowns && (cooldowns.event_fail_time_list || []).find(function (e) { return Number(e.id) === Number(info.event_id); }), multiplier = Math.pow(2, Number(failures && failures.fail_time) || 0);
      if (ids.length !== amounts.length || ids.some(function (id, i) { return !rowByResource(id) || !Number.isSafeInteger(amounts[i] * multiplier) || C.resource(rowByResource(id)) < amounts[i] * multiplier; })) throw new Error('事件所需资源不足');
      if (generation !== M.generation || !C.cfg.enabled || !connected(t)) return;
      var prepared = success(await mutate('dig_block', { position: { x: t.x, y: t.y }, open_random_event: C.cfg.autoTreasureEvent === true }), 'dig_block');
      if (!pos(prepared.cur_position) || key(prepared.cur_position) !== key(t)) throw new Error('事件准备位置不一致');
      if (!isChest && C.cfg.enabled) { var solved = await mutate('solve_adventure_event', { event_id: info.event_id }); if (solved.event_id !== info.event_id) throw new Error('矿区战斗事件不一致'); recordBattle(solved); if (solved.result !== 'battle_failure') success(solved, 'solve_adventure_event'); if (solved.result === 'battle_failure') { M.failed.set(key(t), Date.now() + 120000); await query(); return; } }
        for (var name of ['query_resource_list', 'query_adventure_maze_list', 'query_bag_info', 'query_troop_info', 'query_user_base_info']) await C.rpc(name, {});
        M.eventMazeAt = M.eventBagAt = M.eventResAt = Date.now();
      }
      completed = true;
    }
    try {
      await runEvent();
    } catch (e) {
      // A poisoned reward receipt is a client-side validation failure: the
      // server never consumed the chest, so one clean retry recovers it.
      if (retried || !rewardReceiptPoisoned(e)) throw e;
      retried = true;
      resetRewardReceipt();
      C.log('奖励明细读取失败，已重置收据并重试：' + String(e && e.message || e));
      await runEvent();
    }
    if (!completed) return;
    if (t.kind === 27 || t.kind === 28) M.stats.golem++;
    else if (allowedChest(t.kind)) M.stats.chest++;
    else if (t.rank === 1) M.stats.boss++;
    if (resetRewardReceipt()) M.receiptResetAt = Date.now();
    if (w && solvedMonster) {
      consumeWorld(w);
      // solveMonster.validate resets w.stream (and consumeWorld re-seeds cur_position,
      // leaving stream.regions empty). Reload the 40x40 region in the same turn so
      // the next tick digs immediately without an extra idle hop.
      var cp0 = M.snapshot && M.snapshot.cur_position;
      if (w.stream && cp0 && C.cfg.enabled && w.generation === generation
        && (!tiles().size || typeof w.stream.loaded === 'function' && !w.stream.loaded({ left: cp0.x - 4, right: cp0.x + 4, top: cp0.y - 4, bottom: cp0.y + 4 }))) {
        try { await region(); } catch (_) {}
      }
    } else if (w && isChest) {
      // prepareMonster already synced query_mining_info and cleared the chest tile.
      consumeWorld(w);
    } else {
      await query();
    }
    M.search = null;
  }
  function recordBattle(r) { if (!r) return; if (r.is_winner === false || r.result === 'battle_failure') M.stats.lose++; else if (r.is_winner === true || r.result === 'success' && (r.event_id || r.battle || r.battle_record || r.battle_v2)) M.stats.win++; }
  async function mysticReset() {
    var target = Number(C.cfg.mysticStoneResetTier), reset = table('mining_refresh_info').find(function (r) { return Number(r.golem_lv) === target; });
    if (!reset || M.snapshot.golem_lv < Number(reset.reset_lv) || tntStock() < Number(reset.tnt) || C.resource('ultimate_tool') < Number(reset.ultimate_tool)) { M.resetNext = Date.now() + 30000; return; }
    await C.rpc('query_bag_info', {}); var stone = bagItem(10000031);
    if (!stone) { M.resetNext = Date.now() + 30000; return; }
    M.resetBlocked = true; // No retry after an ambiguous item mutation.
    success(await mutate('use_item', { item_id: stone.item_id, golem_lv: target }), 'use_item'); await C.rpc('query_bag_info', {}); await C.rpc('query_resource_list', {}); await query();
    if (M.snapshot.golem_lv !== target) throw new Error('神秘之石重置未确认');
    M.resetBlocked = false; M.tiles.clear(); M.search = null; resetExploreState(); await region(); C.log('神秘之石重置已确认');
  }
  async function randomEvent(selectedHunt) {
    var w = ruleWorld(), mod = C.mod('MiningEncounters');
    if (!w || !mod || !mod.MiningEncounters) throw new Error('等待奇遇规则模块');
    var tables = {}; ['mining_random', 'mining_random_occupy', 'mining_random_treasure_hunt'].forEach(function (n) { tables[n] = C.getTable(n); });
    var rules = new mod.MiningEncounters(w, tables, {}), events = w.stream && w.stream.events || [];
    if (selectedHunt && (!C.cfg.autoMine || !C.cfg.autoTreasureEvent)) return false;
    var e = selectedHunt || events.find(pendingEncounter)
      || events.find(function (event) { return event.event_type === 1 && event.end_time <= seconds(); });
    if (!e) return false;
    if (!pendingEncounter(e)) await execute(rules.finish(e));
    else {
      var costly = e.event_type === 1 || Number(e.pick_cost) > 0;
      await execute(rules.accept(e, !(costly && C.cfg.refuseEvents !== false) && C.cfg.autoTreasureEvent !== false));
    }
    await query(); return true;
  }
  function pendingEncounter(e) { return e.is_pending === true || e.is_pending === undefined && !(e.end_time > 0); }
  function ruleWorld() {
    if (M.world) return M.world;
    var port = { module: C.moduleData, resource: C.resource, battlePoint: function () { var b = C.moduleData('query_user_base_info_ret'); return Number(b && (b.battle_point || b.battle_bp)) || 0; } };
    return { port: port, snapshot: M.snapshot, generation: M.generation, stream: M.stream || { events: M.snapshot && M.snapshot.random_event_list || [] }, now: seconds, connected: connected, recovery: function () { return { count: M.snapshot.dig_count }; }, result: function (r) { success(r, 'mining rule'); } };
  }
  async function cave(type, level) {
    var mod = C.mod('CaveRules'); if (!mod || !mod.CaveRules) throw new Error('等待洞窟规则模块');
    await C.rpc('query_bag_info', {}); await C.rpc('query_resource_list', {});
    var rules = new mod.CaveRules(ruleWorld(), C.getTable('cave_event'), []);
    var r = await execute(rules.challenge(type, level));
    if (type === 99 ? Number(r.cave_boss_bp) <= 0 : r.is_winner) { M.stats.boss++; M.stats.win++; } else M.stats.lose++;
    await query(); return r;
  }
  function captures() {
    if (!C.contractCaptures || !C.contractCaptures.length) return;
    C.contractCaptures.forEach(function (e) { if (Date.now() - (e.sentAt || 0) < 5000) return; if (window.chrome && window.chrome.webview) { window.chrome.webview.postMessage({ type: 'contractStone', id: e.id, amount: e.amount, x: e.x, y: e.y, generation: e.generation }); e.sentAt = Date.now(); } });
  }
  function enterMining() {
    var app = C.getApp(), views = C.findComponents('MiningView'), view = views.find(function (v) {
      return v && v.node && v.node.activeInHierarchy !== false && v.mapMode !== undefined;
    });
    if (view && view.mapMode) return false;
    // Do not steal navigation from a different panel. Headless/older clients
    // without native entrance state keep the existing data-only mining path.
    if (!view && !(app && app.mainVisible === true && typeof app.openMining === 'function')) return false;
    if (!C.cfg.autoEnter) { setStatus('请先进入矿区', '自动进矿区已关闭'); return true; }
    if (Date.now() < (M.enterAfter || 0)) return true;
    if (view && (view.cover || view.leaving || view.openingDistrict || view.refreshing || view.loaded === false || view.backgrounded || typeof view.openDistrict !== 'function')) return false;
    if (app.navigatingWorld) return true;
    M.enterAfter = Date.now() + 4000;
    setStatus('正在进入矿区', '通过客户端原生入口加载地图');
    launch('enter', async function () {
      if (!C.cfg.enabled || !C.cfg.autoEnter) return;
      if (view) await view.openDistrict(); else await app.openMining();
    });
    return true;
  }
  function tick() {
    captures();
    if (C.cfg.enabled && C.cfg.autoMine && C.cfg.followMiningCamera) followMiningCamera();
    if (!C.cfg.enabled || !C.isInWorld() || M.pending || Date.now() < M.next || C.pvpTaskActive || (C.activeTask ? C.activeTask.status === 'running' : C.taskActive)) return;
    var controller = C.getRoster(); if (controller && (controller.busy || controller.readOnlyBusy)) return;
    discover();
    if (M.uncertain || C.planUncertain || C.nativeRecoveryRequired && C.nativeRecoveryRequired()) { setStatus('等待核对未确认操作', '请重新加载客户端后继续，避免重复消耗'); M.next = Date.now() + 2000; return; }
    if (enterMining()) return;
    if (!M.snapshot || M.needsSync || Date.now() - (M.lastQuery || 0) > 10000) { setStatus('同步矿区'); launch('query', query); return; }
    var s = M.snapshot, w = M.world;
    var stream = w && w.stream || M.stream;
    if (stream && (!tiles().size || !stream.loaded({ left: s.cur_position.x - 4, right: s.cur_position.x + 4, top: s.cur_position.y - 4, bottom: s.cur_position.y + 4 }))) { setStatus('读取矿区地图'); launch('region', region); return; }
    if (s.has_pending_ore || w && w.pendingOre()) {
      var remain = Math.max(0, Number(s.dig_endtime) - seconds()), b = block(Number(s.cur_block_type) || kind(s.cur_position)) || {};
      if (remain > 0) {
        M.wait = { seconds: Math.ceil(remain), operation: '采矿', state: '等待采集完成', reason: '采矿计时' }; setStatus('挖矿中 ' + Math.ceil(remain) + ' 秒');
        var plannedBlast = M.blastOre && M.blastOre.generation === M.generation && key(M.blastOre) === key(s.cur_position);
        if (C.cfg.autoMiningTnt && (plannedBlast || C.cfg.useTntOnLong && remain > 30) && Number(b.tnt_count) > 0 && tntStock() >= Number(b.tnt_count) && remain >= Number(C.cfg.miningTntMinSaving)) {
          launch('tnt', async function () {
            if (w) { await execute(w.tnt()); consumeWorld(w); }
            else { success(await mutate('use_tnt', {}), 'use_tnt'); await query(); }
            if (!C.hasGameplayObserver || !C.hasGameplayObserver()) await C.rpc('query_resource_list', {});
            M.blastOre = null;
          });
        }
        else {
          var waitMs = Math.min(250, Math.max(5, Math.ceil(remain * 1000)));
          M.next = Date.now() + waitMs;
          if (typeof C.kickTick === 'function') C.kickTick(waitMs);
        }
        return;
      }
      launch('collect', async function () {
        if (w) { await execute(w.collect()); consumeWorld(w); }
        else { success(await mutate('collect_mine', { x: s.cur_position.x, y: s.cur_position.y }), 'collect_mine'); await C.rpc('query_resource_list', {}); await query(); }
        markReachable(s.cur_position.x, s.cur_position.y);
        M.stats.mine++;
      }); return;
    }
    M.wait = null;
    if (w && Number(w.animationUntil) > seconds()) {
      var animMs = Math.min(250, Math.max(5, Math.ceil((Number(w.animationUntil) - seconds()) * 1000)));
      M.next = Date.now() + animMs;
      if (typeof C.kickTick === 'function') C.kickTick(animMs);
      return;
    }
    if (C.cfg.autoMysticStoneReset && !M.resetBlocked && Date.now() >= (M.resetNext || 0) && s.golem_lv >= Number(C.cfg.mysticStoneThreshold) && s.golem_lv > Number(C.cfg.mysticStoneResetTier)) { setStatus('核对神秘之石重置'); launch('mystic-reset', mysticReset); return; }
    var picks = w && w.recovery ? w.recovery().count : s.dig_count;
    if (picks < s.golem_num + 1) { setStatus('补充矿镐'); if (!M.refillBlocked) launch('refill', refill); else M.next = Date.now() + 5000; return; }
    var rw = ruleWorld();
    if ((rw.stream && rw.stream.events || []).some(function (e) { return pendingEncounter(e) || e.event_type === 1 && e.end_time <= seconds(); })) { launch('random-event', randomEvent); return; }
    if (C.cfg.autoCaveBoss && s.cave_boss_lv > 0 && s.cave_boss_end_time > seconds() && C.resource('demon_medal') >= 2 && Date.now() >= (M.caveNext || 0)) { M.caveNext = Date.now() + 120000; launch('cave-boss', function () { return cave(99, s.cave_boss_lv); }); return; }
    if (!C.cfg.autoMine && !C.cfg.autoGolem && !C.cfg.autoBoss && ![40,41,42,43,44,45,48].some(allowedChest)) { setStatus('等待挖矿选项'); M.next = Date.now() + 1000; return; }
    // The effective long-ore limit changes route eligibility. Include the
    // normalized value so a runtime settings change cannot reuse a plan that
    // was built under a looser mining-time budget.
    var configKey = [C.cfg.autoMine,C.cfg.autoGolem,C.cfg.autoBoss,C.cfg.autoTreasureEvent,C.cfg.allowLongOre,C.cfg.autoMiningTnt,C.cfg.reserveTnt,C.cfg.miningTntMinSaving,C.cfg.horizontalMining,C.cfg.horizontalStartDepth,C.cfg.horizontalBandMinY,C.cfg.horizontalBandMaxY,C.cfg.workshopShallowMining,C.cfg.workshopDepth,C.cfg.workshopMinutes,C.cfg.skipOneDemonKeyChest,C.cfg.autoChest,C.cfg.autoChest40,C.cfg.autoChest41,C.cfg.autoChest42,C.cfg.autoChest43,C.cfg.autoChest44,C.cfg.autoChest45,C.cfg.autoChest48,maxDigSec(),s.pickaxe_id].join('|');
    if (M.configKey !== configKey) { M.configKey = configKey; M.search = M.reachable = M.cachedPlan = M.frontier = M.gridMeta = null; resetExploreState(); }
    var bossKey = s.boss_pos && s.boss_time > 0 && C.cfg.autoBoss ? s.boss_pos.x + ':' + s.boss_pos.y : '';
    if (!s.golem_num || !C.cfg.autoGolem) M.golemStallAt = 0;
    var cp = M.cachedPlan;
    if (cp) {
      var baseValid = cp.generation === M.generation && cp.configKey === configKey && cp.golemNum === (Number(s.golem_num) || 0) && cp.bossKey === bossKey && cp.tilesSize === tiles().size
        && kind(cp.target) === cp.target.kind && targetRank(cp.target) >= 0 && !(M.failed.get(key(cp.target)) > Date.now());
      var curStep = cp.path[cp.stepIdx];
      var stepValid = baseValid && curStep && kind(curStep) === curStep.kind && connected(curStep) && !(M.failed.get(key(curStep)) > Date.now())
        && (!curStep.blast || (C.cfg.autoMiningTnt && tntStock() >= Number((block(curStep.kind) || {}).tnt_count || 0)));
      if (stepValid) {
        cp.stepIdx++;
        var remCuts = Math.max(1, cp.path.length - cp.stepIdx + 1);
        M.target = cp.target;
        M.route = { label: cp.target.kind === 27 ? '魔像' : cp.target.kind === 28 ? '梦魇' : cp.target.rank === 1 ? '首领' : allowedChest(cp.target.kind) ? '宝箱' : '矿区目标', x: cp.target.x, y: cp.target.y, target: { x: cp.target.x, y: cp.target.y }, step: curStep, nextX: curStep.x, nextY: curStep.y, blast: !!curStep.blast, reason: 'kex_pair2', cuts: remCuts, tnt: cp.target.tnt };
        setStatus('打通目标通路', '切石 ' + remCuts + ' · 雷管 ' + cp.target.tnt);
        launch('dig-route', function () { return dig(curStep); });
        return;
      }
      if (baseValid && !curStep && connected(cp.target) && Number((block(cp.target.kind) || {}).collect_type) >= 2) {
        var readyTarget = cp.target;
        M.cachedPlan = null;
        M.target = readyTarget;
        M.route = { label: readyTarget.kind === 27 ? '魔像' : readyTarget.kind === 28 ? '梦魇' : readyTarget.rank === 1 ? '首领' : allowedChest(readyTarget.kind) ? '宝箱' : '矿区目标', x: readyTarget.x, y: readyTarget.y, target: { x: readyTarget.x, y: readyTarget.y }, reason: 'kex_pair2', cuts: 0, tnt: 0 };
        setStatus('处理矿区事件', key(readyTarget));
        launch('event', function () { return eventTarget(readyTarget); });
        return;
      }
      M.cachedPlan = null;
    }
    if (!M.search) { M.search = searchRoutes(); M.searchGeneration = M.generation; }
    if (M.searchGeneration !== M.generation) { M.search = null; return; }
    var searchStart = nowMs(), plan = M.search.next();
    while (!plan.done && nowMs() - searchStart < 12) plan = M.search.next();
    if (!plan.done) { setStatus('规划目标通路'); if (typeof C.kickTick === 'function') C.kickTick(0); return; } M.search = null;
    var target = plan.value; M.target = target;
    M.route = target ? { label: target.kind === 27 ? '魔像' : target.kind === 28 ? '梦魇' : target.rank === 1 ? '首领' : allowedChest(target.kind) ? '宝箱' : '矿区目标', x: target.x, y: target.y, target: { x: target.x, y: target.y }, step: target.first, reason: 'kex_pair2', cuts: target.cuts, tnt: target.tnt } : null;
    if (M.route && target.first) { M.route.nextX = target.first.x; M.route.nextY = target.first.y; M.route.blast = !!target.first.blast; }
    if (target) {
      M.golemStallAt = 0;
      if (target.first) {
        if (Array.isArray(target.path) && (target.path.length > 1 || Number((block(target.kind) || {}).collect_type) >= 2)) {
          M.cachedPlan = { generation: M.generation, configKey: configKey, golemNum: Number(s.golem_num) || 0, bossKey: bossKey, tilesSize: tiles().size, target: target, path: target.path, stepIdx: 1 };
        }
        setStatus('打通目标通路', '切石 ' + target.cuts + ' · 雷管 ' + target.tnt); launch('dig-route', function () { return dig(target.first); });
      }
      else if (Number((block(target.kind) || {}).collect_type) >= 2) { setStatus('处理矿区事件', key(target)); launch('event', function () { return eventTarget(target); }); }
      else { setStatus('开采矿石', key(target)); launch('dig-ore', function () { return dig(target); }); }
      return;
    }
    if (s.golem_num > 0 && C.cfg.autoGolem) {
      setStatus('等待魔像通路', '保留矿镐，刷新目标地形');
      var blkRet = C.moduleData('query_mining_block_info_ret');
      // The last chunk can omit positions returned in earlier chunks.
      var gps = stream && stream.golems && stream.golems.length ? stream.golems :
        blkRet && Array.isArray(blkRet.golem_positions) ? blkRet.golem_positions : [];
      if (!M.golemStallAt) M.golemStallAt = Date.now();
      var stalled = Date.now() - M.golemStallAt;
      var unloadedGp = stream && gps.find(function (gp) {
        return pos(gp) && !stream.loaded({ left: gp.x - 2, right: gp.x + 2, top: gp.y - 2, bottom: gp.y + 2 });
      });
      if (unloadedGp && stalled < 8000 && Date.now() - (M.lastRegion || 0) >= 1000) {
        launch('region-golem', async function () {
          stream.expire(seconds());
          var req = stream.request(unloadedGp, 40, 40, seconds());
          M.lastRegion = Date.now();
          if (req) {
            try {
              var ret = await C.rpc('query_mining_block_info', req);
              if (ret && ret.request_id) stream.receive(ret);
              if (M.world) M.world.consume();
            } catch (e) { stream.fail(req.request_id, String(e)); throw e; }
          } else { M.next = Date.now() + 2000; }
        });
        return;
      }
      if (stalled < 4000 || !C.cfg.autoMine) {
        M.lastQuery = 0;
        M.next = Date.now() + 2000;
        return;
      }
      // A missing route, stale marker or cooling target must not monopolize
      // automation. Use the normal reachable frontier, then replan after one dig.
      if (stalled < 8000 && stream && !stream.pending) {
        var center = gps.find(function (gp) { return pos(gp) && !(M.failed.get(key(gp)) > Date.now()); });
        var origin = s.cur_position;
        var focus = center ? { x: Math.floor((origin.x + center.x) / 2), y: Math.floor((origin.y + center.y) / 2) } : origin;
        var radius = Math.min(96, Math.max(48, Math.abs(focus.x - origin.x) + 4, Math.abs(focus.y - origin.y) + 4));
        if (!stream.loaded({left: focus.x - radius, right: focus.x + radius, top: focus.y - radius, bottom: focus.y + radius})) {
          launch('region-golem-route', function () { return region(focus, radius); });
          return;
        }
      }
    }
    var readyHunt = C.cfg.autoMine && C.cfg.autoTreasureEvent && connectedTreasureHunt();
    if (readyHunt) {
      launch('random-event', function () { return randomEvent(readyHunt); }); return;
    }
    if (C.cfg.waitNightmareCooldown && M.nightmareUntil > seconds()) { M.wait = { operation: '梦魇冷却', seconds: Math.ceil(M.nightmareUntil - seconds()), state: '等待下次挑战' }; setStatus('等待梦魇冷却'); M.next = Date.now() + 500; return; }
    if (!C.cfg.autoMine) { setStatus('等待可见目标'); M.next = Date.now() + 1000; return; }
    var next = chooseExploration();
    if (next && next.needRegion && stream) {
      if (next.boundary) {
        M.exploreReqAt = Date.now();
        setStatus('扩展前方矿区视野', '已到达加载边界，先读取前方区块');
      } else {
        M.shallowReqAt = Date.now();
        setStatus('寻找 20–60 层的可用矿道', '工坊深度已满足，正在核对浅层通路');
      }
      launch(next.boundary ? 'region-boundary' : 'region-shallow', async function () {
        stream.expire(seconds());
        var req = stream.request(next.needRegion, 40, 40, seconds());
        M.lastRegion = Date.now();
        if (req) {
          try {
            var ret = await C.rpc('query_mining_block_info', req);
            if (ret && ret.request_id) stream.receive(ret);
            if (M.world) M.world.consume();
          } catch (e) { stream.fail(req.request_id, String(e)); throw e; }
        } else { M.next = Date.now() + 1500; }
      });
      return;
    }
    if (next && !next.needRegion) {
      var prevTip = M.exploreTip || s.cur_position;
      if (prevTip) {
        var stepDist = Math.abs(next.x - prevTip.x) + Math.abs(next.y - prevTip.y);
        if (stepDist <= 2 && stepDist > 0) {
          M.exploreVec = { dx: Math.sign(next.x - prevTip.x), dy: Math.sign(next.y - prevTip.y) };
          if (next.x !== prevTip.x) M.exploreDir = next.x > prevTip.x ? 1 : -1;
        } else if (stepDist > 2) {
          M.exploreVec = null;
        }
      }
      M.exploreTip = { x: next.x, y: next.y };
      if (next.treasureHunt) {
        var hunt = next.treasureHunt;
        M.route = { label: '藏宝图', x: hunt.position.x, y: hunt.position.y,
          target: { x: hunt.position.x, y: hunt.position.y },
          step: { x: next.x, y: next.y, kind: next.kind }, reason: 'active_treasure_hunt',
          cuts: 0, tnt: 0, nextX: next.x, nextY: next.y, blast: false };
        setStatus('前往藏宝图', '坐标 ' + hunt.position.x + ':' + hunt.position.y
          + ' · 剩余 ' + Math.max(0, Math.floor(Number(hunt.end_time) - seconds())) + ' 秒');
      } else setStatus(next.mode === 'shallow' ? '浅层刷怪 (20–60 层)' : next.mode === 'horizontal' || next.mode === 'band' ? '横向挖矿' : next.mode === 'descent' ? '向深处挖掘' : '开拓矿区');
      launch('dig', function () { return dig(next); });
    }
    else { setStatus('等待可挖地形', '地图未加载或当前矿镐不可破坏'); M.lastQuery = 0; M.next = Date.now() + 1500; }
  }
  C.miningSnapshot = function () { var s = M.snapshot || {}; return { digCount: s.dig_count || 0, digMax: s.dig_max_count || 0, golemLv: s.golem_lv || 0, golemNum: s.golem_num || 0, depth: s.dig_depth || 0 }; };
  C.miningStats = function () { return { session: M.session, picks: M.picks, strength: M.strength, bp: M.bp, list: Object.keys(M.resources).map(function (id) { var row = table('resource_info').find(function (r) { return Number(r.ID) === Number(id); }) || table('resource').find(function (r) { return Number(r.ID) === Number(id); }); return { id: Number(id), num: M.resources[id], name: row && row.name || rowByResource(Number(id)) || id }; }), spent: Object.assign({}, M.spent), report: [] }; };
  C.mineSummary = function () { return { plan: M.status, reason: M.detail, slots: '', route: M.route }; };
  C.statsSummary = function () { return Object.assign({}, M.stats); };
  C.statusInfo = function () { return { status: C.cfg.enabled ? C.isInWorld() ? M.status : '等待登录/连接恢复' : '已暂停', detail: M.detail, miningWait: M.wait, miningRoute: M.route, spendTotal: C.spendTotal() }; };
  // Shared task slices can use these validated native rule plans without owning this file.
  C.miningActions = { query: query, useTool: useTool, refresh: async function (level) { discover(); var r; if (M.world) r = await execute(M.world.reset(level)); else { var row = table('mining_refresh_info').find(function (r) { return Number(r.golem_lv) === level; }), s = M.snapshot; if (!row || !s || s.dig_endtime > seconds() || s.refresh_time > seconds() || s.golem_lv < Number(row.reset_lv) || tntStock() < Number(row.tnt) || C.resource('ultimate_tool') < Number(row.ultimate_tool)) throw new Error('矿区重置条件不足'); r = success(await mutate('refresh_mining_area', { golem_lv: level }), 'refresh_mining_area'); } M.tiles.clear(); if (M.stream) M.stream.reset(); await query(); return r; }, cave: cave };
  C.miningTickOnly = function () {
    if (!C.ensureReady()) return;
    try { tick(); } catch (e) { C.lastError = String(e); C.log(C.lastError); }
  };
  C.tickHandlers.push(tick);
})();
