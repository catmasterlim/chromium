import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('prepare', ROOT / 'scripts/prepare.py')
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)

class PrepareTests(unittest.TestCase):
    def setUp(self):
        temp_root = ROOT / 'work/tests'
        temp_root.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=temp_root)
        self.base = Path(self.temp.name).resolve()
        assert self.base.is_relative_to((ROOT / 'work').resolve())
        self.addCleanup(self.temp.cleanup)
        self.upstream = self.base / 'upstream'
        self.upstream.mkdir()
        self.git('init', '-b', 'main')
        (self.upstream / 'feature.txt').write_text('baseline\n')
        (self.upstream / 'other.txt').write_text('keep\n')
        self.git('add', '.')
        self.git('-c', 'user.name=Recipe Test', '-c', 'user.email=recipe-test@example.invalid', 'commit', '-m', 'baseline')
        revision = self.git('rev-parse', 'HEAD').strip()
        (self.upstream / 'feature.txt').write_text('patched\n')
        patch = subprocess.check_output(['git', 'diff', 'HEAD'], cwd=self.upstream)
        self.git('restore', '--', 'feature.txt')
        self.payload = self.base / 'payload'
        (self.payload / 'patches').mkdir(parents=True)
        (self.payload / 'tooling').mkdir()
        (self.payload / 'patches/core.patch').write_bytes(patch)
        (self.payload / 'tooling/VERSION').write_bytes(b'0.6.0\n')
        self.manifest = {'schema': 1, 'version': '0.6.0',
                         'upstream': {'url': self.upstream.as_posix(), 'revision': revision},
                         'patches': [{'path': 'patches/core.patch', 'sha256': hashlib.sha256(patch).hexdigest()}],
                         'source_files': {'feature.txt': hashlib.sha256(b'patched\n').hexdigest()},
                         'tooling_files': {'VERSION': hashlib.sha256(b'0.6.0\n').hexdigest()}}
        self.recipe = self.payload / 'chromium.json'
        self.recipe.write_text(json.dumps(self.manifest))
        self.work = self.base / 'checkout'

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.upstream, text=True, stderr=subprocess.DEVNULL)

    def ready(self):
        return prepare.prepare(self.recipe, self.work)

    def test_apply_and_safe_rerun(self):
        src = self.ready()
        self.assertEqual((src / 'feature.txt').read_text(), 'patched\n')
        self.assertEqual((src / 'simpbrowser/VERSION').read_text(), '0.6.0\n')
        self.ready()
        prepare.verify_source(src, self.manifest)
        self.assertEqual(subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=src, text=True).strip(), self.manifest['upstream']['revision'])

    def test_sync_calls_dependency_tools_without_resetting_patch(self):
        tools = self.base / 'fake-tools'
        tools.mkdir()
        command = tools / ('gclient.bat' if os.name == 'nt' else 'gclient')
        if os.name == 'nt':
            command.write_text('@echo off\necho %*>> "%~dp0calls.txt"\nexit /b 0\n')
        else:
            command.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$(dirname "$0")/calls.txt"\n')
            command.chmod(0o755)
        src = prepare.prepare(self.recipe, self.work, True, str(tools))
        calls = (tools / 'calls.txt').read_text().splitlines()
        self.assertEqual(len(calls), 2)
        self.assertTrue(calls[0].startswith('sync '))
        self.assertEqual(calls[1], 'runhooks')
        prepare.verify_source(src, self.manifest)

    def test_patch_tampering_stops_before_checkout(self):
        (self.payload / 'patches/core.patch').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'digest mismatch'):
            self.ready()
        self.assertFalse(self.work.exists())

    def test_source_edit_is_preserved(self):
        src = self.ready()
        (src / 'feature.txt').write_text('user change\n')
        with self.assertRaises(ValueError):
            self.ready()
        self.assertEqual((src / 'feature.txt').read_text(), 'user change\n')

    def test_tooling_edit_is_preserved(self):
        src = self.ready()
        (src / 'simpbrowser/VERSION').write_text('user change\n')
        with self.assertRaisesRegex(ValueError, 'Local tooling edit'):
            self.ready()
        self.assertEqual((src / 'simpbrowser/VERSION').read_text(), 'user change\n')

    def test_unrelated_source_edit_is_preserved(self):
        src = self.ready()
        (src / 'other.txt').write_text('user change\n')
        with self.assertRaisesRegex(ValueError, 'Unrelated source edits'):
            self.ready()
        self.assertEqual((src / 'other.txt').read_text(), 'user change\n')

    def test_wrong_revision_is_rejected(self):
        src = self.ready()
        self.manifest['upstream']['revision'] = '0' * 40
        self.recipe.write_text(json.dumps(self.manifest))
        with self.assertRaisesRegex(ValueError, 'another revision'):
            self.ready()

    def test_path_escape_is_rejected(self):
        self.manifest['patches'][0]['path'] = '../outside.patch'
        self.recipe.write_text(json.dumps(self.manifest))
        with self.assertRaisesRegex(ValueError, 'Unsafe payload path'):
            self.ready()

if __name__ == '__main__':
    unittest.main()
