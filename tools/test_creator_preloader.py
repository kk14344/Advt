"""End-to-end WebView2 verification for CreatorAssetPreloader + BootstrapAssetCache."""
from collections import Counter
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from secrets import token_hex
import json
import os
import shutil
import subprocess
from threading import Thread


ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / 'dist' / '冒险与挖矿自动助手-优化版.exe'

B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
HEX = '0123456789abcdef'


def decode_uuid(u):
    out = [u[0], u[1]]
    for i in range(2, 22, 2):
        lhs = B64.index(u[i])
        rhs = B64.index(u[i + 1])
        out.append(HEX[lhs >> 2])
        out.append(HEX[((lhs & 3) << 2) | (rhs >> 4)])
        out.append(HEX[rhs & 0xf])
    s = ''.join(out)
    return f'{s[0:8]}-{s[8:12]}-{s[12:16]}-{s[16:20]}-{s[20:32]}'


# Real Cocos Creator 22-char base64 compressed UUIDs decoded via Cocos algorithm
IMG_COMPRESSED = '00IieTQ+BbGo/yfaDr1UdV'
IMG_DECODED = decode_uuid(IMG_COMPRESSED)
AUDIO_COMPRESSED = '009evdESpcrLYok6zlFd8h'
AUDIO_DECODED = decode_uuid(AUDIO_COMPRESSED)
FONT_COMPRESSED = '6bCgBB39xTHYxt1f+BIhJN'
FONT_DECODED = decode_uuid(FONT_COMPRESSED)
TABLE_COMPRESSED = '00BQ+5dShd+7scHayj4KUk'
TABLE_DECODED = decode_uuid(TABLE_COMPRESSED)

STYLE_BYTES = b'body { margin: 0; }\n'
IMPORT_MAP_BYTES = b'{"imports":{"cc":"./../cocos-js/cc.3a6f8.js"}}'
CC_BYTES = b'export const ccVer = "3.8.8";\n'
INDEX_JS_BYTES = b'System.register(["./application.7ea34.js"], function(){});'
APP_JS_BYTES = b'this.settingsPath = "src/settings.bb84b.json";'
CHUNK_JS_BYTES = b'export const chunkOk = true;'
BUNDLE_JS_BYTES = b'export const bundleOk = true;'
TABLE_JSON_BYTES = b'{"rows":[{"ID":1,"name":"liveness_fixture"}]}'
IMG_IMPORT_BYTES = b'[1,0,0,["cc.ImageAsset"],0,[{"fmt":"0","w":16,"h":16},-1],[0],0,[],[],[]]'
IMG_PNG_BYTES = b'\x89PNG\r\n\x1a\n' + bytes(range(64)) * 8
AUDIO_MP3_BYTES = b'ID3\x03\x00\x00\x00\x00\x00\x00' + b'\xFF\xFB' * 64
FONT_TTF_BYTES = b'\x00\x01\x00\x00' + b'TTF0' * 32

ORIGIN_HITS = Counter()
CDN_HITS = Counter()
STATE = {'cdn_port': 0, 'release': 'mxywk20261209-06'}


