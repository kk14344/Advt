import assert from 'node:assert/strict';
import { dailyFixture, Clock, loadNativeModules, runTests, flush, plain, eq } from './test_creator_adapter.mjs';

// Offline only: actual, unmodified CarnivalRules and MailRewardReceipts from
// the public-client fixture; synthetic packets and a controller CONTRACT driver.
// This does not run the complete native RosterController or a live game session.
const tests = [], test = (name, fn) => tests.push({ name, fn });
const KEY = 'fixture_carnival_mystery_key';
const FIXED = { reward_type: 2, param1: 3, param2: 500 };
const MYSTERY = { reward_type: 1, param1: 10000048, param2: 5 };
const MESSAGE = '本次操作结果未确认，请重新读取当前玩法后核对；不会重复提交或扣费';

function activityFixture(options = {}) {
  const { stages = 1, rewards = [FIXED, MYSTERY], delivery = 'before', ackAfterRewards = false, variant = '', source = 5 } = options;
  const clock = new Clock(), native = loadNativeModules({ clock, activity: true });
  const r = dailyFixture({ clock, nativeModules: native });
  const Receipt = native.get('MailRewardReceipt').MailRewardReceipts;
  const receipt = new Receipt(); options.setupReceipt?.(receipt); r.port.mailRewards = receipt;
  const methodNames = ['apply', 'waitFor', 'start'];
  const originalMethods = Object.fromEntries(methodNames.map(name => [name, receipt[name]]));
  const originalDescriptors = Object.fromEntries(methodNames.map(name => [name, Object.getOwnPropertyDescriptor(receipt, name)]));
  const Rules = native.get('CarnivalRules').CarnivalRules;
  const config = {
    key: KEY, name: '离线活动', desc: '收据安全回归', carnival_type: 1, need_type: 24,
    pos: 1, begin_time: 0, end_time: 2000000000, reward_time: 0,
    mult_num1: Array(stages).fill(1), mult_num2: [], mult_str1: ['score %s'], mult_str2: [''],
    visible_style: [1], reward_list: Array.from({ length: stages }, (_, i) => ({ reward_group_id: i + 1, reward_info: plain(rewards) })),
    collect_step: [], extra_num1: 0, extra_num2: 0
  };
  const info = { key: KEY, cur_value: 100, cur_value_multi: [], collect_info: [], step_reward: Array(stages).fill(1), step_flag: [], exchange_record: [] };
  const initialInfo = plain(info);
  r.tables.set('carnival_token', [{ ID: 1 }]); r.tables.set('mercenary_exchange', [{ ID: 1 }]);
  r.C.cfg.dailyActivityRewards = true;
  r.set('query_carnival_config', { config: [config] });
  r.set('query_carnival_info', { carnival_info: [info] });
  r.on('query_carnival_config', () => ({ config: [config] }));
  let claims = 0, readbackHookUsed = false;
  r.on('query_carnival_info', () => {
    if (claims > 0 && !readbackHookUsed && options.onReadback) {
      readbackHookUsed = true;
      options.onReadback({ r, receipt, emit });
    }
    return { carnival_info: [variant === 'stale-state' ? initialInfo : info] };
  });
  const rules = new Rules(r.port, { carnival_token: { rows: r.tables.get('carnival_token') }, mercenary_exchange: { rows: r.tables.get('mercenary_exchange') } });
  const listeners = new Set(), outcomes = [], nativeErrors = [], events = [], immutable = [];
  let sequence = 0;
  function emit(envelope) {
    const before = plain(envelope);
    r.port.mailRewards?.apply(envelope);
    eq(envelope, before, 'receipt adaptation must not mutate the original PlayerState payload');
    events.push(envelope); immutable.push(before);
  }
  r.controller.subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  r.controller.gameplay = (p, onFailure) => {
    r.controller.busy = true;
    let token, sent = false;
    Promise.resolve().then(async () => {
      await options.beforeDispatch?.(r, p);
      const error = p.check?.();
      if (error) { onFailure?.(new Error(error)); return; }
      const expected = p.rewards?.expectedAfterAck ?? p.rewards?.expectedBeforeAck;
      if (p.rewards) token = r.port.mailRewards?.beginAction('take_carnival_reward_ret', p.rewards.accept, p.rewards.sources,
        !!p.rewards.expectedAfterAck, !!(p.rewards.expectedAfterAck || p.rewards.expectedBeforeAck));
      p.onSend?.(); sent = true;
      const envelope = await r.port.send(p.name, p.body || {}), ack = envelope.body;
      p.validate?.(ack);
      if (expected && ack.result === 'success') {
        assert.ok(token !== undefined && r.port.mailRewards, 'native receipt required after ACK');
        await r.port.mailRewards.waitFor(token, expected, envelope.session);
      }
      const reads = ack.result === 'success' ? p.reads : p.onRejected?.(ack) ?? (expected ? [] : p.reads);
      const replies = await Promise.all((reads || []).map(read => r.port.send(read.name, read.body || {})));
      (reads || []).forEach((read, i) => read.validate?.(replies[i]?.body ?? replies[i]));
      p.verify?.(envelope.session);
      const result = p.rewards ? r.port.mailRewards?.finish(token) : undefined;
      r.controller.gameplayOutcome = { id: p.id, sequence: ++sequence, body: ack, receipt: result };
      outcomes.push(r.controller.gameplayOutcome);
    }).catch(error => {
      if (token !== undefined) r.port.mailRewards?.cancel(token);
      nativeErrors.push(String(error.message || error));
      if (!sent) { onFailure?.(error); return; }
      // Real native reward failures suspend without calling onFailure.
      r.controller.suspended = true; r.controller.gameplayRecovery = p.id; r.controller.message = MESSAGE;
    }).finally(() => {
      r.controller.busy = false;
      for (const listener of listeners) listener();
    });
  };
  r.on('take_carnival_reward', body => {
    if (variant === 'transport') throw new Error('fixture transport failure');
    const step = body.step, session = 70 + step;
    claims++;
    assert.equal(body.key, KEY); assert.equal(body.exchange_id, 0);
    assert.ok(Number.isInteger(step) && step >= 1 && step <= stages);
    assert.equal(info.step_reward[step - 1], 1, 'an already claimed tier must never be resubmitted');
    const ack = { result: 'success', ...body };
    if (variant === 'wrong-key') ack.key = 'different_activity';
    if (variant === 'wrong-step') ack.step++;
    if (variant === 'wrong-exchange') ack.exchange_id++;
    if (variant === 'rejected') ack.result = 'already_taken';
    if (ack.result === 'success') info.step_reward[step - 1] = 0;
    const fixed = { name: 'reward_info_list', session, body: { source: 62,
      reward_info_list: rewards.filter(x => !(x.reward_type === 1 && x.param1 === 10000048)).map(x => ({ id: x.reward_type, param1: x.param1, param2: x.param2 })) } };
    const count = rewards.filter(x => x.reward_type === 1 && x.param1 === 10000048).reduce((n, x) => n + x.param2, 0);
    const row = { id: 2, param1: 38, param2: count, param4: 10000048 };
    const converted = { name: 'reward_info_list', session, body: { source, reward_info_list: [row] } };
    if (variant === 'wrong-session') converted.session++;
    if (variant === 'zero-session') converted.session = 0;
    if (variant === 'string-session') converted.session = String(session);
    if (variant === 'wrong-source') converted.body.source = 7;
    if (variant === 'string-source') converted.body.source = '5';
    if (variant === 'wrong-marker') row.param4 = 999;
    if (variant === 'wrong-id') row.id = 1;
    if (variant === 'unknown-resource') row.param1 = 41;
    if (variant === 'negative') row.param2 = -1;
    if (variant === 'zero-count') row.param2 = 0;
    if (variant === 'string-count') row.param2 = String(count);
    if (variant === 'unsafe-count') row.param2 = Number.MAX_SAFE_INTEGER + 1;
    if (variant === 'fractional') row.param2 = 1.5;
    if (variant === 'missing-fixed') fixed.body.reward_info_list = [];
    if (variant === 'fixed-wrong-session') fixed.session++;
    if (variant === 'direct-item') {
      converted.body.source = 62;
      converted.body.reward_info_list = [{ id: 1, param1: 10000048, param2: count }];
    }
    if (variant === 'over-cap') converted.body.reward_info_list = Array.from({ length: 513 }, () => ({ ...row, param2: 1 }));
    if (variant === 'missing-count') row.param2--;
    if (variant === 'extra-count') row.param2++;
    if (variant === 'extra-fixed') fixed.body.reward_info_list.push({ id: 2, param1: 4, param2: 1 });
    if (variant === 'mixed-source5') converted.body.reward_info_list.push({ id: 2, param1: 3, param2: 1 });
    if (variant === 'split-entries') converted.body.reward_info_list = [{ ...row, param2: 2 }, { ...row, param1: 39, param2: 3 }];
    const packets = [];
    if (fixed.body.reward_info_list.length) packets.push(fixed);
    if (count > 0 && variant !== 'missing-push') packets.push(converted);
    if (variant === 'combined-source62') {
      packets.length = 0;
      packets.push({ name: 'reward_info_list', session, body: { source: 62, reward_info_list: [...fixed.body.reward_info_list, row] } });
    }
    if (variant === 'split-packets') {
      packets.pop();
      packets.push({ ...converted, body: { source, reward_info_list: [{ ...row, param2: 2 }] } },
        { ...converted, body: { source, reward_info_list: [{ ...row, param1: 40, param2: 3 }] } });
    }
    if (variant === 'duplicate') packets.push(plain(converted));
    if (variant === 'pure-source5') converted.body.reward_info_list = [{ id: 2, param1: 38, param2: count }];
    if (options.reverse) packets.reverse();
    if (variant === 'owner-change') r.player.ownId = 'different_character';
    if (variant === 'epoch-change') r.controller.epoch = 2;
    if (variant === 'controller-change') r.app.liveRoster = { ...r.controller, busy: false };
    if (variant === 'receipt-change') r.port.mailRewards = new Receipt();
    if (variant === 'cancel-after-send') r.api.cancelTask();
    options.afterSend?.({ r, receipt, Receipt, emit, session, ack });
    const emitPackets = () => {
      if (ack.result !== 'success') return;
      packets.forEach((packet, i) => {
        if (delivery === 'after') clock.set(() => emit(packet), 25 + i * 25);
        else emit(packet);
      });
    };
    if (!ackAfterRewards) emit({ name: 'take_carnival_reward_ret', session, body: ack });
    emitPackets();
    if (ackAfterRewards) emit({ name: 'take_carnival_reward_ret', session, body: ack });
    return { __envelope: { name: 'take_carnival_reward_ret', body: ack, session } };
  });
  function assertRestored() {
    for (const [name, fn] of Object.entries(originalMethods)) {
      assert.equal(receipt[name], fn, name + ' must be restored');
      const descriptor = Object.getOwnPropertyDescriptor(receipt, name);
      assert.deepEqual(descriptor, originalDescriptors[name], name + ' descriptor must be restored');
    }
    eq(events, immutable, 'every original packet remains unchanged');
  }
  return { r, clock, receipt, rules, config, info, outcomes, nativeErrors, events, emit, assertRestored };
}

