"""Fresh EXE cache/preload regression above MAX_PATH; loopback fixtures, no game accounts."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
EDITIONS = {
    'official': '冒险与挖矿自动助手-优化版.exe',
    'lowload': '冒险与挖矿自动助手-低负载版.exe',
    'testpvp': '冒险与挖矿自动助手-测试服PvP版.exe',
}


def main():
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build-dir', type=Path, default=ROOT / 'dist')
    parser.add_argument('--edition', choices=[*EDITIONS, 'all'], default='all')
    parser.add_argument('--json-out', type=Path)
    args = parser.parse_args()
    editions = list(EDITIONS) if args.edition == 'all' else [args.edition]
    binaries = {e: (args.build_dir / EDITIONS[e]).resolve(strict=True) for e in editions}
    environment = {k: v for k, v in os.environ.items() if not k.startswith('AANDM_')}
    environment.update(AANDM_SMOKE='1', AANDM_ALLOW_SCHTASKS='0', PYTHONUTF8='1', PYTHONIOENCODING='utf-8')
    scratch = ROOT / '.scratch'
    scratch.mkdir(exist_ok=True)
    results = []
    base = Path(tempfile.mkdtemp(prefix='creator-path-', dir=scratch))
    cleanup_error = ''
    try:
        # Keep browser/profile roots below MAX_PATH while the two cache hashes
        # necessarily take the final asset path above 260 characters.
        padding = max(16, 112 - len(str(base)) - 1)
        layout = base / ('深层-' + 'x' * padding)
        (layout / 'dist').mkdir(parents=True)
        sample_data = layout / 'dist' / 'creator-preload-fixture-00000000'
        sample_cache = sample_data / 'fixture-cache' / ('0' * 64) / 'creator-v1' / '00' / (('1' * 64) + '.ccache')
        if len(str(sample_data)) >= 210 or len(str(sample_cache)) <= 260:
            raise RuntimeError('Fixture must keep its profile root short and its hashed cache path above 260 characters')
        for edition, binary in binaries.items():
            digest = hashlib.sha256(binary.read_bytes()).hexdigest()
            for filename in ['test_creator_asset_cache.py', 'test_creator_preloader.py']:
                wrapper = (
                    'import runpy;from pathlib import Path;'
                    'm=runpy.run_path(' + repr(str(ROOT / 'tools' / filename)) + ');'
                    'g=m["main"].__globals__;g["ROOT"]=Path(' + repr(str(layout)) + ');'
                    'g["EXE"]=Path(' + repr(str(binary)) + ');m["main"]()'
                )
                name = edition + '/' + filename.removesuffix('.py')
                print('RUN ' + name, flush=True)
                try:
                    completed = subprocess.run([sys.executable, '-I', '-c', wrapper], cwd=ROOT,
                                               env=environment, stdout=subprocess.PIPE,
                                               stderr=subprocess.STDOUT, timeout=150)
                    output = completed.stdout.decode('utf-8', errors='replace')
                    code = completed.returncode
                except subprocess.TimeoutExpired as error:
                    output = (error.stdout or b'').decode('utf-8', errors='replace') + '\nTimed out after 150 seconds'
                    code = -1
                print(output, flush=True)
                results.append({'name': name, 'passed': code == 0, 'exitCode': code,
                                'exeSha256': digest, 'output': output})
        summary = {'passed': all(r['passed'] for r in results), 'offline': True,
                   'realAccountUsed': False, 'registeredWindowsTasks': False,
                   'sampleProfileRootLength': len(str(sample_data)),
                   'sampleCachePathLength': len(str(sample_cache)), 'results': results}
    finally:
        # WebView2 crashpad may briefly retain handles after its parent EXE exits.
        # Retry only our own newly created fixture tree; never kill shared browsers.
        for attempt in range(101):
            try:
                shutil.rmtree(base)
                cleanup_error = ''
                break
            except FileNotFoundError:
                cleanup_error = ''
                break
            except OSError as error:
                cleanup_error = str(error)
                if attempt < 100:
                    time.sleep(0.25)
    summary['cleanupComplete'] = not base.exists()
    if cleanup_error:
        summary['cleanupError'] = cleanup_error
        summary['passed'] = False
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in summary.items() if k != 'results'}, ensure_ascii=False), flush=True)
    print(f'Creator long paths: {sum(r["passed"] for r in results)}/{len(results)} passed', flush=True)
    return 0 if summary['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
