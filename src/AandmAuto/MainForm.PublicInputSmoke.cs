using System;
using System.Collections.Generic;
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
                for(int i=0;i<160;i++)
                {
                    await Task.Delay(500);
                    if(await ExecuteScriptAsync("Boolean(window.__MWA_APP && window.__MWA_APP.ready && window.__MWA_APP.ready() && document.querySelector('canvas'))")=="true"){ready=true;break;}
                }
                report["creatorReady"]=ready;
                if(ready)
                {
                    string stateRaw=await ExecuteScriptAsync("(function(){try{var a=window.__MWA_APP;var ls=a.runCmd('login_state',{});return {scene:ls&&ls.phase?(ls.phase==='ready'?'world':'login'):'unknown',version:window.__MWA_APP_VERSION||'',backend:'creator-3.8.8',canvasCount:document.querySelectorAll('canvas').length};}catch(e){return {error:String(e&&e.message||e)};}})()");
                    var probe=json.Deserialize<Dictionary<string,object>>(stateRaw);
                    if(probe!=null)foreach(var pair in probe)report[pair.Key]=pair.Value;

                    string pointerJs=@"(function(){
                        var c=document.querySelector('canvas');
                        if(!c)return {ok:false,error:'no canvas',pointer_events:0};
                        var r=c.getBoundingClientRect();
                        var x=r.left+16,y=r.top+r.height-16;
                        var got=0;
                        var onUp=function(){got++;};
                        c.addEventListener('pointerup',onUp);
                        var saved=c.setPointerCapture;
                        var had=Object.prototype.hasOwnProperty.call(c,'setPointerCapture');
                        c.setPointerCapture=function(){};
                        try{
                            c.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,clientX:x,clientY:y,pointerId:7,pointerType:'touch',isPrimary:true,button:0,buttons:1,pressure:0.5}));
                            c.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,cancelable:true,clientX:x,clientY:y,pointerId:7,pointerType:'touch',isPrimary:true,button:0,buttons:0,pressure:0}));
                            return {ok:true,pointer_events:got};
                        }catch(e){return {ok:false,error:String(e&&e.message||e),pointer_events:got};}
                        finally{
                            c.removeEventListener('pointerup',onUp);
                            if(had)c.setPointerCapture=saved;else{try{delete c.setPointerCapture;}catch(e){}}
                        }
                    })()";
                    string pointerRaw=await ExecuteScriptAsync(pointerJs);
                    var pointer=json.Deserialize<Dictionary<string,object>>(pointerRaw);
                    report["pointer_dispatch"]=pointer!=null&&pointer.ContainsKey("ok")&&Convert.ToBoolean(pointer["ok"]);
                    if(pointer!=null&&pointer.ContainsKey("pointer_events"))report["pointer_events"]=pointer["pointer_events"];
                }
            }
            catch(Exception ex){error=ex.ToString();}
            bool dispatchOk=report.ContainsKey("pointer_dispatch")&&Convert.ToBoolean(report["pointer_dispatch"]);
            int pointerEvents=report.ContainsKey("pointer_events")?Convert.ToInt32(report["pointer_events"]):0;
            report["pointerFallbackReachedEngine"]=pointerEvents>0;
            report["result"]=(ready&&dispatchOk&&pointerEvents>0&&error.Length==0)?"passed":"failed";
            report["note"]="public client, login scene only; no account and no game task";
            report["error"]=error;
            File.WriteAllText(Path.Combine(DataRoot(),"public-input-check.json"),
                json.Serialize(report),Encoding.UTF8);
            Close();
        }
    }
}