class OriginServer(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_bytes(self, body, ct):
        self.send_response(200)
        self.send_header('Content-Type', ct)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        ORIGIN_HITS[self.path] += 1
        cdn = f"http://127.0.0.1:{STATE['cdn_port']}/web/{STATE['release']}/"
        if self.path == '/':
            html = f"""<!doctype html><meta charset="utf-8">
            <link rel="stylesheet" href="style.55fd6.css"/>
            <script src="src/import-map.f7c78.json" type="systemjs-importmap"></script>
            <script>
            // reference ./index.01654.js for preloader discovery
            (async () => {{
                try {{
                    const hx = async b => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), x => x.toString(16).padStart(2, '0')).join('');
                    const urls = [
                        '/style.55fd6.css',
                        '/cocos-js/cc.3a6f8.js',
                        '/src/chunks/bundle.912a5.js',
                        '{cdn}remote/resources/index.bdc8a.js',
                        '{cdn}remote/resources/import/00/{TABLE_DECODED}.1ddd6.json',
                        '{cdn}remote/resources/import/00/{IMG_DECODED}.a2533.json',
                        '{cdn}remote/resources/native/00/{IMG_DECODED}.ade54.png',
                        '{cdn}remote/resources/native/00/{AUDIO_DECODED}.b1234.mp3',
                        '{cdn}remote/resources/native/6b/{FONT_DECODED}.c5678.ttf'
                    ];
                    const hashes = [];
                    for (const u of urls) {{
                        const r = await fetch(u, {{ cache: 'reload', mode: u.startsWith('http') ? 'cors' : 'same-origin' }});
                        if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + u);
                        hashes.push(await hx(await r.arrayBuffer()));
                    }}
                    window.fixtureResult = {{ count: hashes.length, hashes }};
                }} catch (e) {{
                    window.fixtureResult = {{ error: String(e) }};
                }}
            }})();
            </script>""".encode('utf-8')
            self.send_bytes(html, 'text/html; charset=utf-8')
            return
        if self.path == '/style.55fd6.css':
            self.send_bytes(STYLE_BYTES, 'text/css'); return
        if self.path == '/src/import-map.f7c78.json':
            self.send_bytes(IMPORT_MAP_BYTES, 'application/json'); return
        if self.path == '/cocos-js/cc.3a6f8.js':
            self.send_bytes(CC_BYTES, 'application/javascript'); return
        if self.path == '/index.01654.js':
            self.send_bytes(INDEX_JS_BYTES, 'application/javascript'); return
        if self.path == '/application.7ea34.js':
            self.send_bytes(APP_JS_BYTES, 'application/javascript'); return
        if self.path == '/src/chunks/bundle.912a5.js':
            self.send_bytes(CHUNK_JS_BYTES, 'application/javascript'); return
        if self.path == '/src/settings.bb84b.json':
            body = json.dumps({
                'scripting': {'scriptPackages': ['../src/chunks/bundle.912a5.js']},
                'assets': {
                    'server': cdn,
                    'remoteBundles': ['resources'],
                    'bundleVers': {'resources': 'bdc8a'}
                }
            }).encode('utf-8')
            self.send_bytes(body, 'application/json'); return
        self.send_response(404); self.end_headers()


class CdnServer(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_cdn(self, body, ct):
        self.send_response(200)
        self.send_header('Content-Type', ct)
        self.send_header('Cache-Control', 'public, immutable, max-age=31536000')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        CDN_HITS[self.path] += 1
        prefix = f"/web/{STATE['release']}/remote/resources/"
        if not self.path.startswith(prefix):
            self.send_response(404); self.end_headers(); return
        rel = self.path[len(prefix):]
        if rel == 'config.bdc8a.json':
            cfg = {
                'importBase': 'import',
                'nativeBase': 'native',
                'types': ['cc.JsonAsset', 'cc.ImageAsset', 'cc.AudioClip', 'cc.TTFFont'],
                'uuids': [TABLE_COMPRESSED, IMG_COMPRESSED, AUDIO_COMPRESSED, FONT_COMPRESSED],
                'paths': {
                    '0': ['data/tables/liveness', 0],
                    '1': ['legacy/ui/hero', 1],
                    '2': ['legacy/audio/se_dig', 2],
                    '3': ['legacy/res/ui/fonts/general', 3],
                },
                'versions': {
                    'import': [0, '1ddd6', 1, 'a2533'],
                    'native': [1, 'ade54', 2, 'b1234', 3, 'c5678'],
                }
            }
            self.send_cdn(json.dumps(cfg).encode('utf-8'), 'application/json'); return
        if rel == 'index.bdc8a.js':
            self.send_cdn(BUNDLE_JS_BYTES, 'application/javascript'); return
        if rel == f'import/00/{TABLE_DECODED}.1ddd6.json':
            self.send_cdn(TABLE_JSON_BYTES, 'application/json'); return
        if rel == f'import/00/{IMG_DECODED}.a2533.json':
            self.send_cdn(IMG_IMPORT_BYTES, 'application/json'); return
        if rel == f'native/00/{IMG_DECODED}.ade54.png':
            self.send_cdn(IMG_PNG_BYTES, 'image/png'); return
        if rel == f'native/00/{AUDIO_DECODED}.b1234.mp3':
            self.send_cdn(AUDIO_MP3_BYTES, 'audio/mpeg'); return
        if rel == f'native/6b/{FONT_DECODED}.c5678.ttf':
            self.send_cdn(FONT_TTF_BYTES, 'font/ttf'); return
        self.send_response(404); self.end_headers()


def run_profile(data_dir, port, profile):
    env = dict(os.environ, AANDM_DATA_DIR=str(data_dir), AANDM_SMOKE='1',
               AANDM_BOOTSTRAP_FIXTURE_PORT=str(port), AANDM_PRELOAD_FIXTURE='1')
    for k in ('AANDM_BACKGROUND_SMOKE', 'AANDM_MULTI_SMOKE', 'AANDM_PUBLIC_SMOKE'):
        env.pop(k, None)
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = 7  # SW_SHOWMINNOACTIVE
    subprocess.run([str(EXE), '--profile', profile], env=env, startupinfo=si, check=True, timeout=45)
    pdir = data_dir if profile == 'main' else data_dir / 'Profiles' / profile
    return json.loads((pdir / 'asset-cache-fixture.json').read_text('utf-8-sig'))


def main():
    expected_hashes = [
        sha256(b).hexdigest() for b in [
            STYLE_BYTES, CC_BYTES, CHUNK_JS_BYTES, BUNDLE_JS_BYTES,
            TABLE_JSON_BYTES, IMG_IMPORT_BYTES, IMG_PNG_BYTES, AUDIO_MP3_BYTES, FONT_TTF_BYTES
        ]
    ]
    data_dir = ROOT / 'dist' / ('creator-preload-fixture-' + token_hex(4))
    failed_store_dir = ROOT / 'dist' / ('creator-preload-store-failure-' + token_hex(4))
    try:
        with ThreadingHTTPServer(('127.0.0.1', 0), OriginServer) as o_srv, \
             ThreadingHTTPServer(('127.0.0.1', 0), CdnServer) as c_srv:
            STATE['cdn_port'] = c_srv.server_address[1]
            o_port = o_srv.server_address[1]
            Thread(target=o_srv.serve_forever, daemon=True).start()
            Thread(target=c_srv.serve_forever, daemon=True).start()
            try:
                # 1) Cold profile: preloader downloads all assets -> WebView2 hits 9/9 with ZERO misses!
                STATE['release'] = 'mxywk20261209-06'
                cold = run_profile(data_dir, o_port, 'main')
                assert cold['error'] is None, cold
                assert cold['data']['hashes'] == expected_hashes, cold
                assert cold['preload']['failed'] == 0 and cold['preload']['downloaded'] >= 9, cold
                assert cold['cache']['hits'] >= 9 and cold['cache']['misses'] == 0, cold
                # Every CDN asset was downloaded ONCE by preloader, ZERO times by WebView2!
                assert CDN_HITS[f'/web/mxywk20261209-06/remote/resources/native/00/{IMG_DECODED}.ade54.png'] == 1, CDN_HITS
                assert CDN_HITS[f'/web/mxywk20261209-06/remote/resources/native/00/{AUDIO_DECODED}.b1234.mp3'] == 1, CDN_HITS
                assert CDN_HITS[f'/web/mxywk20261209-06/remote/resources/native/6b/{FONT_DECODED}.c5678.ttf'] == 1, CDN_HITS

                # 2) Warm different profile on NEW release prefix (-07):
                #    Preloader sees ALL items already cached (pending == 0, downloaded == 0)
                #    and WebView2 hits 9/9 with ZERO CDN hits on -07!
                STATE['release'] = 'mxywk20261209-07'
                warm = run_profile(data_dir, o_port, '20261209000000000000000000000077')
                assert warm['error'] is None, warm
                assert warm['data']['hashes'] == expected_hashes, warm
                assert warm['preload']['pending'] == 0 and warm['preload']['downloaded'] == 0, warm
                assert warm['cache']['hits'] >= 9 and warm['cache']['misses'] == 0, warm
                assert sum(v for k, v in CDN_HITS.items() if 'mxywk20261209-07' in k) == 0, CDN_HITS

                # 3) A directory at one asset's final path forces the atomic cache move to fail.
                #    The preloader must report that asset as failed instead of downloaded.
                STATE['release'] = 'mxywk20261209-08'
                origin_authority = f'http://127.0.0.1:{o_port}'
                cdn_authority = f'http://127.0.0.1:{STATE["cdn_port"]}'
                canonical_png = f'/remote/resources/native/00/{IMG_DECODED}.ade54.png'
                origin_key = sha256(origin_authority.encode('utf-8')).hexdigest()
                asset_key = sha256(f'{cdn_authority}|{canonical_png}'.encode('utf-8')).hexdigest()
                collision_path = (failed_store_dir / 'fixture-cache' / origin_key / 'creator-v1' /
                                  asset_key[:2] / (asset_key + '.ccache'))
                collision_path.mkdir(parents=True)
                failed_store = run_profile(failed_store_dir, o_port, 'main')
                assert failed_store['error'] is None, failed_store
                assert failed_store['data']['hashes'] == expected_hashes, failed_store
                assert failed_store['preload']['failed'] == 1, failed_store
                assert failed_store['cache']['misses'] >= 1, failed_store
                assert CDN_HITS[f'/web/mxywk20261209-08{canonical_png}'] == 2, CDN_HITS
            finally:
                o_srv.shutdown()
                c_srv.shutdown()

        print(json.dumps({
            'result': 'passed',
            'coldPreload': cold['preload'],
            'coldWebViewCache': cold['cache'],
            'warmCrossReleasePreload': warm['preload'],
            'warmCrossReleaseWebViewCache': warm['cache'],
            'cdnHitsTotal': sum(CDN_HITS.values()),
            'cdnHitsRelease07': sum(v for k, v in CDN_HITS.items() if 'mxywk20261209-07' in k),
        }, ensure_ascii=False, indent=2))
    finally:
        shutil.rmtree(data_dir, ignore_errors=True)
        shutil.rmtree(failed_store_dir, ignore_errors=True)


if __name__ == '__main__':
    main()
