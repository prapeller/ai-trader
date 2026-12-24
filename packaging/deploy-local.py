"""Install the current checkout's release after local approval of its digest or signature."""
import argparse
import json
import os
from pathlib import Path
import platform
import subprocess

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from release import CONFIG, FILENAME, PLATFORM, VERSION, WIN, digest

parser = argparse.ArgumentParser()
parser.add_argument("installer", type=Path)
group = parser.add_mutually_exclusive_group(required=True)
group.add_argument("--public-key", type=Path)
group.add_argument("--trusted-sha256")
args = parser.parse_args()
installer = args.installer.resolve(strict=True)
manifest = installer.with_name(installer.name + ".json")
data = manifest.read_bytes()
info = json.loads(data)
if args.public_key:
    key = load_pem_public_key(args.public_key.read_bytes())
    if not isinstance(key, Ed25519PublicKey):
        raise SystemExit("Expected an Ed25519 public key")
    key.verify(manifest.with_suffix(".json.sig").read_bytes(), data)
elif args.trusted_sha256.lower() != info["sha256"]:
    raise SystemExit("Unexpected digest")
if (platform.machine().lower() not in ("amd64", "x86_64") or installer.name != FILENAME
        or info != dict(package=FILENAME, product=CONFIG["identifier"], version=VERSION,
                        platform=PLATFORM, sha256=digest(installer))):
    raise SystemExit("Wrong package, version, platform or digest")
if WIN:
    running = subprocess.check_output(["tasklist.exe", "/FO", "CSV", "/NH"]).lower()
    if any(n in running for n in (b'"ai-trader.exe"', b'"trader-core.exe"')):
        raise SystemExit("Close AI Trader before upgrading")
    subprocess.run([str(installer)], check=True)
else:
    if os.getuid() == 0:
        raise SystemExit("Run as a desktop user. Only apt needs elevated privileges.")
    if subprocess.run(["pgrep", "-x", "ai-trader|trader-core"], stdout=subprocess.DEVNULL).returncode != 1:
        raise SystemExit("Close AI Trader before upgrading")
    for field, expected in (("Package", "ai-trader"), ("Architecture", "amd64"), ("Version", VERSION)):
        value = subprocess.check_output(["dpkg-deb", "-f", installer, field], text=True).strip()
        if value != expected:
            raise SystemExit("Incorrect Debian package metadata")
    installed = subprocess.run(["dpkg-query", "-W", "-f=${Version}", "ai-trader"],
                               capture_output=True, text=True)
    if installed.stdout:
        subprocess.run(["dpkg", "--compare-versions", installed.stdout, "le", VERSION], check=True)
    subprocess.run(["sudo", "apt", "install", str(installer)], check=True)
