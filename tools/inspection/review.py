"""Offline inspection. Never unpack archive paths, launch a host viewer or print submitted text."""
import argparse
import binascii
import hashlib
import json
import os
import re
import stat
import struct
import subprocess
import sys
import zlib

MIB = 1024 * 1024
MAX_INPUT, MAX_MEMBER, MAX_TOTAL, MAX_COUNT = 64 * MIB, 16 * MIB, 128 * MIB, 2048
TEXT = {"js", "mjs", "html", "css", "txt", "md", "json", "svg", "xml", "glsl", "ts", "wgsl"}
MEDIA = {"png", "jpg", "jpeg", "webp", "gif", "wav", "ogg", "mp3", "mp4", "webm", "flac"}
ASSETS = TEXT | MEDIA | {"bin", "glb", "gltf", "woff", "woff2", "ttf", "wasm", "ico"}
PALETTE = " .:-=+*#%@"
PODMAN = "/usr/bin/podman"


class Refused(Exception):
    pass


def require(ok, reason="Malformed or unsupported input"):
    if not ok:
        raise Refused(reason)


def source(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as handle:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_INPUT, "Expected a bounded regular file")
        data = handle.read(MAX_INPUT + 1)
        require(len(data) == info.st_size)
        return data


def inflate(payload, declared, bits):
    # Bound the decompressor itself. A forged directory size cannot truncate a larger valid stream.
    stream = zlib.decompressobj(bits)
    result = stream.decompress(payload, declared + 1)
    require(len(result) == declared and stream.eof and not stream.unused_data and not stream.unconsumed_tail,
            "Unexpected decompressed size or trailing data")
    return result


def name(raw, known):
    require(0 < len(raw) <= 240, "Invalid path")
    path = raw.decode("ascii")
    parts = path.removesuffix("/").split("/")
    require(len(parts) <= 16)
    for index, part in enumerate(parts):
        require(re.fullmatch(r"[a-zA-Z0-9_.-][a-zA-Z0-9_. -]{0,99}", part) and
                not part.endswith((".", " ")) and
                not re.fullmatch(r"(?i:con|prn|aux|nul|com[0-9]|lpt[0-9])", part.split(".")[0].rstrip()),
                "Unsafe archive path")
        prefix = "/".join(parts[:index + 1])
        key = prefix.lower()
        folder = index + 1 < len(parts) or path.endswith("/")
        explicit = index + 1 == len(parts)
        if key in known:
            previous, directory, recorded = known[key]
            require(previous == prefix and folder and directory and not (explicit and recorded),
                    "Duplicate or ambiguous path")
            explicit |= recorded
        known[key] = (prefix, folder, explicit)
    return path


def extra(fields):
    require(len(fields) <= 512)
    # Permit timestamp and UID metadata only. Reject alternate names, Zip64 and link-bearing fields.
    seen = set()
    while fields:
        require(len(fields) >= 4)
        tag, size = struct.unpack_from("<HH", fields)
        require(tag in (0x5455, 0x7875) and tag not in seen and 4 + size <= len(fields),
                "Unsupported ZIP metadata")
        seen.add(tag)
        fields = fields[4 + size:]


