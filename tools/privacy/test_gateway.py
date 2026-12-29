"""Entirely local drill. The adapter only records synthetic requests on loopback."""
import base64
import http.client
import json
import os
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import approval
import gateway


class Synthetic(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = approval.parse(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append((self.path, self.headers, request))
        result = request | {"status": "fulfilled", "receipt": "proof_1"} | self.server.override
        data = approval.encode(result)
        self.send_response_only(self.server.code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Location", "/wrong")
        self.end_headers()
        self.wfile.write(data)


def secret():
    return base64.b64encode(os.urandom(32)).decode()


class ProcessorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.cert = Path(temp.name) / "cert"
        key = Path(temp.name) / "key"
        subprocess.run(["openssl", "req", "-newkey", "rsa:2048", "-x509", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-out", cls.cert, "-keyout", key], check=True, capture_output=True, timeout=15)
        cls.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        cls.tls.load_cert_chain(cls.cert, key)

    def serve(self, server):
        thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return server.server_address[1]

    def setUp(self):
        self.enterContext(patch.dict(os.environ, SSL_CERT_FILE=str(self.cert)))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.vendor = ThreadingHTTPServer(("127.0.0.1", 0), Synthetic)
        self.vendor.socket = self.tls.wrap_socket(self.vendor.socket, server_side=True)
        self.vendor.override, self.vendor.calls, self.vendor.code = {}, [], 200
        self.origin = "https://127.0.0.1:" + str(self.serve(self.vendor))
        self.pair = {"instance": "north", "processor": "archive"}
        self.body = {"caseId": str(uuid.uuid4()), "verificationRevision": 7}
        self.request = self.pair | self.body
        self.route = self.pair | {"origin": self.origin, "key": secret(), "adapterKey": secret(), "allowPreparation": True}
        self.settings = {"routes": [self.route], "approvalKey": secret(), "approvalDirectory": str(self.folder)}
        self.config = self.folder / "cfg"
        self.config.touch(mode=0o600)
        self.cfg = self.read()
        self.ledger = gateway.Ledger(self.folder, initialize=True)
        self.port = self.serve(gateway.Server(self.cfg, self.ledger, 0))
        self.grant = self.request | {"origin": self.origin, "operation": "check-fulfillment", "execute": False,
                                     "reference": uuid.uuid4().hex, "evidence": "decision-5", "holdCleared": True}

    def read(self):
        self.config.write_bytes(approval.encode(self.settings))
        return gateway.config(self.config)

    def approve(self, **updates):
        return self.folder / approval.approve(self.folder, self.settings["approvalKey"], self.grant | updates)

    def post(self, body=None, path="/internal/privacy/v1/north/archive/status", **headers):
        client = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            client.request("POST", path, body or approval.encode(self.body), headers={
                "Content-Type": "application/json", "X-Processor-Key": self.route["key"], **headers})
            response = client.getresponse()
            raw = response.read()
            return response.status, approval.parse(raw) if raw else None
        finally:
            client.close()

    def execute(self):
        return gateway.run(self.cfg, gateway.Ledger(self.folder), self.request, execute=True)

    def test_private_read_minimal_exact_binding_and_replay(self):
        self.approve()
        self.assertEqual(self.execute(), ("failed", None))
        code, reply = self.post()
        self.assertEqual(code, 200)
        self.assertEqual(reply, self.pair | self.body | {"status": "fulfilled", "receipt": reply["receipt"]})
        self.assertRegex(reply["receipt"], r"^[0-9a-f]{64}$")
        path, headers, body = self.vendor.calls[0]
        self.assertEqual(path, "/internal/privacy-adapter/v1/archive/status")
        self.assertEqual(headers["X-Adapter-Key"], self.route["adapterKey"])
        self.assertNotIn("X-Processor-Key", headers)
        self.assertNotIn("Idempotency-Key", headers)
        self.assertEqual(body, {"operation": "check-fulfillment", "reference": self.grant["reference"],
                                "requestId": body["requestId"]})
        self.assertNotIn(self.body["caseId"], json.dumps(body))
        self.assertEqual(self.post(), (code, reply))
        self.assertEqual(len(self.vendor.calls), 1)
        for field in (self.body["caseId"], self.grant["reference"], self.route["adapterKey"], "proof_1"):
            self.assertNotIn(field.encode(), self.ledger.path.read_bytes())

    def test_no_authority_from_payload_or_wrong_scope(self):
        self.approve()
        self.assertEqual(self.post(**{"X-Processor-Key": "other"})[0], 404)
        self.assertEqual(self.post(Origin=self.origin)[0], 404)
        self.assertEqual(self.post(path="/internal/privacy/v1/north/archive/execute")[0], 404)
        self.assertEqual(self.post(path="/internal/privacy/v1/south/archive/status")[0], 404)
        for extra in ({"contact": "person@example.invalid"}, {"origin": self.origin},
                      {"verificationRevision": True}, {"caseId": "bad"}):
            self.assertEqual(self.post(approval.encode(self.body | extra))[0], 400)
        self.assertEqual(self.post(b'{"caseId":"x","caseId":"y"}')[0], 400)
        wrong = self.body | {"verificationRevision": 8}
        self.assertEqual(self.post(approval.encode(wrong)), (200, self.pair | wrong | {"status": "failed", "receipt": None}))
        self.assertFalse(self.vendor.calls)

    def test_expired_withdrawn_changed_denied_and_held(self):
        for extra in ({"holdCleared": False}, {"operation": "delete"}, {"execute": True}, {"origin": "http://test.invalid"}):
            with self.assertRaises(ValueError):
                self.approve(**extra)
        path = self.approve()
        with patch("approval.time.time", return_value=time.time()+301):
            self.assertEqual(self.post()[1]["status"], "failed")
        old = path.read_bytes()
        path.write_bytes(old.replace(b"decision-5", b"decision-3"))
        self.assertEqual(self.post()[1]["status"], "failed")
        path.unlink()
        self.assertEqual(self.post()[1]["status"], "failed")
        self.assertFalse(self.vendor.calls)
        path = self.approve()
        self.assertEqual(self.post()[1]["status"], "fulfilled")
        path.unlink()
        self.approve(reference=uuid.uuid4().hex)
        self.assertEqual(self.post()[1]["status"], "failed")
        self.assertEqual(len(self.vendor.calls), 1)

    def test_preparation_proof_cannot_certify_delivery(self):
        path = self.approve(operation=approval.PREPARE, execute=True)
        prepared, receipt = self.execute()
        self.assertEqual(prepared, "prepared")
        self.assertEqual(self.post()[1], self.pair | self.body | {"status": "pending", "receipt": None})
        path.unlink()
        path = self.approve(reference=uuid.uuid4().hex)
        self.assertEqual(self.post()[1]["status"], "failed")
        path.unlink()
        self.approve()
        done = self.post()[1]
        self.assertEqual(done["status"], "fulfilled")
        self.assertNotEqual(done["receipt"], receipt)
        self.assertNotEqual(self.vendor.calls[0][2]["requestId"], self.vendor.calls[1][2]["requestId"])
        self.assertEqual(self.vendor.calls[1][2]["operation"], "check-fulfillment")

    def test_execution_needs_explicit_authority_and_reuses_stable_operation_id(self):
        self.approve(operation=approval.PREPARE, execute=True)
        self.assertEqual(self.post()[1]["status"], "pending")
        self.assertFalse(self.vendor.calls)
        self.vendor.code = 503
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda _: self.execute(), range(4)))
        self.assertEqual(len(self.vendor.calls), 1)
        self.assertEqual(self.execute(), ("failed", None))
        self.vendor.code = 200
        self.vendor.override = {"status": "pending", "receipt": None}
        now = time.time()
        with patch("gateway.time.time", return_value=now+30):
            self.assertEqual(self.execute(), ("pending", None))
        self.vendor.override = {}
        with patch("gateway.time.time", return_value=now+60):
            self.assertEqual(self.execute(), ("pending", None))
            result = self.post()[1]
            self.assertEqual(result, self.pair | self.body | {"status": "pending", "receipt": None})
            self.assertEqual(self.execute()[0], "prepared")
        first, retry, inquiry = self.vendor.calls
        self.assertTrue(first[0].endswith("/execute"))
        self.assertEqual(first[1]["Idempotency-Key"], first[2]["requestId"])
        self.assertEqual(first[1]["Idempotency-Key"], retry[1]["Idempotency-Key"])
        self.assertEqual(first[2], retry[2])
        self.assertEqual(first[2], inquiry[2])
        self.assertTrue(inquiry[0].endswith("/status"))

    def test_reject_redirect_untrusted_tls_and_invalid_proofs(self):
        self.approve()
        now = time.time()
        for index, changed in enumerate(({"requestId": "foreign"}, {"reference": "other"},
                                          {"operation": "delete"}, {"extra": True},
                                          {"receipt": "../invalid"}, {"status": "pending"},
                                          {"status": "done"}, {"receipt": None}, {})):
            with self.subTest(changed=changed), patch("gateway.time.time", return_value=now+index*30):
                # A new case per probe isolates retry windows and receipts.
                if index:
                    self.body["caseId"] = self.grant["caseId"] = str(uuid.uuid4())
                    self.approve()
                self.vendor.override = changed
                self.vendor.code = 200 if changed else 302
                self.assertEqual(self.post(), (200, self.pair | self.body | {"status": "failed", "receipt": None}))
        self.assertEqual(len(self.vendor.calls), 9)
        self.body["caseId"] = self.grant["caseId"] = str(uuid.uuid4())
        self.approve()
        self.vendor.code = 200
        with patch.dict(os.environ, SSL_CERT_FILE=str(self.folder / "untrusted")):
            self.assertEqual(self.post()[1]["status"], "failed")
        self.assertEqual(len(self.vendor.calls), 9)

    def test_fixed_routes_and_explicit_opt_in(self):
        self.route["processor"] = "account-deletion"
        with self.assertRaises(ValueError):
            self.read()
        self.route["processor"] = self.pair["processor"]
        for bad in ("http://example.invalid", "https://user@example.invalid", self.origin + "/extra",
                    self.origin + "?query", self.origin + "#fragment"):
            self.route["origin"] = bad
            with self.assertRaises(ValueError):
                self.read()
        self.route["origin"] = self.origin
        self.route["allowPreparation"] = False
        self.approve(operation=approval.PREPARE, execute=True)
        self.assertEqual(gateway.run(self.read(), self.ledger, self.request, execute=True), ("failed", None))
        self.route["adapterKey"] = self.route["key"]
        with self.assertRaises(ValueError):
            self.read()
        self.assertFalse(self.vendor.calls)

    def test_preparation_needs_two_opt_ins_and_is_bounded_across_renewals(self):
        path = self.approve(operation=approval.PREPARE)
        self.assertEqual(self.execute(), ("failed", None))
        self.assertFalse(self.vendor.calls)
        path.unlink()
        now = time.time()
        self.vendor.code = 503
        for attempt in range(gateway.MAX_SENDS + 1):
            with patch("gateway.time.time", return_value=now + attempt*400):
                path = self.approve(operation=approval.PREPARE, execute=True)
                self.assertEqual(self.execute(), ("failed", None))
                path.unlink()
        self.assertEqual(len(self.vendor.calls), gateway.MAX_SENDS)
        self.assertEqual(len({body["requestId"] for _, _, body in self.vendor.calls}), 1)
