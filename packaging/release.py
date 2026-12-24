"""Stage an installer and a SHA-256 manifest. Optionally sign using an external Ed25519 PEM key."""
import hashlib
import json
import os
from pathlib import Path
import shutil

from cryptography.hazmat.primitives.serialization import load_pem_private_key
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "desktop"
TAURI = DESKTOP / "src-tauri"
CONFIG = json.loads((TAURI / "tauri.conf.json").read_text(encoding="utf-8"))
VERSION = CONFIG["version"]
WIN = os.name == "nt"
FILENAME = f"ai-trader_{VERSION}" + ("_x64-setup.exe" if WIN else "_amd64.deb")
PLATFORM = "windows-x64" if WIN else "ubuntu-amd64"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def release():
    out = ROOT / "dist"
    out.mkdir(exist_ok=True)
    source = TAURI / "target"
    if WIN:
        source = source / "x86_64-pc-windows-msvc"
    source = source / "release/bundle"
    folder = source / ("nsis" if WIN else "deb")
    pattern = f"*_{VERSION}_" + ("x64-setup.exe" if WIN else "amd64.deb")
    artifact, = folder.glob(pattern)
    path = out / FILENAME
    shutil.copyfile(artifact, path)
    info = {"product": CONFIG["identifier"], "version": VERSION, "platform": PLATFORM,
            "package": path.name, "sha256": digest(path)}
    manifest = out / (path.name + ".json")
    manifest.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    signature = manifest.with_suffix(".json.sig")
    signature.unlink(missing_ok=True)
    if os.getenv("AI_TRADER_SIGNING_KEY"):
        private = load_pem_private_key(Path(os.environ["AI_TRADER_SIGNING_KEY"]).read_bytes(), password=None)
        if not isinstance(private, Ed25519PrivateKey):
            raise SystemExit("Expected an Ed25519 signing key")
        signature.write_bytes(private.sign(manifest.read_bytes()))
    print(path, info["sha256"])


if __name__ == "__main__":
    release()
