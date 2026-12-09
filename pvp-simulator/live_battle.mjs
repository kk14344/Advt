#!/usr/bin/env node
/** Creator friend challenges: one correlated request at a time, no timeout resends. */
import fs from 'node:fs';
import path from 'node:path';
import { isMain, openCreatorBridge, runCreatorJob, equippedRunes, validateFid, validateRuneLoadout, assertSnapshotComplete } from './set_runes.mjs';

const LABELS = { '73ID6':'测试02', 'GE0Z2':'测试03', '3YPN0':'测试15', 'NZVHY':'测试16', 'DAFKJ':'测试04', '70SXF':'测试08', 'P0PLM':'测试18' };
const statNames = ['speed', 'defense', 'dodge', 'authority'];
function four(values) {
    if (!Array.isArray(values) || values.length !== 4 || !values.every(Number.isSafeInteger))
        throw new Error('Battle sample has invalid four-stat values');
    return Object.fromEntries(statNames.map((name, index) => [name, values[index]]));
}
function runePairs(runes) {
    if (!Array.isArray(runes)) return [];
    return runes.map(r => [Number(Array.isArray(r) ? r[0] : r.template ?? r.template_id ?? r.id),
        Number(Array.isArray(r) ? r[1] : r.level ?? r.lv)]);
}

export function parseBattleOpponent(sample) {
    if (!sample || typeof sample !== 'object') return null;
    if ((sample.battle_version !== undefined && sample.battle_version !== 1) || sample.battle_report !== undefined) {
        const report = sample.battle_report;
        if (sample.battle_version !== 2 || report?.version !== 2 || !Array.isArray(report.initial) || report.initial.length !== 2)
            throw new Error('Invalid Creator V2 battle sample; refusing a legacy fallback');
        const state = report.initial[1], presentation = report.presentation?.teams?.[1];
        return {
            foe_bp: Number.isFinite(sample.battle_point) ? sample.battle_point : null,
            foe_weapon: Number.isInteger(presentation?.weapon) ? presentation.weapon : null,
            foe_runes: runePairs(presentation?.runes),
            foe_base: four(presentation?.originalFour || state.originalFour),
            foe_eff: four(state.four),
            battle_version: 2,
        };
    }
    const text = sample.battle_property;
    if (typeof text !== 'string' || text.startsWith('creator-battle-v2:')) return null;
    const [statsPart, , foePart] = text.split('|');
    if (!foePart) return null;
    const segments = statsPart.split('#'), stats = (segments[3] || '').split(';');
    const rawRunes = foePart.split('&')[0].split(',').filter(s => s !== '').map(Number);
    if (rawRunes.length % 2 || rawRunes.some(n => !Number.isSafeInteger(n) || n <= 0))
        throw new Error('Battle sample has malformed rune pairs');
    const runes = [];
    for (let i = 0; i < rawRunes.length; i += 2) runes.push([rawRunes[i], rawRunes[i + 1]]);
    const equipment = foePart.slice(foePart.indexOf('&') + 1).split(/[$~^]/)[0].split('&').map(Number);
    // Creator has weapon0,star0,weapon1,star1; the older two-field format has no stars.
    const weapon = equipment.length >= 4 ? equipment[2] : equipment[1];
    const bp = Number(segments[0]?.split(':')[1]);
    return { foe_bp: Number.isFinite(bp) ? bp : null,
        foe_weapon: Number.isInteger(weapon) && weapon >= 0 ? weapon : null,
        foe_runes: runes, foe_base: four((stats[3] || '').split(':').map(Number)),
        foe_eff: four((stats[1] || '').split(':').map(Number)), battle_version: 1 };
}

