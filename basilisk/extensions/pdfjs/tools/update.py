#!/usr/bin/env python3
"""Reproduce the checked-in PDF.js port; not part of the browser build."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import urllib.request
import zipfile

root = Path(__file__).resolve().parent.parent
metadata = json.loads((root / "UPSTREAM.json").read_text())
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--archive", type=Path, help="Use an already downloaded legacy release zip")
args = parser.parse_args()
with tempfile.TemporaryDirectory(prefix="basilisk-pdfjs-import-") as temporary:
    temporary = Path(temporary)
    archive = args.archive
    if archive is None:
        archive = temporary / "upstream.zip"
        urllib.request.urlretrieve(metadata["distribution"], archive)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != metadata["sha256"]:
        raise SystemExit("Upstream archive SHA-256 mismatch")
    unpacked = temporary / "upstream"
    with zipfile.ZipFile(archive) as package:
        package.extractall(unpacked)
    subprocess.run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=root / "tools", check=True)
    subprocess.run(["node", str(root / "tools/import.mjs"), str(unpacked)], check=True)