function startDaily(f) {
  const result = f.r.api.runCmd('start_daily', { scope: ['dailyActivityRewards'] });
  assert.ok(result === true || result?.ok === true, JSON.stringify(result));
  f.task = f.r.C.activeTask;
  assert.ok(f.task, 'retain the real task even when cancellation clears activeTask');
}
async function finishDaily(f) {
  for (let i = 0; i < 700; i++) {
    await flush();
    // daily_step reports cancelled tasks as done immediately. The native sent
    // write must actually settle before assertions inspect hooks or outcomes.
    if (f.task.status !== 'running') {
      const result = f.r.api.runCmd('daily_step');
      assert.equal(result?.done, true);
      f.assertRestored(); return result;
    }
    await f.clock.advance(25);
  }
  throw new Error('daily activity did not settle: ' + JSON.stringify(f.nativeErrors));
}
async function runDaily(f) { startDaily(f); return finishDaily(f); }

// The expected failure below documents the original mismatch independently of
// the production adaptation; it never disables production code in the fixture.
test('public activity fixture exposes the real rules and reward receipt', () => {
  const native = loadNativeModules({ clock: new Clock(), activity: true });
  if (!process.env.CREATOR_PUBLIC_BUNDLE) {
    assert.equal(native.activityMetadata.source_sha256, 'c53aabac9338a9763385edd439effd8be2b1dd88092545c14d09b3545c3451eb');
    assert.equal(native.activityMetadata.modules.length, 9);
  }
  assert.equal(typeof native.get('CarnivalRules').CarnivalRules, 'function');
  assert.equal(typeof native.get('MailRewardReceipt').MailRewardReceipts, 'function');
});
test('unadapted native receipt times out at exactly 8000ms for the mystery-key preview', async () => {
  const f = activityFixture(), p = f.rules.claim(KEY, 1);
  const token = f.receipt.beginAction('take_carnival_reward_ret', p.rewards.accept, p.rewards.sources, false, true);
  f.emit({ name: 'take_carnival_reward_ret', session: 71, body: { result: 'success', key: KEY, step: 1, exchange_id: 0 } });
  f.emit({ name: 'reward_info_list', session: 71, body: { source: 62, reward_info_list: [{ id: 2, param1: 3, param2: 500 }] } });
  f.emit({ name: 'reward_info_list', session: 71, body: { source: 5, reward_info_list: [{ id: 2, param1: 38, param2: 5, param4: 10000048 }] } });
  let settled = false;
  const rejection = assert.rejects(f.receipt.waitFor(token, p.rewards.expectedBeforeAck, 71), /合战奖励推送尚未同步/).then(() => { settled = true; });
  await f.clock.advance(7999); assert.equal(settled, false);
  await f.clock.advance(1); await rejection;
  assert.equal(f.receipt.peek(token).entries.length, 1);
  f.receipt.cancel(token); f.assertRestored();
});
for (const delivery of ['before', 'after']) {
  for (const ackAfterRewards of [false, true]) {
    for (const reverse of [false, true]) {
      test(`mixed rewards confirm delivery/order: ${delivery}/${ackAfterRewards}/${reverse}`, async () => {
        const f = activityFixture({ delivery, ackAfterRewards, reverse }), result = await runDaily(f);
        assert.equal(result.error, false); assert.equal(f.r.controller.suspended, false);
        assert.equal(f.r.calls('take_carnival_reward').length, 1);
        eq([...f.outcomes[0].receipt.entries].sort((a, b) => a.id - b.id), [{ id: 2, param1: 3, param2: 500 }, { id: 1, param1: 10000048, param2: 5 }].sort((a, b) => a.id - b.id));
        assert.equal(f.nativeErrors.length, 0);
      });
    }
  }
}
for (const variant of ['split-entries', 'split-packets', 'combined-source62']) {
  test('confirms all converted chunks using the exact native total: ' + variant, async () => {
    const f = activityFixture({ variant, delivery: 'after' }), result = await runDaily(f);
    assert.equal(result.error, false); assert.equal(f.outcomes.length, 1);
  });
}
for (const rewards of [[FIXED], [MYSTERY]]) {
  test('ordinary-only and converted-only activity receipts remain supported: ' + rewards[0].reward_type, async () => {
    const f = activityFixture({ rewards }), result = await runDaily(f);
    assert.equal(result.error, false); assert.equal(f.r.calls('take_carnival_reward').length, 1);
  });
}
test('multiple tiers use distinct sessions and strictly newer outcomes without replay', async () => {
  const f = activityFixture({ stages: 3, delivery: 'after' }), result = await runDaily(f);
  assert.equal(result.error, false);
  eq(f.r.calls('take_carnival_reward').map(x => x.body.step), [1, 2, 3]);
  eq(f.info.step_reward, [0, 0, 0]); eq(f.outcomes.map(x => x.sequence), [1, 2, 3]);
});
for (const variant of ['wrong-session', 'zero-session', 'string-session', 'wrong-source', 'string-source', 'wrong-marker', 'pure-source5', 'wrong-id', 'unknown-resource', 'negative', 'zero-count', 'string-count', 'unsafe-count', 'fractional', 'missing-count', 'extra-count', 'missing-push', 'missing-fixed', 'fixed-wrong-session', 'direct-item', 'over-cap', 'extra-fixed', 'mixed-source5', 'duplicate', 'wrong-key', 'wrong-step', 'wrong-exchange', 'stale-state', 'transport', 'rejected']) {
  test('mismatched rewards stop once and never replay: ' + variant, async () => {
    const f = activityFixture({ stages: 2, variant }), result = await runDaily(f);
    assert.equal(result.error, true, variant);
    assert.equal(f.r.calls('take_carnival_reward').length, 1);
    const row = result.dailyReport.rows.find(x => x.key === 'activity_rewards');
    assert.equal(row.status, '未确认'); assert.equal(row.retry, false);
    assert.equal(f.outcomes.length, variant === 'rejected' ? 1 : 0);
    if (variant !== 'rejected') assert.equal(f.r.controller.suspended, true);
  });
}
test('already claimed tiers and paid activity costs never send reward mutations', async () => {
  for (const paid of [false, true]) {
    const f = activityFixture();
    if (paid) { f.config.carnival_type = 19; f.config.mult_num2 = [10]; }
    else f.info.step_reward[0] = 0;
    const result = await runDaily(f);
    assert.equal(result.error, false); assert.equal(f.r.calls('take_carnival_reward').length, 0);
  }
});
test('missing native receipt interface fails before dispatch rather than using raw RPC', async () => {
  const f = activityFixture(); delete f.r.port.mailRewards;
  const result = await runDaily(f);
  assert.equal(f.r.calls('take_carnival_reward').length, 0); assert.equal(result.partial, true);
});
test('cancellation before native dispatch sends nothing and installs no receipt hook', async () => {
  const f = activityFixture({ beforeDispatch: r => r.api.cancelTask() });
  await runDaily(f); assert.equal(f.r.calls('take_carnival_reward').length, 0);
});
test('cancellation after send waits for confirmation but cannot claim another tier', async () => {
  const f = activityFixture({ stages: 2, variant: 'cancel-after-send', delivery: 'after' });
  await runDaily(f);
  assert.equal(f.r.calls('take_carnival_reward').length, 1); assert.equal(f.r.controller.busy, false);
  assert.equal(f.outcomes.length, 1); assert.equal(f.r.controller.suspended, false);
});
for (const variant of ['owner-change', 'epoch-change', 'controller-change', 'receipt-change']) {
  test('owner/controller replacement invalidates the scoped receipt before the next poll: ' + variant, async () => {
    const f = activityFixture({ stages: 2, variant });
    await runDaily(f);
    assert.equal(f.r.calls('take_carnival_reward').length, 1);
    assert.ok(f.r.C.nativeUncertain[JSON.stringify(['30', 'character-7'])]);
    await f.clock.advance(8100); f.assertRestored();
  });
}
test('unconfirmed reward receipt must not run descriptor.finish', async () => {
  const f = activityFixture(); let finished = 0;
  const p = { id: 'finish.probe', name: 'collect_dummy', body: {}, readonly: false, finish: () => finished++ };
  f.r.controller.gameplay = p => {
    p.onSend();
    f.r.controller.gameplayOutcome = { id: p.id, sequence: 1, body: { result: 'success' }, receipt: { issue: 'fixture missing receipt' } };
  };
  f.r.C.taskRuntime.start('receipt_probe', st => f.r.C.taskRuntime.plan(st, p), {});
  await flush(100); await f.clock.advance(25);
  assert.equal(f.r.C.taskRuntime.step('receipt_probe').error, true); assert.equal(finished, 0);
  f.assertRestored();
});

