# Inspect a game or media export offline

Use [the standalone tool](../tools/inspection) on a disconnected, disposable Linux review machine with
Python 3.11 or newer. Neither Accounts nor Administration accepts uploads or serves these files. There
is no product login, vault access, evidence retrieval, case mutation or remote fetch.

Follow the [response procedure](response.md) and [evidence controls](evidence.md) first. This separate
workflow requires authorization for an exact, already supplied export and for each permitted inspection
mode. The evidence CLI grants no such permission. Escalate suspected illegal or intimate material without
opening it. Keep the source, output, approvals and logs outside this checkout, sync folders and web roots.
Use a dedicated account without secrets on encrypted disposable storage. Disable swap or encrypt it.
Protect the source against changes and use trusted directories inaccessible to other users.

## Inventory and inert previews

From the repository root, inspect a synthetic test package first. Each output must be a new file.

```sh
umask 077
python3 -I -B tools/inspection/review.py /review/game.zip /review/inventory.txt
python3 -I -B tools/inspection/review.py --preview /review/game.zip /review/samples.txt
python3 -I -B tools/inspection/review.py --preview /review/clip.wav /review/envelope.txt
```

The default private ASCII JSON inventory includes source and member SHA-256 digests, byte counts
and relative names. Compare the source digest with the approved inventory before further inspection.
It never extracts files. Optional samples include up to 4 KiB per UTF-8 text member, 64 KiB total.
Markup, scripts and SVG remain escaped source text. Inspect the report as plain text with automatic
links, plugins and terminal escapes disabled. Do not render it, paste it into a console or open submitted
files in a browser, editor, media player or game engine. Treat all names and samples as untrusted.

At most four media files of up to 8 MiB each receive ASCII previews. Noninterlaced 8-bit RGB/RGBA
PNG images up to one megapixel and 2048 pixels per side get a luminance sketch. Canonical 16-bit
mono or stereo PCM WAV gets duration inputs and sampled peaks. Other supported assets, including
compressed audio, video and JPEG, get metadata only. No codecs, scripts or audio players run in this mode.
A missing preview or unremarkable sample says nothing about safety.

Inputs are limited to 64 MiB. The ZIP reader accepts single-disk ZIP32, stored or raw DEFLATE members,
at most 2,048 entries, 16 MiB per member, 128 MiB total and expansion up to 150 times compressed size
per member. It checks both directories and local records, path collisions, exact stream boundaries and
CRC. Traversal, non-ASCII paths, links, special files, encryption, ZIP64, archive comments, unsupported
extensions and ambiguous metadata are refused. No recursion. Extensions are inventory hints only.
Failures exit nonzero. Discard any incomplete output securely. Escalate rejected formats instead of
loosening limits or unpacking manually.

## Optional isolated first frame

This is a separate, higher-risk review. Require explicit approval for executing the exact package,
a disposable VM with **no uplink**, an updated kernel, cgroup v2 resource controls, a dedicated rootless
Podman account, the default seccomp policy, and a locally audited image. Disable implicit host mounts,
hooks, secrets, proxy settings and registry credentials. Never run this on a production machine, developer
laptop or privileged origin. If your platform cannot provide these controls, stop at the static report.

On a clean image-building machine, prepare an approved local Linux base containing Python 3.11+
at `/usr/bin/python3` and a patched sandbox-enabled `/usr/bin/chromium` with its required libraries.
Use a clean base without inherited browser flags, volumes, external dependencies or credentials.
Supply the approved local base image ID in `BASE` and build **only** the tool directory.

```sh
podman --remote=false build --network=none --pull=never --build-arg "BASE=$BASE" \
  -f tools/inspection/Containerfile -t localhost/inspection:review tools/inspection
podman --remote=false image inspect --format '{{.Id}}' localhost/inspection:review
```

Review and pin the resulting full local image ID independently. Transfer that image to the disconnected
machine without a network connection. Set `IMAGE` to `sha256:` followed by the approved 64 lowercase
hex digits. Set `APPROVED` to the independently approved source SHA-256 in lowercase hex.
Use a synthetic ZIP with a plain `index.html` and contrasting colors for an initial smoke test.

```sh
python3 -I -B tools/inspection/review.py --frame-image "$IMAGE" --approved-sha256 "$APPROVED" \
  /review/game.zip /review/frame.txt
```

The tool verifies rootless operation and passes the validated ZIP over standard input to one disposable
container. There are no published ports, host bind mounts, devices or browser profiles. Network access is
limited to isolated loopback. The container uses an unprivileged user, a read-only root, bounded temporary
memory, no capabilities, no new privileges, one CPU, 768 MiB memory, 96 processes and an 18-second limit.
The worker verifies isolation, revalidates the ZIP, then serves a fixed viewer and the approved asset types
on separate loopback origins. The game iframe and response policy allow scripts in an opaque origin.
Connections, forms, workers, nested frames and top navigation are blocked. Chromium keeps its sandbox.
Only an 80 by 30 ASCII luminance frame is accepted. No browser, socket, submitted script, raw screenshot
or media stream is exposed to staff. The tool has no host playback fallback.

This produces a short unattended frame, with no interactive controls. Games needing external resources,
WebGL, user input, storage, audio or dynamic asset loading can fail or render blank. Treat an empty,
unexpected or absent capture as inconclusive. Never disable browser protections to fix it. Check container
cleanup and destroy the VM after use. Record the reviewer, approved mode, exact source and image digests,
result and disposition in the protected audit inventory. Apply holds and disposal rules to all derivatives.

## Synthetic checks

```sh
python3 -I -B -m unittest discover -s tools/inspection
```

These tests exercise parsing, bounded previews, static confinement checks and refusal behavior without
starting a browser or container. Rehearse the actual image and isolation on the target VM before enabling
first-frame capture.

During the isolated smoke test, use a synthetic 800 × 600 page with a solid white
20-pixel border on black, no page margin and a marker in each corner. Check all
four edges and markers in the captured luminance frame. Reject a candidate image
that clips a marker or shows browser or viewer margins.
