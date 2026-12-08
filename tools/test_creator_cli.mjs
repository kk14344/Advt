#!/usr/bin/env node
/** Offline CLI contract regression. The subprocess preload replaces all HTTP/CDP access. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url), ROOT = path.resolve(path.dirname(SELF), '..');
const SLOTS = Array.from({length:30}, (_,i) => ({id:i ? 1000+i : 99000001, name:`M${i}`, wash:i ? 'speed' : ''}));
const RUNES = [[59,20],[60,20],[61,20],[62,20],[63,20]];
const BASE = {speed:10,defense:20,dodge:30,authority:40,max_bp:1000};

function installFakeCdp() {
    const scenario = process.env.PVP_CLI_SCENARIO || 'normal';
    let active = null, targetFid = 5, targetSlots = SLOTS, runeIds = RUNES.map(r => r[0]), mutation = false, battlesCompleted = 0;
    const append = value => fs.appendFileSync(process.env.PVP_CLI_TRACE, JSON.stringify(value)+'\n');
    if (scenario.startsWith('transport_ack_')) {
        const originalTimer = globalThis.setTimeout;
        globalThis.setTimeout = (fn, ms, ...args) => originalTimer(fn, ms === 20000 ? 50 : ms, ...args);
    }
    const sample = uid => {
        const value = ['v2','v2_no_weapon','v2_missing_runes'].includes(scenario) ? {
        result:'success', user_id:uid, is_winner:true, leader_name:'Friend', template_id_list:SLOTS.map(s=>s.id),
        battle_version:2, battle_report:{version:2, initial:[{four:[1,2,3,4],originalFour:[10,20,30,40]},
            {four:[5,6,7,8],originalFour:[50,60,70,80]}], presentation:{version:1,teams:[
            {weapon:12,runes:RUNES.map(([template,level])=>({template,level})),originalFour:[10,20,30,40]},
            {weapon:9,runes:RUNES.map(([template,level])=>({template,level})),originalFour:[50,60,70,80]}]}}
    } : { result:'success',user_id:uid,is_winner:true,leader_name:'Friend',template_id_list:SLOTS.map(s=>s.id),
        battle_property:'1000:2000#1000:2000#0:0#1:2:3:4;5:6:7:8;10:20:30:40;50:60:70:80;|59,20|59,20,60,20,61,20,62,20,63,20&12&3&9&7$0$0~0~0' };
        if (scenario === 'v2_no_weapon') delete value.battle_report.presentation.teams[1].weapon;
        if (scenario === 'sample_wrong_uid') value.user_id='DifferentValidUid';
        if (scenario === 'sample_missing_winner') delete value.is_winner;
        if (scenario === 'v2_missing_runes') value.battle_report.presentation.teams[1].runes.pop();
        if (scenario === 'sample_missing_runes') {
            const parts=value.battle_property.split('|'); parts[2]=parts[2].replace(/^[^&]*/,'59,20'); value.battle_property=parts.join('|');
        }
        if (scenario === 'opponent_bad_template') value.template_id_list[3]=null;
        if (scenario === 'opponent_bad_template_text') value.template_id_list[3]='not-a-number';
        if (scenario === 'opponent_two_leaders') value.template_id_list[3]=99000002;
        return value;
    };
    const snapshot = payload => {
        const protectedFormations = Object.fromEntries([1,2,3,4,5,10,11,12,31,32].map(fid => {
            const slots = fid === targetFid && mutation ? targetSlots : [{id:fid,wash:'speed'}];
            const order=slots.map((_,i)=>fid*100+i+1);
            return [`f${fid}`,{weapon:fid === targetFid && mutation ? 12 : 1,order,
                rows:slots.map((s,i)=>[order[i],s.id,0,30,5,30,true,15,2,35,1,5,null,null])}];
        }));
        if (scenario === 'missing_mine_protection') {delete protectedFormations.f10;delete protectedFormations.f11;delete protectedFormations.f12;}
        if (scenario === 'empty_protection') for(const key of Object.keys(protectedFormations)) protectedFormations[key]={};
        const equipped = runeIds.map(tid=>({tid,lv:20}));
        if (scenario === 'missing_rune_level') delete equipped[0].lv;
        if (scenario === 'fractional_rune_level') equipped[0].lv = 20.5;
        if (scenario === 'missing_rune_tid') delete equipped[0].tid;
        if (scenario === 'missing_rune_count') equipped.pop();
        if (scenario === 'empty_bag_equipped') equipped.length=0;
        const counts={90:5};for(const tid of runeIds) counts[tid]=(counts[tid]||0)+1;
        const value = {name:'snapshot',cur_fid:targetFid,weapon:12,weapon_id:12,slots:targetSlots,runes:runeIds.map(id=>[id,20]),stats_override:BASE,
            capabilities:{deploy_dry_run:scenario !== 'unsupported',deploy_reuse_options:scenario !== 'unsupported',job_request_id:scenario !== 'no_job_identity'},
            ...(scenario === 'missing_protection' ? {} : {protected_formations:protectedFormations}),
            bag:{cur_fid:targetFid,cur_stats:BASE,bag_used:10,bag_cap:100,lv20_total:10,counts,
                equipped}};
        if (scenario === 'missing_bag_counts') value.bag.counts={};
        if (scenario === 'excess_bag_equipped') value.bag.counts={90:9,59:1};
        if (scenario === 'array_bag_counts') value.bag.counts=[];
        if (scenario === 'invalid_lv20_total') value.bag.lv20_total=0;
        if (scenario === 'initial_snapshot_incomplete' && payload.include_bag) value.incomplete=['fixture connection not synchronized'];
        if (scenario === 'deployment_final_incomplete' && mutation && payload.include_bag) value.incomplete=['fixture final definition revision changed'];
        if (battlesCompleted && payload.include_bag) {
            if (scenario === 'final_snapshot_error') return {ok:false,err:'fixture rejected final snapshot'};
            if (scenario === 'final_snapshot_incomplete') value.incomplete=['fixture connection lost'];
            if (scenario === 'final_snapshot_no_stats') {delete value.stats_override;delete value.bag.cur_stats;}
            if (scenario === 'final_snapshot_no_runes') {value.runes=[];value.bag.equipped=[];}
        }
        return value;
    };
    const runCmd = (op, payload = {}) => {
        append({op,payload});
        if (op === 'login_state') return {scene:scenario === 'signed_out' ? 'login' : 'world',user_login:scenario !== 'signed_out'};
        if (op === 'pvp_snapshot') return snapshot(payload);
        if (op === 'pvp_friends') return {troop:{result:'success',user_id:payload.user_id,
            template_id_list:sample(payload.user_id).template_id_list,battle_point:2000,speed:50,defense:60,dodge:70,authority:80}};
        if (op.endsWith('_start')) {
            assert.equal(active, null, 'Another backend operation is still unresolved');
            if (scenario === 'start_error') return {ok:false,err:'simulated start rejection'};
            active = {prefix:op.slice(0,-6),payload,polls:0};
            if (active.prefix === 'pvp_battle') assert.equal(payload.in_flight,1);
            if (active.prefix === 'pvp_runes') {
                assert.equal(payload.allow_draw,false); assert.equal(payload.allow_upgrade,false);
                assert.equal(payload.is_selected_auto_compose,false);
            }
            assert.equal(typeof payload.request_id,'string');
            if (scenario === 'start_ack_replaced') {
                active={prefix:op.slice(0,-6),payload:{request_id:'other-callers-new-job'},polls:0};
                append({other_job_started:true});
            }
            if (['start_ack_lost','start_ack_replaced'].includes(scenario)) throw new Error('CDP start acknowledgement lost after backend acceptance');
            return {ok:true,done:false,request_id:payload.request_id};
        }
        if (op.endsWith('_status')) {
            assert.equal(op,`${active?.prefix}_status`);
            assert.equal(payload.request_id,active.payload.request_id);
            if (scenario === 'bad_inflight') return {done:false,ok:false,in_flight:2,request_id:payload.request_id};
            if (scenario.startsWith('inflight_')) {
                const values={inflight_missing:undefined,inflight_nan:NaN,inflight_negative:-1,inflight_fractional:0.5,inflight_string:'1'};
                return {done:false,ok:false,in_flight:values[scenario],request_id:payload.request_id};
            }
            if (!active.polls++) return {done:false,ok:false,in_flight:1,logs:['working'],wins:0,losses:0,request_id:payload.request_id};
            const {prefix,payload:jobPayload} = active;
            if (scenario === 'job_error') {active=null; return {done:true,ok:false,err:'simulated operation failure',wins:0,losses:0,in_flight:0,request_id:jobPayload.request_id};}
            let result = {};
            if (prefix === 'pvp_deploy') {
                if (!jobPayload.dry_run || scenario === 'mutating_dryrun') {
                    targetFid=jobPayload.fid;targetSlots=jobPayload.slots;mutation=true;append({mutation:prefix});
                }
                result = {base_stats:BASE,bp:1000,stats:{reused_tier1:30,reused_tier2:0,recruited_tier3:0},
                    plan:jobPayload.slots.map((s,i)=>({pos:i+1,tier:1,tid:s.id,inst:i+1,name:s.name,wash:s.wash}))};
            } else if (prefix === 'pvp_runes') {
                runeIds = scenario === 'bad_runes' ? [59,59,59,59,59] : jobPayload.runes;
                result={exchanges:2,equips:3};append({mutation:prefix});
            } else if (prefix === 'pvp_battle') {
                targetFid = jobPayload.fid || targetFid;
                result={wins:jobPayload.count,losses:0,sample:sample(jobPayload.user_id)};
                if (scenario === 'missing_sample') delete result.sample;
                battlesCompleted++;
            } else throw new Error(`Unexpected job ${prefix}`);
            active=null;
            return {done:true,ok:true,in_flight:0,logs:['working','done'],wins:scenario==='invalid_counters'?'3':result.wins||0,losses:result.losses||0,result,request_id:jobPayload.request_id};
        }
        if (op.endsWith('_cleanup') || op === 'pvp_battle_stop') {
            if (active && active.payload.request_id !== payload.request_id) {
                append({other_job_untouched:true});
                return {ok:false,matched:false,err:'request_id mismatch',request_id:payload.request_id};
            }
            active=null; return {done:true,ok:true,matched:true,request_id:payload.request_id};
        }
        throw new Error(`Unexpected Creator operation ${op}`);
    };
    const context = vm.createContext({window:{__MWA_APP:{ready:()=>scenario !== 'not_ready',
        backend:scenario === 'legacy' ? 'lua' : 'creator-3.8.8',runCmd}},
        fetch:async url => {
            assert.equal(url,'https://47.101.70.170/game/mercenary-definitions');
            return {ok:true,text:async()=>JSON.stringify({revision:scenario==='missing_revision'?undefined:scenario==='empty_revision'?' ':'fake-v1',tables:{mercenary:SLOTS.map(s=>({ID:s.id,name:s.name}))}})};
        }});
    globalThis.fetch = async url => {
        assert.equal(url,process.env.PVP_CDP_URL);
        append({discovery:url});
        return {ok:true,json:async()=>[{type:'page',url:'https://47.101.70.170/',webSocketDebuggerUrl:'ws://fake/creator'}]};
    };
    globalThis.WebSocket = class extends EventTarget {
        constructor(url) {super();assert.equal(url,'ws://fake/creator');queueMicrotask(()=>this.dispatchEvent(new Event('open')));}
        send(text) {
            const request=JSON.parse(text);
            assert.equal(request.method,'Runtime.evaluate');
            assert.equal(request.params.awaitPromise,true);
            assert.equal(request.params.expression.includes('runLua'),false,'Creator must never execute Lua');
            Promise.resolve().then(()=>vm.runInContext(request.params.expression,context)).then(value=>{
                if (scenario.startsWith('transport_ack_') && /runCmd\("pvp_runes_start"/.test(request.params.expression)) {
                    assert.equal(active?.payload.request_id,value.request_id);
                    append({dropped_ack:request.id,request_id:value.request_id,backend_accepted:true});
                    if (scenario === 'transport_ack_replaced') {
                        active={prefix:'pvp_runes',payload:{request_id:'other-callers-new-job'},polls:0};
                        append({other_job_started:true});
                    }
                    return; // Intentionally no CDP message, error, close, or exception response.
                }
                const event=new Event('message');event.data=JSON.stringify({id:request.id,result:{result:{value}}});this.dispatchEvent(event);
            },error=>{
                const event=new Event('message');event.data=JSON.stringify({id:request.id,result:{exceptionDetails:{text:error.message}}});this.dispatchEvent(event);
            });
        }
        close() {this.dispatchEvent(new Event('close'));}
    };
    // Full-auto CLI tests isolate the simulator lookup too; no native child is launched.
    childProcess.spawn = command => {
        assert.equal(command,'python'); append({simulator_lookup:true});
        const child = new EventEmitter();
        child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.stdin.on('finish',()=>setImmediate(()=>{
            child.stdout.end(JSON.stringify({base:BASE,after:BASE,bp:1000}));
            child.stderr.end(); child.emit('close',0);
        }));
        return child;
    };
    syncBuiltinESMExports();
}

