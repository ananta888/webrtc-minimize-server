import unittest
from activate_caddy import validate_api, validate_ui

class HealthTests(unittest.TestCase):
    def test_api_identity(self):
        validate_api(b'{"service":"codecompass-api","status":"ready"}')
        for bad in [b'<html>Meet</html>', b'{"status":"ok"}', b'{"service":"codecompass-api","status":"failed"}']:
            with self.subTest(bad=bad):
                with self.assertRaises((ValueError,TypeError)):
                    validate_api(bad)
    def test_ui_not_meet(self):
        validate_ui(b'<!doctype html><title>CodeCompass</title>')
        with self.assertRaises(ValueError):
            validate_ui(b'<!doctype html><title>WebRTC R\xc3\xa4ume</title>')


import tempfile
from pathlib import Path
from unittest.mock import patch
import activate_caddy as a
from test_render_caddy import BASE

class ActivationTests(unittest.TestCase):
    def run_scenario(self, mode):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            config=root/'Caddyfile'
            original=BASE.encode()
            config.write_bytes(original)
            backups=root/'backup'
            baseline=('root-hash','config-hash')
            events=[]
            def reload(): events.append('reload')
            def upstream():
                if mode=='unhealthy_upstream': raise RuntimeError('unhealthy')
            def public():
                if mode=='bad_public': raise RuntimeError('wrong API')
            with patch.object(a.os,'geteuid',return_value=0), patch.object(a,'live_container_config',side_effect=config.read_bytes), patch.object(a,'meet_baseline',return_value=baseline), patch.object(a,'upstream_ready',side_effect=upstream), patch.object(a,'validate_candidate'), patch.object(a,'reload',side_effect=reload), patch.object(a,'check_public',side_effect=public):
                if mode=='good':
                    a.apply(config,backups,a.sha(original))
                    self.assertIn(b'codecompass-api:8080',config.read_bytes())
                    self.assertEqual(events,['reload'])
                    self.assertEqual(next(backups.glob('caddy-before-*')).read_bytes(),original)
                else:
                    with self.assertRaises(RuntimeError):
                        a.apply(config,backups,'wrong' if mode=='drift' else a.sha(original))
                    self.assertEqual(config.read_bytes(),original)
                    self.assertEqual(events,['reload','reload'] if mode=='bad_public' else [])
    def test_apply_and_backup(self): self.run_scenario('good')
    def test_failed_public_check_rolls_back(self): self.run_scenario('bad_public')
    def test_unhealthy_upstream_and_drift_do_not_reload(self):
        for mode in ('unhealthy_upstream','drift'):
            with self.subTest(mode=mode): self.run_scenario(mode)

if __name__ == "__main__":
    unittest.main()
