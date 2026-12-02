"""从同一次 Actions 运行的产物构造可导入的 ZIP。"""
import hashlib
import json
import os
import re
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path


LIMIT = 5 * 1024**3
PREFIX = 'client-dist-objects/'
DESKTOP = {
    'win/x64': ('latest.yml', '.exe'), 'win7/x64': ('latest.yml', '.exe'),
    'mac/arm64': ('latest-mac.yml', '.dmg', '.zip'), 'mac/x64': ('latest-mac.yml', '.dmg', '.zip'),
    'linux/x64': ('latest-linux.yml', '.AppImage', '.deb'),
    'linux/arm64': ('latest-linux-arm64.yml', '.AppImage', '.deb'),
}


def encode(obj):
    # 服务端 ManifestDigest 保留字段顺序，忽略 manifest_sha256，使用 Go JSON 转义。
    value = json.dumps(obj, ensure_ascii=False, separators=(',', ':'))
    for char in '<>&\u2028\u2029':
        value = value.replace(char, '\\u%04x' % ord(char))
    return value.encode()


def package(root, output, version, env):
    profile = env.get('MONKEYAI_OEM_PROFILE', '')
    tag = env['GITHUB_REF_TYPE'] == 'tag'
    run = int(env['GITHUB_RUN_ID'])
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) or run < 1:
        raise ValueError('版本或任务号无效')
    if tag and env['GITHUB_REF_NAME'] != 'v' + version:
        raise ValueError('tag 与客户端版本不一致')
    if profile and not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', profile):
        raise ValueError('无效的 OEM profile ID')
    label = 'v' + version + ('' if tag else '-build-' + str(run))
    files, targets, seen = {}, [], set()

    def add(src, rel):
        if not src.exists() and not src.is_symlink():
            return
        path = PREFIX + rel
        if (not src.is_file() or src.resolve() != src.absolute() or path.casefold() in seen or
                any(not s or s in ('.', '..') or re.search(r'[\\:\x00-\x1f]', s) for s in path.split('/'))):
            raise ValueError(f'文件缺失、路径不安全或重复：{src}')
        seen.add(path.casefold())
        files[path] = src

    for target, (index, *extensions) in DESKTOP.items():
        directory = root / ('resource-' + target.replace('/', '-'))
        dest = 'desktop/' + target
        before = len(files)
        add(directory/index, dest + '/' + index)
        for ext in extensions:
            matches = sorted(p for p in directory.glob('*' + ext) if '-' + version + '-' in p.name)
            for p in matches:
                add(p, dest + '/' + p.name)
                blockmap = p.with_name(p.name + '.blockmap')
                if ext in ('.exe', '.dmg', '.zip') or blockmap.exists():
                    add(blockmap, dest + '/' + blockmap.name)
        if len(files) > before:
            targets.append(dest)

    if tag:
        for arch in ('arm64', 'x64'):
            directory = root / ('monkeyai-runtime-linux-' + arch) / 'linux' / arch
            dest = 'runtime/linux/' + arch
            before = len(files)
            for name in ('latest.json', 'release.json', f'monkeyai-runtime-{version}-linux-{arch}', f'LICENSES-{version}.txt'):
                add(directory/name, f'desktop/{dest}/{name}')
            if len(files) > before:
                targets.append(dest)

    mobile = root/'resource-android'
    before = len(files)
    add(mobile/'release-android.json', 'mobile/release-android.json')
    apks = list((mobile/'apk').glob(f'*-{version}-*.apk'))
    for apk in apks:
        add(apk, 'mobile/apk/' + apk.name)
    if len(files) > before:
        targets.append('mobile/android')
    apps = sorted((root/'resource-ohos').glob('*.app'))
    for app in apps:
        add(app, 'mobile/ohos/' + app.name)
    if apps:
        targets.append('mobile/ohos')
    marker = root/'store-channels.json'
    if tag and not profile and marker.exists() and (mobile/'release-android.json').is_file():
        published = json.loads(marker.read_bytes())
        for platform in ('ios', 'harmonyos'):
            if platform not in published['platforms']:
                continue
            feed = json.loads((mobile/'release-android.json').read_bytes())
            feed['platform'] = platform
            entry = feed['versions'][version]
            del entry['android']
            entry[platform] = published[platform]
            name = f'release-{platform}.json'
            (mobile/name).write_bytes(encode(feed))
            add(mobile/name, 'mobile/' + name)
            targets.append('mobile/' + platform)
    section = {'schema_version': 1, 'version': version, 'targets': sorted(targets)}
    if profile:
        directory = root/'resource-profile'
        brand = json.loads((directory/'brand.json').read_bytes())
        name = brand['names']['zh']
        if brand['id'] != profile or not name.strip():
            raise ValueError('OEM profile 与派发任务不匹配')
        section['oem_profile'] = {'id': profile, 'product_name': name}
        if files and (directory/'icon-1024.png').is_file():
            add(directory/'icon-1024.png', '.assets/logo.png')
            section['oem_profile']['logo_file'] = PREFIX + '.assets/logo.png'

    if sum(p.stat().st_size for p in files.values()) > LIMIT:
        raise ValueError('解压后超过 5 GiB')
    output.mkdir(parents=True, exist_ok=True)
    archive = output / ((profile + '-' if profile else '') + label + '.zip')
    records = []
    with zipfile.ZipFile(archive, 'x', zipfile.ZIP_STORED) as z:
        for path, src in sorted(files.items()):
            digest, count = hashlib.sha256(), 0
            with src.open('rb') as f, z.open(path, 'w', force_zip64=True) as out:
                while chunk := f.read(1024**2):
                    out.write(chunk)
                    digest.update(chunk)
                    count += len(chunk)
            records.append({'path': path, 'size': count, 'sha256': 'sha256:' + digest.hexdigest()})
        section['files'] = records
        manifest = {'publisher_id': 'monkeyai', 'release_id': str(uuid.uuid4()), 'version': run,
                    'generated_at': datetime.now(timezone.utc).isoformat(), 'client_dist': section}
        manifest['manifest_sha256'] = 'sha256:' + hashlib.sha256(encode(manifest)).hexdigest()
        data = encode(manifest)
        if sum(r['size'] for r in records) + len(data) > LIMIT:
            raise ValueError('解压后超过 5 GiB')
        z.writestr('manifest.json', data)
    return archive


if __name__ == '__main__':
    version = json.loads(Path('apps/desktop/package.json').read_bytes())['version']
    archive = package(Path('dist/resource-input'), Path('dist/resource-output'), version, os.environ)
    with open(os.environ['GITHUB_ENV'], 'a') as f:
        print('RESOURCE_ZIP=' + str(archive), file=f)
    print(archive)
