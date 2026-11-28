#!/usr/bin/env python3
"""Package only explicitly allowed runtime files; never profiles or build logs."""
import hashlib
import json
import pathlib
import re
import shutil
import subprocess
import tarfile
import tempfile
from datetime import datetime, timezone

SRC = pathlib.Path(__file__).resolve().parent.parent
TOOLS = SRC / "simpbrowser"
OUT = SRC / "out/ReleaseLinux"
version = (TOOLS / "VERSION").read_text().strip()
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
    raise SystemExit("Invalid release version")
if not (OUT / "chrome").is_file():
    raise SystemExit("Build Linux Release first")
for report in [TOOLS / "test-results/release/smoke.json",
               TOOLS / "test-results/youtube-native-release/results.json"]:
    result = json.loads(report.read_text())
    if result.get("passed") is not True:
        raise SystemExit(f"Verification failed: {report.name}")
    if datetime.fromisoformat(result["finishedAt"].replace("Z", "+00:00")).timestamp() < (OUT / "chrome").stat().st_mtime:
        raise SystemExit("Verification predates the binary; rerun verify-linux.sh")
commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=SRC, text=True).strip()
source_info = {}
receipt_path = SRC / ".simpbrowser-source.json"
if receipt_path.is_file():
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    if receipt.get("recipe_dirty") or not receipt.get("recipe_commit"):
        raise SystemExit("Prepare from a clean, committed SimpBrowser recipe before packaging")
    if commit != receipt.get("upstream_commit"):
        raise SystemExit("Upstream source revision differs from the preparation receipt")
    for directory, hashes in [(SRC, receipt["source_files"]), (TOOLS, receipt["tooling_files"])]:
        for relative, checksum in hashes.items():
            file = (directory / relative).resolve()
            if not file.is_relative_to(directory.resolve()) or not file.is_file():
                raise SystemExit("Invalid recipe file: " + relative)
            if hashlib.sha256(file.read_bytes()).hexdigest() != checksum:
                raise SystemExit("Source or tooling differs from the recipe: " + relative)
    modified = subprocess.check_output(["git", "diff", "--name-only", "HEAD", "--"], cwd=SRC, text=True).splitlines()
    if set(modified) - set(receipt["source_files"]):
        raise SystemExit("Unrelated tracked source modifications are present")
    source_info = {key: receipt[key] for key in ["upstream_commit", "recipe_commit", "manifest_sha256", "patches"]}
    commit = receipt["recipe_commit"]
elif subprocess.run(["git", "diff", "--quiet", "HEAD", "--"], cwd=SRC).returncode:
    raise SystemExit("Commit source changes before packaging")
name = f"simpbrowser-{version}-linux-x64"
dist = TOOLS / "dist"
dist.mkdir(exist_ok=True)
required = ["chrome", "chrome_sandbox", "chrome_100_percent.pak", "chrome_200_percent.pak",
            "resources.pak", "icudtl.dat", "v8_context_snapshot.bin", "locales"]
optional = ["chrome_crashpad_handler", "libEGL.so", "libGLESv2.so", "libvk_swiftshader.so",
            "libvulkan.so.1", "vk_swiftshader_icd.json", "snapshot_blob.bin",
            "xdg-mime", "xdg-settings", "product_logo_48.png", "resources"]
with tempfile.TemporaryDirectory(prefix="simpbrowser-package-") as temporary:
    stage = pathlib.Path(temporary) / name
    stage.mkdir()
    for entry in required + optional:
        source = OUT / entry
        if not source.exists():
            if entry in required:
                raise SystemExit(f"Missing runtime file: {entry}")
            continue
        if source.is_dir():
            shutil.copytree(source, stage / entry)
        else:
            shutil.copy2(source, stage / entry)
    shutil.copy2(TOOLS / "SimpBrowser.sh", stage / "SimpBrowser.sh")
    (stage / "SimpBrowser.sh").chmod(0o755)
    shutil.copy2(SRC / "LICENSE", stage / "LICENSE")
    (stage / "README.txt").write_text(
        "SimpBrowser " + version + " — Linux x86-64\n"
        "Extract and run ./SimpBrowser.sh as a regular user.\n"
        "Alt+Shift+Y shows YouTube options. Only official skip-button clicks are on by default.\n"
        "Do not run as root or disable the sandbox. For systems needing the setuid helper,\n"
        "an administrator can install chrome_sandbox with root ownership and mode 4755,\n"
        "then set CHROME_DEVEL_SANDBOX to its absolute path.\n"
        "Chromium and third-party notices are available at chrome://credits.\n",
        encoding="utf-8")
    engine = dict(line.split("=", 1) for line in (SRC / "chrome/VERSION").read_text().splitlines())
    (stage / "BUILD-INFO.json").write_text(json.dumps({
        "version": version, "tag": "simpbrowser-v" + version, "commit": commit,
        "source_recipe": source_info,
        "platform": "linux-x64", "chromium": ".".join(engine[k] for k in ["MAJOR", "MINOR", "BUILD", "PATCH"]),
        "module": 6, "builtAt": datetime.now(timezone.utc).isoformat(),
        "verification": "smoke and YouTube feature suite; muted; sandbox enabled"
    }, indent=2) + "\n")
    archive = dist / (name + ".tar.xz")
    pending = archive.with_suffix(archive.suffix + ".tmp")
    with tarfile.open(pending, "w:xz", preset=6) as output:
        output.add(stage, arcname=name)
    pending.replace(archive)
checksum = hashlib.file_digest(archive.open("rb"), "sha256").hexdigest()
archive.with_suffix(archive.suffix + ".sha256").write_text(checksum + "  " + archive.name + "\n")
print(archive)