test('unrelated source-5 packets do not contaminate a valid activity receipt', async () => {
  const f = activityFixture({
    afterSend({ emit, session }) {
      emit({ name: 'reward_info_list', session, body: { source: 5, reward_info_list: [{ id: 2, param1: 38, param2: 99 }] } });
    }
  });
  const result = await runDaily(f);
  assert.equal(result.error, false); assert.equal(f.nativeErrors.length, 0);
  assert.equal(f.outcomes[0].receipt.entries.reduce((n, x) => n + (x.id === 1 ? x.param2 : 0), 0), 5);
});
test('a configuration change in the native queue stops before any mutation', async () => {
  const f = activityFixture({ beforeDispatch(r) { r.data.get('query_carnival_config_ret').config[0].name += ' updated'; } });
  const result = await runDaily(f);
  assert.equal(result.partial, true); assert.equal(f.r.calls('take_carnival_reward').length, 0);
  assert.equal(f.r.controller.suspended, false); assert.equal(f.task.writesTotal, 0);
});
for (const kind of ['mail', 'gameplay']) {
  test('starting a later native receipt removes the old conversion adapter: ' + kind, async () => {
    let nextToken;
    const f = activityFixture({
      afterSend({ receipt, emit }) {
        assert.equal(Object.hasOwn(receipt, 'start'), true, 'old activity hook must actually be installed');
        nextToken = kind === 'mail' ? receipt.begin(902, true) : receipt.beginAction('other_ret', body => body.result === 'success', [5], true);
        assert.equal(Object.hasOwn(receipt, 'apply'), false, 'new receipt must not inherit the conversion hook');
        const body = kind === 'mail' ? { id: 902, result: 'success' } : { result: 'success' };
        emit({ name: kind === 'mail' ? 'open_mail_ret' : 'other_ret', session: 900, body });
        emit({ name: 'reward_info_list', session: 900, body: { source: kind === 'mail' ? 35 : 5,
          reward_info_list: kind === 'mail' ? [{ id: 2, param1: 1, param2: 9 }] : [{ id: 2, param1: 38, param2: 5, param4: 10000048 }] } });
      }
    });
    const result = await runDaily(f);
    assert.equal(result.error, true); assert.equal(f.r.calls('take_carnival_reward').length, 1);
    assert.equal(f.receipt.current.token, nextToken, 'cancelling the old token must not cancel the newer receipt');
    const next = f.receipt.peek(nextToken);
    assert.equal(next.issue, '');
    eq(next.entries, kind === 'mail' ? [{ id: 2, param1: 1, param2: 9 }] : []);
    if (kind === 'gameplay') assert.equal(next.mysteryKeyResult, true);
    f.receipt.cancel(nextToken); f.assertRestored();
  });
}
test('a duplicate conversion during readback fails the final receipt check without replay', async () => {
  const f = activityFixture({ stages: 2, onReadback({ emit }) {
    emit({ name: 'reward_info_list', session: 71, body: { source: 5,
      reward_info_list: [{ id: 2, param1: 38, param2: 5, param4: 10000048 }] } });
  } });
  const result = await runDaily(f);
  assert.equal(result.error, true); assert.equal(f.r.calls('take_carnival_reward').length, 1);
  assert.equal(f.outcomes.length, 1, 'native wait completed before the duplicate; final receipt must still reject it');
  assert.equal(f.r.controller.suspended, false, 'adapter must not clear or fabricate native recovery state');
  assert.ok(f.r.C.nativeUncertain[JSON.stringify(['30', 'character-7'])]);
  assert.equal(f.r.api.runCmd('start_daily', { scope: ['dailyActivityRewards'] }).ok, false);
});
test('cancellation during readback cannot bypass a duplicate reward quarantine', async () => {
  const f = activityFixture({ stages: 2, onReadback({ r, emit }) {
    r.api.cancelTask();
    emit({ name: 'reward_info_list', session: 71, body: { source: 5,
      reward_info_list: [{ id: 2, param1: 38, param2: 5, param4: 10000048 }] } });
  } });
  await runDaily(f);
  assert.equal(f.task.status, 'cancelled');
  assert.equal(f.r.calls('take_carnival_reward').length, 1);
  assert.equal(f.outcomes.length, 1);
  assert.equal(f.r.controller.suspended, false);
  assert.ok(f.r.C.nativeUncertain[JSON.stringify(['30', 'character-7'])]);
  assert.equal(f.r.api.runCmd('start_daily', { scope: ['dailyActivityRewards'] }).ok, false);
});
test('pre-existing writable own methods regain their exact descriptors', async () => {
  const f = activityFixture({ setupReceipt(receipt) {
    for (const name of ['apply', 'waitFor', 'start']) {
      Object.defineProperty(receipt, name, { value: receipt[name], configurable: false, enumerable: true, writable: true });
    }
  } });
  assert.equal((await runDaily(f)).error, false);
});
test('a non-extensible receipt is refused before sending rather than partially hooked', async () => {
  const f = activityFixture({ setupReceipt(receipt) { Object.preventExtensions(receipt); } });
  const result = await runDaily(f);
  assert.equal(result.partial, true); assert.equal(f.r.calls('take_carnival_reward').length, 0);
});
test('a rejected native outcome never runs descriptor.finish', async () => {
  const f = activityFixture(); let finished = 0;
  f.r.controller.gameplay = p => {
    p.onSend();
    f.r.controller.gameplayOutcome = { id: p.id, sequence: 1, body: { result: 'already_taken' } };
  };
  f.r.C.taskRuntime.start('rejected_probe', st => f.r.C.taskRuntime.plan(st, {
    id: 'rejected.probe', name: 'collect_dummy', body: {}, readonly: false, finish() { finished++; }
  }), {});
  const st = f.r.C.activeTask;
  await f.clock.advance(25); await st.promise;
  assert.equal(st.error, true); assert.equal(finished, 0); f.assertRestored();
});