def archive(data):
    """Strict single-disk ZIP32, complete local records followed by one central directory."""
    require(22 <= len(data) <= MAX_INPUT)
    end = len(data) - 22
    magic, disk, start_disk, count, total, length, offset, comment = struct.unpack_from("<4s4H2IH", data, end)
    require(magic == b"PK\x05\x06" and not (disk or start_disk or comment) and
            0 < count == total <= MAX_COUNT and offset + length == end, "Unsupported ZIP directory")
    records, known = {}, {}
    cursor, expanded = offset, 0
    for _ in range(count):
        require(cursor + 46 <= end)
        (magic, made, version, flags, method, tm, day, crc, packed, size, n, x, c, disk, internal, attr,
         local) = struct.unpack_from("<4s6H3I5H2I", data, cursor)
        cursor += 46
        require(magic == b"PK\x01\x02" and cursor + n + x <= end and not (disk or c) and
                method in (0, 8) and not flags & ~0x080E and version <= 20, "Unsupported ZIP entry")
        raw = data[cursor:cursor + n]
        path = name(raw, known)
        extra(data[cursor + n:cursor + n + x])
        cursor += n + x
        directory = path.endswith("/")
        kind = stat.S_IFMT(attr >> 16)
        require(kind in (0, stat.S_IFDIR if directory else stat.S_IFREG) and
                not attr & 0x408 and (directory or not attr & 0x10), "Link or special file refused")
        if directory:
            require(not size)
        else:
            require(path.rpartition(".")[2].lower() in ASSETS, "Unsupported asset type")
        expanded += size
        require(size <= MAX_MEMBER and expanded <= MAX_TOTAL and size <= 150 * packed, "ZIP expansion limit")
        require(local not in records and local + 30 <= offset, "Overlapping ZIP entries")
        records[local] = (path, raw, version, flags, method, tm, day, crc, packed, size)
    require(cursor == end)
    files = {}
    cursor = 0
    for local, record in sorted(records.items()):
        path, raw, version, flags, method, tm, day, crc, packed, size = record
        require(local == cursor, "Gap or overlap between ZIP entries")
        header = struct.unpack_from("<4s5H3I2H", data, local)
        require(header[:6] == (b"PK\x03\x04", version, flags, method, tm, day))
        n, x = header[9:]
        sizes = crc, packed, size
        require(header[6:9] == sizes or flags & 8 and header[6:9] == (0, 0, 0))
        start = local + 30
        payload = start + n + x
        cursor = payload + packed
        require(cursor <= offset and data[start:start + n] == raw, "Conflicting local ZIP header")
        extra(data[start + n:payload])
        if flags & 8:
            require(cursor + 16 <= offset and
                    struct.unpack_from("<4s3I", data, cursor) == (b"PK\x07\x08", *sizes))
            cursor += 16
        blob = data[payload:payload + packed]
        value = inflate(blob, size, -15) if method == 8 else blob
        require(len(value) == size and binascii.crc32(value) == crc, "Invalid ZIP integrity check")
        if not path.endswith("/"):
            files[path] = value
    require(cursor == offset and files)
    return files


