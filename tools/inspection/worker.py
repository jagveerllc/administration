"""Container entry point. Do not import a host browser or serve content outside the isolated network."""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import sys
import threading
from urllib.parse import unquote

from review import MAX_INPUT, archive, png, require, source

TYPES = {"js": "text/javascript", "mjs": "text/javascript", "css": "text/css", "html": "text/html",
         "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp",
         "gif": "image/gif", "json": "application/json"}


def page(viewer, game):
    css = "body,iframe{display:block;margin:0;border:0;overflow:hidden}"
    digest = base64.b64encode(hashlib.sha256(css.encode("ascii")).digest()).decode("ascii")
    policy = (f"style-src 'sha256-{digest}'; default-src 'none'; frame-src {game}; base-uri 'none'; form-action 'none'; "
              "frame-ancestors 'none'; object-src 'none'")
    body = (f'<!doctype html><title>Isolated review</title><style>{css}</style><iframe width="800" height="600" '
            f'sandbox="allow-scripts" referrerpolicy="no-referrer" src="{game}/index.html"></iframe>')
    inner = (f"sandbox allow-scripts; default-src 'none'; base-uri 'none'; frame-ancestors {viewer}; "
             f"script-src {game} 'unsafe-inline'; style-src {game} 'unsafe-inline'; img-src {game} data:; "
             "connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; worker-src 'none'")
    return policy, body.encode("ascii"), inner


def handler(files, policy, child):
    class Serve(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            path = unquote(self.path.split("?")[0]).removeprefix("/")
            mime = TYPES.get(path.rpartition(".")[2].lower())
            if path not in files or not mime:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(files[path])))
            self.send_header("Content-Security-Policy", policy)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
            if child:
                self.send_header("Access-Control-Allow-Origin", "null")
            self.end_headers()
            self.wfile.write(files[path])
    return Serve


def run():
    require(Path("/run/.containerenv").is_file() and os.geteuid() == os.getegid() == 65532)
    require(os.listdir("/sys/class/net") == ["lo"] and os.statvfs("/").f_flag & os.ST_RDONLY)
    status = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
    require(status["NoNewPrivs"].strip() == "1" and int(status["CapEff"], 16) == 0)
    files = archive(sys.stdin.buffer.read(MAX_INPUT + 1))
    require("index.html" in files)
    with ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as outer, \
            ThreadingHTTPServer(("127.0.0.2", 0), BaseHTTPRequestHandler) as inner:
        viewer = f"http://127.0.0.1:{outer.server_port}"
        game = f"http://127.0.0.2:{inner.server_port}"
        policy, body, child = page(viewer, game)
        outer.RequestHandlerClass = handler({"review.html": body}, policy, False)
        inner.RequestHandlerClass = handler(files, child, True)
        for server in (outer, inner):
            threading.Thread(target=server.serve_forever, daemon=True).start()
        subprocess.run(["/usr/bin/chromium", "--headless", "--disable-gpu", "--disable-extensions",
                        "--no-first-run", "--disable-background-networking", "--disable-sync", "--no-proxy-server",
                        "--user-data-dir=/tmp/profile", "--window-size=800,600", "--virtual-time-budget=2500",
                        "--screenshot=/tmp/frame.png", viewer + "/review.html"],
                       timeout=12, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=True)
        frame = png(source("/tmp/frame.png"), 80, 30)
        require(frame["dimensions"] == [800, 600])
        for row in frame["luminance"]:
            print(row)


if __name__ == "__main__":
    run()