test('conversion normalization cannot bypass the native packet entry cap', async () => {
  const f = activityFixture({ rewards: [{ ...MYSTERY, param2: 513 }], variant: 'over-cap' });
  const result = await runDaily(f);
  assert.equal(result.error, true); assert.equal(f.r.calls('take_carnival_reward').length, 1);
  assert.equal(f.outcomes.length, 0);
});

test('a following non-activity receipt keeps its original source-5 behavior', async () => {
  const f = activityFixture();
  assert.equal((await runDaily(f)).error, false);
  const token = f.receipt.beginAction('use_item_ret', body => body.result === 'success', [5], true);
  f.emit({ name: 'use_item_ret', session: 901, body: { result: 'success' } });
  f.emit({ name: 'reward_info_list', session: 901, body: { source: 5,
    reward_info_list: [{ id: 2, param1: 38, param2: 5, param4: 10000048 }] } });
  eq(f.receipt.peek(token).entries, []);
  assert.equal(f.receipt.peek(token).mysteryKeyResult, true);
  f.receipt.cancel(token); f.assertRestored();
});
test('restoration does not overwrite a method installed by a later owner', async () => {
  let laterApply;
  const f = activityFixture({ afterSend({ receipt }) {
    const scopedApply = receipt.apply;
    laterApply = function (envelope) { return scopedApply.call(this, envelope); };
    Object.defineProperty(receipt, 'apply', { value: laterApply, configurable: true, writable: true });
  } });
  startDaily(f);
  await f.r.until(() => f.task.status !== 'running', 'activity with later method owner did not finish');
  assert.equal(f.task.status, 'done');
  assert.equal(f.receipt.apply, laterApply, 'cleanup must leave the new owner in place');
  assert.equal(Object.hasOwn(f.receipt, 'waitFor'), false);
  assert.equal(Object.hasOwn(f.receipt, 'start'), false);
  delete f.receipt.apply; f.assertRestored();
});
test('a synchronous native receipt failure restores hooks and never replays', async () => {
  const f = activityFixture({ stages: 2, setupReceipt(receipt) {
    receipt.waitFor = function () { throw new Error('fixture synchronous receipt failure'); };
  } });
  const result = await runDaily(f);
  assert.equal(result.error, true); assert.equal(f.r.calls('take_carnival_reward').length, 1);
  assert.ok(f.nativeErrors.some(message => message.includes('synchronous receipt failure')));
});
test('owner replacement during readback quarantines the old write', async () => {
  const f = activityFixture({ stages: 2, onReadback({ r }) { r.player.ownId = 'different_character'; } });
  await runDaily(f);
  assert.equal(f.r.calls('take_carnival_reward').length, 1);
  assert.ok(f.r.C.nativeUncertain[JSON.stringify(['30', 'character-7'])]);
});
test('unconfirmed claim that suspends native controller stays quarantined after reconnect clears suspended', async () => {
  const f = activityFixture({ stages: 2, variant: 'missing-push' });
  const first = await runDaily(f);
  assert.equal(first.error, true);
  assert.equal(f.r.calls('take_carnival_reward').length, 1);
  assert.equal(f.r.controller.suspended, true);
  const ownerKey = JSON.stringify(['30', 'character-7']);
  assert.ok(f.r.C.nativeUncertain[ownerKey], 'suspended post-send mutation must write owner quarantine lock');
  // Simulate reconnect/recovery clearing native suspended flag without reloading the client.
  f.r.controller.suspended = false;
  f.r.controller.gameplayRecovery = '';
  const retry = f.r.api.runCmd('start_daily', { scope: ['activity_rewards'] });
  assert.equal(retry && retry.ok, false);
  assert.equal(f.r.calls('take_carnival_reward').length, 1, 'reconnected account must never replay unconfirmed tier');
  // Switching to a different character remains unblocked by the quarantined account.
  f.r.player.ownId = 'character-8';
  assert.equal(f.r.C.nativeRecoveryRequired(), '');
});

await runTests(tests, 'Creator activity reward receipts');
