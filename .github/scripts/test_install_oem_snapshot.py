import io
import json
from pathlib import Path
import tempfile
import unittest
import zipfile
from importlib.util import module_from_spec, spec_from_file_location

spec = spec_from_file_location('snapshot', Path(__file__).with_name('install-oem-snapshot.py'))
snapshot = module_from_spec(spec)
spec.loader.exec_module(snapshot)


class SnapshotTest(unittest.TestCase):
    def test_origin_allowlist(self):
        from snapshot_source import verify_origin
        for origin, allowed in [
            ('https://monkeyai-skin.app.baizhi.cloud', True),
            ('https://monkeyai-skin.app.baizhiyun.vip', True),
            ('http://monkeyai-skin.app.baizhi.cloud', False),
            ('https://monkeyai-skin.app.baizhi.cloud.example.org', False),
        ]:
            env = dict(OEM_SNAPSHOT_ORIGIN=origin)
            if allowed:
                self.assertEqual(verify_origin(env), origin)
            else:
                with self.assertRaises(ValueError):
                    verify_origin(env)

    def test_install_contract(self):
        profile = 'p-' + 'a'*24
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root/'oem').mkdir()
            out = io.BytesIO()
            with zipfile.ZipFile(out, 'w') as z:
                z.writestr('oem/'+profile+'/brand.json', json.dumps({'id':profile, 'schema':2}))
                z.writestr('oem/'+profile+'/strings/fr-FR.json', '{}')
            data = out.getvalue()
            snapshot.install(data,profile,root)
            self.assertTrue((root/'oem'/profile/'strings/fr-FR.json').is_file())
            with self.assertRaises(ValueError):
                snapshot.install(data,profile,root)
