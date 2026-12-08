using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;

namespace AandmAuto
{
    internal sealed partial class MainForm
    {
        private async Task RunCreatorBridgeSmokeAsync()
        {
            string error = null;
            int checks = 0;
            try
            {
                // InitializeWebViewAsync starts a navigation; allow its injection to settle before replacing the facade.
                await Task.Delay(1200);
                pollTimer.Stop();
                dailyTaskTimer.Stop();
                // The cached Creator GameSession has a player before authentication. Exercise
                // the actual embedded facade with that shape, without a VM or real network.
                await ExecuteScriptAsync(@"window.__AANDM=undefined;
                    window.__fixtureSession={state:{phase:'select-server'},auth:{openid:'fixture'},serverId:1,
                        serverChoices:[{id:1,name:'fixture'}],gateway:{isConnected:false},
                        player:{ownId:'FIXTURE',module:function(){return null;},resources:new Map()},
                        signIn:function(){throw new Error('unexpected sign in');},enter:function(){throw new Error('unexpected enter');}};
                    window.__MWA_CREATOR.getApp=function(){return {session:window.__fixtureSession};};
                    window.__MWA_CREATOR.tables={};
                    window.__creatorFacade=window.__MWA_APP;");
                var login = await InvokeCreatorDecodedAsync("login_state", null) as Dictionary<string, object>;
                if (login == null || GetString(login, "scene") != "login" || GetBool(login, "user_login") || GetInt(login, "server_id") != 1)
                    throw new Exception("Pre-login Creator session probe failed");
                checks++;
                if (await ReadScheduleAccountAsync() != "") throw new Exception("Unauthenticated account was accepted");
                checks++;
                await ExecuteScriptAsync("window.__fixtureSession.state.phase='ready';window.__fixtureSession.gateway.isConnected=true;");
                if (await ReadScheduleAccountAsync() != "FIXTURE") throw new Exception("Creator schedule account failed");
                checks++;
                await ExecuteScriptAsync("for(var i=0;i<120;i++)window.__MWA_CREATOR.audit('in','fixture',{},{});");
                if (await WriteAuditTailAsync(0, pageGeneration) != 120) throw new Exception("Audit tail lost records above the default page size");
                checks++;
                string captureDir = Path.Combine(DataRoot(), "creator-capture-fixture");
                Environment.SetEnvironmentVariable("AANDM_CAPTURE_DIR", captureDir);
                await ExecuteScriptAsync("window.__MWA_CREATOR.contractCaptures.push({generation:'creator-smoke',id:42});window.chrome.webview.postMessage({type:'contractStone',generation:'creator-smoke',id:42,amount:1});");
                for (int attempt = 0; attempt < 50 && !savedContractCaptures.Contains("creator-smoke:42"); attempt++) await Task.Delay(100);
                if (!savedContractCaptures.Contains("creator-smoke:42") || await ExecuteScriptAsync("window.__MWA_CREATOR.contractCaptures.length===0") != "true")
                    throw new Exception("Creator capture was not persisted and acknowledged");
                checks++;
                await ExecuteScriptAsync("window.__AANDM=undefined;window.__MWA_APP={ready:function(){return true;},runCmd:function(op,p){if(op==='fail')throw new Error('fixture failure');if(op==='scalar')return true;if(op==='text')return '文本';return {op:op,args:p};}};");
                if (await InvokeCreatorRawAsync("scalar", null) != "true") throw new Exception("Scalar transport failed");
                checks++;
                if (json.Deserialize<string>(await InvokeCreatorRawAsync("text", null)) != "文本") throw new Exception("String transport failed");
                checks++;
                var dto = await InvokeCreatorDecodedAsync("echo", new { text = "引号\"与换行\n", count = 7 }) as Dictionary<string, object>;
                var args = dto == null ? null : dto["args"] as Dictionary<string, object>;
                if (dto == null || GetString(dto, "op") != "echo" || args == null || GetInt(args, "count") != 7 || GetString(args, "text") != "引号\"与换行\n") throw new Exception("Structured argument transport failed");
                checks++;
                bool rejected = false;
                try { await InvokeCreatorDecodedAsync("fail", null); }
                catch (InvalidOperationException ex) { rejected = ex.Message.Contains("fixture failure"); }
                if (!rejected) throw new Exception("Decoded error was swallowed");
                checks++;
                await ExecuteScriptAsync("window.__MWA_APP.ready=function(){return false;};");
                if (await InvokeCreatorRawAsync("scalar", null) != "null") throw new Exception("Readiness gate failed");
                checks++;
                await ExecuteScriptAsync(@"window.__MWA_APP={ready:function(){return true;},cancelTask:function(){return true;},
                    runCmd:function(op,p){
                        if(op==='start_daily')return {ok:false,err:'fixture task refused'};"
#if TEST_PVP_EDITION
+ @"
                        if(op==='pvp_deploy_start'){window.__jobPoll=0;return {ok:true,done:false,request_id:p.request_id};}
                        if(op==='pvp_deploy_status'){var done=++window.__jobPoll>=2;return {done:done,ok:done,request_id:p.request_id,logs:['fixture readback']};}
                        if(op==='pvp_deploy_cleanup'){window.__cleaned=true;return {done:true,ok:true,matched:true,request_id:p.request_id};}"
#endif
+ @"
                        return null;
                    }};");
                rejected = false;
                try { await InitializeCreatorTaskAsync("start_daily", null); }
                catch (InvalidOperationException ex) { rejected = ex.Message.Contains("fixture task refused"); }
                if (!rejected || taskInitializing) throw new Exception("Command refusal did not terminate initialization");
                checks++;
#if TEST_PVP_EDITION
                if (!BeginTestPvpWork("Creator smoke")) throw new Exception("PvP busy gate refused an idle task");
                if (!AnyTaskRunning() || CanStartCreatorTask()) throw new Exception("PvP did not block shared tasks");
                checks++;
                UpdateFromSnapshot(new Dictionary<string, object> { { "ready", true }, { "enabled", false }, { "status", "已暂停" } });
                if (lblStatus.Text != "Creator smoke") throw new Exception("Snapshot overwrote the active PvP status");
                checks++;
                var job = await RunCreatorPvpOperationAsync("pvp_deploy", new { fid = 1 }, 2000);
                RequireCreatorPvpSuccess(job);
                if (await ExecuteScriptAsync("window.__cleaned===true") != "true") throw new Exception("PvP job did not clean up");
                checks++;
                await ExecuteScriptAsync("window.__cleaned=false;window.__MWA_APP.runCmd=function(op,p){if(op==='pvp_deploy_start'){window.__jobPoll=0;return {ok:true,done:false,request_id:p.request_id};}if(op==='pvp_deploy_status')return {done:false,ok:false,request_id:p.request_id};if(op==='pvp_deploy_cleanup'){window.__cleaned=true;return {done:true,ok:false,stopped:true,matched:true,request_id:p.request_id};}return null;};");
                var cancelledJob = RunCreatorPvpOperationAsync("pvp_deploy", new { fid = 1 }, 2000);
                await Task.Delay(50);
                CancelTestPvpWork();
                await cancelledJob;
                if (!testPvpCancel.IsCancellationRequested || await ExecuteScriptAsync("window.__cleaned===true") != "true")
                    throw new Exception("Cancellation skipped cleanup");
                EndTestPvpWork("Creator smoke complete", GreenColor);
                if (AnyTaskRunning()) throw new Exception("PvP busy gate was not released");
                checks++;
                if (!BeginTestPvpWork("Lost start ACK fixture")) throw new Exception("Lost-ACK fixture could not acquire the PvP gate");
                await ExecuteScriptAsync("window.__cleaned=false;window.__acceptedRequestId='';window.__MWA_APP.runCmd=function(op,p){if(op==='pvp_deploy_start'){window.__acceptedRequestId=p.request_id;return null;}if(op==='pvp_deploy_cleanup'){window.__cleaned=p.request_id===window.__acceptedRequestId;return {done:true,ok:true,matched:window.__cleaned,request_id:p.request_id};}if(op==='pvp_deploy_status')return {done:false,ok:false,matched:p.request_id===window.__acceptedRequestId,request_id:p.request_id};return null;};");
                bool lostAckFailed = false;
                try { await RunCreatorPvpOperationAsync("pvp_deploy", new { fid = 1 }, 1000); }
                catch (InvalidOperationException) { lostAckFailed = true; }
                if (!lostAckFailed || await ExecuteScriptAsync("window.__cleaned===true&&window.__acceptedRequestId.length===32") != "true")
                    throw new Exception("Accepted start with lost ACK was not cleaned using its request_id");
                EndTestPvpWork("Lost start ACK fixture complete", GreenColor);
                checks++;
                bool nullRejected = false;
                try { RequireCreatorStartAccepted(null, "fixture"); } catch (InvalidOperationException) { nullRejected = true; }
                if (!nullRejected) throw new Exception("Missing start response was accepted");
                checks++;
                await ExecuteScriptAsync("window.__MWA_APP.runCmd=function(){return null;};");
                rejected = false;
                try { await WaitCreatorPvpCleanupAsync("fixture_cleanup", "fixture_status", pageGeneration, "fixture-request"); }
                catch (InvalidOperationException) { rejected = true; }
                if (!rejected || !testPvpRequiresReload || CanStartCreatorTask() || !AnyTaskRunning())
                    throw new Exception("Uncertain cleanup allowed another task");
                testPvpRequiresReload = false; RefreshTaskControls();
                checks++;
                await ExecuteScriptAsync("window.__cleaned=false;window.__MWA_APP.runCmd=function(op){if(op==='pvp_deploy_start')return {ok:false,err:'another owner'};window.__cleaned=true;return {done:true};};");
                if (!BeginTestPvpWork("Rejected job fixture")) throw new Exception("Idle PvP gate failed");
                rejected = false;
                try { await RunCreatorPvpOperationAsync("pvp_deploy", null, 1000); }
                catch (InvalidOperationException ex) { rejected = ex.Message.Contains("another owner"); }
                EndTestPvpWork("Rejected job fixture complete", GreenColor);
                if (!rejected || await ExecuteScriptAsync("window.__cleaned") != "false") throw new Exception("Rejected start cleaned up another owner's job");
                checks++;
#endif
                options["notifyDone"] = false;
                await ExecuteScriptAsync(@"window.__callerOps=[];window.__loginStage='signin';
                    window.__MWA_APP={ready:function(){return true;},cancelTask:function(){return true;},
                    runCmd:function(op,p){
                        window.__callerOps.push({op:op,args:p});
                        if(op==='start_mine_collect'&&p.followup!==true)throw new Error('followup schema');
                        if(op==='start_workshop'&&p.mode!=='produce')throw new Error('workshop mode schema');
                        if(op==='start_guild_boss'&&p.count!==3)throw new Error('guild count schema');
                        if(op==='start_rune'&&(!p.manualTarget||p.continuous!==false))throw new Error('rune choice schema');
                        if(op==='start_daily_unfinished'&&(!Array.isArray(p.scope)||p.account!=='FIXTURE'||p.day!==1))throw new Error('daily retry schema');
                        if(op==='start_daily'&&(typeof p.checkinOnly!=='boolean'||typeof p.refineOnly!=='boolean'))throw new Error('daily mode schema');
                        if(op==='pvp_battle_start'&&(p.fid!==1||p.user_id!=='fixture-friend'||!p.request_id||p.count!==2))throw new Error('battle schema');
                        if(op==='start_merc_wash'&&(p.wash!=='speed'||p.value!==5))throw new Error('merc wash schema');
                        if(op==='sign_in'&&(p.username!=='fixture-account'||p.password!=='fixture-password'))throw new Error('login schema');
                        if(op==='enter_server'&&p.serverId!==1)throw new Error('server schema');
                        if(op==='login_state')return {ready:true,scene:'login',user_login:false,authorizing:false,
                            has_openid:window.__loginStage==='enter',server_id:1,login_ready:true,login_button_ready:true};
                        if(op==='sign_in'||op==='enter_server')return {ok:true,pending:true};
                        if(op.indexOf('start_merc_')===0)return {ok:true,done:false,request_id:p.request_id};
                        if(op==='merc_step'||op==='merc_cleanup')return {done:true,ok:true,matched:true,request_id:p.request_id,message:'fixture complete'};
                        if(op==='pvp_battle_start')return {ok:true,done:false,request_id:p.request_id};
                        if(op==='pvp_battle_status'||op==='pvp_battle_stop')return {done:true,ok:true,matched:true,request_id:p.request_id,active:false,resolved:2,wins:1,losses:1};
                        if(op.indexOf('start_')===0)return true;
                        if(/_step$/.test(op))return {done:true,message:'fixture complete'};
                        return true;
                    }};");
                // Run the real C# task entrypoints against cached-bundle response shapes.
                await StartDailyAsync(false);
                await CreatorSmokeExpectOpsAsync("start_daily", "daily_step"); checks++;
                await StartDailyAsync(true);
                await CreatorSmokeExpectOpsAsync("start_escort_followup", "escort_followup_step"); checks++;
                await StartDailyAsync(false, json.Serialize(new { account = "FIXTURE", day = 1, scope = new[] { "mail" } }));
                await CreatorSmokeExpectOpsAsync("start_daily_unfinished", "daily_step"); checks++;
                await StartMineAsync(true);
                await CreatorSmokeExpectOpsAsync("start_mine_collect", "mine_step"); checks++;
                await StartWorkshopAsync("produce");
                await CreatorSmokeExpectOpsAsync("start_workshop", "workshop_step"); checks++;
                await StartGuildAsync(3);
                await CreatorSmokeExpectOpsAsync("start_guild_boss", "guild_boss_step"); checks++;
                await StartVoidExchangeAsync();
                await CreatorSmokeExpectOpsAsync("start_void_exchange", "void_exchange_step"); checks++;
                foreach (string mode in new[] { "rune", "destiny", "orepacks", "miningBoss", "push" })
                {
                    await StartGrowthAsync(mode, false);
                    string op = mode == "miningBoss" ? "mining_boss" : mode;
                    await CreatorSmokeExpectOpsAsync("start_" + op, op + "_step"); checks++;
                }
                BtnArena_Click(this, EventArgs.Empty);
                await CreatorSmokeExpectOpsAsync("start_arena", "arena_step"); checks++;
                BtnVoid_Click(this, EventArgs.Empty);
                await CreatorSmokeExpectOpsAsync("start_void", "void_step"); checks++;
#if TEST_PVP_EDITION
                foreach (string mode in new[] { "gear", "grow", "contract", "wash" })
                {
                    await RunTestMercLoopAsync(mode, "fixture " + mode, "speed", 5);
                    await CreatorSmokeExpectOpsAsync("start_merc_" + mode, "merc_step"); checks++;
                }
                await RunPvpFriendBattlesAsync(1, new List<KeyValuePair<string, string>> { new KeyValuePair<string, string>("fixture-friend", "fixture") }, 2, 50);
                await CreatorSmokeExpectOpsAsync("pvp_battle_start", "pvp_battle_stop"); checks++;
#endif
                autoLoginEnabled = true; accountUsername = "fixture-account"; accountPassword = "fixture-password";
                autoLoginDone = false; autoLoginWasInWorld = false; autoLoginStage = 0; autoLoginReadyCount = 2;
                autoLoginAttemptAt = DateTime.MinValue; autoLoginEarliestAt = DateTime.MinValue;
                await TryAutoLoginAsync();
                await ExecuteScriptAsync("window.__loginStage='enter';");
                autoLoginAttemptAt = DateTime.MinValue;
                await TryAutoLoginAsync();
                await CreatorSmokeExpectOpsAsync("sign_in", "enter_server"); checks++;
                autoLoginEnabled = false; accountUsername = accountPassword = "";
#if TEST_PVP_EDITION
                await ExecuteScriptAsync(@"window.__callerOps=[];window.__MWA_APP.runCmd=function(op,p){
                    window.__callerOps.push({op:op,args:p});
                    if(op==='pvp_deploy_start'){if(!Array.isArray(p.slots)||p.fid<1||p.fid>5||p.weapon_id!==12||!p.request_id)throw new Error('deploy schema');return {ok:true,done:false,request_id:p.request_id};}
                    if(op==='pvp_runes_start'){if(p.runes.length!==5||p.fid<1||p.fid>5||!p.request_id)throw new Error('runes schema');return {ok:true,done:false,request_id:p.request_id};}
                    if(op==='pvp_talents_start'){if(p.formationId<1||p.formationId>5||!p.request_id)throw new Error('talents schema');return {ok:true,done:false,request_id:p.request_id};}
                    if(op==='pvp_talents_status')return {ok:true,done:true,matched:true,request_id:p.request_id,result:{formationId:1,rulesVersion:'creator-battle-v2-talents-1',pool:{crit:0,guard:0,heal:1,universal:0,total:1},remaining:{crit:0,guard:0,heal:0,universal:0},used:1,nodes:[{id:'vital_guard',name:'生机护体',branch:'heal',rank:1,max_rank:3}]}};
                    if(/_(status|cleanup)$/.test(op))return {ok:true,done:true,matched:true,request_id:p.request_id};
                    if(op==='pvp_snapshot')return {slots:[],incomplete:['fixture missing research']};
                    return null;
                };");
                loadedFormation = new Dictionary<string, object> { { "weapon_id", 12 }, { "slots", new[] { new { id = 99000001 } } } };
                await DeployLoadedFormationAsync();
                await CreatorSmokeExpectOpsAsync("pvp_deploy_start", "pvp_deploy_cleanup"); checks++;
                loadedFormation = null;
                await ApplyRunesInClientAsync(new[] { 66, 62, 64, 67, 75 }, "fixture");
                await CreatorSmokeExpectOpsAsync("pvp_runes_start", "pvp_runes_cleanup"); checks++;
                await ReadCurrentFormationTalentsAsync();
                await CreatorSmokeExpectOpsAsync("pvp_talents_start", "pvp_talents_cleanup"); checks++;
                await ExportCurrentFormationSnapshotAsync();
                await CreatorSmokeExpectOpsAsync("pvp_snapshot", "pvp_snapshot");
                if (!lblStatus.Text.Contains("数据不完整")) throw new Exception("Incomplete snapshot was reported as a complete export");
                checks++;
#endif
            }
            catch (Exception ex) { error = ex.ToString(); }
#if TEST_PVP_EDITION
            if (testPvpBusy) EndTestPvpWork("Creator smoke failed", RedColor);
#endif
            File.WriteAllText(Path.Combine(DataRoot(), "creator-bridge-smoke.json"), json.Serialize(new { passed = error == null, checks = checks, error = error }));
            Close();
        }

        private async Task CreatorSmokeExpectOpsAsync(string first, string second)
        {
            for (int attempt = 0; attempt < 80; attempt++)
            {
                string observed = await ExecuteScriptAsync("window.__callerOps.some(function(x){return x.op===" + json.Serialize(first)
                    + ";})&&window.__callerOps.some(function(x){return x.op===" + json.Serialize(second) + ";})");
                if (observed == "true" && !HasActiveTask
#if TEST_PVP_EDITION
                    && !testPvpBusy
#endif
                    ) return;
                await Task.Delay(25);
            }
            throw new Exception("Caller did not finish: " + first + " / " + second);
        }

        private Dictionary<string, object> NormalizeCreatorLoginState(Dictionary<string, object> state)
        {
            if (state == null || state.ContainsKey("scene")) return state;
            string phase = GetString(state, "phase");
            var detail = state.ContainsKey("state") ? state["state"] as Dictionary<string, object> : null;
            bool connected = GetBool(state, "ready");
            bool selecting = phase == "select-server";
            var servers = GetArray(state, "servers");
            int server = GetInt(state, "serverId");
            if (server <= 0 && selecting && servers != null && servers.Length > 0)
            {
                var first = servers[0] as Dictionary<string, object>;
                server = first == null ? 0 : GetInt(first, "id");
            }
            return new Dictionary<string, object> {
                { "ready", phase.Length > 0 }, { "scene", connected ? "world" : phase == "ready" ? "world" : "login" },
                { "user_login", connected }, { "server_id", server }, { "server_count", servers == null ? 0 : servers.Length },
                { "has_openid", selecting }, { "login_ready", phase == "login" || phase == "idle" || phase == "error" || selecting },
                { "login_button_ready", phase == "login" || phase == "idle" || phase == "error" || selecting },
                { "authorizing", detail != null && GetBool(detail, "busy") || phase == "authenticating" || phase == "connecting" }
            };
        }

        private bool CanStartCreatorTask(string message = "已有自动任务在运行，请稍候。")
        {
#if TEST_PVP_EDITION
            if (testPvpRequiresReload) { AddLog("上次游戏操作尚未确认结束，请重新加载游戏后重试。", YellowColor); return false; }
            if (testPvpBusy) { AddLog(message, YellowColor); return false; }
#endif
            return CanStartTask(message);
        }

        private string CreatorCommandExpression(string op, object args)
        {
            return "window.__MWA_APP && window.__MWA_APP.ready() ? window.__MWA_APP.runCmd("
                + json.Serialize(op) + "," + json.Serialize(args ?? new object()) + ") : null";
        }

        private async Task<string> InvokeCreatorRawAsync(string op, object args)
        {
            string raw = await ExecuteScriptAsync(CreatorCommandExpression(op, args));
            // runCmd reports command failures as values, rather than throwing across WebView2.
            // Shared task pumps expect exceptions here so they stop instead of polling forever.
            if (!string.IsNullOrEmpty(raw) && raw.StartsWith("{", StringComparison.Ordinal))
            {
                var reply = json.DeserializeObject(raw) as Dictionary<string, object>;
                if (reply != null && reply.ContainsKey("ok") && !GetBool(reply, "ok"))
                    throw new InvalidOperationException(CreatorFailureMessage(reply, op));
            }
            return raw;
        }

        private static string CreatorFailureMessage(Dictionary<string, object> reply, string operation)
        {
            string reason = GetString(reply, "err");
            if (reason.Length == 0) reason = GetString(reply, "reason");
            return reason.Length > 0 ? reason : "Creator 未接受操作：" + operation;
        }

        private static void RequireCreatorStartAccepted(object reply, string operation)
        {
            if (reply is bool && (bool)reply) return;
            var state = reply as Dictionary<string, object>;
            if (state != null && GetBool(state, "ok")) return;
            throw new InvalidOperationException(CreatorFailureMessage(state, operation));
        }

        private static void RequireCreatorStartAccepted(object reply, string operation, string requestId)
        {
            var state = reply as Dictionary<string, object>;
            if (state == null || !GetBool(state, "ok"))
                throw new InvalidOperationException(CreatorFailureMessage(state, operation));
            RequireCreatorRequestMatch(state, requestId, operation);
        }

        private static void RequireCreatorRequestMatch(Dictionary<string, object> state, string requestId, string operation)
        {
            object matched, echoed;
            if (state == null || (state.TryGetValue("matched", out matched) && matched != null && !Convert.ToBoolean(matched)) ||
                !state.TryGetValue("request_id", out echoed) || !string.Equals(Convert.ToString(echoed), requestId, StringComparison.Ordinal))
                throw new InvalidOperationException("Creator " + operation + " request_id 不匹配；不会操作其他任务");
        }

        private static Dictionary<string, object> CreatorRequestIdPayload(string requestId)
        {
            return new Dictionary<string, object> { { "request_id", requestId } };
        }

        private static Dictionary<string, object> CreatorArgsWithRequestId(object args, string requestId)
        {
            var payload = new Dictionary<string, object>();
            var dictionary = args as IDictionary<string, object>;
            if (dictionary != null)
            {
                foreach (var pair in dictionary) payload[pair.Key] = pair.Value;
            }
            else if (args != null)
            {
                foreach (var property in args.GetType().GetProperties())
                    if (property.CanRead && property.GetIndexParameters().Length == 0) payload[property.Name] = property.GetValue(args, null);
            }
            payload["request_id"] = requestId;
            return payload;
        }

        private async Task<object> InvokeCreatorDecodedAsync(string op, object args)
        {
            string raw = await ExecuteScriptAsync("(function(){try{if(!window.__MWA_APP || !window.__MWA_APP.ready())"
                + "return {ok:false,err:'Creator 客户端尚未就绪'};return {ok:true,val:("
                + CreatorCommandExpression(op, args)
                + ")};}catch(e){return {ok:false,err:String(e && e.message ? e.message : e)};}})()");
            var result = json.DeserializeObject(raw) as Dictionary<string, object>;
            if (result == null || !GetBool(result, "ok"))
                throw new InvalidOperationException(result == null ? "Creator 返回格式无效" : GetString(result, "err"));
            object value;
            return result.TryGetValue("val", out value) ? value : null;
        }

        private async Task<bool> InitializeCreatorTaskAsync(string op, object args)
        {
            int generation = taskGeneration;
            taskInitializing = true;
            try
            {
                for (int attempt = 0; attempt < 90; attempt++)
                {
                    if (generation != taskGeneration) return false;
                    string result = await InvokeCreatorRawAsync(op, args);
                    if (generation != taskGeneration) return false;
                    if (result == "true") return true;
                    if (result != "null") throw new InvalidOperationException("Creator 任务未接受：" + op);
                    ReportTaskMessage("等待游戏客户端加载…", true);
                    await Task.Delay(1000);
                }
                throw new InvalidOperationException("等待游戏客户端超时，请重新加载游戏后重试");
            }
            finally { if (generation == taskGeneration) taskInitializing = false; }
        }
    }
}
