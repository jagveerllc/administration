"""Offline invariants for the client import. These cannot verify an installed realm."""

import json
import unittest

from render import render, support_client


ORIGIN = "https://console.example.org"
FLOW = "bb75e207-5279-492d-a31a-a5f903e58474"


class ClientImport(unittest.TestCase):
    def test_support_cannot_be_used_as_operator_client(self):
        client = support_client("https://help.example.org")
        self.assertEqual(client["clientId"], "support")
        self.assertFalse(client["enabled"])
        self.assertEqual(client["redirectUris"], ["https://help.example.org/"])
        self.assertEqual(client["attributes"]["pkce.code.challenge.method"], "S256")
        self.assertNotIn("administrator", json.dumps(client))
        self.assertNotIn("administration-api", json.dumps(client))
        self.assertEqual(client["protocolMappers"][0]["config"]["included.custom.audience"], "support-api")
        with self.assertRaises(ValueError):
            support_client("https://help.example.org/*")

    def test_operator_client_is_disabled_and_code_only(self):
        client = render(ORIGIN, FLOW)
        self.assertEqual(client["clientId"], "administrator")
        self.assertTrue(client["publicClient"])
        self.assertTrue(client["standardFlowEnabled"])
        self.assertNotIn("secret", client)
        for name in ("enabled", "directAccessGrantsEnabled", "implicitFlowEnabled",
                     "serviceAccountsEnabled", "fullScopeAllowed"):
            self.assertIs(client[name], False)
        attrs = client["attributes"]
        self.assertEqual(attrs["pkce.code.challenge.method"], "S256")
        for name in ("oauth2.device.authorization.grant.enabled", "oidc.ciba.grant.enabled",
                     "standard.token.exchange.enabled"):
            self.assertEqual(attrs[name], "false")

    def test_flow_and_audience_use_real_session_claims(self):
        client = render(ORIGIN, FLOW)
        self.assertEqual(client["authenticationFlowBindingOverrides"], {"browser": FLOW})
        attrs = client["attributes"]
        self.assertEqual(json.loads(attrs["acr.loa.map"]), {"1": 1, "2": 2})
        self.assertEqual(attrs["default.acr.values"], "2")
        self.assertEqual(attrs["minimum.acr.value"], "2")
        self.assertCountEqual(client["defaultClientScopes"], ["basic", "acr", "web-origins", "profile"])
        self.assertEqual(client["optionalClientScopes"], [])
        mapper, = client["protocolMappers"]
        self.assertEqual(mapper["protocolMapper"], "oidc-audience-mapper")
        self.assertEqual(mapper["config"]["included.custom.audience"], "administration-api")
        self.assertEqual(mapper["config"]["access.token.claim"], "true")
        self.assertEqual(mapper["config"]["id.token.claim"], "false")

    def test_only_one_exact_origin_and_root_callback(self):
        for origin in (ORIGIN, "https://console.example.org:8443", "http://localhost:4200"):
            client = render(origin, FLOW)
            self.assertEqual(client["webOrigins"], [origin])
            self.assertEqual(client["redirectUris"], [origin + "/"])
            self.assertEqual(client["attributes"]["post.logout.redirect.uris"], origin + "/")
            self.assertNotIn("${", json.dumps(client))

    def test_refuses_missing_flow_or_broad_redirects(self):
        for flow in ("", "browser", "00000000-0000-0000-0000-000000000000"):
            with self.subTest(flow=flow), self.assertRaises(ValueError):
                render(ORIGIN, flow)
        for origin in ("", "http://console.example.org", "https://*.example.org",
                       "https://user@example.org", "https://example.org:443", ORIGIN + "/",
                       ORIGIN + "/app", ORIGIN + "?query", ORIGIN + "#", ORIGIN + "\n"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                render(origin, FLOW)
