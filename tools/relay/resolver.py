"""Resolve a short-lived, independently approved response contact. No network or database access."""
import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import stat
import sys
import time
import uuid
from pathlib import Path


def address(value):
    # One conservative ASCII mailbox, never a display name or multiple recipients.
    return bool(isinstance(value, str) and len(value) <= 254 and ".." not in value
                and not value.startswith(".") and ".@" not in value
                and re.fullmatch(r"[A-Za-z0-9_.+'=-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", value))


def key(encoded):
    secret = base64.b64decode(encoded, validate=True)
    if len(secret) != 32 or base64.b64encode(secret).decode() != encoded:
        raise ValueError
    return secret


def directory(path):
    folder = Path(path)
    info = folder.lstat()
    if not folder.is_absolute() or not stat.S_ISDIR(info.st_mode) or info.st_mode & 0o077:
        raise ValueError
    return folder


def filename(n):
    return f"{n['instance']}.{n['caseId']}.{n['revision']}.json"


def sign(secret, data):
    encoded = json.dumps(data, sort_keys=True, separators=(",", ":")).encode()
    return hmac.digest(secret, b"support/response/v1\0" + encoded, hashlib.sha256).hex()


def valid(data):
    return (set(data) == {"instance", "caseId", "revision", "audience", "email", "approvedAt"}
            and re.fullmatch("[a-z][a-z0-9-]{0,62}", data["instance"])
            and str(uuid.UUID(data["caseId"])) == data["caseId"]
            and type(data["revision"]) is int and 0 < data["revision"] <= 2147483647
            and data["audience"] in ("applicant", "owner") and address(data["email"])
            and type(data["approvedAt"]) is int and 0 <= time.time() - data["approvedAt"] < 300)


def resolve(settings, n):
    # Treat absent, stale, malformed and unreadable approvals alike. Contact a restricted
    # responder for manual follow-up. Never guess from an item, a topic or guest input.
    if n["topic"] != "response":
        return None
    try:
        path = directory(settings["directory"]) / filename(n)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_size > 2048:
                return None
            data = json.loads(stream.read(2049))
        signature = data.pop("signature")
        if (valid(data) and all(data[k] == n[k] for k in ("instance", "caseId", "revision"))
                and hmac.compare_digest(signature, sign(key(settings["key"]), data))):
            return data["email"]
    except (OSError, TypeError, ValueError, KeyError, AttributeError, RecursionError):
        pass
    return None


def approve(folder, secret, data):
    data = dict(data, approvedAt=int(time.time()))
    if not valid(data):
        raise ValueError
    data["signature"] = sign(secret, data)
    with (directory(folder) / filename(data)).open("x", encoding="ascii") as out:
        json.dump(data, out)


if __name__ == "__main__":
    os.umask(0o077)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    cli.add_argument("key_file", type=Path)
    args = cli.parse_args()
    try:
        info = args.key_file.lstat()
        if info.st_mode & 0o077 or not stat.S_ISREG(info.st_mode):
            raise ValueError
        approve(args.directory, key(args.key_file.read_text().strip()), json.loads(sys.stdin.read(2048)))
    except Exception:
        cli.error("Invalid settings, approval, or existing record.")
