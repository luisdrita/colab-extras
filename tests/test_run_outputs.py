import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile


class RunOutputs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.job = self.root / '.colab-folder-zip-unit'
        self.job.mkdir()
        (self.root / 'input.txt').write_text('keep')
        (self.root / 'metrics.csv').write_text('old')
        (self.root / 'outputs.zip').write_bytes(b'old ZIP')
        time.sleep(0.2)
        self.started = time.monotonic()

    @property
    def before(self):
        (self.job / 'archive.py').touch()
        return str(round(1000 * (time.monotonic() - self.started)))

    def phase(self, mode, fingerprint=''):
        worker = Path(__file__).resolve().parents[1] / 'src/archive.py'
        subprocess.run([sys.executable, '-I', '-B', str(worker), '--'+mode, str(self.job), fingerprint],
                       timeout=15, check=True)
        return json.loads((self.job / 'status.json').read_text())

    def test_only_new_and_modified_outputs_preserve_paths_and_verify(self):
        for folder in ['drive', 'sample_data', '.config', '.colab-folder-zip-other', 'plots/sub']:
            target = self.root / folder
            target.mkdir(parents=True)
            (target / 'chart.png').write_bytes(b'figure')
        (self.root / 'link').symlink_to(self.root / 'drive')
        (self.root / 'alias.txt').symlink_to(self.root / 'input.txt')
        (self.root / '.env').write_text('private')
        (self.root / 'metrics.csv').write_text('new')
        result = self.phase('outputs', self.before)
        self.assertEqual(result['state'], 'ready')
        self.assertEqual(result['files'], 2)
        self.assertEqual(result['archive'], '/content/outputs (1).zip')
        self.assertEqual((self.root / 'outputs.zip').read_bytes(), b'old ZIP')
        saved = self.root / 'outputs (1).zip'
        self.assertEqual(result['sha256'], hashlib.sha256(saved.read_bytes()).hexdigest())
        with zipfile.ZipFile(saved) as z:
            self.assertEqual(z.namelist(), ['metrics.csv', 'plots/sub/chart.png'])
            self.assertEqual(z.read('metrics.csv'), b'new')
            self.assertIsNone(z.testzip())
        self.assertEqual(self.phase('verify', result['fingerprint'])['state'], 'verified')
        (self.root / 'later.txt').touch()
        self.assertEqual(self.phase('verify', result['fingerprint'])['state'], 'error')

    def test_single_file_and_replacement_during_download(self):
        file = self.root / 'résumé.csv'
        file.write_text('a')
        result = self.phase('outputs', self.before)
        self.assertEqual(result['files'], 1)
        file.write_text('b')
        self.assertEqual(self.phase('verify', result['fingerprint'])['state'], 'error')

    def test_colab_overlay_files_with_distinct_device_and_real_mounts(self):
        worker = Path(__file__).resolve().parents[1] / 'src/archive.py'
        code = r"""
import builtins, contextlib, io, os, pathlib, runpy, stat, sys, types, zipfile
sys.argv = sys.argv[1:]
root = pathlib.Path(sys.argv[2]).parent
real_scan, real_open = os.scandir, builtins.open
@contextlib.contextmanager
def scan(path):
    with real_scan(path) as entries:
        def fake(entry):
            st = entry.stat(follow_symlinks=False)
            device = root.stat().st_dev + int(stat.S_ISREG(st.st_mode) or entry.name == 'volume')
            info = types.SimpleNamespace(st_dev=device, st_mode=st.st_mode, st_size=st.st_size,
                                         st_ino=st.st_ino, st_mtime_ns=st.st_mtime_ns, st_ctime_ns=st.st_ctime_ns)
            return types.SimpleNamespace(name=entry.name, stat=lambda **kw: info)
        yield map(fake, entries)
def read(name, *args, **kwargs):
    if name == '/proc/self/mountinfo':
        path = str(root / 'bound file').replace(' ', r'\040')
        return io.BytesIO(('1 2 0:42 / ' + path + ' rw - tmpfs tmpfs rw\n').encode())
    return real_open(name, *args, **kwargs)
os.scandir, builtins.open, sys.platform = scan, read, 'linux'
runpy.run_path(sys.argv[0], run_name='__main__')
"""
        def hosted(mode, fingerprint):
            subprocess.run([sys.executable, '-I', '-B', '-c', code, str(worker), '--'+mode,
                            str(self.job), fingerprint], timeout=15, check=True)
            return json.loads((self.job / 'status.json').read_text())
        (self.root / 'nested').mkdir()
        (self.root / 'nested' / 'result.txt').write_text('final')
        (self.root / 'metrics.csv').write_text('modified')
        (self.root / 'volume').mkdir()
        (self.root / 'volume' / 'ignore.txt').touch()
        (self.root / 'bound file').touch()
        result = hosted('outputs', self.before)
        self.assertEqual(result['state'], 'ready', result)
        with zipfile.ZipFile(self.root / Path(result['archive']).name) as z:
            self.assertEqual(set(z.namelist()), {'metrics.csv', 'nested/result.txt'})
        self.assertEqual(hosted('verify', result['fingerprint'])['state'], 'verified')

    def test_no_outputs_no_archive(self):
        result = self.phase('outputs', self.before)
        self.assertEqual(result['state'], 'error')
        self.assertIn('No new', result['error'])

    def test_mid_run_includes_early_file_and_preserved_mtime(self):
        early = self.root / 'early.txt'
        early.write_text('before the check')
        os.utime(early, (978307200, 978307200))
        time.sleep(0.25)
        (self.root / 'late.txt').write_text('after the check')
        result = self.phase('outputs', self.before)
        self.assertEqual(result['state'], 'ready', result)
        with zipfile.ZipFile(self.root / Path(result['archive']).name) as z:
            self.assertEqual(z.namelist(), ['early.txt', 'late.txt'])

    def test_invalid_elapsed_time_rejected(self):
        (self.job / 'archive.py').touch()
        for invalid in ['-1', '1234567890123456789', 'nan']:
            self.assertEqual(self.phase('outputs', invalid)['state'], 'error')

    def test_cancelled_scan_never_reports_ready(self):
        (self.job / 'cancel').touch()
        self.assertEqual(self.phase('outputs', self.before)['state'], 'cancelled')

    def test_old_terminal_python_has_terminal_error_and_no_pid(self):
        worker = Path(__file__).resolve().parents[1] / 'src/archive.py'
        code = ("import sys, runpy, pathlib, zipfile; sys.argv=sys.argv[1:]; "
                "sys.version_info=(3, 7, 0); runpy.run_path(sys.argv[0], run_name='__main__')")
        subprocess.run([sys.executable, '-I', '-B', '-c', code, str(worker), '--outputs',
                        str(self.job)], timeout=15, check=True)
        result = json.loads((self.job / 'status.json').read_text())
        self.assertEqual(result['state'], 'error')
        self.assertIn('3.8', result['error'])
        self.assertFalse((self.job / 'pid').exists())
