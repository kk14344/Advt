#!/usr/bin/env node
/** Lossless Creator rune switching. Only the active page changes; no draw/compose/upgrade. */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const isMain = url => !!process.argv[1] && url === pathToFileURL(path.resolve(process.argv[1])).href;
const CDP_URL = 'http://127.0.0.1:19341/json/list';
const RUNE_ALIASES = {
    '59':59, '防衰':59, '防御衰弱':59, '防御衰减':59,
    '60':60, '闪衰':60, '闪避衰弱':60, '闪避衰减':60,
    '61':61, '先衰':61, '先攻衰弱':61, '先攻衰减':61,
    '62':62, '王成':62, '王者':62, '王者成长':62,
    '63':63, '王衰':63, '王者衰弱':63, '王者衰减':63,
    '64':64, '先王':64, '先攻王者':64,
    '65':65, '闪王成':65, '闪王成长':65,
    '66':66, '防王':66, '防御王者':66,
    '67':67, '防王衰':67, '防王衰弱':67, '防御王者衰弱':67,
    '68':68, '先王衰':68, '先王衰弱':68,
    '69':69, '闪王':69, '闪王衰':69, '闪王衰弱':69, '闪王衰减':69,
    '75':75, '先防':75, '先攻防御':75,
};
export function parseRuneSpec(spec) {
    const out = [];
    const text = String(spec || '').trim().replace(/[×*]/g, 'x');
    for (const part of text.split(/[+,，]+/).map(s => s.trim()).filter(Boolean)) {
        const match = part.match(/^(\d+)\s*x\s*(.+)$/i) || part.match(/^(.+?)\s*x\s*(\d+)$/i);
        let key = part, count = 1;
        if (match) {
            const firstCount = /^\d+$/.test(match[1]) && Number(match[1]) <= 5;
            count = Number(firstCount ? match[1] : match[2]);
            key = (firstCount ? match[2] : match[1]).trim();
        }
        const tid = RUNE_ALIASES[key] || Number(key);
        if (!Number.isSafeInteger(tid) || tid <= 0) throw new Error(`Unknown rune alias: ${key}`);
        if (!Number.isSafeInteger(count) || count < 1 || count > 5 || out.length + count > 5)
            throw new Error('Rune specification must contain exactly five slots');
        for (let i = 0; i < count; i++) out.push(tid);
    }
    return out;
}
export function validateFid(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error('Formation must be F1..F5 (default F5)');
    return n;
}

export function assertSnapshotComplete(snapshot, label = 'Creator snapshot') {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error(`${label} is missing or invalid`);
    if (snapshot.ok === false) throw new Error(`${label}: ${snapshot.err || 'backend rejected snapshot'}`);
    if (snapshot.incomplete !== undefined && (!Array.isArray(snapshot.incomplete) || snapshot.incomplete.length))
        throw new Error(`${label} is incomplete: ${Array.isArray(snapshot.incomplete) ? snapshot.incomplete.join('; ') : 'invalid incomplete marker'}`);
    return snapshot;
}

