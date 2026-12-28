using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace AandmAuto
{
    internal sealed class BootstrapAssetCache
    {
        private const int PartLimit = 512 * 1024;
        internal const int CreatorAssetLimit = 16 * 1024 * 1024;
        private const int ReadTimeoutMs = 1500;
        private const int MaxMetaBytes = 4096;
        // Raised to 1.5 GiB so a full Creator asset preload (~300-450 MiB) plus
        // cross-release overlap never evicts actively used textures/audio.
        private const long CacheLimit = 1536L * 1024 * 1024;

        private static readonly byte[] CreatorMagic = new byte[] { (byte)'C', (byte)'C', (byte)'V', (byte)'1' };

        private static readonly Regex PartPath = new Regex(
            @"\A/assets-bootstrap/part\.([a-f0-9]{64})\.bin\z", RegexOptions.CultureInvariant);

        private const string StaticExtensions =
            "js|mjs|json|css|png|jpg|jpeg|webp|mp3|ogg|wav|m4a|wasm|bin|ccon|cconb|ttf|otf|woff|woff2|fnt|atlas|plist|txt|astc|pvr|pkm|ktx";

        private static readonly Regex OriginCreatorPath = new Regex(
            @"\A/(?:(?:assets|cocos-js|src)/(?:[A-Za-z0-9_@.%+-]+/)*[A-Za-z0-9_@.%+-]+\.[a-f0-9]{5,64}\.(?:" + StaticExtensions + @")|(?:index|application)\.[a-f0-9]{5,64}\.js|style\.[a-f0-9]{5,64}\.css)\z",
            RegexOptions.CultureInvariant);

        private static readonly Regex SettingsJsonPath = new Regex(
            @"\A/src/settings\.[a-f0-9]{5,64}\.json\z", RegexOptions.CultureInvariant);

        private static readonly Regex CdnReleaseCreatorPath = new Regex(
            @"\A/web/[A-Za-z0-9._-]+/((?:remote|assets)/(?:[A-Za-z0-9_@.%+-]+/)*[A-Za-z0-9_@.%+-]+\.[a-f0-9]{5,64}\.(?:" + StaticExtensions + @"))\z",
            RegexOptions.CultureInvariant);

        private static readonly Regex CdnDirectCreatorPath = new Regex(
            @"\A/((?:remote|assets)/(?:[A-Za-z0-9_@.%+-]+/)*[A-Za-z0-9_@.%+-]+\.[a-f0-9]{5,64}\.(?:" + StaticExtensions + @"))\z",
            RegexOptions.CultureInvariant);

        private static readonly Regex SettingsAssetsServerPattern = new Regex(
            @"""server""\s*:\s*""(https?://[^""\\]+)""", RegexOptions.CultureInvariant);

        private sealed class CacheTarget
        {
            internal bool IsLegacy;
            internal bool IsCrossOrigin;
            internal bool IsSettingsJson;
            internal string Digest;
            internal string FilePath;
            internal string Extension;
        }

        private sealed class CreatorCacheEntry
        {
            internal string ContentType;
            internal string AllowOrigin;
            internal byte[] Payload;
        }

        private readonly CoreWebView2 browser;
        private readonly Uri origin;
        private readonly string originAuthority;
        private readonly string directory;
        private readonly string creatorDirectory;
        private readonly string cdnOriginsPath;
        private readonly object cdnLock = new object();
        private readonly HashSet<string> cdnOrigins = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        internal int Hits { get; private set; }
        internal int Saved { get; private set; }
        internal int Misses { get; private set; }
        internal int EligibleResponses { get; private set; }
        internal int ReadErrors { get; private set; }
        internal int RejectedBodies { get; private set; }

        internal BootstrapAssetCache(CoreWebView2 browser, Uri origin, string root)
        {
            this.browser = browser;
            this.origin = origin;
            originAuthority = origin.GetLeftPart(UriPartial.Authority);
            // Each server gets its own namespace. Public content can be shared across its profiles.
            directory = GetOriginDirectory(origin, root);
            creatorDirectory = Path.Combine(directory, "creator-v1");
            cdnOriginsPath = Path.Combine(directory, "cdn-origins.txt");

            browser.AddWebResourceRequestedFilter(originAuthority + "/assets-bootstrap/part.*.bin",
                CoreWebView2WebResourceContext.Fetch);
            browser.AddWebResourceRequestedFilter(originAuthority + "/assets/*",
                CoreWebView2WebResourceContext.All);
            browser.AddWebResourceRequestedFilter(originAuthority + "/cocos-js/*",
                CoreWebView2WebResourceContext.All);
            browser.AddWebResourceRequestedFilter(originAuthority + "/src/*",
                CoreWebView2WebResourceContext.All);
            browser.AddWebResourceRequestedFilter(originAuthority + "/index.*.js",
                CoreWebView2WebResourceContext.All);
            browser.AddWebResourceRequestedFilter(originAuthority + "/application.*.js",
                CoreWebView2WebResourceContext.All);
            browser.AddWebResourceRequestedFilter(originAuthority + "/style.*.css",
                CoreWebView2WebResourceContext.All);

            if (string.Equals(origin.Host, "118.195.220.62", StringComparison.OrdinalIgnoreCase))
            {
                RegisterCdnOrigin("https://cdn.mxywk.online", false);
            }
            LoadPersistedCdnOrigins();

            browser.WebResourceRequested += ServePart;
            browser.WebResourceResponseReceived += SavePart;
            Task.Run((Action)Trim);
        }

        internal static string GetOriginDirectory(Uri gameOrigin, string root)
        {
            string authority = gameOrigin.GetLeftPart(UriPartial.Authority);
            return Path.Combine(root, Hash(Encoding.UTF8.GetBytes(authority)));
        }

        internal static string TryGetCreatorCachePath(Uri gameOrigin, string root, Uri assetUri, out bool isCrossOrigin, out string extension)
        {
            isCrossOrigin = false;
            extension = "";
            if (gameOrigin == null || assetUri == null || !assetUri.IsAbsoluteUri) return null;
            if (assetUri.UserInfo.Length != 0 || assetUri.Query.Length != 0 || assetUri.Fragment.Length != 0) return null;

            string path = assetUri.AbsolutePath;
            if (path.IndexOf("..", StringComparison.Ordinal) >= 0) return null;

            string gameAuthority = gameOrigin.GetLeftPart(UriPartial.Authority);
            string assetAuthority = assetUri.GetLeftPart(UriPartial.Authority);
            string canonicalPath = null;

            if (string.Equals(assetAuthority, gameAuthority, StringComparison.OrdinalIgnoreCase))
            {
                if (!OriginCreatorPath.IsMatch(path)) return null;
                canonicalPath = path;
                isCrossOrigin = false;
            }
            else
            {
                Match releaseMatch = CdnReleaseCreatorPath.Match(path);
                if (releaseMatch.Success) canonicalPath = "/" + releaseMatch.Groups[1].Value;
                else
                {
                    Match directMatch = CdnDirectCreatorPath.Match(path);
                    if (directMatch.Success) canonicalPath = "/" + directMatch.Groups[1].Value;
                }
                if (canonicalPath == null) return null;
                isCrossOrigin = true;
            }

            string keyHash = Hash(Encoding.UTF8.GetBytes(assetAuthority + "|" + canonicalPath));
            extension = ExtractExtension(canonicalPath);
            string creatorDir = Path.Combine(GetOriginDirectory(gameOrigin, root), "creator-v1");
            return Path.Combine(creatorDir, keyHash.Substring(0, 2), keyHash + ".ccache");
        }

        internal static bool StoreCreatorEntryForPreload(string filePath, string contentType, string allowOrigin, byte[] payload, string extension)
        {
            if (string.IsNullOrEmpty(filePath) || payload == null || payload.Length == 0 || payload.Length > CreatorAssetLimit) return false;
            if (File.Exists(filePath)) return true;
            string ct = SanitizeHeaderValue(contentType);
            if (string.IsNullOrEmpty(ct)) ct = DefaultMimeType(extension);
            return StoreVerifiedCreator(filePath, ct, allowOrigin ?? "", payload);
        }

        internal static void RecordPersistedCdnOrigin(Uri gameOrigin, string root, Uri cdnUri)
        {
            if (gameOrigin == null || cdnUri == null || !cdnUri.IsAbsoluteUri) return;
            string gameAuthority = gameOrigin.GetLeftPart(UriPartial.Authority);
            string cdnAuthority = cdnUri.GetLeftPart(UriPartial.Authority);
            if (string.Equals(gameAuthority, cdnAuthority, StringComparison.OrdinalIgnoreCase)) return;
            string dir = GetOriginDirectory(gameOrigin, root);
            string path = Path.Combine(dir, "cdn-origins.txt");
            try
            {
                var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                if (File.Exists(path))
                {
                    foreach (string line in File.ReadAllLines(path, Encoding.UTF8))
                    {
                        string t = (line ?? "").Trim();
                        if (t.Length > 0) set.Add(t);
                    }
                }
                if (!set.Add(cdnAuthority)) return;
                Directory.CreateDirectory(dir);
                string temp = Path.Combine(dir, "cdn-" + Guid.NewGuid().ToString("N") + ".tmp");
                try
                {
                    File.WriteAllLines(temp, set.ToArray(), Encoding.UTF8);
                    if (File.Exists(path))
                    {
                        try { File.Replace(temp, path, null); }
                        catch (IOException) { File.Copy(temp, path, true); }
                    }
                    else File.Move(temp, path);
                }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private void LoadPersistedCdnOrigins()
        {
            try
            {
                if (!File.Exists(cdnOriginsPath)) return;
                foreach (string raw in File.ReadAllLines(cdnOriginsPath, Encoding.UTF8))
                {
                    string trimmed = (raw ?? "").Trim();
                    if (trimmed.Length == 0) continue;
                    RegisterCdnOrigin(trimmed, false);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private bool IsCdnOrigin(string authority)
        {
            lock (cdnLock) { return cdnOrigins.Contains(authority); }
        }

        private bool IsAllowedCdnUri(Uri candidate)
        {
            if (candidate == null || !candidate.IsAbsoluteUri) return false;
            if (candidate.UserInfo.Length != 0) return false;
            if (string.Equals(candidate.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)) return true;
            // Allow loopback HTTP CDN origins only when the game origin itself is loopback (local fixture tests).
            if (origin.IsLoopback && candidate.IsLoopback &&
                string.Equals(candidate.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            return false;
        }

        private void RegisterCdnOrigin(string rawUrl, bool persist)
        {
            Uri uri;
            if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out uri) || !IsAllowedCdnUri(uri)) return;
            string authority = uri.GetLeftPart(UriPartial.Authority);
            if (string.Equals(authority, originAuthority, StringComparison.OrdinalIgnoreCase)) return;

            bool added;
            lock (cdnLock)
            {
                if (cdnOrigins.Count >= 16) return;
                added = cdnOrigins.Add(authority);
            }
            if (!added) return;

            try
            {
                browser.AddWebResourceRequestedFilter(authority + "/*", CoreWebView2WebResourceContext.All);
            }
            catch (Exception) { }

            if (persist)
            {
                string[] snapshot;
                lock (cdnLock) { snapshot = cdnOrigins.ToArray(); }
                Task.Run(() => PersistCdnOrigins(snapshot));
            }
        }

        private void PersistCdnOrigins(string[] snapshot)
        {
            try
            {
                Directory.CreateDirectory(directory);
                string temp = Path.Combine(directory, "cdn-" + Guid.NewGuid().ToString("N") + ".tmp");
                try
                {
                    File.WriteAllLines(temp, snapshot, Encoding.UTF8);
                    if (File.Exists(cdnOriginsPath))
                    {
                        try { File.Replace(temp, cdnOriginsPath, null); }
                        catch (IOException) { File.Copy(temp, cdnOriginsPath, true); }
                    }
                    else
                    {
                        File.Move(temp, cdnOriginsPath);
                    }
                }
                finally
                {
                    if (File.Exists(temp)) File.Delete(temp);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private void TryRegisterCdnFromSettings(byte[] payload)
        {
            if (payload == null || payload.Length == 0 || payload.Length > 512 * 1024) return;
            try
            {
                string text = Encoding.UTF8.GetString(payload);
                Match m = SettingsAssetsServerPattern.Match(text);
                if (m.Success)
                {
                    RegisterCdnOrigin(m.Groups[1].Value, true);
                }
            }
            catch (Exception) { }
        }

        private CacheTarget Identify(CoreWebView2WebResourceRequest request)
        {
            Uri uri;
            if (request.Method != "GET" || !Uri.TryCreate(request.Uri, UriKind.Absolute, out uri) ||
                uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0)
            {
                return null;
            }
            if (request.Headers.Contains("Authorization") || request.Headers.Contains("Range"))
            {
                return null;
            }

            string path = uri.AbsolutePath;
            if (path.IndexOf("..", StringComparison.Ordinal) >= 0) return null;

            string authority = uri.GetLeftPart(UriPartial.Authority);
            if (string.Equals(authority, originAuthority, StringComparison.OrdinalIgnoreCase))
            {
                Match legacy = PartPath.Match(path);
                if (legacy.Success)
                {
                    if (request.Headers.Contains("Cookie")) return null;
                    string digest = legacy.Groups[1].Value;
                    return new CacheTarget
                    {
                        IsLegacy = true,
                        IsCrossOrigin = false,
                        IsSettingsJson = false,
                        Digest = digest,
                        FilePath = Path.Combine(directory, digest + ".bin"),
                        Extension = "bin"
                    };
                }

                if (OriginCreatorPath.IsMatch(path))
                {
                    string keyHash = Hash(Encoding.UTF8.GetBytes(originAuthority + "|" + path));
                    return new CacheTarget
                    {
                        IsLegacy = false,
                        IsCrossOrigin = false,
                        IsSettingsJson = SettingsJsonPath.IsMatch(path),
                        Digest = keyHash,
                        FilePath = CreatorFilePath(keyHash),
                        Extension = ExtractExtension(path)
                    };
                }
                return null;
            }

            if (IsCdnOrigin(authority))
            {
                string normalized = null;
                Match releaseMatch = CdnReleaseCreatorPath.Match(path);
                if (releaseMatch.Success)
                {
                    // Strip /web/<release-id>/ so unchanged hashed bundle assets stay cached across official deploys.
                    normalized = "/" + releaseMatch.Groups[1].Value;
                }
                else
                {
                    Match directMatch = CdnDirectCreatorPath.Match(path);
                    if (directMatch.Success) normalized = "/" + directMatch.Groups[1].Value;
                }
                if (normalized == null) return null;

                string keyHash = Hash(Encoding.UTF8.GetBytes(authority + "|" + normalized));
                return new CacheTarget
                {
                    IsLegacy = false,
                    IsCrossOrigin = true,
                    IsSettingsJson = false,
                    Digest = keyHash,
                    FilePath = CreatorFilePath(keyHash),
                    Extension = ExtractExtension(normalized)
                };
            }

            return null;
        }

        private string CreatorFilePath(string keyHash)
        {
            return Path.Combine(creatorDirectory, keyHash.Substring(0, 2), keyHash + ".ccache");
        }

        internal static string ExtractExtension(string path)
        {
            int dot = path.LastIndexOf('.');
            if (dot < 0 || dot + 1 >= path.Length) return "";
            return path.Substring(dot + 1).ToLowerInvariant();
        }

        private async void ServePart(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            CacheTarget target = Identify(e.Request);
            if (target == null) return;
            if (!File.Exists(target.FilePath)) { Misses++; return; }

            using (var deferral = e.GetDeferral())
            {
                try
                {
                    if (target.IsLegacy)
                    {
                        var read = Task.Run(() => ReadVerifiedLegacy(target.FilePath, target.Digest));
                        if (await Task.WhenAny(read, Task.Delay(ReadTimeoutMs)) != read) { Misses++; return; }
                        byte[] bytes = await read;
                        if (bytes == null) { Misses++; return; }
                        e.Response = browser.Environment.CreateWebResourceResponse(new MemoryStream(bytes, false), 200, "OK",
                            "Content-Type: application/octet-stream\r\nCache-Control: public, max-age=31536000, immutable");
                        Hits++;
                        return;
                    }

                    var readCreator = Task.Run(() => ReadVerifiedCreator(target.FilePath));
                    if (await Task.WhenAny(readCreator, Task.Delay(ReadTimeoutMs)) != readCreator) { Misses++; return; }
                    CreatorCacheEntry entry = await readCreator;
                    if (entry == null) { Misses++; return; }

                    if (target.IsSettingsJson)
                    {
                        TryRegisterCdnFromSettings(entry.Payload);
                    }

                    string ct = string.IsNullOrEmpty(entry.ContentType) ? DefaultMimeType(target.Extension) : entry.ContentType;
                    var headerBuilder = new StringBuilder();
                    headerBuilder.Append("Content-Type: ").Append(ct).Append("\r\n");
                    headerBuilder.Append("Cache-Control: public, max-age=31536000, immutable");
                    if (target.IsCrossOrigin)
                    {
                        string acao = string.IsNullOrEmpty(entry.AllowOrigin) ? "*" : entry.AllowOrigin;
                        headerBuilder.Append("\r\nAccess-Control-Allow-Origin: ").Append(acao);
                    }
                    e.Response = browser.Environment.CreateWebResourceResponse(
                        new MemoryStream(entry.Payload, false), 200, "OK", headerBuilder.ToString());
                    Hits++;
                }
                catch (Exception) { Misses++; }
            }
        }

        private async void SavePart(object sender, CoreWebView2WebResourceResponseReceivedEventArgs e)
        {
            try
            {
                CacheTarget target = Identify(e.Request);
                if (target == null || e.Response.StatusCode != 200) return;
                var headers = e.Response.Headers;
                if (headers.Contains("Set-Cookie")) return;

                var directives = ParseCacheControl(headers);
                if (directives.Contains("no-store") ||
                    directives.Any(part => part.StartsWith("private", StringComparison.OrdinalIgnoreCase)))
                {
                    return;
                }

                if (target.IsLegacy)
                {
                    if (!headers.Contains("Cache-Control") ||
                        !directives.Contains("public") || !directives.Contains("immutable"))
                    {
                        return;
                    }
                }

                string allowOrigin = "";
                if (target.IsCrossOrigin)
                {
                    allowOrigin = SanitizeHeaderValue(GetFirstHeader(headers, "Access-Control-Allow-Origin"));
                    if (allowOrigin != "*" &&
                        !string.Equals(allowOrigin, originAuthority, StringComparison.OrdinalIgnoreCase))
                    {
                        return;
                    }
                }

                EligibleResponses++;
                if (File.Exists(target.FilePath)) return;

                int limit = target.IsLegacy ? PartLimit : CreatorAssetLimit;
                using (Stream stream = await e.Response.GetContentAsync())
                {
                    if (stream == null) { ReadErrors++; return; }
                    using (var buffer = new MemoryStream())
                    {
                        var block = new byte[65536];
                        int count;
                        // WebView supplies an apartment-bound COM stream after the response is ready.
                        // Only the detached byte array goes to a worker for hashing and disk writes.
                        while ((count = stream.Read(block, 0, block.Length)) > 0)
                        {
                            if (buffer.Length + count > limit) { RejectedBodies++; return; }
                            buffer.Write(block, 0, count);
                        }
                        byte[] bytes = buffer.ToArray();
                        if (bytes.Length == 0) { RejectedBodies++; return; }

                        if (target.IsSettingsJson)
                        {
                            TryRegisterCdnFromSettings(bytes);
                        }

                        if (target.IsLegacy)
                        {
                            if (await Task.Run(() => StoreVerifiedLegacy(target.FilePath, target.Digest, bytes))) Saved++;
                            else if (!File.Exists(target.FilePath)) RejectedBodies++;
                        }
                        else
                        {
                            string ct = SanitizeHeaderValue(GetFirstHeader(headers, "Content-Type"));
                            if (string.IsNullOrEmpty(ct)) ct = DefaultMimeType(target.Extension);
                            if (await Task.Run(() => StoreVerifiedCreator(target.FilePath, ct, allowOrigin, bytes))) Saved++;
                            else if (!File.Exists(target.FilePath)) RejectedBodies++;
                        }
                    }
                }
            }
            catch (Exception) { ReadErrors++; }
        }

        private static HashSet<string> ParseCacheControl(CoreWebView2HttpResponseHeaders headers)
        {
            var directives = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (!headers.Contains("Cache-Control")) return directives;
            using (var values = headers.GetHeaders("Cache-Control"))
            {
                while (values.HasCurrentHeader)
                {
                    foreach (string value in values.Current.Value.Split(',')) directives.Add(value.Trim());
                    values.MoveNext();
                }
            }
            return directives;
        }

        private static string GetFirstHeader(CoreWebView2HttpResponseHeaders headers, string name)
        {
            if (!headers.Contains(name)) return "";
            try { return headers.GetHeader(name) ?? ""; }
            catch (Exception) { return ""; }
        }

        private static string SanitizeHeaderValue(string value)
        {
            if (string.IsNullOrEmpty(value)) return "";
            return value.Replace("\r", "").Replace("\n", "").Trim();
        }

        internal static string DefaultMimeType(string ext)
        {
            switch (ext)
            {
                case "js":
                case "mjs": return "application/javascript";
                case "json": return "application/json";
                case "css": return "text/css";
                case "png": return "image/png";
                case "jpg":
                case "jpeg": return "image/jpeg";
                case "webp": return "image/webp";
                case "mp3": return "audio/mpeg";
                case "ogg": return "audio/ogg";
                case "wav": return "audio/wav";
                case "m4a": return "audio/mp4";
                case "wasm": return "application/wasm";
                case "ttf": return "font/ttf";
                case "otf": return "font/otf";
                case "woff": return "font/woff";
                case "woff2": return "font/woff2";
                case "txt":
                case "fnt":
                case "atlas": return "text/plain; charset=utf-8";
                case "plist": return "application/xml";
                default: return "application/octet-stream";
            }
        }

        private static string Hash(byte[] bytes)
        {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }

        private static byte[] Sha256Raw(byte[] bytes)
        {
            using (var sha = SHA256.Create()) return sha.ComputeHash(bytes);
        }

        private static byte[] ReadVerifiedLegacy(string path, string digest)
        {
            try
            {
                var file = new FileInfo(path);
                if (!file.Exists) return null;
                if (file.Length > 0 && file.Length <= PartLimit)
                {
                    byte[] bytes = File.ReadAllBytes(path);
                    if (bytes.Length <= PartLimit && Hash(bytes) == digest)
                    {
                        TouchIfStale(file);
                        return bytes;
                    }
                }
                File.Delete(path);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return null;
        }

        private static CreatorCacheEntry ReadVerifiedCreator(string path)
        {
            try
            {
                var file = new FileInfo(path);
                if (!file.Exists) return null;
                long maxTotal = 44L + MaxMetaBytes + CreatorAssetLimit;
                if (file.Length >= 45 && file.Length <= maxTotal)
                {
                    byte[] raw = File.ReadAllBytes(path);
                    if (raw.Length >= 45 &&
                        raw[0] == CreatorMagic[0] && raw[1] == CreatorMagic[1] &&
                        raw[2] == CreatorMagic[2] && raw[3] == CreatorMagic[3])
                    {
                        int metaLen = BitConverter.ToInt32(raw, 36);
                        int payloadLen = BitConverter.ToInt32(raw, 40);
                        if (metaLen >= 0 && metaLen <= MaxMetaBytes &&
                            payloadLen > 0 && payloadLen <= CreatorAssetLimit &&
                            44L + metaLen + payloadLen == raw.Length)
                        {
                            byte[] payload = new byte[payloadLen];
                            Buffer.BlockCopy(raw, 44 + metaLen, payload, 0, payloadLen);
                            byte[] actual = Sha256Raw(payload);
                            bool digestOk = true;
                            for (int i = 0; i < 32; i++)
                            {
                                if (actual[i] != raw[4 + i]) { digestOk = false; break; }
                            }
                            if (digestOk)
                            {
                                string meta = metaLen == 0 ? "" : Encoding.UTF8.GetString(raw, 44, metaLen);
                                string ct = "";
                                string acao = "";
                                int nl = meta.IndexOf('\n');
                                if (nl >= 0)
                                {
                                    ct = SanitizeHeaderValue(meta.Substring(0, nl));
                                    acao = SanitizeHeaderValue(meta.Substring(nl + 1));
                                }
                                else
                                {
                                    ct = SanitizeHeaderValue(meta);
                                }
                                TouchIfStale(file);
                                return new CreatorCacheEntry { ContentType = ct, AllowOrigin = acao, Payload = payload };
                            }
                        }
                    }
                }
                File.Delete(path);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return null;
        }

        private static void TouchIfStale(FileInfo file)
        {
            try
            {
                DateTime now = DateTime.UtcNow;
                if ((now - file.LastWriteTimeUtc).TotalHours >= 24)
                {
                    File.SetLastWriteTimeUtc(file.FullName, now);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private static bool StoreVerifiedLegacy(string path, string digest, byte[] bytes)
        {
            if (bytes.Length == 0 || bytes.Length > PartLimit || Hash(bytes) != digest || File.Exists(path)) return false;
            return WriteAtomic(path, bytes);
        }

        private static bool StoreVerifiedCreator(string path, string contentType, string allowOrigin, byte[] payload)
        {
            if (payload.Length == 0 || payload.Length > CreatorAssetLimit || File.Exists(path)) return false;
            byte[] meta = Encoding.UTF8.GetBytes(SanitizeHeaderValue(contentType) + "\n" + SanitizeHeaderValue(allowOrigin));
            if (meta.Length > MaxMetaBytes) return false;

            byte[] sha = Sha256Raw(payload);
            byte[] packed = new byte[44 + meta.Length + payload.Length];
            Buffer.BlockCopy(CreatorMagic, 0, packed, 0, 4);
            Buffer.BlockCopy(sha, 0, packed, 4, 32);
            Buffer.BlockCopy(BitConverter.GetBytes(meta.Length), 0, packed, 36, 4);
            Buffer.BlockCopy(BitConverter.GetBytes(payload.Length), 0, packed, 40, 4);
            Buffer.BlockCopy(meta, 0, packed, 44, meta.Length);
            Buffer.BlockCopy(payload, 0, packed, 44 + meta.Length, payload.Length);
            return WriteAtomic(path, packed);
        }

        private static bool WriteAtomic(string path, byte[] bytes)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            // Both directory and final file names are content hashes. Keep the
            // temporary name short so saving works under long profile paths.
            string temporary = Path.Combine(dir, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                File.WriteAllBytes(temporary, bytes);
                File.Move(temporary, path);
                return true;
            }
            catch (IOException) { return false; } // Another account may have filled it first.
            catch (UnauthorizedAccessException) { return false; }
            finally
            {
                try { if (File.Exists(temporary)) File.Delete(temporary); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        // Share one maintenance window across profiles and both desktop editions.
        // No directory enumeration on a warm start, even when multiple profiles launch together.
        private void Trim()
        {
            try
            {
                Directory.CreateDirectory(directory);
                var stamp = Path.Combine(directory, "last-trim-utc.binlog");
                using (var lease = new FileStream(stamp, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
                {
                    var now = DateTime.UtcNow;
                    if (lease.Length == sizeof(long))
                    {
                        var buffer = new byte[sizeof(long)];
                        if (lease.Read(buffer, 0, buffer.Length) == buffer.Length)
                        {
                            long last = BitConverter.ToInt64(buffer, 0);
                            if (last > now.AddDays(-1).Ticks && last <= now.Ticks) return;
                        }
                    }
                    TrimFiles();
                    byte[] ticks = BitConverter.GetBytes(now.Ticks);
                    lease.Position = 0;
                    lease.Write(ticks, 0, ticks.Length);
                    lease.SetLength(ticks.Length);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private void TrimFiles()
        {
            if (!Directory.Exists(directory)) return;
            DateTime staleTmpCutoff = DateTime.UtcNow.AddMinutes(-10);
            var entries = new List<FileInfo>();
            foreach (FileInfo file in new DirectoryInfo(directory).EnumerateFiles("*", SearchOption.AllDirectories))
            {
                string ext = file.Extension;
                if (string.Equals(ext, ".tmp", StringComparison.OrdinalIgnoreCase))
                {
                    if (file.LastWriteTimeUtc < staleTmpCutoff)
                    {
                        try { file.Delete(); }
                        catch (IOException) { }
                        catch (UnauthorizedAccessException) { }
                    }
                    continue;
                }
                if (string.Equals(ext, ".bin", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(ext, ".ccache", StringComparison.OrdinalIgnoreCase))
                {
                    entries.Add(file);
                }
            }
            long size = entries.Sum(file => file.Length);
            if (size <= CacheLimit) return;
            foreach (var file in entries.OrderBy(f => f.LastWriteTimeUtc))
            {
                if (size <= CacheLimit) break;
                long bytes = file.Length;
                try { file.Delete(); size -= bytes; }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }
}
