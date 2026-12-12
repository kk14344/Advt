(function () {
  'use strict';
  var C = window.__MWA_CREATOR = window.__MWA_CREATOR || {};
  C.ops = C.ops || {};
  var jobs = {}, retiredIds = {}, owner = null, contextCache = null, uncertain = null;
  var washNames = ['', 'speed', 'defense', 'dodge', 'authority'];
  function fail(message) { throw new Error(message); }
  function module(name) { return C.mod(name + '.ts') || C.mod(name); }
  function fid(value) {
    var n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 5) fail('阵型必须为 F1..F5');
    return n;
  }
  function talentFid(value) {
    var n = Number(value);
    if (!Number.isSafeInteger(n) || [1, 2, 3, 4, 5, 10, 11, 12, 31, 32].indexOf(n) < 0)
      fail('天赋查询阵型无效');
    return n;
  }
  function talentSupport() {
    var wire = module('FormationTalentWire'), catalog = module('BattleV2TalentCatalog'), state = module('FormationTalentState');
    return !!(wire && typeof wire.formationTalentReply === 'function' && catalog &&
      typeof catalog.talentDefinition === 'function' && typeof catalog.BATTLE_V2_TALENT_RULESET === 'string' &&
      state && typeof state.talentUsage === 'function' && typeof state.validateTalentRanks === 'function');
  }
  function leader(m) { return m.instance_id === 1 || (m.template_id >= 99000001 && m.template_id <= 99000006); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function identity() {
    var session = C.getSession(), player = C.getPlayer(), ctrl = C.getApp() && C.getApp().liveRoster;
    var port = ctrl && ctrl.port;
    return JSON.stringify([session && session.serverId, player && player.ownId,
      port && typeof port.userId === 'function' ? port.userId() : '',
      port && typeof port.serverId === 'function' ? port.serverId() : '']);
  }
  function note(j, text) { j.logs.push(text); if (j.logs.length > 500) j.logs.shift(); if (C.log) C.log(text); }
  function guard(j) {
    if (j.cancelled) fail('任务已停止');
    if (!C.ensureReady() || C.getSession() !== j.session || C.getPlayer() !== j.player ||
        C.getApp().liveRoster !== j.controller || j.player.roster !== j.roster || identity() !== j.identity ||
        (C.isInWorld && !C.isInWorld())) fail('游戏会话已改变或未连接');
    if (j.controller.needsRefresh || j.controller.suspended) fail(j.controller.message || '阵容需要恢复同步');
  }
  function status(j) {
    if (!j) return { done: true, ok: false, err: '任务尚未启动', logs: [] };
    return clone({ done: j.done, ok: j.ok, err: j.err, phase: j.phase, logs: j.logs,
      result: j.result, active: !j.done, resolved: (j.wins || 0) + (j.losses || 0), in_flight: j.in_flight, wins: j.wins, losses: j.losses,
      sample: j.sample, request_id: j.request_id, matched: true,
      win: j.wins, lose: j.losses, total: (j.wins || 0) + (j.losses || 0),
      packets: j.packets, watchdogs: j.watchdogs, stopped: !!j.cancelled });
  }
  function requestId(payload) {
    var id = payload && payload.request_id;
    if (id === undefined) return undefined;
    if (typeof id !== 'string' || !id || id.length > 128 || /\s|[\x00-\x1f]/.test(id)) fail('request_id 无效');
    return id;
  }
  function ack(j, accepted) {
    var out = j ? status(j) : { ok: false, done: true };
    if (accepted) { out.ok = true; out.done = false; out.matched = true; }
    if (j && j.request_id !== undefined) out.request_id = j.request_id;
    return out;
  }
  function matchedJob(kind, payload) {
    var id = requestId(payload), j = jobs[kind];
    if (id !== undefined && (!j || j.request_id !== id))
      return { error: { ok: false, done: true, matched: false, request_id: id, err: 'request_id mismatch' } };
    return { job: j };
  }
  function blocked() {
    return !!(uncertain && uncertain.session === C.getSession() && uncertain.controller === C.getApp().liveRoster && uncertain.identity === identity());
  }
  function markUncertain(j) {
    uncertain = { session: j.session, controller: j.controller, identity: j.identity };
    C.pvpNeedsReload = blocked;
    if (C.cfg) C.cfg.enabled = false;
  }
  function start(kind, payload, work) {
    payload = payload || {};
    var id;
    try { id = requestId(payload); } catch (e) { return { ok: false, done: true, err: String(e.message || e) }; }
    var existing = jobs[kind];
    if (existing && id !== undefined && existing.request_id === id) {
      if (existing.done) return { ok: false, done: true, matched: false, request_id: id, err: 'request_id 已结束，禁止重放' };
      return ack(existing, true);
    }
    if (id !== undefined && retiredIds[kind] && retiredIds[kind].has(id))
      return { ok: false, done: true, matched: false, request_id: id, err: 'request_id 已结束，禁止重放' };
    if (owner) return { ok: false, err: '已有 PvP／佣兵任务正在执行' };
    if (!C.ensureReady()) return { ok: false, err: '游戏尚未就绪' };
    var app = C.getApp(), session = C.getSession();
    if (blocked()) return { ok: false, err: '上次操作结果未确认，请重新加载客户端后再试' };
    if (!app.liveRoster || app.liveRoster.busy || C.bridgeTaskDraining || (C.activeTask && C.activeTask.status === 'running'))
      return { ok: false, err: '阵容控制器或其他任务忙，请稍后重试' };
    if (existing && existing.request_id !== undefined) {
      retiredIds[kind] = retiredIds[kind] || new Set(); retiredIds[kind].add(existing.request_id);
      while (retiredIds[kind].size > 256) retiredIds[kind].delete(retiredIds[kind].values().next().value);
    }
    var j = { kind: kind, request_id: id, payload: clone(payload), session: session, player: C.getPlayer(),
      controller: app.liveRoster, roster: C.getPlayer().roster, done: false, ok: false, err: '', phase: 'prepare', logs: [],
      packets: 0, watchdogs: 0, in_flight: 0, wins: 0, losses: 0, restocks: 0, identity: identity() };
    jobs[kind] = j; owner = j; C.pvpTaskActive = true; C.taskActive = true;
    Promise.resolve().then(async function () {
      guard(j);
      // Stop new mining launches immediately, then drain the operation already on the wire.
      var deadline = Date.now() + 60000;
      while (C.miningRuntime && C.miningRuntime.pending) {
        if (Date.now() > deadline) fail('等待矿区在途操作超时');
        await new Promise(function (resolve) { setTimeout(resolve, 25); }); guard(j);
      }
      return work(j);
    }).then(function (result) {
      j.result = result === undefined ? {} : result; j.ok = !j.cancelled;
    }).catch(function (e) { j.err = String(e && e.message || e); note(j, j.err); }).finally(function () {
      j.done = true; j.phase = j.cancelled ? 'stopped' : (j.ok ? 'done' : 'error');
      if (j.request_id !== undefined) {
        retiredIds[kind] = retiredIds[kind] || new Set(); retiredIds[kind].add(j.request_id);
        while (retiredIds[kind].size > 256) retiredIds[kind].delete(retiredIds[kind].values().next().value);
      }
      if (owner === j) { owner = null; C.pvpTaskActive = false; C.taskActive = !!(C.activeTask && C.activeTask.status === 'running'); }
    });
    return ack(j, true);
  }
  function stop(kind, payload) {
    var match = matchedJob(kind, payload);
    if (match.error) return match.error;
    var j = match.job;
    if (j && !j.done) { j.cancelled = true; note(j, '停止请求已记录，等待当前回包后退出'); }
    // Retain the owner until the outstanding write settles. Cleanup never unlocks a live RPC.
    return j ? status(j) : { ok: true, done: true, matched: true };
  }
  async function rpc(j, command, body, allowFailure) {
    guard(j); j.packets++; j.in_flight = 1;
    try {
      var env;
      try { env = await C.rpc(command, body || {}, function () { guard(j); return true; }); }
      catch (e) {
        if (/timeout|超时/i.test(String(e && e.message || e))) j.watchdogs++;
        if (!/^query_/.test(command) && !/任务已停止|操作已取消|取消排队/.test(String(e && e.message || e))) markUncertain(j);
        throw e;
      }
      // The mutation reached the server, but cancellation discards its outcome.
      if (j.cancelled && !/^query_/.test(command)) markUncertain(j);
      guard(j);
      if (env && env.name && env.name !== command + '_ret') fail('回包命令不匹配：' + command);
      var data = env && env.body !== undefined ? env.body : env;
      if (!data || typeof data !== 'object') fail('回包为空：' + command);
      if (!allowFailure && data.result !== undefined && data.result !== 'success') fail(command + ': ' + data.result);
      return data;
    } finally { j.in_flight = 0; }
  }
  async function controllerCall(j, invoke, outcomeKey) {
    guard(j);
    var ctrl = j.controller, before = outcomeKey && ctrl[outcomeKey], deadline = Date.now() + 60000;
    if (ctrl.busy) fail('阵容控制器忙，请等待当前操作完成');
    j.packets++; j.in_flight = 1;
    try {
      invoke();
      // Public controller methods return void. Observe the completed outcome AND the drained queue.
      while (true) {
        await new Promise(function (resolve) { setTimeout(resolve, 25); });
        if (!ctrl.busy) {
          guard(j);
          var outcome = outcomeKey && ctrl[outcomeKey];
          if (outcomeKey && (!outcome || outcome === before ||
              (before && outcome.sequence === before.sequence))) fail(ctrl.message || '控制器未确认操作');
          if (outcome && outcome.result && outcome.result !== 'success' && outcome.result !== 'forge_failure')
            fail(outcome.message || String(outcome.result));
          return outcome;
        }
        if (Date.now() > deadline) { j.watchdogs++; markUncertain(j); fail('控制器操作超时；停止任务，禁止自动重发'); }
      }
    } finally { j.in_flight = 0; }
  }
  async function context(j) {
    var app = C.getApp(), revision = definitionsRevision(), cached = contextCache;
    if (j.kind === 'merc' && cached && cached.player === j.player && cached.session === j.session && cached.identity === j.identity &&
        cached.revision === revision && cached.ctx.app === app && cached.ctx.ctrl === j.controller &&
        cached.ctx.roster === j.roster && cached.ctx.port === j.controller.port) {
      guard(j);
      return cached.ctx;
    }
    var catalog = await app.loadCatalog(), rules = await app.loadCultivation(catalog);
    guard(j);
    await app.loadDestiny(rules);
    guard(j);
    var storeModule = module('StoreRules');
    var ctx = { app: app, roster: j.player.roster, ctrl: j.controller, port: j.controller.port,
      catalog: catalog, rules: rules, destiny: rules.destiny, stats: rules.formation,
      store: new storeModule.StoreRules(rules) };
    contextCache = { player: j.player, session: j.session, identity: j.identity, revision: definitionsRevision(), ctx: ctx };
    return ctx;
  }
  function definitionsRevision() {
    var session = C.getSession();
    return session && session.published && session.published.revision;
  }
  var talentRequestSequence = 0;
  function nextTalentRequestId() {
    var current = Number.isSafeInteger(talentRequestSequence) && talentRequestSequence >= 0 ? talentRequestSequence : 0;
    talentRequestSequence = current >= 2147483647 ? 1 : current + 1;
    return talentRequestSequence;
  }
  function readTalentReply(j, formation, requestId, body) {
    var wire = module('FormationTalentWire'), catalog = module('BattleV2TalentCatalog'), state = module('FormationTalentState');
    if (!wire || typeof wire.formationTalentReply !== 'function' || !catalog || !state)
      fail('测试服未加载阵容天赋协议模块');
    var parsed;
    try { parsed = wire.formationTalentReply('query_formation_talents_ret', body); }
    catch (error) { fail('阵容天赋回包校验失败：' + String(error && error.message || error)); }
    if (parsed.formationId !== formation || parsed.request_id !== requestId || parsed.operationId !== '')
      fail('阵容天赋回包不属于本次查询');
    if (parsed.result !== 0 || parsed.reason !== 'success') fail('阵容天赋查询未成功：' + parsed.reason);
    var expectedIds = Array.from(j.roster.order(formation)).sort(function (a, b) { return a - b; });
    if (expectedIds.length > 30 || parsed.memberIdsSorted.length !== expectedIds.length ||
        parsed.memberIdsSorted.some(function (id, i) { return id !== expectedIds[i]; }))
      fail('阵容天赋快照与当前阵型成员不一致');
    var validation = state.validateTalentRanks(parsed.ranks, parsed.pool);
    if (validation) fail('阵容天赋配点无效：' + validation);
    var usage = state.talentUsage(parsed.ranks, parsed.pool);
    var nodes = Object.keys(parsed.ranks).map(function (id) {
      var definition = catalog.talentDefinition(id), rank = parsed.ranks[id];
      if (!definition || !Number.isSafeInteger(rank) || rank < 1 || rank > definition.maxRank)
        fail('阵容天赋目录与等级不匹配：' + id);
      return { id: id, name: definition.name, branch: definition.branch, tier: definition.tier,
        rank: rank, max_rank: definition.maxRank, cost: definition.cost, schools: definition.schools };
    });
    return {
      formationId: parsed.formationId, rulesVersion: parsed.rulesVersion,
      memberRevision: parsed.memberRevision, buildRevision: parsed.buildRevision,
      memberIdsSorted: parsed.memberIdsSorted, pool: parsed.pool, ranks: parsed.ranks,
      used: usage.used, remaining: usage.remaining, nodes: nodes
    };
  }
  async function readTalents(j) {
    var formation = talentFid(j.payload.formationId === undefined ?
      (j.payload.fid === undefined ? j.roster.currentFormation : j.payload.fid) : j.payload.formationId);
    if (!talentSupport()) fail('当前测试服客户端未提供阵容天赋协议');
    var requestId = nextTalentRequestId();
    var body = await rpc(j, 'query_formation_talents', { formationId: formation, request_id: requestId }, true);
    return readTalentReply(j, formation, requestId, body);
  }
  function cultivationFingerprint(m) {
    return m && ['instance_id', 'template_id', 'exp', 'level', 'wakeup', 'weapon_lv',
      'is_open_artifact', 'artifact_lv', 'contract_lv', 'force_lv', 'ex_prop_type',
      'ex_prop_val', 'ex_prop_type_temp', 'ex_prop_val_temp'].map(function (k) { return m[k]; });
  }
  async function refresh(j) { await rpc(j, 'query_troop_info', {}); }
  function protectedState(ctx, target) {
    var ids = new Set(), formations = [];
    [1, 2, 3, 4, 5, 10, 11, 12, 31, 32].forEach(function (f) {
      if (f === target) return;
      var order = Array.from(ctx.roster.order(f));
      order.forEach(function (id) { if (id !== 1) ids.add(id); });
      formations.push({ fid: f, order: order, weapon: ctx.roster.weapon(f) });
    });
    var rows = Array.from(ids).map(function (id) { return ctx.roster.get(id); }).filter(Boolean);
    return { ids: ids, formations: formations, rows: JSON.stringify(rows.map(cultivationFingerprint)) };
  }
  function allFormationFingerprints(roster) {
    var out = {};
    [1, 2, 3, 4, 5, 10, 11, 12, 31, 32].forEach(function (f) {
      var nativeOrder = roster.order(f);
      if (!Array.isArray(nativeOrder) || !nativeOrder.includes(1)) fail('受保护阵型成员列表缺失：F' + f);
      var order = Array.from(nativeOrder), rows = order.map(function (id) {
        var row = roster.get(id), fingerprint = cultivationFingerprint(row);
        if (!row || !fingerprint || fingerprint.some(function (v) { return v === undefined; }))
          fail('受保护阵型成员资料缺失：F' + f + ' #' + id);
        return fingerprint;
      });
      var weapon = roster.weapon(f);
      if (!Number.isSafeInteger(weapon) || weapon < 0 || weapon > 12) fail('受保护阵型武器资料缺失：F' + f);
      out['f' + f] = { order: order, weapon: weapon, rows: rows };
    });
    return out;
  }
  function verifyProtected(ctx, saved) {
    saved.formations.forEach(function (f) {
      if (JSON.stringify(ctx.roster.order(f.fid)) !== JSON.stringify(f.order) || ctx.roster.weapon(f.fid) !== f.weapon)
        fail('受保护阵型发生变化：F' + f.fid);
    });
    if (JSON.stringify(Array.from(saved.ids).map(function (id) { return ctx.roster.get(id); }).filter(Boolean).map(cultivationFingerprint)) !== saved.rows)
      fail('受保护佣兵发生变化');
  }
  async function replenish(j, ctx, plan) {
    var missing = (plan.costs || []).filter(function (c) { return Number.isFinite(c.have) && c.have < c.amount; });
    if (!missing.length || j.payload.auto_restock === false) fail(plan.error || '养成报价不可执行');
    for (var cost of missing) {
      if (cost.soul || j.restocks >= 30) fail(plan.error || '补货达到上限或缺少佣兵魂石');
      await rpc(j, 'query_store_info', { time_stamp: 0 });
      var goods = ctx.store.findResource(ctx.port, cost.id);
      if (!goods) fail('商店没有所需资源：' + cost.id);
      var cap = goods.max_buy_count > 0 ? goods.max_buy_count - goods.already_buy_count : 500;
      var balance = ctx.port.resource('blood_diamond');
      var quantity = Math.min(j.kind === 'deploy' ? 500 : 200, cap,
        goods.price > 0 ? Math.floor(balance / goods.price) : 500);
      if (!(quantity >= 1)) fail('补货库存或血钻不足');
      var quote = ctx.store.quote(ctx.port, goods.id, quantity);
      if (quote.error) fail(quote.error);
      j.restocks++;
      await controllerCall(j, function () { ctx.ctrl.buyStore(quote, ctx.store); }, 'storeOutcome');
      var have = cost.soul ? ctx.roster.soulCount(cost.id) : ctx.port.resource(cost.key);
      if (!Number.isFinite(have) || have <= cost.have) fail('补货后资源未增加，停止重复购买');
    }
  }
  async function cultivate(j, ctx, id, action, option) {
    var plan = ctx.rules.quote(ctx.roster.get(id), action, ctx.port, option || 0);
    while (plan.error) {
      await replenish(j, ctx, plan);
      plan = ctx.rules.quote(ctx.roster.get(id), action, ctx.port, option || 0);
    }
    var before = JSON.stringify(cultivationFingerprint(ctx.roster.get(id)));
    var outcome = await controllerCall(j, function () { ctx.ctrl.cultivate(plan); }, 'cultivationOutcome');
    if (outcome && (outcome.instance !== id || outcome.action !== action)) fail('养成回包目标不匹配');
    if (outcome && outcome.result === 'success' && !(action === 'property' && option !== 1) &&
        before === JSON.stringify(cultivationFingerprint(ctx.roster.get(id)))) fail('养成成功回包未确认佣兵变化');
  }
  function nextGrowth(ctx, m, mode, slot, p) {
    var t = ctx.catalog.template(m.template_id);
    if (!t) fail('缺少佣兵模板：' + m.template_id);
    var wake = Math.min(5, Number(t.max_wakeup)), wc = washNames.indexOf(slot && slot.wash || p.wash || '');
    var requested = mode !== 'wash' ? undefined : (p.target !== undefined ? p.target : (p.value !== undefined ? p.value : p.min_value));
    var threshold = requested === undefined ? (wc === 4 ? 2 : 5) : Number(requested);
    if (mode === 'wash' && m.force_lv === 35 && m.ex_prop_type === wc && m.ex_prop_val >= threshold) return null;
    var growing = mode === 'deploy' || mode === 'grow' || mode === 'wash';
    if (growing && m.wakeup < wake) {
      if (m.level < 30) return ['level', 30];
      return ['wakeup', 0];
    }
    var level = mode === 'deploy' ? 30 : Math.min(100, ctx.rules.maxLevel(m));
    if (growing && mode !== 'wash' && m.level < level) return ['level', level];
    if (mode === 'gear' || mode === 'deploy') {
      if (m.weapon_lv >= 20 && t.have_artifact && !m.is_open_artifact)
        return ['artifact', ctx.port.resource('forge_ticket') >= 1 ? 1 : 0];
      if (m.weapon_lv < 30) {
        var extras = ctx.rules.tables.get('weapon_forge_extra') || [];
        var extra = extras.reduce(function (n, r) { return Math.max(n, Number(r.extra_chance) || 0); }, 0);
        return ['forge', p.max_forge_chance === false ? 0 : extra];
      }
      if (t.have_artifact_upgrade && m.is_open_artifact) {
        var artifacts = ctx.rules.artifactRows(m.template_id);
        if (!artifacts.length) fail('宝具升级配置缺失：' + m.template_id);
        if (m.artifact_lv < artifacts.length) return ['artifact', 0];
      }
    }
    if (mode === 'contract' || mode === 'deploy' || mode === 'grow_contract') {
      var maxContract = slot && Number.isInteger(slot.contract) ? Math.min(2, slot.contract) : 2;
      if (m.contract_lv < maxContract && ctx.rules.contractInfo(m.template_id, m.contract_lv + 1)) return ['contract', 0];
    }
    if (mode === 'wash' || mode === 'deploy') {
      if (!t.can_upgrade_force) {
        if (wc > 0) fail('佣兵不支持突破洗练：' + m.template_id);
        return null;
      }
      if (m.force_lv < 35) return ['force', 0];
      if (wc > 0 && (m.ex_prop_type !== wc || m.ex_prop_val < threshold)) {
        return ['property', m.ex_prop_type_temp === wc && m.ex_prop_val_temp >= threshold ? 1 : 0];
      }
    }
    return null;
  }
  async function train(j, ctx, ids, mode, slots, immutableIds) {
    var counts = { forge: 0, level: 0, contract: 0, property: 0, all: 0 };
    for (var index = 0; index < ids.length; index++) {
      var id = ids[index];
      var gearTouched = false;
      var forgeProgressShown = false;
      while (true) {
        guard(j);
        var m = ctx.roster.get(id);
        if (!m) fail('佣兵不存在：' + id);
        if (leader(m)) break;
        var next = nextGrowth(ctx, m, mode, slots && slots[index], j.payload);
        if (!next) break;
        if (immutableIds && immutableIds.has(id)) fail('受保护阵型共享佣兵未达标，拒绝养成：' + id);
        var a = next[0]; counts[a] = (counts[a] || 0) + 1; counts.all++;
        if (counts.forge > 2000 || counts.level > 6000 || counts.contract > 2000 || counts.property > 20000 || counts.all > 40000)
          fail('养成达到尝试上限');
        var forgeLevelBefore = a === 'forge' ? Number(m.weapon_lv) || 0 : 0;
        if (a !== 'forge') j.phase = mode + ':' + id + ':' + a;
        else if (!forgeProgressShown) {
          j.phase = mode + ':' + id + ':forge ' + forgeLevelBefore + '/30';
          forgeProgressShown = true;
        }
        await cultivate(j, ctx, id, a, next[1]);
        if (mode === 'gear' && (a === 'forge' || a === 'artifact')) gearTouched = true;
        if (a === 'forge') {
          var forgeLevelAfter = Number(ctx.roster.get(id).weapon_lv) || 0;
          var crossedMilestone = forgeLevelAfter > forgeLevelBefore &&
            (forgeLevelAfter >= 30 || Math.floor(forgeLevelAfter / 5) > Math.floor(forgeLevelBefore / 5));
          if (crossedMilestone) j.phase = mode + ':' + id + ':forge ' + forgeLevelAfter + '/30';
          else if (counts.forge % 5 === 0) j.phase = mode + ':' + id + ':forge ' + forgeLevelAfter + '/30 · 尝试' + counts.forge;
        }
      }
      // The controller ACK updates the task's model, but the visible mercenary
      // panel can keep its old troop snapshot until query_troop_info arrives.
      // Sync once per completed mercenary, rather than after every forge roll.
      if (mode === 'gear' && gearTouched) {
        j.phase = mode + ':' + id + ':同步面板';
        await refresh(j);
        j.phase = mode + ':' + id + ':forge ' + (Number(ctx.roster.get(id).weapon_lv) || 0) + '/30 · 同步面板完成';
      }
    }
    return counts;
  }
  function planDeploy(ctx, p, f, slots, saved, access) {
    var used = new Set(), planned = [];
    slots.forEach(function (slot, index) {
      var tid = Number(slot.id), existing = ctx.roster.all().filter(function (m) {
        return m.template_id === tid && !used.has(m.instance_id) &&
          !access.formationCandidateError(ctx.port, f, m.instance_id);
      });
      var selected = null;
      if (tid >= 99000001 && tid <= 99000006) {
        selected = existing.find(function (m) { return m.instance_id === 1; }) || null;
        if (!selected) fail('当前主角模板不匹配，不能招募主角');
        selected = { row: selected, tier: 1 };
      } else if (p.reuse !== false) {
        var ready = existing.filter(function (m) { return nextGrowth(ctx, m, 'deploy', slot, p) === null; });
        ready.sort(function (a, b) { return Number(!ctx.roster.order(f).includes(a.instance_id)) - Number(!ctx.roster.order(f).includes(b.instance_id)) || a.instance_id - b.instance_id; });
        if (ready.length) selected = { row: ready[0], tier: 1 };
        if (!selected && p.reuse_idle !== false) {
          var idle = existing.filter(function (m) { return !saved.ids.has(m.instance_id); });
          idle.sort(function (a, b) { return b.weapon_lv - a.weapon_lv || b.wakeup - a.wakeup || a.instance_id - b.instance_id; });
          if (idle.length) selected = { row: idle[0], tier: 2 };
        }
      }
      var row = selected && selected.row;
      if (row) used.add(row.instance_id);
      planned.push({ pos: index + 1, tid: tid, name: ctx.catalog.name(tid), wash: slot.wash || '',
        inst: row ? row.instance_id : 0, tier: selected ? selected.tier : 3,
        lv: row ? row.level : 0, wake: row ? row.wakeup : 0, wp: row ? row.weapon_lv : 0,
        art: row ? row.artifact_lv : 0, clv: row ? row.contract_lv : 0, flv: row ? row.force_lv : 0,
        ex_type: row ? row.ex_prop_type : 0, ex_val: row ? row.ex_prop_val : 0 });
    });
    return planned;
  }
  async function deploy(j) {
    var p = j.payload, f = fid(p.fid), slots = p.slots;
    if (!Array.isArray(slots) || !slots.length || slots.length > 30) fail('阵容槽位必须为 1..30');
    slots.forEach(function (s) {
      if (!s || !Number.isSafeInteger(Number(s.id)) || Number(s.id) <= 0 ||
          (s.wash && washNames.indexOf(s.wash) < 1) ||
          (s.contract !== undefined && (!Number.isInteger(s.contract) || s.contract < 0 || s.contract > 2))) fail('佣兵模板、契约或洗练属性无效');
    });
    var weapon = p.weapon_id === undefined ? p.weapon : p.weapon_id;
    if (weapon !== undefined && (!Number.isSafeInteger(Number(weapon)) || Number(weapon) < 0 || Number(weapon) > 12)) fail('主角武器编号无效');
    if (p.setup_runes && (!Array.isArray(p.runes) || p.runes.length !== 5)) fail('需要恰好五枚符文');
    await refresh(j);
    var ctx = await context(j);
    if (slots.length > ctx.roster.capacity) fail('超过当前阵容容量');
    slots.forEach(function (s) { if (!ctx.catalog.template(Number(s.id))) fail('缺少佣兵模板：' + s.id); });
    var access = module('FormationAccess'), error = access.formationEditError(ctx.port, f);
    if (error) fail(error);
    var saved = protectedState(ctx, f), planned = planDeploy(ctx, p, f, slots, saved, access);
    var planStats = { reused_tier1: 0, reused_tier2: 0, recruited_tier3: 0 };
    planned.forEach(function (row) { planStats[row.tier === 1 ? 'reused_tier1' : row.tier === 2 ? 'reused_tier2' : 'recruited_tier3']++; });
    var runeCount = 0;
    if (p.dry_run === true) {
      if (p.setup_runes === true) {
        if (!Array.isArray(p.runes) || p.runes.length !== 5) fail('需要恰好五枚符文');
        runeCount = (await runeInfo(j)).rune_list.length;
      }
      return { plan: planned, stats: planStats, rune_list_len: runeCount, read_only: true };
    }
    var ids = [];
    for (var entry of planned) {
      var m = entry.inst ? ctx.roster.get(entry.inst) : null;
      if (m && (m.template_id !== entry.tid || access.formationCandidateError(ctx.port, f, m.instance_id))) fail('部署计划实例状态已变化');
      if (!m) {
        var lib = module('MercenaryLibrary'), before = new Set(ctx.roster.all().map(function (r) { return r.instance_id; }));
        var recruit = lib.libraryPlan(ctx.port, ctx.rules, entry.tid, 'recruit');
        while (recruit.error) { await replenish(j, ctx, recruit); recruit = lib.libraryPlan(ctx.port, ctx.rules, entry.tid, 'recruit'); }
        await controllerCall(j, function () { ctx.ctrl.library(recruit, ctx.rules); }, 'libraryOutcome');
        m = ctx.roster.all().find(function (r) { return r.template_id === entry.tid && !before.has(r.instance_id); });
        if (!m) fail('招募回包未确认新实例');
      }
      ids.push(m.instance_id);
    }
    var used = new Set(ids);
    var begin = Date.now(); j.phase = 'formation';
    // Replace unwanted members before resting, so a nonempty formation never becomes empty.
    for (var id of ids) {
      var order = Array.from(ctx.roster.order(f));
      if (order.includes(id)) continue;
      var unwanted = order.find(function (n) { return !used.has(n); });
      if (unwanted !== undefined) await controllerCall(j, function () { ctx.ctrl.replace(f, unwanted, id); });
      else await controllerCall(j, function () { ctx.ctrl.insert(f, id, ctx.roster.order(f).length + 1); });
      if (!ctx.roster.order(f).includes(id)) fail('阵容成员替换未生效');
    }
    for (var old of Array.from(ctx.roster.order(f))) {
      if (!used.has(old)) await controllerCall(j, function () { ctx.ctrl.rest(f, old); });
    }
    await controllerCall(j, function () { ctx.ctrl.reorder(f, ids); });
    if (JSON.stringify(ctx.roster.order(f)) !== JSON.stringify(ids)) fail('阵容排序未生效');
    var phase = { formation: (Date.now() - begin) / 1000, train: 0, runes: 0 };
    begin = Date.now();
    if (p.full_auto !== false) await train(j, ctx, ids, 'deploy', slots, saved.ids);
    phase.train = (Date.now() - begin) / 1000;
    if (weapon !== undefined && ctx.roster.weapon(f) !== Number(weapon)) {
      weapon = Number(weapon);
      var equip = ctx.destiny.quote(ctx.port, 'equip', weapon, f);
      if (equip.error) fail(equip.error);
      await controllerCall(j, function () { ctx.ctrl.destiny(equip, ctx.destiny); }, 'destinyOutcome');
      if (ctx.roster.weapon(f) !== weapon) fail('主角武器未生效');
    }
    begin = Date.now();
    if (p.setup_runes && Array.isArray(p.runes) && p.runes.length === 5) await switchRunes(j);
    phase.runes = (Date.now() - begin) / 1000;
    await controllerCall(j, function () { ctx.ctrl.switchFormation(f); });
    if (ctx.roster.currentFormation !== f) fail('活动阵型切换未生效');
    verifyProtected(ctx, saved);
    var stats = ctx.stats.calculate(ctx.port, f, undefined, ctx.port.now ? ctx.port.now() : Date.now() / 1000);
    if (stats.propertyError || !stats.properties) fail(stats.propertyError || '阵型属性计算失败');
    return { base_stats: stats.properties, stats: Object.assign({}, planStats, { packets: j.packets, watchdogs: j.watchdogs }), phase_sec: phase };
  }
  async function runeInfo(j) {
    var data;
    try { data = await rpc(j, 'query_rune_loadouts', {}); }
    catch (e) {
      guard(j);
      // Only an unsupported query may fall back; never retry an ambiguous mutation.
      if (!/unsupported|unknown|not.supported|未支持|不存在/i.test(String(e.message || e))) throw e;
      data = await rpc(j, 'query_rune_info', {});
    }
    if (!Array.isArray(data.rune_list)) fail('符文背包未同步');
    if (!Array.isArray(data.rune_loadouts)) {
      var slots = [0, 0, 0, 0, 0];
      data.rune_list.forEach(function (r) { if (r.equip_pos > 0) slots[r.equip_pos - 1] = r.rune_id; });
      data = Object.assign({}, data, { loadout_index: 1, rune_loadouts: [{ index: 1, slots: slots }], legacy: true });
    }
    validateRunes(data);
    return clone(data);
  }
  function validateRunes(info) {
    if (!Array.isArray(info.rune_list) || !Array.isArray(info.rune_loadouts) || (!info.legacy && info.rune_loadouts.length !== 3) || !Number.isInteger(info.loadout_index) ||
        info.loadout_index < 1 || info.loadout_index > info.rune_loadouts.length) fail('符文活动页无效');
    var byId = new Map();
    info.rune_list.forEach(function (r) {
      if (!r || !Number.isSafeInteger(r.rune_id) || r.rune_id < 1 || byId.has(r.rune_id) ||
          !Number.isSafeInteger(r.template_id) || r.template_id < 1 || !Number.isInteger(r.level) || r.level < 1 ||
          !Number.isSafeInteger(r.exp) || r.exp < 0 || !Number.isInteger(r.equip_pos) || r.equip_pos < 0 || r.equip_pos > 5)
        fail('符文实例数据无效');
      byId.set(r.rune_id, r);
    });
    info.rune_loadouts.forEach(function (p, index) {
      if (!p || p.index !== index + 1 || !Array.isArray(p.slots) || p.slots.length !== 5 ||
          p.slots.some(function (id) { return id !== 0 && !byId.has(id); }) ||
          new Set(p.slots.filter(Boolean)).size !== p.slots.filter(Boolean).length) fail('符文页槽位无效');
    });
    var active = activePage(info);
    info.rune_list.forEach(function (r) {
      if (r.equip_pos !== active.slots.indexOf(r.rune_id) + 1) fail('符文活动页与装备位置不同步');
      if (!info.legacy) {
        var pages = info.rune_loadouts.filter(function (p) { return p.slots.includes(r.rune_id); }).map(function (p) { return p.index; });
        if (typeof r.locked !== 'boolean' || JSON.stringify(pages) !== JSON.stringify(r.equipped_loadouts)) fail('符文锁定或配装保护数据无效');
      }
    });
  }
  function activePage(info) {
    var page = info.rune_loadouts[info.loadout_index - 1];
    if (!page || !Array.isArray(page.slots) || page.slots.length !== 5) fail('活动符文页无效');
    return page;
  }
  function runeProtected(info, r) {
    return r.locked !== false || (!info.legacy && !Array.isArray(r.equipped_loadouts)) ||
      (r.equipped_loadouts || []).length > 0 || r.equip_pos > 0 ||
      info.rune_loadouts.some(function (p) { return p.slots.includes(r.rune_id); });
  }
  function runeTemplate(tid) {
    var table = C.getTable('rune'), rows = Array.isArray(table) ? table : table && table.rows;
    var row = rows && rows.find(function (r) { return Number(r.ID) === Number(tid); });
    if (!row) fail('符文配置未加载：' + tid);
    return row;
  }
  async function switchRunes(j) {
    var targets = j.payload.runes;
    if (!Array.isArray(targets) || targets.length !== 5) fail('需要恰好五枚符文');
    targets = targets.map(function (r) { var id = Number(Array.isArray(r) ? r[0] : (typeof r === 'object' ? r.id : r));
      if (!Number.isSafeInteger(id) || id <= 0) fail('符文模板无效'); return id; });
    var info = await runeInfo(j), initial = clone(info), pageIndex = info.loadout_index;
    var chosen = new Array(5), used = new Set(), page = activePage(info), exchanges = [];
    // Reserve every suitable equipped rune before allocating any spare copies/donors.
    targets.forEach(function (tid, pos) {
      var r = info.rune_list.find(function (x) { return x.rune_id === page.slots[pos] && x.template_id === tid && x.level >= 20; });
      if (r) { chosen[pos] = r.rune_id; used.add(r.rune_id); }
    });
    // Reserve equipped matches even when the requested order differs, then all
    // other Lv20 targets, before a surplus Lv20 rune may become a donor.
    [true, false].forEach(function (equippedOnly) {
      targets.forEach(function (tid, pos) {
        if (chosen[pos]) return;
        var r = info.rune_list.find(function (x) { return x.template_id === tid && x.level >= 20 &&
          !used.has(x.rune_id) && (!equippedOnly || page.slots.includes(x.rune_id)); });
        if (r) { chosen[pos] = r.rune_id; used.add(r.rune_id); }
      });
    });
    targets.forEach(function (tid, pos) {
      if (chosen[pos]) return;
      var r = info.rune_list.find(function (x) { return x.template_id === tid && !used.has(x.rune_id) && !runeProtected(info, x); });
      if (!r) fail('缺少可用符文副本：' + tid);
      chosen[pos] = r.rune_id; used.add(r.rune_id);
    });
    chosen.forEach(function (id) {
      var target = info.rune_list.find(function (r) { return r.rune_id === id; });
      if (target.level >= 20) return;
      var template = runeTemplate(target.template_id);
      var donor = info.rune_list.find(function (r) {
        if (used.has(r.rune_id) || r.level !== 20 || runeProtected(info, r)) return false;
        var t = runeTemplate(r.template_id);
        return Number(t.quality) === Number(template.quality) && Number(t.type) !== 1 && Number(template.type) !== 1;
      });
      if (!donor) fail('缺少未装备、未锁定的同品质 Lv20 交换符文：' + target.template_id);
      used.add(donor.rune_id); exchanges.push({ target: target, donor: donor });
    });
    if (exchanges.length) {
      var balance = j.controller.port.resource('blood_diamond'), totalCost = 0;
      exchanges.forEach(function (pair) {
        var quality = Number(runeTemplate(pair.target.template_id).quality);
        var price = (info.rune_exchange_info || []).find(function (r) { return r.quality === quality; });
        if (!price || !Number.isSafeInteger(price.cost) || price.cost < 0) fail('符文转换价格未同步');
        totalCost += price.cost;
      });
      if (!Number.isSafeInteger(totalCost) || !Number.isSafeInteger(balance) || balance < totalCost) fail('符文转换血钻不足');
    }
    for (var pair of exchanges) {
      if (info.loadout_index !== pageIndex || j.player.runeControlPending) fail('符文活动页发生变化或仍在同步');
      var target = pair.target, donor = pair.donor;
      var reply = await rpc(j, 'rune_exchange', { rune_id: target.rune_id, rune_id2: donor.rune_id });
      if (reply.rune_id !== target.rune_id || reply.rune_id2 !== donor.rune_id) fail('符文交换回包目标不匹配');
      var previous = info; info = await runeInfo(j);
      var a = info.rune_list.find(function (r) { return r.rune_id === target.rune_id; });
      var b = info.rune_list.find(function (r) { return r.rune_id === donor.rune_id; });
      if (!a || !b || a.template_id !== target.template_id || b.template_id !== donor.template_id ||
          a.level !== donor.level || a.exp !== donor.exp || b.level !== target.level || b.exp !== target.exp ||
          info.rune_list.length !== previous.rune_list.length) fail('符文等级经验交换校验失败');
      await rpc(j, 'query_resource_list', {});
    }
    for (var i = 0; i < 5; i++) {
      if (info.loadout_index !== pageIndex || j.player.runeControlPending) fail('符文活动页发生变化或仍在同步');
      if (activePage(info).slots[i] !== chosen[i]) {
        var equipped = await rpc(j, 'equip_rune', { rune_id: chosen[i], equip_pos: i + 1 });
        if (equipped.rune_id !== chosen[i] || equipped.equip_pos !== i + 1) fail('符文装备回包目标不匹配');
        info = await runeInfo(j);
        if (activePage(info).slots[i] !== chosen[i]) fail('符文装备未生效');
      }
    }
    if (info.loadout_index !== pageIndex || new Set(chosen).size !== 5) fail('符文页或实例重复');
    var inventory = initial.rune_list.map(function (r) { return r.rune_id; }).sort(function (a, b) { return a - b; });
    if (JSON.stringify(inventory) !== JSON.stringify(info.rune_list.map(function (r) { return r.rune_id; }).sort(function (a, b) { return a - b; })))
      fail('符文库存实例发生变化');
    var experience = function (list) { return list.reduce(function (sum, r) { return sum + Number(r.exp); }, 0); };
    var levels = function (list) { return list.map(function (r) { return r.level; }).sort(function (a, b) { return a - b; }); };
    if (experience(initial.rune_list) !== experience(info.rune_list) ||
        JSON.stringify(levels(initial.rune_list)) !== JSON.stringify(levels(info.rune_list))) fail('符文总经验或等级集合发生变化');
    initial.rune_loadouts.forEach(function (p, i) {
      if (i !== pageIndex - 1 && (!info.rune_loadouts[i] || JSON.stringify(p.slots) !== JSON.stringify(info.rune_loadouts[i].slots))) fail('受保护符文页发生变化');
    });
    initial.rune_list.filter(function (r) { return runeProtected(initial, r); }).forEach(function (r) {
      var after = info.rune_list.find(function (x) { return x.rune_id === r.rune_id; });
      if (!after || after.level !== r.level || after.exp !== r.exp || after.locked !== r.locked) fail('受保护符文等级经验改变');
    });
    chosen.forEach(function (id, i) {
      var r = info.rune_list.find(function (x) { return x.rune_id === id; });
      if (activePage(info).slots[i] !== id || r.template_id !== targets[i] || r.level < 20) fail('五符文最终校验失败');
    });
    return { runes: chosen, loadout_index: pageIndex };
  }
  async function merc(j) {
    await refresh(j);
    var ctx = await context(j), mode = j.payload.mode, f = ctx.roster.currentFormation;
    var ids = mode === 'gear' || mode === 'grow' ? ctx.roster.all().map(function (m) { return m.instance_id; }) : Array.from(ctx.roster.order(f));
    var skipped = [];
    if (mode === 'wash') ids = ids.filter(function (id) {
      var m = ctx.roster.get(id), t = m && ctx.catalog.template(m.template_id);
      if (m && !leader(m) && t && (!t.can_upgrade_force || Number(t.max_wakeup) < 5)) {
        skipped.push(id); note(j, '跳过不支持五觉突破的佣兵：' + id); return false;
      }
      return true;
    });
    var result = await train(j, ctx, ids, mode);
    if (mode === 'grow') result.contract = await train(j, ctx, Array.from(ctx.roster.order(f)), 'grow_contract');
    if (skipped.length) { result.skipped = skipped; result.partial = true; }
    return result;
  }
  async function battle(j) {
    var p = j.payload, f = fid(p.fid === undefined ? j.player.roster.currentFormation : p.fid);
    var uid = String(p.user_id === undefined ? p.uid || '' : p.user_id);
    if (!uid || uid.length > 128 || /\s|[\x00-\x1f]/.test(uid)) fail('好友 ID 无效');
    if ([j.player.ownId, j.session.playerId, j.controller.port.userId && j.controller.port.userId()].some(function (id) {
      return id !== undefined && id !== null && uid === String(id);
    })) fail('不能挑战自己');
    var limit = Number(p.count === undefined ? (p.rounds === undefined ? (p.total === undefined ? 1 : p.total) : p.rounds) : p.count);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000) fail('挑战次数必须为 1..100000');
    var friends = await rpc(j, 'query_social_info', {});
    if (!Array.isArray(friends.friends) || !friends.friends.some(function (r) { return r.user_id === uid; })) fail('目标不在好友列表');
    if (j.player.roster.currentFormation !== f) await controllerCall(j, function () { j.controller.switchFormation(f); });
    if (j.player.roster.currentFormation !== f) fail('挑战阵型切换未生效');
    j.phase = 'battle';
    var battleDay = Math.floor(((j.controller.port && j.controller.port.now ? j.controller.port.now() : Date.now() / 1000) + 28800) / 86400);
    for (var i = 0; i < limit; i++) {
      guard(j);
      var social = j.player.module('query_social_info_ret');
      if (social && Array.isArray(social.friends) && !social.friends.some(function (r) { return r.user_id === uid; })) fail('好友关系已改变');
      if (Math.floor(((j.controller.port && j.controller.port.now ? j.controller.port.now() : Date.now() / 1000) + 28800) / 86400) !== battleDay)
        fail('游戏日期已改变，请重新启动挑战');
      var body = await rpc(j, 'challenge_friend', { user_id: uid });
      if (body.user_id !== uid || typeof body.is_winner !== 'boolean') fail('挑战回包 UID／布尔胜负无效');
      if (typeof body.leader_name !== 'string' || !Array.isArray(body.template_id_list) || !body.template_id_list.length ||
          body.template_id_list.length > 30 || body.template_id_list.some(function (id) { return !Number.isSafeInteger(id) || id <= 0; })) fail('挑战回包阵容无效');
      var parser = module('BattlePayload');
      if (!parser || typeof parser.parseBattlePayload !== 'function') fail('战报校验器未就绪');
      if (!parser.parseBattlePayload(body, body.is_winner ? 'win' : 'lose')) fail('挑战战报校验失败');
      if (!j.sample) j.sample = clone(body);
      if (body.is_winner) j.wins++; else j.losses++;
      await new Promise(function (resolve) { setTimeout(resolve, 0); });
    }
    return { wins: j.wins, losses: j.losses, in_flight: 0, sample: j.sample };
  }
  function snapshot(p) {
    if (!C.ensureReady()) return { ok: false, incomplete: ['游戏尚未就绪'] };
    var player = C.getPlayer(), roster = player.roster, f = fid(p.fid === undefined ? roster.currentFormation : p.fid);
    var needsExtended = p.include_bag === true || p.include_protected === true;
    if (needsExtended && (owner || C.getApp().liveRoster.busy || player.runeControlPending))
      return { ok: false, err: '状态仍在同步' };
    var issues = [], cache = contextCache && contextCache.player === player && contextCache.session === C.getSession() &&
      contextCache.identity === identity() && contextCache.revision === definitionsRevision() ? contextCache.ctx : null;
    var out = { name: '实机阵型F' + f + '快照', cur_fid: roster.currentFormation, capabilities: {
      deploy_dry_run: true, deploy_reuse_options: true, job_request_id: true, formation_talents: talentSupport()
    }, weapon: roster.weapon(f), weapon_id: roster.weapon(f), runes: [], slots: [] };
    if (owner || C.getApp().liveRoster.busy || player.runeControlPending) issues.push('写入或符文同步未完成');
    if (!C.isInWorld()) issues.push('游戏连接未就绪');
    if (!roster.ready || roster.issue(f)) issues.push(roster.issue(f) || '佣兵阵容未同步');
    var table = C.getTable('mercenary'), rows = Array.isArray(table) ? table : table && table.rows;
    Array.from(roster.order(f)).forEach(function (id) {
      var m = roster.get(id);
      if (!m) { issues.push('佣兵实例缺失：' + id); return; }
      var t = rows && rows.find(function (r) { return Number(r.ID) === m.template_id; });
      out.slots.push({ id: m.template_id, name: cache ? cache.catalog.name(m.template_id) : (t && t.name || String(m.template_id)),
        wash: leader(m) ? '' : washNames[m.ex_prop_type] || '', contract: m.contract_lv });
    });
    if (out.slots.length !== 30) issues.push('阵容不是完整30人');
    var info = player.module('query_rune_loadouts_ret');
    try {
      if (!info) fail('符文活动页未同步');
      validateRunes(info);
      activePage(info).slots.forEach(function (id) {
        var r = info.rune_list.find(function (x) { return x.rune_id === id; });
        if (r) out.runes.push([r.template_id, r.level]); else issues.push('活动页存在空符文槽');
      });
    } catch (e) { issues.push(String(e.message || e)); }
    if (cache) {
      try {
        var stats = cache.stats.calculate(cache.port, f, undefined, cache.port.now ? cache.port.now() : Date.now() / 1000);
        if (stats.propertyError || stats.powerError || !stats.properties) fail(stats.propertyError || stats.powerError || '属性缺失');
        out.stats_override = Object.assign({}, stats.properties, { max_bp: stats.power });
        var title = cache.stats.titleProperties(cache.port, cache.port.now ? cache.port.now() : Date.now() / 1000);
        out.title_bonus = Object.assign({}, title.properties, { bp: title.power });
      } catch (e) { issues.push(String(e.message || e)); }
    } else issues.push('养成／阵型规则尚未加载');
    try {
      var research = C.getApp().researchRules;
      if (research && research.promise) research = null;
      if (research && typeof research.track === 'function') {
        out.cultivation = Array.from({ length: 6 }, function (_, i) {
          return [1, 2].map(function (coefficient) {
            var track = research.track(C.getApp().liveRoster.port, i + 1, coefficient);
            if (!track || !Number.isFinite(track.percent)) fail('研究百分比未同步'); return track.percent;
          });
        });
      } else {
        var state = player.module('query_cultivation_info_ret'), researchTable = C.getTable('cultivation');
        var tracks = Array.isArray(researchTable) ? researchTable : researchTable && researchTable.rows;
        if (!state || !Array.isArray(state.cultivation_states) || state.cultivation_states.length !== 6 || !tracks) fail('研究百分比未同步');
        var ResearchRules = module('ResearchRules').ResearchRules;
        if (!cache || !ResearchRules) fail('研究规则未加载');
        var rules = new ResearchRules(cache.rules, { rows: tracks }, {});
        out.cultivation = state.cultivation_states.map(function (_, i) {
          return [1, 2].map(function (key) {
            var track = rules.track(cache.port, i + 1, key);
            if (!track || !Number.isFinite(track.percent)) fail('研究配置缺失'); return track.percent;
          });
        });
      }
    } catch (e) { delete out.cultivation; issues.push(String(e.message || e)); }
    if (needsExtended) {
      try {
        if (!cache) fail('养成／阵型规则尚未加载');
        if (p.include_protected === true) out.protected_formations = allFormationFingerprints(roster);
        if (p.include_bag === true) {
          var info = player.module('query_rune_loadouts_ret') || player.module('query_rune_info_ret');
          if (!info) fail('符文活动页未同步');
          validateRunes(info);
          var bagTable = C.getTable('rune_bag_buy'), bagRows = Array.isArray(bagTable) ? bagTable : bagTable && bagTable.rows;
          var bagRow = bagRows && bagRows.find(function (r) { return Number(r.ID) === Number(info.rune_bag_level); });
          var bagCap = Number(bagRow && bagRow.capacity);
          if (!Number.isSafeInteger(bagCap) || bagCap < 1) fail('符文容量配置尚未加载');
          var counts = {}, equipped = [], lv20 = 0;
          info.rune_list.forEach(function (r) { counts[String(r.template_id)] = (counts[String(r.template_id)] || 0) + 1; if (r.level >= 20) lv20++; });
          activePage(info).slots.forEach(function (id) {
            if (!id) return;
            var r = info.rune_list.find(function (x) { return x.rune_id === id; });
            if (!r) fail('活动符文页引用不存在的实例');
            equipped.push({ tid: r.template_id, lv: r.level });
          });
          var currentStats = cache.stats.calculate(cache.port, roster.currentFormation, undefined,
            cache.port.now ? cache.port.now() : Date.now() / 1000);
          if (currentStats.propertyError || !currentStats.properties || ['speed', 'defense', 'dodge', 'authority'].some(function (k) {
            return !Number.isSafeInteger(currentStats.properties[k]);
          })) fail(currentStats.propertyError || '当前阵型四项属性未同步');
          out.bag = { cur_fid: roster.currentFormation, cur_stats: Object.assign({}, currentStats.properties),
            bag_used: info.rune_list.length, bag_cap: bagCap, lv20_total: lv20, counts: counts, equipped: equipped };
        }
      } catch (e) {
        return { ok: false, err: String(e.message || e) };
      }
    }
    if (issues.length) {
      if (needsExtended) return { ok: false, err: issues.join('; ') };
      out.incomplete = issues;
    }
    return out;
  }
  var friendsRead = null, friendsCache = null, friendQueries = new Map();
  function validFriendTroop(body, uid) {
    if (!body || body.user_id !== uid || body.result !== 'success' ||
        !Array.isArray(body.template_id_list) || !body.template_id_list.length || body.template_id_list.length > 30 ||
        body.template_id_list.some(function (id) { return !Number.isSafeInteger(id) || id <= 0; }) ||
        !Number.isSafeInteger(body.battle_point) || body.battle_point < 0 ||
        ['speed', 'defense', 'dodge', 'authority'].some(function (key) { return !Number.isSafeInteger(body[key]); }))
      fail('好友阵容回包资料不完整');
    return body;
  }
  function friendTroop(p) {
    var uid = p && p.user_id;
    if (typeof uid !== 'string' || !uid || uid.length > 128 || /\s|[\x00-\x1f]/.test(uid))
      return { ok: false, err: '好友 ID 无效' };
    var player = C.getPlayer(), session = C.getSession(), who = identity(), key = who + ':' + uid;
    Array.from(friendQueries.entries()).forEach(function (entry) {
      if (entry[1].player !== player || entry[1].session !== session || entry[1].identity !== who) friendQueries.delete(entry[0]);
    });
    var item = friendQueries.get(key);
    if (item && item.done) {
      friendQueries.delete(key);
      return item.error ? { ok: false, err: item.error } : { troop: clone(item.reply) };
    }
    if (!item) {
      var result = start('friend_read', { user_id: uid }, async function (j) {
        var social = await rpc(j, 'query_social_info', {});
        if (!Array.isArray(social.friends) || !social.friends.some(function (row) { return row && row.user_id === uid; }))
          fail('目标不在好友列表');
        var body = await rpc(j, 'query_friend_troop', { user_id: uid, reason: 0 });
        validFriendTroop(body, uid);
        guard(j);
        return body;
      });
      if (!result.ok) return { ok: false, err: result.err || '好友查询无法启动' };
      item = { player: player, session: session, identity: who, job: jobs.friend_read, done: false, reply: null, error: '' };
      friendQueries.set(key, item);
      while (friendQueries.size > 32) friendQueries.delete(friendQueries.keys().next().value);
      var jobRef = item.job;
      (async function waitFriend() {
        while (!jobRef.done) await new Promise(function (resolve) { setTimeout(resolve, 25); });
        if (C.getPlayer() !== player || C.getSession() !== session || identity() !== who) { friendQueries.delete(key); return; }
        item.done = true;
        if (jobRef.ok) item.reply = jobRef.result;
        else item.error = jobRef.err || '好友阵容查询失败';
      })();
    }
    return { pending: true };
  }
  C.ops.pvp_friends = function (p) {
    if (!C.ensureReady()) return [];
    if (p && Object.prototype.hasOwnProperty.call(p, 'user_id')) return friendTroop(p);
    var player = C.getPlayer(), session = C.getSession();
    var who = identity();
    if (friendsCache && friendsCache.player === player && friendsCache.session === session && friendsCache.identity === who &&
        Date.now() - friendsCache.time < 2000) return clone(friendsCache.value);
    if (!friendsRead) {
      friendsRead = Promise.resolve().then(function () { return C.rpc('query_social_info', {}); }).then(function (env) {
        var data = env && env.body || env;
        if (C.getPlayer() !== player || C.getSession() !== session || identity() !== who) return;
        if (!data || !Array.isArray(data.friends)) fail('好友列表回包缺失');
        if (data.result && data.result !== 'success') fail(data.result);
        friendsCache = { player: player, session: session, identity: who, time: Date.now(), value:
          (data.friends || []).map(function (r) { return { uid: r.user_id, name: r.name }; }) };
      }).catch(function (e) { if (C.log) C.log('好友列表刷新失败：' + String(e.message || e)); })
        .finally(function () { friendsRead = null; });
    }
    var social = player.module('query_social_info_ret');
    return social && Array.isArray(social.friends) ? social.friends.map(function (r) { return { uid: r.user_id, name: r.name }; }) : [];
  };
  function jobStatus(kind, p) { var match = matchedJob(kind, p); return match.error || status(match.job); }
  C.ops.pvp_deploy_start = function (p) { return start('deploy', p, deploy); };
  C.ops.pvp_deploy_status = function (p) { return jobStatus('deploy', p); };
  C.ops.pvp_deploy_cleanup = function (p) { return stop('deploy', p); };
  C.ops.pvp_runes_start = function (p) { return start('runes', p, switchRunes); };
  C.ops.pvp_runes_status = function (p) { return jobStatus('runes', p); };
  C.ops.pvp_runes_cleanup = function (p) { return stop('runes', p); };
  C.ops.pvp_battle_start = function (p) { return start('battle', p, battle); };
  C.ops.pvp_battle_status = function (p) { return jobStatus('battle', p); };
  C.ops.pvp_battle_stop = function (p) { return stop('battle', p); };
  C.ops.pvp_talents_start = function (p) { return start('talents', p, readTalents); };
  C.ops.pvp_talents_status = function (p) { return jobStatus('talents', p); };
  C.ops.pvp_talents_cleanup = function (p) { return stop('talents', p); };
  ['gear', 'grow', 'contract', 'wash'].forEach(function (mode) {
    C.ops['start_merc_' + mode] = function (p) {
      var payload = Object.assign({}, p, { mode: mode });
      if (!payload.wash && payload.prop) payload.wash = payload.prop;
      if (mode === 'wash' && typeof payload.wash === 'number') payload.wash = washNames[payload.wash];
      if (mode === 'wash' && washNames.indexOf(payload.wash) < 1) return false;
      var requested = payload.target !== undefined ? payload.target : (payload.value !== undefined ? payload.value : payload.min_value);
      if (mode === 'wash' && requested !== undefined && (!Number.isFinite(Number(requested)) || Number(requested) < 0 ||
          Number(requested) > (payload.wash === 'authority' ? 2 : 5))) return false;
      var accepted = start('merc', payload, merc);
      return payload.request_id === undefined ? accepted.ok : accepted;
    };
  });
  C.ops.merc_step = function (p) {
    var match = matchedJob('merc', p);
    if (match.error) return Object.assign(match.error, { wait: false, error: true, partial: false, message: match.error.err, delaySeconds: 0.05 });
    var s = status(match.job);
    return Object.assign(s, { wait: !s.done, error: !!s.err, partial: !!(s.result && s.result.partial),
      message: s.err || s.phase, delaySeconds: 0.05 });
  };
  C.ops.merc_cleanup = function (p) { return stop('merc', p); };
  C.ops.pvp_snapshot = function (p) { return snapshot(p || {}); };
  C.pvpStartMatches = function (op, payload) {
    var kind = /^pvp_deploy_start$/.test(op) ? 'deploy' : /^pvp_runes_start$/.test(op) ? 'runes' :
      /^pvp_battle_start$/.test(op) ? 'battle' : /^pvp_talents_start$/.test(op) ? 'talents' :
      /^start_merc_/.test(op) ? 'merc' : '';
    var id = payload && payload.request_id, j = kind && jobs[kind];
    return !!(j && typeof id === 'string' && id && j.request_id === id);
  };
  C.cancelPvpTask = function () { if (owner) stop(owner.kind); };
  // Prewarm rule objects and read snapshots once per live player. All writes still go through the owner gate.
  C.tickHandlers = C.tickHandlers || [];
  var warmPlayer = null, warmSession = null, warmRevision, warmAfter = 0;
  C.tickHandlers.push(function () {
    if (owner || !C.ensureReady() || !C.isInWorld() || Date.now() < warmAfter ||
        (warmPlayer === C.getPlayer() && warmSession === C.getSession() && warmRevision === definitionsRevision())) return;
    if (!C.getApp().liveRoster || C.getApp().liveRoster.busy) return;
    var player = C.getPlayer();
    var accepted = start('warm', {}, async function (j) {
      await context(j);
      ['rune', 'mercenary', 'cultivation'].forEach(function (name) { C.getTable(name); });
      for (var command of ['query_troop_info', 'query_user_base_info', 'query_destiny_weapon',
        'query_weapon_star_info', 'query_title', 'query_cultivation_info', 'query_social_info'])
        await rpc(j, command, {});
      await runeInfo(j);
      warmPlayer = player; warmSession = j.session; warmRevision = definitionsRevision();
      return {};
    });
    if (accepted.ok) warmAfter = Date.now() + 10000;
  });
})();
