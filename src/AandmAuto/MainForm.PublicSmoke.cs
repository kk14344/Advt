using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace AandmAuto
{
    internal sealed partial class MainForm
    {
        private async Task RunPublicStartupSmokeAsync()
        {
            pollTimer.Stop();dailyTaskTimer.Stop();autoLoginEnabled=false;
            var watch=Stopwatch.StartNew();string probe="null";bool ready=false;bool captured=false;bool sceneReady=false;double coreSeconds=0;
            int backgroundTicks=0;bool backgroundRunning=false;
            string startupResources="null";
            try
            {
                while(watch.Elapsed.TotalSeconds<75)
                {
                    await Task.Delay(500);
                    probe=await ExecuteScriptAsync("(function(){var a=window.__MWA_APP;var r=!!(a&&a.ready());var ls=r?a.runCmd('login_state',{}):null;return {ready:r,api:!!a,scene:ls&&ls.phase?(ls.phase==='ready'?'world':'login'):null,enabled:!!(a&&a.getConfig().enabled),canvas:document.querySelectorAll('canvas').length};})()");
                    var state=json.Deserialize<Dictionary<string,object>>(probe);
                    ready=GetBool(state,"ready");
                    if(ready && coreSeconds==0)coreSeconds=watch.Elapsed.TotalSeconds;
                    object scene;sceneReady=state.TryGetValue("scene",out scene) && scene!=null && !string.IsNullOrEmpty(Convert.ToString(scene));
                    if(ready && sceneReady)break;
                }
                if(ready && sceneReady && Environment.GetEnvironmentVariable("AANDM_LOGIN_IDLE_SMOKE") == "1")
                {
                    await TestIdleLoginPresentationAsync();
                    Close();
                    return;
                }
                if(ready)
                {
                    startupResources=await ExecuteScriptAsync("(function(){var p=performance.getEntriesByType('resource').filter(function(e){return new URL(e.name).pathname.indexOf('/assets-bootstrap/part.')===0});return {requests:p.length,transferredBytes:p.reduce(function(n,e){return n+e.transferSize},0),decodedBytes:p.reduce(function(n,e){return n+e.decodedBodySize},0)}})()");
                    int beforeFrames=GetInt(json.Deserialize<Dictionary<string,object>>(await ExecuteScriptAsync("(function(){var s=window.__MWA_BACKGROUND&&window.__MWA_BACKGROUND.getStats?window.__MWA_BACKGROUND.getStats():{};return {frames:(s.nativeFrames||0)+(s.fallbackFrames||0)};})()")),"frames");
                    WindowState=System.Windows.Forms.FormWindowState.Minimized;KeepPageRunning();
                    await Task.Delay(15000);
                    int afterFrames=GetInt(json.Deserialize<Dictionary<string,object>>(await ExecuteScriptAsync("(function(){var s=window.__MWA_BACKGROUND&&window.__MWA_BACKGROUND.getStats?window.__MWA_BACKGROUND.getStats():{};return {frames:(s.nativeFrames||0)+(s.fallbackFrames||0)};})()")),"frames");
                    // Idle minimized Creator pages intentionally throttle fallback frames to ~400ms (up to ~37/15s).
                    backgroundTicks=Math.Max(0,afterFrames-beforeFrames);backgroundRunning=backgroundTicks>=12;
                    WindowState=System.Windows.Forms.FormWindowState.Normal;
                    await Task.Delay(1500);
                    using(var stream=File.Create(Path.Combine(DataRoot(),"public-login-preview.png")))
                        await webView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
                    captured=true;
                }
            }
            catch(Exception e){probe=json.Serialize(new {error=e.Message});}
            File.WriteAllText(Path.Combine(DataRoot(),"public-game-check.json"),json.Serialize(new {
                result=ready&&sceneReady&&captured&&backgroundRunning?"passed":"incomplete",coreReady=ready,captured=captured,sceneReady=sceneReady,
                realEngineBackgroundTicks=backgroundTicks,realEngineBackgroundRunning=backgroundRunning,backgroundSeconds=15,
                coreSeconds=Math.Round(coreSeconds,2),seconds=Math.Round(watch.Elapsed.TotalSeconds,2),probe=probe,
                resourceTiming=json.DeserializeObject(startupResources),
                hostCache=bootstrapAssets==null?null:new {
                    hits=bootstrapAssets.Hits,misses=bootstrapAssets.Misses,stored=bootstrapAssets.Saved,
                    eligible=bootstrapAssets.EligibleResponses,errors=bootstrapAssets.ReadErrors,rejected=bootstrapAssets.RejectedBodies},
                noAccountLoaded=true,noLoginPerformed=true,noTaskStarted=true
            }),Encoding.UTF8);
            Close();
        }
        private async Task TestIdleLoginPresentationAsync()
        {
            gameSnapshotReady = true;
            var core = webView.CoreWebView2;
            var watch = Stopwatch.StartNew();
            WindowState = FormWindowState.Minimized;
            while (!core.IsSuspended && watch.ElapsedMilliseconds < 42000)
                await Task.Delay(250);
            bool slept = core.IsSuspended;
            long sleepAfterMs = watch.ElapsedMilliseconds;
            WindowState = FormWindowState.Normal;
            KeepPageRunning();
            watch.Restart();
            while (core.IsSuspended && watch.ElapsedMilliseconds < 3000)
                await Task.Delay(50);
            bool restored = !core.IsSuspended && ControllerIsVisible();
            var loginState = NormalizeCreatorLoginState(await InvokeCreatorDecodedAsync("login_state", null) as Dictionary<string, object>);
            string scene = loginState == null ? "" : GetString(loginState, "scene");
            File.WriteAllText(Path.Combine(DataRoot(), "public-login-idle-check.json"), json.Serialize(new
            {
                result = slept && restored && scene == "login" ? "passed" : "failed",
                slept, restored, scene, sleepAfterMs, restoreMs = watch.ElapsedMilliseconds
            }), Encoding.UTF8);
        }

    }
}
