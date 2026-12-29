"""Private Support relay. Run behind a buffering TLS proxy. Nothing runs on import."""
import argparse
import base64
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import smtplib
import sqlite3
import ssl
import stat
import threading
import time
import uuid
from contextlib import closing
from email.message import EmailMessage
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from resolver import resolve, address, directory, key as approval_key

ROUTES = {
    "urgent": "emergency", "deputy": "deputy", "routine": "duty", "visibility": "duty",
    "specialist": "specialist", "appeal": "specialist", "reply": "duty",
    "response": "response", "processor-review": "privacy", "correct-contact": "privacy",
    "withdraw": "privacy",
}
for category in ("report", "bug", "privacy", "copyright", "counter-notice", "intimate-imagery",
                 "child-safety", "threat", "other", "appeal"):
    ROUTES["overdue-" + category] = "emergency"

for duty in ("notice", "removal", "copies", "filing", "preservation", "rights", "restoration"):
    ROUTES["overdue-duty-" + duty] = "emergency"

MAX_TRIES = 6
HISTORY = 90 * 86400
INSTANCE = re.compile("[a-z][a-z0-9-]{0,62}")
TIMESTAMP = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|\+00:00)")


def require(ok):
    if not ok:
        raise ValueError("Invalid input")


def parse(raw):
    def unique(items):
        fields = dict(items)
        require(len(fields) == len(items))
        return fields
    return json.loads(raw.decode("utf8"), object_pairs_hook=unique)


def config(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077)
    cfg = parse(path.read_bytes())
    require(set(cfg) in ({"dispatchKey", "smtp", "queues"}, {"dispatchKey", "smtp", "queues", "resolver"}))
    key = base64.b64decode(cfg["dispatchKey"], validate=True)
    require(32 <= len(key) <= 64 and base64.b64encode(key).decode() == cfg["dispatchKey"])
    smtp = cfg["smtp"]
    require(set(smtp) == {"host", "port", "sender", "username", "password"})
    require(re.fullmatch("[A-Za-z0-9.-]{1,253}", smtp["host"]) and address(smtp["sender"]))
    require(type(smtp["port"]) is int and 1 <= smtp["port"] <= 65535)
    for field in ("username", "password"):
        require(isinstance(smtp[field], str) and smtp[field].isascii() and smtp[field].isprintable()
                and smtp[field].strip() and smtp[field] != cfg["dispatchKey"])
    require(cfg["queues"])
    for instance, routes in cfg["queues"].items():
        require(INSTANCE.fullmatch(instance) and set(routes) == set(ROUTES.values()))
        require(all(address(a) for a in routes.values()))
        require(routes["emergency"].lower() != routes["deputy"].lower())
    if "resolver" in cfg:
        resolver = cfg["resolver"]
        require(set(resolver) == {"directory", "key"} and approval_key(resolver["key"]) != key)
        directory(resolver["directory"])
    return cfg


def notice(raw, key, queues):
    n = parse(raw)
    require(set(n) == {"id", "caseId", "revision", "instance", "topic", "createdAt"})
    for field in ("id", "caseId"):
        identifier = uuid.UUID(n[field])
        require(identifier.int and n[field] == str(identifier))
    require(n["id"] == key and type(n["revision"]) is int and 1 <= n["revision"] <= 2147483647)
    require(n["instance"] in queues and n["topic"] in ROUTES)
    require(TIMESTAMP.fullmatch(n["createdAt"]))
    stamp = dt.datetime.fromisoformat(n["createdAt"]).timestamp()
    # An old dispatch can still be a replay of a delivered or reconciled notice.
    require(stamp <= time.time() + 300)
    return n


