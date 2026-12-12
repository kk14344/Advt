using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;

namespace AandmAuto
{
    internal sealed partial class MainForm
    {
        // Reads the public Creator 3.8.8 client (login screen only, no account) and checks
        // that the Creator bridge is ready and canvas pointer dispatch works cleanly without
        // setPointerCapture faults. This is input-path evidence, not a mining/refine run.
        private async Task RunPublicInputSmokeAsync()
        {
            pollTimer.Stop();dailyTaskTimer.Stop();autoLoginEnabled=false;
            var report=new Dictionary<string,object>();
            string error="";
            bool ready=false;
            try
            {
                var watch=Stopwatch.StartNew();
                while(watch.Elapsed.TotalSeconds<80)
                {
                    await Task.Delay(500);
                    if(injectedPage!=pageGeneration)continue;
                    try
                    {
                        if(await ExecuteScriptAsync("Boolean(window.__MWA_APP && window.__MWA_APP.ready && window.__MWA_APP.ready() && document.querySelector('canvas'))")=="true"){ready=true;break;}
                    }
                    catch(TimeoutException)
                    {
                        // A busy renderer may still be completing page startup; retry
                        // until the public client responds or the overall wait expires.
                    }
                }
                if(!ready)throw new TimeoutException("等待公开页面脚本就绪超时");
                report["creatorReady"]=ready;
                if(ready)
                {
                    string stateRaw=await ExecuteScriptAsync("(function(){try{var a=window.__MWA_APP;var ls=a.runCmd('login_state',{});return {scene:ls&&ls.phase?(ls.phase==='ready'?'world':'login'):'unknown',version:window.__MWA_APP_VERSION||'',backend:'creator-3.8.8',canvasCount:document.querySelectorAll('canvas').length};}catch(e){return {error:String(e&&e.message||e)};}})()");
                    var probe=json.Deserialize<Dictionary<string,object>>(stateRaw);
                    if(probe!=null)foreach(var pair in probe)report[pair.Key]=pair.Value;

                    // Send browser mouse input at viewport coordinates so overlays participate in hit testing.
                    string sample = await ExecuteScriptAsync(@"(function(){
                        var c=document.querySelector('canvas'), r=c.getBoundingClientRect();
                        var x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height*0.9);
                        window.__mwaTestMouseUp=0;
                        c.addEventListener('pointerup',function(e){if(e.isTrusted && e.pointerType==='mouse') window.__mwaTestMouseUp++;},{once:true});
                        return {x:x,y:y,canvasHit:document.elementFromPoint(x,y)===c};
                    })()");
                    var point=json.Deserialize<Dictionary<string,object>>(sample);
                    report["canvasHit"]=point["canvasHit"];
                    if(Convert.ToBoolean(point["canvasHit"]) && Convert.ToString(report["scene"])=="login")
                    {
                        foreach(string eventType in new[]{"mousePressed","mouseReleased"})
                            await webView.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
                                json.Serialize(new {type=eventType,x=point["x"],y=point["y"],button="left",buttons=eventType=="mousePressed"?1:0,clickCount=1}));
                        report["pointer_events"]=Convert.ToInt32(await ExecuteScriptAsync("window.__mwaTestMouseUp"));
                        report["pointer_dispatch"]=true;
                    }
                }
            }
            catch(Exception ex){error=ex.ToString();}
            bool dispatchOk=report.ContainsKey("pointer_dispatch")&&Convert.ToBoolean(report["pointer_dispatch"]);
            int pointerEvents=report.ContainsKey("pointer_events")?Convert.ToInt32(report["pointer_events"]):0;
            report["trustedMouseUpReachedCanvas"]=pointerEvents>0;
            report["result"]=(ready&&dispatchOk&&pointerEvents>0&&error.Length==0)?"passed":"failed";
            report["note"]="public client, login scene only; no account and no game task";
            report["error"]=error;
            File.WriteAllText(Path.Combine(DataRoot(),"public-input-check.json"),
                json.Serialize(report),Encoding.UTF8);
            Close();
        }
    }
}
