"""Local, time-limited processor approvals. No network or external identity lookup."""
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

ID = re.compile("[a-z][a-z0-9-]{0,62}")
TOKEN = re.compile("[A-Za-z0-9_-]{1,96}")
ORIGIN = re.compile(r"https://[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::([1-9][0-9]{0,4}))?")
FIELDS = {"instance", "processor", "caseId", "verificationRevision"}
PREPARE = "prepare-access-report"
TTL = 300


def require(condition):
    if not condition:
        raise ValueError("Invalid processor input")


def parse(raw):
    def unique(items):
        require(len(items) == len(dict(items)))
        return dict(items)
    obj = json.loads(raw.decode("utf8"), object_pairs_hook=unique)
    require(type(obj) is dict)
    return obj


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode("ascii")


def digest(data):
    return hashlib.sha256(encode(data)).hexdigest()


def key(encoded):
    decoded = base64.b64decode(encoded, validate=True)
    require(32 <= len(decoded) <= 64 and base64.b64encode(decoded).decode() == encoded)
    return decoded


def directory(path):
    folder = Path(path)
    info = folder.lstat()
    require(folder.is_absolute() and stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o077)
    return folder


def private(path, limit=4096):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077 and info.st_size <= limit)
        content = stream.read(limit + 1)
        require(len(content) <= limit)
        return content


def origin(value):
    match = ORIGIN.fullmatch(value)
    require(match and int(match[1] or 443) <= 65535)
    return value


def scope(data):
    fields = {k: data[k] for k in FIELDS}
    require(ID.fullmatch(fields["instance"]) and ID.fullmatch(fields["processor"]))
    case = uuid.UUID(fields["caseId"])
    require(case.int and str(case) == fields["caseId"])
    revision = fields["verificationRevision"]
    require(type(revision) is int and 0 < revision <= 2147483647)
    return fields


def validate(data):
    require(set(data) == FIELDS | {"origin", "operation", "execute", "evidence", "reference",
                                  "holdCleared", "approvedAt"})
    scope(data)
    origin(data["origin"])
    require(type(data["execute"]) is bool and data["holdCleared"] is True)
    require(data["operation"] in ("check-fulfillment", PREPARE))
    require(not data["execute"] or data["operation"] == PREPARE)
    require(TOKEN.fullmatch(data["evidence"]) and TOKEN.fullmatch(data["reference"]))
    require(len(data["reference"]) >= 16 and data["reference"] not in
            (data["caseId"], data["caseId"].replace("-", "")))
    require(type(data["approvedAt"]) is int and 0 <= time.time() - data["approvedAt"] < TTL)


def sign(data, secret):
    return hmac.digest(key(secret), b"privacy-processor/v1\0" + encode(data), "sha256").hex()


def approve(folder, secret, request):
    require("approvedAt" not in request)
    data = request | {"approvedAt": int(time.time())}
    validate(data)
    path = directory(folder) / (digest(scope(data)) + ".json")
    data["signature"] = sign(data, secret)
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as out:
        out.write(encode(data))
        out.flush()
        os.fsync(out.fileno())
    return path.name


def load(settings, route, request, execute):
    data = parse(private(directory(settings["approvalDirectory"]) / (digest(request) + ".json")))
    signature = data.pop("signature")
    require(hmac.compare_digest(signature, sign(data, settings["approvalKey"])))
    validate(data)
    require(scope(data) == request and data["origin"] == route["origin"])
    require(route["allowPreparation"] or data["operation"] != PREPARE)
    require(not execute or data["execute"])
    return data


if __name__ == "__main__":
    os.umask(0o077)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory")
    cli.add_argument("approval_key_file")
    args = cli.parse_args()
    try:
        raw = sys.stdin.buffer.read(4097)
        require(len(raw) <= 4096)
        print(approve(args.directory, private(args.approval_key_file).decode().strip(), parse(raw)))
    except Exception:
        cli.error("Check private settings, approval scope, holds and any existing record.")
