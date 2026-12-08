import assert from 'node:assert/strict';
import { runtime, flush } from './test_creator_adapter.mjs';

function popupNode(name, children = []) {
  const node = { name, active: true, activeInHierarchy: true, children, emits: 0,
    emit(type) { if (type === 'click') this.emits++; } };
  return node;
}

// The screenshot's green button belongs to an actionable event dialog. In
// automation it must be clicked through Creator's event system, not destroyed
// as if it were a result popup.
{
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
  assert.equal(confirm.emits, 1, 'automation must click the native event confirm button');
  assert.equal(dialog.active, true, 'confirm dialog owns its own native destroy lifecycle');
}

// Camera follow is throttled by actual coordinate changes and skips an active
// battle so it cannot move the map underneath the BattleView lease.
{
  const r = runtime();
  const calls = [];
  const view = { entered: true, mapMode: true, playing: false, cover: 0, leaving: false,
    centerOn(pos) { calls.push({ ...pos }); } };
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
  assert.deepEqual(calls, [{ x: 4, y: 7 }]);
  view.playing = true; r.C.miningRuntime.snapshot.cur_position = { x: 5, y: 7 };
  r.C.miningRuntime.next = Date.now() + 60000;
  r.C.tickOnce(); await flush();
  assert.deepEqual(calls, [{ x: 4, y: 7 }]);
}

console.log('Creator UI recovery: 2/2 passed');
