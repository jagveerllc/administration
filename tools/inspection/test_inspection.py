"""Synthetic only. No package is run and no container or browser is started by these tests."""
import binascii
import io
import json
from pathlib import Path
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import zlib

import review
import worker


def bundle(entries, compression=zipfile.ZIP_DEFLATED):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression) as package:
        for path, data in entries:
            package.writestr(path, data)
    return stream.getvalue()


def picture(w, h, data):
    def chunk(key, payload):
        return (struct.pack(">I", len(payload)) + key + payload +
                struct.pack(">I", binascii.crc32(key + payload)))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(data)) + chunk(b"IEND", b""))


class Inspection(unittest.TestCase):
    def test_nested_game_stays_in_memory_and_samples_are_optional_and_escaped(self):
        data = bundle([("index.html", "<script>never()</script>"), ("src/", ""),
                       ("src/program.js", 'unsafe\u202e\x1b[1m'), ("track.ogg", b"binary")])
        report = review.inventory(data, "zip", False)
        self.assertEqual(len(report["entries"]), 3)
        self.assertNotIn("never", str(report))
        result = review.encode(review.inventory(data, "zip", True))
        self.assertNotIn(b"<script>", result)
        self.assertNotIn(b"\x1b", result)
        self.assertIn(b"\\u202e", result)
        self.assertNotIn(b"binary", result)
        self.assertEqual(json.loads(result)["entries"][0]["textSample"], "<script>never()</script>")

    def test_unsafe_paths_and_unsupported_types(self):
        for path in ["../bad.js", "src/../../bad.js", "/index.html", "c:/index.html", "c:\\index.html",
                     "NUL.js", "sub/./x.txt", "a//asset.png", "a /x.js", "%2e%2e/a.js", "app.exe", "child.zip"]:
            with self.subTest(path=path), self.assertRaises(review.Refused):
                review.archive(bundle([(path, "x")]))

    def test_special_entries_and_ambiguous_names(self):
        for attrs in [stat.S_IFLNK << 16, stat.S_IFIFO << 16, 0x400, stat.S_IFCHR << 16]:
            link = zipfile.ZipInfo("code.js")
            link.external_attr = attrs | 1
            with self.subTest(attrs=attrs), self.assertRaises(review.Refused):
                review.archive(bundle([(link, "../outside")]))
        for first, second in [("A.html", "a.html"), ("a.js/x.js", "a.js"), ("A/x.js", "a/y.js")]:
            with self.subTest(first=first), self.assertRaises(review.Refused):
                review.archive(bundle([(first, "1"), (second, "2")]))

    def test_size_count_ratio_and_actual_stream_bounds(self):
        with self.assertRaises(review.Refused):
            review.archive(bundle([("data.bin", b"0" * 128000)]))
        for key in ["MAX_TOTAL", "MAX_MEMBER", "MAX_COUNT"]:
            with self.subTest(key=key), patch.object(review, key, 1), self.assertRaises(review.Refused):
                review.archive(bundle([("a.js", "ab"), ("b.js", "bc")]))
        raw = bytearray(bundle([("data.bin", b"abcde")]))
        central = raw.index(b"PK\x01\x02")
        for offset in [22, central + 24]:
            struct.pack_into("<I", raw, offset, 1)
        with self.assertRaises(review.Refused):
            review.archive(raw)

    def test_inconsistent_headers_encryption_crc_and_ambiguous_trailers(self):
        raw = bundle([("safe.js", "hello")], zipfile.ZIP_STORED)
        encrypted = bytearray(raw)
        encrypted[6] |= 1
        encrypted[raw.index(b"PK\x01\x02") + 8] |= 1
        for data in [raw.replace(b"safe.js", b"evil.js", 1), raw.replace(b"hello", b"other"),
                     raw + b"stuff", raw[:-3], encrypted, raw.replace(b"safe.js", b"sa\x00e.js")]:
            with self.assertRaises(review.Refused):
                review.archive(data)

    def test_media_is_reduced_to_text(self):
        data = picture(2, 1, b"\0\0\0\0\xff\xff\xff")
        self.assertEqual(review.png(data)["luminance"], [" @"])
        with self.assertRaises(review.Refused):
            review.png(picture(100000, 100000, b""))
        with self.assertRaises(review.Refused):
            review.png(picture(2, 1, b"x" * 100000))
        pcm = struct.pack("<4sI8sIHHIIHH4sIhh", b"RIFF", 40, b"WAVEfmt ", 16, 1, 1, 8000,
                          16000, 2, 16, b"data", 4, 32767, 0)
        self.assertEqual(review.wave(pcm)["sampledPeaks"][0], "@")
        self.assertEqual(review.inventory(b"bad", "png", True)["entries"][0]["preview"], "unsupported")
        self.assertNotIn("textSample", str(review.inventory(b"example", "mp3", True)))

    def test_cli_creates_private_new_report_only(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            package, output = folder / "fixture.zip", folder / "report.txt"
            package.write_bytes(bundle([("index.html", "<html>private</html>")]))
            cmd = [sys.executable, "-I", "-B", review.__file__, package, output]
            ok = subprocess.run(cmd, capture_output=True, check=True)
            self.assertNotIn(b"private</html>", ok.stdout + ok.stderr)
            self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o600)
            self.assertNotIn("private", output.read_text())
            self.assertFalse((folder / "index.html").exists())
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
            alias = folder / "alias.zip"
            alias.symlink_to(package)
            with self.assertRaises(OSError):
                review.source(alias)

    def test_frame_is_cross_origin_and_disallows_privileged_capabilities(self):
        parent, child = "http://127.0.0.1:14000", "http://127.0.0.2:15000"
        policy, body, csp = worker.page(parent, child)
        self.assertIn("frame-src " + child, policy)
        self.assertIn("style-src 'sha256-", policy)
        self.assertIn(b"margin:0;border:0;overflow:hidden", body)
        self.assertIn(b'sandbox="allow-scripts"', body)
        self.assertNotIn(b"allow-same-origin", body)
        self.assertIn("frame-ancestors " + parent, csp)
        for clause in ["sandbox allow-scripts", "connect-src 'none'", "frame-src 'none'", "worker-src 'none'"]:
            self.assertIn(clause, csp)
        with patch.object(Path, "is_file", return_value=False), patch("worker.subprocess.run") as start:
            with self.assertRaises(review.Refused):
                worker.run()
            start.assert_not_called()

    def test_capture_requires_exact_approved_archive_before_any_subprocess(self):
        with tempfile.TemporaryDirectory() as temp:
            fixture = Path(temp) / "game.zip"
            fixture.write_bytes(bundle([("index.html", "test")]))
            output = Path(temp) / "report.txt"
            args = ["review", str(fixture), str(output), "--frame-image", "sha256:" + "a" * 64]
            for extra in ([], ["--approved-sha256", "0" * 64]):
                with patch.object(sys, "argv", args + extra), patch("review.capture") as launch, \
                        patch.object(sys, "stderr", io.StringIO()):
                    self.assertEqual(review.main(), 1)
                    launch.assert_not_called()
                    self.assertFalse(output.exists())

    def test_accepted_frame_shape(self):
        frame = picture(800, 600, bytes(600 * 2401))
        rows = review.png(frame, 80, 30)["luminance"]
        self.assertEqual(rows, [" " * 80] * 30)
        with patch("review.os.geteuid", return_value=1000), patch("review.subprocess.run") as launch:
            launch.side_effect = [subprocess.CompletedProcess([], 0, b"true\n"),
                                  subprocess.CompletedProcess([], 0, b"".join(b" " * 80 + b"\n" for _ in rows))]
            self.assertEqual(review.capture(b"", "sha256:" + "0" * 64), rows)

    def test_capture_never_falls_back_to_host(self):
        image = "sha256:" + "1" * 64
        with self.assertRaises(review.Refused):
            review.capture_args("unverified:latest")
        args = review.capture_args(image)
        for arg in ["--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
                    "--pull=never", "--user=65532:65532", "--remote=false", "--log-driver=none"]:
            self.assertIn(arg, args)
        with patch("review.os.geteuid", return_value=1000), patch("review.subprocess.run") as launch:
            launch.return_value.stdout = b"false\n"
            with self.assertRaises(review.Refused):
                review.capture(b"", image)
            self.assertEqual(launch.call_count, 1)
            launch.side_effect = [subprocess.CompletedProcess([], 0, b"true\n"),
                                  subprocess.CompletedProcess([], 0, b"<script>")]
            with self.assertRaises(review.Refused):
                review.capture(b"", image)