/** Shared transport for the four CLI tools. No game RPC is retried after a timeout. */
export async function openCreatorBridge() {
    const response = await fetch(process.env.PVP_CDP_URL || CDP_URL, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`CDP discovery failed: HTTP ${response.status}`);
    const pages = await response.json();
    const page = Array.isArray(pages) && pages.find(p => p.type === 'page' &&
        typeof p.url === 'string' && p.url.startsWith('https://47.101.70.170/'));
    if (!page?.webSocketDebuggerUrl) throw new Error('Game page not found on CDP 127.0.0.1:19341; open the test-server helper first');
    const ws = new WebSocket(page.webSocketDebuggerUrl), pending = new Map();
    let sequence = 0;
    const rejectPending = message => {
        for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(message)); }
        pending.clear();
    };
    ws.addEventListener('message', event => {
        let message;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        const item = pending.get(message.id);
        if (!item) return;
        pending.delete(message.id); clearTimeout(item.timer);
        if (message.error || message.result?.exceptionDetails)
            item.reject(new Error(JSON.stringify(message.error || message.result.exceptionDetails)));
        else item.resolve(message.result?.result?.value);
    });
    ws.addEventListener('close', () => rejectPending('CDP connection closed; no operation was retried'));
    ws.addEventListener('error', () => rejectPending('CDP transport failed; no operation was retried'));
    const close = () => { rejectPending('CDP client closed'); ws.close(); };
    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('CDP connection timed out')), 5000);
            ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
            ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connection failed')); }, { once: true });
        });
        const evaluate = expression => new Promise((resolve, reject) => {
            const id = ++sequence;
            const timer = setTimeout(() => {
                pending.delete(id); reject(new Error('CDP evaluation timed out; the game operation was not retried'));
            }, 20000);
            pending.set(id, { resolve, reject, timer });
            try { ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
                expression, returnByValue: true, awaitPromise: true,
            } })); } catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
        const timeout = Number(process.env.PVP_READY_TIMEOUT_MS || 60000);
        const deadline = Date.now() + (Number.isFinite(timeout) && timeout >= 0 ? timeout : 60000);
        while (true) {
            const state = await evaluate(`(() => { const a = window.__MWA_APP; return a ? { ready: typeof a.ready === 'function' && a.ready(), backend: a.backend, commands: typeof a.runCmd === 'function' } : null; })()`);
            if (state && state.backend !== 'creator-3.8.8') throw new Error('This tool requires the Creator 3.8.8 test-server helper; the Lua bridge is not supported');
            if (state?.ready && state.commands) {
                const login = await evaluate(`window.__MWA_APP.runCmd('login_state', {})`);
                if (login?.scene === 'world' && login.user_login === true) break;
            }
            if (Date.now() >= deadline) throw new Error('Creator helper is not ready or logged into the game world; reconnect and wait for the world to load');
            await sleep(200);
        }
        return { evaluate, close, run: async (operation, payload = {}) => {
            const result = await evaluate(`window.__MWA_APP.runCmd(${JSON.stringify(operation)}, ${JSON.stringify(payload)})`);
            if (result == null) throw new Error(`Creator command returned no result: ${operation}`);
            return result;
        } };
    } catch (error) { close(); throw error; }
}

export async function runCreatorJob(bridge, prefix, payload, options = {}) {
    const stop = options.stop || `${prefix}_cleanup`;
    const capabilities = await bridge.run('pvp_snapshot', {});
    if (capabilities.capabilities?.job_request_id !== true)
        throw new Error('Creator bridge does not support request_id-bound jobs; no operation was started');
    const requestId = randomUUID();
    const request = { ...payload, request_id: requestId };
    let shouldStop = false, acknowledged = false, uncertainError;
    try {
        // A lost CDP acknowledgement does not prove the backend rejected the start.
        shouldStop = true;
        const accepted = await bridge.run(`${prefix}_start`, request);
        if (accepted?.ok === false) {
            shouldStop = false; // An explicit rejection must not cancel another caller's active job.
            throw new Error(accepted.err || `${prefix} did not start`);
        }
        if (accepted?.ok !== true) throw new Error(`${prefix} returned no valid start acknowledgement`);
        if (accepted.request_id !== requestId) throw new Error(`${prefix} start acknowledgement has a different request_id`);
        acknowledged = true;
        const deadline = Date.now() + (options.timeoutMs || 960000);
        while (Date.now() < deadline) {
            const status = await bridge.run(`${prefix}_status`, { request_id: requestId });
            if (!status || typeof status.done !== 'boolean') throw new Error(`${prefix} returned an invalid status`);
            if (status.request_id !== requestId || status.matched === false)
                throw new Error(`${prefix} status request_id mismatch; another caller's job was not observed`);
            if (status.in_flight !== 0 && status.in_flight !== 1)
                throw new Error('SAFETY VIOLATION: status in_flight must be the integer 0 or 1');
            if (options.onStatus) options.onStatus(status);
            if (status.done) {
                if (!status.ok) throw new Error(status.err || `${prefix} failed`);
                return status;
            }
            await sleep(options.pollMs || 100);
        }
        throw new Error(`${prefix} timed out; stop requested without resending any game RPC`);
    } catch (error) {
        if (shouldStop && !acknowledged) {
            uncertainError = new Error(`${prefix} start outcome is uncertain: ${error.message || error}; do not restart automatically`);
            uncertainError.code = 'PVP_START_UNCERTAIN';
            throw uncertainError;
        }
        throw error;
    } finally {
        // A stop only cancels future steps; the backend retains ownership until the current reply settles.
        if (shouldStop) {
            try {
                const stopped = await bridge.run(stop, { request_id: requestId });
                if (uncertainError) uncertainError.message += stopped?.request_id === requestId && stopped.matched !== false
                    ? '; one cleanup/stop request was sent for this request_id, but completed side effects remain unknown'
                    : '; the single cleanup/stop attempt did not match this request_id; no other job was cancelled and the original outcome remains unknown';
            } catch (error) {
                if (uncertainError) uncertainError.message += `; the single cleanup/stop attempt also failed: ${error.message || error}`;
            }
        }
    }
}