class Receipts:
    """Only opaque IDs, digests, attempts and timestamps. Administration owns the outbox."""

    def __init__(self, directory, initialize=False):
        info = directory.lstat()
        require(stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o077 and info.st_uid == os.getuid())
        self.path = directory / "receipts.db"
        if initialize:
            os.close(os.open(self.path, os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o600))
        db_info = self.path.lstat()
        require(stat.S_ISREG(db_info.st_mode) and not db_info.st_mode & 0o077)
        with closing(self.open()) as db:
            if initialize:
                db.execute("""CREATE TABLE receipt (
                    id TEXT PRIMARY KEY, digest TEXT NOT NULL, state TEXT NOT NULL,
                    tries INTEGER NOT NULL, changed INTEGER NOT NULL, eligible INTEGER NOT NULL)""")
                db.execute("CREATE INDEX cleanup ON receipt(state,changed)")
            db.execute("SELECT id,digest,state,tries,changed,eligible FROM receipt LIMIT 0")

    def open(self):
        # A missing volume must not silently create an empty replay ledger.
        db = sqlite3.connect(self.path.resolve().as_uri() + "?mode=rw", uri=True, timeout=1, isolation_level=None)
        db.execute("PRAGMA synchronous=FULL")
        db.execute("PRAGMA secure_delete=ON")
        return db

    def claim(self, n):
        digest = hashlib.sha256(json.dumps(n, sort_keys=True).encode()).hexdigest()
        created = dt.datetime.fromisoformat(n["createdAt"]).timestamp()
        with closing(self.open()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            current = time.time()
            now = int(current)
            row = db.execute("SELECT digest,state,tries,eligible FROM receipt WHERE id=?", (n["id"],)).fetchone()
            tries = 0
            if row:
                prior, state, tries, eligible = row
                if prior != digest:
                    return 409, None
                if state == "sent":
                    # Keep a receipt while the authenticated sender is still requesting it.
                    db.execute("UPDATE receipt SET changed=? WHERE id=?", (now, n["id"]))
                    return 204, None
                if state == "expired":
                    return 400, None
                if state == "uncertain" or (state == "preparing" and now < eligible):
                    return 503, None
            if created < current - HISTORY:
                # Only authenticated, validated dispatches get here. Pin the original digest
                # for offline review. An expired notice must never initiate an SMTP attempt.
                db.execute("INSERT OR REPLACE INTO receipt VALUES (?,?,'expired',?,?,0)",
                           (n["id"], digest, tries, now))
                return 400, None
            if row:
                if tries >= MAX_TRIES or now < eligible:
                    return 503, None
            db.execute("DELETE FROM receipt WHERE state='sent' AND changed < ?", (now - HISTORY - 300,))
            db.execute("INSERT OR REPLACE INTO receipt VALUES (?,?,'preparing',?,?,?)",
                       (n["id"], digest, tries + 1, now, now + 30))
            return None, tries + 1

    def update(self, identifier, attempt, expected, state):
        now = int(time.time())
        with closing(self.open()) as db:
            count = db.execute("""UPDATE receipt SET state=?,changed=?,eligible=?
                WHERE id=? AND tries=? AND state=?""",
                (state, now, now + 30 * 2 ** (attempt-1), identifier, attempt, expected)).rowcount
            require(count == 1)

    def blocked(self):
        with closing(self.open()) as db:
            return db.execute("""SELECT id,state,tries,changed FROM receipt
                WHERE state != 'sent' ORDER BY changed LIMIT 100""").fetchall()

    def reconcile(self, identifier, result):
        # Only after an offline review of the SMTP transaction, with the listener stopped.
        require(result in ("sent", "retry"))
        with closing(self.open()) as db:
            count = db.execute("""UPDATE receipt SET state=?,tries=0,changed=?,eligible=0
                WHERE id=? AND ((state='expired' AND ?='sent') OR
                (state NOT IN ('sent', 'expired') AND (state='uncertain' OR tries>=?)))""",
                (result, int(time.time()), identifier, result, MAX_TRIES)).rowcount
            require(count == 1)


def message(cfg, n):
    role = ROUTES[n["topic"]]
    recipient = cfg["queues"][n["instance"]][role]
    private = None
    if role == "response" and "resolver" in cfg:
        private = resolve(cfg["resolver"], n)
    mail = EmailMessage()
    mail["From"] = cfg["smtp"]["sender"]
    mail["Date"] = formatdate(usegmt=True)
    domain = cfg["smtp"]["sender"].split("@")[1]
    mail["Message-ID"] = "<" + n["id"] + "@" + domain + ">"
    if address(private):
        recipient = private
        mail["Subject"] = "A Support update is available"
        mail.set_content("Open Support to review an update. If you submitted as a guest, use the case ID "
                         "and private key from your receipt. Otherwise, sign in with your account. "
                         "Never share your private key or send personal information by email.")
    else:
        mail["Subject"] = "Support " + role + " / " + n["instance"]
        instruction = ("Private follow-up required. Verify the recipient in Support before making contact."
                       if role == "response" else "Open the private case desk and take the required action.")
        mail.set_content(f"{instruction}\nCase {n['caseId']} at revision {n['revision']}\n"
                         f"Created {n['createdAt']}\n")
    mail["To"] = recipient
    return mail


def deliver(cfg, store, n):
    code, attempt = store.claim(n)
    if code:
        return code
    setup = cfg["smtp"]
    started = time.monotonic()
    phase = "preparing"
    try:
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        with closing(smtplib.SMTP_SSL(setup["host"], setup["port"], timeout=2, context=context)) as client:
            client.login(setup["username"], setup["password"])
            require(time.monotonic() - started < 10)
            # Check the current contact authorization after connecting, just before sending.
            mail = message(cfg, n)
            # SMTP cannot provide exactly-once delivery. Never auto-replay an ambiguous send.
            store.update(n["id"], attempt, phase, "uncertain")
            phase = "uncertain"
            client.send_message(mail)
            store.update(n["id"], attempt, phase, "sent")
            return 204
    except Exception as err:
        # An explicit SMTP refusal guarantees that the single recipient was not accepted.
        if phase == "preparing" or isinstance(err, (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused,
                                                    smtplib.SMTPDataError, smtplib.SMTPHeloError)):
            store.update(n["id"], attempt, phase, "retry")
        return 503


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # No URLs, headers, payloads or SMTP errors in logs.

    def respond(self, code):
        self.send_response_only(code)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()

    def do_POST(self):
        self.close_connection = True
        cfg = self.server.cfg
        keys = self.headers.get_all("X-Dispatch-Key", [])
        if (self.path != "/dispatch" or len(keys) != 1 or not keys[0].isascii()
                or not hmac.compare_digest(keys[0], cfg["dispatchKey"])
                or any(h in self.headers for h in ("Origin", "Sec-Fetch-Site", "Authorization"))):
            self.respond(404)
            return
        try:
            ids = self.headers.get_all("Idempotency-Key", [])
            lengths = self.headers.get_all("Content-Length", [])
            require(len(ids) == len(lengths) == 1 and lengths[0].isascii() and lengths[0].isdigit())
            require("Transfer-Encoding" not in self.headers and "Content-Encoding" not in self.headers)
            require(self.headers.get_content_type() == "application/json")
            length = int(lengths[0])
            require(0 < length <= 2048)
            body = self.rfile.read(length)
            require(len(body) == length)
            n = notice(body, ids[0], cfg["queues"])
        except (TypeError, ValueError, AttributeError, OverflowError, RecursionError):
            self.respond(400)
            return
        self.respond(deliver(cfg, self.server.store, n))


class Listener(ThreadingHTTPServer):
    # Restrict this cleartext hop to a buffering reverse proxy on the same host.
    def __init__(self, port, cfg, store):
        self.cfg = cfg
        self.store = store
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
        # Close without success. Administration keeps its original failed notice.
        pass


def main():
    os.umask(0o077)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("state", type=Path)
    actions = cli.add_subparsers(dest="action", required=True)
    actions.add_parser("init")
    serve = actions.add_parser("serve")
    serve.add_argument("config", type=Path)
    serve.add_argument("--port", type=int, default=8097)
    actions.add_parser("pending")
    review = actions.add_parser("reconcile")
    review.add_argument("id")
    review.add_argument("result", choices=["sent", "retry"])
    args = cli.parse_args()
    try:
        store = Receipts(args.state, initialize=args.action == "init")
        if args.action == "init":
            return
        if args.action == "serve":
            with Listener(args.port, config(args.config), store) as server:
                server.serve_forever()
        elif args.action == "pending":
            print(json.dumps(store.blocked()))
        else:
            store.reconcile(args.id, args.result)
    except Exception:
        cli.error("Check the private settings, state directory and operation.")


if __name__ == "__main__":
    main()
