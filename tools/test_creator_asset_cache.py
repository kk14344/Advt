"""End-to-end WebView2 verification for Cocos Creator 3.8.8 origin + cross-release CDN asset caching."""
from collections import Counter
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from secrets import token_hex
import gzip
import json
import os
import shutil
import subprocess
from threading import Thread


ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / 'dist' / '冒险与挖矿自动助手-优化版.exe'

ENGINE_JS = b'window.__ENGINE_OK = 42;\n' + (b'//pad\n' * 1024)
ENGINE_PATH = '/cocos-js/cc.3a6f8.js'
UNHASHED_PATH = '/assets/main/live.json'
NOSTORE_HASHED_PATH = '/assets/main/secret.abcde.json'
SETTINGS_PATH = '/src/settings.96f0c.json'

CDN_RELEASE_1 = '/web/mxywk20261209-05/remote/resources/native/00/000e939f.e5221.png'
CDN_RELEASE_2 = '/web/mxywk20261209-06/remote/resources/native/00/000e939f.e5221.png'
CDN_BUNDLE_JS_1 = '/web/mxywk20261209-05/remote/main/index.e585a.js'
CDN_BUNDLE_JS_2 = '/web/mxywk20261209-06/remote/main/index.e585a.js'
CDN_NO_ACAO_PATH = '/web/mxywk20261209-05/remote/main/noacao.12345.json'

CDN_PNG_BYTES = b'\x89PNG\r\n\x1a\n' + bytes(range(256)) * 64
CDN_JS_BYTES = b'export const bundleVer = "e585a";\n' + (b'//bundle\n' * 512)
CDN_NO_ACAO_BYTES = b'{"ok":true}'

ORIGIN_HITS = Counter()
CDN_HITS = Counter()
STATE = {'release': 1, 'cdn_port': 0}


class OriginFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        key = self.path + ('-auth' if self.headers.get('Authorization') else '')
        ORIGIN_HITS[key] += 1
        cdn_base = f"http://127.0.0.1:{STATE['cdn_port']}"
        png_url = cdn_base + (CDN_RELEASE_1 if STATE['release'] == 1 else CDN_RELEASE_2)
        js_url = cdn_base + (CDN_BUNDLE_JS_1 if STATE['release'] == 1 else CDN_BUNDLE_JS_2)
        no_acao_url = cdn_base + CDN_NO_ACAO_PATH

        if self.path == '/':
            body = f"""<!doctype html><meta charset="utf-8"><title>Creator缓存验收</title>
            <script>(async()=>{{try{{
                const digestHex = async (buf) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), x => x.toString(16).padStart(2, '0')).join('');
                const settingsRes = await fetch('{SETTINGS_PATH}', {{cache:'reload'}});
                const settingsJson = await settingsRes.json();
                const t0 = performance.now();
                const engRes = await fetch('{ENGINE_PATH}', {{cache:'reload'}});
                const engBuf = await engRes.arrayBuffer();
                const engMs = performance.now() - t0;
                const engCt = engRes.headers.get('content-type') || '';
                const engHash = await digestHex(engBuf);

                const engAuthBuf = await fetch('{ENGINE_PATH}', {{cache:'reload', headers:{{Authorization:'Bearer test'}}}}).then(r=>r.arrayBuffer());
                const unhashedText = await fetch('{UNHASHED_PATH}', {{cache:'reload'}}).then(r=>r.text());
                const nostoreText = await fetch('{NOSTORE_HASHED_PATH}', {{cache:'reload'}}).then(r=>r.text());

                const t1 = performance.now();
                const pngRes = await fetch('{png_url}', {{cache:'reload', mode:'cors'}});
                const pngBuf = await pngRes.arrayBuffer();
                const pngMs = performance.now() - t1;
                const pngCt = pngRes.headers.get('content-type') || '';
                const pngHash = await digestHex(pngBuf);

                const jsRes = await fetch('{js_url}', {{cache:'reload', mode:'cors'}});
                const jsBuf = await jsRes.arrayBuffer();
                const jsCt = jsRes.headers.get('content-type') || '';
                const jsHash = await digestHex(jsBuf);

                let noAcaoOk = false;
                try {{
                    await fetch('{no_acao_url}', {{cache:'reload', mode:'no-cors'}});
                    noAcaoOk = true;
                }} catch (e) {{}}

                window.fixtureResult = {{
                    settingsServer: settingsJson.assets.server,
                    engHash, engCt, engMs, engAuthLen: engAuthBuf.byteLength,
                    unhashedLen: unhashedText.length, nostoreLen: nostoreText.length,
                    pngHash, pngCt, pngMs,
                    jsHash, jsCt,
                    noAcaoOk
                }};
            }}catch(e){{window.fixtureResult={{error:String(e)}}}}}})();</script>""".encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == SETTINGS_PATH:
            rel = 'mxywk20261209-05' if STATE['release'] == 1 else 'mxywk20261209-06'
            body = json.dumps({'assets': {'server': f'{cdn_base}/web/{rel}/'}}).encode('utf-8')
            self.send_response(200)
            # Intentionally omit Cache-Control just like https://118.195.220.62/
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == ENGINE_PATH:
            # Intentionally omit Cache-Control and send gzip just like origin server
            body = gzip.compress(ENGINE_JS)
            self.send_response(200)
            self.send_header('Content-Encoding', 'gzip')
            self.send_header('Content-Type', 'application/javascript')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == NOSTORE_HASHED_PATH:
            body = b'{"secret":true}'
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        body = b'{"live":true}'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class CdnFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        CDN_HITS[self.path] += 1
        if self.path in (CDN_RELEASE_1, CDN_RELEASE_2):
            body = CDN_PNG_BYTES
            self.send_response(200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Cache-Control', 'public, immutable, max-age=31536000')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path in (CDN_BUNDLE_JS_1, CDN_BUNDLE_JS_2):
            body = gzip.compress(CDN_JS_BYTES)
            self.send_response(200)
            self.send_header('Content-Encoding', 'gzip')
            self.send_header('Content-Type', 'application/javascript')
            self.send_header('Cache-Control', 'public, immutable, max-age=31536000')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == CDN_NO_ACAO_PATH:
            body = CDN_NO_ACAO_BYTES
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'public, immutable, max-age=31536000')
            # Intentionally NO Access-Control-Allow-Origin
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self.send_response(404)
        self.end_headers()


