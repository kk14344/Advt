using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace AandmAuto
{
    internal sealed partial class MainForm
    {
        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        private async Task RunRefineSmokeAsync()
        {
            string path=Path.Combine(DataRoot(),"refine-smoke.json");
            var checks=new Dictionary<string,bool>();
            string error="";
            bool foreground=Environment.GetEnvironmentVariable("AANDM_REFINE_FOREGROUND")=="1";
            bool minimizeDuring=Environment.GetEnvironmentVariable("AANDM_REFINE_MINIMIZE")=="1";
            if(foreground)WindowState=FormWindowState.Normal;
            bool minimized=!foreground&&Program.HarvestLaunch&&WindowState==FormWindowState.Minimized&&GetForegroundWindow()!=Handle;
            bool minimizedObserved=false,started=false;
            int creatorClicks=0;
            string calls="",dueState="";
            FormClosed+=delegate{
                checks["windowMode"]=minimizeDuring?minimizedObserved:(Program.HarvestLaunch?minimized:foreground);
                checks["refineStarted"]=started;
                checks["creatorInputAccepted"]=creatorClicks>=100;
                checks["refineFinished"]=refineFinished;
                checks["refineRescheduled"]=scheduleBook.Harvest.Exists(r=>r.Task=="refine"&&r.DueUtc>DateTime.UtcNow.AddMinutes(5));
                checks["harvestTaskStopped"]=!IsTaskRunning(AssistantTaskKind.Daily);
                bool passed=checks.Count==6&&!checks.ContainsValue(false)&&error.Length==0;
                File.WriteAllText(path,json.Serialize(new {result=passed?"passed":"failed",foreground,minimizeDuring,minimized,
                    creatorClicks,calls,dueState,checks,error}));
            };
            try {
                pollTimer.Stop();
                taskInitializing=true;
                if(scheduleBook.Harvest.Count>0)dueState=scheduleBook.Harvest[0].DueUtc.ToString("o")+"|"+
                    scheduleBook.Harvest[0].DueUtc.Kind+"|now="+DateTime.UtcNow.ToString("o");
                webView.CoreWebView2.NavigateToString(
                    "<!doctype html><meta charset='utf-8'><body style='background:#1c2728;color:#f3df99'>Creator 炼化验收</body>");
                for(int i=0;i<30;i++){
                    if((await ExecuteScriptAsync("Boolean(window.__MWA_APP_VERSION)"))=="true")break;
                    await Task.Delay(100);
                }
                await ExecuteScriptAsync(@"
                    window.finish=false;
                    window.creatorClicks=0;
                    window.refineStarted=false;
                    window.calls=[];
                    window.__MWA_APP={ready:function(){return true;},cancelTask:function(){},runCmd:function(op,p){
                        if(op==='harvest_account'){calls.push('account');return 'TEST';}
                        if(op==='login_state'){return {ready:true,scene:'main',user_login:true,phase:'ready'};}
                        if(op==='start_daily'&&p&&p.refineOnly&&!p.checkinOnly&&p.automatic){window.refineStarted=true;calls.push('start');return true;}
                        if(op==='daily_step'){
                            calls.push('step');
                            if(!window.finish){
                                creatorClicks=Math.min(100,creatorClicks+50);
                                return {wait:true,message:'Creator 炼化进度 '+creatorClicks+'/100',refineTap:true,refineInput:'creator',
                                    refineClickCount:creatorClicks,delaySeconds:.02};
                            }
                            return {done:true,message:'炼化续跑测试',refineClickCount:100,harvest:{refine:{account:'TEST',seconds:900,heat:9600,estimated:false}}};
                        }
                        return null;
                    }};");
                taskInitializing=false;
                if(minimizeDuring){
                    WindowState=FormWindowState.Minimized;
                    await Task.Delay(500);
                }
                for(int i=0;i<80;i++){
                    if(minimizeDuring&&WindowState==FormWindowState.Minimized&&GetForegroundWindow()!=Handle)minimizedObserved=true;
                    creatorClicks=GetScriptInt(await ExecuteScriptAsync("window.creatorClicks"));
                    started=started||GetScriptInt(await ExecuteScriptAsync("window.refineStarted?1:0"))==1;
                    if(started&&creatorClicks>=100)break;
                    await Task.Delay(100);
                }
                await ExecuteScriptAsync("window.finish=true");
                try{calls=await ExecuteScriptAsync("JSON.stringify(window.calls)");started=started||GetScriptInt(await ExecuteScriptAsync("window.refineStarted?1:0"))==1;}catch(Exception){}
                await Task.Delay(9000);
                if(!IsDisposed){
                    if(Program.HarvestLaunch)error="炼化完成后窗口仍打开 · "+WindowState+" · manual="+keepScheduledWindowOpen+
                        " · busy="+AnyTaskRunning()+" · due="+(scheduleBook.DueHarvest(DateTime.UtcNow)!=null);
                    Close();
                }
            }catch(Exception ex){if(!IsDisposed){error=ex.ToString();Close();}}
        }

        private static int GetScriptInt(string raw)
        {
            int value;
            return int.TryParse(raw,out value)?value:0;
        }

        private async Task RunCheckinSmokeAsync()
        {
            string path=Path.Combine(DataRoot(),"checkin-smoke.json");
            var checks=new Dictionary<string,bool>();
            string error="";
            FormClosed+=delegate{
                checks["slotConsumed"]=!scheduleBook.CheckinDue(DateTime.UtcNow);
                checks["dailyStopped"]=checkinFinished&&!IsTaskRunning(AssistantTaskKind.Daily);
                bool passed=checks.Count==8&&!checks.ContainsValue(false)&&error.Length==0;
                File.WriteAllText(path,json.Serialize(new {result=passed?"passed":"failed",checks,error}));
            };
            try {
                checks["startsMinimized"]=Program.CheckinLaunch&&WindowState==FormWindowState.Minimized&&GetForegroundWindow()!=Handle;
                checks["switchReflectsSettings"]=scheduleBook.AutoCheckin;
                pollTimer.Stop();
                webView.CoreWebView2.NavigateToString("<!doctype html><meta charset='utf-8'>Check-in test");
                for(int tick=0;tick<30;tick++){
                    if((await ExecuteScriptAsync("Boolean(window.__MWA_APP_VERSION)"))=="true")break;
                    await Task.Delay(100);
                }
                await ExecuteScriptAsync(@"
                  window.account='0';window.canFinish=false;window.calls=0;
                  window.__MWA_APP={ready:function(){return true;},cancelTask:function(){},runCmd:function(op,p){
                    if(op==='harvest_account')return window.account;
                    if(op==='login_state')return {ready:Boolean(window.account&&window.account!=='0'),scene:'main',user_login:Boolean(window.account&&window.account!=='0'),phase:window.account&&window.account!=='0'?'ready':'login'};
                    if(op==='start_daily'&&p&&p.checkinOnly&&!p.refineOnly){calls++;return true;}
                    if(op==='daily_step')return {
                      done:window.canFinish,wait:!window.canFinish,message:'定时签到验收',
                      dailyReport:{account:'TEST',day:1,rows:[{key:'1',name:'签到',status:'已处理'}]}
                    };
                    return null;
                  }};");
                await Task.Delay(3300);
                checks["waitsForLogin"]=(await ExecuteScriptAsync("window.calls"))=="0";
                taskInitializing=true;
                await ExecuteScriptAsync("window.account='TEST'");
                await Task.Delay(1000);
                checks["waitsWhileBusy"]=(await ExecuteScriptAsync("window.calls"))=="0";
                taskInitializing=false;
                for(int tick=0;tick<24;tick++){
                    if((await ExecuteScriptAsync("window.calls"))=="1"&&IsTaskRunning(AssistantTaskKind.Daily))break;
                    await Task.Delay(250);
                }
                await Task.Delay(800);
                checks["startsDailyOnce"]=IsTaskRunning(AssistantTaskKind.Daily)&&(await ExecuteScriptAsync("window.calls"))=="1";
                checks["staysMinimizedUntilComplete"]=WindowState==FormWindowState.Minimized&&GetForegroundWindow()!=Handle;
                await ExecuteScriptAsync("window.canFinish=true");
                await Task.Delay(3000);
                if(!IsDisposed){error="签到完成后窗口仍打开";Close();}
            }catch(Exception ex){if(!IsDisposed){error=ex.ToString();Close();}}
        }

        private async Task RunScheduleSmokeAsync()
        {
            keepScheduledWindowOpen=true;
            var checks=new Dictionary<string,bool>();
            string error="";
            string trace="";
            try
            {
                checks["startsMinimized"]=Program.ScheduledLaunch&&WindowState==FormWindowState.Minimized;
                checks["foregroundPreserved"]=GetForegroundWindow()!=Handle;
                pollTimer.Stop();
                const string script=@"
                window.account='OTHER';window.calls=[];
                window.__MWA_APP={ready:function(){return true;},cancelTask:function(){},runCmd:function(op,p){
                  if(op==='harvest_account')return window.account;
                  if(op==='login_state')return {ready:Boolean(window.account&&window.account!=='0'),scene:'main',user_login:Boolean(window.account&&window.account!=='0'),phase:window.account&&window.account!=='0'?'ready':'login'};
                  if(op==='start_mine_collect'){calls.push('mine');return true;}
                  if(op==='start_escort_followup'){calls.push('escort');return true;}
                  if(op==='mine_step')return {done:true,message:'矿山验收完成',harvest:{mine:{account:'TEST',seconds:1800}}};
                  if(op==='escort_followup_step')return {done:true,message:'矿车验收完成',harvest:{escort:{account:'TEST',seconds:2400}}};
                  return null;
                }};";
                webView.CoreWebView2.NavigateToString("<!doctype html><meta charset='utf-8'>Schedule test");
                for(int i=0;i<30;i++){
                    if((await ExecuteScriptAsync("Boolean(window.__MWA_APP_VERSION)"))=="true")break;
                    await Task.Delay(100);
                }
                await ExecuteScriptAsync(script);
                await Task.Delay(3500);
                checks["waitsForRightAccount"]=(await ExecuteScriptAsync("window.calls.length"))=="0";
                taskInitializing=true;
                await ExecuteScriptAsync("window.account='TEST'");
                await Task.Delay(3500);
                checks["waitsWhileBusy"]=(await ExecuteScriptAsync("window.calls.length"))=="0";
                taskInitializing=false;
                for(int tick=0;tick<40;tick++){
                    if((await ExecuteScriptAsync("window.calls.length"))=="2"&&!AnyTaskRunning())break;
                    await Task.Delay(250);
                }
                trace=await ExecuteScriptAsync("window.calls");
                checks["bothTasksRunOnce"]=trace=="[\"mine\",\"escort\"]";
                checks["staysMinimized"]=WindowState==FormWindowState.Minimized&&GetForegroundWindow()!=Handle;
                var saved=json.Deserialize<ScheduleBook>(File.ReadAllText(SchedulePath()));
                checks["reschedulesBoth"]=saved.Harvest.Count==2&&saved.Harvest.TrueForAll(r=>r.DueUtc>DateTime.UtcNow.AddMinutes(20));
                checks["registered"]=harvestRegistrationRetryUtc==DateTime.MaxValue&&File.Exists(Path.Combine(DataRoot(),"windows-harvest-task.xml"));
                checks["trayShowsNextRuns"]=trayIcon.Text.Contains("矿山")&&trayIcon.Text.Contains("矿车");
                await HandleRuneChoiceAsync(json.Deserialize<Dictionary<string,object>>(
                    "{\"runeTargets\":[{\"id\":\"1\",\"name\":\"测试符文\",\"slot\":1,\"level\":1,\"max\":5}]}"),taskGeneration);
                checks["minimizedRuneChoiceStaysPending"]=runePrompt==null&&WindowState==FormWindowState.Minimized;
                RecordDailyReview(json.DeserializeObject(
                    "{\"account\":\"TEST\",\"day\":1,\"rows\":[{\"key\":\"9\",\"name\":\"巨魔巢穴\",\"status\":\"待补办\",\"retry\":true}]}"),false);
                review=null;
                var stored=ReadReview();
                checks["savedDailyReviewAndCartHistory"]=stored.Daily!=null&&stored.Daily.rows.Count==1
                    &&stored.Daily.rows[0].retry&&stored.History.Count==1;
            }
            catch(Exception ex){error=ex.ToString();}
            string result=error.Length==0&&checks.Count==11&&!checks.ContainsValue(false)?"passed":"failed";
            if(result=="failed")error+="\nCalls: "+trace+"\n"+txtLog.Text;
            File.WriteAllText(Path.Combine(DataRoot(),"schedule-smoke.json"),json.Serialize(new {result,checks,error}));
            Close();
        }

        private async Task RunScheduledPlanAutoCloseSmokeAsync()
        {
            string path=Path.Combine(DataRoot(),"schedule-autoclose-smoke.json");
            var checks=new Dictionary<string,bool>();
            string error="";
            if(!Program.ScheduledLaunch){
                pollTimer.Stop();
                await Task.Delay(1200);
                var saved=json.Deserialize<ScheduleBook>(File.ReadAllText(SchedulePath()));
                checks["migratedVersion"]=saved.Version==3;
                checks["silentFollowupsDisabled"]=!saved.MineFollowup&&!saved.EscortFollowup&&!saved.RefineFollowup&&!saved.AutoCheckin;
                checks["harvestCleared"]=saved.Harvest==null||saved.Harvest.Count==0;
                checks["staleHarvestXmlDeleted"]=!File.Exists(Path.Combine(DataRoot(),"windows-harvest-task.xml"));
                bool ok=checks.Count==4&&!checks.ContainsValue(false);
                File.WriteAllText(path,json.Serialize(new {result=ok?"passed":"failed",checks,error}));
                Close();
                return;
            }
            FormClosed+=delegate{
                checks["planFinished"]=scheduledPlanFinished&&!scheduleActive&&!IsTaskRunning(AssistantTaskKind.Daily);
                checks["pendingEmpty"]=scheduleBook.Pending.Count==0&&scheduleBook.Checkpoint==null;
                bool passed=checks.Count==5&&!checks.ContainsValue(false)&&error.Length==0;
                File.WriteAllText(path,json.Serialize(new {result=passed?"passed":"failed",checks,error}));
            };
            try
            {
                checks["startsMinimized"]=Program.ScheduledLaunch&&!Program.CheckinLaunch&&!Program.HarvestLaunch&&WindowState==FormWindowState.Minimized&&GetForegroundWindow()!=Handle;
                pollTimer.Stop();
                webView.CoreWebView2.NavigateToString("<!doctype html><meta charset='utf-8'>Scheduled plan autoclose test");
                for(int tick=0;tick<30;tick++){
                    if((await ExecuteScriptAsync("Boolean(window.__MWA_APP_VERSION)"))=="true")break;
                    await Task.Delay(100);
                }
                await ExecuteScriptAsync(@"
                  window.canFinish=false;window.calls=0;
                  window.__MWA_APP={ready:function(){return true;},cancelTask:function(){},runCmd:function(op,p){
                    if(op==='harvest_account')return 'TEST';
                    if(op==='login_state')return {ready:true,scene:'main',user_login:true,phase:'ready'};
                    if(op==='start_daily'&&p&&!p.refineOnly&&!p.checkinOnly){calls++;return true;}
                    if(op==='daily_step')return {
                      done:window.canFinish,wait:!window.canFinish,message:'定时日常自动关闭验收',
                      dailyReport:{account:'TEST',day:1,rows:[{key:'1',name:'日常',status:'已处理'}]}
                    };
                    return null;
                  }};");
                for(int tick=0;tick<30;tick++){
                    if((await ExecuteScriptAsync("window.calls"))=="1"&&IsTaskRunning(AssistantTaskKind.Daily))break;
                    await Task.Delay(250);
                }
                checks["startsDailyOnce"]=IsTaskRunning(AssistantTaskKind.Daily)&&(await ExecuteScriptAsync("window.calls"))=="1";
                checks["staysMinimized"]=WindowState==FormWindowState.Minimized&&GetForegroundWindow()!=Handle;
                await ExecuteScriptAsync("window.canFinish=true");
                await Task.Delay(4000);
                if(!IsDisposed){error="定时日常完成后窗口仍未自动关闭";Close();}
            }
            catch(Exception ex){if(!IsDisposed){error=ex.ToString();Close();}}
        }
    }
}
