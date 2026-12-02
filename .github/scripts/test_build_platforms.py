import unittest
from build_platforms import plan


class BuildPlatformsTest(unittest.TestCase):
    def test_win7_is_not_modern_windows(self):
        platforms, rows = plan({'platforms': ['win7', 'ios']})
        self.assertEqual(platforms, ['win7', 'ios'])
        self.assertEqual([r['artifact'] for r in rows], ['win7-x64'])

    def test_legacy_and_explicit_ohos(self):
        self.assertNotIn('ohos', plan({})[0])
        self.assertIn('ohos', plan({}, legacy_ohos=True)[0])
        self.assertEqual(plan({'platforms': ['ohos']}), (['ohos'], []))
        for invalid in ([], ['windows'], ['ios', 'ios'], 'ios'):
            with self.assertRaises(ValueError):
                plan({'platforms': invalid})