def run_profile(data_dir, port, profile):
    env = dict(os.environ, AANDM_DATA_DIR=str(data_dir), AANDM_SMOKE='1', AANDM_BOOTSTRAP_FIXTURE_PORT=str(port))
    for name in ('AANDM_BACKGROUND_SMOKE', 'AANDM_MULTI_SMOKE', 'AANDM_PUBLIC_SMOKE'):
        env.pop(name, None)
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = 7  # SW_SHOWMINNOACTIVE
    subprocess.run([str(EXE), '--profile', profile], env=env, startupinfo=startup, check=True, timeout=45)
    profile_root = data_dir if profile == 'main' else data_dir / 'Profiles' / profile
    report = json.loads((profile_root / 'asset-cache-fixture.json').read_text('utf-8-sig'))
    assert report['error'] is None, report
    data = report['data']
    assert 'error' not in data, report
    assert data['engHash'] == sha256(ENGINE_JS).hexdigest(), data
    assert data['pngHash'] == sha256(CDN_PNG_BYTES).hexdigest(), data
    assert data['jsHash'] == sha256(CDN_JS_BYTES).hexdigest(), data
    assert 'javascript' in data['engCt'] and data['pngCt'] == 'image/png' and 'javascript' in data['jsCt'], data
    assert data['engAuthLen'] == len(ENGINE_JS), data
    return report