export function parseArgs(argv) {
    const out = { fid: 5, opps: [], simMap: {}, target: 70, outPath: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--fid' && argv[i + 1]) out.fid = validateFid(argv[++i]);
        else if (a === '--opps' && argv[i + 1]) {
            const raw = argv[++i].split(',').map(s => s.trim()).filter(Boolean), defaultCount = raw.length === 1 ? 100 : 80;
            out.opps = raw.map(item => {
                const [uid, count] = item.split(':');
                if (!uid || uid.length > 128 || /\s|[\x00-\x1f]/.test(uid)) throw new Error('Invalid opponent UID');
                const n = count ? Number(count) : defaultCount;
                if (!Number.isSafeInteger(n) || n < 1 || n > 100000) throw new Error('Battle count must be 1..100000');
                return { uid, n };
            });
        } else if (a === '--sim' && argv[i + 1]) {
            for (const item of argv[++i].split(',')) {
                const [uid, value] = item.split(':'), n = Number(value);
                if (!uid || value === undefined || !Number.isFinite(n) || n < 0 || n > 100) throw new Error('Invalid simulated win rate');
                out.simMap[uid] = n;
            }
        } else if (a === '--target' && argv[i + 1]) out.target = Number(argv[++i]);
        else if (a === '--out' && argv[i + 1]) out.outPath = argv[++i];
    }
    if (!out.opps.length) throw new Error('Usage: node live_battle.mjs --fid 5 --opps UID[:N],... [--sim UID:PCT,...] [--target 70] [--out file.json]');
    if (!Number.isFinite(out.target) || out.target < 0 || out.target > 100) throw new Error('Target must be 0..100');
    return out;
}

