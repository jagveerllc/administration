"""Offline drill. Every network connection terminates on an ephemeral loopback listener."""
import base64
import datetime as dt
import email
import email.policy
import http.client
import json
import os
import socketserver
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import relay
import resolver


class Sink(socketserver.StreamRequestHandler):
    """Minimal synthetic TLS SMTP sink. It cannot forward or connect to recipients."""
    def handle(self):
        def send(line):
            self.wfile.write(line + b"\r\n")
        send(b"220 offline")
        authenticated = False
        expected = base64.b64encode(b"\0worker\0synthetic")
        while line := self.rfile.readline(4096):
            if line.startswith(b"ehlo "):
                send(b"250-offline")
                send(b"250 AUTH PLAIN")
            elif line.rstrip() == b"AUTH PLAIN " + expected:
                authenticated = True
                send(b"235 authenticated")
            elif authenticated and line.lower().startswith((b"mail from:", b"rcpt to:")):
                send(b"250 ok")
            elif authenticated and line.rstrip() == b"data":
                send(b"354 continue")
                data = bytearray()
                while chunk := self.rfile.readline(4096):
                    if chunk == b".\r\n":
                        break
                    data.extend(chunk)
                if self.server.refuse:
                    send(b"451 temporary refusal")
                    continue
                self.server.inbox.append(email.message_from_bytes(data, policy=email.policy.default))
                if self.server.disconnect:
                    return
                send(b"250 accepted")
            else:
                send(b"500 invalid")