async function test() {
    const {parseRuneSpec,runCreatorJob} = await import('../pvp-simulator/set_runes.mjs');
    const {parseArgs:deployArgs} = await import('../pvp-simulator/deploy_formation.mjs');
    const {parseArgs:battleArgs,parseBattleOpponent} = await import('../pvp-simulator/live_battle.mjs');
    const tempRoot = process.env.PVP_CLI_TEST_DIR || os.tmpdir();
    fs.mkdirSync(tempRoot,{recursive:true});
    const workspace = fs.mkdtempSync(path.join(tempRoot,'creator-cli-'));
    let passed = 0;
    const check = (name, fn) => {fn();passed++;console.log(`PASS ${name}`);};
    const run = (name, script, args, scenario='normal', code=0) => {
        const dir=path.join(workspace,name);fs.mkdirSync(dir,{recursive:true});
        const presets=path.join(dir,'presets.json'),bag=path.join(dir,'bag.json'),trace=path.join(dir,'trace.jsonl');
        fs.writeFileSync(presets,JSON.stringify({fixture:{name:'Fixture',weapon_id:12,runes:RUNES,slots:SLOTS},
            friend_A:{name:'Existing',weapon:12,runes:Array(5).fill([66,20]),slots:SLOTS}}));
        fs.writeFileSync(trace,'');
        const output=spawnSync(process.execPath,['--import',import.meta.url,path.join(ROOT,'pvp-simulator',script),...args],{
            cwd:ROOT,encoding:'utf8',timeout:15000,env:{...process.env,PVP_CLI_FAKE_CHILD:'1',PVP_CLI_SCENARIO:scenario,
                PVP_CLI_TRACE:trace,PVP_CDP_URL:'http://127.0.0.1:19347/json/list',PVP_READY_TIMEOUT_MS:'0',
                PVP_PRESETS_PATH:presets,PVP_BAG_PATH:bag,PVP_DATA_DIR:path.join(dir,'data')}});
        assert.equal(output.error,undefined,output.error?.message);
        assert.equal(output.status,code,`${name}\n${output.stdout}\n${output.stderr}`);
        const calls=fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
        return {output,calls,presets,bag,dir};
    };
    check('rune aliases and explicit quantity validation',()=>{
        assert.deepEqual(parseRuneSpec('3×王衰+2x闪王'),[63,63,63,69,69]);
        assert.deepEqual(parseRuneSpec('59,60,61,62,63'),[59,60,61,62,63]);
        assert.throws(()=>parseRuneSpec('100000000x59'));
    });
    check('all deployment flags preserved',()=>{
        const args=deployArgs(['fixture','--fid','3','--full-auto','--no-runes','--strict-reuse','--dry-run','--keep-open']);
        assert.deepEqual(args,{preset:'fixture',fid:3,fullAuto:true,setupRunes:false,reuse:true,reuseIdle:false,dryRun:true,keepOpen:true});
        assert.equal(deployArgs(['fixture','--no-reuse']).reuse,false);
        assert.throws(()=>deployArgs(['fixture','--fid','0']));
    });
    check('battle counts and legacy weapon/star offsets',()=>{
        assert.equal(battleArgs(['--opps','A']).opps[0].n,100);
        assert.equal(battleArgs(['--opps','A,B']).opps[0].n,80);
        assert.throws(()=>battleArgs(['--opps','A:0']));
        const sample={battle_property:'100:200#0:0#0:0#1:2:3:4;5:6:7:8;1:2:3:4;5:6:7:8;|59,20|60,20&12&3&9&7$0'};
        assert.equal(parseBattleOpponent(sample).foe_weapon,9);
        assert.equal(parseBattleOpponent({...sample,battle_version:1}).foe_weapon,9);
        assert.throws(()=>parseBattleOpponent({...sample,battle_version:2,battle_report:{}}));
    });
    check('rune CLI writes only safe Creator payload and retains return format',()=>{
        const r=run('runes','set_runes.mjs',['3x王衰+2x闪王']);
        assert.match(r.output.stdout,/RUNES UPDATED/);
        assert.deepEqual(r.calls.find(c=>c.op==='pvp_runes_start').payload.runes,[63,63,63,69,69]);
        assert.equal(r.calls.filter(c=>c.op==='pvp_runes_start').length,1);
        assert.ok(r.calls.some(c=>c.op==='pvp_runes_cleanup'));
    });
    check('bad final rune state is rejected',()=>run('bad-runes','set_runes.mjs',['3x王衰+2x闪王'],'bad_runes',1));
    check('missing, fractional and incomplete rune rows fail both rune and deploy CLIs',()=>{
        for (const scenario of ['missing_rune_level','fractional_rune_level','missing_rune_tid','missing_rune_count']) {
            for (const [script,args] of [['set_runes.mjs',['59,60,61,62,63']],['deploy_formation.mjs',['fixture','--full-auto']]]) {
                const r=run(`${script}-${scenario}`,script,args,scenario,1);
                assert.match(r.output.stderr,/Five-rune verification failed/);
                assert.doesNotMatch(r.output.stdout,/DEPLOYMENT COMPLETE|RUNES UPDATED/);
            }
        }
    });
    check('lost start acknowledgement requests exactly one cleanup and reports uncertainty',()=>{
        const r=run('start-ack-lost','set_runes.mjs',['5x59'],'start_ack_lost',1);
        assert.equal(r.calls.filter(c=>c.op==='pvp_runes_start').length,1);
        assert.equal(r.calls.filter(c=>c.op==='pvp_runes_cleanup').length,1);
        assert.equal(r.calls.some(c=>c.op==='pvp_runes_status'),false);
        assert.match(r.output.stderr,/outcome is uncertain/);
        assert.match(r.output.stderr,/one cleanup\/stop request was sent/);
        const start=r.calls.find(c=>c.op==='pvp_runes_start'), stop=r.calls.find(c=>c.op==='pvp_runes_cleanup');
        assert.equal(start.payload.request_id,stop.payload.request_id);
    });
    check('lost ACK cleanup never cancels another callers newer job',()=>{
        const r=run('start-ack-replaced','set_runes.mjs',['5x59'],'start_ack_replaced',1);
        assert.equal(r.calls.filter(c=>c.op==='pvp_runes_start').length,1);
        assert.equal(r.calls.filter(c=>c.op==='pvp_runes_cleanup').length,1);
        assert.ok(r.calls.some(c=>c.other_job_untouched));
        assert.match(r.output.stderr,/no other job was cancelled/);
    });
    check('actual dropped CDP ACK times out, cleans only its own ID, and never retries',()=>{
        for(const scenario of ['transport_ack_lost','transport_ack_replaced']) {
            const r=run(scenario,'set_runes.mjs',['5x59'],scenario,1);
            const start=r.calls.filter(c=>c.op==='pvp_runes_start'),stop=r.calls.filter(c=>c.op==='pvp_runes_cleanup');
            assert.equal(start.length,1);assert.equal(stop.length,1);assert.equal(start[0].payload.request_id,stop[0].payload.request_id);
            assert.ok(r.calls.some(c=>c.dropped_ack && c.backend_accepted));
            assert.match(r.output.stderr,/CDP evaluation timed out/);assert.match(r.output.stderr,/outcome is uncertain/);
            if(scenario==='transport_ack_replaced') assert.ok(r.calls.some(c=>c.other_job_untouched));
        }
    });
    check('unversioned job identity support is rejected before start',()=>{
        const r=run('no-job-identity','set_runes.mjs',['5x59'],'no_job_identity',1);
        assert.equal(r.calls.some(c=>c.op?.endsWith('_start')),false);
        assert.match(r.output.stderr,/request_id-bound jobs/);
    });
    check('deployment targets explicit F3 and verifies protection',()=>{
        const r=run('deploy','deploy_formation.mjs',['fixture','--fid','3','--no-runes','--keep-open']);
        assert.match(r.output.stdout,/Protected formations unchanged: YES/);
        assert.equal(r.calls.find(c=>c.op==='pvp_deploy_start').payload.fid,3);
    });
    check('dry-run maps flags and performs no mutations',()=>{
        const r=run('dryrun','deploy_formation.mjs',['fixture','--fid','3','--dry-run','--no-reuse','--keep-open']);
        assert.match(r.output.stdout,/DRY-RUN PLAN/);assert.equal(r.calls.some(c=>c.mutation),false);
        const payload=r.calls.find(c=>c.op==='pvp_deploy_start').payload;
        assert.equal(payload.dry_run,true);assert.equal(payload.reuse,false);assert.equal(payload.reuse_idle,false);
    });
    check('unsupported dry-run and reuse fail before start',()=>{
        for (const option of ['--dry-run','--strict-reuse']) {
            const r=run(`unsupported-${option}`,'deploy_formation.mjs',['fixture',option],'unsupported',1);
            assert.equal(r.calls.some(c=>c.op?.endsWith('_start')),false);
        }
    });
    check('missing protection and mutating dry-run are rejected',()=>{
        const absent=run('missing-protection','deploy_formation.mjs',['fixture'],'missing_protection',1);
        assert.equal(absent.calls.some(c=>c.op?.endsWith('_start')),false);
        run('mutating-dryrun','deploy_formation.mjs',['fixture','--dry-run'],'mutating_dryrun',1);
    });
    check('mine formation fingerprints and full fingerprint schemas are mandatory before deploying',()=>{
        for(const scenario of ['missing_mine_protection','empty_protection']) {
            const r=run(scenario,'deploy_formation.mjs',['fixture'],scenario,1);
            assert.equal(r.calls.some(c=>c.op?.endsWith('_start')),false);
        }
    });
    check('battle CLI JSON remains compatible and serialized',()=>{
        const out=path.join(workspace,'battle-report.json');
        const r=run('battle','live_battle.mjs',['--fid','5','--opps','A:3,B:2','--sim','A:90,B:80','--target','70','--out',out]);
        const report=JSON.parse(fs.readFileSync(out,'utf8'));
        assert.equal(report.in_flight,1);assert.equal(report.all_pass,true);assert.equal(report.results.length,2);
        assert.equal(report.results[0].n,3);assert.equal(report.results[0].sim_pct,90);
        assert.equal(report.results[0].opp_base,'50/60/70/80');assert.equal(report.formation_state.runes.length,5);
        assert.equal(r.calls.filter(c=>c.op==='pvp_battle_start').length,2);
    });
    check('failed or unsafe battle stops before next opponent',()=>{
        for (const scenario of ['job_error','bad_inflight']) {
            const r=run(scenario,'live_battle.mjs',['--opps','A:2,B:2'],scenario,1);
            assert.equal(r.calls.filter(c=>c.op==='pvp_battle_start').length,1);
            assert.ok(r.calls.some(c=>c.op==='pvp_battle_stop'));
        }
    });
    check('noninteger, missing, negative and string in_flight values are rejected',()=>{
        for(const scenario of ['inflight_missing','inflight_nan','inflight_negative','inflight_fractional','inflight_string']) {
            const r=run(scenario,'set_runes.mjs',['5x59'],scenario,1);
            assert.match(r.output.stderr,/in_flight must be the integer 0 or 1/);
            assert.equal(r.calls.filter(c=>c.op==='pvp_runes_start').length,1);
            assert.equal(r.calls.filter(c=>c.op==='pvp_runes_cleanup').length,1);
        }
    });
    check('missing battle sample never yields PASS even with complete winning counters',()=>{
        const out=path.join(workspace,'missing-sample-report.json');
        const r=run('missing-sample','live_battle.mjs',['--opps','A:3,B:3','--out',out],'missing_sample',1);
        const report=JSON.parse(fs.readFileSync(out,'utf8'));
        assert.equal(report.results[0].wins,3);assert.equal(report.results[0].pass,false);assert.equal(report.all_pass,false);
        assert.match(report.results[0].err,/Missing validated battle sample/);
        assert.equal(r.calls.filter(c=>c.op==='pvp_battle_start').length,1);
    });
    check('wrong sample UID, missing winner and incomplete V1/V2 rune loadouts keep failure reports',()=>{
        for(const scenario of ['sample_wrong_uid','sample_missing_winner','sample_missing_runes','v2_missing_runes']) {
            const out=path.join(workspace,`${scenario}-report.json`);
            const r=run(scenario,'live_battle.mjs',['--opps','A:3,B:3','--out',out],scenario,1);
            const report=JSON.parse(fs.readFileSync(out,'utf8'));
            assert.equal(report.results[0].wins,3);assert.equal(report.results[0].pass,false);assert.equal(report.all_pass,false);
            assert.ok(report.error);assert.equal(r.calls.filter(c=>c.op==='pvp_battle_start').length,1);
            assert.doesNotMatch(r.output.stdout,/\bPASS\b/);
        }
    });
    check('invalid counters remain unknown and still produce a failed report',()=>{
        const out=path.join(workspace,'invalid-counters-report.json');
        run('invalid-counters','live_battle.mjs',['--opps','A:3','--out',out],'invalid_counters',1);
        const report=JSON.parse(fs.readFileSync(out,'utf8'));
        assert.equal(report.all_pass,false);assert.equal(report.results[0].pass,false);
        assert.match(report.error,/Invalid battle result counters/);
    });
    check('rejected, incomplete or malformed final snapshots preserve reports and invalidate all PASS claims',()=>{
        for(const scenario of ['final_snapshot_error','final_snapshot_incomplete','final_snapshot_no_stats','final_snapshot_no_runes']) {
            const out=path.join(workspace,`${scenario}-report.json`);
            const r=run(scenario,'live_battle.mjs',['--opps','A:3','--out',out],scenario,1);
            const report=JSON.parse(fs.readFileSync(out,'utf8'));
            assert.equal(report.results[0].wins,3);assert.equal(report.results[0].pass,false);assert.equal(report.all_pass,false);
            assert.equal(report.formation_state.complete,false);assert.ok(report.formation_state.error);assert.ok(report.error);
            assert.doesNotMatch(r.output.stdout,/\bPASS\b/);
        }
    });
    check('explicit incomplete snapshots block deployment and sync, including post-deploy verification',()=>{
        const dep=run('initial-incomplete-deploy','deploy_formation.mjs',['fixture'],'initial_snapshot_incomplete',1);
        assert.equal(dep.calls.some(c=>c.op?.endsWith('_start')),false);
        const sync=run('initial-incomplete-sync','live_sync.mjs',[],'initial_snapshot_incomplete',1);
        assert.equal(fs.existsSync(sync.bag),false);
        const final=run('final-incomplete-deploy','deploy_formation.mjs',['fixture'],'deployment_final_incomplete',1);
        assert.doesNotMatch(final.output.stdout,/DEPLOYMENT COMPLETE/);
    });
    check('live sync saves bag and V1/V2 opponent samples',()=>{
        for (const scenario of ['normal','v2']) {
            const r=run(`sync-${scenario}`,'live_sync.mjs',['--opps','A'],scenario);
            const presets=JSON.parse(fs.readFileSync(r.presets,'utf8')),bag=JSON.parse(fs.readFileSync(r.bag,'utf8'));
            assert.equal(bag.bag_used,10);assert.equal(presets.friend_A.weapon,9);assert.equal(presets.friend_A.weapon_id,9);
            assert.deepEqual(presets.friend_A.runes,RUNES);assert.equal(presets.friend_A.slots.length,30);
        }
    });
    check('sync rejects incomplete inventory instead of inventing Lv20 or empty stock',()=>{
        for(const scenario of ['missing_rune_level','missing_rune_tid','missing_bag_counts','excess_bag_equipped','array_bag_counts','invalid_lv20_total']) {
            const r=run(`sync-${scenario}`,'live_sync.mjs',[],scenario,1);
            assert.equal(fs.existsSync(r.bag),false);
        }
        const empty=run('sync-empty-equipped','live_sync.mjs',[],'empty_bag_equipped');
        assert.deepEqual(JSON.parse(fs.readFileSync(empty.bag,'utf8')).equipped,[]);
    });
    check('sync rejects bad template IDs and duplicate leaders without overwriting a preset',()=>{
        for(const scenario of ['opponent_bad_template','opponent_bad_template_text','opponent_two_leaders']) {
            const r=run(scenario,'live_sync.mjs',['--opps','A','--no-battle-probe'],scenario,1);
            assert.equal(JSON.parse(fs.readFileSync(r.presets,'utf8')).friend_A.weapon,12);
            assert.doesNotMatch(r.output.stdout,/Synced 1\/1 opponents/);
        }
    });
    check('definitions require a revision and first sync writes the actual file',()=>{
        for(const scenario of ['missing_revision','empty_revision']) {
            const r=run(scenario,'live_sync.mjs',[],scenario,1);
            assert.equal(fs.existsSync(path.join(r.dir,'data','current-mercenary-definitions.json')),false);
            assert.equal(fs.existsSync(r.bag),false);
        }
        const valid=run('first-definitions','live_sync.mjs',[]);
        assert.equal(JSON.parse(fs.readFileSync(path.join(valid.dir,'data','current-mercenary-definitions.json'),'utf8')).revision,'fake-v1');
    });
    check('no-battle-probe never sends a challenge and retains prior runes',()=>{
        const r=run('sync-no-battle','live_sync.mjs',['--opps','A','--no-battle-probe']);
        assert.equal(r.calls.some(c=>c.op==='pvp_battle_start'),false);
        assert.deepEqual(JSON.parse(fs.readFileSync(r.presets,'utf8')).friend_A.runes,Array(5).fill([66,20]));
    });
    check('V2 sample without weapon does not overwrite the previous friend snapshot',()=>{
        const r=run('v2-no-weapon','live_sync.mjs',['--opps','A'],'v2_no_weapon',1);
        const previous=JSON.parse(fs.readFileSync(r.presets,'utf8')).friend_A;
        assert.equal(previous.weapon,12);assert.equal(previous.weapon_id,undefined);
        assert.deepEqual(previous.runes,Array(5).fill([66,20]));
        assert.match(r.output.stderr,/Incomplete live opponent weapon/);
    });
    check('ready bridge on signed-out scene cannot start a job',()=>{
        const r=run('signed-out','set_runes.mjs',['5x59'],'signed_out',1);
        assert.ok(r.calls.some(c=>c.op==='login_state'));
        assert.equal(r.calls.some(c=>c.op?.endsWith('_start')),false);
        assert.match(r.output.stderr,/not ready or logged into/);
    });
    check('not-ready and legacy helpers fail clearly without mutations',()=>{
        for (const scenario of ['not_ready','legacy']) {
            const r=run(scenario,'set_runes.mjs',['5x59'],scenario,1);
            assert.match(r.output.stderr,scenario==='not_ready'?/not ready/:/Creator 3.8.8/);
            assert.equal(r.calls.some(c=>c.op?.endsWith('_start')),false);
        }
    });
    const operations=[];
    await assert.rejects(runCreatorJob({run:async (op,payload)=>{operations.push(op);return op==='pvp_snapshot'?{capabilities:{job_request_id:true}}:
        op.endsWith('_start')?{ok:true,request_id:payload.request_id}:{done:false,in_flight:1,request_id:payload.request_id};}},
        'pvp_battle',{}, {timeoutMs:10,pollMs:1,stop:'pvp_battle_stop'}),/timed out/);
    assert.equal(operations.filter(op=>op==='pvp_battle_start').length,1);
    assert.equal(operations.filter(op=>op==='pvp_battle_stop').length,1);
    passed++;console.log('PASS timeout requests stop without resending');
    console.log(`Creator CLI regression: ${passed} checks passed; offline artifacts: ${workspace}`);
}

if (process.env.PVP_CLI_FAKE_CHILD === '1') installFakeCdp();
else if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
    test().catch(error=>{console.error(error);process.exitCode=1;});
