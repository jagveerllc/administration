"""Private Support processor bridge. The network endpoint can only inquire about status."""
import argparse
import hmac
import http.client
import os
import re
import sqlite3
import ssl
import stat
import sys
import threading
import time
import uuid
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import approval
from approval import require, parse, encode, digest, private

PATH = re.compile(r"/internal/privacy/v1/([a-z][a-z0-9-]{0,62})/([a-z][a-z0-9-]{0,62})/status")
MAX_SENDS = 5


def config(path):
    cfg = parse(private(path, 65536))
    require(set(cfg) == {"approvalDirectory", "approvalKey", "routes"})
    approval.directory(cfg["approvalDirectory"])
    keys = {approval.key(cfg["approvalKey"])}
    routes = {}
    require(type(cfg["routes"]) is list and cfg["routes"])
    for route in cfg["routes"]:
        require(set(route) == {"instance", "processor", "key", "origin", "adapterKey", "allowPreparation"})
        pair = route["instance"], route["processor"]
        require(all(approval.ID.fullmatch(x) for x in pair) and pair not in routes)
        require(pair[1] != "account-deletion")  # Only the native Accounts endpoint owns this contract.
        require(type(route["allowPreparation"]) is bool)
        approval.origin(route["origin"])
        for field in ("key", "adapterKey"):
            secret = approval.key(route[field])
            require(secret not in keys)
            keys.add(secret)
        routes[pair] = route
    cfg["routes"] = routes
    return cfg


