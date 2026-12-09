"""Strict talent input handling and the offline native Battle V2 process bridge."""
from __future__ import annotations

import copy
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
CATALOG = json.loads((HERE / 'battle_v2_talent_catalog.json').read_text(encoding='utf8'))
DEFINITIONS = {key: row for row in CATALOG['talents'] for key in (row['id'], row['name'])}
SCHOOLS = ('crit', 'guard', 'heal')


def normalize_talents(value: Any, genres: list[int]) -> dict[str, Any] | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError('Battle V2 天赋必须为对象')
    if value.get('rulesVersion') != CATALOG['rulesVersion']:
        raise ValueError('Battle V2 天赋规则版本不匹配')
    pool = dict.fromkeys((*SCHOOLS, 'universal'), 0)
    pool['total'] = min(CATALOG['pointLimit'], len(genres))
    for genre in genres[:pool['total']]:
        pool[{1: 'crit', 2: 'heal', 3: 'guard'}.get(genre, 'universal')] += 1
    supplied = value.get('pool')
    if (not isinstance(supplied, dict) or supplied.keys() != pool.keys() or
            any(type(supplied[k]) is not int or supplied[k] != n for k, n in pool.items())):
        raise ValueError('天赋点数池与当前阵容流派不一致，请重新读取或配点')
    raw = value.get('ranks')
    if not isinstance(raw, dict):
        raise ValueError('无效天赋配点')
    ranks: dict[str, int] = {}
    for key, rank in raw.items():
        node = DEFINITIONS.get(key)
        if node is None:
            raise ValueError(f'天赋节点不存在: {key}')
        if node['id'] in ranks:
            raise ValueError(f"{node['name']}重复配点")
        if type(rank) is not int or not 0 <= rank <= node['maxRank']:
            raise ValueError(f"{node['name']}等级无效")
        ranks[node['id']] = rank
    active = [node for node in CATALOG['talents'] if ranks.get(node['id'], 0)]
    if sum(node['tier'] == 'capstone' for node in active) > 1:
        raise ValueError('全树最多可选一个终极天赋')
    if any(node['tier'] == 'mastery' for node in active) and any(node['tier'] == 'junction' for node in active):
        raise ValueError('单系精通与双系合修互斥')
    for node in active:
        for school in node['schools']:
            # Native prerequisites only count earlier tiers of the same branch.
            spent = sum(ranks.get(other['id'], 0) * other['cost'] for other in CATALOG['talents']
                        if other['branch'] == school and
                        (node['tier'] == 'junction' or other['unlockPoints'] < node['unlockPoints']))
            if spent < node['unlockPoints']:
                raise ValueError(f"{node['name']}需要{school}前置投入 {node['unlockPoints']} 点")
    school_spent = {school: 0 for school in SCHOOLS}
    for node in active:
        for school in node['schools']:
            school_spent[school] += ranks[node['id']] * node.get('hybridCost', {}).get(school, node['cost'])
    used = sum(school_spent.values())
    remaining = {school: max(0, pool[school] - school_spent[school]) for school in SCHOOLS}
    remaining['universal'] = pool['universal'] - sum(max(0, school_spent[school] - pool[school]) for school in SCHOOLS)
    if used > CATALOG['pointLimit']:
        raise ValueError(f"天赋投入超过 {CATALOG['pointLimit']} 点")
    if used > pool['total']:
        raise ValueError('当前阵容可用天赋点不足')
    if remaining['universal'] < 0:
        raise ValueError('本系及通用天赋点不足')
    return {'rulesVersion': CATALOG['rulesVersion'], 'pool': pool, 'ranks': ranks,
            'used': used, 'remaining': remaining, 'schoolSpent': school_spent}


def run_native(request: dict[str, Any]) -> Any:
    node = shutil.which('node')
    if node is None:
        raise RuntimeError('Battle V2 模拟需要 Node.js 18+（未找到 node）；请安装后重试')
    result = subprocess.run([node, str(HERE / 'battle_v2_runner.mjs')],
                            input=json.dumps(request, ensure_ascii=False) + '\n',
                            encoding='utf8', capture_output=True, check=False,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if result.returncode:
        raise RuntimeError(f'Battle V2 引擎退出: {result.stderr.strip()}')
    try:
        response = json.loads(result.stdout)
    except (ValueError, TypeError) as exc:
        raise RuntimeError(f'Battle V2 引擎返回无效结果: {result.stderr.strip()}') from exc
    if not response['ok']:
        raise ValueError(response['error'])
    return response['result']


def public_catalog() -> dict[str, Any]:
    return copy.deepcopy(CATALOG)
