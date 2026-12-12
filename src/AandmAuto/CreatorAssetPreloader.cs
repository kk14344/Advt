using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace AandmAuto
{
    internal sealed class PreloadProgress
    {
        internal string Phase;
        internal int Total;
        internal int Cached;
        internal int Downloaded;
        internal int Failed;
        internal long BytesDownloaded;
        internal double BytesPerSecond;
        internal bool Done;

        internal int Completed { get { return Cached + Downloaded + Failed; } }
    }

    internal sealed class PreloadItem
    {
        internal int Tier;
        internal string UrlPrefix;
        internal string[] Extensions;
        internal string DirectUrl;
        internal bool IsCrossOrigin;
        internal string PrimaryCachePath;
        internal string PrimaryExtension;
    }

    internal sealed class PreloadPlan
    {
        internal Uri GameOrigin;
        internal string CacheRoot;
        internal int TotalCount;
        internal int AlreadyCachedCount;
        internal readonly List<PreloadItem> Pending = new List<PreloadItem>();
    }

    internal static class CreatorAssetPreloader
    {
        private const string Base64Chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        private const string HexChars = "0123456789abcdef";

        private static readonly Regex HtmlHashedAssetPattern = new Regex(
            @"(?:src|href)\s*=\s*[""']([^""'#?]+\.[a-f0-9]{5,64}\.(?:js|css|json))[""']",
            RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);

        private static readonly Regex IndexJsPattern = new Regex(
            @"(?:\./)?(index\.[a-f0-9]{5,64}\.js)", RegexOptions.CultureInvariant);

        private static readonly Regex AppJsPattern = new Regex(
            @"(?:\./)?(application\.[a-f0-9]{5,64}\.js)", RegexOptions.CultureInvariant);

        private static readonly Regex SettingsJsonPattern = new Regex(
            @"(?:\./)?(src/settings\.[a-f0-9]{5,64}\.json)", RegexOptions.CultureInvariant);

        private static readonly Regex ImportMapCcPattern = new Regex(
            @"""cc""\s*:\s*""([^""\\]+\.[a-f0-9]{5,64}\.js)""", RegexOptions.CultureInvariant);

        private static readonly string[] ImageExts = new[] { ".png", ".jpg", ".webp" };
        private static readonly string[] AudioExts = new[] { ".mp3", ".ogg", ".wav" };
        private static readonly string[] FontExts = new[] { ".ttf", ".otf" };

        private sealed class DownloadResult
        {
            internal int StatusCode;
            internal byte[] Body;
            internal string ContentType;
            internal string AllowOrigin;
        }

        internal static void ConfigureNetworking()
        {
            try
            {
                ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; // Tls12
            }
            catch { }
            try
            {
                if (ServicePointManager.DefaultConnectionLimit < 32)
                {
                    ServicePointManager.DefaultConnectionLimit = 32;
                }
            }
            catch { }
        }

        internal static string DecodeCreatorUuid(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return raw;
            string suffix = "";
            int at = raw.IndexOf('@');
            string core = raw;
            if (at >= 0)
            {
                core = raw.Substring(0, at);
                suffix = raw.Substring(at);
            }
            if (core.Length != 22) return raw;

            var hex = new char[32];
            hex[0] = core[0];
            hex[1] = core[1];
            int outPos = 2;
            for (int i = 2; i < 22; i += 2)
            {
                int lhs = Base64Chars.IndexOf(core[i]);
                int rhs = Base64Chars.IndexOf(core[i + 1]);
                if (lhs < 0 || rhs < 0) return raw;
                hex[outPos++] = HexChars[lhs >> 2];
                hex[outPos++] = HexChars[((lhs & 3) << 2) | (rhs >> 4)];
                hex[outPos++] = HexChars[rhs & 0xF];
            }
            string s = new string(hex);
            return s.Substring(0, 8) + "-" + s.Substring(8, 4) + "-" + s.Substring(12, 4) + "-" +
                s.Substring(16, 4) + "-" + s.Substring(20, 12) + suffix;
        }

        internal static async Task<PreloadPlan> DiscoverPlanAsync(
            Uri gameOrigin, string cacheRoot, Action<string> onPhase, CancellationToken ct)
        {
            ConfigureNetworking();
            var plan = new PreloadPlan { GameOrigin = gameOrigin, CacheRoot = cacheRoot };
            var seenKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };

            if (onPhase != null) onPhase("正在连接服务器获取资源清单…");
            DownloadResult htmlRes = await FetchAsync(gameOrigin, gameOrigin, ct);
            if (htmlRes == null || htmlRes.StatusCode != 200 || htmlRes.Body == null)
            {
                throw new IOException("无法读取游戏首页清单");
            }
            string html = Encoding.UTF8.GetString(htmlRes.Body);

            // 1. Origin boot assets from index.html
            string importMapPath = null;
            foreach (Match m in HtmlHashedAssetPattern.Matches(html))
            {
                string rel = m.Groups[1].Value.TrimStart('.', '/');
                AddDirectItem(plan, seenKeys, new Uri(gameOrigin, "/" + rel), 1);
                if (rel.IndexOf("import-map.", StringComparison.OrdinalIgnoreCase) >= 0) importMapPath = rel;
            }

            string indexJsPath = MatchGroup(IndexJsPattern, html);
            if (string.IsNullOrEmpty(indexJsPath))
            {
                // Not a Cocos Creator 3.8.8 origin (e.g. legacy client) -> nothing to preload.
                return plan;
            }
            Uri indexUri = new Uri(gameOrigin, "/" + indexJsPath.TrimStart('/'));
            byte[] indexBytes = await FetchAndCacheDirectAsync(gameOrigin, cacheRoot, indexUri, ct);
            if (indexBytes != null) MarkTracked(plan, seenKeys, indexUri, true);

            if (!string.IsNullOrEmpty(importMapPath))
            {
                Uri mapUri = new Uri(gameOrigin, "/" + importMapPath);
                byte[] mapBytes = await FetchAndCacheDirectAsync(gameOrigin, cacheRoot, mapUri, ct);
                if (mapBytes != null)
                {
                    MarkTracked(plan, seenKeys, mapUri, true);
                    string mapText = Encoding.UTF8.GetString(mapBytes);
                    string ccRel = MatchGroup(ImportMapCcPattern, mapText);
                    if (!string.IsNullOrEmpty(ccRel))
                    {
                        Uri ccUri = new Uri(mapUri, ccRel);
                        AddDirectItem(plan, seenKeys, ccUri, 1);
                    }
                }
            }

            string appJsPath = indexBytes == null ? null : MatchGroup(AppJsPattern, Encoding.UTF8.GetString(indexBytes));
            byte[] appBytes = null;
            if (!string.IsNullOrEmpty(appJsPath))
            {
                Uri appUri = new Uri(gameOrigin, "/" + appJsPath.TrimStart('/'));
                appBytes = await FetchAndCacheDirectAsync(gameOrigin, cacheRoot, appUri, ct);
                if (appBytes != null) MarkTracked(plan, seenKeys, appUri, true);
            }

            string settingsPath = appBytes == null ? null : MatchGroup(SettingsJsonPattern, Encoding.UTF8.GetString(appBytes));
            if (string.IsNullOrEmpty(settingsPath)) return plan;

            Uri settingsUri = new Uri(gameOrigin, "/" + settingsPath.TrimStart('/'));
            byte[] settingsBytes = await FetchAndCacheDirectAsync(gameOrigin, cacheRoot, settingsUri, ct);
            if (settingsBytes == null) return plan;
            MarkTracked(plan, seenKeys, settingsUri, true);

            var settings = json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(settingsBytes));
            if (settings == null) return plan;

            // 2. Scripting chunk packages (e.g. ../src/chunks/bundle.xxxxx.js)
            var scripting = GetDict(settings, "scripting");
            var scriptPkgs = GetList(scripting, "scriptPackages");
            if (scriptPkgs != null)
            {
                foreach (object pkg in scriptPkgs)
                {
                    string rel = Convert.ToString(pkg) ?? "";
                    if (rel.Length == 0) continue;
                    Uri pkgUri;
                    if (Uri.TryCreate(settingsUri, rel, out pkgUri))
                    {
                        AddDirectItem(plan, seenKeys, pkgUri, 1);
                    }
                }
            }

            // 3. Bundles (internal, main, resources) from settings.assets
            var assets = GetDict(settings, "assets");
            if (assets == null) return plan;
            string serverUrl = Convert.ToString(GetObj(assets, "server")) ?? "";
            Uri cdnBase = null;
            if (serverUrl.Length > 0 && Uri.TryCreate(serverUrl, UriKind.Absolute, out cdnBase))
            {
                BootstrapAssetCache.RecordPersistedCdnOrigin(gameOrigin, cacheRoot, cdnBase);
            }

            var remoteSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var remoteList = GetList(assets, "remoteBundles");
            if (remoteList != null)
            {
                foreach (object b in remoteList)
                {
                    string bn = Convert.ToString(b) ?? "";
                    if (bn.Length > 0) remoteSet.Add(bn);
                }
            }

            var bundleVers = GetDict(assets, "bundleVers");
            if (bundleVers == null) return plan;

            if (onPhase != null) onPhase("正在解析资源索引表…");
            foreach (var kv in bundleVers)
            {
                ct.ThrowIfCancellationRequested();
                string bundle = kv.Key;
                string ver = Convert.ToString(kv.Value) ?? "";
                if (string.IsNullOrEmpty(bundle) || string.IsNullOrEmpty(ver)) continue;

                Uri bundleBase = (cdnBase != null && remoteSet.Contains(bundle))
                    ? new Uri(cdnBase, "remote/" + bundle + "/")
                    : new Uri(gameOrigin, "/assets/" + bundle + "/");

                Uri indexBundleUri = new Uri(bundleBase, "index." + ver + ".js");
                AddDirectItem(plan, seenKeys, indexBundleUri, 1);

                Uri configUri = new Uri(bundleBase, "config." + ver + ".json");
                byte[] cfgBytes = await FetchAndCacheDirectAsync(gameOrigin, cacheRoot, configUri, ct);
                if (cfgBytes == null) continue;
                MarkTracked(plan, seenKeys, configUri, true);

                ParseBundleConfig(plan, seenKeys, json, bundleBase, cfgBytes);
            }

            // Sort pending by Tier: 1 (boot & data/tables) -> 2 (import JSONs) -> 3 (native images/audio/fonts)
            plan.Pending.Sort(delegate(PreloadItem a, PreloadItem b) { return a.Tier.CompareTo(b.Tier); });
            return plan;
        }

        private static void ParseBundleConfig(
            PreloadPlan plan, HashSet<string> seenKeys, JavaScriptSerializer json, Uri bundleBase, byte[] cfgBytes)
        {
            Dictionary<string, object> cfg;
            try
            {
                cfg = json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(cfgBytes));
            }
            catch { return; }
            if (cfg == null) return;

            var uuids = GetList(cfg, "uuids");
            var types = GetList(cfg, "types");
            var paths = GetDict(cfg, "paths");
            var versions = GetDict(cfg, "versions");
            if (uuids == null || versions == null) return;

            string importBase = Convert.ToString(GetObj(cfg, "importBase")) ?? "import";
            string nativeBase = Convert.ToString(GetObj(cfg, "nativeBase")) ?? "native";
            if (importBase.Length == 0) importBase = "import";
            if (nativeBase.Length == 0) nativeBase = "native";

            // Map uuid index -> (assetPath, assetTypeName)
            var pathByIndex = new Dictionary<int, string>();
            var typeByIndex = new Dictionary<int, string>();
            if (paths != null)
            {
                foreach (var kv in paths)
                {
                    int idx;
                    if (!int.TryParse(kv.Key, out idx)) continue;
                    var arr = kv.Value as object[];
                    if (arr == null && kv.Value is System.Collections.ArrayList)
                    {
                        arr = ((System.Collections.ArrayList)kv.Value).ToArray();
                    }
                    if (arr == null || arr.Length == 0) continue;
                    string relPath = Convert.ToString(arr[0]) ?? "";
                    pathByIndex[idx] = relPath;
                    if (arr.Length >= 2 && types != null)
                    {
                        int typeIdx;
                        if (int.TryParse(Convert.ToString(arr[1]), out typeIdx) && typeIdx >= 0 && typeIdx < types.Length)
                        {
                            typeByIndex[idx] = Convert.ToString(types[typeIdx]) ?? "";
                        }
                    }
                }
            }

            // 1. Import JSON files (including packs and data/tables)
            var importList = GetList(versions, "import");
            if (importList != null)
            {
                for (int i = 0; i + 1 < importList.Length; i += 2)
                {
                    int idx;
                    if (!int.TryParse(Convert.ToString(importList[i]), out idx) || idx < 0 || idx >= uuids.Length) continue;
                    string hash = Convert.ToString(importList[i + 1]) ?? "";
                    string rawUuid = Convert.ToString(uuids[idx]) ?? "";
                    if (rawUuid.Length < 2 || hash.Length < 5) continue;

                    string decoded = DecodeCreatorUuid(rawUuid);
                    string folder = decoded.Substring(0, 2);
                    Uri assetUri = new Uri(bundleBase, importBase + "/" + folder + "/" + decoded + "." + hash + ".json");
                    string assetPath;
                    int tier = (pathByIndex.TryGetValue(idx, out assetPath) &&
                        assetPath.StartsWith("data/tables/", StringComparison.OrdinalIgnoreCase)) ? 1 : 2;
                    AddDirectItem(plan, seenKeys, assetUri, tier);
                }
            }

            // 2. Native files (images, audio, fonts)
            var nativeList = GetList(versions, "native");
            if (nativeList != null)
            {
                for (int i = 0; i + 1 < nativeList.Length; i += 2)
                {
                    int idx;
                    if (!int.TryParse(Convert.ToString(nativeList[i]), out idx) || idx < 0 || idx >= uuids.Length) continue;
                    string hash = Convert.ToString(nativeList[i + 1]) ?? "";
                    string rawUuid = Convert.ToString(uuids[idx]) ?? "";
                    if (rawUuid.Length < 2 || hash.Length < 5) continue;

                    string decoded = DecodeCreatorUuid(rawUuid);
                    string folder = decoded.Substring(0, 2);
                    string typeName;
                    typeByIndex.TryGetValue(idx, out typeName);
                    string[] exts = ImageExts;
                    if (string.Equals(typeName, "cc.AudioClip", StringComparison.OrdinalIgnoreCase)) exts = AudioExts;
                    else if (string.Equals(typeName, "cc.TTFFont", StringComparison.OrdinalIgnoreCase)) exts = FontExts;

                    string prefix = new Uri(bundleBase, nativeBase + "/" + folder + "/" + decoded + "." + hash).AbsoluteUri;
                    AddNativeItem(plan, seenKeys, prefix, exts);
                }
            }
        }

        private static void MarkTracked(PreloadPlan plan, HashSet<string> seenKeys, Uri uri, bool alreadyCached)
        {
            bool cross;
            string ext;
            string cachePath = BootstrapAssetCache.TryGetCreatorCachePath(plan.GameOrigin, plan.CacheRoot, uri, out cross, out ext);
            if (string.IsNullOrEmpty(cachePath)) return;
            if (!seenKeys.Add(cachePath)) return;
            plan.TotalCount++;
            if (alreadyCached) plan.AlreadyCachedCount++;
        }

        private static void AddDirectItem(PreloadPlan plan, HashSet<string> seenKeys, Uri uri, int tier)
        {
            bool cross;
            string ext;
            string cachePath = BootstrapAssetCache.TryGetCreatorCachePath(plan.GameOrigin, plan.CacheRoot, uri, out cross, out ext);
            if (string.IsNullOrEmpty(cachePath)) return;
            if (!seenKeys.Add(cachePath)) return;

            plan.TotalCount++;
            if (File.Exists(cachePath))
            {
                plan.AlreadyCachedCount++;
                return;
            }
            plan.Pending.Add(new PreloadItem
            {
                Tier = tier,
                DirectUrl = uri.AbsoluteUri,
                IsCrossOrigin = cross,
                PrimaryCachePath = cachePath,
                PrimaryExtension = ext
            });
        }

        private static void AddNativeItem(PreloadPlan plan, HashSet<string> seenKeys, string urlPrefix, string[] exts)
        {
            bool cross = false;
            string primaryExt = "";
            string primaryPath = null;
            bool alreadyCached = false;

            for (int i = 0; i < exts.Length; i++)
            {
                Uri candidate;
                if (!Uri.TryCreate(urlPrefix + exts[i], UriKind.Absolute, out candidate)) continue;
                bool c;
                string e;
                string cp = BootstrapAssetCache.TryGetCreatorCachePath(plan.GameOrigin, plan.CacheRoot, candidate, out c, out e);
                if (string.IsNullOrEmpty(cp)) continue;
                if (primaryPath == null)
                {
                    primaryPath = cp;
                    primaryExt = e;
                    cross = c;
                }
                if (File.Exists(cp))
                {
                    alreadyCached = true;
                    break;
                }
            }

            if (string.IsNullOrEmpty(primaryPath)) return;
            if (!seenKeys.Add(primaryPath)) return;

            plan.TotalCount++;
            if (alreadyCached)
            {
                plan.AlreadyCachedCount++;
                return;
            }
            plan.Pending.Add(new PreloadItem
            {
                Tier = 3,
                UrlPrefix = urlPrefix,
                Extensions = exts,
                IsCrossOrigin = cross,
                PrimaryCachePath = primaryPath,
                PrimaryExtension = primaryExt
            });
        }

        internal static async Task RunPlanAsync(
            PreloadPlan plan, int maxConcurrency, Action<PreloadProgress> onProgress, CancellationToken ct)
        {
            ConfigureNetworking();
            int concurrency = Math.Max(1, Math.Min(24, maxConcurrency));
            var queue = new ConcurrentQueue<PreloadItem>();
            for (int i = 0; i < plan.Pending.Count; i++) queue.Enqueue(plan.Pending[i]);

            int downloaded = 0;
            int cached = plan.AlreadyCachedCount;
            int failed = 0;
            long bytesTotal = 0;
            var watch = Stopwatch.StartNew();
            long lastReportMs = -500;
            object reportLock = new object();

            Action<bool> emit = delegate(bool force)
            {
                if (onProgress == null) return;
                long now = watch.ElapsedMilliseconds;
                lock (reportLock)
                {
                    if (!force && now - lastReportMs < 120) return;
                    lastReportMs = now;
                }
                int dl = Thread.VolatileRead(ref downloaded);
                int ca = Thread.VolatileRead(ref cached);
                int fa = Thread.VolatileRead(ref failed);
                long by = Interlocked.Read(ref bytesTotal);
                double sec = Math.Max(0.2, watch.Elapsed.TotalSeconds);
                string phase = force ? "预加载完成，正在进入游戏…" :
                    (dl + ca + fa < plan.TotalCount / 2 ? "正在预加载核心配置与界面资源…" : "正在预加载贴图与音频资源…");
                onProgress(new PreloadProgress
                {
                    Phase = phase,
                    Total = plan.TotalCount,
                    Cached = ca,
                    Downloaded = dl,
                    Failed = fa,
                    BytesDownloaded = by,
                    BytesPerSecond = by / sec,
                    Done = force
                });
            };

            emit(false);
            if (queue.IsEmpty)
            {
                emit(true);
                return;
            }

            var workers = new Task[concurrency];
            for (int w = 0; w < concurrency; w++)
            {
                workers[w] = Task.Run(async () =>
                {
                    PreloadItem item;
                    while (!ct.IsCancellationRequested && queue.TryDequeue(out item))
                    {
                        try
                        {
                            long got = await DownloadItemAsync(plan, item, ct);
                            if (got > 0)
                            {
                                Interlocked.Increment(ref downloaded);
                                Interlocked.Add(ref bytesTotal, got);
                            }
                            else if (got == 0)
                            {
                                Interlocked.Increment(ref cached);
                            }
                            else
                            {
                                Interlocked.Increment(ref failed);
                            }
                        }
                        catch (OperationCanceledException)
                        {
                            break;
                        }
                        catch
                        {
                            Interlocked.Increment(ref failed);
                        }
                        emit(false);
                    }
                });
            }

            await Task.WhenAll(workers);
            emit(!ct.IsCancellationRequested);
        }

        private static async Task<long> DownloadItemAsync(PreloadPlan plan, PreloadItem item, CancellationToken ct)
        {
            if (item.DirectUrl != null)
            {
                if (File.Exists(item.PrimaryCachePath)) return 0;
                Uri uri = new Uri(item.DirectUrl);
                DownloadResult res = await FetchWithRetryAsync(plan.GameOrigin, uri, ct);
                if (res == null || res.StatusCode != 200 || res.Body == null || res.Body.Length == 0) return -1;
                if (item.IsCrossOrigin && res.AllowOrigin != "*" &&
                    !string.Equals(res.AllowOrigin, plan.GameOrigin.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase))
                {
                    return -1;
                }
                bool stored = BootstrapAssetCache.StoreCreatorEntryForPreload(
                    item.PrimaryCachePath, res.ContentType, res.AllowOrigin, res.Body, item.PrimaryExtension);
                if (!stored && !File.Exists(item.PrimaryCachePath)) return -1;
                return res.Body.Length;
            }

            for (int i = 0; i < item.Extensions.Length; i++)
            {
                ct.ThrowIfCancellationRequested();
                Uri uri = new Uri(item.UrlPrefix + item.Extensions[i]);
                bool cross;
                string ext;
                string cachePath = BootstrapAssetCache.TryGetCreatorCachePath(plan.GameOrigin, plan.CacheRoot, uri, out cross, out ext);
                if (string.IsNullOrEmpty(cachePath)) continue;
                if (File.Exists(cachePath)) return 0;

                DownloadResult res = await FetchWithRetryAsync(plan.GameOrigin, uri, ct);
                if (res == null) continue;
                if (res.StatusCode == 404) continue;
                if (res.StatusCode != 200 || res.Body == null || res.Body.Length == 0) return -1;
                if (cross && res.AllowOrigin != "*" &&
                    !string.Equals(res.AllowOrigin, plan.GameOrigin.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase))
                {
                    return -1;
                }
                bool stored = BootstrapAssetCache.StoreCreatorEntryForPreload(cachePath, res.ContentType, res.AllowOrigin, res.Body, ext);
                if (!stored && !File.Exists(cachePath)) return -1;
                return res.Body.Length;
            }
            return -1;
        }

        private static async Task<byte[]> FetchAndCacheDirectAsync(Uri gameOrigin, string cacheRoot, Uri uri, CancellationToken ct)
        {
            bool cross;
            string ext;
            string cachePath = BootstrapAssetCache.TryGetCreatorCachePath(gameOrigin, cacheRoot, uri, out cross, out ext);
            if (!string.IsNullOrEmpty(cachePath) && File.Exists(cachePath))
            {
                byte[] cached = TryReadCachedPayload(cachePath);
                if (cached != null) return cached;
            }

            DownloadResult res = await FetchWithRetryAsync(gameOrigin, uri, ct);
            if (res == null || res.StatusCode != 200 || res.Body == null || res.Body.Length == 0) return null;
            if (!string.IsNullOrEmpty(cachePath))
            {
                if (!cross || res.AllowOrigin == "*" ||
                    string.Equals(res.AllowOrigin, gameOrigin.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase))
                {
                    BootstrapAssetCache.StoreCreatorEntryForPreload(cachePath, res.ContentType, res.AllowOrigin, res.Body, ext);
                }
            }
            return res.Body;
        }

        private static byte[] TryReadCachedPayload(string path)
        {
            try
            {
                byte[] raw = File.ReadAllBytes(path);
                if (raw.Length < 45 || raw[0] != (byte)'C' || raw[1] != (byte)'C' || raw[2] != (byte)'V' || raw[3] != (byte)'1')
                {
                    return null;
                }
                int metaLen = BitConverter.ToInt32(raw, 36);
                int payloadLen = BitConverter.ToInt32(raw, 40);
                if (metaLen < 0 || payloadLen <= 0 || 44L + metaLen + payloadLen != raw.Length) return null;
                byte[] payload = new byte[payloadLen];
                Buffer.BlockCopy(raw, 44 + metaLen, payload, 0, payloadLen);
                return payload;
            }
            catch { return null; }
        }

        private static async Task<DownloadResult> FetchWithRetryAsync(Uri gameOrigin, Uri uri, CancellationToken ct)
        {
            DownloadResult first = await FetchAsync(gameOrigin, uri, ct);
            if (first != null && (first.StatusCode == 200 || first.StatusCode == 404)) return first;
            ct.ThrowIfCancellationRequested();
            await Task.Delay(250, ct);
            return await FetchAsync(gameOrigin, uri, ct);
        }

        private static async Task<DownloadResult> FetchAsync(Uri gameOrigin, Uri uri, CancellationToken ct)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(uri);
                req.Method = "GET";
                req.Timeout = 15000;
                req.ReadWriteTimeout = 15000;
                req.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
                req.KeepAlive = true;
                req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AandmAutoPreloader/1.1";
                if (string.Equals(uri.Host, gameOrigin.Host, StringComparison.OrdinalIgnoreCase))
                {
                    req.ServerCertificateValidationCallback = delegate { return true; };
                }

                using (ct.Register(delegate { try { req.Abort(); } catch { } }))
                using (var resp = (HttpWebResponse)await req.GetResponseAsync())
                {
                    if ((int)resp.StatusCode != 200)
                    {
                        return new DownloadResult { StatusCode = (int)resp.StatusCode };
                    }
                    using (Stream stream = resp.GetResponseStream())
                    using (var ms = new MemoryStream())
                    {
                        if (stream != null)
                        {
                            var buf = new byte[32768];
                            int n;
                            while ((n = await stream.ReadAsync(buf, 0, buf.Length, ct)) > 0)
                            {
                                if (ms.Length + n > BootstrapAssetCache.CreatorAssetLimit) return new DownloadResult { StatusCode = 413 };
                                ms.Write(buf, 0, n);
                            }
                        }
                        return new DownloadResult
                        {
                            StatusCode = 200,
                            Body = ms.ToArray(),
                            ContentType = resp.ContentType ?? "",
                            AllowOrigin = resp.Headers["Access-Control-Allow-Origin"] ?? ""
                        };
                    }
                }
            }
            catch (WebException ex)
            {
                var http = ex.Response as HttpWebResponse;
                if (http != null)
                {
                    int code = (int)http.StatusCode;
                    try { http.Close(); } catch { }
                    return new DownloadResult { StatusCode = code };
                }
                if (ct.IsCancellationRequested) throw new OperationCanceledException(ct);
                return null;
            }
            catch (ObjectDisposedException)
            {
                if (ct.IsCancellationRequested) throw new OperationCanceledException(ct);
                return null;
            }
        }

        private static string MatchGroup(Regex pattern, string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            Match m = pattern.Match(text);
            return m.Success ? m.Groups[1].Value : null;
        }

        private static object GetObj(Dictionary<string, object> dict, string key)
        {
            if (dict == null) return null;
            object val;
            return dict.TryGetValue(key, out val) ? val : null;
        }

        private static Dictionary<string, object> GetDict(Dictionary<string, object> dict, string key)
        {
            return GetObj(dict, key) as Dictionary<string, object>;
        }

        private static object[] GetList(Dictionary<string, object> dict, string key)
        {
            object val = GetObj(dict, key);
            var arr = val as object[];
            if (arr != null) return arr;
            var al = val as System.Collections.ArrayList;
            return al != null ? al.ToArray() : null;
        }
    }
}
