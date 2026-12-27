import unittest
from render_caddy import render, BLOCK

BASE = """# existing
webrtc.ananta.de {
\t@ananta_rendezvous {
\t\tpath /health /info /rendezvous /rendezvous/* /webrtc /webrtc/* /signaling /signaling/*
\t}
\thandle @ananta_rendezvous {
\t\treverse_proxy rendezvous:5000
\t}
\thandle {
\t\treverse_proxy webrtc-room-server:8080
\t}
}
keycloak.ananta.de {
\treverse_proxy keycloak:8080
}
"""
class RouteTests(unittest.TestCase):
    def test_exact_addition_and_rollback(self):
        candidate = render(BASE)
        self.assertEqual(candidate.replace(BLOCK, ""), BASE)
        self.assertLess(candidate.index("handle @codecompass_api"), candidate.index("handle @codecompass_ui"))
        self.assertLess(candidate.index("handle @codecompass_ui"), candidate.index("handle @ananta_rendezvous"))
        self.assertEqual(render(candidate), candidate)
    def test_fail_closed_missing_or_duplicate_site(self):
        for source in ("", BASE + BASE, BASE.replace("webrtc.ananta.de", "other.ananta.de")):
            with self.subTest(source=source):
                with self.assertRaises(ValueError):
                    render(source)
    def test_fail_closed_drift_and_conflicts(self):
        for source in (BASE.replace("webrtc-room-server:8080", "other:8080"),
                       BASE.replace("rendezvous:5000", "other:5000"),
                       BASE.replace("handle @ananta_rendezvous {", "handle /codecompass/* {"),
                       render(BASE).replace("codecompass-api:8080", "other:8080")):
            with self.subTest(source=source):
                with self.assertRaises(ValueError):
                    render(source)

if __name__ == "__main__":
    unittest.main()