class Ledger:
    """Bind retries to one immutable processor assignment across restarts."""
    def __init__(self, path, initialize=False):
        folder = approval.directory(path)
        require(folder.stat().st_uid == os.getuid())
        self.path = folder / "privacy.db"
        if initialize:
            os.close(os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        info = self.path.lstat()
        require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077)
        with closing(self.open()) as db:
            if initialize:
                db.execute("""CREATE TABLE jobs (
                    scope TEXT PRIMARY KEY, binding TEXT NOT NULL, request TEXT NOT NULL UNIQUE,
                    status TEXT NOT NULL, receipt TEXT, accepted INTEGER NOT NULL DEFAULT 0,
                    attempts INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
                    retry INTEGER NOT NULL DEFAULT 0, lease TEXT, changed INTEGER NOT NULL)""")
            db.execute("SELECT scope,binding,request,status,receipt,accepted,attempts,failures,retry,lease,changed FROM jobs LIMIT 0")

    def open(self):
        db = sqlite3.connect(self.path.resolve().as_uri() + "?mode=rw", uri=True, timeout=1, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA synchronous=FULL")
        return db

    def claim(self, request, grant, execute):
        item = digest(request)
        # Renewals can change approval evidence, never the origin, reference or authorized work.
        binding = digest([grant[k] for k in ("origin", "reference", "operation")])
        now = int(time.time())
        with closing(self.open()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            # Preparing a report and confirming delivery require separate approvals and
            # different adapter IDs. Both must address exactly the same assignment.
            prior = db.execute("SELECT binding,status FROM jobs WHERE scope=?", (item,)).fetchone()
            # Early development builds stored both kinds as fulfilled. Downgrade only
            # an exactly matched preparation, never credit it toward final disposition.
            preparation = digest([grant["origin"], grant["reference"], approval.PREPARE])
            if prior and prior["status"] == "fulfilled" and prior["binding"] == preparation:
                db.execute("UPDATE jobs SET status='prepared' WHERE scope=?", (item,))
                prior = db.execute("SELECT binding,status FROM jobs WHERE scope=?", (item,)).fetchone()
            if prior and prior["status"] == "prepared" and grant["operation"] == "check-fulfillment":
                require(prior["binding"] == digest([grant["origin"], grant["reference"], approval.PREPARE]))
                item = digest([item, "check-fulfillment"])
            db.execute("""INSERT OR IGNORE INTO jobs(scope,binding,request,status,changed)
                          VALUES(?,?,?,'pending',?)""", (item, binding, uuid.uuid4().hex, now))
            job = db.execute("SELECT * FROM jobs WHERE scope=?", (item,)).fetchone()
            require(job["binding"] == binding)
            current = (job["status"], job["receipt"])
            if job["status"] in ("fulfilled", "prepared") or job["retry"] > now:
                return current, None
            if execute:
                if job["accepted"]:
                    return current, None
                require(job["attempts"] < MAX_SENDS)
            elif grant["operation"] == approval.PREPARE and not job["attempts"]:
                return current, None
            token = uuid.uuid4().hex
            db.execute("""UPDATE jobs SET attempts=attempts+?,lease=?,retry=?,changed=? WHERE scope=?""",
                       (int(execute), token, now+20, now, item))
            return current, (job["request"], token, job["failures"])

    def finish(self, claim, status, receipt, accepted):
        request_id, lease, failures = claim
        failures = min(6, failures + 1) if status == "failed" else 0
        delay = min(300, 5 * 2 ** failures) if failures else 5
        now = int(time.time())
        with closing(self.open()) as db:
            updated = db.execute("""UPDATE jobs SET status=?,receipt=?,accepted=max(accepted,?),
                failures=?,retry=?,lease=NULL,changed=? WHERE request=? AND lease=?""",
                (status, receipt, int(accepted), failures, now+delay, now, request_id, lease))
            require(updated.rowcount == 1)


def exchange(route, body, execute):
    # No proxy discovery, redirects, per-case URLs, custom headers or credential forwarding.
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    host = route["origin"].removeprefix("https://")
    headers = {"Content-Type": "application/json", "X-Adapter-Key": route["adapterKey"]}
    if execute:
        headers["Idempotency-Key"] = body["requestId"]
    path = "/internal/privacy-adapter/v1/" + route["processor"] + ("/execute" if execute else "/status")
    with closing(http.client.HTTPSConnection(host, timeout=2, context=context)) as conn:
        conn.request("POST", path, encode(body), headers)
        with conn.getresponse() as response:
            require(response.status == 200 and response.headers.get_content_type() == "application/json")
            require("Content-Encoding" not in response.headers)
            raw = response.read(2049)
            require(len(raw) <= 2048)
            return parse(raw)


def run(cfg, ledger, request, execute=False):
    require(approval.scope(request) == request)
    route = cfg["routes"][request["instance"], request["processor"]]
    try:
        grant = approval.load(cfg, route, request, execute)
        current, claim = ledger.claim(request, grant, execute)
        if not claim:
            return current
        try:
            require(approval.load(cfg, route, request, execute) == grant)
            body = {"requestId": claim[0], "operation": grant["operation"], "reference": grant["reference"]}
            result = exchange(route, body, execute)
            require(set(result) == set(body) | {"receipt", "status"} and all(result[k] == v for k, v in body.items()))
            status, proof = result["status"], result["receipt"]
            require(status in ("pending", "fulfilled", "failed"))
            require(approval.TOKEN.fullmatch(proof) if status == "fulfilled" else proof is None)
            # An expired or withdrawn approval must not certify an in-flight result.
            require(approval.load(cfg, route, request, execute) == grant)
            # Return a bound proof fingerprint. Vendor references and raw receipts stay private.
            receipt = digest([claim[0], proof]) if proof else None
            accepted = status != "failed" and (execute or status == "fulfilled")
        except Exception:
            status, receipt, accepted = "failed", None, False
        if status == "fulfilled" and grant["operation"] == approval.PREPARE:
            status = "prepared"
        ledger.finish(claim, status, receipt, accepted)
        return status, receipt
    except Exception:
        return "failed", None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, code, payload=None):
        data = encode(payload) if payload else b""
        self.send_response_only(code)
        self.send_header("Connection", "close")
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        self.close_connection = True
        match = PATH.fullmatch(self.path)
        route = self.server.cfg["routes"].get(match.groups()) if match else None
        keys = self.headers.get_all("X-Processor-Key", [])
        if (not route or len(keys) != 1 or not keys[0].isascii() or not hmac.compare_digest(keys[0], route["key"])
                or any(h in self.headers for h in ("Origin", "Sec-Fetch-Site", "Authorization"))):
            return self.answer(404)
        try:
            lengths = self.headers.get_all("Content-Length", [])
            require(len(lengths) == 1 and lengths[0].isascii() and lengths[0].isdigit())
            require("Transfer-Encoding" not in self.headers and "Content-Encoding" not in self.headers)
            require(self.headers.get_content_type() == "application/json")
            size = int(lengths[0])
            require(0 < size <= 512)
            raw = self.rfile.read(size)
            require(len(raw) == size)
            body = parse(raw)
            require(set(body) == {"caseId", "verificationRevision"})
            request = approval.scope(body | {"instance": match[1], "processor": match[2]})
        except (ValueError, KeyError, AttributeError, TypeError, RecursionError):
            return self.answer(400)
        status, receipt = run(self.server.cfg, self.server.ledger, request)
        # A preparation receipt never discharges a Support obligation.
        if status == "prepared":
            status, receipt = "pending", None
        self.answer(200, request | {"status": status, "receipt": receipt})


class Server(ThreadingHTTPServer):
    def __init__(self, cfg, ledger, port):
        self.cfg, self.ledger = cfg, ledger
        self.slots = threading.BoundedSemaphore(12)
        super().__init__(("127.0.0.1", port), Handler)

    def process_request(self, request, address):
        request.settimeout(3)
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        super().process_request(request, address)

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()

    def handle_error(self, request, address):
        pass


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("init")
    serve = actions.add_parser("serve")
    serve.add_argument("config")
    serve.add_argument("--port", type=int, default=8098)
    execute = actions.add_parser("execute")
    execute.add_argument("config")
    args = parser.parse_args()
    try:
        ledger = Ledger(args.state, initialize=args.action == "init")
        if args.action == "init":
            return
        cfg = config(args.config)
        if args.action == "serve":
            with Server(cfg, ledger, args.port) as server:
                server.serve_forever()
        else:
            raw = sys.stdin.buffer.read(513)
            require(len(raw) <= 512)
            status, receipt = run(cfg, ledger, parse(raw), execute=True)
            print(encode({"status": status, "receipt": receipt}).decode())
            if status == "failed":
                raise SystemExit(1)
    except Exception:
        parser.error("Check private settings, state, approvals and processor availability.")


if __name__ == "__main__":
    main()
