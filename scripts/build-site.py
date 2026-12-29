"""Build the static Pages artifact using the same file list as offline install."""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
site = root / "_site"
worker = (root / "sw.js").read_text()
manifest = re.search(r"const SHELL = \[(.*?)\];", worker, re.S)
if not manifest:
    sys.exit("Missing app shell list")
paths = json.loads("[" + manifest.group(1).strip().removesuffix(",") + "]")
if len(set(paths)) != len(paths):
    sys.exit("Duplicate app shell path")

subprocess.run([sys.executable, root / "scripts/build-css.py"], check=True)
for name in paths:
    path = root / name
    if path.resolve().is_relative_to(root) and path.is_file():
        if path.suffix == ".js":
            for relative in re.findall(r'\bfrom\s+["\'](\.[^"\']+)["\']', path.read_text()):
                imported = (path.parent / relative).resolve().relative_to(root).as_posix()
                if imported not in paths:
                    sys.exit(f"Missing offline module {imported} imported by {name}")
    else:
        sys.exit(f"Missing app file {name}. Build Rust with scripts/build-wasm.sh first.")

# This directory contains only generated output. Never copy tests, node_modules,
# the working tree, or development scripts into the public Pages artifact.
if site.is_symlink():
    sys.exit("Refusing to overwrite a symlink")
site.mkdir(exist_ok=True)
assets = [*paths, "sw.js", ".nojekyll"]
assets.extend(p.relative_to(root).as_posix() for p in (root / "vendor").glob("*-LICENSE.txt"))
for old in site.rglob("*"):
    if old.is_file() and old.relative_to(site).as_posix() not in assets:
        old.unlink()
for name in assets:
    dest = site / name
    if not dest.resolve().is_relative_to(site):
        sys.exit(f"Unexpected output path {dest}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(root / name, dest)

subprocess.run([sys.executable, root / "scripts/stamp-shell.py", site], check=True)
print(f"Prepared {len(paths)} offline assets in {site.name}/")