def main():
    data_dir = ROOT / 'dist' / ('creator-cache-fixture-' + token_hex(4))
    try:
        with ThreadingHTTPServer(('127.0.0.1', 0), OriginFixture) as origin_srv, \
             ThreadingHTTPServer(('127.0.0.1', 0), CdnFixture) as cdn_srv:
            STATE['cdn_port'] = cdn_srv.server_address[1]
            origin_port = origin_srv.server_address[1]
            Thread(target=origin_srv.serve_forever, daemon=True).start()
            Thread(target=cdn_srv.serve_forever, daemon=True).start()
            try:
                # 1) Cold profile on release 1: saves settings, engine js, cdn png, cdn js (4 items)
                STATE['release'] = 1
                cold = run_profile(data_dir, origin_port, 'main')
                assert cold['cache']['saved'] == 4, (cold, ORIGIN_HITS, CDN_HITS)
                assert ORIGIN_HITS[SETTINGS_PATH] == 1 and ORIGIN_HITS[ENGINE_PATH] == 1, ORIGIN_HITS
                assert CDN_HITS[CDN_RELEASE_1] == 1 and CDN_HITS[CDN_BUNDLE_JS_1] == 1, CDN_HITS
                ccache_files = list((data_dir / 'fixture-cache').rglob('*.ccache'))
                assert len(ccache_files) == 4, ccache_files
                marker, = (data_dir / 'fixture-cache').rglob('last-trim-utc.binlog')
                stamp = marker.read_bytes()
                assert len(stamp) == 8
                stale = marker.parent / 'trim-probe.tmp'
                stale.write_bytes(b'probe')
                os.utime(stale, (1, 1))

                # 2) Warm different profile on RELEASE 2 (CDN prefix bumped -05 -> -06):
                #    ALL 4 hashed files MUST hit local cache with ZERO additional network requests!
                STATE['release'] = 2
                warm = run_profile(data_dir, origin_port, '20261209000000000000000000000001')
                assert warm['cache']['hits'] == 4, (warm, ORIGIN_HITS, CDN_HITS)
                assert stale.exists() and marker.read_bytes() == stamp, 'warm launch scanned cache'
                marker.write_bytes(bytes(8))  # Expire maintenance lease for the next launch.
                assert ORIGIN_HITS[SETTINGS_PATH] == 1 and ORIGIN_HITS[ENGINE_PATH] == 1, ORIGIN_HITS
                assert CDN_HITS[CDN_RELEASE_1] == 1 and CDN_HITS[CDN_RELEASE_2] == 0, CDN_HITS
                assert CDN_HITS[CDN_BUNDLE_JS_1] == 1 and CDN_HITS[CDN_BUNDLE_JS_2] == 0, CDN_HITS

                # 3) Corrupt the immutable engine entry -> detect, re-fetch and repair.
                # Sorting random-port-derived hashes can select settings.json instead;
                # that fixture intentionally changes its CDN prefix between releases,
                # so an otherwise correct repair would not equal the original bytes.
                engine_key = sha256(f'http://127.0.0.1:{origin_port}|{ENGINE_PATH}'.encode('utf-8')).hexdigest()
                engine_files = [p for p in ccache_files if p.name == engine_key + '.ccache']
                assert len(engine_files) == 1, (engine_key, ccache_files)
                target_file = engine_files[0]
                orig_bytes = target_file.read_bytes()
                assert orig_bytes.endswith(ENGINE_JS), 'Selected cache entry is not the original engine payload'
                corrupted = bytearray(orig_bytes)
                corrupted[-1] ^= 0xFF
                target_file.write_bytes(bytes(corrupted))
                repaired = run_profile(data_dir, origin_port, '20261209000000000000000000000002')
                assert repaired['cache']['hits'] == 3 and repaired['cache']['saved'] == 1, repaired
                assert target_file.read_bytes() == orig_bytes, 'Corrupted .ccache entry was not repaired identically'
                assert not stale.exists() and marker.read_bytes() != bytes(8), 'maintenance did not resume'

                # 4) Negative security checks: unhashed, no-store, Authorization, and CDN-without-ACAO NEVER cached
                assert ORIGIN_HITS[UNHASHED_PATH] == 3, ORIGIN_HITS
                assert ORIGIN_HITS[NOSTORE_HASHED_PATH] == 3, ORIGIN_HITS
                assert ORIGIN_HITS[ENGINE_PATH + '-auth'] == 3, ORIGIN_HITS
                assert CDN_HITS[CDN_NO_ACAO_PATH] == 3, CDN_HITS
            finally:
                origin_srv.shutdown()
                cdn_srv.shutdown()

        print(json.dumps({
            'result': 'passed',
            'cold': cold['cache'],
            'warmCrossRelease': warm['cache'],
            'corruptionRepair': repaired['cache'],
            'originHits': dict(ORIGIN_HITS),
            'cdnHits': dict(CDN_HITS),
            'coldEngMs': round(cold['data']['engMs'], 2),
            'warmEngMs': round(warm['data']['engMs'], 2),
            'coldPngMs': round(cold['data']['pngMs'], 2),
            'warmPngMs': round(warm['data']['pngMs'], 2),
        }, ensure_ascii=False, indent=2))
    finally:
        shutil.rmtree(data_dir, ignore_errors=True)


if __name__ == '__main__':
    main()