def png(data, columns=96, lines=36):
    """Render a small luminance approximation from non-interlaced 8-bit RGB/RGBA only."""
    require(data.startswith(b"\x89PNG\r\n\x1a\n"))
    pos, compressed, channels = 8, bytearray(), 0
    for _ in range(512):
        require(pos + 12 <= len(data))
        length, tag = struct.unpack_from(">I4s", data, pos)
        stop = pos + 8 + length
        require(stop + 4 <= len(data) and binascii.crc32(data[pos + 4:stop]) ==
                struct.unpack_from(">I", data, stop)[0])
        chunk = data[pos + 8:stop]
        pos = stop + 4
        if tag == b"IHDR":
            require(not channels and length == 13)
            w, h, depth, color, method, filt, interlace = struct.unpack(">IIBBBBB", chunk)
            require(0 < w <= 2048 and 0 < h <= 2048 and w * h <= 1_048_576 and
                    depth == 8 and color in (2, 6) and not (method or filt or interlace))
            channels = 3 if color == 2 else 4
        elif tag == b"IDAT":
            require(channels)
            compressed.extend(chunk)
        elif tag == b"IEND":
            require(channels and compressed and length == 0 and pos == len(data))
            break
        else:
            require(channels and tag[0] & 32)
    else:
        raise Refused("PNG chunk limit")
    stride = w * channels
    pixels = inflate(compressed, (stride + 1) * h, 15)
    previous = bytes(stride)
    rows = []
    for y in range(h):
        position = (stride + 1) * y
        rule = pixels[position]
        require(rule <= 4)
        line = bytearray(pixels[position + 1:position + stride + 1])
        if rule:
            for i in range(stride):
                left, up = line[i - channels] if i >= channels else 0, previous[i]
                if rule == 4:
                    corner = previous[i - channels] if i >= channels else 0
                    a, b, c = abs(up - corner), abs(left - corner), abs(left + up - 2 * corner)
                    add = left if a <= b and a <= c else up if b <= c else corner
                else:
                    add = left if rule == 1 else up if rule == 2 else (left + up) // 2
                line[i] = (line[i] + add) & 255
        previous = line
        if y % ((h + lines - 1) // lines) == 0:
            shades = []
            for x in range(0, stride, channels * ((w + columns - 1) // columns)):
                r, g, b = line[x:x + 3]
                level = (3 * r + 6 * g + b) // 10
                if channels == 4:
                    level = level * line[x + 3] // 255
                shades.append(PALETTE[level * len(PALETTE) // 256])
            rows.append("".join(shades))
    return {"dimensions": [w, h], "luminance": rows}


def wave(data):
    # Canonical 16-bit PCM WAVE. Decode only a bounded envelope, never audio.
    require(len(data) >= 44 and data[:4] == b"RIFF" and data[8:16] == b"WAVEfmt " and data[36:40] == b"data")
    size, fmt, channels, rate, speed, align, bits = struct.unpack_from("<IHHIIHH", data, 16)
    require(size == 16 and fmt == 1 and channels in (1, 2) and 0 < rate <= 192000 and bits == 16 and
            align == channels * 2 and speed == rate * align and (len(data) - 44) % align == 0 and
            struct.unpack_from("<I", data, 4)[0] == len(data) - 8 and
            struct.unpack_from("<I", data, 40)[0] == len(data) - 44 and len(data) > 44)
    frames = (len(data) - 44) // align
    peaks = [0] * 96
    for i in range(0, frames, max(1, frames // 32768)):
        bucket = i * 96 // frames
        peaks[bucket] = max(peaks[bucket], *(abs(struct.unpack_from("<h", data, 44 + i * align + j * 2)[0])
                                             for j in range(channels)))
    return {"sampleRate": rate, "channels": channels, "frames": frames,
            "sampledPeaks": "".join(PALETTE[level * 10 // 32769] for level in peaks)}


def inventory(data, suffix, preview):
    require(0 < len(data) <= MAX_INPUT and suffix in ASSETS | {"zip"}, "Unsupported file")
    files = archive(data) if suffix == "zip" else {"input." + suffix: data}
    rows = []
    budget, pictures = 65536, 4
    for path, content in sorted(files.items()):
        ext = path.rpartition(".")[2].lower()
        row = {"path": path, "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()}
        if preview and ext in TEXT and budget:
            sample = content[:min(budget, 4096)]
            budget -= len(sample)
            row["textSample"] = sample.decode("utf-8", "replace")
        elif preview and ext in {"png", "wav"} and pictures and len(content) <= 8 * MIB:
            pictures -= 1
            try:
                row.update((png if ext == "png" else wave)(content))
            except (Refused, zlib.error, struct.error):
                row["preview"] = "unsupported"
        rows.append(row)
    return {"format": "offline-inventory/1", "sha256": hashlib.sha256(data).hexdigest(),
            "bytes": len(data), "entries": rows}


def encode(report):
    # Literal markup, terminal escapes, bidi overrides and non-ASCII never appear in the file.
    text = json.dumps(report, ensure_ascii=True, indent=2)
    for value in "<>&":
        text = text.replace(value, "\\u%04x" % ord(value))
    return (text + "\n").encode("ascii")


def capture_args(image):
    require(re.fullmatch("sha256:[a-f0-9]{64}", image), "Use an approved local image ID")
    return [PODMAN, "--remote=false", "run", "--pull=never", "--rm", "--interactive", "--timeout=18",
            "--network=none", "--no-hosts", "--image-volume=ignore", "--ipc=private", "--pid=private", "--read-only",
            "--read-only-tmpfs=false", "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=96m,mode=1777",
            "--shm-size=64m", "--user=65532:65532", "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--memory=768m", "--memory-swap=768m", "--cpus=1", "--pids-limit=96", "--ulimit=core=0:0",
            "--log-driver=none", "--http-proxy=false", "--env=HOME=/tmp", image]


def capture(data, image):
    args = capture_args(image)
    require(os.geteuid() != 0, "Frame capture requires rootless Podman")
    # No subprocess receives a user-controlled executable, file name, volume or shell string.
    status = subprocess.run([PODMAN, "--remote=false", "info", "--format={{.Host.Security.Rootless}}"],
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=8, check=True)
    require(status.stdout.strip() == b"true", "Rootless Podman unavailable")
    frame = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           timeout=25, check=True).stdout
    require(re.fullmatch(rb"([ .:=+*#%@-]{80}\n){30}", frame), "Frame capture failed")
    return frame.decode("ascii").splitlines()


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("input")
    parser.add_argument("output", help="new private local .txt inventory")
    parser.add_argument("--preview", action="store_true", help="include restricted inert samples")
    parser.add_argument("--frame-image", metavar="sha256:ID", help="separate approved rootless capture")
    parser.add_argument("--approved-sha256", help="required approved source digest for capture")
    args = parser.parse_args()
    try:
        require(args.output.endswith(".txt"), "Provide a new .txt output")
        suffix = os.path.splitext(args.input)[1][1:].lower()
        data = source(args.input)
        report = inventory(data, suffix, args.preview)
        if args.approved_sha256 is not None or args.frame_image is not None:
            require(args.approved_sha256 == report["sha256"], "Input differs from the approved source")
        if args.frame_image is not None:
            require(suffix == "zip" and any(r["path"] == "index.html" for r in report["entries"]),
                    "Frame capture requires a ZIP with index.html")
            report["captureImage"] = args.frame_image
            report["isolatedFrame"] = capture(data, args.frame_image)
        content = encode(report)
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as output:
            output.write(content)
        print("Created a private inspection report.")
        return 0
    except (OSError, ValueError, struct.error, zlib.error, subprocess.SubprocessError, Refused):
        print("Inspection refused or failed. Keep the source isolated and check the operating limits.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
