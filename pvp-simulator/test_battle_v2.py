"""Current native talent integration, separate from historical Lua panel fixtures."""
from __future__ import annotations

import copy
import hashlib
import json
import random
import subprocess
import unittest
from pathlib import Path

from battle_v2 import CATALOG, normalize_talents, run_native
from engine import SimulatorEngine
from sim import load_presets, load_team

HERE = Path(__file__).resolve().parent


class BattleV2Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.eng = SimulatorEngine()
        cls.f2 = json.loads((HERE / 'examples/current_f2_battle_v2.json').read_text(encoding='utf8'))
        cls.presets = load_presets()

    def test_pinned_native_source_and_catalog(self) -> None:
        manifest = json.loads((HERE / 'native/battle_v2_manifest.json').read_text(encoding='utf8'))
        self.assertEqual(hashlib.sha256((HERE / 'native/battle_v2_native.js').read_bytes()).hexdigest(), manifest['modules_sha256'])
        self.assertEqual(run_native({'op': 'catalog'}), CATALOG)
        self.assertEqual(len(CATALOG['talents']), 51)

    def test_f2_saved_without_roster_or_talent_mutation(self) -> None:
        original = copy.deepcopy(self.f2)
        info = self.eng.inspect_team(self.f2, mode='server30')
        self.assertEqual(info['base_stats'], {'speed': 64, 'defense': 255, 'dodge': 895, 'authority': 380})
        self.assertEqual(info['battle_v2_talents']['used'], 30)
        self.assertEqual(info['battle_v2_talents']['pool'], {'crit': 0, 'guard': 0, 'heal': 29, 'universal': 1, 'total': 30})
        self.assertTrue(any('19000086' in warning for warning in info['violations']))
        before = self.eng.simulate_trace(self.f2, self.presets['friend_3YPN0'], mode='server30')
        self.assertEqual(before['a_effective']['lethal_charges'], 2)
        self.assertEqual(before['battle_v2_report']['version'], 2)
        self.assertTrue(all(event['dmg_to_enemy'] >= 0 for event in before['events']))
        self.assertEqual(before, self.eng.simulate_trace(self.f2, self.presets['friend_3YPN0'], mode='server30'))
        self.assertEqual(self.f2, original)
        bare = copy.deepcopy(self.f2)
        bare['battle_v2_talents']['ranks'] = {}
        after = self.eng.simulate_trace(bare, self.presets['friend_3YPN0'], mode='server30')
        self.assertEqual(after['a_effective']['lethal_charges'], 0)
        self.assertNotEqual(before['events'], after['events'])
        self.assertEqual(self.eng.simulate_trace(self.f2, self.presets['friend_3YPN0'], mode='server30'), before)

    def test_both_sides_use_v2_and_symmetric_counts(self) -> None:
        result = self.eng.simulate_series(self.presets['friend_3YPN0'], self.f2, runs_each=8, mode='server30')
        self.assertEqual(result['battle_engine'], 'battle_v2')
        self.assertEqual(result['talent_points'], [0, 30])
        self.assertEqual(result['total'], 16)
        self.assertEqual(result['wins'] + result['losses'] + result['draws'], 16)
        self.assertEqual(result['wins'], result['a_as_left']['wins'] + result['a_as_right']['wins'])
        declared_zero = copy.deepcopy(self.f2)
        declared_zero['battle_v2_talents']['ranks'] = {}
        self.assertEqual(self.eng.simulate_series(declared_zero, self.presets['friend_3YPN0'], runs_each=1)['battle_engine'], 'battle_v2')

    def test_invalid_inputs_fail_closed(self) -> None:
        genres = [2] * 29 + [0]
        base = self.f2['battle_v2_talents']
        cases = [None, [], {'unknown_node': 1}, {'vital_guard': True}, {'vital_guard': -1},
                 {'vital_guard': 1.5}, {'vital_guard': 4}, {'healing_mastery': 5},
                 {'vital_guard': 1, '生机护体': 1}]
        for ranks in cases:
            with self.subTest(ranks=ranks), self.assertRaises(ValueError):
                normalize_talents({**base, 'ranks': ranks}, genres)
        for field, value in [('rulesVersion', 'unknown'), ('pool', {**base['pool'], 'total': 29})]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                normalize_talents({**base, field: value}, genres)
        changed = copy.deepcopy(self.f2)
        changed['slots'][0]['id'] = 22000007
        with self.assertRaisesRegex(ValueError, '点数池'):
            self.eng.simulate_trace(changed, self.f2)

    def test_python_validation_matches_native(self) -> None:
        rng = random.Random(20261204)
        requests, expected = [], []
        for i in range(140):
            genres = [rng.randrange(5) for _ in range(30)] if i < 100 else [2] * 29 + [0]
            pool = dict.fromkeys(['crit', 'guard', 'heal', 'universal'], 0)
            for genre in genres:
                pool[{1: 'crit', 2: 'heal', 3: 'guard'}.get(genre, 'universal')] += 1
            pool['total'] = 30
            ranks = {node['id']: rng.randint(0, node['maxRank']) for node in rng.sample(CATALOG['talents'], rng.randrange(12))}
            if i == 139:
                ranks = self.f2['battle_v2_talents']['ranks']
            value = {'rulesVersion': CATALOG['rulesVersion'], 'pool': pool, 'ranks': ranks}
            requests.append({'op': 'validate', 'styles': genres, 'talents': value})
            try:
                expected.append(normalize_talents(value, genres))
            except ValueError:
                expected.append(False)
        for node in CATALOG['talents']:
            ranks = {}
            for school in node['schools']:
                spent = 0
                for earlier in sorted(CATALOG['talents'], key=lambda item: item['unlockPoints']):
                    if (earlier['branch'] != school or earlier['unlockPoints'] >= node['unlockPoints'] or
                            earlier['tier'] in ('capstone', 'mastery')):
                        continue
                    rank = min(earlier['maxRank'], max(0, node['unlockPoints'] - spent))
                    if rank:
                        ranks[earlier['id']] = rank
                        spent += rank * earlier['cost']
            ranks[node['id']] = node['maxRank']
            value = {'rulesVersion': CATALOG['rulesVersion'],
                     'pool': {'crit': 0, 'guard': 0, 'heal': 0, 'universal': 30, 'total': 30}, 'ranks': ranks}
            requests.append({'op': 'validate', 'styles': [0] * 30, 'talents': value})
            expected.append(normalize_talents(value, [0] * 30))
        result = subprocess.run(['node', str(HERE / 'battle_v2_runner.mjs')],
            input=''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in requests), capture_output=True, encoding='utf8', check=True)
        actual = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual(len(actual), len(expected))
        for index, (native, local) in enumerate(zip(actual, expected)):
            self.assertEqual(native['ok'], local is not False, f'case {index}')
            if native['ok']:
                self.assertEqual(native['result'], local)

    def test_cli_preserves_talents_in_image_import(self) -> None:
        self.assertEqual(self.presets['current_f2_battle_v2'], self.f2)
        wrapped = {'roster': {'slots': self.f2['slots'], 'weapon_id': 9}, 'runes': self.f2['runes'],
                   'battle_v2_talents': self.f2['battle_v2_talents']}
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            ref = Path(tmp) / 'formation.json'
            ref.write_text(json.dumps(wrapped), encoding='utf8')
            self.assertEqual(load_team(str(ref), {})['battle_v2_talents'], self.f2['battle_v2_talents'])

    def test_native_mechanics_scenarios(self) -> None:
        result = subprocess.run(['node', '--test', str(HERE / 'test_battle_v2.mjs')],
                                capture_output=True, encoding='utf8', check=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)
