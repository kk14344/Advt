import assert from 'node:assert/strict';
import { runtime, flush } from './test_creator_adapter.mjs';

function popupNode(name, children = []) {
  const node = { name, active: true, activeInHierarchy: true, children, emits: 0,
    emit(type) { if (type === 'click') this.emits++; } };
  return node;
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// The screenshot's green button belongs to an actionable event dialog. In
// automation it must be clicked through Creator's event system, not destroyed
// as if it were a result popup.
test('adventure event confirm dialog is clicked, never destroyed', async () => {
  const r = runtime({ files: ['creator_background_guard.js', 'creator/00_core.js', 'creator/05_bridge.js'] });
  const confirm = popupNode('confirm_btn');
  const dialog = popupNode('OriginalAdventureEventDialog', [confirm]);
  const scene = { name: 'Scene', active: true, children: [dialog] };
  r.cc.director = { getScene: () => scene };
  r.C.cfg.enabled = false;
  assert.equal(r.C.dismissBlockingPopups(), 0);
  assert.equal(confirm.emits, 0, 'manual event dialog must remain untouched');
  r.C.cfg.enabled = true;
  r.C.dismissBlockingPopups();
  assert.equal(confirm.emits, 0, 'unknown title must not authorize a paid action');
  r.cc.Label = class {};
  const label = { string: '其他冒险' }, title = popupNode('title_name');
  title.getComponent = type => type === r.cc.Label ? label : null;
  dialog.children.push(title);
  r.C.dismissBlockingPopups();
  assert.equal(confirm.emits, 0, 'unrelated event stays manual');
  label.string = '魔魔 LV30';
  r.C.dismissBlockingPopups();
  r.C.dismissBlockingPopups();
  assert.equal(confirm.emits, 1, 'automation must click the native event confirm button');
  assert.equal(dialog.active, true, 'confirm dialog owns its own native destroy lifecycle');
});

// The mining golem sheet ("魔像LV30 / 开始战斗") is opened by MiningView whenever
// it observes the assistant's own mining.event.query receipt. Confirming it
// would submit a second paid dig_block, so automation must suppress and close it.
test('mining golem sheet is closed and never confirmed', async () => {
  const r = runtime({ files: ['creator_background_guard.js', 'creator/00_core.js', 'creator/05_bridge.js'] });
  const confirm = popupNode('confirm_btn');
  const dialog = popupNode('OriginalMiningEventDialog', [confirm]);
  const scene = { name: 'Scene', active: true, children: [dialog] };
  r.cc.director = { getScene: () => scene };
  r.cc.isValid = n => !!n;
  r.C.cfg.enabled = false; r.C.cfg.autoMine = true;
  assert.equal(r.C.dismissBlockingPopups(), 0);
  assert.equal(dialog.active, true, 'manual golem sheet must remain untouched');
  r.C.cfg.enabled = true;
  assert.equal(r.C.dismissBlockingPopups(), 1);
  assert.equal(dialog.active, false);
  assert.equal(confirm.emits, 0, 'golem sheet must never be confirmed: it would re-submit a paid dig_block');
});

test('MiningView.openEvent is suppressed only while automation owns the surface', async () => {
  const r = runtime({ files: ['creator_background_guard.js', 'creator/00_core.js', 'creator/05_bridge.js'] });
  let opened = 0;
  const mod = { MiningView: class { openEvent() { opened++; return Promise.resolve('native'); } } };
  const originalMod = r.C.mod;
  r.C.mod = name => name === 'MiningView' ? mod : originalMod(name);
  r.C.cfg.enabled = false; r.C.cfg.autoMine = true;
  r.C.tickOnce();
  r.C.cfg.enabled = true;
  r.C.tickOnce();
  const proto = mod.MiningView.prototype;
  assert.equal(typeof proto.__mwaOpenEvent, 'function', 'openEvent hook must be installed');
  await proto.openEvent();
  assert.equal(opened, 0, 'automation must suppress the native golem sheet');
  r.C.cfg.enabled = false; r.C.cfg.autoMine = false; r.C.popupAutoCloseUntil = 0;
  await proto.openEvent();
  assert.equal(opened, 1, 'manual play must keep the native sheet');
});

// Camera follow re-centers on drift, throttles on a stable view, and skips an
// active battle so it cannot move the map underneath the BattleView lease.
test('camera follow re-centers on drift and skips battles', async () => {
  const r = runtime();
  const calls = [];
  const view = { entered: true, mapMode: true, playing: false, cover: 0, leaving: false,
    camera: { x: 0, y: 0 },
    centerOn(pos) { calls.push({ ...pos }); this.camera.x = pos.x; this.camera.y = pos.y; } };
  const originalFind = r.C.findComponents;
  r.C.findComponents = name => name === 'MiningView' ? [view] : originalFind(name);
  r.C.cfg.enabled = true;
  r.C.cfg.autoMine = true;
  r.C.miningRuntime.snapshot = { cur_position: { x: 4, y: 7 } };
  r.C.miningRuntime.owner = r.session;
  r.C.miningRuntime.character = '30:character-7';
  r.C.miningRuntime.next = Date.now() + 60000;
  r.C.tickOnce(); await flush();
  assert.deepEqual(calls, [{ x: 4, y: 7 }]);
  r.C.tickOnce(); await flush();
  assert.deepEqual(calls, [{ x: 4, y: 7 }], 'stable view must not re-center');
  // A manual pan must be undone even though the miner did not move.
  view.camera.x = 20; view.camera.y = 7;
  r.C.tickOnce(); await flush();
  assert.deepEqual(calls, [{ x: 4, y: 7 }, { x: 4, y: 7 }], 'manual pan must be corrected');
  view.playing = true; r.C.miningRuntime.snapshot.cur_position = { x: 5, y: 7 };
  view.camera.x = 5; view.camera.y = 7;
  r.C.miningRuntime.next = Date.now() + 60000;
  r.C.tickOnce(); await flush();
  assert.equal(calls.length, 2, 'active battle must freeze the camera');
});

let failed = 0;
for (const t of tests) {
  try { await t.fn(); console.log('PASS ' + t.name); }
  catch (e) { failed++; console.log('FAIL ' + t.name + '\n  ' + String(e && e.message || e)); }
}
console.log(`Creator UI recovery: ${tests.length - failed}/${tests.length} passed`);
if (failed) process.exit(1);
