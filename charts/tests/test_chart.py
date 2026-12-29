"""Offline packaging checks. Python standard library, Helm and Docker Compose v2."""
import json
import os
from pathlib import Path
import re
import subprocess
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
CHART = HERE.parent / "administration"


class PackagingTests(unittest.TestCase):
    def render(self, values=None, *, hardened=True, failure=False, upgrade=False):
        args = ["helm", "template", "ops", str(CHART)]
        if upgrade:
            args.append("--is-upgrade")
        if hardened:
            args.extend(["-f", str(HERE / "hardened.yaml")])
        args.extend(["-f", "-"])
        result = subprocess.run(args, input=json.dumps(values or {}), capture_output=True, text=True)
        if failure:
            self.assertNotEqual(0, result.returncode, result.stdout[:150])
            return
        self.assertEqual(0, result.returncode, result.stderr)
        # Helm has validated the YAML. Compare resource names and allowlists without a YAML dependency.
        docs = {}
        for part in re.split(r"^---\s*$", result.stdout, flags=re.MULTILINE):
            if not part.strip():
                continue
            found = re.search(r"^kind: (\w+)\nmetadata:\n  name: (\S+)", part, re.MULTILINE)
            self.assertIsNotNone(found, part[:150])
            key = found.groups()
            self.assertNotIn(key, docs)
            docs[key] = part
        return docs

    def test_existing_install_no_automatic_routes(self):
        docs = self.render({"image": "test:local"}, hardened=False)
        self.assertEqual({("Service", "ops"), ("Deployment", "ops"), ("Job", "ops-migrate")}, set(docs))
        self.assertIn('secretName: "administration-registration"', docs["Job", "ops-migrate"])
        pair = self.render({"image": "test:local", "supportSecret": "public"}, hardened=False)
        self.assertEqual(5, len(pair))
        self.assertIn('secretName: "public"', pair["Deployment", "ops-support"])

    def test_staging_pauses_both_surfaces_and_keeps_routes_closed(self):
        routes = {k: {"enabled": False} for k in ("operator", "internal", "support")}
        docs = self.render({"staged": True, "ingress": routes})
        for (kind, name), doc in docs.items():
            self.assertNotEqual("Ingress", kind)
            self.assertEqual(kind == "Deployment", "ADMINISTRATION_STAGED" in doc)
        self.render({"staged": True}, failure=True)
        self.render({"staged": True, "ingress": routes, "migrationOnly": True}, failure=True)

    def test_schema_only_and_authenticated_bootstrap(self):
        docs = self.render({"migrationOnly": True})
        self.assertEqual({("Job", "ops-migrate"), ("NetworkPolicy", "ops-migrate")}, set(docs))
        job = docs["Job", "ops-migrate"]
        policy = docs["NetworkPolicy", "ops-migrate"]
        for doc, weight in ((job, "-5"), (policy, "-10")):
            self.assertIn("app.kubernetes.io/name: administration-migrate", doc)
            self.assertIn("helm.sh/hook: pre-install,pre-upgrade", doc)
            self.assertIn('helm.sh/hook-weight: "' + weight + '"', doc)
        self.assertIn('args: ["migrate"]', job)
        self.assertIn('secretName: "schema-registration"', job)
        self.assertNotIn("operator-registration", job)
        self.assertNotIn("Probe:", job)
        self.assertIn("ingress: []", policy)
        self.assertEqual(["53", "53", "5432"], re.findall(r"port: (\d+)", policy))
        self.render({"migrationOnly": True}, failure=True, upgrade=True)

    def test_isolated_services_probes_and_egress(self):
        docs = self.render(upgrade=True)
        self.assertEqual(10, len(docs))
        for name, label, role, secret, controller in (
            ("ops", "administration", "operator", "operator-registration", "private-ingress"),
            ("ops-support", "support", "support", "public-registration", "public-ingress"),
        ):
            pod, svc, net = [docs[kind, name] for kind in ("Deployment", "Service", "NetworkPolicy")]
            for doc in (pod, svc, net):
                self.assertIn("app.kubernetes.io/name: " + label + "\n", doc)
                self.assertIn("app.kubernetes.io/instance: ops", doc)
            self.assertIn("type: ClusterIP", svc)
            self.assertIn(f'secretName: "{secret}"', pod)
            self.assertIn("value: " + role, pod)
            self.assertIn("automountServiceAccountToken: false", pod)
            self.assertIn("readOnlyRootFilesystem: true", pod)
            self.assertIn("path: /health/ready", pod)
            self.assertEqual(2, pod.count("path: /health/live"))
            self.assertIn("policyTypes: [Ingress, Egress]", net)
            self.assertIn(controller, net)
            self.assertNotIn("public-ingress" if role == "operator" else "private-ingress", net)
            self.assertIn("192.0.2.12/32", net)
            self.assertEqual(role == "operator", "192.0.2.6/32" in net)
        self.assertNotIn("schema-registration", docs["Deployment", "ops"])

    def test_public_ingress_cannot_route_operator_or_product_callbacks(self):
        docs = self.render()
        for surface, host, main, api, svc in (
            ("operator", "ops.private.example.org", "OPERATOR", {"/api/config": "Exact",
                "/api/instances": "Prefix", "/api/cases": "Prefix", "/internal/support/v1": "Prefix"}, "ops"),
            ("support", "help.example.org", "PUBLIC", {"/api/support": "Prefix"}, "ops-support"),
        ):
            route = docs["Ingress", "ops-" + surface]
            self.assertIn('host: "' + host + '"', route)
            paths = re.findall(r'- path: "([^"]+)"\s+pathType: (\w+)', route)
            expected = {"/": "Exact", "/index.html": "Exact", "/fonts": "Prefix", "/media": "Prefix",
                        f"/main-{main}.js": "Exact", "/polyfills-ABC.js": "Exact", "/styles-CSS.css": "Exact",
                        "/mark.svg": "Exact", **api}
            if surface == "operator":
                expected["/chunk-XYZ.js"] = "Exact"
            self.assertEqual(expected, dict(paths))
            self.assertEqual(len(expected), len(paths))
            self.assertEqual([svc] * len(paths), re.findall(r"service:\s+name: (\S+)", route))
        separate = self.render({"ingress": {"internal": {"host": "sync.private.example.org"}}})
        self.assertNotIn("/internal/", separate["Ingress", "ops-operator"])
        self.assertEqual(["/internal/support/v1"], re.findall(r'- path: "([^"]+)"', separate["Ingress", "ops-internal"]))

    def test_invalid_bindings_are_rejected(self):
        unsafe = [{"image": "example:latest"}, {"hardened": False}, {"migrationSecret": ""},
                  {"supportSecret": ""}, {"migrationSecret": "operator-registration"},
                  {"supportSecret": "operator-registration"}, {"supportSecret": "schema-registration"}]
        for key, value in (("host", "ops.private.example.org"), ("className", "private"),
                           ("tlsSecret", "ops-tls"), ("tlsSecret", "operator-registration"), ("host", "*.example.org"),
                           ("assets", []), ("assets", ["/main-X.js", "/internal/support/v1"]),
                           ("assets", ["/main-X.js", "/../health"]), ("assets", ["/main-X.js", "/api/instances"])):
            unsafe.append({"ingress": {"support": {key: value}}})
        unsafe.append({"ingress": {"internal": {"className": "another"}}})
        for name, rule in (("enabled", False), ("databaseEgress", []), ("operatorIngress", []),
                           ("supportIngress", [{}]), ("operatorEgress", [{"to": [{}], "ports": [{"port": 443}]}]),
                           ("databaseEgress", [{"to": [{"ipBlock": {"cidr": "0.0.0.0/0"}}], "ports": [{"port": 5432}]}]),
                           ("probeIngress", [{"from": [{"ipBlock": {"cidr": "192.0.2.0/24"}}], "ports": [{"port": 8080}]}]),
                           ("supportIngress", [{"from": [{"namespaceSelector": {}}], "ports": [{"port": 8080}]}])):
            unsafe.append({"networkPolicy": {name: rule}})
        for selector in ("podSelector", "namespaceSelector"):
            broad = {selector: {"matchLabels": {"app": "controller"}}}
            for name, direction, port in (("operatorIngress", "from", 8080), ("operatorEgress", "to", 443)):
                unsafe.append({"networkPolicy": {name: [{direction: [broad], "ports": [{"port": port}]}]}})
        for override in unsafe:
            with self.subTest(override=override):
                self.render(override, failure=True)

    def test_compose_keeps_each_process_on_a_separate_network(self):
        env = dict(os.environ, POSTGRES_PASSWORD="ephemeral", ADMINISTRATION_STAGED="true")
        result = subprocess.check_output(["docker", "compose", "--profile", "support", "config", "--format", "json"],
                                         cwd=ROOT, env=env)
        doc = json.loads(result)
        services = doc["services"]
        self.assertNotIn("ADMINISTRATION_STAGED", services["migrate"]["environment"])
        for name in ("console", "support"):
            self.assertEqual("true", services[name]["environment"]["ADMINISTRATION_STAGED"])
        self.assertNotIn("ports", services["database"])
        self.assertNotIn("ports", services["migrate"])
        self.assertEqual(["migration_storage"], list(services["migrate"]["networks"]))
        self.assertTrue(doc["networks"]["migration_storage"]["internal"])
        self.assertFalse(set(services["console"]["networks"]) & set(services["support"]["networks"]))
        for name in ("console", "support"):
            service = services[name]
            self.assertEqual("127.0.0.1", service["ports"][0]["host_ip"])
            self.assertEqual("service_completed_successfully", service["depends_on"]["migrate"]["condition"])
            self.assertEqual("support" if name == "support" else "registration", service["secrets"][0]["source"])


if __name__ == "__main__":
    unittest.main()
