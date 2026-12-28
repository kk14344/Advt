using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace AandmAuto
{
    internal sealed partial class MainForm
    {
        private readonly HashSet<string> contractCaptures = new HashSet<string>();
        private readonly Queue<Dictionary<string, object>> contractCaptureQueue = new Queue<Dictionary<string, object>>();
        private bool contractCaptureBusy;
        private readonly HashSet<string> savedContractCaptures = new HashSet<string>();

        private Task<string> AckContractCapture(Dictionary<string, object> item)
        {
            return webView.CoreWebView2.ExecuteScriptAsync("window.__MWA_CAPTURE_ACK&&window.__MWA_CAPTURE_ACK(" + json.Serialize(GetString(item,"generation")) + "," + GetInt(item,"id") + ")");
        }

        // A minimized host may never produce a preview frame. Read the game's own
        // canvas directly after drawing, before the WebGL buffer is discarded.
        private const string CaptureCanvasScript = @"new Promise(function(resolve){
            var c=window.__MWA_CREATOR, cc=c && c.getCc && c.getCc(), director=cc && cc.director;
            var canvas=cc && cc.game && cc.game.canvas || document.getElementById('GameCanvas');
            if(!canvas || !canvas.width || !canvas.height){resolve('');return;}
            var event=cc && cc.Director && cc.Director.EVENT_AFTER_DRAW, settled=false;
            function finish(){
                if(settled)return;
                settled=true;
                clearTimeout(deadline);
                if(event && director && director.off) director.off(event,finish);
                try { resolve(canvas.toDataURL('image/png')); } catch(e){ resolve(''); }
            }
            var deadline=setTimeout(finish,850);
            if(event && director && director.once) director.once(event,finish);
            else finish();
        })";

        private async Task<byte[]> ReadContractCanvasAsync()
        {
            try
            {
                var parameters = new { expression = CaptureCanvasScript, awaitPromise = true, returnByValue = true };
                var capture = webView.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", json.Serialize(parameters));
                await ObserveRuntimeCall(capture);
                var response = json.Deserialize<Dictionary<string, object>>(await capture);
                string data = GetString(response["result"] as Dictionary<string, object>, "value");
                const string prefix = "data:image/png;base64,";
                if (!data.StartsWith(prefix, StringComparison.Ordinal)) return null;
                byte[] png = Convert.FromBase64String(data.Substring(prefix.Length));
                using (var stream = new MemoryStream(png, false))
                using (var bitmap = new System.Drawing.Bitmap(stream))
                {
                    // Never acknowledge an empty or cleared graphics buffer.
                    int first = bitmap.GetPixel(0, 0).ToArgb();
                    for (int y = 1; y < 12; ++y)
                        for (int x = 1; x < 12; ++x)
                            if (bitmap.GetPixel(x * bitmap.Width / 12, y * bitmap.Height / 12).ToArgb() != first) return png;
                }
            }
            catch (Exception) { /* Keep the capture unacknowledged until a frame is available. */ }
            return null;
        }

        private async void ContractCaptureReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                var data = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
                if (data == null || GetString(data, "type") != "contractStone" || GetInt(data, "amount") <= 0) return;
                string key = GetString(data, "generation") + ":" + GetInt(data, "id");
                if (!contractCaptures.Add(key))
                {
                    if (savedContractCaptures.Contains(key)) await AckContractCapture(data);
                    return;
                }
                data["capturePage"] = pageGeneration;
                contractCaptureQueue.Enqueue(data);
                if (contractCaptureBusy) return;
                contractCaptureBusy = true;
                try
                {
                    while (contractCaptureQueue.Count > 0)
                    {
                        var item = contractCaptureQueue.Dequeue();
                        string itemKey = GetString(item, "generation") + ":" + GetInt(item, "id");
                        string target = null;
                        try
                        {
                            if (GetInt(item, "capturePage") != pageGeneration) { contractCaptures.Remove(itemKey); continue; }
                            bool minimized = IsMinimizedOrHostMinimized();
                            byte[] image = minimized ? await ReadContractCanvasAsync() : null;
                            if (minimized && image == null) throw new InvalidDataException("游戏画布还没有可保存的画面。");
                            if (GetInt(item, "capturePage") != pageGeneration) { contractCaptures.Remove(itemKey); continue; }
                            string folder = Environment.GetEnvironmentVariable("AANDM_CAPTURE_DIR");
                            if (string.IsNullOrEmpty(folder)) folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "冒险与挖矿-契约石截图");
                            Directory.CreateDirectory(folder);
                            string name = "契约石_" + DateTime.Now.ToString("yyyyMMdd_HHmmss_fff") + "_x" + GetInt(item,"amount") + "_" + Guid.NewGuid().ToString("N").Substring(0,6) + ".png";
                            string path = Path.Combine(folder, name);
                            using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                            {
                                target = path;
                                if (image != null) await stream.WriteAsync(image, 0, image.Length);
                                else await webView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
                                if (stream.Length < 33 || GetInt(item, "capturePage") != pageGeneration)
                                    throw new InvalidDataException("截图未完成或游戏页面已更换。");
                            }
                            savedContractCaptures.Add(itemKey);
                            await AckContractCapture(item);
                            AddLog("契约石×" + GetInt(item,"amount") + "，截图已保存：" + target, BlueColor);
                        }
                        catch
                        {
                            if (!savedContractCaptures.Contains(itemKey))
                            {
                                contractCaptures.Remove(itemKey);
                                try { if (target != null && File.Exists(target)) File.Delete(target); } catch { }
                            }
                            AddLog("契约石截图暂未保存，将自动重试。", RedColor);
                        }
                    }
                }
                finally { contractCaptureBusy = false; }
            }
            catch { }
        }
    }
}