class TestRelay(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.key = base64.b64encode(os.urandom(32)).decode()
        self.secret = os.urandom(32)
        self.routes = {role: role + "@example.invalid" for role in relay.ROUTES.values()}
        self.settings = {
            "dispatchKey": self.key,
            "smtp": {"host": "127.0.0.1", "port": 465, "username": "worker",
                     "password": "synthetic", "sender": "support@example.invalid"},
            "queues": {"demo": self.routes},
            "resolver": {"directory": str(self.root), "key": base64.b64encode(self.secret).decode()},
        }
        self.path = self.root / "settings"
        self.path.touch(mode=0o600)
        self.store = relay.Receipts(self.root, initialize=True)
        self.n = {"id": str(uuid.uuid4()), "caseId": str(uuid.uuid4()), "instance": "demo",
                  "topic": "urgent", "revision": 1,
                  "createdAt": dt.datetime.now(dt.UTC).strftime("%Y-%m-%dT%H:%M:%S.1234567Z")}

    def serve(self, server):
        thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

    def sink(self):
        cert, key = self.root / "cert", self.root / "key"
        subprocess.run(["openssl", "req", "-newkey", "rsa:2048", "-x509", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-out", cert, "-keyout", key], check=True, capture_output=True, timeout=15)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        server = socketserver.TCPServer(("127.0.0.1", 0), Sink)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        server.inbox = []
        server.refuse = server.disconnect = False
        self.serve(server)
        self.settings["smtp"]["port"] = server.server_address[1]
        self.enterContext(patch.dict(os.environ, SSL_CERT_FILE=str(cert)))
        return server

    def read(self):
        self.path.write_text(json.dumps(self.settings))
        return relay.config(self.path)

    def listen(self):
        self.server = relay.Listener(0, self.read(), relay.Receipts(self.root))
        self.serve(self.server)

    def post(self, n=None, **headers):
        n = n or self.n
        client = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        try:
            client.request("POST", "/dispatch", json.dumps(n), headers={
                "Content-Type": "application/json; charset=utf-8",
                "Idempotency-Key": n["id"], "X-Dispatch-Key": self.key, **headers})
            return client.getresponse().status
        finally:
            client.close()

    def test_private_listener_tls_dedup_restart_and_conflict(self):
        sink = self.sink()
        self.listen()
        self.assertEqual(self.post(**{"X-Dispatch-Key": "bad"}), 404)
        self.assertEqual(self.post(Origin="https://example.invalid"), 404)
        self.assertEqual(self.post(**{"Idempotency-Key": str(uuid.uuid4())}), 400)
        for field in ({"topic": "bogus"}, {"revision": True}, {"contact": "hidden@example.invalid"},
                      {"instance": "missing"}, {"createdAt": "2099-01-01T00:00:00Z"}):
            self.assertEqual(self.post(self.n | field), 400)
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(lambda _: self.post(), range(4)))
        self.assertIn(204, results)
        self.assertLessEqual(set(results), {204, 503})
        self.server.shutdown()
        self.listen()
        self.assertEqual(self.post(), 204)
        self.assertEqual(self.post(self.n | {"revision": 2}), 409)
        self.assertEqual(len(sink.inbox), 1)
        self.assertEqual(sink.inbox[0]["To"], self.routes["emergency"])
        self.assertIn(self.n["caseId"], sink.inbox[0].get_content())
        self.assertNotIn(self.n["caseId"].encode(), self.store.path.read_bytes())
        self.assertNotIn(b"example.invalid", self.store.path.read_bytes())

    def test_retries_bounded_and_lost_ack_requires_reconciliation(self):
        sink = self.sink()
        sink.refuse = True
        self.listen()
        start = time.time()
        for attempt in range(relay.MAX_TRIES):
            with patch("relay.time.time", return_value=start + 1200 * attempt):
                self.assertEqual(self.post(), 503)
                self.assertEqual(self.post(), 503)
                self.assertEqual(self.store.blocked()[0][2], attempt + 1)
        sink.refuse = False
        with patch("relay.time.time", return_value=start + 86400):
            self.assertEqual(self.post(), 503)
        self.store.reconcile(self.n["id"], "retry")
        sink.disconnect = True
        self.assertEqual(self.post(), 503)
        self.assertEqual(self.store.blocked()[0][1], "uncertain")
        sink.disconnect = False
        self.assertEqual(self.post(), 503)
        self.assertEqual(len(sink.inbox), 1)
        self.store.reconcile(self.n["id"], "sent")
        self.assertEqual(self.post(), 204)
        self.assertEqual(len(sink.inbox), 1)
        with self.assertRaises(ValueError):
            self.store.reconcile(self.n["id"], "retry")

    def test_untrusted_smtp_certificate_never_receives_mail(self):
        sink = self.sink()
        self.listen()
        with patch.dict(os.environ, SSL_CERT_FILE=str(self.root / "untrusted")):
            self.assertEqual(self.post(), 503)
        self.assertEqual(self.store.blocked()[0][1], "retry")
        self.assertFalse(sink.inbox)

    def test_authorized_response_and_private_fallback(self):
        sink = self.sink()
        self.listen()
        n = self.n | {"topic": "response"}
        self.assertEqual(self.post(n), 204)
        self.assertEqual(sink.inbox[-1]["To"], self.routes["response"])
        for rev, audience in enumerate(("owner", "applicant"), 2):
            n = n | {"id": str(uuid.uuid4()), "revision": rev}
            data = {k: n[k] for k in ("instance", "revision", "caseId")}
            data.update(audience=audience, email=f"{audience}@example.invalid")
            resolver.approve(self.root, self.secret, data)
            path = self.root / resolver.filename(data)
            path.chmod(0o600)
            self.assertEqual(self.post(n), 204)
            mail = sink.inbox[-1]
            self.assertEqual(mail["To"], data["email"])
            self.assertNotIn(n["caseId"], mail.as_string())
            self.assertNotIn("demo", mail.get_content())
            self.assertIn("guest", mail.get_content())
            self.assertIn("case ID and private key from your receipt", mail.get_content())
            self.assertIn("sign in with your account", mail.get_content())
            with patch("resolver.time.time", return_value=time.time()+301):
                self.assertEqual(relay.message(self.settings, n)["To"], self.routes["response"])
            path.write_text(path.read_text().replace(audience + "@", "other@"))
            self.assertEqual(relay.message(self.settings, n)["To"], self.routes["response"])
        self.assertNotIn(b"example.invalid", self.store.path.read_bytes())

    def test_routes_and_separation(self):
        cfg = self.read()
        for role, topics in {"duty": ["routine", "reply", "visibility"], "emergency": [
                "urgent", "overdue-child-safety", "overdue-appeal", "overdue-duty-preservation",
                "overdue-duty-copies", "overdue-duty-rights", "overdue-duty-removal",
                "overdue-duty-restoration", "overdue-duty-filing", "overdue-duty-notice"],
                "specialist": ["specialist", "appeal"], "privacy": ["processor-review", "withdraw", "correct-contact"],
                "deputy": ["deputy"]}.items():
            for topic in topics:
                self.assertEqual(relay.message(cfg, self.n | {"topic": topic})["To"], self.routes[role])
        self.settings["resolver"]["key"] = self.key
        with self.assertRaises(ValueError):
            self.read()
        self.settings.pop("resolver")
        self.routes["deputy"] = self.routes["emergency"]
        with self.assertRaises(ValueError):
            self.read()
        self.routes["deputy"] = "x@example.invalid\r\nBcc: leak@example.invalid"
        with self.assertRaises(ValueError):
            self.read()

    def test_expiry_and_malformed_dispatch(self):
        with self.assertRaises(ValueError):
            relay.parse(b'{"topic":"urgent","topic":"routine"}')
        code, attempt = self.store.claim(self.n)
        self.assertIsNone(code)
        self.store.update(self.n["id"], attempt, "preparing", "sent")
        after_cleanup = time.time() + relay.HISTORY + 400
        fresh = self.n | {"id": str(uuid.uuid4()), "createdAt": dt.datetime.fromtimestamp(after_cleanup, dt.UTC).isoformat()}
        with patch("relay.time.time", return_value=after_cleanup):
            self.assertEqual(self.store.claim(fresh), (None, 1))
            self.assertNotIn(self.n["id"].encode(), self.store.path.read_bytes())
            self.assertEqual(self.store.claim(self.n), (400, None))
            self.assertEqual({row[0]: row[1] for row in self.store.blocked()}[self.n["id"]], "expired")

    def test_day_90_preserves_exact_receipts_and_holds_unconfirmed_dispatches(self):
        sink = self.sink()
        self.listen()
        boundary = dt.datetime.fromisoformat(self.n["createdAt"]).timestamp() + relay.HISTORY
        unknown = self.n | {"id": str(uuid.uuid4())}
        uncertain = self.n | {"id": str(uuid.uuid4())}
        refused = self.n | {"id": str(uuid.uuid4())}
        with patch("relay.time.time", return_value=boundary - 1):
            self.assertEqual(self.post(), 204)
            sink.disconnect = True
            self.assertEqual(self.post(uncertain), 503)
            sink.disconnect = False
            sink.refuse = True
            self.assertEqual(self.post(refused), 503)
            sink.refuse = False
        self.server.shutdown()
        self.listen()
        with patch("relay.time.time", return_value=boundary + 1):
            self.assertEqual(self.post(), 204)
            self.assertEqual(self.post(self.n | {"revision": 2}), 409)
            self.assertEqual(self.post(uncertain), 503)
            self.assertEqual(self.post(refused), 400)
            before = self.store.blocked()
            self.assertEqual(self.post(unknown, **{"X-Dispatch-Key": "invalid"}), 404)
            self.assertEqual(self.store.blocked(), before)
            self.assertEqual(self.post(unknown), 400)
            self.assertEqual(self.post(unknown | {"revision": 2}), 409)
            blocked = {row[0]: row[1:3] for row in self.store.blocked()}
            self.assertEqual(blocked[unknown["id"]], ("expired", 0))
            self.assertEqual(blocked[refused["id"]], ("expired", 1))
            self.assertEqual(blocked[uncertain["id"]], ("uncertain", 1))
            with self.assertRaises(ValueError):
                self.store.reconcile(unknown["id"], "retry")
            for event in (unknown, uncertain, refused):
                self.store.reconcile(event["id"], "sent")
                self.assertEqual(self.post(event), 204)
                self.assertEqual(self.post(event | {"revision": 2}), 409)
        self.assertEqual(len(sink.inbox), 2)
        self.assertFalse(self.store.blocked())

    def test_no_implicit_state_reset(self):
        with self.assertRaises(FileExistsError):
            relay.Receipts(self.root, initialize=True)
        self.store.path.rename(self.root / "detached")
        with self.assertRaises(FileNotFoundError):
            relay.Receipts(self.root)
        with self.assertRaises(relay.sqlite3.OperationalError):
            self.store.claim(self.n)
