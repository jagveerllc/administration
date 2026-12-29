"""Render one disabled Keycloak client locally. No network access or credentials."""

import argparse
import json
import re
from pathlib import Path
from string import Template
from urllib.parse import urlsplit
from uuid import UUID


def checked_origin(value: str) -> str:
    """Allow a single canonical HTTPS origin or explicit loopback for development."""
    url = urlsplit(value)
    host = url.hostname or ""
    if not host or len(host) > 253 or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in host.split(".")
    ):
        raise ValueError("Use a lowercase ASCII hostname")
    if url.scheme != "https" and not (
        url.scheme == "http" and host in ("localhost", "127.0.0.1")
    ):
        raise ValueError("Use HTTPS outside loopback development")
    port = url.port
    if port == 0 or (url.scheme, port) in (("https", 443), ("http", 80)):
        raise ValueError("Use a nonzero port and omit default ports")
    expected = f"{url.scheme}://{host}" + (f":{port}" if port else "")
    if value != expected:
        raise ValueError("Supply one origin without credentials, path, query or fragment")
    return expected


def render(origin: str, browser_flow_id: str) -> dict:
    flow = UUID(browser_flow_id)
    if not flow.int or str(flow) != browser_flow_id:
        raise ValueError("Supply the realm's browser flow UUID in canonical form")
    path = Path(__file__).with_name("administrator.template.json")
    template = Template(path.read_text(encoding="utf-8"))
    return json.loads(template.substitute(origin=checked_origin(origin), browserFlowId=str(flow)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--browser-flow-id", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(render(args.origin, args.browser_flow_id), indent=2))
    except ValueError as exc:
        parser.error(str(exc))
