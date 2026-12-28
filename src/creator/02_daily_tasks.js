(function () {
  'use strict';
  var C = window.__MWA_CREATOR = window.__MWA_CREATOR || {};
  var TASK_STEP_DELAY_SEC = 0.03;
  C.ops = C.ops || {};

  // Shared by the growth runners. A cancelled write is never retried: its ACK
  // must settle before a replacement task may send another account mutation.
  var pending = Promise.resolve();
  var lastTasks = {}, nativeUncertain = C.nativeUncertain || (C.nativeUncertain = Object.create(null)), lastLowLoadWriteAt = 0;
  var reportKeys = { dailyMail: 'mail_enabled', checkin: 'checkin_all', dailyCheckinAll: 'checkin_all', dailyFreePrayer: 'prayer', dailyFreeAlchemy: 'alchemy', prayer: 'prayer', alchemy: 'alchemy', dailyGoldSummon: 'gold_enabled', dailyGiftAll: 'gift_all', dailyVipReward: 'vip_reward', workshop: '2', arena: '5', escort: '7', campaign: 'campaign', expedition: 'expedition', '活跃宝箱预领': 'rewards_preclaim', dailyGuildBoss: 'guild_boss', dailyVoidChallenge: 'void_challenge', dailyVoidExchange: 'void_exchange', market: 'market_exchange', dailyMarketExchange: 'market_exchange', dailyMysteryShop: 'mystery_shop_enabled', dailyActivityRewards: 'activity_rewards', dailyMineGuards: 'mine_guards', dailyIncludeMine: 'include_mine', dailyRefine: 'refine_enabled', dailyRewards: 'rewards' };
  function player() { return C.getPlayer(); }
  function port() { var a = C.getApp(); return a && a.liveRoster && a.liveRoster.port || player(); }
  function module(name) { var p = player(); return p && p.module && p.module(name); }
  function now() { var p = port(); return p && p.now ? p.now() : Date.now() / 1000; }
  function account() { var s = C.getSession(), p = player(); return String(p && p.ownId || s && s.playerId || ''); }
  function server() { var s = C.getSession(); return String(s && s.serverId || ''); }
  function ownerKey(st) { return JSON.stringify([st ? st.server : server(), st ? st.account : account()]); }
  function sameOwner(st) { return st.session === C.getSession() && st.player === player() && st.account === account() && st.server === server(); }
  function markUncertain(st, message) { nativeUncertain[ownerKey(st)] = message; }
  function alive(st) {
    if (st.cancelled || C.activeTask !== st || st.status !== 'running') throw new Error('任务已取消');
    if (st.account !== account() || st.server !== server() || st.day !== Math.floor((now() + 28800) / 86400)) throw new Error('账号或服务器日期已变化，请重新开始');
    if (st.session !== C.getSession() || st.player !== player()) throw new Error('游戏会话已变化，请重新开始');
    if (C.isInWorld && !C.isInWorld()) throw new Error('连接已中断，请核对状态后重新开始');
  }
  function table(name) {
    var ctx = C.activeTask && C.activeTask.context;
    return ctx && ctx.mining && ctx.mining[name] || C.getTable && C.getTable(name);
  }
  function rows(name) { var t = table(name); return t && (t.rows || (Array.isArray(t) ? t : [])) || []; }
  function resource(id) {
    var names = { 1: 'gold_coin', 2: 'blood_diamond', 3: 'soul_chip', 5: 'demon_medal', 25: 'junior_tool', 26: 'intermediate_tool', 27: 'senior_tool', 28: 'tnt', 29: 'ultimate_tool', 37: 'friendship_pt', 51: 'guild_boss_ticket', 55: 'crystal_bag', 92: 'fatecrystal' };
    var resourceModule = C.mod && C.mod('ResourceTypes.ts');
    var p = player(), key = typeof id === 'string' ? id : resourceModule && resourceModule.RESOURCE_KEYS && resourceModule.RESOURCE_KEYS[id] || names[id];
    if (!key) { var r = rows('resource').find(function (r) { return Number(r.ID) === Number(id); }); key = r && r.key; }
    var n = key && p && p.resource && p.resource(key);
    return n === undefined || n === null ? NaN : Number(n);
  }
  function assert(ok, text) { if (!ok) throw new Error(text); }
  function echo(r, body, keys) { keys.forEach(function (k) { assert(r[k] === body[k], '回包目标不一致：' + k); }); }
  async function paceLowLoadWrite(st, name, readonly) {
    if (!readonly && TASK_STEP_DELAY_SEC > 0.15 && !/^(query_|check_)/.test(name) && name !== 'resource_recycle_click_finish') {
      var minGap = Math.round(TASK_STEP_DELAY_SEC * 1000), waitMs = lastLowLoadWriteAt ? lastLowLoadWriteAt + minGap - Date.now() : 0;
      if (waitMs > 0) {
        await new Promise(function (resolve) { setTimeout(resolve, waitMs); });
        alive(st);
      }
      lastLowLoadWriteAt = Date.now();
    }
  }
  async function rpc(st, name, body, keys, accepted, beforeSend) {
    alive(st); st.operation = name; st.waitState = '等待游戏确认'; st.message = name;
    await paceLowLoadWrite(st, name, /^(query_|check_)/.test(name));
    var prior = pending, release;
    pending = new Promise(function (resolve) { release = resolve; });
    try {
      await prior; alive(st);
      // The core has its own queue. Check ownership again at actual dispatch,
      // not just before enqueueing, and do not count a rejected queue entry.
      var r = await C.rpc(name, body || {}, function () {
        alive(st);
        if (beforeSend) beforeSend();
        if (!/^(query_|check_)/.test(name)) st.writesTotal = (st.writesTotal || 0) + 1;
        return true;
      });
      alive(st);
      assert(r && typeof r === 'object' && !Array.isArray(r), name + ' 回包缺失');
      var reply = name === 'take_fund_profit' ? 'take_carnival_reward_ret' : name + '_ret';
      r = r[reply] || r.body || r;
      assert(r && typeof r === 'object', name + ' 回包正文缺失');
      assert(r.result !== undefined || /^(query_|check_)/.test(name), name + ' 回包缺少 result');
      if (r.result !== undefined && (accepted || ['success']).indexOf(r.result) < 0) { var rejected = new Error(name + ': ' + r.result); rejected.rejected = !(/^query_/.test(name) && r.result === 'failure'); throw rejected; }
      if (keys) echo(r, body, keys);
      if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
      st.actions++; st.waitState = ''; return r;
    } finally { release(); }
  }
  function rule(name, names, extra) {
    var m = C.mod && C.mod(name + '.ts'), Type = m && m[name];
    if (!Type) return null;
    var ts = {}, missing = false;
    (names || []).forEach(function (n) { var t = table(n); if (!t || !t.rows) missing = true; else ts[n] = t; });
    if (missing || (names || []).some(function (n) { return !ts[n].rows.length; })) return null;
    return extra ? extra(Type, ts) : new Type(port(), ts);
  }
  function mysteryKeyExpected(descriptor) {
    if (!descriptor || descriptor.name !== 'take_carnival_reward') return null;
    var rewards = descriptor.rewards && descriptor.rewards.expectedBeforeAck;
    if (!Array.isArray(rewards) || !rewards.some(function (r) { return r && r.id === 1 && r.param1 === 10000048; })) return null;
    assert(!descriptor.readonly && !descriptor.rewards.expectedAfterAck && descriptor.rewards.sources && descriptor.rewards.sources.length === 1 && descriptor.rewards.sources[0] === 62, '活动转换奖励的确认规则已变化，已在发送前停止');
    assert(rewards.length <= 512, '活动奖励预览超过原生确认上限，已在发送前停止');
    var count = 0;
    rewards.forEach(function (r) {
      assert(r && Number.isSafeInteger(r.id) && r.id > 0 && Number.isSafeInteger(r.param1) && r.param1 >= 0 && Number.isSafeInteger(r.param2) && r.param2 >= 0, '活动奖励预览数量无效');
      if (r.id === 1 && r.param1 === 10000048) {
        assert(r.param2 > 0 && Number.isSafeInteger(count + r.param2), '活动迷之钥匙预览数量无效');
        count += r.param2;
      }
    });
    return { entries: rewards };
  }
  function exactActivityReceipt(expected, receipt) {
    if (!receipt || receipt.issue || !Array.isArray(receipt.entries) || receipt.entries.length > 512) return false;
    var totals = Object.create(null);
    function add(entries, sign, actual) {
      return entries.every(function (r) {
        if (!r || !Number.isSafeInteger(r.id) || r.id <= 0 || !Number.isSafeInteger(r.param1) || r.param1 < 0 || !Number.isSafeInteger(r.param2) || r.param2 < 0) return false;
        var key = r.id + ':' + r.param1, count = r.id === 7 || actual && r.id === 8 ? 1 : r.param2;
        var total = (totals[key] || 0) + sign * count;
        if (!Number.isSafeInteger(total)) return false;
        totals[key] = total; return true;
      });
    }
    return add(expected, 1, false) && add(receipt.entries, -1, true) && Object.keys(totals).every(function (key) { return totals[key] === 0; });
  }
  function receiptCanBeScoped(receipt) {
    if (!receipt || ['beginAction', 'start', 'waitFor', 'apply', 'finish', 'cancel'].some(function (name) { return typeof receipt[name] !== 'function'; })) return false;
    if (!Object.isExtensible(receipt)) return false;
    return ['apply', 'waitFor', 'start'].every(function (name) {
      var own = Object.getOwnPropertyDescriptor(receipt, name);
      return !own || 'value' in own && (own.configurable || own.writable);
    });
  }
  function scopeMysteryKeyReceipt(receipt, expected, isCurrent) {
    assert(receiptCanBeScoped(receipt), '活动奖励确认器不支持安全的迷之钥匙收据校验');
    var names = ['apply', 'waitFor', 'start'], originals = {}, descriptors = {}, wrappers = {}, restored = false, requestSession;
    names.forEach(function (name) {
      originals[name] = receipt[name];
      descriptors[name] = Object.getOwnPropertyDescriptor(receipt, name);
    });
    function restore() {
      if (restored) return;
      restored = true;
      names.forEach(function (name) {
        // Do not overwrite a later native/UI owner of the same method.
        if (receipt[name] !== wrappers[name]) return;
        if (descriptors[name]) Object.defineProperty(receipt, name, descriptors[name]);
        else delete receipt[name];
      });
    }
    wrappers.apply = function (envelope) {
      if (this !== receipt) return originals.apply.call(this, envelope);
      if (restored || !isCurrent()) { restore(); return originals.apply.call(receipt, envelope); }
      var body = envelope && envelope.body, source = body && body.source;
      if (!envelope || envelope.name !== 'reward_info_list' || (source !== 5 && source !== 62) || !Number.isSafeInteger(envelope.session) || envelope.session <= 0 || requestSession !== undefined && envelope.session !== requestSession || !Array.isArray(body.reward_info_list))
        return originals.apply.call(receipt, envelope);
      // Source 5 also carries unrelated rewards. Only the explicit conversion
      // marker can admit a packet from that source into an activity receipt.
      if (source === 5 && !body.reward_info_list.some(function (r) { return r && r.param4 === 10000048; }))
        return originals.apply.call(receipt, envelope);
      var converted = 0, invalid = body.reward_info_list.length > 512, entries = [];
      if (!invalid) body.reward_info_list.forEach(function (r) {
        if (r && r.id === 2 && r.param4 === 10000048) {
          if (![38, 39, 40].includes(r.param1) || !Number.isSafeInteger(r.param2) || r.param2 <= 0 || !Number.isSafeInteger(converted + r.param2)) invalid = true;
          else {
            converted += r.param2;
            entries.push({ id: 1, param1: 10000048, param2: r.param2 });
          }
        } else if (source === 62) {
          // Keep fixed activity rewards unchanged. A direct mystery-key item
          // conflicts with the conversion contract rather than filling a gap.
          if (r && r.id === 1 && r.param1 === 10000048) invalid = true;
          entries.push(r);
        } else invalid = true;
      });
      if (converted === 0 && !invalid) return originals.apply.call(receipt, envelope);
      // Only the receipt sees this normalized view; PlayerState still receives
      // the original converted resources. The native request-session buffer and
      // exact matcher check fixed rewards plus ALL converted chunks together.
      // Preserve one entry per original conversion so normalization cannot
      // collapse packets past the native 512-entry cap.
      if (invalid) entries.push({ id: 0, param1: 0, param2: 0 });
      return originals.apply.call(receipt, Object.assign({}, envelope, { body: Object.assign({}, body, { source: 62, reward_info_list: entries }) }));
    };
    wrappers.waitFor = function (token, entries, session) {
      if (this !== receipt) return originals.waitFor.call(this, token, entries, session);
      if (!isCurrent() || entries !== expected || !Number.isSafeInteger(session) || session <= 0) {
        restore();
        return Promise.reject(new Error('活动奖励请求归属已变化，禁止确认或重发'));
      }
      requestSession = session;
      try {
        // Keep observing through native readback and finish: a duplicate chunk
        // arriving after the first exact match must not silently disappear.
        return Promise.resolve(originals.waitFor.call(receipt, token, entries, session)).catch(function (error) { restore(); throw error; });
      } catch (error) { restore(); throw error; }
    };
    wrappers.start = function () {
      if (this !== receipt) return originals.start.apply(this, arguments);
      // Both mail.begin and gameplay.beginAction delegate to start. Neither
      // kind of subsequent receipt may inherit this operation's adapter.
      restore();
      return originals.start.apply(receipt, arguments);
    };
    try {
      names.forEach(function (name) {
        var installed = descriptors[name] ? Object.assign({}, descriptors[name], { value: wrappers[name] }) : { configurable: true, enumerable: false, writable: true, value: wrappers[name] };
        Object.defineProperty(receipt, name, installed);
      });
    } catch (error) { restore(); throw new Error('无法安全接入活动奖励确认器'); }
    return restore;
  }
  async function plan(st, p) {
    alive(st); assert(p && p.name, '规则计划缺失');
    if (p.check) { var error = p.check(); assert(!error, error); }
    // Execute through the native controller when its asynchronous completion
    // adapter is installed. Otherwise preserve the descriptor's full lifecycle.
    var controller = C.getApp() && C.getApp().liveRoster;
    var mysteryConversion = mysteryKeyExpected(p);
    if (mysteryConversion) {
      assert(controller && typeof controller.gameplay === 'function' && receiptCanBeScoped(controller.port && controller.port.mailRewards), '该活动奖励需要原生奖励确认器，已在发送前停止');
    }
    if (controller && typeof controller.gameplay === 'function') {
      return controllerAction(st, function (guarded, onFailure) { return controller.gameplay(guarded, onFailure); }, 'gameplayOutcome', p);
    }
    if (typeof C.runRules === 'function') {
      var prior = pending, release;
      pending = new Promise(function (resolve) { release = resolve; });
      try { await prior; alive(st); st.operation = p.name; var result = await C.runRules(p); alive(st); st.actions++; return result; }
      finally { release(); }
    }
    var r = await rpc(st, p.name, p.body, null, p.name === 'query_expedition' ? ['success', 'season_not_open'] : p.readonly ? ['success'] : ['success', 'failure', 'battle_failure'], function () {
      var error = p.check && p.check(); assert(!error, error);
      if (p.onSend) p.onSend();
    });
    if (p.validate) p.validate(r);
    assert(p.readonly || r.result === 'success' || r.result === 'failure' && p.name === 'challenge_arena_rival' || r.result === 'battle_failure' && ['vanity_challenge', 'solve_adventure_event'].indexOf(p.name) >= 0, p.name + ': ' + r.result);
    var reads = p.reads || [];
    for (var i = 0; i < reads.length; i++) await rpc(st, reads[i].name, reads[i].body);
    if (p.verify) p.verify(r);
    if (p.finish) p.finish(r);
    return r;
  }
  async function controllerAction(st, invoke, outcomeKey, descriptor) {
    var prior = pending, release, controller = C.getApp().liveRoster;
    pending = new Promise(function (resolve) { release = resolve; });
    var waitResolve = null, waitTimer = 0, unsubscribe = null, sent = false, failure = null, restoreReceipt = null, scopedReceipts = null;
    var mutating = !descriptor || !descriptor.readonly, stage = 'queued';
    function wake() {
      if (!waitResolve) return;
      var resolve = waitResolve; waitResolve = null;
      if (waitTimer) { clearTimeout(waitTimer); waitTimer = 0; }
      resolve();
    }
    try {
      await prior; alive(st);
      assert(!controller.busy && !controller.readOnlyBusy && !controller.suspended && !controller.needsRefresh, '原生控制器忙或需要恢复同步');
      var before = controller[outcomeKey], beforeSeq = Number(before && before.sequence) || 0, deadline = Date.now() + 60000, bloodBefore = resource(2), matched = null, epoch = controller.epoch;
      function captureOutcome() {
        var o = controller[outcomeKey];
        if (o && o !== before && (Number(o.sequence) || 0) > beforeSeq && (!descriptor || o.id === descriptor.id)) matched = o;
      }
      if (descriptor && descriptor.check) { var error = descriptor.check(); assert(!error, error); }
      st.operation = descriptor && descriptor.name || outcomeKey; st.waitState = '等待游戏确认';
      await paceLowLoadWrite(st, st.operation, !mutating);
      alive(st);
      if (typeof controller.subscribe === 'function') {
        var subscription = controller.subscribe(function () { captureOutcome(); wake(); });
        unsubscribe = typeof subscription === 'function' ? subscription : subscription && typeof subscription.unsubscribe === 'function' ? subscription.unsubscribe.bind(subscription) : null;
      }
      function onSend() {
        // Native gameplay may queue asynchronously after our first check. Never
        // send an obsolete task, and preserve the original descriptor lifecycle.
        alive(st);
        assert(!sent, '原生操作重复发送，已阻止');
        if (descriptor && descriptor.onSend) descriptor.onSend.call(descriptor);
        alive(st);
        var keyReward = mysteryKeyExpected(descriptor);
        if (keyReward) {
          var receipts = controller.port && controller.port.mailRewards;
          assert(C.getApp() && C.getApp().liveRoster === controller && controller.epoch === epoch && receiptCanBeScoped(receipts), '活动奖励确认器已变化，已在发送前停止');
          scopedReceipts = receipts;
          restoreReceipt = scopeMysteryKeyReceipt(receipts, keyReward.entries, function () {
            return sameOwner(st) && C.getApp() && C.getApp().liveRoster === controller && controller.epoch === epoch && controller.port && controller.port.mailRewards === receipts;
          });
        }
        sent = true; stage = 'sent';
        if (mutating) st.writesTotal++;
        if (C.audit) C.audit('out', st.operation, descriptor && descriptor.body || {});
      }
      var guarded = descriptor && Object.assign({}, descriptor, {
        check: function () {
          try { alive(st); } catch (e) { return e.message; }
          return descriptor.check ? descriptor.check.call(descriptor) : '';
        },
        onSend: onSend,
        validate: function (reply) {
          stage = 'ack';
          if (C.audit) C.audit('ack', st.operation, descriptor.body || {}, { result: reply && reply.result });
          if (descriptor.validate) descriptor.validate.call(descriptor, reply);
        },
        verify: function (reply) {
          stage = 'verify';
          if (descriptor.verify) descriptor.verify.call(descriptor, reply);
        }
      });
      // Dedicated native actions do not expose an onSend hook; conservatively
      // treat their invocation as a dispatch attempt, never as a safe retry.
      if (!descriptor) onSend();
      var returned = invoke(guarded, function (e) {
        failure = e || new Error(controller.message || '原生操作失败');
        wake();
      });
      if (returned && typeof returned.then === 'function') await returned;
      // Cancellation alone must not release a sent write. Account/session
      // replacement is different: retain an owner-scoped unresolved-write lock
      // while allowing another character to use its own controller safely.
      while (Date.now() < deadline) {
        if (!sameOwner(st) || !C.getApp() || C.getApp().liveRoster !== controller || controller.epoch !== epoch || scopedReceipts && (!controller.port || controller.port.mailRewards !== scopedReceipts)) {
          if (sent && mutating) markUncertain(st, '旧会话的原生操作结果未确认，请重新加载客户端');
          throw new Error('账号或游戏会话已变化，丢弃旧规则结果');
        }
        captureOutcome();
        if (!controller.busy && !controller.readOnlyBusy && failure) {
          if (sent && mutating) {
            if (typeof failure === 'object' && failure !== null) failure.uncertain = true;
            markUncertain(st, String(failure && failure.message || failure));
          }
          throw failure;
        }
        if (!controller.busy && !controller.readOnlyBusy && matched) break;
        if (controller.suspended || controller.needsRefresh) {
          var suspendError = new Error(controller.message || '原生操作需要恢复同步');
          if (sent && mutating) {
            suspendError.uncertain = true;
            markUncertain(st, suspendError.message);
          }
          throw suspendError;
        }
        await new Promise(function (resolve) {
          waitResolve = resolve;
          waitTimer = setTimeout(function () { waitResolve = null; waitTimer = 0; resolve(); }, 8);
        });
      }
      if (Date.now() >= deadline) {
        var timeout = new Error('原生控制器超时，禁止自动重发；请重新加载客户端');
        timeout.uncertain = true;
        if (sent && mutating) markUncertain(st, timeout.message);
        throw timeout;
      }
      var outcome = matched;
      assert(outcome && outcome !== before && (!before || outcome.sequence !== before.sequence), controller.message || '原生操作未确认');
      var r = outcome.body || outcome;
      stage = 'outcome';
      // A cancelled task must still quarantine a bad receipt from its sent
      // write before cancellation can skip the local completion lifecycle.
      if (outcome.receipt && outcome.receipt.issue) {
        if (C.audit) C.audit('in', st.operation, {}, { result: r.result, receiptUnconfirmed: true });
        var receiptError = new Error(outcome.receipt.issue);
        receiptError.outcome = outcome; receiptError.uncertain = true;
        if (sent && mutating && scopedReceipts) markUncertain(st, receiptError.message);
        throw receiptError;
      }
      if (scopedReceipts && !exactActivityReceipt(descriptor.rewards.expectedBeforeAck, outcome.receipt)) {
        var mismatch = new Error('活动奖励最终收据与预览不一致，禁止重发；请重新加载客户端后核对');
        mismatch.outcome = outcome; mismatch.uncertain = true;
        if (sent && mutating) markUncertain(st, mismatch.message);
        throw mismatch;
      }
      alive(st);
      assert(r.result === undefined || r.result === 'success' || r.result === 'season_not_open' && descriptor && descriptor.name === 'query_expedition' || r.result === 'failure' && descriptor && descriptor.name === 'challenge_arena_rival' || r.result === 'battle_failure' && descriptor && ['vanity_challenge', 'solve_adventure_event'].indexOf(descriptor.name) >= 0, '原生操作失败：' + r.result);
      if (descriptor) {
        assert(outcome.id === descriptor.id, '原生规则回包 ID 不一致');
        if (descriptor.finish) descriptor.finish(r);
      }
      alive(st);
      if (C.audit) C.audit('in', st.operation, descriptor && descriptor.body || {}, r);
      var spent = bloodBefore - resource(2);
      if (C.spend && Number.isFinite(spent) && spent > 0 && !(C.hasGameplayObserver && C.hasGameplayObserver())) ['day', 'session', 'total'].forEach(function (key) { C.spend[key] = (C.spend[key] || 0) + spent; });
      if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
      st.actions++; st.waitState = ''; return r;
    } catch (e) {
      if (C.audit) C.audit('error', st.operation || outcomeKey, descriptor && descriptor.body || {}, { message: String(e && e.message || e), stage: stage, sent: sent });
      throw e;
    } finally {
      if (typeof unsubscribe === 'function') unsubscribe();
      if (waitTimer) clearTimeout(waitTimer);
      waitResolve = null;
      if (typeof restoreReceipt === 'function') restoreReceipt();
      release();
    }
  }
  function note(st, message) { st.partial = true; st.notes.push(message); if (C.log) C.log(message); }
  // A step whose failure cannot have consumed anything may be recorded and
  // skipped so one bad reply does not abandon the remaining daily tasks.
  // The write counter is the only reliable test: if this step dispatched no
  // mutating request, nothing can have been spent. Once a write was sent its
  // outcome is uncertain and the sequence must stop to avoid double spending.
  // The keyword list only covers transport/session faults, which invalidate
  // every later request regardless of what was already sent.
  function isRecoverableFailure(st, e) {
    if (!e || e.skip || e.rejected || e.uncertain || nativeUncertain[ownerKey(st)] || C.planUncertain) return false;
    if (/time_limit|正在保存|原生控制器|会话已|账号或|连接已|登录|等待登录/.test(String(e.message || e))) return false;
    return st.writesAtStepStart === st.writesTotal;
  }
  async function part(st, name, fn) {
    alive(st); st.phase = name;
    var writesBefore = st.writesTotal || 0;
    try {
      var before = st.notes.length, detail = await fn();
      st.dailyReport.items.push({ id: name, done: before === st.notes.length });
      st.dailyReport.rows.push({ key: reportKeys[name] || name, name: name, status: before === st.notes.length ? '已处理' : '部分完成', detail: typeof detail === 'string' ? detail : st.notes.slice(before).join('；'), retry: before !== st.notes.length });
    }
    catch (e) {
      alive(st);
      st.writesAtStepStart = writesBefore;
      // Preflight skips and isolated read failures may continue. A write with
      // an uncertain outcome must stop the sequence and cannot be replayed.
      if (!e.skip && !isRecoverableFailure(st, e)) { st.dailyReport.rows.push({ key: reportKeys[name] || name, name: name, status: '未确认', detail: e.message, retry: false }); throw e; }
      note(st, name + ': ' + e.message); st.dailyReport.items.push({ id: name, done: false, reason: e.message });
      st.dailyReport.rows.push({ key: reportKeys[name] || name, name: name, status: e.skip ? '待补办' : '未确认', detail: e.message, retry: true });
    }
  }
  function skip(message) { var e = new Error(message); e.skip = true; throw e; }
  function start(kind, runner, payload) {
    if (C.pvpTaskActive) throw new Error('PvP 任务正在运行，请先停止');
    if (nativeUncertain[ownerKey()]) throw new Error(nativeUncertain[ownerKey()]);
    var controller = C.getApp() && C.getApp().liveRoster;
    if (controller && (controller.suspended || controller.needsRefresh)) throw new Error(controller.message || '原生操作结果未确认，请重新加载客户端后核对状态');
    if (C.activeTask && C.activeTask.status === 'running') { C.activeTask.cancelled = true; lastTasks[C.activeTask.kind] = C.activeTask; }
    var st = { kind: kind, runner: runner, promise: null, status: 'running', result: null, cancelled: false,
      account: account(), server: server(), session: C.getSession(), player: player(), day: Math.floor((now() + 28800) / 86400), message: '准备任务', actions: 0, notes: [],
      writesTotal: 0, harvest: {}, dailyReport: { account: account(), day: Math.floor((now() + 28800) / 86400), items: [], rows: [] } };
    C.activeTask = st;
    if (kind === 'daily') C.dailyReview = st.dailyReport;
    st.promise = Promise.resolve().then(async function () {
      alive(st);
      while (C.miningRuntime && C.miningRuntime.pending) await wait(st, '等待矿区在途操作结算', 0.15);
      var app = C.getApp();
      if (app && typeof app.nativeRosterContext === 'function') { st.context = await app.nativeRosterContext(); alive(st); }
      var required = kind === 'daily' ? ['liveness', 'liveness_value_reward', 'tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob', 'cultivation', 'mine', 'mining_quarry', 'cave_event', 'vanity_maze', 'vanity_pay', 'pvp_ladder_grouping', 'pvp_ladder_num', 'carnival_token', 'mercenary_exchange', 'resource', 'item', 'event', 'rune', 'rune_draw', 'rune_bag_buy', 'rune_exp'] : kind === 'void_exchange' ? ['item'] : kind === 'rune' ? ['rune', 'rune_draw', 'rune_bag_buy', 'rune_exp'] : kind === 'mine' ? ['cultivation', 'mine'] : kind === 'destiny' ? ['weapon_star_upgrade'] : kind === 'workshop' ? ['mining_quarry'] : kind === 'push' ? ['adventure_maze', 'adventure_income', 'area_info', 'adventure_event', 'event'] : [];
      if (kind === 'daily' && (payload?.shopMode === 'preview' || payload?.shopMode === 'buy')) required = [];
      if (kind === 'escort_followup') required = ['tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob'];
      var until = Date.now() + 4000;
      if (C.getTable) {
        required.forEach(function (name) { C.getTable(name); });
        while (C.tableLoads && required.some(function (name) { return !rows(name).length && C.tableLoads[name]; }) && Date.now() < until) await wait(st, '等待任务配置加载', 0.1);
      }
      return runner(st, payload || {});
    }).then(function (result) {
      alive(st); st.result = result; st.status = 'done'; st.message = typeof result === 'string' && ['guild_boss', 'mining_boss', 'daily', 'rune'].includes(kind) ? result : st.notes.length ? '任务结束：' + st.notes.join('；') : '任务完成';
    }).catch(function (e) {
      st.status = st.cancelled || C.activeTask !== st ? 'cancelled' : e.skip ? 'done' : 'error';
      st.error = st.status === 'error'; st.partial = !!e.skip || st.partial || st.actions > 0; st.message = e && e.message || String(e);
    }).finally(function () {
      if (typeof C.extendPopupAutoClose === 'function') C.extendPopupAutoClose(4000);
      if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
      if (typeof C.recoverUiInteraction === 'function') C.recoverUiInteraction();
    });
    return true;
  }
  var runningFields = ['guildBossDone', 'refineTap', 'refineInput', 'refineTapBatch', 'refineClickCount', 'phase', 'encounterRole', 'operation', 'waitState', 'mysteryBudget'];
  var doneFields = ['dailyReport', 'cartReview', 'harvest', 'guildBossDone', 'encounterClearDays', 'encounterClearDone', 'refineProbeOnly'];
  function step(kind) {
    var st = C.activeTask && C.activeTask.kind === kind ? C.activeTask : lastTasks[kind];
    if (!st) return { done: true, message: '任务已停止' };
    var done = st.status !== 'running' || st.cancelled;
    var out = { done: done, message: st.message };
    if (done) { out.error = !!st.error; out.partial = !!st.partial || st.cancelled; }
    else { out.wait = true; out.delaySeconds = st.delaySeconds || TASK_STEP_DELAY_SEC; }
    (done ? doneFields : runningFields).forEach(function (key) { if (st[key] !== undefined) out[key] = st[key]; });
    if (done && C.activeTask === st) { lastTasks[kind] = st; C.activeTask = null; }
    return out;
  }
  function register(kind, runner) {
    C.ops['start_' + kind] = function (p) { return start(kind, runner, p); };
    C.ops[kind + '_step'] = function () { return step(kind); };
  }
  async function wait(st, message, seconds) {
    st.message = message; st.delaySeconds = Math.min(1, seconds || 0.15);
    await new Promise(function (resolve) { setTimeout(resolve, Math.min(1000, Math.max(25, (seconds || 0.15) * 1000))); });
    alive(st);
  }
  function bagSpace() { var b = module('query_bag_info_ret'); return b && Number.isSafeInteger(b.max_count) && Array.isArray(b.item_list) ? b.max_count - b.item_list.length : 0; }
  var cancelTask = C.cancelActiveTask;
  C.cancelActiveTask = function () {
    var st = C.activeTask;
    if (st) { st.cancelled = true; st.partial = true; st.message = '任务已取消，等待在途确认'; lastTasks[st.kind] = st; }
    if (cancelTask) return cancelTask();
    C.activeTask = null; C.taskActive = false; return true;
  };
  var budgetGeneration = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2), budgetToken = 0;
  if (typeof C.requestMysteryBudget !== 'function') C.requestMysteryBudget = async function (request) {
    var st = C.activeTask;
    assert(st && st.kind === 'daily', '商店交易仅允许日常任务申请');
    var charge = Object.assign({ type: 'mysteryBudget', generation: budgetGeneration, token: ++budgetToken,
      operation: 'reserve', account: st.account, day: st.day }, request);
    C.mysteryBudget = charge; st.mysteryBudget = charge;
    var deadline = Date.now() + 30000;
    while (!charge.acknowledged) {
      if (Date.now() >= deadline) throw new Error('神秘商店交易确认超时，已停止');
      await wait(st, '等待神秘商店交易确认', 0.03);
    }
    st.mysteryBudget = undefined; C.mysteryBudget = null;
    st.mysteryDecision = charge;
    if (charge.operation === 'reserve' && charge.status === 'ok') st.mysteryReservation = charge;
    if (!['ok', 'cap', 'denied'].includes(charge.status)) throw new Error('神秘商店交易核验失败，请核对角色、日期或账本');
    assert(Number.isSafeInteger(charge.remaining) && charge.remaining >= 0, '神秘商店交易回执异常');
    return charge.status === 'ok';
  };
  window.__MWA_MYSTERY_ACK = function (generation, token, operation, status, remaining) {
    var request = C.mysteryBudget;
    if (!request || request.generation !== generation || request.token !== token || request.operation !== operation) return false;
    request.status = status; request.remaining = Number(remaining); request.acknowledged = true; return true;
  };
  C.taskRuntime = { alive: alive, rpc: rpc, plan: plan, rule: rule, table: table, rows: rows, module: module,
    resource: resource, now: now, account: account, assert: assert, echo: echo, note: note, skip: skip,
    start: start, step: step, register: register, port: port, wait: wait, bagSpace: bagSpace, controllerAction: controllerAction };

  // Only refill after a real shortage. Every item use is acknowledged and read
  // back before another use; a stacked item may be used again only after count-1.
  async function refillPicks(st, info, needed, label) {
    var cfg = C.cfg || {}, allStarted = false;
    assert(Number.isSafeInteger(needed) && needed >= 0, label + '矿镐需求无效');
    for (var uses = 0; uses < 10000; uses++) {
      var before = info.dig_count, cap = info.dig_max_count;
      assert(Number.isSafeInteger(before) && before >= 0 && (cap == null || Number.isSafeInteger(cap) && cap >= 0), label + '矿镐状态无效');
      if (before >= needed && !allStarted) return info;
      if (cap != null && before >= cap) {
        if (before >= needed) return info;
        skip(label + '矿镐需求超过当前上限');
      }
      if (cap != null && needed > cap) skip(label + '矿镐需求超过当前上限');
      var bag = cfg.autoUseEarthHeart ? await rpc(st, 'query_bag_info', {}) : null;
      if (bag) assert(Array.isArray(bag.item_list), label + '背包状态缺失');
      var heart = bag && bag.item_list.find(function (item) { return Number(item.template_id) === 6000005; });
      if (heart) {
        var id = heart.item_id, count = heart.count == null ? 1 : heart.count;
        assert(Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(count) && count > 0
          && bag.item_list.filter(function (item) { return item.item_id === id; }).length === 1, '大地之心库存状态无效');
        await rpc(st, 'use_item', { item_id: id }, ['item_id']);
        var updated = await rpc(st, 'query_bag_info', {});
        assert(Array.isArray(updated.item_list), '大地之心使用后背包未同步');
        var matches = updated.item_list.filter(function (item) { return item.item_id === id; }), remaining = matches[0];
        assert(matches.length <= 1 && (!remaining || remaining.template_id === heart.template_id)
          && (remaining ? (remaining.count == null ? 1 : remaining.count) : 0) === count - 1, '大地之心使用后库存扣除未同步，禁止重复使用');
        allStarted = cfg.earthUseAll === true;
      } else {
        if (before >= needed) return info;
        if (!cfg.autoUseMiningBag) skip(label + '矿镐不足，自动补充道具已耗尽或关闭');
        await rpc(st, 'query_resource_list', {});
        var stock = resource(29);
        assert(Number.isSafeInteger(stock) && stock >= 0, '矿工包库存状态无效');
        var packs = Math.min(5, stock, Math.ceil((needed - before) / 5));
        if (!packs) skip(label + '矿镐不足，自动补充道具已耗尽或关闭');
        await rpc(st, 'use_mining_tool', { resource_id: 29, num: packs }, ['resource_id', 'num']);
        await rpc(st, 'query_resource_list', {});
        assert(resource(29) === stock - packs, '矿工包扣除未同步，禁止重复使用');
      }
      info = await rpc(st, 'query_mining_info', {});
      assert(Number.isSafeInteger(info.dig_count) && info.dig_count > before
        && (info.dig_max_count == null || Number.isSafeInteger(info.dig_max_count) && info.dig_max_count >= info.dig_count), label + '补充后矿镐次数没有有效增加');
    }
    throw new Error('补充操作达到安全上限，已停止');
  }
  async function workshop(st, p) {
    var mode = p.mode || 'collect'; assert(['both', 'collect', 'produce'].indexOf(mode) >= 0, '工坊模式无效');
    async function queueSnapshot() {
      var snapshot = await rpc(st, 'query_mining_info', {});
      if (snapshot.project_list === undefined && Number.isSafeInteger(snapshot.project_max_count)) return Object.assign({}, snapshot, {project_list: []});
      return snapshot;
    }
    var info = await queueSnapshot();
    assert(Array.isArray(info.project_list), '工坊队列缺失');
    if (mode !== 'produce') for (var i = 0; i < 5 && info.project_list.length && Number(info.project_list[0].endtime) <= now(); i++) {
      var head = info.project_list[0], oldLength = info.project_list.length, beforeClaim = info.project_list.slice();
      await rpc(st, 'get_mining_project_reward', {}, null).then(function (r) { assert(Number(r.id) === Number(head.id), '工坊领奖目标不一致'); });
      info = await queueSnapshot();
      assert(Array.isArray(info.project_list) && info.project_list.length === oldLength - 1 && JSON.stringify(info.project_list) === JSON.stringify(beforeClaim.slice(1)), '工坊领奖队列未同步');
    }
    if (mode === 'collect') return;
    var cfg = C.cfg || {}, configuredDepth = Number(cfg.workshopDepth || 150), currentDepth = Number(info.dig_depth);
    assert(Number.isSafeInteger(configuredDepth) && configuredDepth >= 0 && Number.isSafeInteger(currentDepth) && currentDepth >= 0, '工坊矿层状态无效');
    assert(Number.isSafeInteger(info.dig_count) && info.dig_count >= 0, '工坊矿镐次数状态无效');
    var maxLayer = Math.min(configuredDepth, currentDepth);
    var choices = rows('mining_quarry').filter(function (r) { return Number(r.need_layer) <= maxLayer && Number(r.need_time) === Number(cfg.workshopMinutes || 120); });
    choices.sort(function (a, b) { return Number(b.need_layer) - Number(a.need_layer); });
    var project = choices[0]; if (!project) skip('当前矿层没有符合工坊设置的工程');
    assert(Number.isInteger(info.project_max_count) && info.project_max_count >= 1 && info.project_max_count <= 5, '工坊槽位数据无效');
    for (var n = info.project_list.length; n < info.project_max_count; n++) {
      await rpc(st, 'query_resource_list', {});
      if (!(resource(28) >= Number(project.tnt_count || 0) + Number(cfg.reserveTnt || 0))) skip('工坊雷管不足');
      var requiredPicks = Number(project.dig_count || 0);
      assert(Number.isSafeInteger(requiredPicks) && requiredPicks >= 0, '工坊矿镐需求无效');
      info = await refillPicks(st, info, requiredPicks, '工坊');
      if (info.project_list === undefined && Number.isSafeInteger(info.project_max_count)) info = Object.assign({}, info, {project_list: []});
      assert(Array.isArray(info.project_list) && info.project_list.length === n, '工坊补充期间队列已变化');
      var oldQueue = info.project_list.slice();
      await rpc(st, 'add_mining_project', { id: Number(project.ID) }, ['id']);
      var next = await queueSnapshot();
      assert(Array.isArray(next.project_list) && next.project_list.length === oldQueue.length + 1 && JSON.stringify(next.project_list.slice(0, -1)) === JSON.stringify(oldQueue) && Number(next.project_list[next.project_list.length - 1].id) === Number(project.ID), '工坊生产队列未同步');
      info = next; await rpc(st, 'query_resource_list', {});
    }
  }
  async function guildBoss(st, p) {
    var guild = await rpc(st, 'query_guild', {}); if (!guild.guild_info || !guild.guild_info.guild_id) skip('尚未加入公会');
    var count = Math.min(99, Math.max(0, Math.floor(Number(p.count === undefined ? (C.cfg || {}).guildBossCount || 3 : p.count))));
    assert(Number.isFinite(count), '公会首领次数无效');
    var fought = 0, claimed = 0, reset, info, killed, taken, failures = 0;
    var doneToday = p.daily && C.guildBossDone && C.guildBossDone[st.account] === st.day;
    function validBoss(id) { return Number.isInteger(id) && id >= 1 && id <= 15; }
    function ids(value) {
      // The game omits empty repeated fields, including an empty claim history.
      if (value === undefined) return [];
      assert(Array.isArray(value) && value.every(validBoss) && new Set(value).size === value.length, '公会首领奖励记录异常');
      return value;
    }
    function liveWeek() {
      assert(reset > now() && info.boss_reset_time === reset, '公会首领周次已变化，请重新读取本周进度');
    }
    async function readBoss() {
      info = await rpc(st, 'query_guild_boss_info', {});
      if (reset === undefined) reset = info.boss_reset_time;
      assert(Number.isSafeInteger(reset) && validBoss(info.boss_id), '公会首领编号或周期无效');
      liveWeek();
      killed = ids(info.kill_boss_record); taken = ids(info.reward_state_list);
      assert(taken.every(function (id) { return killed.includes(id); }), '公会首领奖励与击败记录不一致');
      assert(info.attack_count === undefined || Number.isSafeInteger(info.attack_count) && info.attack_count >= 0, '公会挑战次数无效');
    }
    async function collect() {
      var seen = new Set();
      while (true) {
        var id = killed.find(function (k) { return !taken.includes(k); });
        if (id === undefined) return;
        assert(!seen.has(id), '公会宝箱领取记录回退，已停止重复领取');
        seen.add(id);
        var ack = await rpc(st, 'guild_boss_reward', { boss_id: id }, ['boss_id'], ['success', 'failure'], liveWeek);
        await readBoss();
        if (!taken.includes(id) && ack.result === 'failure') skip('公会首领第 ' + id + ' 个宝箱未获批准，稍后可补领');
        assert(taken.includes(id), '第 ' + id + ' 个公会宝箱领取状态未同步，已停止');
        if (ack.result === 'success') claimed++;
      }
    }
    function finished() { return info.kill_boss_count >= 15 || killed.includes(info.boss_id); }
    function summary(reason) {
      var message = '公会首领挑战 ' + fought + ' 次，本周新领 ' + claimed + ' 个宝箱，已领 ' + taken.length + '/15' + (reason ? '，' + reason : '');
      if (C.log) C.log(message);
      return message;
    }
    await readBoss();
    await collect();
    if (finished()) return summary('本周已无可挑战首领');
    if (doneToday) return summary('今日已挑战，仅检查奖励');
    if (count > 0 && (p.daily || p.buyTickets === true)) {
      await rpc(st, 'query_resource_list', {});
      assert(Number.isInteger(info.buy_count) && info.buy_count >= 0 && info.buy_count <= 6, '首领许可证购买次数缺失');
      var tickets = Math.min(6 - info.buy_count, Math.floor(resource(2) / 30));
      if (tickets > 0) {
        var bought = info.buy_count;
        var ticket = await rpc(st, 'guild_boss_buy_ticket', { count: tickets }, null, null, liveWeek);
        assert(ticket.buy_count === bought + tickets, '首领许可证购买回包不一致');
        await readBoss(); assert(info.buy_count === bought + tickets, '首领许可证未同步');
        await collect();
      }
    }
    while (fought < count && !finished()) {
      await rpc(st, 'query_resource_list', {});
      var stock = resource(51);
      if (!(stock >= 1)) { note(st, '公会首领挑战券不足'); return summary('许可证不足'); }
      var boss = info.boss_id, before = info.attack_count || 0;
      var r = await rpc(st, 'guild_boss_challenge', { boss_id: boss }, ['boss_id'], ['success','failure'], liveWeek);
      if (r.result === 'failure') {
        // Only a definite rejection permits retry. Read back both counters first.
        failures++;
        await wait(st, '公会首领暂未接受挑战，重新核对许可证和攻击次数', Math.min(1, failures * 0.5));
        await readBoss(); await rpc(st, 'query_resource_list', {});
        assert((info.attack_count || 0) === before && resource(51) === stock, '公会挑战回执与次数或许可证不一致，停止重发');
        await collect();
        if (failures >= 5 && !finished()) { note(st, '公会首领连续拒绝挑战，已暂停'); return summary('连续拒绝，稍后可再试'); }
        continue;
      }
      assert((typeof r.boss_bp === 'string' && /^\d{1,19}$/.test(r.boss_bp) || Number.isSafeInteger(r.boss_bp) && r.boss_bp >= 0) && BigInt(r.boss_bp) <= 9223372036854775807n, '首领血量缺失或精度无效');
      await readBoss();
      assert(info.attack_count === before + 1 && (r.attack_count === undefined || r.attack_count === info.attack_count), '首领挑战次数未同步');
      failures = 0; fought++;
      C.guildBossDone[st.account] = st.day;
      st.guildBossDone = { account: st.account, day: st.day };
      await collect();
      if (fought < count && !finished()) await wait(st, '公会首领已挑战 ' + fought + '/' + count + ' 次', 0.6);
    }
    return summary(finished() ? '本周已无可挑战首领' : '');
  }
  async function arena(st, p) {
    var m = C.mod && C.mod('ArenaRules.ts');
    var rounds = Math.max(1, Math.min(99, Number(p && p.count) || 1)), r;
    for (var round = 0; round < rounds; round++) {
      r = round === 0 ? await rpc(st, 'query_arena_rival', {}) : r;
      assert(Array.isArray(r.rival) && r.rival.length === 9 && Number.isInteger(r.challenge_num), '竞技场快照不完整');
      if (!r.rival.some(function (v) { return !v.state; })) {
        if (r.challenge_num <= 0) { note(st, '竞技场挑战次数不足'); return; }
        if (Number(r.refresh_time) <= now()) {
          r = await rpc(st, 'query_arena_rival', {});
          assert(Array.isArray(r.rival) && r.rival.length === 9 && Number.isInteger(r.challenge_num), '竞技场快照不完整');
          if (!r.rival.some(function (v) { return !v.state; })) { note(st, '竞技场对手已打完，等待下次免费刷新'); return; }
        } else if (!(p && p.freeOnly) && (C.cfg || {}).arenaAllowBloodRefresh === true && resource(2) >= 60) {
          if (m && m.arenaRefresh) await plan(st, m.arenaRefresh(port()));
          else await rpc(st, 'refresh_arena_rival', {});
          r = await rpc(st, 'query_arena_rival', {});
          assert(Array.isArray(r.rival) && r.rival.length === 9 && Number.isInteger(r.challenge_num), '竞技场快照不完整');
        } else { note(st, '竞技场对手已打完，等待免费刷新'); return; }
      }
      for (var i = 0; i < 9 && r.challenge_num > 0; i++) {
        if (r.rival[i].state === true) continue;
        if (m && m.arenaChallenge) await plan(st, m.arenaChallenge(port(), i + 1));
        else await rpc(st, 'challenge_arena_rival', { rival_pos: i + 1 }, ['rival_pos'], ['success', 'failure']);
        var remaining = r.challenge_num;
        r = await rpc(st, 'query_arena_rival', {});
        assert(Array.isArray(r.rival) && r.rival.length === 9 && Number.isInteger(r.challenge_num) && r.challenge_num < remaining, '竞技场挑战次数未同步');
      }
      if (r.challenge_num <= 0 && round + 1 < rounds) { note(st, '竞技场挑战次数不足'); return; }
    }
  }
  async function escort(st) {
    // A follow-up is rearmed only by a confirmed trip still in progress.
    st.harvest.escort = { account: st.account, seconds: 0 };
    var rules = rule('EscortRules', ['tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob']);
    if (rules) await plan(st, rules.query());
    var info = await rpc(st, 'query_escort_info', {}), times = await rpc(st, 'query_escort_times', {});
    assert(info.escort_info && times.escort_times, '护送快照不完整');
    for (var i = 0; i < 16; i++) {
      var trip = info.escort_info;
      var left = Math.ceil(Number(trip.escort_end_time) - now());
      if (trip.status === 2 && left > 0) {
        st.cartReview = { pending: true, endTime: trip.escort_end_time };
        st.harvest.escort.seconds = left;
        return;
      }
      var before = Object.assign({}, times.escort_times);
      var previousStatus = trip.status, previousEnd = trip.escort_end_time;
      st.cartReview = { pending: false, remaining: before.remain_escort };
      if (trip.status === 3 || trip.status === 2 && Number(trip.escort_end_time) <= now()) {
        if (rules) await plan(st, rules.claim()); else await rpc(st, 'escort_receive_reward', {});
      } else if (trip.status === 1 && times.escort_times.remain_escort <= 0 && (C.cfg || {}).cartBuyEscort === true && rules && times.escort_times.buy_escort < 15) {
        var price = rows('tramcar_buy_escort').find(function (v) { return Number(v.ID) === times.escort_times.buy_escort + 1; });
        // The rule itself checks the exact next purchase price and balance.
        if (!price) skip('护送购买价格未加载');
        await rpc(st, 'query_resource_list', {});
        if (!(resource(2) >= Number(price.cost))) { note(st, '护送次数已用完，血钻不足'); return; }
        var purchase = rules.buy('escort');
        var reason = purchase.check && purchase.check();
        if (reason) { note(st, reason); return; }
        await plan(st, purchase);
      } else if (trip.status === 1 && times.escort_times.remain_escort > 0) {
        if (trip.tramcar_id < 1 || (rules && trip.auto_refresh_tramcar === 1 && trip.tramcar_id < 4)) {
          if (trip.auto_refresh_tramcar !== 1) {
            if (trip.tramcar_id < 1) skip('护送需要手动刷新矿车');
          } else {
            if (rules && typeof rules.refresh === 'function') await plan(st, rules.refresh('auto'));
            else await rpc(st, 'escort_refresh_tramcar', { refresh_type: 'auto' }, ['refresh_type']);
            info = await rpc(st, 'query_escort_info', {}); times = await rpc(st, 'query_escort_times', {});
            assert(info.escort_info && times.escort_times, '护送快照不完整');
            trip = info.escort_info;
          }
        }
        if (rules && (C.cfg || {}).cartUpgradeMax === true && trip.tramcar_id < 4) {
          var randomGuard = 0;
          while (randomGuard++ < 4 && trip.tramcar_id < 4 && Number.isInteger(times.escort_times.refresh_tramcar) && times.escort_times.refresh_tramcar < 3) {
            var prevRefresh = times.escort_times.refresh_tramcar;
            await plan(st, rules.refresh('random'));
            info = await rpc(st, 'query_escort_info', {}); times = await rpc(st, 'query_escort_times', {});
            assert(info.escort_info && times.escort_times, '护送快照不完整');
            trip = info.escort_info;
            if (times.escort_times.refresh_tramcar <= prevRefresh) break;
          }
          if (trip.tramcar_id < 4) {
            await rpc(st, 'query_resource_list', {});
            if (resource(2) >= 500) {
              await plan(st, rules.refresh('specify'));
              info = await rpc(st, 'query_escort_info', {}); times = await rpc(st, 'query_escort_times', {});
              assert(info.escort_info && info.escort_info.tramcar_id === 4 && times.escort_times, '指定矿车未同步');
              trip = info.escort_info;
            } else {
              note(st, '血钻不足500，按当前' + trip.tramcar_id + '级矿车发车');
            }
          }
        }
        if (trip.tramcar_id < 1) skip('护送需要手动刷新矿车');
        if (rules) await plan(st, rules.start()); else await rpc(st, 'escort_start', {});
      } else return;
      info = await rpc(st, 'query_escort_info', {}); times = await rpc(st, 'query_escort_times', {});
      assert(info.escort_info && times.escort_times, '护送更新快照不完整');
      if (previousStatus === 1 && before.remain_escort <= 0) {
        assert(times.escort_times.remain_escort > 0 && times.escort_times.buy_escort === before.buy_escort + 1,
          '矿车次数购买后未同步，已停止续跑');
      } else if (info.escort_info.status === previousStatus && info.escort_info.escort_end_time === previousEnd) {
        skip('矿车状态未变化，已停止续跑');
      }
    }
    skip('矿车状态变化异常，已停止续跑');
  }
  async function escortRob(st) {
    var rules = rule('EscortRules', ['tramcar', 'tramcar_buy_escort', 'tramcar_buy_rob']); if (!rules) skip('矿车拦截规则未加载');
    await plan(st, rules.query());
    var attempted = new Set(), paidRefreshes = 0, freeRefreshed = false;
    for (var n = 0; n < 30; n++) {
      var info = module('query_escort_info_ret'), times = module('query_escort_times_ret'), targets = module('query_rob_target_list_ret');
      assert(info && info.escort_info && times && times.escort_times && targets && Array.isArray(targets.rob_target_list), '矿车拦截快照缺失');
      if (times.escort_times.remain_rob <= 0) return;
      function tripKey(v) { return JSON.stringify([v.user_id, v.escort_beg_time, v.escort_end_time]); }
      var choices = targets.rob_target_list.filter(function (v) { return v.user_id !== st.account && !attempted.has(tripKey(v)) && v.escort_end_time > now() && v.tramcar_id >= 3; }).sort(function (a, b) { return b.tramcar_id - a.tramcar_id || Number(a.battle_point) - Number(b.battle_point); });
      var picked = null;
      for (var i = 0; i < choices.length; i++) { var attempt; try { attempt = rules.rob(choices[i]); } catch (_) { continue; } if (!attempt.check || !attempt.check()) { picked = attempt; break; } }
      if (!picked) {
        var paid = info.escort_info.refresh_rob_target_time > now(), cost = paid ? 200 : 0;
        if (paid && (C.cfg || {}).cartPaidTargetRefresh !== true) { note(st, '矿车拦截等待免费刷新'); return; }
        if (paid && paidRefreshes >= 3 || !paid && freeRefreshed) { note(st, '当前没有符合条件的矿车，已达本轮刷新上限'); return; }
        await rpc(st, 'query_resource_list', {});
        var blood = resource(2), remainingBeforeRefresh = times.escort_times.remain_rob;
        if (!(blood >= cost && campaignBudget() >= cost)) { note(st, '矿车目标刷新血钻或预算不足'); return; }
        await plan(st, rules.refreshTargets(paid));
        await rpc(st, 'query_resource_list', {});
        assert(resource(2) === blood - cost, '矿车目标刷新血钻扣除未同步，禁止重复刷新');
        var refreshedTimes = module('query_escort_times_ret');
        assert(refreshedTimes && refreshedTimes.escort_times && refreshedTimes.escort_times.remain_rob === remainingBeforeRefresh, '矿车目标刷新后拦截次数异常');
        if (paid) paidRefreshes++; else freeRefreshed = true;
        continue;
      }
      var before = times.escort_times.remain_rob;
      var pickedTarget = choices.find(function (v) { return v.user_id === picked.body.target_user_id; });
      attempted.add(tripKey(pickedTarget));
      try { await plan(st, picked); }
      catch (error) {
        // A rejected target has no reward. Only continue after a matched reply
        // and an independent read proving how many attempts remain.
        var outcome = error.outcome, body = outcome && outcome.body;
        if (!body || outcome.id !== picked.id || body.target_user_id !== picked.body.target_user_id) throw error;
        var remaining = await rpc(st, 'query_escort_times', {});
        var count = remaining.escort_times && remaining.escort_times.remain_rob;
        if (!Number.isSafeInteger(count) || count < 0) throw error;
        if (body.result === 'success' && typeof body.is_winner === 'boolean' && count === before - 1) {
          note(st, '本次矿车拦截已消耗一次，奖励明细未确认，本轮停止拦截'); return;
        }
        if (count === before && ['has_robbed_this_target','target_be_robbed_to_much_times','target_is_not_escorting','no_target_troop_info'].indexOf(body.result) >= 0) continue;
        if (body.result === 'no_rob_times' && count === 0) { note(st, '今天的矿车拦截次数已用完'); return; }
        throw error;
      }
      var next = await rpc(st, 'query_escort_times', {}); assert(next.escort_times && next.escort_times.remain_rob === before - 1, '矿车拦截次数未同步');
    }
    note(st, '矿车拦截达到本轮上限');
  }
  function researchMask() {
    var cfg = C.cfg || {}, mask = Number(cfg.mineResearchMask);
    if (!(mask >= 0)) {
      var legacy = Number(cfg.mineResearch || 0), kind = Math.floor(legacy / 10), branch = legacy % 10;
      mask = kind >= 1 && kind <= 6 && branch >= 1 && branch <= 2 ? 1 << ((kind - 1) * 2 + branch - 1) : 4095;
    }
    assert(Number.isSafeInteger(mask) && mask >= 0 && mask <= 4095, '矿山研究选择无效');
    return mask;
  }
  function researchShortages(cultivation, mask) {
    if (mask === 0) return {};
    assert(cultivation && Array.isArray(cultivation.cultivation_states) && cultivation.cultivation_states.length === 6, '研究快照不完整');
    var gaps = {};
    cultivation.cultivation_states.forEach(function (state, i) {
      ['coefficient1', 'coefficient2'].forEach(function (key, branch) {
        if (!(mask & (1 << (i * 2 + branch)))) return;
        assert(Number.isSafeInteger(state[key]) && state[key] >= 0, '研究进度无效');
        var conf = rows('cultivation').find(function (row) { return Number(row.cultivation_type) === i + 1 && Number(row.level) === state[key] + 1; });
        if (!conf) return;
        var ids = String(conf.resource_ids || '').split('|').map(Number), nums = String(conf.cost_nums || '').split('|').map(Number);
        assert(ids.length === nums.length && ids.every(function (id, j) { return Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(nums[j]) && nums[j] > 0; }), '研究材料配置无效');
        ids.forEach(function (id, j) { gaps[id] = (gaps[id] || 0) + nums[j]; assert(Number.isSafeInteger(gaps[id]), '研究材料需求超出范围'); });
      });
    });
    Object.keys(gaps).forEach(function (id) { var have = resource(Number(id)); assert(Number.isSafeInteger(have) && have >= 0, '研究材料库存未同步'); gaps[id] = Math.max(0, gaps[id] - have); });
    return gaps;
  }
  async function mineGuards(st) {
    var mask = researchMask(); if (!mask) return;
    var rules = rule('MineRules', ['mine', 'cultivation'], function (Type, tables) { return new Type(port(), st.context && st.context.rules || {}, tables); });
    if (!rules) skip('矿山护卫规则或研究配置未加载');
    await rpc(st, 'query_cultivation_info', {}); await rpc(st, 'query_all_mine_rewards', {});
    await rpc(st, 'query_mine_times', {}); await rpc(st, 'query_mine_rob_target_list', {}); await rpc(st, 'query_resource_list', {});
    var attempted = new Set();
    function targetKey(target) { return JSON.stringify([target.user_id, target.mine_index, target.beg_time]); }
    for (var round = 0; round < 30; round++) {
      var left = rules.times().remain_rob;
      if (!left) return;
      var gaps = researchShortages(module('query_cultivation_info_ret'), mask);
      if (!Object.keys(gaps).some(function (id) { return gaps[id] > 0; })) return;
      var choices = rules.targets().filter(function (target) {
        return target.user_id !== st.account && !attempted.has(targetKey(target)) && target.end_time > now()
          && target.beg_time + target.guard_time <= now() && target.be_robbed_times < 3;
      }).map(function (target) {
        var score = rules.rewards(target.mine_index, target.mine_level).entries.reduce(function (sum, entry) {
          var gap = gaps[entry.param1] || 0;
          return sum + (gap > 0 ? Math.min(entry.param2, gap) / gap : 0);
        }, 0);
        return { target: target, score: score };
      }).filter(function (choice) { return choice.score > 0; }).sort(function (a, b) { return b.score - a.score || a.target.battle_point - b.target.battle_point; });
      if (!choices.length) { note(st, '没有符合研究缺料的可挑战矿山护卫，本轮不购买或刷新次数'); return; }
      var chosen = choices[0].target;
      attempted.add(targetKey(chosen));
      await plan(st, rules.rob('rob', chosen));
      await rpc(st, 'query_mine_times', {});
      assert(rules.times().remain_rob === left - 1, '矿山护卫挑战次数未同步，禁止重复挑战');
      await rpc(st, 'query_resource_list', {}); await rpc(st, 'query_mine_rob_target_list', {});
    }
    note(st, '矿山护卫达到本轮操作上限');
  }
  async function mine(st) {
    var mask = researchMask();
    var info = await rpc(st, 'query_mine_info', {});
    var rewards = await rpc(st, 'query_all_mine_rewards', {}), cultivation = mask === 0 ? null : await rpc(st, 'query_cultivation_info', {});
    await rpc(st, 'query_resource_list', {}); await rpc(st, 'query_troop_info', {});
    assert(Array.isArray(info.mine_info_list) && info.mine_info_list.length === 3 && Array.isArray(rewards.all_mine_rewards) && (mask === 0 || cultivation && Array.isArray(cultivation.cultivation_states) && cultivation.cultivation_states.length === 6), '矿山或研究快照不完整');
    var shortages = {};
    function computeShortages(snapshot) {
      var next = researchShortages(cultivation, mask);
      snapshot.mine_info_list.forEach(function (slot) {
        if (slot.status !== 2) return;
        var row = rewards.all_mine_rewards.find(function (v) { return v.mine_index === slot.mine_index && v.mine_level === slot.mine_level; });
        var parts = row && row.all_resource_list, last = parts && parts[parts.length - 1];
        (last && last.part_resource_list || []).forEach(function (v) { next[v.resource_id] = Math.max(0, (next[v.resource_id] || 0) - v.resource_num); });
      });
      return next;
    }
    var claimedAny = false;
    for (var i = 0; i < 3; i++) {
      var index = i + 1, slot = info.mine_info_list.find(function (v) { return v.mine_index === index; });
      assert(slot, '矿山槽位缺失');
      assert(index >= 1 && index <= 3 && [0, 1, 2, 3].indexOf(slot.status) !== -1, '矿山槽位无效');
      if (slot.status === 3 || slot.status === 2) {
        var conf = slot.status === 2 ? rows('mine').find(function (row) { return Number(row.ID) === Number(slot.mine_level); }) : null;
        var deadline = Number(slot.end_time) || (Number(slot.beg_time) > 0 && conf ? Number(slot.beg_time) + 60 * Number(conf.full_time) : 0);
        if (slot.status === 3 || (deadline > 0 && now() >= deadline)) {
          await rpc(st, 'mine_receive_reward', { mine_index: index }, ['mine_index']);
          claimedAny = true;
        }
      }
    }
    if (claimedAny) {
      info = await rpc(st, 'query_mine_info', {});
      assert(Array.isArray(info.mine_info_list) && info.mine_info_list.length === 3, '矿山槽位快照缺失');
      await rpc(st, 'query_resource_list', {});
    }
    shortages = computeShortages(info);
    var hasGap = mask !== 0 && Object.keys(shortages).some(function (id) { return shortages[id] > 0; });
    if (!hasGap) {
      note(st, mask === 0 ? '未选择研究目标，仅领取成熟矿山奖励' : '已有矿队或库存覆盖所选研究缺口');
    } else {
      for (var i = 0; i < 3; i++) {
        var index = i + 1, slot = info.mine_info_list.find(function (v) { return v.mine_index === index; });
        if (!slot || slot.status !== 1) continue;
        if (!Object.keys(shortages).some(function (id) { return shortages[id] > 0; })) break;
        var roster = port() && port().roster || C.getRoster && C.getRoster(); roster = roster && (roster.roster || roster);
        if (!roster || typeof roster.order !== 'function') { note(st, '矿山派遣阵容未就绪'); continue; }
        var formation = roster.order(9 + index); if (!formation || !formation.length || formation.length === 1 && formation[0] === 1) { note(st, '矿山 ' + index + ' 未配置派遣阵容'); continue; }
        var choices = rewards.all_mine_rewards.filter(function (r) { return r.mine_index === index; }).map(function (r) {
          var parts = r.all_resource_list, last = parts && parts[parts.length - 1], score = 0;
          (last && last.part_resource_list || []).forEach(function (v) { score += Math.min(shortages[v.resource_id] || 0, Number(v.resource_num) || 0); });
          return { level: r.mine_level, score: score };
        }).sort(function (a, b) { return b.score - a.score || b.level - a.level; });
        // Power must come from the formation calculator, never the main squad.
        var calc = st.context && st.context.rules && st.context.rules.formation;
        var power = calc && calc.calculate(port(), 9 + index).power;
        choices = choices.filter(function (v) { var c = rows('mine').find(function (r) { return Number(r.ID) === Number(v.level); }); return c && Number.isFinite(power) && power >= Number(c.battle_point); });
        if (!choices.length) { note(st, '矿山派遣配置或阵容战力未就绪'); continue; }
        var result = await rpc(st, 'mine_start', { mine_index: index, mine_level: choices[0].level });
        assert(result.mine_info && result.mine_info.mine_index === index && result.mine_info.mine_level === choices[0].level && result.mine_info.status === 2, '矿山派遣回包不一致');
        info = await rpc(st, 'query_mine_info', {});
        var dispatched = info.mine_info_list && info.mine_info_list.find(function (v) { return v.mine_index === index; });
        assert(dispatched && dispatched.status === 2 && dispatched.mine_level === choices[0].level, '矿山派遣状态未同步');
        var selectedRewards = rewards.all_mine_rewards.find(function (v) { return v.mine_index === index && v.mine_level === choices[0].level; });
        var segments = selectedRewards && selectedRewards.all_resource_list, yieldRow = segments && segments[segments.length - 1];
        (yieldRow && yieldRow.part_resource_list || []).forEach(function (v) { shortages[v.resource_id] = Math.max(0, (shortages[v.resource_id] || 0) - v.resource_num); });
      }
    }
    var latest = 0;
    assert(Array.isArray(info.mine_info_list) && info.mine_info_list.length === 3, '矿山完成时间快照缺失');
    info.mine_info_list.forEach(function (slot) {
      if (slot.status !== 2) return;
      var conf = rows('mine').find(function (row) { return Number(row.ID) === Number(slot.mine_level); });
      var end = Number(slot.end_time) || Number(slot.beg_time) + 60 * Number(conf && conf.full_time);
      assert(Number.isFinite(end) && end > 0, '矿山完成时间缺失'); latest = Math.max(latest, end);
    });
    st.harvest.mine = { account: st.account, seconds: latest ? Math.max(5, Math.ceil(latest - now())) : 0 };
  }
  async function vanity(st) {
    var rules = rule('VanityRules', ['vanity_maze', 'vanity_pay']); if (!rules) skip('虚空规则或配置未加载');
    await plan(st, rules.query());
    for (var n = 0; n < 24; n++) {
      var state = module('query_vanity_maze_states_ret'); assert(state && Array.isArray(state.states), '虚空进度缺失');
      if (state.finish) return;
      var index = state.states.findIndex(function (v) { return v === 2 || v === 3; }); if (index < 0) return;
      if (state.states[index] === 2 && typeof rules.troop === 'function') {
        var team = rules.troop();
        while (team.troop.indexOf(0) >= 0) {
          var candidate = team.mercs.filter(function (m) {
            return m.battle_num > 0 && team.troop.indexOf(m.instance_id) < 0;
          }).sort(function (a, b) { return b.battle_num - a.battle_num; })[0];
          if (!candidate) break;
          var occupied = team.troop.filter(Boolean).length;
          await plan(st, rules.formation('in', candidate.instance_id));
          team = rules.troop();
          assert(team.troop.indexOf(candidate.instance_id) >= 0 && team.troop.filter(Boolean).length === occupied + 1, '虚空上阵尚未确认');
        }
        if (!team.troop.some(Boolean)) skip('虚空没有可上阵的佣兵或空位');
      }
      var result = await plan(st, state.states[index] === 3 ? rules.recruit(index + 1) : rules.challenge(index + 1));
      if (result && result.result === 'battle_failure') { note(st, '虚空挑战战败'); return; }
      await plan(st, rules.query());
    }
    note(st, '虚空达到单轮操作上限');
  }
  async function voidExchange(st) {
    var rules = rule('VanityRules'), cfg = C.cfg || {};
    if (!rules) skip('虚空商店规则未加载');
    await rpc(st, 'query_vanity_goods', {});
    var goods = rules.goods(), ids = goods.map(function (row) { return row.good_id; });
    var selected = 0, unaffordable = 0, exchanged = 0;
    for (var i = 0; i < ids.length; i++) {
      // Reuse the latest readback, not the opening stock quote, after each buy.
      var row = goods.find(function (item) { return item.good_id === ids[i]; });
      if (!row) continue;
      assert(row.max_count < 0 || row.max_count >= row.cur_count, '虚空商品兑换上限无效');
      var allowed = row.reward_list.every(function (v) {
        if (v.reward_type === 2) return !(v.param1 === 96 && cfg.voidExchangeGoldSoul !== true || v.param1 === 95 && cfg.voidExchangePurpleSoul !== true);
        if (v.reward_type !== 1) return true;
        var item = rows('item').find(function (item) { return Number(item.ID) === v.param1; });
        assert(item && typeof item.name === 'string', '虚空商品道具资料未加载，停止以免误兑灵魂碎片');
        return !(item.name.indexOf('金色灵魂碎片') >= 0 && item.name.indexOf('闪金') < 0 && cfg.voidExchangeGoldSoul !== true
          || item.name.indexOf('紫色灵魂碎片') >= 0 && cfg.voidExchangePurpleSoul !== true);
      });
      if (!allowed) continue;
      selected++;
      var left = row.max_count < 0 ? 500 : row.max_count - row.cur_count;
      if (left <= 0) continue;
      await rpc(st, 'query_resource_list', {});
      var points = resource('vanity_adventure');
      assert(Number.isSafeInteger(points) && points >= 0, '虚空积分状态缺失');
      var num = Math.min(500, left, Math.floor(points / row.price));
      if (num <= 0) { unaffordable++; continue; }
      await plan(st, rules.exchange(row.good_id, num));
      await rpc(st, 'query_vanity_goods', {}); goods = rules.goods();
      var updated = goods.find(function (item) { return item.good_id === row.good_id; });
      assert(updated && updated.cur_count === row.cur_count + num, '虚空兑换次数尚未同步');
      await rpc(st, 'query_resource_list', {});
      assert(resource('vanity_adventure') === points - row.price * num, '虚空兑换积分扣除尚未同步，禁止重复兑换');
      exchanged++;
    }
    if (exchanged && C.log) C.log('虚空商店已兑换 ' + exchanged + ' 项商品');
    if (!selected) note(st, '虚空商店没有符合当前开关的商品');
    else if (unaffordable) note(st, '虚空积分不足，部分商品未兑换');
  }
  async function market(st) {
    var r = await rpc(st, 'query_merchant', {}), cfg = C.cfg || {};
    await rpc(st, 'query_resource_list', {});
    assert(Array.isArray(r.order_list) && Number(r.reset_time) > 0, '商店快照无效');
    for (var i = 0; i < r.order_list.length; i++) {
      var order = r.order_list[i]; if (order.is_done) continue;
      var mystery = order.merchant_type === 2;
      if (mystery || cfg.dailyMarketExchange === false) continue;
      assert(Number.isSafeInteger(order.order_id) && order.order_id > 0 && Number.isInteger(order.merchant_type) && order.merchant_type >= 1 && order.merchant_type <= 5 && typeof order.is_done === 'boolean', '商店订单身份无效');
      var blood = 0, can = true;
      var costs = {};
      [1, 2].forEach(function (j) { var id = Number(order['need_type' + j] || 0), n = Number(order['need_num' + j] || 0); assert(Number.isSafeInteger(id) && id >= 0 && Number.isSafeInteger(n) && n >= 0 && (!!id === !!n), '商店价格无效'); if (id) costs[id] = (costs[id] || 0) + n; });
      Object.keys(costs).forEach(function (id) { can = can && resource(Number(id)) >= costs[id]; if (Number(id) === 2) blood += costs[id]; });
      if (!can) continue;
      if (blood > 0) continue;
      await rpc(st, 'merchant_exchange', { order_id: order.order_id, merchant_type: order.merchant_type }, ['order_id', 'merchant_type']);
      var after = await rpc(st, 'query_merchant', {}), completed = after.order_list && after.order_list.find(function (v) { return v.order_id === order.order_id; });
      assert(after.reset_time > r.reset_time || completed && completed.is_done === true, '商店交易状态未同步');
      await rpc(st, 'query_resource_list', {});
    }
    r = await rpc(st, 'query_merchant', {});
    var normal = r.order_list.filter(function (v) { return v.merchant_type !== 2; });
    if (cfg.dailyMarketExchange && normal.length && normal.every(function (v) { return v.is_done; }) && r.ext_soul_chip_flag === false) await rpc(st, 'merchant_soul_chip', {});
  }
  var mysteryCatalog = {
    '1:10000004':['闪金英雄包',500], '1:10000008':['魂晶全套礼包',500], '1:10000031':['神秘之石',1000],
    '1:10000048':['迷之钥匙',100], '2:25':['初级矿石包',1], '2:26':['中级矿石包',300], '2:27':['高级矿石包',800],
    '2:28':['雷管',50], '2:29':['矿工包',1000], '2:38':['黏土钥匙',50], '2:39':['白银钥匙',100],
    '2:40':['恶魔钥匙',200], '2:56':['宝具券',3200], '2:58':['宇宙陨铁',1500],
    '8:19000123':['斯巴达（金）',1000], '8:19000138':['少年白狼之子（金）',1000], '8:19000118':['生化魔王（金）',1000]
  };
  function mysteryShelf(r) {
    assert(Array.isArray(r.order_list) && Number.isSafeInteger(r.reset_time) && r.reset_time > 0, '神秘商店货架未同步');
    var ids = new Set();
    return r.order_list.filter(function (v) { return v.merchant_type === 2; }).map(function (v) {
      assert(Number.isSafeInteger(v.order_id) && v.order_id > 0 && !ids.has(v.order_id) && typeof v.is_done === 'boolean', '神秘商店订单身份异常');
      ids.add(v.order_id);
      assert(Array.isArray(v.reward_info) && v.reward_info.length, '神秘商店商品资料缺失');
      var keys = [], rewards = v.reward_info.map(function (item) {
        assert([item.reward_type, item.param1, item.param2].every(function (x) { return Number.isSafeInteger(x) && x > 0; }), '神秘商店商品数量无效');
        var key = item.reward_type + ':' + item.param1;
        keys.push(key); return [key, item.param2];
      });
      var price = 0;
      [1,2].forEach(function (j) {
        var id = v['need_type' + j] ?? 0, n = v['need_num' + j] ?? 0;
        assert((id === 0 && n === 0) || (id === 2 && Number.isSafeInteger(n) && n > 0), '神秘商店出现未知付款方式，停止采购');
        price += n;
      });
      assert(Number.isSafeInteger(price) && price > 0, '神秘商店价格缺失');
      var label = rewards.map(function (a) { return (mysteryCatalog[a[0]] || [a[0]])[0] + '×' + a[1]; }).join('+');
      return { id: v.order_id, keys: keys, label: label, price: price, sold: v.is_done, rewards: rewards };
    });
  }
  async function mysteryShop(st, mode) {
    var cfg = C.cfg, selected = (C.mysteryProducts || []).slice(), refresh = cfg.mysteryRefreshLimit;
    var purchased = [], buys = 0, refreshes = 0, spent = 0, fees = 0, matched = 0, reason = '';
    var minPrice = Math.min.apply(null, selected.map(function (key) { return (mysteryCatalog[key] || ['', 1])[1]; }));
    var quote = await rpc(st, 'query_merchant', {}), shelf = mysteryShelf(quote);
    function describe() {
      return shelf.map(function (v) { return v.label + (v.sold ? ' 已售' : ' ' + v.price + '钻'); }).join('、') || '暂无商品';
    }
    function currentSettings() {
      return (mode === 'buy' || cfg.dailyMysteryShop) && cfg === C.cfg && refresh === cfg.mysteryRefreshLimit &&
        JSON.stringify(selected) === JSON.stringify(C.mysteryProducts || []);
    }
    function summary(text) {
      var message = '神秘商店' + (mode === 'preview' ? '货架 · ' + describe() + (Number.isSafeInteger(quote.buy_refresh_times) && quote.buy_refresh_times >= 0 ? ' · 下次刷新 ' + (50 * (quote.buy_refresh_times + 1)) + ' 钻' : '') : '购买 ' + buys + ' 单（' + spent + ' 钻），刷新 ' + refreshes + ' 次（' + fees + ' 钻）' +
        (purchased.length ? ' · ' + purchased.join('、') : '') + (text ? ' · ' + text : ''));
      if (C.log) C.log(message); return message;
    }
    if (mode === 'preview') return summary();
    if (!selected.length) return summary('未选商品，未刷新');
    assert(Number.isSafeInteger(refresh) && refresh >= 0, '单次刷新上限无效');
    await rpc(st, 'query_resource_list', {});
    async function reserve(kind, amount) {
      st.mysteryReservation = null;
      var ok = await C.requestMysteryBudget({ kind: kind, amount: amount });
      alive(st);
      return ok === true || ok && ok.approved === true;
    }
    async function refund() {
      var charge = st.mysteryReservation;
      if (charge) {
        assert(await C.requestMysteryBudget({kind: charge.kind, amount: charge.amount, token: charge.token, generation: charge.generation, operation: 'refund'}), '神秘商店撤销未确认，请核对交易记录');
        st.mysteryReservation = null;
      }
    }
    function sameBatch(a,b) { return a.reset_time === b.reset_time && a.buy_refresh_times === b.buy_refresh_times; }
    async function transact(item, cost) {
      var kind = item ? 'buy' : 'refresh';
      if (!currentSettings()) { reason = '设置已变更，已停止'; return false; }
      if (!await reserve(kind, cost)) { reason = (item ? '购买' : '刷新') + '未获确认，已停止'; return false; }
      var sent = false;
      try {
        var check = await rpc(st, 'query_merchant', {}), latest = mysteryShelf(check);
        await rpc(st, 'query_resource_list', {});
        if (!sameBatch(quote, check) || JSON.stringify(latest) !== JSON.stringify(shelf) || !(resource(2) >= cost) || !currentSettings()) {
          reason = '报价、余额或设置已变化，已取消本笔';
          note(st, '神秘商店' + reason); return false;
        }
        function dispatch() { assert(currentSettings(), '神秘商店设置已变化'); sent = true; }
        if (item) await rpc(st, 'merchant_exchange', {order_id:item.id,merchant_type:2}, ['order_id','merchant_type'], null, dispatch);
        else {
          var reset = await rpc(st, 'merchant_reset', {merchant_type:2}, null, null, dispatch);
          assert(Array.isArray(reset.order_list) && (reset.merchant_type === undefined || reset.merchant_type === 2), '神秘商店刷新回包不符');
        }
      } catch (e) {
        if (sent && e.rejected) { sent = false; reason = '游戏拒绝本笔交易，未继续'; note(st, reason); return false; }
        throw e;
      } finally { if (!sent) await refund(); }
      var after = await rpc(st, 'query_merchant', {}), updated = mysteryShelf(after);
      if (item) {
        var done = updated.find(function (v) { return v.id === item.id; });
        assert(sameBatch(quote, after) && done && done.sold && done.price === item.price && JSON.stringify(done.rewards) === JSON.stringify(item.rewards), '神秘商店购买状态未同步，请核对本笔');
        buys++; spent += cost; purchased.push(item.label);
      } else {
        assert(after.reset_time === quote.reset_time && after.buy_refresh_times === quote.buy_refresh_times + 1, '神秘商店刷新次数未同步，请核对本笔');
        refreshes++; fees += cost;
      }
      await rpc(st, 'query_resource_list', {});
      quote = after; shelf = updated;
      return true;
    }
    while (true) {
      if (!shelf.length) return summary('货架为空，已停止');
      var batch = shelf.slice(), blocked = false;
      for (var i = 0; i < batch.length; i++) {
        var item = batch[i];
        if (item.sold || !item.keys.every(function (k) { return selected.includes(k); })) continue;
        if (!shelf.some(function (v) { return JSON.stringify(v) === JSON.stringify(item); })) return summary('货架已变化，停止本轮');
        matched++;
        if (!(resource(2) >= item.price)) { reason = item.label + ' 需 ' + item.price + ' 钻，余额不足'; blocked = true; continue; }
        if (!await transact(item, item.price)) return summary(reason);
      }
      if (blocked || !refresh) break;
      assert(Number.isSafeInteger(quote.buy_refresh_times) && quote.buy_refresh_times >= 0, '神秘商店刷新次数无效');
      var fee = 50 * (quote.buy_refresh_times + 1);
      if (!Number.isSafeInteger(fee) || fee > refresh) { reason = '下次刷新 ' + fee + ' 钻，超过单次上限 ' + refresh + ' 钻'; break; }
      if (!(resource(2) >= fee + minPrice)) { reason = '刷新后余额不足以购买所选商品，已停止'; break; }
      if (!await transact(null, fee)) break;
    }
    return summary(reason || (!matched ? '未上架所选商品' : ''));
  }
  async function playRecycle(st, rules) {
    var deadline = Date.now() + 30500, timeout = Date.now() + 65000;
    var nativeStage = false, submitted = false;
    st.refineClickCount = 0;
    while (Date.now() < timeout) {
      alive(st);
      var current = module('query_resource_recycle_ret');
      if (current && current.process === 0) return current;
      var view = C.findComponents('RecycleView').find(function (v) {
        return v.node && v.node.activeInHierarchy && v.stage && v.touch;
      });
      if (view) {
        nativeStage = true;
        // RecycleView.update owns submission after the first touch starts its clock.
        if (view.stage === 'clicking' && !view.submitting && view.clicks < 100) {
          var events = C.getCc().Node.EventType;
          view.touch.emit(events.TOUCH_START);
          view.touch.emit(events.TOUCH_END);
        }
        st.refineClickCount = view.clicks;
        submitted = submitted || view.submitting;
        if (view.deadline) deadline = Date.now() + 1000 * (view.deadline - view.rules.now());
      } else if (!nativeStage) {
        // Headless runs have no RecycleView. Count at 5 Hz over the same game window.
        if (Date.now() >= deadline) {
          await plan(st, rules.finish(st.refineClickCount));
          break;
        }
        st.refineClickCount = Math.min(100, st.refineClickCount + 1);
      } else if (!submitted && Date.now() < deadline) {
        skip('炼化小游戏已关闭，请重新启动炼化');
      }
      var seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      await wait(st, '炼化小游戏 ' + st.refineClickCount + '/100 · ' + (seconds ? seconds + ' 秒' : '等待结算'), 0.2);
    }
    var result = module('query_resource_recycle_ret');
    assert(result && result.process === 0, '炼化结算后进度未清零，请核对结果');
    return result;
  }
  // Only use materials from the existing allowlist. All quantities come from
  // the live rule table and the last confirmed inventory, not a fixed recipe.
  function refineCandidates(rules, reserve) {
    return rules.materials().filter(function (m) { return m.ID >= 7 && m.ID <= 24; }).map(function (m) {
      var id = Number(m.ID), stock = resource(id);
      if (!Number.isSafeInteger(stock) || stock <= reserve) return null;
      var unit = Number(m.temperature) / 5, low = Number(m.lower_limit) / 5, high = Number(m.upper_limit) / 5;
      if (!(unit > 0 && low >= 0 && high > 0 && high >= low && Number.isFinite(unit + high))) return null;
      var spare = stock - reserve;
      return { id: id, name: m.name || ('材料' + id), stock: stock, spare: spare, unit: unit, low: low, high: high,
        efficiency: (low + high) / (2 * unit), max: Math.min(spare, rules.max(id)) };
    }).filter(Boolean);
  }
  function refineChoice(options, gap) {
    var available = options.filter(function (v) { return v.max > 0; });
    available.sort(function (a, b) {
      // Near completion prefer a fine-grained finish. Otherwise compare expected
      // progress per heat, then preserve rare materials and depleted stocks.
      var excess = Math.max(0, a.high - gap) - Math.max(0, b.high - gap);
      return excess || b.efficiency - a.efficiency || Number(a.id >= 18) - Number(b.id >= 18) ||
        b.spare - a.spare || a.unit - b.unit || a.id - b.id;
    });
    var best = available[0];
    if (best) best.count = Math.min(best.max, Math.max(1, Math.floor((gap + 1e-9) / best.high)));
    return best;
  }
  async function refine(st, p) {
    var r = await rpc(st, 'query_resource_recycle', {}), rules = rule('RecycleRules', ['resource'], function (T, ts) { return new T(port(), ts.resource); });
    await rpc(st, 'query_resource_list', {});
    function valid(sample) {
      assert(sample && Number.isFinite(sample.temperature) && sample.temperature >= 0 && sample.temperature <= 10000 &&
        Number.isFinite(sample.process) && sample.process >= 0 && sample.process <= 10000, '炼化快照无效');
    }
    function cooling(seconds, planned) {
      st.harvest.refine = { account: st.account, seconds: seconds, heat: r.temperature, estimated: !!planned };
    }
    valid(r);
    if (p.refineProbeOnly) {
      st.refineProbeOnly = true;
      cooling(r.temperature >= 1000 ? Math.max(30, Math.ceil((r.temperature - 999) * 3)) : 0, false);
      return;
    }
    if (!rules) skip('炼化材料规则未加载');
    var batches = 0, rounds = 0, used = new Map(), waiting = '', seconds = 0;
    while (true) {
      alive(st);
      if (r.process >= 10000) {
        r = await playRecycle(st, rules); valid(r); rounds++;
        await rpc(st, 'query_resource_list', {});
      }
      var reserve = C.cfg.refineReserve ?? 1000;
      assert(Number.isSafeInteger(reserve) && reserve >= 0, '炼化库存保留量无效');
      var gap = 10000 - r.process, candidates = refineCandidates(rules, reserve);
      if (!candidates.length) { waiting = '材料已到保留线'; break; }
      if (batches >= 40 || rounds >= 2) { waiting = '分批续跑'; seconds = 30; break; }
      var best = refineChoice(candidates, gap);
      if (!best) {
        // At 1 heat / 3 seconds, cool just enough for a useful batch.
        // If the final stretch fits sooner, do not wait for the usual 10% mark.
        var target = Math.min.apply(null, candidates.map(function (v) {
          var need = v.low > 0 ? Math.ceil(gap / v.low) : Infinity;
          return Math.max(v.unit, Math.min(9001, Math.min(v.spare, need) * v.unit));
        }));
        seconds = Math.max(30, Math.ceil((target - (10000 - r.temperature)) * 3));
        waiting = '等待冷却'; break;
      }
      var before = r.process, add = rules.add(best.id, best.count), check = add.check;
      add.check = function () {
        if (C.cfg.refineReserve !== reserve || !(resource(best.id) >= reserve + best.count)) return '炼化保留量或库存已变化';
        return check ? check.call(add) : '';
      };
      await plan(st, add);
      r = module('query_resource_recycle_ret'); valid(r);
      assert(r.process > before && resource(best.id) <= best.stock - best.count && resource(best.id) >= reserve,
        '炼化进度或扣料未确认，已暂停，请核对库存');
      batches++;
      used.set(best.name, (used.get(best.name) || 0) + best.count);
    }
    cooling(seconds, true);
    var amounts = Array.from(used, function (v) { return v[0] + '×' + v[1]; });
    var detail = (amounts.length ? '投料 ' + amounts.join('、') + ' · ' : '') + '结算 ' + rounds + ' 次 · 进度 ' +
      (Math.floor(r.process) / 100) + '% · 过热 ' + (Math.floor(r.temperature) / 100) + '% · ' + waiting +
      (seconds ? '，预计 ' + Math.ceil(seconds / 60) + ' 分钟后可继续' : '');
    if (!rounds) note(st, '炼化' + detail);
    if (C.log) C.log('炼化' + detail);
    return detail;
  }
  async function caves(st, selectedTypes) {
    var a = C.getApp(), world = C.miningWorld || C.miningRuntime && C.miningRuntime.world || a && a.miningWorld;
    if (!world && st.context) {
      var m = C.mod('MiningWorld.ts');
      if (m && m.MiningWorld) world = new m.MiningWorld(port(), st.context.mining);
    }
    if (world && typeof world.query === 'function') await plan(st, world.query());
    var rules = rule('CaveRules', ['cave_event'], function (T, ts) { return world ? new T(world, ts.cave_event) : null; });
    if (!rules) skip('地下洞窟规则或矿区未就绪');
    await plan(st, rules.query());
    if (world.consume) world.consume();
    var challenged = 0, notesBefore = st.notes.length;
    for (var type = 1; type <= 5; type++) {
      if (selectedTypes && selectedTypes.indexOf(type) < 0) continue;
      if (!rules.isOpen(type)) continue;
      var purchases = 0;
      for (var n = 0; n < 10; n++) {
        if (rules.remaining(type) <= 0 && (!C.cfg.spendAllowCaveBuy || purchases >= 3 || rules.buyLeft(type) <= 0 || !(resource(2) >= rules.price(type)))) break;
        var configured = Number((type <= 2 ? C.cfg.dailyUndergroundLevel : C.cfg.dailyTrollLevel) || 0);
        assert(Number.isSafeInteger(configured) && configured >= 0 && configured <= 12, '洞窟目标等级无效');
        var cap = configured > 0 ? Math.min(configured, rules.level(type)) : rules.level(type), power = rules.power();
        if (!Number.isFinite(power)) { note(st, '洞窟 ' + type + ' 当前阵容战力尚未同步'); break; }
        var candidates = rules.rows(type).filter(function (row) {
          assert(Number.isSafeInteger(row.level) && row.level > 0 && Number.isFinite(Number(row.bp_limit)) && Number(row.bp_limit) >= 0
            && Number.isSafeInteger(Number(row.pickaxe_count)) && Number(row.pickaxe_count) >= 0, '洞窟关卡配置无效');
          return row.level <= cap && Number(row.bp_limit) <= power;
        }).sort(function (a, b) { return b.level - a.level; });
        if (!candidates.length) { note(st, '洞窟 ' + type + ' 当前阵容战力不足，没有可挑战的已解锁关卡'); break; }
        var level = candidates[0].level, bag = module('query_bag_info_ret');
        // Check non-attempt prerequisites before spending on an extra attempt.
        if (!bag || !Number.isSafeInteger(bag.max_count) || bag.item_list !== undefined && !Array.isArray(bag.item_list)
          || bag.max_count - (bag.item_list || []).length < 5) { note(st, '洞窟 ' + type + ' 背包至少需要5个空位'); break; }
        if (!(world.snapshot && world.snapshot.dig_count >= Number(candidates[0].pickaxe_count))) {
          try {
            await refillPicks(st, await rpc(st, 'query_mining_info', {}), Number(candidates[0].pickaxe_count), '洞窟 ' + type + ' ');
            if (world.consume) world.consume();
          } catch (refillError) {
            if (!refillError.skip) throw refillError;
            note(st, refillError.message); break;
          }
          assert(world.snapshot && world.snapshot.dig_count >= Number(candidates[0].pickaxe_count), '洞窟补充后耐久未同步');
        }
        if (rules.remaining(type) <= 0) {
          var purchase = rules.buy(type), verifyPurchase = purchase.verify;
          purchase.verify = function (reply) {
            if (world.consume) world.consume();
            if (verifyPurchase) verifyPurchase.call(purchase, reply);
          };
          await plan(st, purchase);
          if (world.consume) world.consume();
          assert(rules.remaining(type) > 0, '购买后洞窟挑战次数未同步');
          purchases++;
        }
        var before = rules.remaining(type);
        await plan(st, rules.challenge(type, level));
        if (world.consume) world.consume();
        assert(rules.remaining(type) === before - 1, '洞窟挑战次数未同步');
        challenged++;
      }
    }
    if (!challenged && st.notes.length === notesBefore) skip('所选洞窟今天未开放或次数已用完');
  }
  function campaignBudget() {
    var limit = Number((C.cfg || {}).spendBudget);
    if (!(Number.isFinite(limit) && limit >= 0)) return Infinity;
    return Math.max(0, limit - (typeof C.spendTotal === 'function' ? C.spendTotal() : 0));
  }
  function pickCampaignLevel(list, tNow) {
    var available = (list || []).filter(function (lv) { return lv && ['new', 'open'].indexOf(lv.status) >= 0; });
    if (!available.length) return { target: null, minCd: 0 };
    var readyNew = available.filter(function (lv) { return lv.status === 'new' && Number(lv.next_battle_time || 0) <= tNow; }).sort(function (a, b) { return b.level_id - a.level_id; });
    if (readyNew.length) return { target: readyNew[0], minCd: 0 };
    var readyOpen = available.filter(function (lv) { return lv.status === 'open' && Number(lv.next_battle_time || 0) <= tNow; }).sort(function (a, b) { return b.level_id - a.level_id; });
    if (readyOpen.length) return { target: readyOpen[0], minCd: 0 };
    var minCd = available.reduce(function (best, lv) {
      var t = Number(lv.next_battle_time || 0);
      return t < best ? t : best;
    }, Infinity);
    return { target: null, minCd: minCd };
  }
  async function campaign(st) {
    var rules = rule('CampaignRules'); if (!rules) skip('合战规则未加载');
    await plan(st, rules.query());
    var info = module('query_campaign_info_ret');
    assert(info, '合战状态未同步');
    var gate = rules.gate(); if (gate) skip(gate);
    if (typeof rules.detail === 'function' && typeof rules.overtime === 'function' && typeof rules.buy === 'function') {
      await plan(st, rules.detail('overtime'));
      for (var bi = 0; bi < 20; bi++) {
        var ot = rules.overtime();
        if (!ot || !(ot.left > 0)) break;
        await rpc(st, 'query_resource_list', {});
        if (resource(2) < ot.cost || campaignBudget() < ot.cost) { note(st, '合战增援次数未买满：血钻或预算不足'); break; }
        var buyPlan = rules.buy();
        if (buyPlan.check && buyPlan.check()) break;
        var beforeLeft = ot.left, beforeCh = info.challenge_num;
        await plan(st, buyPlan);
        info = await rpc(st, 'query_campaign_info', {});
        assert(info && info.challenge_num >= beforeCh, '合战增援次数未同步');
        var nextOt = rules.overtime();
        if (!nextOt || nextOt.left >= beforeLeft) break;
      }
    }
    if (!(info.challenge_num > 0)) skip('合战没有剩余挑战次数');
    var fought = 0, cdDeadline = Date.now() + 20000;
    while (info.challenge_num > 0) {
      var levels = await rpc(st, 'query_campaign_level', { campaign_id: info.cur_campaign_id });
      assert(Array.isArray(levels.level_info_list), '合战关卡列表未同步');
      var pick = pickCampaignLevel(levels.level_info_list, now());
      if (!pick.target) {
        if (pick.minCd > 0 && pick.minCd - now() <= 15 && Date.now() < cdDeadline) {
          await wait(st, '合战关卡冷却中', 1);
          continue;
        }
        break;
      }
      var lv = pick.target, before = info.challenge_num;
      var battle = rules.fight ? await plan(st, rules.fight(lv.level_id)) : await rpc(st, 'battle_campaign', { level_id: lv.level_id });
      assert(typeof battle.is_winner === 'boolean', '合战胜负缺失');
      var next = await rpc(st, 'query_campaign_info', {});
      assert(next.cur_campaign_id === info.cur_campaign_id && next.challenge_num < before, '合战赛季或挑战次数未同步');
      info = next; fought++;
    }
    if (typeof rules.detail === 'function' && typeof rules.buffs === 'function' && typeof rules.buff === 'function') {
      await plan(st, rules.detail('buffs'));
      for (var ci = 0; ci < 20; ci++) {
        info = await rpc(st, 'query_campaign_info', {});
        var rowsList = rules.buffs().rows || [], scoreBuff = rowsList.find(function (b) { return Number(b.type) === 6; });
        if (!scoreBuff || !(Number(scoreBuff.req_exp) > 0) || Number(info.exp) < Number(scoreBuff.req_exp)) break;
        var prevExp = Number(info.exp), buffPlan = rules.buff(6);
        if (buffPlan.check && buffPlan.check()) break;
        await plan(st, buffPlan);
        info = await rpc(st, 'query_campaign_info', {});
        if (!(Number(info.exp) < prevExp)) break;
      }
    }
    if (!fought) skip('合战当前没有开放且冷却结束的关卡');
  }
  async function expedition(st) {
    var rules = rule('ExpeditionRules', ['pvp_ladder_grouping', 'pvp_ladder_num']); if (!rules) skip('宿命远征规则未加载');
    var reply = await plan(st, rules.query());
    if (reply && reply.result === 'season_not_open') skip('宿命远征本期未开放');
    var gate = rules.gate(); if (gate) skip(gate);
    var fought = new Set(), battles = 0;
    for (;;) {
      var state = rules.state(), before = state.reduce_challenge_times;
      if (before <= 0) { if (!battles) skip('宿命远征没有剩余挑战次数'); return; }
      var enemy = rules.enemies().find(function (e) { return !fought.has(e.enemy_id); });
      if (!enemy) {
        var searches = state.reduce_search_times;
        if (!(Number.isSafeInteger(searches) && searches > 0)) { note(st, '本批远征对手已打完，免费搜索次数已用完'); return; }
        var season = state.season_begin_time;
        await plan(st, rules.refresh());
        var refreshed = rules.state();
        assert(refreshed.season_begin_time === season && refreshed.reduce_search_times === searches - 1 && refreshed.reduce_challenge_times === before, '远征搜索次数或赛季未同步');
        if (!rules.enemies().length) { note(st, '远征搜索没有返回对手'); return; }
        fought.clear(); continue;
      }
      await plan(st, rules.fight(enemy));
      var after = rules.state();
      assert(after.season_begin_time === state.season_begin_time && after.reduce_challenge_times === before - 1, '远征赛季或挑战次数未同步');
      battles++; fought.add(enemy.enemy_id);
    }
  }
  async function carnival(st) {
    var rules = rule('CarnivalRules', ['carnival_token', 'mercenary_exchange']); if (!rules) skip('活动规则未加载');
    await rpc(st, 'query_carnival_config', {}); await rpc(st, 'query_carnival_info', {});
    var configs = rules.visible();
    for (var i = 0; i < configs.length; i++) {
      var cfg = configs[i];
      for (var j = 1; j <= rules.stages(cfg); j++) {
        if (cfg.carnival_type === 15) {
          var fund = rules.info(cfg.key);
          if (!(fund.cur_value_multi[j - 1] > 0)) continue;
          var profit = rules.fundProfit(cfg.key, j); if (profit.check && profit.check()) continue;
          await plan(st, profit); continue;
        }
        var state = rules.step(cfg.key, j);
        if (!state || state.status !== 'ready' || state.costs && state.costs.some(function (c) { return c.count > 0; })) continue;
        var p;
        try { p = rules.claim(cfg.key, j); if (p.check && p.check()) continue; }
        catch (err) { note(st, '活动奖励 ' + cfg.key + ' / ' + j + '：' + err.message); continue; }
        await plan(st, p);
      }
    }
  }
  async function cultivateDaily(st, action) {
    var ctx = st.context, ctrl = ctx && ctx.controller, roster = port().roster, rules = ctx && ctx.rules;
    if (!ctrl || typeof ctrl.cultivate !== 'function' || !rules || !rules.quote || !roster || !roster.all) skip('佣兵培养规则未就绪');
    await rpc(st, 'query_troop_info', {}); await rpc(st, 'query_resource_list', {});
    var choices = roster.all().map(function (merc) { return { merc: merc, quote: rules.quote(merc, action, port(), 0) }; }).filter(function (v) {
      return !v.quote.error && v.quote.costs.every(function (cost) { return cost.id !== 2 && Number.isFinite(cost.have) && cost.have >= cost.amount; });
    }).sort(function (a, b) { return (action === 'forge' ? a.merc.weapon_lv - b.merc.weapon_lv : a.merc.level - b.merc.level) || a.merc.instance_id - b.merc.instance_id; });
    if (!choices.length) skip('没有材料足够的佣兵培养目标');
    var chosen = choices[0], before = JSON.stringify(chosen.merc);
    var outcome = await controllerAction(st, function () { return ctrl.cultivate(chosen.quote); }, 'cultivationOutcome');
    assert(outcome.instance === chosen.merc.instance_id && outcome.action === action && JSON.stringify(roster.get(chosen.merc.instance_id)) !== before, '佣兵培养目标或结果未同步');
  }
  async function ladder(st) {
    var rules = rule('LadderRules'); if (!rules) skip('排名赛规则未加载');
    await plan(st, rules.query());
    var snapshot = rules.snapshot(); if (snapshot.left <= 0) return;
    if (rules.challengeLimit(snapshot)) skip(rules.challengeLimit(snapshot));
    var rivals = snapshot.rivals.slice().sort(function (a, b) { return Number(a.battle_point) - Number(b.battle_point) || a.rank - b.rank; });
    if (!rivals.length) return;
    await plan(st, rules.challenge(rivals[0].rank));
  }
  async function encounters(st, p) {
    var session = C.getSession(), role = String(session.serverId || '') + ':' + st.account;
    if (p && p.role && String(p.role) !== role) skip('奇遇恢复角色与当前区服角色不一致');
    st.phase = 'encounter'; st.encounterRole = role;
    // Full depletion needs the coordinate miner to discover new random events.
    // Never report a day as cleared merely because the current event list is empty.
    var info = await rpc(st, 'query_mining_info', {});
    if (info.event_count !== 0 || !Array.isArray(info.random_event_list) || info.random_event_list.length) skip('奇遇尚未清空，需要矿区调度器继续探索后补办');
    var dayStart = Math.floor((now() + 28800) / 86400) * 86400 - 28800;
    if (!C.encounterClearDays || typeof C.encounterClearDays !== 'object' || Array.isArray(C.encounterClearDays)) C.encounterClearDays = {}; C.encounterClearDays[role] = dayStart;
    st.encounterClearDays = C.encounterClearDays; st.encounterClearDone = { role: role, day: dayStart };
  }
  // The two rewards have independent daily marks. Never infer a paid tier
  // for one reward from the tier selected for the other.
  async function dailyWish(st, rules, type) {
    var gold = type === 'alchemy', label = gold ? '金币祈愿' : '经验祈愿';
    var enabledKey = gold ? 'dailyFreeAlchemy' : 'dailyFreePrayer';
    var tierKey = gold ? 'dailyAlchemyTier' : 'dailyPrayerTier', tier = C.cfg[tierKey];
    var infoKey = type + '_info', payKey = type + '_pay', command = 'take_daily_' + type;
    assert(Number.isInteger(tier) && tier >= 1 && tier <= 3, label + '档位无效');
    var cost = [0, 30, 60][tier - 1], gain = tier === 3 ? 2 : 1;
    var info = await rpc(st, 'query_daily', {}), state = info[infoKey];
    assert(state && Number.isInteger(state.mark) && state.mark >= 0 && state.mark <= 3 &&
      Number.isInteger(state.level) && state.level >= 0 && state.level <= 120, label + '状态缺失');
    var level = state.level, next = level + gain;
    if (state.mark) return label + '今日已领取（第 ' + state.mark + ' 档）';
    if (level === 120) return label + '已满级';
    if (next > 120) skip(label + '本档超过 120 级上限，请改选低档');
    function checkQuote(current) {
      var row = current && Array.isArray(current.daily_data) && current.daily_data[tier - 1];
      var status = current && current[infoKey];
      if (!row || row[payKey] !== cost) skip(label + '报价与所选档位不符，未消费');
      if (!status || status.mark !== 0 || status.level !== level || C.cfg[enabledKey] !== true || C.cfg[tierKey] !== tier)
        skip(label + '设置或领取状态已变化，未消费');
      if (cost && (!Number.isSafeInteger(current.daily_clear_time) || Math.floor((current.daily_clear_time + 28800) / 86400) !== st.day))
        skip(label + '当天报价未同步，未消费');
    }
    checkQuote(info);
    if (cost) await rpc(st, 'query_resource_list', {});
    var balance = resource(2), writes = st.writesTotal;
    function beforeTake() {
      checkQuote(module('query_daily_ret') || info);
      if (cost && (!Number.isSafeInteger(resource(2)) || resource(2) < cost || campaignBudget() < cost))
        skip(label + '需要 ' + cost + ' 血钻，余额或预算不足');
      balance = resource(2);
    }
    beforeTake();
    try {
      if (rules) {
        // The native verifier reads both daily and liveness, including when
        // the user has disabled the optional reward-collection step.
        if (!module('query_liveness_info_ret')) await rpc(st, 'query_liveness_info', {});
        var action = rules.take(type, tier), onSend = action.onSend;
        assert(action.name === command && action.body && action.body.index === tier && !action.readonly, label + '目标不一致');
        action.onSend = function () { beforeTake(); if (onSend) onSend.call(action); };
        await plan(st, action);
      } else {
        var result = await rpc(st, command, { index: tier }, null, null, beforeTake);
        var ack = result[infoKey];
        assert(ack && ack.mark === tier && ack.level === next, label + '回包不一致');
      }
      if (cost) {
        var after = (await rpc(st, 'query_daily', {}))[infoKey];
        await rpc(st, 'query_resource_list', {});
        assert(after && after.mark === tier && after.level === next && balance - resource(2) === cost,
          label + '领取记录或扣钻金额未确认，请核对后再操作');
      }
    } catch (err) {
      if (cost && st.writesTotal > writes && !err.rejected) {
        markUncertain(st, label + '结果未确认，请重新加载后核对，禁止自动重发');
        err.uncertain = true;
      }
      throw err;
    }
    return label + ' · ' + (cost ? cost + ' 血钻' : '免费') + ' · 等级 ' + level + ' → ' + next;
  }
  async function daily(st, p) {
    var cfg = C.cfg || {}, scope = p.scope;
    function selected(key) { return !scope || (Array.isArray(scope) ? scope.indexOf(key) >= 0 : scope[key] === true); }
    function on(key) { return cfg[key] !== false && (selected(key) || selected(reportKeys[key] || key)); }
    function task(id) { return cfg['dailyTask' + id] !== false && selected(String(id)); }
    var queue = [];
    function enqueue(name, fn) { queue.push({name: name, fn: fn}); }
    function run(key, fn) { if (on(key)) enqueue(key, fn); }
    if (p.shopMode === 'preview' || p.shopMode === 'buy') {
      await part(st, 'dailyMysteryShop', function () { return mysteryShop(st, p.shopMode); });
      return st.dailyReport.rows[0].detail;
    }
    if (p.refineOnly) { await part(st, 'dailyRefine', function () { return refine(st, p); }); return; }
    if (p.checkinOnly) {
      var check = await rpc(st, 'query_daily', {}), slot = ((now() + 28800) % 86400) / 3600;
      var bit = 1 << (slot < 12 ? 0 : slot < 18 ? 1 : 2);
      assert(Number.isInteger(check.check_in_mark) && Number.isInteger(check.check_in_count), '签到状态缺失');
      if (!(check.check_in_mark & bit)) { var signed = await rpc(st, 'take_check_in_reward', {}); assert(signed.mark === (check.check_in_mark | bit) && signed.check_in_count === check.check_in_count + 1, '签到回包不一致'); }
      return;
    }
    async function claimThresholds(r) {
      assert(r && (r.receive_list === undefined || Array.isArray(r.receive_list)), '活跃档位快照缺失');
      var thresholds = (Array.isArray(r.receive_list) ? r.receive_list : []).slice();
      for (var j = 0; j < thresholds.length; j++) {
        if (!Array.isArray(r.receive_list) || r.receive_list.indexOf(thresholds[j]) < 0) continue;
        if (rules) await plan(st, rules.claimThreshold(thresholds[j])); else await rpc(st, 'get_activity_reward', { index: thresholds[j] }, ['index']);
        r = await rpc(st, 'query_liveness_info', {}); assert(r.receive_list === undefined || Array.isArray(r.receive_list) && r.receive_list.indexOf(thresholds[j]) < 0, '活跃门槛领取未同步');
      }
    }
    var rules = rule('DailyRules', ['liveness', 'liveness_value_reward']);
    async function checkIn() {
      var info = await rpc(st, 'query_daily', {});
      var hour = ((now() + 28800) % 86400) / 3600, bit = 1 << (hour < 12 ? 0 : hour < 18 ? 1 : 2);
      assert(Number.isInteger(info.check_in_mark), '签到状态缺失'); if (info.check_in_mark & bit) return;
      if (rules && !module('query_liveness_info_ret')) await rpc(st, 'query_liveness_info', {});
      if (rules) await plan(st, rules.checkIn()); else { var r = await rpc(st, 'take_check_in_reward', {}); assert(r.mark === (info.check_in_mark | bit) && r.check_in_count === info.check_in_count + 1, '签到状态不一致'); }
    }
    if (p.scheduledCheckin) enqueue('checkin', checkIn);
    if (cfg.dailyRewards !== false && selected('rewards_preclaim')) enqueue('活跃宝箱预领', async function () {
      if (rules && !module('query_daily_ret')) await rpc(st, 'query_daily', {});
      await claimThresholds(await rpc(st, 'query_liveness_info', {}));
    });
    run('dailyMail', async function () {
      var r = await rpc(st, 'query_mail_info', {});
      // Official MailState.apply treats a missing mail_list as an empty inbox.
      if (!Array.isArray(r.mail_list)) { note(st, '邮件列表为空或未同步，本轮跳过邮件'); C.log('邮件列表缺失：' + JSON.stringify(r).slice(0, 160)); return; }
      for (var i = 0; i < r.mail_list.length; i++) if (r.mail_list[i].mark_read === false) {
        var ctx = st.context, mail = ctx && ctx.mail, ctrl = ctx && ctx.controller;
        if (mail && ctrl && typeof ctrl.openMail === 'function') {
          var quote = mail.quote(port(), r.mail_list[i].id); if (quote.error) { note(st, quote.error); continue; }
          var outcome = await controllerAction(st, function () { return ctrl.openMail(quote, mail); }, 'mailOutcome');
          assert(outcome.mail && outcome.mail.id === quote.mail.id, '邮件领取目标不一致');
        } else {
          await rpc(st, 'open_mail', { id: r.mail_list[i].id }, ['id']);
          var reread = await rpc(st, 'query_mail_info', {});
          assert(Array.isArray(reread.mail_list) && !reread.mail_list.some(function (v) { return v.id === r.mail_list[i].id && v.mark_read === false; }), '邮件领取状态未同步');
        }
      }
    });
    if (!p.scheduledCheckin && (on('dailyCheckinAll') || task(1) || (cfg.dailyTask1 !== false && selected('checkin_all')))) enqueue('checkin', checkIn);
    if (on('dailyFreePrayer')) enqueue('prayer', function () { return dailyWish(st, rules, 'prayer'); });
    if (on('dailyFreeAlchemy')) enqueue('alchemy', function () { return dailyWish(st, rules, 'alchemy'); });
    var goldSummons = 0;
    run('dailyGoldSummon', async function () {
      var info;
      await rpc(st, 'query_troop_info', {});
      for (var n = 0; n < 4; n++) {
        await rpc(st, 'query_resource_list', {}); info = await rpc(st, 'query_daily', {});
        if (!(info.gold_recruit_cost >= 0 && info.gold_recruit_cost <= 20000000 && resource(1) >= info.gold_recruit_cost)) skip('金币不足或召唤价格达到保留上限');
        var ctx = st.context, m = C.mod && C.mod('RecruitRules.ts');
        if (m && m.recruitAction && ctx) await plan(st, m.recruitAction(port(), 'recruiting_door'));
        else await rpc(st, 'recruit_mercenary', { door_type: 'recruiting_door' }, ['door_type']);
        goldSummons++;
        await rpc(st, 'query_troop_info', {});
      }
    });
    if (on('dailyGiftAll') || task(3)) enqueue(on('dailyGiftAll') ? 'dailyGiftAll' : '3', async function () {
        var s = await rpc(st, 'query_social_info', {});
        // Official SocialRules treats missing friends/send_gift_times as empty.
        if (s.daily_friend_gift === undefined) s = Object.assign({}, s, {daily_friend_gift: []});
        if (!Array.isArray(s.friends) || !Array.isArray(s.daily_friend_gift) || !Number.isSafeInteger(s.max_daily_friendship_pt) || !Number.isSafeInteger(s.daily_friendship_pt)) {
          note(st, '好友列表为空或未同步，本轮跳过赠礼'); C.log('好友状态缺失：' + JSON.stringify(s).slice(0, 160)); return;
        }
      for (var i = 0; i < s.friends.length; i++) {
        var id = typeof s.friends[i] === 'string' ? s.friends[i] : s.friends[i].user_id; assert(typeof id === 'string' && !!id, '好友 ID 无效');
        if (s.daily_friend_gift.indexOf(id) >= 0 || s.max_daily_friendship_pt - s.daily_friendship_pt < 10) continue;
        await rpc(st, 'send_gift', { user_id: id }, ['user_id']); s = await rpc(st, 'query_social_info', {});
        if (!Array.isArray(s.daily_friend_gift) || s.daily_friend_gift.indexOf(id) < 0) { note(st, '好友赠送状态未同步，停止本轮赠礼'); return; }
        if (!on('dailyGiftAll')) break;
      }
    });
    run('dailyVipReward', async function () { var r = await rpc(st, 'query_vip', {}), v = r.vip_list && r.vip_list[0]; if (v && v.reward_mark === 1 && v.end_time >= now()) await rpc(st, 'take_vip_reward', { vip_type: 1 }); });
    if (task(4)) enqueue('4', function () { return cultivateDaily(st, 'forge'); });
    if (task(6)) enqueue('6', function () { return ladder(st); });
    if (task(8)) enqueue('8', async function () {
      if (goldSummons) return '金币召唤已完成活跃任务';
      await rpc(st, 'query_resource_list', {}); await rpc(st, 'query_troop_info', {});
      if (!(resource(37) >= 150)) skip('友情点不足，不使用血钻召唤');
      var recruit = C.mod && C.mod('RecruitRules.ts');
      if (recruit && recruit.recruitAction) await plan(st, recruit.recruitAction(port(), 'friendship_door'));
      else await rpc(st, 'recruit_mercenary', { door_type: 'friendship_door' }, ['door_type']);
    });
    if (task(15)) enqueue('15', function () { return cultivateDaily(st, 'level'); });
    if (task(2)) enqueue('workshop', function () { return workshop(st, { mode: 'both' }); });
    if (task(5)) enqueue('arena', function () { return arena(st, {freeOnly: true}); });
    if (task(7)) enqueue('escort', function () { return escort(st); });
    if (task(14)) enqueue('14', function () { return escortRob(st); });
    if (task(9)) enqueue('9', function () { return caves(st, [3, 4, 5]); });
    if (task(10)) enqueue('10', function () { return caves(st, [1, 2]); });
    if (task(12) && C.growthRunners) enqueue('12', async function () {
      var live = await rpc(st, 'query_liveness_info', {});
      assert(Array.isArray(live.liveness_list), '首领试炼活跃记录未同步');
      var trial = live.liveness_list.find(function (v) { return v.liveness_id === 12; });
      if (trial && (trial.is_reward || trial.completion_count >= 1)) return '首领试炼已完成，未再消耗恶魔勋章';
      return C.growthRunners.mining_boss(st, { count: 1 });
    });
    if (task(13) && C.growthRunners) enqueue('13', function () { return C.growthRunners.rune(st, { upgradeOnly: true }); });
    if (cfg.dailyEvents !== false) {
      if (selected('events_enabled') || selected('campaign')) enqueue('campaign', function () { return campaign(st); });
      if (selected('events_enabled') || selected('expedition')) enqueue('expedition', function () { return expedition(st); });
    }
    run('dailyGuildBoss', function () { return guildBoss(st, { daily: true, count: 1 }); });
    run('dailyVoidChallenge', function () { return vanity(st); });
    run('dailyVoidExchange', function () { return voidExchange(st); });
    run('dailyMarketExchange', function () { return market(st); });
    run('dailyMysteryShop', function () { return mysteryShop(st, 'daily'); });
    run('dailyActivityRewards', function () { return carnival(st); });
    run('dailyMineGuards', function () { return mineGuards(st); });
    run('dailyIncludeMine', function () { return mine(st); });
    run('dailyRefine', function () { return refine(st, p); });
    run('dailyRewards', async function () {
      if (rules && !module('query_daily_ret')) await rpc(st, 'query_daily', {});
      var r = await rpc(st, 'query_liveness_info', {}); assert(Array.isArray(r.liveness_list) && (r.receive_list === undefined || Array.isArray(r.receive_list)), '活跃奖励快照缺失');
      for (var i = 0; i < r.liveness_list.length; i++) {
        var item = r.liveness_list[i]; if (item.is_reward) continue;
        if (!rules) {
          var conf = rows('liveness').find(function (row) { return Number(row.liveness_id === undefined ? row.ID : row.liveness_id) === Number(item.liveness_id); });
          if (!conf) { note(st, '活跃任务领取需要规则表'); continue; }
          if (!(Number.isSafeInteger(item.completion_count) && item.completion_count >= Number(conf.condition_count))) continue;
          await rpc(st, 'get_liveness_reward', { liveness_id: item.liveness_id }, ['liveness_id']);
          var refreshed = await rpc(st, 'query_liveness_info', {});
          assert(Array.isArray(refreshed.liveness_list) && refreshed.liveness_list.some(function (v) { return v.liveness_id === item.liveness_id && v.is_reward === true; }), '活跃任务领取未同步');
          await rpc(st, 'query_resource_list', {}); await rpc(st, 'query_bag_info', {});
        } else {
          var claim;
          try {
            var taskRow = rules.task && rules.task(item.liveness_id);
            if (taskRow && item.completion_count < Number(taskRow.condition_count)) continue;
            claim = rules.claimTask(item.liveness_id);
            var reason = claim.check && claim.check();
            if (reason) { note(st, '活跃任务 ' + item.liveness_id + '：' + reason); continue; }
          } catch (err) { note(st, '活跃任务 ' + item.liveness_id + '：' + err.message); continue; }
          await plan(st, claim);
        }
      }
      r = await rpc(st, 'query_liveness_info', {});
      await claimThresholds(r);
    });
    if (task(11)) enqueue('11', function () { return encounters(st, p); });
    if (scope && !queue.length) note(st, '没有可补办的已启用项目，请核对日常清单');
    for (var pos = 0; pos < queue.length; pos++) {
      try { await part(st, queue[pos].name, queue[pos].fn); }
      catch (err) {
        var uncertainKeys = new Set(st.dailyReport.rows.filter(function (r) { return r.status === '未确认' && !r.retry; }).map(function (r) { return r.key; }));
        queue.slice(pos + 1).forEach(function (q) {
          var key = reportKeys[q.name] || q.name;
          st.dailyReport.rows.push({key: key, name: q.name, status: '未执行', detail: '前一项中断，本项尚未开始', retry: !uncertainKeys.has(key)});
        });
        throw err;
      }
    }
    C.dailyReview = st.dailyReport;
  }
  register('daily', daily);
  C.ops.start_daily_unfinished = function (p) {
    if (!p || String(p.account) !== account() || p.day !== Math.floor((now() + 28800) / 86400)) return false;
    return start('daily', daily, p);
  };
  C.ops.start_daily_encounter_resume = function (p) { return start('daily', function (st) { return part(st, '11', function () { return encounters(st, p); }); }, p); };
  C.ops.daily_report = function () { var st = C.activeTask; return st && st.kind === 'daily' ? st.dailyReport : C.dailyReview || { items: [] }; };
  register('escort_followup', escort);
  C.ops.start_mine_collect = function (p) { return start('mine', mine, p); };
  C.ops.mine_step = function () { return step('mine'); };
  register('workshop', workshop); register('guild_boss', guildBoss); register('arena', arena);
  register('void', vanity); register('void_exchange', voidExchange);
}());
