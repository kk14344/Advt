#!/usr/bin/env node
/** Attach-first Creator formation deployer; F5 by default, other formations remain protected. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain, openCreatorBridge, runCreatorJob, equippedRunes, validateFid, validateRuneLoadout, assertSnapshotComplete } from './set_runes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export function parseArgs(argv) {
    const args = { preset: null, fid: 5, reuse: true, reuseIdle: true, fullAuto: false, dryRun: false, setupRunes: true, keepOpen: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--fid' && argv[i + 1]) args.fid = validateFid(argv[++i]);
        else if (a === '--no-reuse') { args.reuse = false; args.reuseIdle = false; }
        else if (a === '--strict-reuse') { args.reuse = true; args.reuseIdle = false; }
        else if (a === '--reuse') { args.reuse = true; args.reuseIdle = true; }
        else if (a === '--full-auto') args.fullAuto = true;
        else if (a === '--dry-run') args.dryRun = true;
        else if (a === '--no-runes') args.setupRunes = false;
        else if (a === '--keep-open') args.keepOpen = true;
        else if (!a.startsWith('--') && !args.preset) args.preset = a;
    }
    if (!args.preset) throw new Error('Usage: node deploy_formation.mjs <preset_key> [--fid 5] [--full-auto] [--dry-run] [--no-runes] [--keep-open]');
    return args;
}

function expectedStats(target) {
    return new Promise(resolve => {
        const script = [
            'import json, sys', `sys.path.insert(0, ${JSON.stringify(HERE)})`,
            'from engine import SimulatorEngine', 'eng = SimulatorEngine()', 'team=json.load(sys.stdin)',
            'errors=eng.validate_team(team)', 'assert not errors, str(errors)',
            'info=eng.inspect_team(team, mode="server30")',
            'print(json.dumps({"base":info["base_stats"], "after":info["after_rune_stats"], "bp":info["max_bp"]}))',
        ].join('\n');
        const child = spawn('python', ['-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '', stderr = '';
        child.stdout.on('data', chunk => { output += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.stdin.on('error', error => resolve({ error: error.message }));
        child.on('error', error => resolve({ error: error.message }));
        child.on('close', code => {
            try { resolve(code === 0 ? JSON.parse(output) : { error: stderr.trim() || `Python exited ${code}` }); }
            catch { resolve({ error: 'Simulator returned invalid JSON' }); }
        });
        child.stdin.end(JSON.stringify(target));
    });
}

function protectedState(snapshot) {
    const formations = snapshot?.protected_formations;
    if (!formations || typeof formations !== 'object' || Array.isArray(formations) || [1,2,3,4,5,10,11,12].some(f => !formations[`f${f}`]))
        throw new Error('Creator bridge lacks protected_formations snapshot support; update the helper before deploying');
    for (const [key, formation] of Object.entries(formations)) {
        if (!formation || !Array.isArray(formation.order) || !Array.isArray(formation.rows) ||
            formation.order.length !== formation.rows.length || new Set(formation.order).size !== formation.order.length ||
            formation.order.some(id => !Number.isSafeInteger(id) || id <= 0) ||
            !Number.isSafeInteger(formation.weapon) || formation.weapon < 0 || formation.weapon > 12 ||
            formation.rows.some((row,i) => !Array.isArray(row) || row.length !== 14 || row[0] !== formation.order[i] ||
                !Number.isSafeInteger(row[1]) || row[1] <= 0 || row.slice(2).some(value => value !== null && typeof value !== 'boolean' && !Number.isFinite(value))))
            throw new Error(`Incomplete protected formation fingerprint: ${key}`);
    }
    return formations;
}
function verifyProtected(before, after, target) {
    for (const key of Object.keys(before)) {
        if (key === `f${target}`) continue;
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) throw new Error(`SAFETY VIOLATION: protected formation ${key} changed`);
    }
}

export async function main(argv = process.argv.slice(2)) {
    const opts = parseArgs(argv);
    const presets = JSON.parse(fs.readFileSync(process.env.PVP_PRESETS_PATH || path.join(HERE, 'presets.json'), 'utf8'));
    const target = presets[opts.preset];
    if (!target || !Array.isArray(target.slots) || !target.slots.length || target.slots.length > 30) throw new Error(`Invalid preset: ${opts.preset}`);
    const weapon = Number(target.weapon_id ?? target.weapon ?? 12);
    if (!Number.isSafeInteger(weapon) || weapon < 0) throw new Error('Preset weapon must be a numeric weapon ID');
    const config = { fid: opts.fid, weapon_id: weapon, weapon, reuse: opts.reuse, reuse_idle: opts.reuseIdle,
        full_auto: opts.fullAuto, dry_run: opts.dryRun, max_forge_chance: true, auto_restock: true,
        setup_runes: opts.fullAuto && opts.setupRunes, runes: target.runes,
        allow_draw: false, allow_upgrade: false, is_selected_auto_compose: false,
        slots: target.slots.map(s => ({ id: Number(s.id), name: s.name, wash: s.wash || '' })) };
    const start = Date.now(), bridge = await openCreatorBridge();
    try {
        console.log(`[${((Date.now() - start)/1000).toFixed(2)}s] Hot-attached to Creator CDP (existing helper stays open).`);
        const initial = await bridge.run('pvp_snapshot', { fid: opts.fid, include_bag: true, include_protected: true });
        assertSnapshotComplete(initial, 'Initial deployment snapshot');
        if (opts.dryRun && initial.capabilities?.deploy_dry_run !== true)
            throw new Error('Creator bridge does not support a mutation-free --dry-run; no deployment was started');
        if ((!opts.reuse || !opts.reuseIdle) && initial.capabilities?.deploy_reuse_options !== true)
            throw new Error('Creator bridge does not support --no-reuse/--strict-reuse yet; no deployment was started');
        const before = protectedState(initial);
        const expected = opts.fullAuto && !opts.dryRun ? await expectedStats(target) : null;
        if (expected?.error) throw new Error(`Simulator validation failed before deployment: ${expected.error}`);
        let logIndex = 0;
        const status = await runCreatorJob(bridge, 'pvp_deploy', config, { onStatus: value => {
            const logs = Object.values(value.logs || {});
            if (logs.length < logIndex) logIndex = 0;
            while (logIndex < logs.length) console.log('  ' + logs[logIndex++]);
        } });
        const result = status.result || {};
        const final = await bridge.run('pvp_snapshot', { fid: opts.fid, include_bag: true, include_protected: true });
        assertSnapshotComplete(final, 'Final deployment snapshot');
        const after = protectedState(final);
        verifyProtected(before, after, opts.fid);
        if (opts.dryRun) {
            if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('SAFETY VIOLATION: dry-run changed a formation');
            if (JSON.stringify(initial.runes) !== JSON.stringify(final.runes) || JSON.stringify(initial.bag) !== JSON.stringify(final.bag))
                throw new Error('SAFETY VIOLATION: dry-run changed rune state');
            if (!Array.isArray(result.plan)) throw new Error('Creator dry-run did not return a plan');
            console.log(`\n=== DRY-RUN PLAN (${opts.preset} -> F${opts.fid}) ===`);
            const counts = result.stats || {};
            console.log(`Tier1(ready)=${counts.reused_tier1 ?? '?'} | Tier2(idle)=${counts.reused_tier2 ?? '?'} | Tier3(recruit)=${counts.recruited_tier3 ?? '?'} | rune_bag_loaded=${result.rune_list_len ?? initial.bag?.bag_used ?? '?'}`);
            for (const row of result.plan) console.log(`  [${String(row.pos).padStart(2,'0')}] T${row.tier} ${row.name || row.tid} (${row.tid}) wash=${row.wash || 'leader'} inst=#${row.inst || 'NEW'}`);
            return result;
        }
        const base = result.base_stats || final.stats_override;
        const actual = final.slots?.map(s => ({ id: Number(s.id), wash: s.wash || '' }));
        if (JSON.stringify(actual) !== JSON.stringify(config.slots.map(({id,wash}) => ({id,wash}))) || Number(final.weapon_id ?? final.weapon) !== weapon)
            throw new Error('Final Creator formation does not match the requested members/washes/weapon');
        if (!base || ['speed','defense','dodge','authority'].some(k => !Number.isFinite(base[k]))) throw new Error('Creator result lacks valid base stats');
        const runes = equippedRunes(final), metrics = result.stats || {};
        if (config.setup_runes) validateRuneLoadout(runes, (target.runes || []).map(r =>
            Number(Array.isArray(r) ? r[0] : r?.id ?? r)));
        if (expected && !['speed','defense','dodge','authority'].every(k => base[k] === expected.base[k]))
            throw new Error(`Live stats differ from SimulatorEngine: expected ${expected.base.speed}/${expected.base.defense}/${expected.base.dodge}/${expected.base.authority}, got ${base.speed}/${base.defense}/${base.dodge}/${base.authority}; deployment is not accepted as zero-error`);
        console.log(`\n=== FULL-AUTO DEPLOYMENT COMPLETE in ${((Date.now()-start)/1000).toFixed(2)}s ===`);
        console.log(`F${opts.fid} weapon=${weapon} | BP=${result.bp ?? final.stats_override?.max_bp ?? '?'} | Live Base Stats: 先${base.speed} / 防${base.defense} / 闪${base.dodge} / 王${base.authority}`);
        console.log(`Protected formations unchanged: YES | Equipped Runes: [${runes.map(r => `${r.tid}@Lv${r.lv}`).join(', ') || 'unchanged'}]`);
        console.log(`Stats: Tier1=${metrics.reused_tier1 ?? '?'}, Tier2(idle)=${metrics.reused_tier2 ?? '?'}, Tier3(new)=${metrics.recruited_tier3 ?? '?'}, forges=${metrics.forges ?? '?'}, washes=${metrics.washes ?? '?'}, restocks=${metrics.restocks ?? '?'}, rune_draws=${metrics.rune_draws ?? 0}, rune_exchanges=${metrics.rune_exchanges ?? '?'}`);
        if (expected) {
            console.log(`Simulator 0-Error Parity Check: expected 先${expected.base.speed}/防${expected.base.defense}/闪${expected.base.dodge}/王${expected.base.authority} -> EXACT 0/0/0/0 MATCH!`);
        }
        return result;
    } finally { bridge.close(); }
}

if (isMain(import.meta.url)) main().catch(error => { console.error(error.message || error); process.exitCode = 1; });
