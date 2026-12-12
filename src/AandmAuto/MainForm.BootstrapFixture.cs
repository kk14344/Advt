using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace AandmAuto
{
    internal sealed partial class MainForm
    {
        private async Task RunBootstrapFixtureAsync()
        {
            pollTimer.Stop();
            dailyTaskTimer.Stop();
            string failure = null, result = null;
            BootstrapAssetCache cache = null;
            object preloadSummary = null;
            try
            {
                int port = int.Parse(Environment.GetEnvironmentVariable("AANDM_BOOTSTRAP_FIXTURE_PORT"));
                var origin = new Uri("http://127.0.0.1:" + port);
                string cacheRoot = Path.Combine(AppPaths.BaseRoot, "fixture-cache");
                if (Environment.GetEnvironmentVariable("AANDM_PRELOAD_FIXTURE") == "1")
                {
                    PreloadPlan plan = await CreatorAssetPreloader.DiscoverPlanAsync(origin, cacheRoot, null, CancellationToken.None);
                    PreloadProgress last = null;
                    await CreatorAssetPreloader.RunPlanAsync(plan, 4, p => { last = p; }, CancellationToken.None);
                    preloadSummary = new
                    {
                        total = plan.TotalCount,
                        alreadyCached = plan.AlreadyCachedCount,
                        pending = plan.Pending.Count,
                        downloaded = last == null ? 0 : last.Downloaded,
                        failed = last == null ? 0 : last.Failed,
                        bytes = last == null ? 0L : last.BytesDownloaded
                    };
                }
                cache = new BootstrapAssetCache(webView.CoreWebView2, origin, cacheRoot);
                var navDone = new TaskCompletionSource<bool>();
                EventHandler<CoreWebView2NavigationCompletedEventArgs> onNav = (s, ev) => navDone.TrySetResult(true);
                webView.CoreWebView2.NavigationCompleted += onNav;
                try
                {
                    webView.CoreWebView2.Navigate(origin.AbsoluteUri);
                    await Task.WhenAny(navDone.Task, Task.Delay(12000));
                }
                finally
                {
                    webView.CoreWebView2.NavigationCompleted -= onNav;
                }
                var watch = Stopwatch.StartNew();
                while (watch.Elapsed.TotalSeconds < 25)
                {
                    await Task.Delay(100);
                    try
                    {
                        result = await ExecuteScriptWithTimeoutAsync("window.fixtureResult||null", 4000);
                    }
                    catch (TimeoutException)
                    {
                        // A busy WebView2 renderer during cold startup may stall an early
                        // script probe; retry until fixtureResult settles or 25s expires.
                        continue;
                    }
                    if (!string.IsNullOrEmpty(result) && result != "null") break;
                }
                await Task.Delay(300);
                if (string.IsNullOrEmpty(result) || result == "null") failure = "Fixture timed out";
            }
            catch (Exception error) { failure = error.ToString(); }
            File.WriteAllText(Path.Combine(DataRoot(), "asset-cache-fixture.json"), json.Serialize(new {
                error=failure, data=result==null?null:json.DeserializeObject(result),
                preload=preloadSummary,
                cache=cache==null?null:new {hits=cache.Hits,saved=cache.Saved,eligible=cache.EligibleResponses,
                    errors=cache.ReadErrors,rejected=cache.RejectedBodies,misses=cache.Misses}
            }));
            Close();
        }
    }
}
