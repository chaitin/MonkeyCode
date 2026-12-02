"""在分配平台 runner 前，从本次 profile 生成构建计划。"""
import json
import os
import re
from pathlib import Path

DEFAULT = ['android', 'ios', 'win', 'win7', 'linux', 'mac']


def plan(brand, legacy_ohos=False, only_ohos=False):
    platforms = brand.get('platforms', DEFAULT + (['ohos'] if legacy_ohos else []))
    if not isinstance(platforms, list) or not platforms or any(p not in DEFAULT + ['ohos'] for p in platforms) or len(set(platforms)) != len(platforms):
        raise ValueError('brand.json 的 platforms 必须是非空且不重复的平台数组')
    if only_ohos:
        platforms = ['ohos'] if 'ohos' in platforms else []
    rows = []
    for platform, arch in [('win', 'x64'), ('win7', 'x64'), ('linux', 'x64'), ('linux', 'arm64')]:
        if platform not in platforms:
            continue
        windows = platform in ('win', 'win7')
        row = dict(os=['self-hosted', 'windows' if windows else 'linux', 'x64'],
                   target='--win7' if platform == 'win7' else f'--{platform} --{arch}',
                   platform='win' if windows else 'linux', artifact=f'{platform}-{arch}', arch=arch)
        if platform == 'win7':
            row['flavor'] = 'win7'
        rows.append(row)
    return platforms, rows


if __name__ == '__main__':
    profile = os.environ.get('MONKEYAI_OEM_PROFILE')
    brand = {}
    if profile:
        if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', profile):
            raise ValueError('OEM 标识无效')
        brand = json.loads((Path('oem') / profile / 'brand.json').read_bytes())
    only = os.environ.get('ONLY_OHOS') == 'true'
    legacy = only or (os.environ['GITHUB_REF_TYPE'] == 'tag' and not os.environ.get('SNAPSHOT'))
    platforms, rows = plan(brand, legacy, only)
    with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
        print('platforms=' + json.dumps(platforms), file=out)
        print('desktop=' + json.dumps({'include': rows}), file=out)
