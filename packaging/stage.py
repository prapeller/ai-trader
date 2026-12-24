"""Build for the host OS using the active CPython 3.12 environment."""
import base64
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / ".build"
RES = ROOT / "desktop/src-tauri/resources"
WINDOWS = os.name == "nt"
TARGET = "win32-x64" if WINDOWS else "linux-x64"
VERSION = "0.179.0"
INTEGRITY = {
    "linux-x64": "4+3scHuHLyLkwveuIEifTvBeNJq+P66Y1S/e/b6DhJ07egobs0yjfLqDt4eLgrKHqGjjZOZGPC7D6ExlGWBMqA==",
    "win32-x64": "+5PWoSzczP4pq5IiBTSSyQme0kbpYBRYqKbpZ8lxkH3InEa93WlHhYEAJ/yWem1zE2/YboHeF4hgoSC8Aj+mdg==",
}


def stage_codex():
    package = OUT / f"openai-codex-{VERSION}-{TARGET}.tgz"
    if not package.exists():
        subprocess.run([shutil.which("npm"), "pack", "--silent", "--ignore-scripts",
                        f"@openai/codex@{VERSION}-{TARGET}"], cwd=OUT, check=True)
    with package.open("rb") as source:
        digest = hashlib.file_digest(source, "sha512").digest()
    if base64.b64encode(digest).decode() != INTEGRITY[TARGET]:
        raise RuntimeError("Unexpected Codex package hash")
    destination = RES / "codex/bin"
    destination.mkdir(parents=True)
    binary = "codex.exe" if WINDOWS else "codex"
    with tarfile.open(package) as archive:
        for member in archive:
            if member.isfile() and member.name.endswith("/bin/" + binary):
                with archive.extractfile(member) as src, (destination / binary).open("wb") as target:
                    shutil.copyfileobj(src, target)
                (destination / binary).chmod(0o755)
                break
        else:
            raise RuntimeError("Codex binary missing")
    shutil.copyfile(ROOT / "desktop/node_modules/lightweight-charts/LICENSE", RES / "Apache-2.0.txt")
    (RES / "NOTICE.txt").write_text(
        f"OpenAI Codex {VERSION} · Apache-2.0 · https://github.com/openai/codex\n"
        "TradingView Lightweight Charts™ · Copyright (c) 2026 TradingView, Inc. · Apache-2.0\n"
        "https://www.tradingview.com/\n", encoding="utf-8")


def stage_core():
    subprocess.run([
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--onedir", "--noupx",
        "--name", "trader-core", "--distpath", str(OUT / "dist"), "--specpath", str(OUT),
        "--workpath", str(OUT / "work"), "--paths", str(ROOT / "core"),
        "--add-data", f"{ROOT / 'core/trader_core/storage/migrations'}:trader_core/storage/migrations",
        "--collect-submodules", "uvicorn", "--copy-metadata", "keyring", str(ROOT / "core/main.py")
    ], cwd=ROOT, check=True)
    shutil.copytree(OUT / "dist/trader-core", RES / "core")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    if RES.exists():
        shutil.rmtree(RES)
    RES.mkdir()
    stage_codex()
    stage_core()
