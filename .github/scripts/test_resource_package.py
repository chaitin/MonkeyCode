import hashlib
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import resource_package as rp


class ResourcePackageTest(unittest.TestCase):
    version = '26.1127.2'

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = dict(GITHUB_RUN_ID='75', GITHUB_REF_TYPE='tag', GITHUB_REF_NAME='v' + self.version)
        for target, (index, *extensions) in rp.DESKTOP.items():
            base = 'resource-' + target.replace('/', '-') + '/'
            self.put(base + index)
            for ext in extensions:
                path = base + '产品-' + self.version + '-x' + ext
                self.put(path)
                if ext in ('.exe', '.dmg', '.zip'):
                    self.put(path + '.blockmap')
        for arch in ('arm64', 'x64'):
            for name in ('latest.json', 'release.json', f'LICENSES-{self.version}.txt', f'monkeyai-runtime-{self.version}-linux-{arch}'):
                self.put(f'monkeyai-runtime-linux-{arch}/linux/{arch}/{name}')
        self.put('resource-android/release-android.json')
        self.put('resource-android/apk/产品-' + self.version + '-android-arm64.apk')

    def put(self, path, data=b'fixture'):
        dest = self.root/path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)

    def build(self):
        return rp.package(self.root, self.root/'out', self.version, self.env)

    def test_tag_and_oem(self):
        for profile in ('', 'brand'):
            with self.subTest(profile=profile):
                if profile:
                    self.env['MONKEYAI_OEM_PROFILE'] = profile
                    self.put('resource-profile/brand.json', json.dumps({'id': profile, 'names': {'zh': '品牌<&'}}).encode())
                    self.put('resource-profile/icon-1024.png')
                path = self.build()
                self.assertEqual(path.name, ('brand-' if profile else '') + 'v26.1127.2.zip')
                with zipfile.ZipFile(path) as z:
                    m = json.loads(z.read('manifest.json'))
                    digest = m.pop('manifest_sha256')
                    self.assertEqual(digest, 'sha256:' + hashlib.sha256(rp.encode(m)).hexdigest())
                    dist = m['client_dist']
                    self.assertEqual(len(dist['targets']), 9)
                    self.assertEqual('oem_profile' in dist, bool(profile))
                    if profile:
                        self.assertEqual(z.read(dist['oem_profile']['logo_file']), b'fixture')
                    self.assertEqual(set(z.namelist()), {'manifest.json'} | {f['path'] for f in dist['files']})
                    for f in dist['files']:
                        data = z.read(f['path'])
                        self.assertEqual(f['size'], len(data))
                        self.assertEqual(f['sha256'], 'sha256:' + hashlib.sha256(data).hexdigest())

    def test_branch_does_not_replace_tag_or_declare_unsigned_runtime(self):
        self.env.update(GITHUB_REF_TYPE='branch', GITHUB_REF_NAME='feat/a')
        path = self.build()
        self.assertEqual(path.name, 'v26.1127.2-build-75.zip')
        with zipfile.ZipFile(path) as z:
            self.assertFalse(any('/runtime/' in n for n in z.namelist()))

    def test_missing_blockmap(self):
        next(self.root.glob('resource-win7-x64/*.blockmap')).unlink()
        with zipfile.ZipFile(self.build()) as z:
            self.assertFalse(any('win7/' in n and n.endswith('.blockmap') for n in z.namelist()))

    def test_mobile_only_and_empty(self):
        self.root = self.root/'subset'
        self.env['MONKEYAI_OEM_PROFILE'] = 'brand'
        self.put('resource-profile/brand.json', b'{"id":"brand","names":{"zh":"Demo"}}')
        self.put('resource-profile/icon-1024.png')
        self.put('resource-ios/unsigned.ipa')
        with zipfile.ZipFile(self.build()) as z:
            self.assertEqual(z.namelist(), ['manifest.json'])
            section = json.loads(z.read('manifest.json'))['client_dist']
            self.assertEqual((section['version'], section['targets'], section['files']), (self.version, [], []))
        self.env['GITHUB_REF_TYPE'] = 'branch'
        self.put('resource-ohos/test.app')
        self.put('resource-ohos/test.hap')
        with zipfile.ZipFile(self.build()) as z:
            self.assertEqual(z.read(rp.PREFIX + 'mobile/ohos/test.app'), b'fixture')
            self.assertFalse(any(n.endswith(('.ipa', '.hap')) for n in z.namelist()))

    def test_size_limit(self):
        with patch.object(rp, 'LIMIT', 1), self.assertRaises(ValueError):
            self.build()

    def test_store_targets_require_version_specific_marker(self):
        self.put('resource-android/release-android.json', json.dumps({'platform': 'android', 'versions': {self.version: {'android': {}}}}).encode())
        self.put('store-channels.json', json.dumps({'platforms': ['ios'], 'ios': {'channel': 'testflight'}}).encode())
        with zipfile.ZipFile(self.build()) as z:
            feed = json.loads(z.read(rp.PREFIX + 'mobile/release-ios.json'))
            self.assertEqual(feed['versions'][self.version], {'ios': {'channel': 'testflight'}})
            self.assertNotIn(rp.PREFIX + 'mobile/release-harmonyos.json', z.namelist())
