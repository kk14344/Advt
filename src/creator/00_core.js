(function () {
  'use strict';
  var C = window.__MWA_CREATOR = window.__MWA_CREATOR || {};
  C.VERSION = '1.1.10';
  C.ops = C.ops || {};
  C.tickHandlers = C.tickHandlers || [];
  C.logs = C.logs || []; C.logSeq = C.logSeq || 0; C.logEpoch = C.logEpoch || (Date.now() % 2147483646 + 1);
  C.auditRows = C.auditRows || []; C.auditSeq = C.auditSeq || 0;
  C.tables = C.tables || {}; C.tableLoads = {};
  C.DEFAULTS = {
    autoMine: true,
    autoGolem: true,
    autoBoss: true,
    autoEnter: true,
    refuseEvents: true,
    autoChest: false,
    autoChest40: true,
    autoChest41: true,
    autoChest42: true,
    autoChest43: true,
    autoChest44: false,
    autoChest45: true,
    autoChest48: true,
    waitNightmareCooldown: false,
    autoCaveBoss: false,
    useTntOnLong: false,
    autoMiningTnt: true,
    miningTntMinSaving: 2,
    maxDigTime: 8,
    allowLongOre: false,
    autoSkipBattle: true,
    battleReplaySpeed: 100,
    skipOneDemonKeyChest: true,
    autoUseMiningBag: true,
    autoTreasureEvent: true,
    autoMute: true,
    horizontalMining: true,
    workshopShallowMining: true,
    horizontalStartDepth: 150,
    autoMysticStoneReset: false,
    mysticStoneThreshold: 150,
    mysticStoneResetTier: 1,
    horizontalBandMinY: 120,
    horizontalBandMaxY: 150,
    arenaAllowBloodRefresh: false,
    workshopDepth: 150,
    workshopMinutes: 120,
    guildBossCount: 3,
    spendBudget: -1,
    spendBase: 0,
    spendDay: 0,
    spendAllowCaveBuy: true,
    reserveTnt: 0,
    autoUseEarthHeart: true,
    followMiningCamera: true,
    showMiningRoute: false,
    dailyMineGuards: true,
    earthUseAll: false,
    dailyRefine: true,
    refineReserve: 1000,
    dailyPrayerTier: 1,
    dailyAlchemyTier: 1,
    dailyTrollLevel: 0,
    dailyUndergroundLevel: 0,
    dailyVoidChallenge: true,
    dailyMarketExchange: true,
    dailyMysteryShop: false,
    mysteryRefreshLimit: 0,
    cartUpgradeMax: true,
    cartBuyEscort: true,
    cartPaidTargetRefresh: true,
    voidExchangeGoldSoul: false,
    voidExchangePurpleSoul: false,
    runeUseFlashGold: true,
    mineResearch: 0,
    mineResearchMask: -1
  };

  for(var dailyId=1;dailyId<=15;dailyId++) C.DEFAULTS['dailyTask'+dailyId]=true;
  ['dailyRewards','dailyFreePrayer','dailyFreeAlchemy','dailyIncludeMine',
   'dailyGiftAll','dailyCheckinAll','dailyVipReward','dailyVoidExchange','dailyGuildBoss',
   'dailyEvents','dailyMail','dailyGoldSummon','dailyActivityRewards'].forEach(function(key){C.DEFAULTS[key]=true;});
  C.cfg = C.cfg || {}; Object.keys(C.DEFAULTS).forEach(function(k) { if (!(k in C.cfg)) C.cfg[k] = C.DEFAULTS[k]; });
  if (!("enabled" in C.cfg)) C.cfg.enabled = false;
  C.getSystem = function () { return window.System; };
  C.getCc = function () { try { var s = C.getSystem(); return window.cc || (s && s.get && s.get('cc')); } catch (_) { return null; } };
  C.mod = function (name) { try { var s = C.getSystem(); return s && s.get && s.get('chunks:///_virtual/' + name.replace(/\.ts$/, '') + '.ts'); } catch (_) { return null; } };
  C.findComponents = function (name) {
    try {
      var cc = C.getCc(), scene = cc && cc.director && cc.director.getScene(), mod = C.mod(name), type = mod && mod[name];
      if (!scene) return [];
      if (type && scene.getComponentsInChildren) return scene.getComponentsInChildren(type) || [];
      var found = [], nodes = [scene];
      while (nodes.length) { var node = nodes.pop(), component = node.getComponent && node.getComponent(name); if (component) found.push(component); if (node.children) Array.prototype.push.apply(nodes, node.children); }
      return found;
    } catch (_) { return []; }
  };
  C.getApp = function () { return C.findComponents('CreatorGameApp')[0] || null; };
  C.getSession = function () { var app = C.getApp(); return app && app.session; };
  C.getPlayer = function () { var s = C.getSession(); return s && s.player; };
  C.getRoster = function () { var a = C.getApp(); return a && a.liveRoster; };
  C.isInWorld = function () { var s = C.getSession(); return !!(s && s.state && s.state.phase === 'ready' && !s.state.connection && s.gateway && s.gateway.isConnected); };
  C.log = function (message) { C.logs.push({ seq: ++C.logSeq, text: String(message) }); if (C.logs.length > 400) C.logs.splice(0, C.logs.length - 400); };
  function safe(value) { if (value === undefined) return null; try { return JSON.parse(JSON.stringify(value)); } catch (_) { return String(value); } }
  C.audit = function (dir, name, data, result) { C.auditRows.push({ seq: ++C.auditSeq, ts: Date.now(), dir: dir, name: name, data: safe(data), result: safe(result) }); if (C.auditRows.length > 500) C.auditRows.splice(0, C.auditRows.length - 500); };
  C.moduleData = function (name) { var p = C.getPlayer(); return p && (typeof p.module === 'function' ? p.module(name) : p.modules && p.modules.get && p.modules.get(name)); };
  C.resource = function (id) { var types = C.mod('ResourceTypes'), k = types && types.RESOURCE_KEYS; if (k && k[id]) id = k[id]; var p = C.getPlayer(), r = p && p.resources; return Number(p && p.resource ? p.resource(id) : r && r.get ? r.get(id) : r && r[id]) || 0; };
  function rows(asset) { var x = asset && (asset.json || asset); return x && (Array.isArray(x) ? x : x.rows) || []; }
  C.getTable = function (name) {
    name = String(name).replace(/\.csv$/, '');
    var cc = C.getCc(), path = 'data/tables/' + name, base = C.tables[name];
    if (!base && cc && cc.resources) {
      var cached; try { cached = cc.resources.get && cc.resources.get(path, cc.JsonAsset); } catch (_) {}
      if (cached) base = C.tables[name] = rows(cached);
      else if (typeof cc.resources.load === 'function' && (!C.tableLoads[name] || Date.now() - C.tableLoads[name] > 10000)) {
        C.tableLoads[name] = Date.now();
        try { cc.resources.load(path, cc.JsonAsset, function (error, asset) { if (!error && asset) C.tables[name] = rows(asset); }); } catch (_) { C.tableLoads[name] = 0; }
      }
    }
    var s = C.getSession(), tables = s && s.publicDefinitions && s.publicDefinitions.tables || {}, override = tables[name] || tables[name + '.csv'];
    C.tableMerges = C.tableMerges || {}; var previous = C.tableMerges[name];
    if (previous && previous.base === base && previous.override === override) return previous.value;
    var overlay = rows(override);
    var merged = new Map();
    (base || []).forEach(function (r) { if (r && Number.isSafeInteger(Number(r.ID))) merged.set(Number(r.ID), Object.assign({}, r)); });
    overlay.forEach(function (r) { if (r && Number.isSafeInteger(Number(r.ID))) merged.set(Number(r.ID), Object.assign({}, merged.get(Number(r.ID)), r)); });
    var value = { rows: Array.from(merged.values()) }; C.tableMerges[name] = { base: base, override: override, value: value }; return value;
  };
  C.ensureReady = function () {
    var ok = !!(C.getApp() && C.getSession() && C.getPlayer());
    if (ok) observeSession();
    if (ok && !C.preloaded) { C.preloaded = true; ['mining_dig_info', 'mining_pickaxe', 'mining_refresh_info', 'cave_event', 'resource', 'event', 'cultivation', 'resource_info', 'adventure_event'].forEach(C.getTable); }
    return ok;
  };
  C.spend = C.spend || { day: 0, session: 0, total: 0, deltas: {}, dayKey: '' };
  function identity() { var s = C.getSession(), p = C.getPlayer(); return s ? String(s.serverId) + ':' + String(p && p.ownId || s.playerId || '') : ''; }
  // Keep unresolved mutations tied to a server/character, not to the currently
  // selected account. Switching accounts or crossing midnight is not recovery.
  C.nativeUncertain = C.nativeUncertain || Object.create(null);
  C.nativeOwnerKey = function () { var s = C.getSession(), p = C.getPlayer(); return JSON.stringify([String(s && s.serverId || ''), String(p && p.ownId || s && s.playerId || '')]); };
  C.nativeRecoveryRequired = function () { return C.nativeUncertain[C.nativeOwnerKey()] || ''; };
  function balances() { var p = C.getPlayer(), out = {}; if (p && p.resources && p.resources.forEach) p.resources.forEach(function (v, k) { out[k] = Number(v); }); return out; }
  function spendDay() { var s = C.getSession(); return Math.floor(((s && typeof s.now === 'function' ? s.now() : Date.now() / 1000) + 28800) / 86400); }
  C.spendTotal = function () { return (Number(C.cfg.spendDay) === spendDay() ? Number(C.cfg.spendBase) || 0 : 0) + C.spend.session; };
  function recordBalances(before, after, who) {
    if (who !== identity()) return;
    var day = who + ':' + spendDay();
    if (C.spend.dayKey !== day) { C.spend.dayKey = day; C.spend.day = 0; C.spend.session = 0; }
    Object.keys(before).forEach(function (k) { var delta = before[k] - after[k]; if (Number.isFinite(delta) && delta > 0) { C.spend.deltas[k] = (C.spend.deltas[k] || 0) + delta; if (k === 'blood_diamond') { C.spend.day += delta; C.spend.session += delta; C.spend.total += delta; } } });
  }
  var observedSession, observedIdentity, stopObserve, lastBalances = {};
  function observeSession() {
    var s = C.getSession(), who = identity();
    if (s === observedSession && who === observedIdentity) return;
    if (typeof stopObserve === 'function') stopObserve();
    var changed = observedIdentity !== undefined && observedIdentity !== who;
    observedSession = s; observedIdentity = who; lastBalances = balances(); stopObserve = null;
    if (changed) { C.spend.day = C.spend.session = C.spend.total = 0; C.spend.deltas = {}; C.spend.dayKey = ''; C.logs.length = 0; C.logEpoch = C.logEpoch % 2147483646 + 1; C.contractCaptures.length = 0; C.mysteryBudget = null; }
    // This receives native controller traffic as well as direct gameplay calls.
    if (s && typeof s.observeGameplay === 'function') stopObserve = s.observeGameplay(function (name, body) {
      if (s !== C.getSession() || who !== identity()) return;
      var after = balances(); recordBalances(lastBalances, after, who); lastBalances = after;
    });
  }
  function recordFallback(before, who) { if (!stopObserve) recordBalances(before, balances(), who); }
  C.hasGameplayObserver = function () { return !!stopObserve; };
  var rpcTail = Promise.resolve();
  function isEmptyBody(value) {
    if (value === undefined || value === null) return true;
    if (typeof value !== 'object' || Array.isArray(value)) return false;
    return Object.keys(value).length === 0;
  }
  C.rpc = function (name, body, guard) {
    var s = C.getSession(), who = identity(), request = safe(body || {});
    if (!s || !C.isInWorld()) return Promise.reject(new Error('等待登录/连接恢复'));
    var operation = rpcTail.then(async function () {
      if (s !== C.getSession() || who !== identity() || !C.isInWorld()) throw new Error('账号或连接已变化，取消排队请求');
      if (!/^(query_|check_)/.test(name) && C.nativeRecoveryRequired()) throw new Error(C.nativeRecoveryRequired());
      if (guard && !guard()) throw new Error('操作已取消或矿区已变化');
      observeSession(); var before = balances(); C.audit('out', name, request);
      try {
        var transport = typeof s.gameplay === 'function' ? s.gameplay : s.command;
        if (typeof transport !== 'function') throw new Error('Creator session has no gameplay transport');
        var reply = await transport.call(s, name, request);
        var replyNames = { take_fund_profit: 'take_carnival_reward_ret', buy_campaign_overtime: 'campaign_overtime_ret' };
        if (reply && typeof reply.name === 'string' && reply.name !== name + '_ret' && reply.name !== replyNames[name])
          throw new Error('回包命令不匹配：' + name + ' -> ' + reply.name);
        var result = reply && reply.body !== undefined ? reply.body : reply;
        // Some replies decode to an empty body while the native player state
        // already stored the real payload (PlayerState.apply -> mails.apply /
        // SocialRules). Returning the empty body would hide that data, so fall
        // back to the module cache whenever the decoded body carries no field.
        // A previous mutation ACK or a stale price must never authorize a purchase.
        if (/^(query_|check_)/.test(name) && !['query_daily','query_merchant','query_guild_boss_info','query_mining_info'].includes(name) && isEmptyBody(result)) {
          var cached = C.moduleData(name + '_ret');
          if (cached && !isEmptyBody(cached)) result = cached;
        }
        if (who !== identity() || s !== C.getSession()) throw new Error('账号或会话已变化，丢弃旧响应');
        C.audit('in', name, request, result); recordFallback(before, who); return result;
      } catch (error) { C.audit('error', name, request, String(error)); throw error; }
    });
    rpcTail = operation.catch(function () {}); return operation;
  };
  C.runPlan = async function (plan, guard) {
    var owner = C.getSession(), who = identity(), recoveryKey = C.nativeOwnerKey(), sent = false, ended = false;
    function checkOwner() {
      if (ended || owner !== C.getSession() || who !== identity() || !C.isInWorld()) throw new Error('账号或游戏会话已变化，取消旧规则操作');
      if (guard && !guard()) throw new Error('挖矿已停止或矿区已变化');
    }
    checkOwner();
    if (C.nativeRecoveryRequired()) throw new Error(C.nativeRecoveryRequired());
    var message = plan.check && plan.check(); if (message) throw new Error(message);
    var controller = C.getRoster();
    if (controller && typeof controller.gameplay === 'function') {
      if (C.planUncertain || controller.busy || controller.readOnlyBusy || controller.suspended || controller.needsRefresh) throw new Error('原生控制器正在处理或需要同步');
      observeSession();
      var before = controller.gameplayOutcome, beforeSeq = Number(before && before.sequence) || 0, deadline = Date.now() + 60000, prior = balances(), failure, matched = null, epoch = controller.epoch;
      var waitResolve = null, waitTimer = 0, unsubscribe = null;
      function captureOutcome() {
        var o = controller.gameplayOutcome;
        if (o && o !== before && (Number(o.sequence) || 0) > beforeSeq && o.id === plan.id) matched = o;
      }
      try {
        if (typeof controller.subscribe === 'function') {
          var subscription = controller.subscribe(function () {
            captureOutcome();
            if (!waitResolve) return;
            var resolve = waitResolve; waitResolve = null;
            if (waitTimer) { clearTimeout(waitTimer); waitTimer = 0; }
            resolve();
          });
          unsubscribe = typeof subscription === 'function' ? subscription : subscription && typeof subscription.unsubscribe === 'function' ? subscription.unsubscribe.bind(subscription) : null;
        }
        var guarded = Object.assign({}, plan, {
          check: function () {
            try { checkOwner(); } catch (e) { return e.message; }
            return plan.check ? plan.check.call(plan) : '';
          },
          onSend: function () {
            checkOwner();
            if (sent) throw new Error('原生操作重复发送，已阻止');
            if (plan.onSend) plan.onSend.call(plan);
            sent = true; C.audit('out', plan.name, plan.body || {});
          }
        });
        var returned = controller.gameplay(guarded, function (e) { failure = e || new Error(controller.message || '原生操作失败'); });
        if (returned && returned.then) await returned;
        while (Date.now() < deadline) {
          if (owner !== C.getSession() || who !== identity() || C.getRoster() !== controller || controller.epoch !== epoch) {
            if (sent && !plan.readonly) C.nativeUncertain[recoveryKey] = '旧会话的原生操作结果未确认，请重新加载客户端';
            throw new Error('会话变化，丢弃旧规则结果');
          }
          captureOutcome();
          var outcome = matched;
          if (!controller.busy && !controller.readOnlyBusy && outcome) {
            if (outcome.id !== plan.id) throw new Error('原生规则回包 ID 不一致');
            if (outcome.receipt && outcome.receipt.issue) throw new Error(outcome.receipt.issue);
            var reply = outcome.body || outcome;
            C.audit('in', plan.name, plan.body || {}, reply);
            recordFallback(prior, who);
            if (plan.finish) plan.finish(reply);
            return reply;
          }
          if (!controller.busy && failure) {
            var failMsg = String(failure.message || failure);
            if (sent && !plan.readonly) C.nativeUncertain[recoveryKey] = failMsg;
            throw new Error(failMsg);
          }
          if (!controller.busy && (controller.suspended || controller.needsRefresh)) {
            var suspendMsg = controller.message || '原生规则需要恢复同步';
            if (sent && !plan.readonly) C.nativeUncertain[recoveryKey] = suspendMsg;
            throw new Error(suspendMsg);
          }
          await new Promise(function (resolve) {
            waitResolve = resolve;
            waitTimer = setTimeout(function () { waitResolve = null; waitTimer = 0; resolve(); }, 8);
          });
        }
        var timeout = '原生规则超时，禁止自动重发；请重新加载客户端';
        if (sent && !plan.readonly) C.nativeUncertain[recoveryKey] = timeout;
        throw new Error(timeout);
      } catch (err) {
        C.audit('error', plan.name, plan.body || {}, String(err && err.message || err));
        throw err;
      } finally {
        ended = true;
        if (typeof unsubscribe === 'function') unsubscribe();
        if (waitTimer) clearTimeout(waitTimer);
        waitResolve = null;
      }
    }
    // Explicit completion also supports hosts without a mounted roster controller.
    var result = await C.rpc(plan.name, plan.body || {}, function () {
      checkOwner();
      var error = plan.check && plan.check(); if (error) throw new Error(error);
      if (plan.onSend) plan.onSend();
      sent = true; return true;
    });
    if (plan.validate) plan.validate(result);
    if (result && result.result && !['success', 'battle_failure'].includes(result.result)) throw new Error(plan.name + ': ' + result.result);
    for (var read of plan.reads || []) await C.rpc(read.name, read.body || {});
    if (plan.verify) plan.verify();
    if (plan.finish) plan.finish(result);
    return result;
  };
  C.cancelActiveTask = function () { C.taskGeneration = (C.taskGeneration || 0) + 1; C.activeTask = null; C.taskActive = false; return true; };
  function plainMap(v) { return v && typeof v === 'object' && !Array.isArray(v) ? safe(v) : {}; }
  C.guildBossDone = plainMap(C.guildBossDone); C.encounterClearDays = plainMap(C.encounterClearDays);
  C.ops.login_state = function () {
    var s = C.getSession(), p = C.getPlayer(), phase = s && s.state && s.state.phase || 'loading', servers = s && s.serverChoices || [];
    return { ready: !!s, scene: phase === 'ready' ? 'world' : 'login', user_login: C.isInWorld(), phase: phase, authorizing: !!C.loginPending || !!(s && s.state && s.state.busy) || ['authenticating', 'signing-in', 'connecting', 'entering', 'initializing'].includes(phase), has_openid: !!(s && s.auth && s.auth.openid), login_ready: !!(s && s.signIn), login_button_ready: !!s && !C.loginPending, server_count: servers.length, server_id: s && (s.serverId || s.lastServerId || servers[0] && servers[0].id) || 0, userId: p && p.ownId || '', serverId: s && s.serverId, servers: safe(servers), state: safe(s && s.state) };
  };
  function loginAction(method, args) {
    var s = C.getSession(); if (!s || !s[method] || C.loginPending) return { ok: false, reason: '登录尚未就绪或正在处理' };
    C.loginPending = true;
    Promise.resolve().then(function () { return s[method].apply(s, args); }).catch(function (e) { C.lastError = String(e); C.log(C.lastError); }).finally(function () { C.loginPending = false; });
    return { ok: true, pending: true };
  }
  C.ops.sign_in = function (p) { p = p || {}; return loginAction('signIn', [String(p.account || p.username || ''), String(p.password || '')]); };
  C.ops.enter_server = function (p) { p = p || {}; var s = C.getSession(), id = Number(p.serverId || p.server_id || p.id || s && s.lastServerId); return loginAction('enter', [id]); };
  C.ops.harvest_account = function () { var p = C.getPlayer(); return C.isInWorld() && p ? String(p.ownId || C.getSession().playerId || '') : ''; };
  C.ops.research_branches = function () {
    var rows = C.getTable('cultivation').rows, state = C.moduleData('query_cultivation_info_ret') || {}, list = [];
    for (var kind = 1; kind <= 6; kind++) for (var branch = 1; branch <= 2; branch++) {
      var levels = state.cultivation_states || [], entry = levels[kind - 1], value = entry && entry[branch === 1 ? 'coefficient1' : 'coefficient2'], level = value == null ? NaN : Number(value);
      list.push({ key: kind * 10 + branch, title: '建筑' + kind + (branch === 1 ? '加成' : '抵抗'), level: Number.isFinite(level) ? level : null, max: rows.reduce(function (max, r) { return Number(r.cultivation_type) === kind ? Math.max(max, Number(r.level) || 0) : max; }, 0), available: Number.isFinite(level) });
    }
    return { sel: C.cfg.mineResearch, mask: C.cfg.mineResearchMask, count: list.length, list: list };
  };
  C.ops.set_guild_boss_done_days = function (p) { p = p || {}; C.guildBossDone = plainMap(p.days || p.value); return true; };
  C.ops.set_encounter_clear_days = function (p) { p = p || {}; C.encounterClearDays = plainMap(p.days || p.value); return true; };
  C.ops.spend_reset_day = function () { C.spend.day = C.spend.session = 0; C.cfg.spendBase = 0; C.cfg.spendDay = spendDay(); C.spend.dayKey = identity() + ':' + spendDay(); return true; };
  C.ops.spend_reset_session = function (p) { p = p || {}; var base = Math.max(0, Number(p.value) || 0), old = Number(C.cfg.spendBase) || 0; C.spend.session = Math.max(0, C.spend.session - Math.max(0, base - old)); C.cfg.spendBase = base; C.cfg.spendDay = spendDay(); return true; };
  C.ops.audit_tail = function (p) { p = p || {}; var list = C.auditRows.filter(function (r) { return r.seq > (Number(p.since) || 0); }); return list.slice(-Math.max(1, Math.min(500, Number(p.limit || p.count) || 500))); };
  C.ops.compat_report = function () { return { version: C.VERSION, backend: 'creator-3.8.8', ready: C.ensureReady(), inWorld: C.isInWorld(), operations: Object.keys(C.ops), tables: Object.keys(C.tables), lastError: C.lastError || '' }; };
  C.ops.mystery_budget_ack = function (p) {
    p = p || {};
    var request = C.mysteryBudget || C.mysteryRequest;
    if (!request || request.acknowledged || request.token !== p.token || request.operation !== p.operation || request.generation !== p.generation || !Number.isFinite(Number(p.remaining))) return false;
    request.status = p.status; request.remaining = Number(p.remaining); request.acknowledged = true; return true;
  };
  C.contractCaptures = C.contractCaptures || [];
  C.ops.ack_contract_capture = function (p) { p = p || {}; var index = C.contractCaptures.findIndex(function (e) { return String(e.id) === String(p.id) && e.generation === p.generation; }); if (index < 0) return false; C.contractCaptures.splice(index, 1); return true; };
  window.__MWA_CAPTURE_ACK = function (generation, id) { return C.ops.ack_contract_capture({ generation: generation, id: id }); };
  function validNode(node, cc) { return !!node && !node.__mwaClosing && (!cc || typeof cc.isValid !== 'function' || cc.isValid(node, true)); }
  function collectPopupNodes(root, out, cc) {
    if (!validNode(root, cc)) return;
    if (root.name && BLOCKING_POPUP_NAMES[root.name]) { out.push(root); return; }
    var ch = root.children;
    if (ch && ch.length) for (var i = 0; i < ch.length; i++) collectPopupNodes(ch[i], out, cc);
  }
  function collectNamedNodes(root, names, out, cc) {
    if (!validNode(root, cc)) return;
    if (root.name && names[root.name]) out.push(root);
    var ch = root.children;
    if (ch && ch.length) for (var i = 0; i < ch.length; i++) collectNamedNodes(ch[i], names, out, cc);
  }
  function findChildNode(root, wanted) {
    if (!root) return null;
    if (root.name === wanted) return root;
    var ch = root.children;
    if (!ch || !ch.length) return null;
    for (var i = 0; i < ch.length; i++) {
      var found = findChildNode(ch[i], wanted);
      if (found) return found;
    }
    return null;
  }
  function hasChildName(node, names) {
    if (!node || !node.getChildByName) return false;
    for (var i = 0; i < names.length; i++) if (node.getChildByName(names[i])) return true;
    return false;
  }
  var BLOCKING_POPUP_NAMES = {
    MailOriginalRewards: '奖励结算',
    OriginalRecycleOutcome: '炼化结果',
    OriginalExplorationLoot: '探险战利品',
    OriginalAdventureQuickReward: '探险扫荡奖励',
    OriginalHotRewards: '招募结果',
    OriginalTramcarClaim: '护送领取',
    OriginalMineClaim: '矿山领取',
    // The mining golem sheet ("魔像LV30 / 开始战斗"). The assistant already
    // issued prepareMonster + solveMonster for the same event, so confirming
    // it here would submit a second paid dig_block. Close it instead.
    OriginalMiningEventDialog: '魔像战斗确认'
  };
  // These are the pre-battle event sheets (the screenshot with the green
  // “开始战斗” button).  They are not merely result popups: clicking the
  // confirm button is what submits the native solve_adventure_event plan.
  // Keep them separate from BLOCKING_POPUP_NAMES so an automation run can
  // confirm the challenge before closing its later reward sheet.
  var AUTO_CONFIRM_EVENT_NAMES = {
    OriginalAdventureEventDialog: '冒险事件战斗确认',
    OriginalEventDialog: '事件战斗确认'
  };
  C.isAutomationOverlayActive = function () {
    // `enabled` only means the assistant switch is on. It must not make a
    // manually opened reward sheet disappear while no mining/task automation
    // owns the game surface.
    var miningAutomation = C.cfg.enabled && (C.cfg.autoMine || C.cfg.autoGolem || C.cfg.autoBoss || C.cfg.autoCaveBoss
      || C.cfg.autoChest && [40, 41, 42, 43, 44, 45, 48].some(function (kind) { return C.cfg['autoChest' + kind] === true; }));
    return !!(miningAutomation || C.taskActive || C.pvpTaskActive
      || (C.activeTask && C.activeTask.status === 'running')
      || (C.popupAutoCloseUntil || 0) > Date.now());
  };
  C.extendPopupAutoClose = function (ms) {
    var until = Date.now() + Math.max(0, Number(ms) || 4000);
    if (until > (C.popupAutoCloseUntil || 0)) C.popupAutoCloseUntil = until;
    return C.popupAutoCloseUntil;
  };
  C.shouldAutoStartAdventureEvent = function () {
    return !!(C.cfg.enabled && C.cfg.autoMine && !C.pvpTaskActive && !C.bridgeTaskDraining
      && !(C.activeTask && C.activeTask.status === 'running'));
  };
  function isTargetAdventureEvent(dialog, cc) {
    var title = findChildNode(dialog, 'title_name');
    var label = title && title.getComponent && cc && cc.Label && title.getComponent(cc.Label);
    var text = label && typeof label.string === 'string' ? label.string : '';
    // This button can spend currency. Wait for a readable matching title.
    return text.replace(/\s+/g, '') === '魔魔LV30';
  }
  function closeBattleView(view) {
    if (!view || view.closed || typeof view.close !== 'function') return;
    // Only an automation-owned battle may arm the delayed reward cleanup.
    // A manually opened battle must retain its reward sheet for inspection.
    if (C.isAutomationOverlayActive()) C.extendPopupAutoClose(4000);
    view.close();
  }
  function skipBattleView(view) {
    if (!view || view.closed) return;
    if (!view.started) {
      if (view.options && typeof view.options.onExit === 'function' && (!view.node || view.node.activeInHierarchy !== false)) closeBattleView(view);
      return;
    }
    if (!view.ended) {
      if (!view.skip && typeof view.skipToEnd === 'function') view.skipToEnd();
      var guard = 0;
      while (!view.ended && !view.closed && view.replay && !view.replay.complete && typeof view.advanceLegacySkip === 'function' && guard++ < 64) {
        view.advanceLegacySkip();
      }
    }
    if (view.ended && !view.closed) closeBattleView(view);
  }
  C.dismissBlockingPopups = function () {
    if (!C.isAutomationOverlayActive()) return 0;
    var cc = C.getCc(), scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
    var closedCount = 0;
    if (scene) {
      var list = [];
      collectPopupNodes(scene, list, cc);
      for (var i = 0; i < list.length; i++) {
        var node = list[i];
        node.__mwaClosing = true;
        node.active = false;
        if (typeof node.destroy === 'function') node.destroy();
        else if (typeof node.removeFromParent === 'function') node.removeFromParent();
        closedCount++;
        var label = BLOCKING_POPUP_NAMES[node.name] || node.name;
        var nowTs = Date.now();
        if (nowTs - (C._lastPopupLogAt || 0) >= 800 || C._lastPopupLabel !== label) {
          C._lastPopupLogAt = nowTs; C._lastPopupLabel = label;
          C.log('已自动关闭' + label + '弹窗');
        }
      }
      // The event confirmation page is an actionable dialog, not a result
      // popup. Submit its bound CreatorUI click handler so AdventureView's
      // native confirmation, balance checks and BattleView lease lifecycle
      // remain intact. Never destroy this node directly.
      var eventDialogs = [];
      collectNamedNodes(scene, AUTO_CONFIRM_EVENT_NAMES, eventDialogs, cc);
      var allowEventStart = typeof C.shouldAutoStartAdventureEvent !== 'function' || C.shouldAutoStartAdventureEvent();
      for (var eidx = 0; eidx < eventDialogs.length; eidx++) {
        if (!allowEventStart) break;
        var dialog = eventDialogs[eidx];
        if (!dialog || dialog.__mwaConfirming || dialog.activeInHierarchy === false || !isTargetAdventureEvent(dialog, cc)) continue;
        var confirm = findChildNode(dialog, 'confirm_btn');
        if (!confirm || typeof confirm.emit !== 'function') continue;
        dialog.__mwaConfirming = true;
        var clickType = cc && cc.Button && cc.Button.EventType && cc.Button.EventType.CLICK || 'click';
        try {
          confirm.emit(clickType);
          C.log('已自动开始' + (AUTO_CONFIRM_EVENT_NAMES[dialog.name] || '事件') + '，继续挂机');
        } catch (eventError) {
          dialog.__mwaConfirming = false;
          C.log('自动开始事件失败：' + String(eventError && eventError.message || eventError));
        }
      }
    }
    var mvs = C.findComponents('MiningView');
    for (var mi = 0; mi < mvs.length; mi++) {
      if (mvs[mi] && Array.isArray(mvs[mi].randomResults) && mvs[mi].randomResults.length) {
        mvs[mi].randomResults.length = 0;
      }
    }
    var roster = C.getRoster && C.getRoster(), player = C.getPlayer && C.getPlayer();
    [player && player.miningResults, roster && roster.port && roster.port.miningResults].forEach(function (inbox) {
      if (!inbox) return;
      if (typeof inbox.peek === 'function' && typeof inbox.shift === 'function') {
        var guard = 0;
        while (guard++ < 128 && inbox.peek()) inbox.shift();
      }
      if (Array.isArray(inbox.queue) && inbox.queue.length) inbox.queue.length = 0;
    });
    var encounters = C.findComponents('MiningEncounterView');
    for (var j = 0; j < encounters.length; j++) {
      var ev = encounters[j];
      if (!ev || !ev.node || ev.node.__mwaClosing) continue;
      // dismissBlockingPopups only runs when automation owns the surface, so
      // close pending encounter modals as well instead of letting them freeze input.
      if (ev.result || ev.ongoing || C.isAutomationOverlayActive()) {
        ev.node.__mwaClosing = true;
        ev.node.active = false;
        if (typeof ev.node.destroy === 'function') ev.node.destroy();
        else if (typeof ev.node.removeFromParent === 'function') ev.node.removeFromParent();
        closedCount++;
      }
    }
    return closedCount;
  };
  C.recoverUiInteraction = function () {
    if (!C.isAutomationOverlayActive()) return;
    var controller = C.getRoster();
    if (controller && (controller.busy || controller.readOnlyBusy)) return;
    var battles = C.findComponents('BattleView');
    if (battles.some(function (b) { return b && !b.closed; })) return;
    C.findComponents('MiningView').forEach(function (mv) {
      if (!mv || !mv.node) return;
      // Native mining keeps these flags while an acknowledged fight is being
      // handed from MiningView to BattleView, and while cave/quarry/reward
      // transitions still own the screen. They are not stale input locks.
      if (mv.leaving || mv.pendingSolve || mv.preparedReward || mv.openingDistrict || mv.districtLoad) return;
      if (!hasChildName(mv.node, ['NativeMiningBattle', 'NativeMiningBattleReplay', 'NativeAutoplayBattle'])) {
        if (mv.playing) mv.playing = false;
        if (!mv.quarryOpen && !mv.caveOpen) {
          if (mv.map && mv.map.active === false) mv.map.active = true;
          if (mv.district && mv.district.active === false) mv.district.active = true;
        }
      }
    });
    C.findComponents('ArenaView').forEach(function (av) {
      if (av && av.opening && av.node && !av.pendingFight && !av.rewarding && !hasChildName(av.node, ['NativeBattle'])) {
        av.opening = false;
        if (av.root && av.root.active === false) av.root.active = true;
      }
    });
    ['EscortView', 'MinesView', 'CampaignView', 'ExpeditionView', 'VanityView'].forEach(function (name) {
      C.findComponents(name).forEach(function (v) {
        if (!v || !v.playing || !v.node || v.rewarding || v.leaving || v.pendingSolve) return;
        if (hasChildName(v.node, ['NativeTramcarBattle', 'OriginalTramcarStartRob', 'NativeMineRobBattle', 'NativeCampaignBattle', 'NativeExpeditionReplay', 'NativeVanityReplay'])) return;
        v.playing = false;
        if (v.root && v.root.active === false) v.root.active = true;
      });
    });
  };
  C.trySkipBattle = function () { if (!C.cfg.autoSkipBattle) return; C.findComponents('BattleView').forEach(skipBattleView); };
  // MiningView opens the manual golem sheet whenever it observes a
  // mining.event.query receipt. The assistant issues that query itself and
  // then fights the event through its own plans, so the sheet would only
  // block the map. Suppress it while automation owns the surface.
  function miningViewHooks() {
    var m = C.mod('MiningView'), proto = m && m.MiningView && m.MiningView.prototype;
    if (!proto) return;
    if (!proto.__mwaOpenEvent && typeof proto.openEvent === 'function') {
      var openEvent = proto.openEvent;
      proto.__mwaOpenEvent = openEvent;
      proto.openEvent = function () {
        if (C.isAutomationOverlayActive()) return Promise.resolve();
        return openEvent.apply(this, arguments);
      };
    }
    if (!proto.__mwaShowEncounter && typeof proto.showEncounter === 'function') {
      var showEncounter = proto.showEncounter;
      proto.__mwaShowEncounter = showEncounter;
      proto.showEncounter = function () {
        if (C.isAutomationOverlayActive()) return;
        return showEncounter.apply(this, arguments);
      };
    }
    if (!proto.__mwaBattle && typeof proto.battle === 'function') {
      var battle = proto.battle;
      proto.__mwaBattle = battle;
      proto.battle = function () {
        if (C.isAutomationOverlayActive() && C.cfg.autoSkipBattle) {
          this.preparedReward = undefined;
          this.pendingSolve = false;
          if (this.playing) this.playing = false;
          if (!this.quarryOpen && !this.caveOpen) {
            if (this.map && this.map.active === false) this.map.active = true;
            if (this.district && this.district.active === false) this.district.active = true;
          }
          return Promise.resolve();
        }
        return battle.apply(this, arguments);
      };
    }
  }
  function popupSuppressionHooks() {
    var escortMod = C.mod('EscortView'), escortProto = escortMod && escortMod.EscortView && escortMod.EscortView.prototype;
    if (escortProto && !escortProto.__mwaClaimPanel && typeof escortProto.claimPanel === 'function') {
      var claimPanel = escortProto.claimPanel;
      escortProto.__mwaClaimPanel = claimPanel;
      escortProto.claimPanel = function () {
        if (C.isAutomationOverlayActive()) return Promise.resolve();
        return claimPanel.apply(this, arguments);
      };
    }
    var advMod = C.mod('AdventureView'), advProto = advMod && advMod.AdventureView && advMod.AdventureView.prototype;
    if (advProto && !advProto.__mwaLoot && typeof advProto.loot === 'function') {
      var loot = advProto.loot;
      advProto.__mwaLoot = loot;
      advProto.loot = function () {
        if (C.isAutomationOverlayActive()) return Promise.resolve();
        return loot.apply(this, arguments);
      };
    }
    var mailRewardMod = C.mod('MailRewardView');
    if (mailRewardMod) {
      ['showMailRewards', 'showVanityPointReward'].forEach(function (fnName) {
        var orig = mailRewardMod[fnName];
        if (typeof orig !== 'function' || orig.__mwaWrapped) return;
        var wrapped = function () {
          if (C.isAutomationOverlayActive()) return Promise.resolve();
          return orig.apply(this, arguments);
        };
        wrapped.__mwaWrapped = orig;
        try { mailRewardMod[fnName] = wrapped; } catch (_) {}
      });
    }
  }
  function battleHooks() {
    var m = C.mod('BattleView'), proto = m && m.BattleView && m.BattleView.prototype;
    if (!proto || proto.__mwaUpdate || typeof proto.update !== 'function') return;
    var update = proto.update;
    proto.__mwaUpdate = update;
    proto.update = function (dt) {
      if (C.cfg.autoSkipBattle) {
        skipBattleView(this);
        if (this.closed) return;
      }
      var speed = Math.max(0.1, Math.min(20, (Number(C.cfg.battleReplaySpeed) || 100) / 100));
      // Repeated bounded native updates preserve replay finish/onExit and the engine's dt clamp.
      var remaining = Math.min(0.5, Math.min(0.05, Math.max(0, Number(dt) || 0)) * speed), result;
      do { var step = Math.min(0.05, remaining); result = update.call(this, step); remaining -= step; } while (remaining > 0.000001 && !this.closed && !this.ended);
      if (C.cfg.autoSkipBattle && this.ended && !this.closed) closeBattleView(this);
      return result;
    };
  }
  C.tickOnce = C.tick = function () {
    if (!C.ensureReady()) return;
    battleHooks();
    miningViewHooks();
    popupSuppressionHooks();
    C.dismissBlockingPopups();
    C.recoverUiInteraction();
    C.tickHandlers.forEach(function (handler) { try { var result = handler(); if (result && result.catch) result.catch(function (e) { C.lastError = String(e); C.log(C.lastError); }); } catch (e) { C.lastError = String(e); C.log(C.lastError); } });
  };
})();
