(function () {
  'use strict';
  var C = window.__MWA_CREATOR = window.__MWA_CREATOR || {};
  var R = C.taskRuntime;
  if (!R) throw new Error('Creator task runtime must load before growth runners');
  var rpc = R.rpc, assert = R.assert;
  var MAX_ALREADY_SOLVED_REPLIES = 3;
  async function runeSnapshot(st) {
    var r = await rpc(st, 'query_rune_loadouts', {});
    assert(Array.isArray(r.rune_list) && Array.isArray(r.rune_temporary_list) && Array.isArray(r.rune_loadouts) && r.rune_loadouts.length === 3 && Number.isInteger(r.loadout_index) && r.loadout_index >= 1 && r.loadout_index <= 3, '符文配装快照不完整，停止消耗材料');
    var pages = new Set(), ids = new Set();
    r.rune_loadouts.forEach(function (page) { assert(Number.isInteger(page.index) && page.index >= 1 && page.index <= 3 && !pages.has(page.index) && Array.isArray(page.slots) && page.slots.length === 5, '符文配装页无效'); pages.add(page.index); });
    r.rune_list.concat(r.rune_temporary_list).forEach(function (item) { assert(Number.isSafeInteger(item.rune_id) && item.rune_id > 0 && !ids.has(item.rune_id) && Number.isSafeInteger(item.exp) && item.exp >= 0 && Number.isInteger(item.level) && item.level >= 1, '符文身份或经验无效'); ids.add(item.rune_id); });
    return r;
  }
  function protectedRune(info, r) {
    if (r.locked !== false || !Array.isArray(r.equipped_loadouts)) return true;
    return r.equip_pos > 0 || r.equipped_loadouts.length > 0 || info.rune_loadouts.some(function (page) { return !Array.isArray(page.slots) || page.slots.some(function (id) { return String(id) === String(r.rune_id); }); });
  }
  function currentIds(info) {
    var page = info.rune_loadouts.find(function (p) { return p.index === info.loadout_index; });
    assert(page && Array.isArray(page.slots) && page.slots.length === 5, '当前符文配装缺失');
    return page.slots.map(String);
  }
  function template(item) { return R.rows('rune').find(function (row) { return Number(row.ID) === Number(item.template_id); }); }
  function weakestRune(info) {
    var ids = currentIds(info);
    return info.rune_list.filter(function (r) {
      var conf = template(r);
      return ids.indexOf(String(r.rune_id)) >= 0 && conf && r.level < Number(conf.level_limit);
    }).sort(function (a, b) {
      return a.level - b.level || a.exp - b.exp || ids.indexOf(String(a.rune_id)) - ids.indexOf(String(b.rune_id));
    })[0];
  }
  function runeMaterials(info) {
    return info.rune_list.filter(function (r) {
      var conf = template(r);
      return !protectedRune(info, r) && conf && Number(conf.out_exp) + r.exp > 0 && ((C.cfg || {}).runeUseFlashGold !== false || Number(conf.quality) < 6);
    }).sort(function (a, b) {
      var x = template(a), y = template(b);
      return Number(y.type === 1) - Number(x.type === 1) || Number(x.quality) - Number(y.quality) || Number(x.out_exp) + a.exp - Number(y.out_exp) - b.exp;
    });
  }
  async function runRune(st, p) {
    var daily = p.upgradeOnly === true, continuous = p.continuous === true;
    var batches = 0, upgrades = 0, used = 0, last = '', pending = new Set();
    var info = await runeSnapshot(st), rules = R.rule('RuneRules', ['rune', 'rune_draw', 'rune_bag_buy', 'rune_exp']);
    function summary(reason) {
      return (daily ? '' : '抽取 ' + batches + ' 轮，') + '强化 ' + upgrades + ' 次，使用 ' + used + ' 枚材料' + last + (reason ? ' · ' + reason : '');
    }
    function blocked(reason) { R.note(st, reason); return summary(reason); }
    for (var cycle = 0; cycle < 1000; cycle++) {
      R.alive(st);
      var target = weakestRune(info);
      if (!target) return summary('当前出战页没有可升级的已装备符文');
      // Move only. Server-side auto-compose cannot enforce our material protections.
      var temp = info.rune_temporary_list;
      if (temp.length && !rules) return blocked('符文收取规则未加载');
      if (temp.length && info.rune_list.length < rules.capacity()) {
        await R.plan(st, rules.receive(false));
        info = await runeSnapshot(st);
        assert(temp.some(function (item) { return info.rune_list.some(function (r) { return r.rune_id === item.rune_id; }); }), '符文收取未产生进度');
        continue;
      }
      var feeds = runeMaterials(info), outOfCrystals = false;
      // Finish this draw before spending any more crystals. An unrelated stockpile
      // must not fill out a short draw or change which slot gets its materials.
      if (pending.size) {
        var fresh = feeds.filter(function (r) { return pending.has(r.rune_id); });
        if (fresh.length) feeds = fresh;
        else if (!temp.length) pending.clear();
      }
      if (!daily && !pending.size && !temp.length) {
        if (batches && !continuous) return summary();
        if (!rules) return blocked('符文抽取规则未加载');
        if (info.rune_list.length < rules.capacity()) {
          await rpc(st, 'query_resource_list', {});
          var cost = rules.drawCost(), crystals = R.resource(54);
          assert(Number.isSafeInteger(cost) && cost > 0 && Number.isSafeInteger(crystals) && crystals >= 0, '符文水晶或价格无效');
          if (crystals >= cost) {
            await R.plan(st, rules.draw(crystals >= cost * 10, false));
            await rpc(st, 'query_resource_list', {});
            assert(R.resource(54) < crystals, '符文抽取水晶未同步');
            info = await runeSnapshot(st);
            assert(info.rune_temporary_list.length, '符文抽取结果未同步');
            pending = new Set(info.rune_temporary_list.map(function (r) { return r.rune_id; }));
            batches++;
            continue;
          }
          if (!feeds.length) return summary('水晶不足');
          outOfCrystals = true;
        } else if (!feeds.length) return blocked('符文背包已满，没有可安全消耗的材料');
      }
      if (!feeds.length) return temp.length ? blocked('符文背包已满，临时符文已保留') : summary(upgrades ? '' : '没有可用材料');
      var chosen = feeds.slice(0, 10);
      if (rules && typeof rules.preview === 'function') {
        var limit = Number(template(target).level_limit);
        while (chosen.length > 1 && rules.preview(target, chosen.slice(0, -1)).level >= limit) chosen.pop();
      }
      var selected = chosen.map(function (r) { return r.rune_id; });
      var slot = currentIds(info).indexOf(String(target.rune_id)) + 1;
      st.message = '强化第 ' + slot + ' 槽 · ' + target.level + ' 级 · 经验 ' + target.exp;
      if (rules) await R.plan(st, rules.upgrade(target.rune_id, selected));
      else {
        var reply = await rpc(st, 'upgrade_rune', { rune_id: target.rune_id, exp_rune_id_list: selected });
        assert(reply.rune_info && reply.rune_info.rune_id === target.rune_id && Array.isArray(reply.exp_rune_id_list) && reply.exp_rune_id_list.length === selected.length && selected.every(function (id) { return reply.exp_rune_id_list.indexOf(id) >= 0; }), '符文强化回包目标不一致');
      }
      info = await runeSnapshot(st);
      var upgraded = info.rune_list.find(function (r) { return r.rune_id === target.rune_id; });
      assert(upgraded && (upgraded.level > target.level || upgraded.level === target.level && upgraded.exp > target.exp) && selected.every(function (id) { return !info.rune_list.some(function (r) { return r.rune_id === id; }); }), '符文强化结果未同步');
      upgrades++; used += selected.length;
      last = '，上次强化第 ' + slot + ' 槽至 ' + upgraded.level + ' 级（经验 ' + upgraded.exp + '）';
      if (outOfCrystals && !continuous) return summary('水晶不足');
    }
    return blocked('符文强化达到单轮上限');
  }
  async function runDestiny(st) {
    var owned = await rpc(st, 'query_destiny_weapon', {});
    assert(Array.isArray(owned.weapon_ids), '宿命武器归属快照缺失');
    var previous = '';
    for (var i = 0; i < 1000; i++) {
      var info = await rpc(st, 'query_weapon_star_info', {}); await rpc(st, 'query_resource_list', {});
      assert(typeof info.weapon_star_can_upgrade === 'boolean' && Array.isArray(info.weapon_star_info_list) && info.weapon_star_info_list.length === 12 && new Set(info.weapon_star_info_list.map(function (v) { return v.weapon_id; })).size === 12, '宿命武器快照不完整');
      if (!info.weapon_star_can_upgrade) { R.note(st, '宿命升星未解锁'); return; }
      var choices = info.weapon_star_info_list.map(function (r) {
        var conf = R.rows('weapon_star_upgrade').find(function (c) { return Number(c.weapon_id) === Number(r.weapon_id) && Number(c.level) === Number(r.star_level); });
        var expected = Infinity;
        if (conf && Number(conf.suc_min_exp) > 0 && Number(conf.get_exp) > 0) {
          var crit = Math.max(0, Math.min(1, Number(conf.crit_probability || 0) / 10000));
          expected = Math.max(1, Number(conf.suc_min_exp) - r.exp) * Number(conf.cost_num) / (Number(conf.get_exp) * (1 - crit) + Math.max(Number(conf.get_exp), Number(conf.crit_get_exp || conf.get_exp)) * crit);
        }
        return { info: r, conf: conf, expected: expected };
      }).filter(function (v) { return owned.weapon_ids.indexOf(v.info.weapon_id) >= 0 && v.conf && Number.isFinite(v.expected) && v.info.star_level < 12 && Number(v.conf.cost_id) === 92 && Number(v.conf.cost_num) > 0 && R.resource(92) >= Number(v.conf.cost_num); });
      choices.sort(function (a, b) { return a.expected - b.expected || a.info.star_level - b.info.star_level || a.info.weapon_id - b.info.weapon_id; });
      if (!choices.length) return;
      var choice = choices[0].info, signature = JSON.stringify([info.weapon_star_info_list, R.resource(92)]);
      assert(signature !== previous, '宿命升星未产生进度，已停止'); previous = signature;
      var ctx = st.context, destiny = ctx && (ctx.destiny || ctx.rules && ctx.rules.destiny), r;
      if (destiny && ctx.controller && typeof ctx.controller.destiny === 'function') {
        var quote = destiny.quote(R.port(), 'star', choice.weapon_id, undefined, true);
        assert(!quote.error, quote.error);
        r = await R.controllerAction(st, function () { ctx.controller.destiny(quote, destiny); }, 'destinyOutcome');
        // The native controller already verifies old-star ACK versus new-star
        // snapshot, resources and reward receipts for its quote.
        assert(r.weapon_id === undefined || r.weapon_id === choice.weapon_id, '宿命控制器目标不一致');
        if (r.weapon_id === undefined) continue;
      } else r = await rpc(st, 'weapon_star_upgrade', { weapon_id: choice.weapon_id, upgrade_type: 'auto' }, ['weapon_id', 'upgrade_type']);
      assert(r.star_level === choice.star_level && typeof r.is_upgrade === 'boolean' && typeof r.is_crit === 'boolean' && Number.isSafeInteger(r.exp) && r.exp >= 0, '宿命升星回包无效');
      var next = await rpc(st, 'query_weapon_star_info', {}), item = next.weapon_star_info_list && next.weapon_star_info_list.find(function (v) { return v.weapon_id === choice.weapon_id; });
      assert(item && item.star_level === choice.star_level + Number(r.is_upgrade) && item.exp === r.exp, '宿命升星状态未同步');
      assert(item.star_level > choice.star_level || item.exp > choice.exp, '宿命强化未产生进度，已停止');
    }
    R.note(st, '宿命升星达到单轮上限');
  }
  async function runPacks(st) {
    for (var i = 0; i < 1000; i++) {
      await rpc(st, 'query_resource_list', {});
      var id = [25, 26, 27].find(function (id) { return R.resource(id) >= 1; }); if (!id) return;
      var num = Math.min(5, Math.floor(R.resource(id))), before = R.resource(id);
      await rpc(st, 'use_mining_tool', { resource_id: id, num: num }, ['resource_id', 'num']);
      await rpc(st, 'query_resource_list', {}); assert(R.resource(id) === before - num, '矿包消耗未同步');
    }
    R.note(st, '矿包使用达到单轮上限');
  }
  async function runBoss(st, p) {
    var max = p.count === undefined ? 100 : Math.min(1000, Math.max(0, Math.floor(Number(p.count))));
    assert(Number.isFinite(max), '首领挑战次数无效');
    var unlocked = false, fights = 0, wins = 0, info;
    function finish(reason) {
      var text = '矿区首领挑战 ' + fights + ' 次，击败 ' + wins + ' 次' + (reason ? '，' + reason : '');
      if (C.log) C.log(text);
      if (!fights && reason) R.note(st, text);
      return text;
    }
    while (fights < max) {
      info = await rpc(st, 'query_mining_info', {}); await rpc(st, 'query_resource_list', {});
      assert(Number.isInteger(info.cave_boss_lv) && info.cave_boss_lv >= 0, '洞窟首领进度缺失');
      var stock = R.resource(5);
      assert(Number.isSafeInteger(stock) && stock >= 0, '恶魔勋章数量未同步');
      if (!info.cave_boss_lv) {
        assert(!unlocked, '首领解锁状态未同步');
        if (stock < 150) return finish('解锁需要 150 枚恶魔勋章');
      } else {
        if (!(info.cave_boss_end_time > R.now())) return finish('首领周期已结束，请重新读取');
        if (stock < 2) return finish('恶魔勋章不足 2 枚');
      }
      await rpc(st, 'query_bag_info', {}); if (R.bagSpace() < 5) return finish('背包需留 5 个空位');
      if (!info.cave_boss_lv) {
        var u = await rpc(st, 'unlock_cave_boss', {});
        assert(Number(u.cave_boss_end_time) > R.now(), '首领解锁状态无效'); unlocked = true; continue;
      }
      var r = await rpc(st, 'challenge_cave_boss', {}, null, ['success', 'failure'], function () {
        assert(info.cave_boss_end_time > R.now(), '首领周期已结束');
      });
      if (r.result === 'failure') { R.note(st, '矿区首领未接受挑战'); return finish('挑战被拒绝，已停止'); }
      fights++;
      assert(Number.isInteger(r.cave_boss_lv) && Number.isFinite(r.cave_boss_bp) && r.cave_boss_bp >= 0, '首领战斗结果无效');
      var next = await rpc(st, 'query_mining_info', {});
      await rpc(st, 'query_resource_list', {});
      if (r.cave_boss_bp > 0) { R.note(st, '首领未击败，停止重复挑战'); return finish('未击败，剩余战力 ' + r.cave_boss_bp); }
      // A victory at the level cap can keep both level and second-resolution timer unchanged.
      assert(next.cave_boss_lv === r.cave_boss_lv && next.cave_boss_lv >= info.cave_boss_lv &&
        next.cave_boss_end_time > R.now() && (next.cave_boss_bp === undefined || next.cave_boss_bp === 0) &&
        (r.cave_boss_end_time === undefined || next.cave_boss_end_time === r.cave_boss_end_time) &&
        R.resource(5) === stock - 2, '矿区首领战果与勋章扣除未同步，已停止重复挑战');
      wins++;
      if (fights < max && R.resource(5) >= 2) await R.wait(st, '矿区首领已击败 ' + wins + ' 次，剩余勋章 ' + R.resource(5), 0.6);
    }
    return finish('');
  }
  function decodeAreaMask(v) {
    if (!v) return null;
    if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v, function (x) { return Number(x) || 0; });
    if (typeof v === 'string' && typeof atob === 'function') {
      try { return Array.from(atob(v), function (ch) { return ch.charCodeAt(0); }); } catch (_) { return null; }
    }
    return null;
  }
  function pickPushCandidate(candidates, currentId) {
    if (!candidates.length) return null;
    var cur = candidates.find(function (c) { return c.id === currentId; });
    if (!cur) return candidates[0];
    var best = candidates[0];
    if (best.id !== cur.id && (best.attempts < cur.attempts || (cur.cdRemaining > 0 && best.cdRemaining <= 0))) return best;
    return cur;
  }
  async function nativePush(st, p, rules) {
    var limit = p.count === undefined ? 100 : Number(p.count);
    assert(Number.isInteger(limit) && limit >= 1 && limit <= 1000, '推关次数无效');
    var deadline = Date.now() + 300000;
    var attempts = Object.create(null);
    var blocked = Object.create(null);
    var localCooldowns = Object.create(null);
    var alreadySolvedReplies = Object.create(null);
    await R.plan(st, rules.query(R.port()));
    function buildCandidates(snapshot) {
      var portObj = typeof R.port === 'function' ? R.port() : null;
      var nowSec = portObj && typeof portObj.now === 'function' ? portObj.now() : R.now();
      return snapshot.mazes.filter(function (m) {
        if (m.finished || blocked[m.id]) return false;
        var area = typeof rules.area === 'function' ? rules.area(m.id) : 1;
        var diff = typeof rules.difficulty === 'function' ? rules.difficulty(m.id) : 1;
        return typeof rules.unlocked !== 'function' || rules.unlocked(snapshot, area, diff);
      }).map(function (m) {
        var area = typeof rules.area === 'function' ? rules.area(m.id) : 1;
        var diff = typeof rules.difficulty === 'function' ? rules.difficulty(m.id) : 1;
        var mazeRow = typeof rules.maze === 'function' ? rules.maze(m.id) : null;
        var eventId = mazeRow ? Number(mazeRow.event_id) : 0;
        var cdEntry = (snapshot.cooldowns || []).find(function (c) { return Number(c.id) === eventId; });
        var cdUntil = Math.max(cdEntry ? Number(cdEntry.until) || 0 : 0, localCooldowns[eventId] || 0);
        return {
          maze: m,
          id: m.id,
          area: area,
          diff: diff,
          eventId: eventId,
          attempts: attempts[m.id] || 0,
          cdRemaining: Math.max(0, cdUntil - nowSec)
        };
      }).sort(function (a, b) {
        var aReady = a.cdRemaining <= 0 ? 0 : 1, bReady = b.cdRemaining <= 0 ? 0 : 1;
        if (aReady !== bReady) return aReady - bReady;
        return a.attempts - b.attempts || a.area - b.area || a.diff - b.diff || a.id - b.id;
      });
    }
    for (var i = 0; i < limit;) {
      var snapshot = rules.snapshot(R.port()), progress = rules.progress(R.port(), snapshot);
      if (progress.boxes > 0) { await R.plan(st, rules.openBoxes(R.port())); i++; continue; }
      var candidates = buildCandidates(snapshot);
      if (!candidates.length) {
        if (Object.keys(blocked).length) R.note(st, '剩余已解锁关卡均受战力限制');
        return;
      }
      var target = pickPushCandidate(candidates, snapshot.current);
      if (target.id !== snapshot.current) {
        try {
          await R.plan(st, rules.enter(R.port(), target.id));
          i++; continue;
        } catch (enterErr) {
          if (/bp_limit/.test(String(enterErr && enterErr.message || enterErr))) {
            blocked[target.id] = true;
            R.note(st, '主线关卡 ' + target.id + ' 战力不足，已切换其他难度或区域');
            continue;
          }
          throw enterErr;
        }
      }
      if (!progress.eventReady || target.cdRemaining > 0) {
        if (Date.now() >= deadline) { R.note(st, '等待探索或战败冷却，稍后可继续推关'); return; }
        await R.wait(st, '等待探索时间或战败冷却', 1); continue;
      }
      var bag = R.module('query_bag_info_ret');
      if (bag && Number.isSafeInteger(Number(bag.max_count)) && Number(bag.max_count) - (bag.item_list || []).length < 5) R.skip('背包不足五格');
      var curEventId = Number(rules.maze(snapshot.current).event_id);
      var quote = rules.battleQuote(R.port(), curEventId);
      if (quote.costs.some(function (cost) { return cost.id !== 1 && cost.count > 0 || !Number.isFinite(cost.balance) || cost.balance < cost.count; })) R.skip('主线资源不足或需要金币以外资源');
      var result;
      try {
        result = await R.plan(st, rules.solve(R.port(), st.context.rules));
      } catch (solveErr) {
        var msg = String(solveErr && solveErr.message || solveErr);
        if (/bp_limit/.test(msg)) {
          blocked[snapshot.current] = true;
          R.note(st, '主线关卡 ' + snapshot.current + ' 战力不足，已切换其他难度或区域');
          continue;
        }
        if (/already_solved/.test(msg)) {
          var replies = alreadySolvedReplies[snapshot.current] = (alreadySolvedReplies[snapshot.current] || 0) + 1;
          if (replies >= MAX_ALREADY_SOLVED_REPLIES) R.skip('主线状态连续未同步，已停止重复挑战');
          await R.plan(st, rules.query(R.port()));
          await R.wait(st, '等待主线状态同步', 0.5);
          continue;
        }
        throw solveErr;
      }
      delete alreadySolvedReplies[snapshot.current];
      i++;
      if (result.result === 'battle_failure' || result.is_winner === false) {
        attempts[snapshot.current] = (attempts[snapshot.current] || 0) + 1;
        var evRow = null;
        try { if (typeof rules.row === 'function') evRow = rules.row('event', curEventId); } catch (_) {}
        if (!evRow) evRow = R.rows('adventure_event').find(function (c) { return Number(c.ID) === curEventId; }) || R.rows('event').find(function (c) { return Number(c.ID) === curEventId; });
        var portObj = typeof R.port === 'function' ? R.port() : null;
        var curNow = portObj && typeof portObj.now === 'function' ? portObj.now() : R.now();
        localCooldowns[curEventId] = curNow + (evRow && evRow.fail_cd !== undefined ? Number(evRow.fail_cd) : 2);
        R.note(st, '主线关卡 ' + snapshot.current + ' 战败，切换或冷却后继续');
        continue;
      }
    }
    R.note(st, '主线达到单轮操作上限');
  }
  async function runPush(st, p) {
    var native = st.context && st.context.adventure;
    if (native && typeof native.progress === 'function') return nativePush(st, p, native);
    var limit = p.count === undefined ? 100 : Number(p.count), cooldowns = {}, attempts = Object.create(null), blocked = Object.create(null), deadline = Date.now() + 300000;
    var alreadySolvedReplies = Object.create(null);
    assert(Number.isInteger(limit) && limit >= 1 && limit <= 1000, '推关次数无效');
    var incomes = R.rows('adventure_income'), mazes = R.rows('adventure_maze');
    for (var i = 0; i < limit;) {
      var info = await rpc(st, 'query_adventure_maze_list', {}); assert(Array.isArray(info.maze_list), '主线关卡快照缺失');
      var current = info.maze_list.find(function (r) { return r.id === info.cur_maze_id; });
      if (current && current.box_num > 0) { var box = await rpc(st, 'open_box', {}); assert(box.maze_info && box.maze_info.id === current.id && Number.isInteger(box.open_box_num), '主线宝箱回包不一致'); i++; continue; }
      var maskBytes = decodeAreaMask(info.area_list);
      var candidates = info.maze_list.filter(function (r) {
        if (r.event_is_finish || blocked[r.id]) return false;
        if (!maskBytes || !incomes.length) return true;
        var mConf = mazes.find(function (c) { return Number(c.ID) === r.id; });
        var inc = mConf && incomes.find(function (x) { return Number(x.ID) === Number(mConf.income_id); });
        if (!inc) return true;
        var byte = maskBytes[Number(inc.area_id) - 1] || 0;
        return (byte & (1 << (Number(inc.difficulty) - 1))) !== 0;
      }).map(function (r) {
        var mConf = mazes.find(function (c) { return Number(c.ID) === r.id; });
        var inc = mConf && incomes.find(function (x) { return Number(x.ID) === Number(mConf.income_id); });
        var eventId = mConf ? Number(mConf.event_id) : 0;
        var cdEntry = Array.isArray(info.event_cd_list) ? info.event_cd_list.find(function (c) { return Number(c.id) === eventId; }) : null;
        var cdUntil = Math.max(cooldowns[eventId] || 0, cdEntry ? Number(cdEntry.cd_time) || 0 : 0);
        return {
          row: r,
          id: r.id,
          area: inc ? Number(inc.area_id) || 1 : 1,
          diff: inc ? Number(inc.difficulty) || 1 : 1,
          attempts: attempts[r.id] || 0,
          cdRemaining: Math.max(0, cdUntil - R.now())
        };
      }).sort(function (a, b) {
        var aReady = a.cdRemaining <= 0 ? 0 : 1, bReady = b.cdRemaining <= 0 ? 0 : 1;
        if (aReady !== bReady) return aReady - bReady;
        return a.attempts - b.attempts || a.area - b.area || a.diff - b.diff || a.id - b.id;
      });
      if (!candidates.length) {
        if (Object.keys(blocked).length) R.note(st, '剩余已解锁关卡均受战力限制');
        return;
      }
      var picked = pickPushCandidate(candidates, info.cur_maze_id), row = picked.row;
      var conf = mazes.find(function (c) { return Number(c.ID) === row.id; });
      if (!conf) R.skip('主线关卡配置未加载');
      var event = R.rows('adventure_event').find(function (c) { return Number(c.ID) === Number(conf.event_id); });
      if (!event) event = R.rows('event').find(function (c) { return Number(c.ID) === Number(conf.event_id); });
      if (!event) R.skip('主线事件配置未加载');
      if (info.cur_maze_id !== row.id) {
        var entered = await rpc(st, 'enter_adventure_maze', { maze_id: row.id }, ['maze_id'], ['success', 'bp_limit', 'failure']);
        if (entered.result === 'bp_limit' || entered.result === 'failure') {
          blocked[row.id] = true;
          R.note(st, '主线关卡 ' + row.id + ' 战力不足，已切换其他难度或区域');
          continue;
        }
        i++; continue;
      }
      var bag = R.module('query_bag_info_ret');
      if (!bag) bag = await rpc(st, 'query_bag_info', {});
      if (!(Number(bag.max_count) - (bag.item_list || []).length >= 5)) R.skip('背包不足五格');
      if (Number(row.event_time) < Number(conf.event_time) || picked.cdRemaining > 0) {
        if (Date.now() >= deadline) R.skip('等待探索时间，稍后可继续推关');
        await R.wait(st, '等待探索时间或战败冷却', 1); continue;
      }
      await rpc(st, 'query_resource_list', {});
      var ids = String(event.need_resource_id || '').split('|').filter(Boolean).map(Number), nums = String(event.need_num || '').split('|').filter(Boolean).map(Number);
      if (ids.length !== nums.length || ids.some(function (id, j) { return id !== 1 || !Number.isFinite(nums[j]) || R.resource(id) < nums[j]; })) R.skip('主线资源不足或需要金币以外资源');
      var r = await rpc(st, 'solve_adventure_event', { event_id: Number(conf.event_id) }, ['event_id'], ['success', 'battle_failure', 'bp_limit', 'already_solved']);
      if (r.result === 'bp_limit') {
        blocked[row.id] = true;
        R.note(st, '主线关卡 ' + row.id + ' 战力不足，已切换其他难度或区域');
        continue;
      }
      if (r.result === 'already_solved') {
        var replies = alreadySolvedReplies[row.id] = (alreadySolvedReplies[row.id] || 0) + 1;
        if (replies >= MAX_ALREADY_SOLVED_REPLIES) R.skip('主线状态连续未同步，已停止重复挑战');
        await R.wait(st, '等待主线状态同步', 0.5);
        continue;
      }
      delete alreadySolvedReplies[row.id];
      i++;
      if (r.result === 'battle_failure' || r.is_winner === false) {
        attempts[row.id] = (attempts[row.id] || 0) + 1;
        cooldowns[conf.event_id] = R.now() + (event.fail_cd !== undefined ? Number(event.fail_cd) : 2);
        R.note(st, '主线关卡 ' + row.id + ' 战败，切换或冷却后继续');
        continue;
      }
      await rpc(st, 'query_bag_info', {}); await rpc(st, 'query_troop_info', {});
    }
    R.note(st, '主线达到单轮操作上限');
  }
  R.register('rune', runRune); R.register('destiny', runDestiny); R.register('orepacks', runPacks);
  R.register('mining_boss', runBoss); R.register('push', runPush);
  C.growthRunners = { rune: runRune, destiny: runDestiny, orepacks: runPacks, mining_boss: runBoss, push: runPush };
}());
