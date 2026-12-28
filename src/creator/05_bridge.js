(function () {
  'use strict';
  var C = window.__MWA_CREATOR = window.__MWA_CREATOR || {};
  if (C.disposeBridge) C.disposeBridge();
  var CORE_TICK_INTERVAL_MS = 20;
  var BATTLE_SKIP_INTERVAL_MS = 16;
  var timer = 0, skipTimer = 0, skipInterval = 0, disposed = false, lastError = '', tickPending = null;
  var fastScheduled = false, fastChannel = null;
  function runFastMiningTick() {
    fastScheduled = false;
    if (disposed || tickPending || !C.cfg.enabled) return;
    if (typeof C.miningTickOnly === 'function') {
      try { C.miningTickOnly(); } catch (e) { report(e); }
    } else {
      safeTick();
    }
  }
  C.kickMiningTick = function () {
    if (disposed || !C.cfg.enabled || fastScheduled) return;
    fastScheduled = true;
    if (!fastChannel && typeof MessageChannel === 'function') {
      fastChannel = new MessageChannel();
      fastChannel.port1.onmessage = runFastMiningTick;
    }
    if (fastChannel) fastChannel.port2.postMessage(null);
    else setTimeout(runFastMiningTick, 0);
  };
  function report(e) { var message = String(e && e.message || e); if (C.log && lastError !== message) C.log(message); lastError = message; }
  function activeFlag() { C.taskActive = !!C.pvpTaskActive || !!C.bridgeTaskDraining || !!(C.activeTask && C.activeTask.status === 'running'); }
  function safeTick() {
    if (disposed || tickPending) return tickPending;
    try {
      var result = C.tickOnce();
      if (result && typeof result.then === 'function') {
        tickPending = Promise.resolve(result).catch(report).finally(function () { tickPending = null; });
        return tickPending;
      }
    } catch (e) { report(e); }
  }
  function schedule() {
    clearTimeout(timer);
    if (disposed) return;
    timer = setTimeout(function () {
      timer = 0;
      var pending = safeTick();
      if (pending) pending.then(schedule); else schedule();
    }, C.cfg.enabled || C.taskActive || C.pvpTaskActive ? CORE_TICK_INTERVAL_MS : 250);
  }
  C.kickTick = function (delayMs) {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(function () {
      timer = 0;
      var pending = safeTick();
      if (pending) pending.then(schedule); else schedule();
    }, Math.max(0, Number(delayMs) || 0));
  };
  function overlayActive() {
    return typeof C.isAutomationOverlayActive === 'function' ? C.isAutomationOverlayActive() : !!(C.cfg.enabled || C.taskActive || C.pvpTaskActive);
  }
  function skip() {
    try {
      syncSkipTimer();
      if (disposed || !skipTimer || !C.ensureReady()) return;
      var autoOverlay = overlayActive();
      if (!C.cfg.autoSkipBattle && !autoOverlay) { syncSkipTimer(); return; }
      if (C.cfg.autoSkipBattle) {
        if (typeof C.trySkipBattle === 'function') C.trySkipBattle();
        else {
          var battles = C.findComponents ? C.findComponents('BattleView') : [];
          battles.forEach(function (view) {
            if (!view || view.closed) return;
            if (!view.started) {
              if (view.options && typeof view.options.onExit === 'function' && (!view.node || view.node.activeInHierarchy !== false) && typeof view.close === 'function') view.close();
              return;
            }
            if (!view.ended && !view.skip && typeof view.skipToEnd === 'function') view.skipToEnd();
            if (view.ended && !view.closed && typeof view.close === 'function') view.close();
          });
        }
      }
      if (autoOverlay) {
        if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
        if (typeof C.recoverUiInteraction === 'function') C.recoverUiInteraction();
      }
    } catch (e) { report(e); }
  }
  function syncSkipTimer() {
    var needed = !disposed && (C.cfg.autoSkipBattle || overlayActive());
    var interval = overlayActive() ? BATTLE_SKIP_INTERVAL_MS : 250;
    if (needed && skipTimer && interval === skipInterval) return;
    if (skipTimer) clearInterval(skipTimer);
    skipInterval = interval;
    skipTimer = needed ? setInterval(skip, interval) : 0;
  }
  syncSkipTimer();
  function getConfig() { return Object.assign({}, C.cfg); }
  function setOptions(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return false;
    Object.keys(values).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(C.DEFAULTS, key)) return;
      var def = C.DEFAULTS[key], value = values[key];
      if (typeof def === 'number') {
        value = Number(value); if (!Number.isFinite(value)) value = def;
        if (key === 'battleReplaySpeed' && [100, 125, 150, 200].indexOf(value) < 0) value = 100;
        if (key === 'horizontalStartDepth') value = Math.floor(Math.max(1, Math.min(9999, value)));
        if (key === 'horizontalBandMinY' || key === 'horizontalBandMaxY') value = Math.floor(Math.max(0, Math.min(9999, value)));
        if (key === 'workshopDepth') value = Math.floor(Math.max(1, Math.min(9999, value)));
        if (key === 'workshopMinutes') value = Math.floor(Math.max(1, Math.min(1440, value)));
        if (key === 'mysticStoneThreshold') value = Math.floor(Math.max(2, Math.min(9999, value)));
        if (key === 'mysticStoneResetTier' && [1, 100, 200, 300, 350].indexOf(value) < 0) value = 1;
        if (key === 'miningTntMinSaving') value = Math.floor(Math.max(1, Math.min(90, value)));
        if (key === 'maxDigTime') value = Math.max(1, Math.min(3600, value));
        if (key === 'dailyAlchemyTier' || key === 'dailyPrayerTier') value = [1, 2, 3].includes(values[key]) ? value : 1;
        if (key === 'dailyTrollLevel' || key === 'dailyUndergroundLevel') value = Math.floor(Math.max(0, Math.min(12, value)));
        if (['reserveTnt', 'refineReserve', 'guildBossCount', 'mysteryRefreshLimit',
          'spendBase', 'spendDay'].indexOf(key) >= 0)
          value = Math.floor(Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, value)));
      } else value = value === true;
      C.cfg[key] = value;
    });
    syncSkipTimer(); schedule(); return true;
  }
  function hook(name, fallback) { return typeof C[name] === 'function' ? C[name]() : fallback; }
  function snapshot(cursor, epoch) {
    var ready = C.ensureReady(), logEpoch = C.logEpoch || 0;
    var since = Number.isSafeInteger(cursor) && cursor >= 0 && epoch === logEpoch ? cursor : 0;
    var all = Array.isArray(C.logs) ? C.logs.slice() : [];
    var status = hook('statusInfo', {}), cfg = getConfig();
    if (typeof status === 'string') status = { status: status };
    return Object.assign({ ready: ready, enabled: !!C.cfg.enabled, account: ready && C.getPlayer() ? String(C.getPlayer().ownId || '') : '',
      status: ready ? '自动助手就绪' : '等待游戏加载', detail: lastError,
      stats: hook('statsSummary', { dig: 0, golem: 0, boss: 0, win: 0, lose: 0, chest: 0, mine: 0 }),
      mining: hook('miningSnapshot', {}), mine: hook('mineSummary', { plan: '', reason: '', slots: [] }),
      miningStats: hook('miningStats', {}), miningWait: C.miningWait || '', miningRoute: C.miningRoute || [],
      dailyReview: hook('dailyReview', C.dailyReview || ''), guildBossDone: C.guildBossDone && !Array.isArray(C.guildBossDone) ? C.guildBossDone : {},
      encounterClearDays: C.encounterClearDays && !Array.isArray(C.encounterClearDays) ? C.encounterClearDays : {}, spendTotal: C.spend ? C.spend.session : C.spendTotal || 0, auditSeq: C.auditSeq || 0
    }, status, { ready: ready, backend: 'creator-3.8.8', cfg: cfg, appCfg: cfg,
      logs: all.filter(function (r) { return r.seq > since; }), logSeq: C.logSeq || 0,
      logEpoch: logEpoch, allLogs: all });
  }
  function runCmd(op, payload) {
    try {
      if (!C.ops || !Object.prototype.hasOwnProperty.call(C.ops, op)) return { ok: false, err: '未知命令：' + op };
      var starting = /^start_|_start$/.test(op);
      var samePvpRequest = starting && typeof C.pvpStartMatches === 'function' && C.pvpStartMatches(op, payload || {});
      if (starting && (C.pvpTaskActive || C.bridgeTaskDraining) && !samePvpRequest) return { ok: false, err: '当前任务的在途操作尚未结束' };
      if (starting && C.pvpNeedsReload && C.pvpNeedsReload()) return { ok: false, err: '上次操作结果未确认，请重新加载客户端后再试' };
      if (starting && C.nativeRecoveryRequired && C.nativeRecoveryRequired()) return { ok: false, err: C.nativeRecoveryRequired() };
      var result = C.ops[op](payload || {});
      if (result && typeof result.then === 'function') {
        // A promise cannot cross ExecuteScript's synchronous DTO boundary.
        result.catch(report);
        return { ok: false, err: '命令错误：异步处理器必须使用 start/status 协议' };
      }
      if (starting) {
        activeFlag();
        if (result !== false && !(result && result.ok === false)) C.taskActive = true;
      }
      if (/_step$|_status$/.test(op) && result && result.done) {
        var hadAutomation = !!(C.taskActive || C.pvpTaskActive || (C.activeTask && C.activeTask.status === 'running'));
        if (C.activeTask && C.activeTask.status !== 'running') C.activeTask = null;
        if (hadAutomation && typeof C.extendPopupAutoClose === 'function') C.extendPopupAutoClose(4000);
        if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
        if (typeof C.recoverUiInteraction === 'function') C.recoverUiInteraction();
        activeFlag();
      }
      var request = result && result.mysteryBudget;
      if (request && window.chrome && window.chrome.webview)
        window.chrome.webview.postMessage(Object.assign({ type: 'mysteryBudget' }, request));
      syncSkipTimer(); schedule();
      return result === undefined ? null : JSON.parse(JSON.stringify(result));
    } catch (e) { report(e); return { ok: false, err: lastError }; }
  }
  window.__MWA_APP = {
    version: C.VERSION, backend: 'creator-3.8.8', ready: function () { return C.ensureReady(); },
    snapshot: snapshot, backgroundPulse: safeTick,
    start: function () {
      if (!C.ensureReady()) return { ok: false, enabled: false, reason: 'waiting' };
      if (C.pvpNeedsReload && C.pvpNeedsReload()) return { ok: false, enabled: false, reason: '上次操作结果未确认，请重新加载客户端' };
      if (C.nativeRecoveryRequired && C.nativeRecoveryRequired()) return { ok: false, enabled: false, reason: C.nativeRecoveryRequired() };
      C.cfg.enabled = true; safeTick(); syncSkipTimer(); schedule(); return { ok: true, enabled: true, reason: '' };
    },
    stop: function () {
      var hadAutomation = overlayActive();
      C.cfg.enabled = false;
      if (hadAutomation && typeof C.extendPopupAutoClose === 'function') C.extendPopupAutoClose(4000);
      if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
      if (typeof C.recoverUiInteraction === 'function') C.recoverUiInteraction();
      syncSkipTimer(); schedule(); return { ok: true, enabled: false };
    },
    setOption: function (key, value) {
      if (!Object.prototype.hasOwnProperty.call(C.DEFAULTS, key)) return false;
      var values = {}; values[key] = value; return setOptions(values);
    },
    setOptions: setOptions, getConfig: getConfig,
    setMysteryProducts: function (keys) {
      C.mysteryProducts = (Array.isArray(keys) ? keys : []).filter(function (key) { return typeof key === 'string' && /^\d+:\d+$/.test(key); });
      if (typeof C.setMysteryProducts === 'function') C.setMysteryProducts(C.mysteryProducts);
      return true;
    },
    cancelTask: function () {
      var task = C.activeTask;
      var hadAutomation = overlayActive();
      if (C.cancelPvpTask) C.cancelPvpTask();
      var result = C.cancelActiveTask ? C.cancelActiveTask() : true;
      if (task && task.promise && typeof task.promise.then === 'function') {
        C.bridgeTaskDraining = true;
        var drain = C.bridgeDrainPromise = Promise.resolve(task.promise).catch(report).finally(function () {
          if (C.bridgeDrainPromise === drain) { C.bridgeTaskDraining = false; activeFlag(); }
        });
      }
      if (hadAutomation && typeof C.extendPopupAutoClose === 'function') C.extendPopupAutoClose(4000);
      if (typeof C.dismissBlockingPopups === 'function') C.dismissBlockingPopups();
      if (typeof C.recoverUiInteraction === 'function') C.recoverUiInteraction();
      activeFlag(); syncSkipTimer(); schedule(); return result;
    },
    runCmd: runCmd,
    runLua: function () { report(new Error('Creator 3.8.8 不支持 Lua，请改用 runCmd')); return null; }
  };
  window.__MWA_APP_VERSION = C.VERSION;
  window.__MWA_MYSTERY_ACK = function (generation, token, operation, status, remaining) {
    return runCmd('mystery_budget_ack', { generation: generation, token: token, operation: operation, status: status, remaining: remaining });
  };
  C.disposeBridge = function () {
    disposed = true; fastScheduled = false;
    clearTimeout(timer); clearInterval(skipTimer);
    if (fastChannel) {
      try { fastChannel.port1.onmessage = null; fastChannel.port1.close(); fastChannel.port2.close(); } catch (_) {}
      fastChannel = null;
    }
  };
  syncSkipTimer(); schedule();
})();
