#!/usr/bin/env node
/** Synchronize Creator definitions, owned runes and optional validated friend samples. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain, openCreatorBridge, runCreatorJob, sleep, assertSnapshotComplete } from './set_runes.mjs';
import { parseBattleOpponent } from './live_battle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.PVP_DATA_DIR || 'F:\\codex1\\tmp\\test-server-pvp';
const DEF_PATH = path.join(DATA_DIR, 'current-mercenary-definitions.json');
const PORTRAIT_DIR = path.join(DATA_DIR, 'portrait-cache');
const PRESETS_PATH = process.env.PVP_PRESETS_PATH || path.join(HERE, 'presets.json');
const BAG_OUT = process.env.PVP_BAG_PATH || path.join(HERE, 'live_bag_runes.json');

export function parseArgs(argv) {
    const out = { opps: [], battleProbe: true };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--opps' && argv[i + 1]) out.opps = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
        else if (argv[i] === '--no-battle-probe') out.battleProbe = false;
    }
    if (out.opps.some(uid => uid.length > 128 || /\s|[\x00-\x1f]/.test(uid))) throw new Error('Invalid opponent UID');
    return out;
}

async function friendTroop(bridge, uid) {
    const deadline = Date.now() + 20000;
    do {
        const reply = await bridge.run('pvp_friends', { user_id: uid });
        if (Array.isArray(reply)) throw new Error('Creator bridge lacks pvp_friends({user_id}) troop queries; update the helper');
        if (reply.err || reply.ok === false) throw new Error(reply.err || `Friend troop query failed: ${uid}`);
        if (reply.troop) {
            const troop = reply.troop;
            if (troop.user_id !== uid || (troop.result !== undefined && troop.result !== 'success') ||
                !Array.isArray(troop.template_id_list) || !troop.template_id_list.length)
                throw new Error(`Invalid friend troop reply: ${uid}`);
            return troop;
        }
        if (!reply.pending) throw new Error(`Creator bridge returned no troop for ${uid}`);
        await sleep(50);
    } while (Date.now() < deadline);
    throw new Error(`Friend troop query timed out: ${uid}; no battle was sent`);
}

function verifyBag(snapshot) {
    const bag = snapshot?.bag;
    if (!bag || !bag.counts || typeof bag.counts !== 'object' || Array.isArray(bag.counts) || !Array.isArray(bag.equipped) ||
        !['cur_fid','bag_used','bag_cap','lv20_total'].every(k => Number.isSafeInteger(bag[k]) && bag[k] >= 0))
        throw new Error('Creator bridge lacks a complete pvp_snapshot({include_bag:true}).bag; no inventory was written');
    if (bag.cur_fid < 1 || bag.cur_fid > 5 || bag.equipped.length > 5 || bag.bag_cap < 1 || bag.lv20_total > bag.bag_used || bag.bag_used > bag.bag_cap ||
        !bag.cur_stats || ['speed','defense','dodge','authority'].some(k => !Number.isSafeInteger(bag.cur_stats[k])))
        throw new Error('Invalid rune inventory capacity, formation or current stats');
    let countTotal = 0;
    for (const [tid, count] of Object.entries(bag.counts)) {
        if (!Number.isSafeInteger(Number(tid)) || Number(tid) <= 0 || !Number.isSafeInteger(count) || count < 0)
            throw new Error('Invalid rune inventory counts');
        countTotal += count;
    }
    if (countTotal !== bag.bag_used) throw new Error('Rune inventory counts do not equal bag_used');
    const equippedCounts = {};
    for (const rune of bag.equipped) {
        if (!rune || !Number.isSafeInteger(rune.tid) || rune.tid <= 0 || !Number.isSafeInteger(rune.lv) || rune.lv <= 0)
            throw new Error('Rune inventory contains an incomplete equipped rune');
        equippedCounts[rune.tid] = (equippedCounts[rune.tid] || 0) + 1;
        if (equippedCounts[rune.tid] > (bag.counts[rune.tid] || 0)) throw new Error('Equipped rune count exceeds owned inventory');
    }
    if (bag.equipped.filter(r => r.lv >= 20).length > bag.lv20_total) throw new Error('Equipped Lv20 runes exceed lv20_total');
    return bag;
}

export async function main(argv = process.argv.slice(2)) {
    const args = parseArgs(argv), start = Date.now(), bridge = await openCreatorBridge();
    try {
        const snapshot = await bridge.run('pvp_snapshot', { include_bag: true });
        assertSnapshotComplete(snapshot, 'Initial live-sync snapshot');
        const bag = verifyBag(snapshot);
        const liveDefText = await bridge.evaluate(`fetch('https://47.101.70.170/game/mercenary-definitions').then(r => { if (!r.ok) throw new Error('Definitions HTTP ' + r.status); return r.text(); })`);
        const liveDef = JSON.parse(liveDefText);
        if (!liveDef || !Array.isArray(liveDef.tables?.mercenary)) throw new Error('Invalid mercenary-definitions response');
        if (typeof liveDef.revision !== 'string' || !liveDef.revision.trim())
            throw new Error('Mercenary definitions are missing a valid revision; no definition or inventory file was written');
        const previous = fs.existsSync(DEF_PATH) ? JSON.parse(fs.readFileSync(DEF_PATH, 'utf8')) : {};
        const defUpdated = !fs.existsSync(DEF_PATH) || liveDef.revision !== previous.revision;
        fs.mkdirSync(DATA_DIR, { recursive: true });
        if (defUpdated) {
            if (fs.existsSync(DEF_PATH)) fs.copyFileSync(DEF_PATH, DEF_PATH + '.bak');
            fs.writeFileSync(DEF_PATH, liveDefText, 'utf8');
        }
        console.log(`[1/3] ${defUpdated ? 'Updated' : 'Up-to-date'} mercenary-definitions.json (rev ${String(liveDef.revision).slice(0,8)}, mercs=${liveDef.tables.mercenary.length})`);
        fs.mkdirSync(PORTRAIT_DIR, { recursive: true });
        let cached = 0;
        for (const mercenary of liveDef.tables.mercenary) {
            const sprite = String(mercenary.sprite || '');
            if (!/^gm_[A-Za-z0-9_-]+$/.test(sprite)) continue;
            const sha = sprite.slice(3), destination = path.join(PORTRAIT_DIR, `${sha}.png`);
            if (fs.existsSync(destination) && fs.statSync(destination).size > 100) continue;
            const text = await bridge.evaluate(`fetch(${JSON.stringify(`https://47.101.70.170/api/game/mercenary-assets/mercenary/${sha}`)}).then(r => r.ok ? r.text() : '')`);
            if (!text) continue;
            let best;
            try {
                for (const entry of Object.values(JSON.parse(text).files || {})) {
                    const value = typeof entry === 'string' ? entry : entry?.data_base64 || entry?.data || '';
                    if (typeof value !== 'string' || value.length < 100) continue;
                    const buffer = Buffer.from(value.includes('base64,') ? value.split('base64,')[1] : value, 'base64');
                    if (buffer.subarray(0,8).toString('hex') === '89504e470d0a1a0a' && (!best || buffer.length > best.length)) best = buffer;
                }
            } catch { continue; }
            if (best) { fs.writeFileSync(destination, best); cached++; }
        }
        if (cached) console.log(`      Cached ${cached} new GM custom portraits.`);
        fs.mkdirSync(path.dirname(path.resolve(BAG_OUT)), { recursive: true });
        fs.writeFileSync(BAG_OUT, JSON.stringify({ synced_at: new Date().toISOString(), ...bag }, null, 2), 'utf8');
        console.log(`[2/3] Synced live rune bag (${bag.bag_used}/${bag.bag_cap}, lv20=${bag.lv20_total}) -> live_bag_runes.json`);

        if (args.opps.length) {
            const presets = JSON.parse(fs.readFileSync(PRESETS_PATH, 'utf8'));
            const mercNames = Object.fromEntries(liveDef.tables.mercenary.map(m => [m.ID, m.name]));
            const basePath = path.join(DATA_DIR, 'mercenary.json');
            const baseMercs = fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')) : {};
            const nameOf = tid => mercNames[tid] || baseMercs[tid]?.name || (tid >= 99000001 ? '主角' : String(tid));
            let changed = 0;
            for (const uid of args.opps) {
                const troop = await friendTroop(bridge, uid);
                let sample, parsed;
                if (args.battleProbe) {
                    const status = await runCreatorJob(bridge, 'pvp_battle', { user_id: uid, count: 1, in_flight: 1, suppress_playback: true },
                        { stop: 'pvp_battle_stop', timeoutMs: 60000, pollMs: 60 });
                    sample = status.result?.sample || status.sample;
                    if (!sample || sample.user_id !== uid) throw new Error('Creator bridge did not return the validated friend battle sample');
                    parsed = parseBattleOpponent(sample);
                    if (!parsed || parsed.foe_runes.length !== 5 || parsed.foe_runes.some(([tid,level]) => !Number.isSafeInteger(tid) || tid <= 0 || !Number.isSafeInteger(level) || level <= 0))
                        throw new Error(`Missing five live opponent runes for ${uid}; stale runes were not substituted`);
                    if (!Number.isSafeInteger(parsed.foe_weapon) || parsed.foe_weapon < 0 || parsed.foe_weapon > 12)
                        throw new Error(`Incomplete live opponent weapon for ${uid}; the existing weapon was not substituted`);
                }
                const key = `friend_${uid}`, existing = presets[key] || { name: sample?.leader_name || uid, weapon: 12, runes: [], slots: [] };
                const washes = new Map();
                for (const slot of existing.slots || []) {
                    if (Number(slot.id) >= 99000001) continue;
                    const list = washes.get(Number(slot.id)) || []; list.push(slot.wash || 'speed'); washes.set(Number(slot.id), list);
                }
                const tids = sample?.template_id_list || troop.template_id_list;
                if (tids.length !== 30) throw new Error(`Opponent ${uid} has ${tids.length} members; refusing to fabricate a 30-member snapshot`);
                if (tids.some(tid => !Number.isSafeInteger(tid) || tid <= 0) ||
                    tids.filter(tid => tid >= 99000001 && tid <= 99000006).length !== 1)
                    throw new Error(`Opponent ${uid} must have 30 valid template IDs and exactly one leader`);
                const slots = tids.map(tid => ({ id: Number(tid), name: nameOf(Number(tid)),
                    wash: Number(tid) >= 99000001 ? '' : washes.get(Number(tid))?.shift() || 'speed' }));
                const weapon = parsed?.foe_weapon ?? Number(existing.weapon_id ?? existing.weapon ?? 12);
                const base = parsed?.foe_base || Object.fromEntries(['speed','defense','dodge','authority'].map(k => [k, troop[k]]));
                if (Object.values(base).some(v => !Number.isFinite(v))) throw new Error(`Missing opponent base stats: ${uid}`);
                const updated = { ...existing, name: existing.name || `${sample?.leader_name || uid} (${uid})`,
                    weapon, weapon_id: weapon, runes: parsed?.foe_runes || existing.runes, stats_override: base, slots,
                    note: `${new Date().toISOString().slice(0,16)} live_sync: BP=${parsed?.foe_bp ?? troop.battle_point ?? '?'}, runes=${JSON.stringify(parsed?.foe_runes || existing.runes)}${args.battleProbe ? '' : ' (battle probe disabled; rune loadout retained)'}` };
                if (JSON.stringify(presets[key]) !== JSON.stringify(updated)) { presets[key] = updated; changed++; }
                console.log(`  [opp ${uid}] BP=${parsed?.foe_bp ?? troop.battle_point ?? '?'} W${weapon} base=${base.speed}/${base.defense}/${base.dodge}/${base.authority} runes=${JSON.stringify(updated.runes)}`);
            }
            if (changed) fs.writeFileSync(PRESETS_PATH, JSON.stringify(presets, null, 2), 'utf8');
            console.log(`[3/3] Synced ${changed}/${args.opps.length} opponents into presets.json.`);
        }
        console.log(`LIVE SYNC COMPLETE in ${((Date.now()-start)/1000).toFixed(2)}s (defUpdated=${defUpdated})`);
        return { defUpdated, bag };
    } finally { bridge.close(); }
}

if (isMain(import.meta.url)) main().catch(error => { console.error(error.message || error); process.exitCode = 1; });