export function equippedRunes(snapshot) {
    const source = snapshot?.bag?.equipped || snapshot?.eq_runes || snapshot?.runes || [];
    return Object.values(source).map((r, i) => ({ pos: i + 1,
        tid: Number(Array.isArray(r) ? r[0] : r.tid ?? r.template_id ?? r.id),
        lv: Number(Array.isArray(r) ? r[1] : r.lv ?? r.level),
        ...(r.name ? { name: r.name } : {}),
    }));
}

export function validateRuneLoadout(runes, targets, minLevel = 20) {
    if (!Array.isArray(targets) || targets.length !== 5 || targets.some(tid => !Number.isSafeInteger(tid) || tid <= 0) ||
        !Array.isArray(runes) || runes.length !== 5 || runes.some((r, i) =>
            !r || !Number.isSafeInteger(r.tid) || r.tid !== targets[i] ||
            !Number.isSafeInteger(r.lv) || r.lv < minLevel))
        throw new Error('Five-rune verification failed: expected five matching templates with valid integer levels');
    return runes;
}

export async function setRunesLive(spec) {
    const target = Array.isArray(spec) ? spec.map(Number) : parseRuneSpec(spec);
    if (target.length !== 5 || target.some(n => !Number.isSafeInteger(n) || n <= 0))
        throw new Error(`Need exactly 5 valid runes: ${JSON.stringify(target)}`);
    const start = Date.now(), bridge = await openCreatorBridge();
    try {
        const status = await runCreatorJob(bridge, 'pvp_runes', {
            runes: target, is_selected_auto_compose: false, allow_draw: false, allow_upgrade: false,
        }, { timeoutMs: 120000, pollMs: 40 });
        const snapshot = await bridge.run('pvp_snapshot', { include_bag: true });
        assertSnapshotComplete(snapshot, 'Final rune snapshot');
        const eq = equippedRunes(snapshot);
        validateRuneLoadout(eq, target);
        const sec = Number(((Date.now() - start) / 1000).toFixed(2));
        for (const line of Object.values(status.logs || {})) console.log('  ' + line);
        const metrics = status.result || {};
        console.log(`RUNES UPDATED in ${sec}s (exchanges=${metrics.exchanges ?? '?'}, equips=${metrics.equips ?? '?'}): [${eq.map(r => `${r.name || r.tid}(${r.tid})@Lv${r.lv}`).join(', ')}]`);
        return { sec, eq };
    } finally { bridge.close(); }
}

if (isMain(import.meta.url)) {
    const spec = process.argv.slice(2).join(' ');
    if (!spec) { console.error('Usage: node set_runes.mjs <5x防衰 | 3x王衰+2x闪王 | 59,59,59,59,59>'); process.exitCode = 2; }
    else setRunesLive(spec).catch(error => { console.error(error.message || error); process.exitCode = 1; });
}
