/** Refresh only from an explicitly supplied public Creator bundle, never from an account. */
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [bundlePath, sourceUrl] = process.argv.slice(2);
if (!bundlePath || !sourceUrl) throw Error('Usage: node sync_battle_v2_native.mjs <public_bundle.js> <public_source_url>');
const raw = fs.readFileSync(bundlePath), definitions = new Map();
vm.runInNewContext(raw.toString('utf8'), {System: {register: (name, deps, declare) => definitions.set(name, {deps, declare})}}, {timeout: 5000});
const selected = new Set();
function visit(name) {
  if (selected.has(name) || name === 'cc' || name.endsWith('rollupPluginModLoBabelHelpers.js')) return;
  const def = definitions.get(name);
  if (!def) throw Error('Missing dependency: ' + name);
  selected.add(name);
  for (const dependency of def.deps) visit(dependency.startsWith('.') ? new URL(dependency, name).href : dependency);
}
for (const root of ['BattleV2Kernel', 'FormationTalentState', 'BattleV2Rules']) visit('chunks:///_virtual/' + root + '.ts');
const output = '// Unmodified public Creator client modules; see battle_v2_manifest.json.\n' + [...selected].map(name => {
  const def = definitions.get(name);
  return 'System.register(' + JSON.stringify(name) + ',' + JSON.stringify(def.deps) + ',' + def.declare.toString() + ');';
}).join('\n\n') + '\n';
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(path.join(here, 'native/battle_v2_native.js'), output);
const {nativeModule} = await import('./native/runtime.mjs');
const talents = nativeModule('BattleV2TalentCatalog');
fs.writeFileSync(path.join(here, 'battle_v2_talent_catalog.json'), JSON.stringify({rulesVersion: talents.BATTLE_V2_TALENT_RULESET,
  pointLimit: talents.TALENT_POINT_LIMIT, talents: talents.BATTLE_V2_TALENTS}, null, 2) + '\n');
const manifest = {source_url: sourceUrl, captured: '2026-12-04', source_sha256: digest(raw),
  modules_sha256: digest(output), rulesVersion: talents.BATTLE_V2_TALENT_RULESET, modules: [...selected]};
fs.writeFileSync(path.join(here, 'native/battle_v2_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Extracted ${selected.size} native modules, ${talents.BATTLE_V2_TALENTS.length} talents; ${manifest.modules_sha256}`);
