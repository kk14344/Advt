from pathlib import Path
import re
import subprocess
import sys

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')

root = Path(__file__).resolve().parents[1]
src = root / 'src'

CREATOR_MODULES = [
    '00_core.js',
    '01_mining.js',
    '02_daily_tasks.js',
    '03_growth_tasks.js',
    '04_pvp_tools.js',
    '05_bridge.js',
]


def build_edition(edition: str, lua_only: bool = False, output_dir=None):
    output_dir = Path(output_dir) if output_dir is not None else root / 'dist'
    test_pvp = edition == 'testpvp'
    low_load = edition == 'lowload'

    modules = sorted((src / 'creator').glob('*.js'))
    if [p.name for p in modules] != CREATOR_MODULES:
        raise SystemExit('Creator modules missing or unexpected: ' + ', '.join(p.name for p in modules))

    background_path = src / 'creator_background_guard.js'
    included = modules if test_pvp else [p for p in modules if p.name != '04_pvp_tools.js']
    parts = [background_path.read_text(encoding='utf-8')]
    parts += [p.read_text(encoding='utf-8') for p in included]
    js = '\n'.join(parts)

    if test_pvp:
        js = re.sub(re.escape('1.1.10') + r'(?![-\w.])', '1.1.10-testpvp', js)
        if 'creator-3.8.8' not in js or '1.1.10-testpvp' not in js:
            raise SystemExit('Creator backend/version marker missing')
        inject_path = output_dir / 'AandmAuto.testpvp.inject.js'
    elif low_load:
        for old, new in [
            ("C.VERSION = '1.1.10';", "C.VERSION = '1.1.10-lowload';"),
            ('var CORE_TICK_INTERVAL_MS = 20;', 'var CORE_TICK_INTERVAL_MS = 120;'),
            ('var BATTLE_SKIP_INTERVAL_MS = 16;', 'var BATTLE_SKIP_INTERVAL_MS = 50;'),
            ('var MINING_ACTION_INTERVAL_MS = 30;', 'var MINING_ACTION_INTERVAL_MS = 800;'),
            ('var TASK_STEP_DELAY_SEC = 0.03;', 'var TASK_STEP_DELAY_SEC = 0.45;'),
        ]:
            if old not in js:
                raise SystemExit(f'Missing low-load Creator patch target: {old}')
            js = js.replace(old, new, 1)
        if 'creator-3.8.8' not in js or '1.1.10-lowload' not in js:
            raise SystemExit('Creator backend/version marker missing')
        if 'pvp_deploy_start' in js or 'BattleV2TalentCatalog' in js:
            raise SystemExit('Official-only Creator payload contains PvP tools')
        inject_path = output_dir / 'AandmAuto.lowload.inject.js'
    else:
        if 'creator-3.8.8' not in js or "C.VERSION = '1.1.10'" not in js:
            raise SystemExit('Creator backend/version marker missing')
        if 'pvp_deploy_start' in js or 'BattleV2TalentCatalog' in js:
            raise SystemExit('Official Creator payload contains PvP tools')
        inject_path = output_dir / 'AandmAuto.official.inject.js'

    js += "\n/* Creator operation markers: daily_step rune_step */\n"
    output_dir.mkdir(parents=True, exist_ok=True)
    inject_path.write_text(js, encoding='utf-8')

    if lua_only:
        print(f'Generated payload only ({edition})')
        return None

    compiler = Path(r'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe')
    out_exe = (
        output_dir / '冒险与挖矿自动助手-测试服PvP版.exe'
        if test_pvp
        else (output_dir / '冒险与挖矿自动助手-低负载版.exe' if low_load else output_dir / '冒险与挖矿自动助手-优化版.exe')
    )
    args = [
        str(compiler), '/nologo', '/codepage:65001', '/target:winexe', '/platform:x64', '/optimize+', '/unsafe',
        '/out:' + str(out_exe),
        '/win32icon:' + str(src / 'app.ico'),
        '/win32manifest:' + str(src / 'app.manifest'),
    ]
    if test_pvp:
        args.append('/define:TEST_PVP_EDITION')
    elif low_load:
        args.append('/define:LOW_LOAD_EDITION')

    args += ['/reference:' + s for s in [
        'System.dll', 'System.Core.dll', 'System.Drawing.dll',
        'System.Windows.Forms.dll', 'System.Web.Extensions.dll', 'System.Security.dll',
        'System.IO.Compression.dll',
    ]]
    args += ['/reference:' + str(root / 'lib' / s) for s in [
        'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll',
    ]]
    args.append('/resource:' + str(inject_path) + ',AandmAuto.inject.js')
    args.append('/resource:' + str(src / 'update-config.json') + ',AandmAuto.update-config.json')
    if test_pvp:
        args.append('/resource:' + str(root / 'pvp-simulator/presets.json') + ',AandmAuto.presets.json')
    for name in [
        'AandmAuto.icon.ico', 'AandmAuto.icon.png',
        'AandmAuto.WebView2.Core.dll', 'AandmAuto.WebView2.WinForms.dll', 'AandmAuto.WebView2Loader.dll',
    ]:
        args.append('/resource:' + str(src / name) + ',' + name)
    args += [
        '/resource:' + str(src / 'mine.png') + ',AandmAuto.mine.png',
        '/resource:' + str(background_path) + ',AandmAuto.background.js',
        '/resource:' + str(src / 'fonts/general.ttf') + ',AandmAuto.fonts.general.ttf',
        '/resource:' + str(root / 'original/void-guide.txt') + ',AandmAuto.guide.txt',
    ]
    for name in [
        'buttonbg_1.png', 'buttonbg_2.png', 'buttonbg_3.png', 'buttonbg_4.png', 'buttonbg_5.png', 'buttonbg_7.png', 'buttonbg_12.png',
        'game-headerbar.png', 'game-maintitle_bg.png', 'game-box_bg.png', 'game-ground.png', 'game-cave-bg.png',
        'game-paper_bg1.png', 'game-paper_bg4_d.png', 'game-paper_bg7_d.png', 'game-top_tab.png',
        'game-mainui_rune.png', 'game-mainui_setting.png', 'game-decide_yes.png', 'game-rewardbtn_bg.png',
    ]:
        args.append('/resource:' + str(src / 'art' / name) + ',AandmAuto.art.' + name)
    for name in [
        'game-buttonbg_1.png', 'game-buttonbg_2.png', 'game-buttonbg_3.png', 'game-buttonbg_4.png',
        'game-buttonbg_5.png', 'game-buttonbg_6.png', 'game-buttonbg_7.png', 'game-buttonbg_8.png',
        'game-buttonbg_9.png', 'game-buttonbg_10.png', 'game-buttonbg_11.png', 'game-buttonbg_12.png',
    ]:
        args.append('/resource:' + str(src / 'art' / name) + ',AandmAuto.art.' + name)
    args += [str(p) for p in sorted((src / 'AandmAuto').glob('*.cs'))]
    args.append(str(src / 'Properties/AssemblyInfo.cs'))
    subprocess.run(args, check=True)
    print('Built:', out_exe)
    return out_exe


def main():
    lua_only = '--lua-only' in sys.argv
    if '--all' in sys.argv:
        build_edition('official', lua_only=lua_only)
        build_edition('testpvp', lua_only=lua_only)
    elif '--test-pvp' in sys.argv:
        build_edition('testpvp', lua_only=lua_only)
    elif '--low-load' in sys.argv:
        build_edition('lowload', lua_only=lua_only)
    else:
        build_edition('official', lua_only=lua_only)


if __name__ == '__main__':
    main()
