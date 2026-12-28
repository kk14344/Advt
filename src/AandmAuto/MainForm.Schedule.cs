using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
namespace AandmAuto {
 internal sealed partial class MainForm {
  private ScheduleBook scheduleBook=new ScheduleBook();
  private Timer scheduleTimer; private bool scheduleBusy,scheduleActive;
  private ScheduleRun activeSchedule;
  private bool restoreScheduleCheckpoint;
  private int scheduledStepPage;
  private bool scheduledStepNeedsReview;
  private void MarkScheduledStepForReview(){
   if(scheduleActive && scheduleBook.Checkpoint!=null && scheduleBook.Checkpoint.StepInFlight)scheduledStepNeedsReview=true;
  }
  private static bool SharesCheckinSlot(ScheduleRun run,DateTime utcNow){
   return run!=null && run.Due.ToUniversalTime()==ScheduleBook.CheckinSlotUtc(utcNow)
    && run.Steps!=null && run.Steps.Exists(step=>step.Task=="daily");
  }
  private DateTime scheduledStepUntil=DateTime.MinValue;
  private DateTime nextScheduleProbeUtc=DateTime.MinValue;
  private DateTime harvestRegistrationRetryUtc=DateTime.MaxValue;
  private DateTime checkinRegistrationRetryUtc=DateTime.MaxValue;
  private bool refreshSchedulePath, reconcileAllWindowsTasks;
  private bool checkinDaily, checkinFinished, keepScheduledWindowOpen;
  private bool refineDaily, refineFinished;
  private bool scheduledPlanFinished, harvestTaskFinished;
  private DateTime scheduledIdleCloseAtUtc=DateTime.MaxValue;
  private const string CheckinTaskFile="windows-checkin-task.xml";
  private string SchedulePath(){return Path.Combine(DataRoot(),"task-schedules-v2.json");}
  private void SaveSchedule(){string path=SchedulePath(),temp=path+".tmp";File.WriteAllText(temp,json.Serialize(scheduleBook));if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);}
  private void SetupScheduling(){
   if(previewMode)return;
   bool harvestSettingsChanged=false;
   bool migratedSilentFollowup=false;
   bool legacyFollowupSmoke=Environment.GetEnvironmentVariable("AANDM_FOLLOWUP_SMOKE")=="1"
    ||Environment.GetEnvironmentVariable("AANDM_REFINE_SMOKE")=="1";
   try{
    if(File.Exists(SchedulePath())){
     string raw=File.ReadAllText(SchedulePath());
     scheduleBook=json.Deserialize<ScheduleBook>(raw)??new ScheduleBook();
     if(legacyFollowupSmoke){
      // 保留旧版 1.41 升级烟测兼容路径。
      if(raw.IndexOf("\"RefineFollowup\"",StringComparison.Ordinal)<0){scheduleBook.RefineFollowup=true;harvestSettingsChanged=true;}
      if(raw.IndexOf("\"MineFollowup\"",StringComparison.Ordinal)<0){scheduleBook.MineFollowup=true;harvestSettingsChanged=true;}
      if(raw.IndexOf("\"EscortFollowup\"",StringComparison.Ordinal)<0){scheduleBook.EscortFollowup=true;harvestSettingsChanged=true;}
     }else if(scheduleBook.Version<3){
      // v3 升级治理：旧版默认开启矿山/矿车/炼化续跑，导致未开启定时任务的用户也被注册 Windows 唤醒。
      // 若用户从未启用自定义关窗自启、自动签到或任何自定义计划，则自动关闭静默续跑并清理旧系统任务。
      bool hasEnabledPlan=scheduleBook.Plans!=null&&scheduleBook.Plans.Exists(p=>p!=null&&p.Enabled);
      if(!scheduleBook.LaunchWhenClosed&&!scheduleBook.AutoCheckin&&!hasEnabledPlan){
       if(scheduleBook.MineFollowup||scheduleBook.EscortFollowup||scheduleBook.RefineFollowup||(scheduleBook.Harvest!=null&&scheduleBook.Harvest.Count>0)){
        scheduleBook.MineFollowup=false;
        scheduleBook.EscortFollowup=false;
        scheduleBook.RefineFollowup=false;
        if(scheduleBook.Harvest!=null)scheduleBook.Harvest.Clear();
        migratedSilentFollowup=true;
       }
      }
      scheduleBook.Version=3;
      harvestSettingsChanged=true;
     }
     scheduleBook.NormalizeHarvestTimes();
    }else{string old=Path.Combine(DataRoot(),"task-schedule.json");if(File.Exists(old)){scheduleBook=ScheduleBook.Migrate(json.Deserialize<ScheduleSettings>(File.ReadAllText(old)),DateTime.Now);scheduleBook.Version=3;harvestSettingsChanged=true;}else scheduleBook=new ScheduleBook();SaveSchedule();}
    if(scheduleBook.Plans==null)scheduleBook.Plans=new List<SchedulePlan>();if(scheduleBook.Pending==null)scheduleBook.Pending=new List<ScheduleRun>();
    if(scheduleBook.Harvest==null)scheduleBook.Harvest=new List<HarvestRun>();
    bool stale=scheduleBook.Harvest.RemoveAll(r=>r==null||string.IsNullOrEmpty(r.Account)||r.Account=="0"||r.DueUtc==DateTime.MinValue)>0;
    if(scheduleBook.RemoveDisabledHarvests()||stale)harvestSettingsChanged=true;
    foreach(var p in scheduleBook.Plans)p.Validate();
    var checkpoint=scheduleBook.Checkpoint;
    if(checkpoint!=null){
     if(!checkpoint.IsValid()){
      AddLog("定时任务断点无效，无法续跑该轮。",YellowColor);
      scheduleBook.Checkpoint=null;harvestSettingsChanged=true;
     }else restoreScheduleCheckpoint=true;
    }
    if(harvestSettingsChanged)SaveSchedule();
    if(migratedSilentFollowup)AddLog("已自动关闭旧版默认开启的后台续跑定时唤醒，并清理多余系统计划任务。",BlueColor);
   }catch(Exception e){
    scheduleBook=new ScheduleBook();AddLog("读取定时设置失败，已暂停计划："+e.Message,YellowColor);
    try{File.WriteAllText(Path.Combine(DataRoot(),"schedule-read-error.txt"),e.ToString());}catch{}
   }
   // 关闭的续跑项在启动时已被移除，Windows 定时任务需在首个计时周期同步。
   if(harvestSettingsChanged)harvestRegistrationRetryUtc=DateTime.MinValue;
   refreshSchedulePath=!Program.ScheduledLaunch;
   reconcileAllWindowsTasks=!Program.ScheduledLaunch;
   scheduleTimer=new Timer{Interval=500};scheduleTimer.Tick+=ScheduleTick;scheduleTimer.Start();SetupTaskCommands();
  }
#if TEST_PVP_EDITION
  private bool AnyTaskRunning(){return testPvpRequiresReload||testPvpBusy||HasActiveTask||lastRunning||startRequested||taskInitializing;}
#else
  private bool AnyTaskRunning(){return HasActiveTask||lastRunning||startRequested||taskInitializing;}
#endif
  private void EnqueueSchedule(ScheduleRun run){scheduleBook.Pending.Add(run);SaveSchedule();AddLog(run.Name+"已排队，最长等待 "+run.MaxWaitMinutes+" 分钟。",BlueColor);}
  private void SyncHarvestWindowsTask(){
   harvestRegistrationRetryUtc=DateTime.MaxValue;
   try{ScheduleBook.UpdateHarvestWindowsTask(scheduleBook,DataRoot(),Application.ExecutablePath);}
   catch(Exception ex){harvestRegistrationRetryUtc=DateTime.UtcNow.AddMinutes(1);AddLog("续跑计划已保存，Windows 定时启动登记失败："+ex.Message,YellowColor);}
  }
  private bool CurrentScheduleLaunchPath(string file,string suffix){
   string path=Path.Combine(DataRoot(),file);
   if(!File.Exists(path)||!string.Equals(ScheduleBook.ExtractTaskCommand(File.ReadAllText(path)),Application.ExecutablePath,StringComparison.OrdinalIgnoreCase))return false;
   return ScheduleBook.HasWindowsTask(suffix);
  }
  private void RecordHarvestUpdates(Dictionary<string,object> result){
   object raw;
   if(previewMode||!result.TryGetValue("harvest",out raw))return;
   var updates=raw as Dictionary<string,object>;
   if(updates==null)return;
   bool changed=false;
   foreach(var pair in updates){
    var update=pair.Value as Dictionary<string,object>;
    if(update==null||!update.ContainsKey("seconds"))continue;
    int seconds=GetInt(update,"seconds");
    if(seconds<0||seconds>31*86400)continue;
    DateTime? due=seconds>0?(DateTime?)DateTime.UtcNow.AddSeconds(seconds):null;
    string account=GetString(update,"account");
    if(pair.Key=="refine"){
     object rawHeat;double heat;
     if(!update.TryGetValue("heat",out rawHeat)||!double.TryParse(Convert.ToString(rawHeat,System.Globalization.CultureInfo.InvariantCulture),
        System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out heat)||heat<0||heat>10000)continue;
     if(!scheduleBook.SetRefineCooling(account,DateTime.UtcNow,seconds,heat,GetBool(update,"estimated")))continue;
     var run=scheduleBook.Harvest.Find(r=>r.Task=="refine"&&r.Account==account);
     due=run==null?(DateTime?)null:run.DueUtc;
    }else if(!scheduleBook.SetHarvest(pair.Key,account,due))continue;
    changed=true;
    string label=new HarvestRun{Task=pair.Key}.Label;
    AddLog(due.HasValue?label+"已安排在 "+due.Value.ToLocalTime().ToString("MM/dd HH:mm:ss"):label+"本轮结束",BlueColor);
   }
   if(changed){SaveSchedule();SyncHarvestWindowsTask();nextScheduleProbeUtc=DateTime.MinValue;UpdateSettingsSummary();}
  }
  private void SyncCheckinWindowsTask(){
   checkinRegistrationRetryUtc=DateTime.MaxValue;
   try{ScheduleBook.UpdateCheckinWindowsTask(scheduleBook,DataRoot(),Application.ExecutablePath);}
   catch(Exception ex){checkinRegistrationRetryUtc=DateTime.UtcNow.AddMinutes(1);AddLog("Windows 定时日常登记失败："+ex.Message,YellowColor);}
  }
  private void CloseFinishedSchedule(){
   if(!Program.ScheduledLaunch||keepScheduledWindowOpen||WindowState!=FormWindowState.Minimized)return;
   if(checkinFinished||refineFinished||harvestTaskFinished||scheduledPlanFinished){Close();return;}
   if(scheduledIdleCloseAtUtc==DateTime.MaxValue)scheduledIdleCloseAtUtc=DateTime.UtcNow.AddSeconds(10);
   else if(DateTime.UtcNow>=scheduledIdleCloseAtUtc)Close();
  }
  private void ReconcileDisabledWindowsTasksAsync(){
   if(ScheduleBook.ShouldSkipWindowsTaskRegistration())return;
   bool disableHarvest=!scheduleBook.Harvest.Exists(r=>scheduleBook.EnabledHarvest(r.Task));
   bool disableCheckin=!scheduleBook.AutoCheckin;
   bool disableMain=!(scheduleBook.LaunchWhenClosed&&scheduleBook.Plans.Exists(p=>p.Enabled));
   var snapshot=json.Deserialize<ScheduleBook>(json.Serialize(scheduleBook));
   string dataRoot=DataRoot(),exe=Application.ExecutablePath;
   Task.Run(delegate{
    if(disableHarvest){try{ScheduleBook.UpdateHarvestWindowsTask(snapshot,dataRoot,exe);}catch{}}
    if(disableCheckin){try{ScheduleBook.UpdateCheckinWindowsTask(snapshot,dataRoot,exe);}catch{}}
    if(disableMain){try{ScheduleBook.UpdateWindowsTask(snapshot,dataRoot,exe);}catch{}}
    ScheduleBook.CleanupOrphanWindowsTasks();
   });
  }
  private void CancelHarvest(string kind=null){
   if(scheduleBook.Harvest.RemoveAll(r=>kind==null||r.Task==kind)==0||previewMode)return;
   SaveSchedule();SyncHarvestWindowsTask();
  }
  private async void ScheduleTick(object sender,EventArgs e){
   if(scheduleBusy||IsDisposed)return;scheduleBusy=true;
   try{
    if(Program.ActivationSignal!=null&&Program.ActivationSignal.WaitOne(0))RestoreFromBackground();
    if(Program.ScheduleSignal!=null)Program.ScheduleSignal.WaitOne(0);
    DateTime now=DateTime.Now;
    DateTime utcNow=now.ToUniversalTime();
    if(refreshSchedulePath){
     refreshSchedulePath=false;
     var current=scheduleBook;
     bool checkHarvest=current.Harvest.Exists(r=>current.EnabledHarvest(r.Task));
     bool checkMain=current.LaunchWhenClosed&&current.Plans.Exists(p=>p.Enabled);
     bool checkDaily=current.AutoCheckin;
     bool haveHarvest=false,haveMain=false,haveDaily=false;
     await Task.Run(delegate{
      if(checkHarvest)haveHarvest=CurrentScheduleLaunchPath("windows-harvest-task.xml","-Harvest");
      if(checkDaily)haveDaily=CurrentScheduleLaunchPath(CheckinTaskFile,"-Checkin");
      if(checkMain)haveMain=CurrentScheduleLaunchPath("windows-task.xml","");
     });
     if(IsDisposed||Disposing)return;
     if(current!=scheduleBook){refreshSchedulePath=true;return;}
     now=DateTime.Now;utcNow=now.ToUniversalTime();
     bool needHarvest=scheduleBook.Harvest.Exists(r=>scheduleBook.EnabledHarvest(r.Task));
     if(needHarvest&&!haveHarvest)SyncHarvestWindowsTask();
     else if(!needHarvest&&File.Exists(Path.Combine(DataRoot(),"windows-harvest-task.xml")))SyncHarvestWindowsTask();
     if(scheduleBook.AutoCheckin&&!haveDaily)SyncCheckinWindowsTask();
     else if(!scheduleBook.AutoCheckin&&File.Exists(Path.Combine(DataRoot(),CheckinTaskFile)))SyncCheckinWindowsTask();
     bool needMain=scheduleBook.LaunchWhenClosed&&scheduleBook.Plans.Exists(p=>p.Enabled);
     if(needMain&&!haveMain)
      ScheduleBook.UpdateWindowsTask(scheduleBook,DataRoot(),Application.ExecutablePath);
     else if(!needMain&&File.Exists(Path.Combine(DataRoot(),"windows-task.xml")))
      ScheduleBook.UpdateWindowsTask(scheduleBook,DataRoot(),Application.ExecutablePath);
     if(reconcileAllWindowsTasks){
      reconcileAllWindowsTasks=false;
      ReconcileDisabledWindowsTasksAsync();
     }
    }
    if(utcNow>=harvestRegistrationRetryUtc)SyncHarvestWindowsTask();
    if(scheduleBook.AutoCheckin&&utcNow>=checkinRegistrationRetryUtc)SyncCheckinWindowsTask();
    if(utcNow>=nextTrayUpdateUtc){nextTrayUpdateUtc=utcNow.AddSeconds(1);UpdateTrayStatus(utcNow);}
    if(dockHost!=0&&!DockWindow.IsWindow(new IntPtr(dockHost)))await UndockAccount();
    if(scheduleBook.CollectDue(now))SaveSchedule();
    bool expired=false;for(int n=scheduleBook.Pending.Count-1;n>=0;n--)if(scheduleBook.Pending[n].Expired(now)){AddLog(scheduleBook.Pending[n].Name+"等待超时，本轮跳过。",YellowColor);scheduleBook.Pending.RemoveAt(n);expired=true;}if(expired)SaveSchedule();
    if(scheduleActive){
     if(scheduledStepUntil!=DateTime.MinValue&&now>=scheduledStepUntil&&AnyTaskRunning()){
      scheduledStepUntil=DateTime.MinValue;
      var timedStep=activeSchedule.Steps[scheduleBook.Checkpoint.NextStep-1];
      if(timedStep.Task!="autoMine"&&timedStep.Task!="push"&&timedStep.Task!="runeLoop")MarkScheduledStepForReview();
      await StopCurrentTasksAsync();return;
     }
     if(AnyTaskRunning())return;
     scheduledStepUntil=DateTime.MinValue;
     var checkpoint=scheduleBook.Checkpoint;
     if(checkpoint.StepInFlight){
      bool needsReview=scheduledStepPage!=pageGeneration||scheduledStepNeedsReview;
      checkpoint.StepInFlight=false;
      if(needsReview)checkpoint.NeedsReview++;
      try{SaveSchedule();}catch{checkpoint.StepInFlight=true;if(needsReview)checkpoint.NeedsReview--;throw;}
      if(needsReview)AddLog(activeSchedule.Name+" · "+activeSchedule.Steps[checkpoint.NextStep-1]+"未完整执行，结算待核对。",YellowColor);
     }
     if(checkpoint.NextStep>=activeSchedule.Steps.Count){
      scheduleBook.Checkpoint=null;
      try{SaveSchedule();}catch{scheduleBook.Checkpoint=checkpoint;throw;}
      int review=checkpoint.NeedsReview;
      AddLog(activeSchedule.Name+(review==0?"队列执行完成。":"剩余步骤结束，"+review+" 项中断步骤待核对。"),review==0?GreenColor:YellowColor);
      scheduleActive=false;activeSchedule=null;
      scheduledPlanFinished=true;
      nextScheduleProbeUtc=DateTime.MinValue;
      return;
     }
     if(!coreReady||utcNow<nextScheduleProbeUtc)return;
     nextScheduleProbeUtc=utcNow.AddSeconds(1);
     int stepGeneration=taskGeneration, stepPage=pageGeneration;
     string stepAccount=await ReadScheduleAccountAsync();
     if(stepGeneration!=taskGeneration||stepPage!=pageGeneration||AnyTaskRunning()||scheduleBook.Checkpoint!=checkpoint)return;
     if(stepAccount!=checkpoint.Account)return;
     var step=activeSchedule.Steps[checkpoint.NextStep];
     // Persist a shared slot and the in-flight step atomically. Never replay an uncertain write.
     bool sharedSlot=step.Task=="daily"&&scheduleBook.CheckinDue(utcNow)&&SharesCheckinSlot(activeSchedule,utcNow);
     long previousSlot=scheduleBook.LastCheckinSlot;
     if(sharedSlot)scheduleBook.LastCheckinSlot=ScheduleBook.CheckinSlotUtc(utcNow).Ticks;
     checkpoint.NextStep++;checkpoint.StepInFlight=true;scheduledStepPage=pageGeneration;scheduledStepNeedsReview=false;
     try{SaveSchedule();}catch{scheduleBook.LastCheckinSlot=previousSlot;checkpoint.NextStep--;checkpoint.StepInFlight=false;throw;}
     AddLog(activeSchedule.Name+"："+step,BlueColor);
     if(step.Minutes>0)scheduledStepUntil=now.AddMinutes(step.Minutes);
     scheduledIdleCloseAtUtc=DateTime.MaxValue;
     try{
      if(sharedSlot)await StartDailyAsync(false,scheduledCheckin:true);
      else await StartAssistantTaskAsync(step.Task);
     }catch{MarkScheduledStepForReview();throw;}
     return;
    }
    if(!coreReady||AnyTaskRunning()||utcNow<nextScheduleProbeUtc)return;
    if(!restoreScheduleCheckpoint&&scheduleBook.Pending.Count==0&&scheduleBook.DueHarvest(utcNow)==null&&!scheduleBook.CheckinDue(utcNow)){
     CloseFinishedSchedule();return;
    }
    scheduledIdleCloseAtUtc=DateTime.MaxValue;
    nextScheduleProbeUtc=utcNow.AddSeconds(3);
    if(webView.CoreWebView2.IsSuspended) KeepPageRunning();
    int generation=taskGeneration, page=pageGeneration;
    string account=await ReadScheduleAccountAsync();
    if(generation!=taskGeneration||page!=pageGeneration||AnyTaskRunning()||string.IsNullOrEmpty(account)||account=="0")return;
    if(restoreScheduleCheckpoint){
     var checkpoint=scheduleBook.Checkpoint;
     if(checkpoint.Account!=account)return;
     if(checkpoint.StepInFlight){
      checkpoint.StepInFlight=false;checkpoint.NeedsReview++;
      try{SaveSchedule();}catch{checkpoint.StepInFlight=true;checkpoint.NeedsReview--;throw;}
      AddLog(checkpoint.Run.Name+" · "+checkpoint.Run.Steps[checkpoint.NextStep-1]+"中途断开，结算待核对。",YellowColor);
     }
     restoreScheduleCheckpoint=false;activeSchedule=checkpoint.Run;scheduleActive=true;
     AddLog(activeSchedule.Name+"已恢复定时断点。",BlueColor);
     return;
    }
    if(!string.IsNullOrEmpty(account)&&account!="0"&&scheduleBook.CheckinDue(utcNow)
     &&!scheduleBook.Pending.Exists(run=>SharesCheckinSlot(run,utcNow))){
     long previous=scheduleBook.LastCheckinSlot;
     scheduleBook.LastCheckinSlot=ScheduleBook.CheckinSlotUtc(utcNow).Ticks;
     try{SaveSchedule();}catch{scheduleBook.LastCheckinSlot=previous;throw;}
     AddLog("自动签到时段已到，开始一键日常。",BlueColor);
     await StartDailyAsync(false,scheduledCheckin:true);
     return;
    }
    var harvest=scheduleBook.DueHarvest(utcNow,account);
    if(harvest!=null&&(scheduleBook.Pending.Count==0||harvest.DueUtc<=scheduleBook.Pending[0].Due.ToUniversalTime())){
     nextScheduleProbeUtc=utcNow.AddSeconds(15);
     AddLog(harvest.Label+(harvest.Task=="refine"?"到点，核对游戏过热度。":"到点，开始收取并安排下一轮。"),BlueColor);
     if(harvest.Task=="mine"||harvest.Task=="refine"){
      // Leave a recovery time if login drops or a server read never returns.
      var previousDue=harvest.DueUtc;
      harvest.DueUtc=utcNow.AddMinutes(15);
      try{SaveSchedule();}catch{harvest.DueUtc=previousDue;throw;}
      SyncHarvestWindowsTask();
      if(harvest.Task=="mine")await StartMineAsync(true);
      else await StartDailyAsync(false,refineFollowup:true);
     }else {
      // Consume this account's expired trip before dispatch. Only a new
      // in-transit receipt can schedule a subsequent pickup.
      scheduleBook.Harvest.Remove(harvest);
      try { SaveSchedule(); } catch { scheduleBook.Harvest.Add(harvest); throw; }
      SyncHarvestWindowsTask();
      await StartDailyAsync(true);
     }
     return;
    }
    if(scheduleBook.Pending.Count==0){CloseFinishedSchedule();return;}
    var pending = scheduleBook.Pending[0];
    scheduleBook.Pending.RemoveAt(0);
    scheduleBook.Checkpoint=new ScheduleCheckpoint{Run=pending,Account=account};
    try { SaveSchedule(); }
    catch
    {
     scheduleBook.Checkpoint=null;
     scheduleBook.Pending.Insert(0, pending);
     throw;
    }
    activeSchedule = pending;
    scheduleActive = true;
   }catch(Exception ex){AddLog("任务队列："+ex.Message,YellowColor);}
   finally{scheduleBusy=false;}
  }
  private async Task<string> ReadScheduleAccountAsync(){
   if(injectedPage!=pageGeneration)return "";
   object account = await InvokeCreatorDecodedAsync("harvest_account", null);
   var state = account as Dictionary<string,object>;
   if(state == null)return account as string ?? "";
   return GetBool(state,"ready") ? GetString(state,"userId") : "";
  }
  private async Task StartAssistantTaskAsync(string id){
   switch(id){case "daily":await StartDailyAsync(false);break;case "arena":BtnArena_Click(this,EventArgs.Empty);break;case "void":BtnVoid_Click(this,EventArgs.Empty);break;case "mine":await StartMineAsync(false);break;
    case "workshop":await StartWorkshopAsync("both");break;case "collect":await StartWorkshopAsync("collect");break;case "produce":await StartWorkshopAsync("produce");break;case "guild":await StartGuildAsync(GetNumberOption("guildBossCount",3));break;
    case "rune":await StartGrowthAsync("rune",false);break;case "runeLoop":await StartGrowthAsync("rune",true);break;case "destiny":await StartGrowthAsync("destiny");break;case "miningBoss":await StartGrowthAsync("miningBoss");break;case "orepacks":await StartGrowthAsync("orepacks");break;case "push":await StartGrowthAsync("push");break;
    case "exchange":await StartVoidExchangeAsync();break;case "autoMine":BtnMain_Click(this,EventArgs.Empty);break;default:throw new ArgumentException("未知助手任务");
   }
  }
  private async Task StopCurrentTasksAsync(){
#if TEST_PVP_EDITION
   CancelTestPvpWork();
#endif
   switch(activeTask){
    case AssistantTaskKind.Daily:StopDaily();break;
    case AssistantTaskKind.Arena:StopArena();break;
    case AssistantTaskKind.Void:StopVoid();break;
    case AssistantTaskKind.Mine:StopMine();break;
    case AssistantTaskKind.Workshop:StopWorkshop();break;
    case AssistantTaskKind.GuildBoss:StopGuild();break;
    case AssistantTaskKind.Growth:StopGrowth();break;
    case AssistantTaskKind.VoidExchange:StopVoidExchange();break;
   }
   if(lastRunning||startRequested)await StopAutomationAsync();
  }
  private void CancelScheduledQueue(){scheduleActive=false;activeSchedule=null;restoreScheduleCheckpoint=false;scheduledStepUntil=DateTime.MinValue;scheduleBook.Checkpoint=null;scheduleBook.Pending.Clear();if(!previewMode)SaveSchedule();}
  private async void BtnScheduleOptions_Click(object sender,EventArgs e){
   await OpenUnifiedSettingsAsync("schedule");
  }
  private string PlanDefinition(SchedulePlan p){var clone=json.Deserialize<SchedulePlan>(json.Serialize(p));clone.Cursor=null;return json.Serialize(clone);}
 }
}
