(function () {
  'use strict';
  if (window.__MWA_DISABLE_BG_GUARD || (window.__MWA_BACKGROUND && window.__MWA_BACKGROUND.backend === 'creator-3.8.8')) return;
  var stats = { version: '1.33.0', backend: 'creator-3.8.8', nativeFrames: 0, fallbackFrames: 0, skippedNativeFrames: 0, wakes: 0, errors: 0, lastError: '', lastNativeFrame: 0 };
  var minimized = false, idle = true, boost = false, extreme = false, suspend = false, task = false, low = false;
  var game, original, wrapped, pacer, manual = false, lastFallback = -Infinity, lastExecuted = -Infinity;
  var nativeHidden;
  for (var p = document; p && !nativeHidden; p = Object.getPrototypeOf(p)) {
    var d = Object.getOwnPropertyDescriptor(p, 'hidden');
    if (d && d.get) nativeHidden = d.get;
  }
  function error(e) { stats.errors++; stats.lastError = String(e && e.message || e); }
  try {
    Object.defineProperty(document, 'hidden', { configurable: true, get: function () { return false; } });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return 'visible'; } });
  } catch (e) { error(e); }
  function now() { return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : Date.now(); }
  function isMinimized() { try { return minimized || !!(nativeHidden && nativeHidden.call(document)); } catch (_) { return minimized; } }
  function components(name) {
    var C = window.__MWA_CREATOR;
    if (C && C.findComponents) return C.findComponents(name);
    var sys = window.System, cc = window.cc || (sys && sys.get && sys.get('cc'));
    var mod = sys && sys.get && sys.get('chunks:///_virtual/' + name + '.ts');
    var scene = cc && cc.director && cc.director.getScene();
    return scene && scene.getComponentsInChildren && mod && mod[name] ? scene.getComponentsInChildren(mod[name]) : [];
  }
  function active() {
    var C = window.__MWA_CREATOR;
    return boost || task || !!(C && (C.cfg && C.cfg.enabled || C.taskActive || C.pvpTaskActive || C.activeTask && C.activeTask.status === 'running'));
  }
  function pulse() {
    try {
      var sys = window.System, C = window.__MWA_CREATOR;
      var cc = window.cc || (C && C.getCc && C.getCc()) || (sys && sys.get && sys.get('cc'));
      var next = cc && cc.game, stamp = now();
      if (!next) return;
      if (game !== next) {
        game = next; stats.lastNativeFrame = stamp; lastFallback = lastExecuted = -Infinity; pacer = null; wrapped = null;
        // Observe the engine callback rather than rAF: an unrelated page rAF is not a game frame.
        original = game._updateCallback;
        if (typeof original === 'function') {
          (function (target, callback) {
            wrapped = target._updateCallback = function () {
              var t = now();
              if (!manual) {
                stats.lastNativeFrame = t;
                var gap = suspend ? (task ? 250 : 500) : 66;
                if (extreme && isMinimized() && !active() && !low && t - lastExecuted < gap) { stats.skippedNativeFrames++; return; }
                stats.nativeFrames++;
              }
              lastExecuted = t;
              return callback.apply(this, arguments);
            };
          })(game, original);
        }
      }
      // initPacer can run after the adapter first sees cc.game.
      if (wrapped && game._pacer && game._pacer !== pacer) { pacer = game._pacer; pacer.onTick = wrapped.bind(game); }
      // Existing hosts send boost directly; some do not publish a minimized flag.
      // Native frame deadlines still prevent extra steps on a running visible page.
      if (!boost && (!isMinimized() || !(active() || extreme))) return;
      components('CreatorGameApp').forEach(function (app) { app.hidden = false; });
      components('MiningView').forEach(function (view) { view.backgrounded = false; });
      if (game._pausedByEngine && typeof game.resumeByEngine === 'function') { game.resumeByEngine(); stats.wakes++; }
      if (game._paused || !original) return; // An intentional manual pause stays paused.
      var fallbackGap = active() ? 30 : suspend ? 500 : idle ? 400 : 66;
      if (wrapped && pacer && stamp - stats.lastNativeFrame > (boost ? 60 : 150) && stamp - lastFallback >= fallbackGap && typeof game.step === 'function') {
        manual = true; lastFallback = stamp;
        try { game.step(); stats.fallbackFrames++; } finally { manual = false; }
      }
    } catch (e) { manual = false; error(e); }
  }
  stats.setExtremePerformance = stats.setExtremePerf = function (enabled, suspendRender, taskActive) { extreme = enabled === true; suspend = suspendRender === true; task = taskActive === true; };
  stats.setLowDefinition = function (enabled) { low = enabled === true; };
  stats.setBackgroundBoost = function (enabled) { boost = enabled === true; };
  stats.setBackgroundState = function (hidden, isIdle) { minimized = hidden === true; idle = isIdle === true; pulse(); };
  stats.setIdle = function (value) { idle = value === true; };
  stats.getMode = function () { return { extremePerf: extreme, suspendRender: suspend, taskActive: task, minimized: minimized, idle: idle, skippedNativeFrames: stats.skippedNativeFrames }; };
  stats.getLowDefinitionStatus = function () { return low ? 'unsupported' : 'off'; };
  stats.nativeHidden = function () { try { return nativeHidden ? nativeHidden.call(document) : false; } catch (_) { return null; } };
  stats.pulse = pulse;
  stats.getStats = function () { var out = {}; Object.keys(stats).forEach(function (k) { if (typeof stats[k] !== 'function') out[k] = stats[k]; }); return out; };
  window.__MWA_BACKGROUND = stats;
  setInterval(pulse, 30);
})();