export async function main(argv = process.argv.slice(2)) {
    const args = parseArgs(argv), start = Date.now(), bridge = await openCreatorBridge(), results = [];
    let failure;
    try {
        for (const job of args.opps) {
            const began = Date.now();
            let status = null;
            try {
                status = await runCreatorJob(bridge, 'pvp_battle', {
                    fid: args.fid, user_id: job.uid, count: job.n, in_flight: 1, suppress_playback: true,
                }, { stop: 'pvp_battle_stop', timeoutMs: Math.max(120000, job.n * 20000), pollMs: 120,
                    onStatus: value => { status = value; } });
            } catch (error) { failure = error; }
            let wins = status?.wins ?? status?.result?.wins ?? 0, losses = status?.losses ?? status?.result?.losses ?? 0;
            if (!Number.isSafeInteger(wins) || wins < 0 || !Number.isSafeInteger(losses) || losses < 0 || wins + losses > job.n) {
                failure ||= new Error('Invalid battle result counters; the number of resolved battles is unknown');
                wins = 0; losses = 0;
            }
            const resolved = wins + losses, pct = resolved ? Number((wins / resolved * 100).toFixed(2)) : 0;
            if (!failure && resolved !== job.n) failure = new Error(`Only ${resolved}/${job.n} battles resolved`);
            const sample = status?.result?.sample || status?.sample || (status?.sample_bp ? { battle_property: status.sample_bp } : null);
            let opponent;
            try {
                if (!sample) throw new Error('Missing validated battle sample; the observed win rate cannot receive PASS');
                if (sample.user_id !== job.uid || sample.result !== 'success' || typeof sample.is_winner !== 'boolean')
                    throw new Error('Battle sample UID/result/winner does not match the requested opponent');
                if (typeof sample.leader_name !== 'string' || !Array.isArray(sample.template_id_list) ||
                    !sample.template_id_list.length || sample.template_id_list.length > 30 ||
                    sample.template_id_list.some(id => !Number.isSafeInteger(id) || id <= 0))
                    throw new Error('Battle sample has incomplete opponent identity or roster');
                opponent = parseBattleOpponent(sample);
                if (!opponent) throw new Error('Missing validated battle sample; the observed win rate cannot receive PASS');
                const runes = opponent.foe_runes.map(([tid,lv]) => ({tid,lv}));
                validateRuneLoadout(runes, runes.map(r => r.tid), 1);
                if (!Number.isSafeInteger(opponent.foe_weapon) || opponent.foe_weapon < 0 || opponent.foe_weapon > 12)
                    throw new Error('Battle sample is missing a valid opponent weapon');
            } catch (error) { failure ||= error; }
            const sim = args.simMap[job.uid] ?? null, drift = sim === null ? null : Number((pct - sim).toFixed(2));
            const record = { fid: args.fid, uid: job.uid, label: sample?.leader_name || status?.leader_name || LABELS[job.uid] || job.uid,
                n: resolved, wins, losses, winrate_pct: pct, sim_pct: sim, drift_pct: drift,
                pass: !failure && resolved === job.n && pct >= args.target,
                opp_base: opponent ? statNames.map(k => opponent.foe_base[k]).join('/') : '',
                opp_runes: opponent?.foe_runes.map(r => r[0]) || [],
                sec: Number(((Date.now() - began) / 1000).toFixed(2)), err: failure?.message || status?.err || null };
            results.push(record);
            if (failure) break; // Never start another job while a failed request may still be unresolved.
        }
        let snapshot, snapshotFailure, base = {}, finalRunes = [];
        try {
            snapshot = await bridge.run('pvp_snapshot', { fid: args.fid, include_bag: true });
            assertSnapshotComplete(snapshot, 'Final battle formation snapshot');
            base = snapshot.stats_override || snapshot.base_stats || snapshot.bag?.cur_stats || {};
            if (statNames.some(k => !Number.isSafeInteger(base[k]))) throw new Error('Final battle formation snapshot lacks complete four stats');
            if ((snapshot.cur_fid ?? snapshot.bag?.cur_fid) !== args.fid) throw new Error('Final battle formation snapshot has a different active formation');
            const weapon = snapshot.weapon_id ?? snapshot.weapon, bp = base.max_bp ?? snapshot.bp;
            if (!Number.isSafeInteger(weapon) || weapon < 0 || weapon > 12 || !Number.isFinite(bp) || bp < 0)
                throw new Error('Final battle formation snapshot lacks valid weapon/BP');
            finalRunes = equippedRunes(snapshot);
            validateRuneLoadout(finalRunes, finalRunes.map(r => r.tid), 1);
        } catch (error) {
            snapshotFailure = error; failure ||= error;
            for (const record of results) { record.pass = false; record.err ||= error.message || String(error); }
        }
        const formationState = { fid: args.fid, cur_fid: snapshot?.cur_fid ?? snapshot?.bag?.cur_fid ?? null,
            weapon: snapshot?.weapon_id ?? snapshot?.weapon ?? null, bp: base.max_bp ?? snapshot?.bp ?? null,
            base: Object.fromEntries(statNames.map(k => [k, base[k] ?? null])), runes: finalRunes.map(({tid,lv}) => ({tid,lv})),
            complete: !snapshotFailure, error: snapshotFailure?.message || null };
        const rates = results.map(r => r.winrate_pct);
        const report = { tested_at: new Date().toISOString(), in_flight: 1, fid: args.fid, target_pct: args.target,
            total_sec: Number(((Date.now() - start) / 1000).toFixed(2)),
            min_winrate_pct: rates.length ? Math.min(...rates) : 0,
            avg_winrate_pct: rates.length ? Number((rates.reduce((a,b) => a+b,0) / rates.length).toFixed(2)) : 0,
            all_pass: !failure && results.length === args.opps.length && results.every(r => r.pass),
            error: failure?.message || null, formation_state: formationState, results };
        if (args.outPath) {
            fs.mkdirSync(path.dirname(path.resolve(args.outPath)), { recursive: true });
            fs.writeFileSync(args.outPath, JSON.stringify(report, null, 2), 'utf8');
        }
        for (const record of results) {
            const simText = record.sim_pct === null ? '' : ` | sim=${record.sim_pct.toFixed(1)}% (diff=${record.drift_pct >= 0 ? '+' : ''}${record.drift_pct.toFixed(1)}%)`;
            console.log(`  [F${args.fid} vs ${record.label}(${record.uid})] ${record.wins}/${record.n} (${record.winrate_pct.toFixed(2)}%${simText}) ${record.pass ? 'PASS' : 'MISS'} in ${record.sec}s`);
        }
        console.log(`\nLIVE VERIFY DONE in ${report.total_sec}s | in_flight=1 | min=${report.min_winrate_pct.toFixed(2)}% avg=${report.avg_winrate_pct.toFixed(2)}% | all_pass=${report.all_pass}`);
        if (failure) throw failure;
        return report;
    } finally { bridge.close(); }
}

if (isMain(import.meta.url)) main().catch(error => { console.error(error.message || error); process.exitCode = 1; });
