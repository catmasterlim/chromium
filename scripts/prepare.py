#!/usr/bin/env python3
"""Fetch a pinned upstream checkout and apply only this repository's payload."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent

def run(args, cwd=None, capture=False, env=None):
    batch = os.name == 'nt' and str(args[0]).lower().endswith(('.bat', '.cmd'))
    if batch and any(re.search(r'[&|<>^%!\r\n]', str(arg)) for arg in args):
        raise ValueError('Shell metacharacters are not supported in Windows batch arguments')
    command = subprocess.list2cmdline(args) if batch else args
    return subprocess.run(command, cwd=cwd, check=True, text=True, shell=batch, env=env,
                          stdout=subprocess.PIPE if capture else None).stdout

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def relative_file(root, name):
    rel = Path(name)
    if rel.is_absolute() or '..' in rel.parts or not rel.parts:
        raise ValueError(f'Unsafe payload path: {name}')
    path = root / rel
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError(f'Payload escapes its directory: {name}')
    return path

def load_recipe(path):
    manifest = json.loads(path.read_text(encoding='utf-8'))
    if manifest.get('schema') != 1 or not re.fullmatch(r'[0-9a-f]{40}', manifest['upstream']['revision']):
        raise ValueError('Unsupported recipe or invalid upstream revision')
    for entry in manifest['patches']:
        file = relative_file(path.parent, entry['path'])
        if digest(file) != entry['sha256']:
            raise ValueError(f'Patch digest mismatch: {entry["path"]}')
    for name, checksum in manifest['tooling_files'].items():
        if digest(relative_file(path.parent / 'tooling', name)) != checksum:
            raise ValueError(f'Tooling digest mismatch: {name}')
    for name in manifest['source_files']:
        relative_file(Path('/source'), name)
    return manifest

def verify_source(src, manifest):
    revision = run(['git', 'rev-parse', 'HEAD'], cwd=src, capture=True).strip()
    if revision != manifest['upstream']['revision']:
        raise ValueError('Checkout is at another revision; use a new work directory')
    for name, checksum in manifest['source_files'].items():
        path = relative_file(src, name)
        if not path.is_file() or digest(path) != checksum:
            raise ValueError(f'Patched source mismatch: {name}')
    changed = run(['git', 'diff', '--name-only', 'HEAD', '--'], cwd=src, capture=True).splitlines()
    extra = set(changed) - set(manifest['source_files'])
    if extra:
        raise ValueError('Unrelated source edits are present: ' + ', '.join(sorted(extra)))

def prepare(recipe_path, work, synchronize=False, depot_tools=None):
    manifest = load_recipe(recipe_path)
    work = work.resolve()
    if any(char.isspace() for char in str(work)):
        raise ValueError('Chromium requires a work path without whitespace')
    if work == recipe_path.parent.resolve() or work in recipe_path.parent.resolve().parents:
        raise ValueError('Work directory must not be the recipe repository or its ancestor')
    src = work / 'src'
    if src.is_symlink():
        raise ValueError('Refusing a symlinked source directory')
    work.mkdir(parents=True, exist_ok=True)
    if not (src / '.git').exists():
        if src.exists() and any(src.iterdir()):
            raise ValueError('Source directory is not empty; no files were replaced')
        src.mkdir(exist_ok=True)
        run(['git', 'init', str(src)])
        run(['git', 'config', 'core.autocrlf', 'false'], cwd=src)
        run(['git', 'remote', 'add', 'origin', manifest['upstream']['url']], cwd=src)
        run(['git', 'fetch', '--depth=1', 'origin', manifest['upstream']['revision']], cwd=src)
        run(['git', 'checkout', '--detach', 'FETCH_HEAD'], cwd=src)
    revision = run(['git', 'rev-parse', 'HEAD'], cwd=src, capture=True).strip()
    if revision != manifest['upstream']['revision']:
        raise ValueError('Existing checkout has another revision; use a new work directory')
    config = ('solutions = ' + repr([{'name': 'src', 'url': manifest['upstream']['url'],
                                    'managed': False, 'custom_deps': {}, 'custom_vars': {}}]) + '\n')
    gclient = work / '.gclient'
    if gclient.is_symlink():
        raise ValueError('Refusing a symlinked .gclient')
    if gclient.exists() and gclient.read_text(encoding='utf-8') != config:
        raise ValueError('Existing .gclient differs; use a separate work directory')
    gclient.write_text(config, encoding='utf-8', newline='\n')
    patches = [str(relative_file(recipe_path.parent, item['path']).resolve()) for item in manifest['patches']]
    already_patched = all(relative_file(src, name).is_file() and
                          digest(relative_file(src, name)) == checksum
                          for name, checksum in manifest['source_files'].items())
    if not already_patched:
        if run(['git', 'status', '--porcelain', '--untracked-files=no'], cwd=src, capture=True).strip():
            raise ValueError('Existing source edits were preserved; use a clean checkout')
        run(['git', 'apply', '--check', *patches], cwd=src)
        run(['git', 'apply', *patches], cwd=src)
    verify_source(src, manifest)
    receipt_file = src / '.simpbrowser-source.json'
    if receipt_file.is_symlink():
        raise ValueError('Refusing a symlinked recipe receipt')
    prior = json.loads(receipt_file.read_text()) if receipt_file.exists() else {}
    destination = src / 'simpbrowser'
    if destination.is_symlink() or not destination.resolve().is_relative_to(src.resolve()):
        raise ValueError('Refusing a symlinked tooling directory')
    for name, checksum in manifest['tooling_files'].items():
        file = relative_file(destination, name)
        if file.exists() and digest(file) not in {checksum, prior.get('tooling_files', {}).get(name)}:
            raise ValueError(f'Local tooling edit was preserved: {name}')
    for name in manifest['tooling_files']:
        file = relative_file(destination, name)
        file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(relative_file(recipe_path.parent / 'tooling', name), file)
        if os.name != 'nt':
            file.chmod(0o755 if file.suffix == '.sh' or file.name == 'package-linux.py' else 0o644)
    probe = subprocess.run(['git', 'rev-parse', '--show-toplevel'], cwd=recipe_path.parent,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    if probe.returncode == 0 and Path(probe.stdout.strip()).resolve() == recipe_path.parent.resolve():
        recipe_commit = run(['git', 'rev-parse', 'HEAD'], cwd=recipe_path.parent, capture=True).strip()
        recipe_dirty = bool(run(['git', 'status', '--porcelain', '--untracked-files=no'],
                                cwd=recipe_path.parent, capture=True).strip())
    else:
        recipe_commit, recipe_dirty = None, True
    receipt = {'version': manifest['version'], 'upstream_commit': revision,
               'recipe_commit': recipe_commit, 'recipe_dirty': recipe_dirty,
               'manifest_sha256': digest(recipe_path), 'patches': manifest['patches'],
               'source_files': manifest['source_files'], 'tooling_files': manifest['tooling_files']}
    receipt_file.write_text(json.dumps(receipt, indent=2) + '\n', encoding='utf-8')
    if synchronize:
        environment = os.environ.copy()
        if depot_tools:
            environment['PATH'] = str(Path(depot_tools).resolve()) + os.pathsep + environment['PATH']
        environment['DEPOT_TOOLS_UPDATE'] = '0'
        command = shutil.which('gclient.bat' if os.name == 'nt' else 'gclient', path=environment['PATH'])
        if not command:
            raise ValueError('depot_tools is required for --sync; provide --depot-tools')
        run([command, 'sync', '--nohooks', '--no-history', '--shallow', '--jobs', '4',
             '--revision', 'src@' + revision], cwd=work, env=environment)
        verify_source(src, manifest)
        run([command, 'runhooks'], cwd=work, env=environment)
    print(f'Prepared SimpBrowser {manifest["version"]}: {src}')
    return src

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, default=ROOT / 'work/chromium')
    parser.add_argument('--manifest', type=Path, default=ROOT / 'chromium.json')
    parser.add_argument('--depot-tools')
    parser.add_argument('--sync', action='store_true', help='Also download platform dependencies and run hooks')
    parser.add_argument('--verify-only', action='store_true', help='Check an existing prepared source without changing it')
    args = parser.parse_args()
    recipe = args.manifest.resolve()
    try:
        if args.verify_only:
            manifest = load_recipe(recipe)
            verify_source(args.work_dir.resolve() / 'src', manifest)
            print('Patched source matches the recipe')
        else:
            prepare(recipe, args.work_dir, args.sync, args.depot_tools)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'Error: {error}\n')

if __name__ == '__main__':
    main()
