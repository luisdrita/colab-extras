import errno, hashlib, json, os, pathlib, re, signal, stat, sys, time, zipfile

selection = sys.argv[1] == '--selection'
outputs = sys.argv[1] == '--outputs'
job = pathlib.Path(sys.argv[2]).absolute()
status = job / 'status.json'
partial = job / 'archive.partial'
started = time.monotonic()

def report(**data):
    data['elapsed'] = round(time.monotonic() - started, 1)
    tmp = job / 'status.tmp'
    tmp.write_text(json.dumps(data), encoding='utf-8')
    os.replace(tmp, status)

def cancel(*args):
    raise InterruptedError('Compression cancelled')

def check_cancelled():
    if (job / 'cancel').exists():
        cancel()

def walk_error(error):
    raise error

def mount_points():
    # Linux also supports bind mounts of individual files and same-device
    # directories. Match actual mount paths, including escaped whitespace.
    if not sys.platform.startswith('linux'):
        return set()
    with open('/proc/self/mountinfo', 'rb') as stream:
        return {pathlib.Path(os.fsdecode(re.sub(rb'\\([0-7]{3})',
                lambda m: bytes([int(m[1], 8)]), line.split()[4]))) for line in stream}

def inventory():
    """Regular output files only. Do not follow links or enter mounted drives."""
    root = job.parent
    device = root.stat().st_dev
    mounts = mount_points()
    result = {}
    last_progress = time.monotonic()
    def scan(folder):
        nonlocal last_progress
        check_cancelled()
        with os.scandir(folder) as listing:
            for entry in listing:
                if time.monotonic() - last_progress >= 2:
                    check_cancelled()
                    report(state='scanning', files=len(result))
                    last_progress = time.monotonic()
                if entry.name.startswith('.') or (folder == root and entry.name in ('drive', 'sample_data')):
                    continue
                path = folder / entry.name
                if path in mounts:
                    continue
                info = entry.stat(follow_symlinks=False)
                if stat.S_ISDIR(info.st_mode):
                    if info.st_dev == device and not os.path.ismount(path):
                        scan(path)
                # Hosted Colab can report different device numbers for
                # ordinary files and directories on the same overlay.
                elif stat.S_ISREG(info.st_mode):
                    result[path.relative_to(root).as_posix()] = [
                        info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]
    scan(root)
    return result

def fingerprint(files):
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()

def output_sources():
    elapsed_ms = int(sys.argv[3])
    # archive.py was uploaded immediately before measuring elapsed time.
    # Use the runtime clock and allow for filesystem timestamp granularity.
    # ctime also captures files copied with their original mtime preserved.
    anchor = (job / 'archive.py').stat().st_mtime_ns
    since = anchor - (elapsed_ms + 100) * 1_000_000
    if elapsed_ms < 0 or since <= 0:
        raise ValueError('Invalid output time range.')
    current = inventory()
    sources = {job.parent / name: False for name in sorted(current) if current[name][3] >= since}
    if not sources:
        raise ValueError('No new or modified output files in /content.')
    return current, sources

def check_outputs(expected):
    if fingerprint(inventory()) != expected:
        raise RuntimeError('Files changed after the run. Review your outputs before disconnecting.')

def selected_sources():
    root = job.parent
    items = json.loads((job / 'args.json').read_text(encoding='utf-8'))
    if not isinstance(items, list) or len(items) < 2:
        raise ValueError('Select two or more files or folders.')
    paths = {}
    for item in items:
        check_cancelled()
        value = item['path']
        path = pathlib.Path(value)
        parts = path.relative_to(root).parts
        if (not parts or path.as_posix() != value or '..' in parts or
                any(part.startswith('.colab-folder-zip-') for part in parts)):
            raise ValueError('Invalid ZIP selection: ' + value)
        if parts == ('drive',) or parts == ('drive', 'MyDrive') or (
                parts[:2] == ('drive', 'Shareddrives') and len(parts) <= 3):
            raise ValueError('Select items inside the drive.')
        for parent in path.parents:
            if parent == root:
                break
            if parent.is_symlink():
                raise ValueError('Cannot archive through a symbolic-link folder: ' + str(parent))
        is_directory = item['isDirectory']
        if not isinstance(is_directory, bool) or (path in paths and paths[path] != is_directory):
            raise ValueError('Invalid file type in ZIP selection: ' + value)
        paths[path] = is_directory
    return {path: paths[path] for path in sorted(paths) if paths.keys().isdisjoint(path.parents)}

def archive_entries(source, is_directory):
    before = source.lstat()
    if not stat.S_ISLNK(before.st_mode) and stat.S_ISDIR(before.st_mode) != is_directory:
        raise ValueError('The selected item changed type: ' + str(source))
    if not stat.S_ISDIR(before.st_mode):
        yield source, before
        return
    for current, dirs, files in os.walk(source, followlinks=False, onerror=walk_error):
        check_cancelled()
        current = pathlib.Path(current)
        current_stat = current.lstat()
        if not stat.S_ISDIR(current_stat.st_mode):
            raise RuntimeError('Folder changed during scanning: ' + str(current))
        yield current, current_stat
        dirs[:] = sorted(d for d in dirs if not d.startswith('.colab-folder-zip-'))
        for name in dirs.copy():
            path = current / name
            if path.is_symlink():
                yield path, path.lstat()
                dirs.remove(name)
        for name in sorted(files):
            check_cancelled()
            path = current / name
            yield path, path.lstat()

def publish_archive(staged, stem):
    """Publish the ZIP without ever replacing an existing path."""
    index = 0
    while True:
        check_cancelled()
        suffix = '' if index == 0 else ' (' + str(index) + ')'
        destination = stem.with_name(stem.name + suffix + '.zip')
        try:
            # Same filesystem: publish the completed archive atomically.
            os.link(staged, destination)
            return destination
        except FileExistsError:
            index += 1
            continue
        except OSError as error:
            if error.errno not in (errno.EXDEV, errno.EPERM, errno.EOPNOTSUPP, errno.ENOSYS):
                raise
        # Mounted Drive and other filesystems may not support hard links.
        # Exclusive creation still prevents overwriting files or symlinks.
        try:
            output = destination.open('xb')
        except FileExistsError:
            index += 1
            continue
        try:
            copied = 0
            last_report = 0
            size = staged.stat().st_size
            with output, staged.open('rb') as inp:
                while True:
                    check_cancelled()
                    chunk = inp.read(1024 * 1024)
                    if not chunk:
                        break
                    output.write(chunk)
                    copied += len(chunk)
                    if time.monotonic() - last_report > 0.5:
                        report(state='saving', done=copied, total=size)
                        last_report = time.monotonic()
            return destination
        except BaseException:
            destination.unlink(missing_ok=True)
            raise

signal.signal(signal.SIGTERM, cancel)
signal.signal(signal.SIGINT, cancel)
if hasattr(signal, 'SIGHUP'):
    signal.signal(signal.SIGHUP, cancel)
try:
    # Local Jupyter servers use a relative staging path. Leave those terminal
    # processes at the server's priority so the short control scans can finish.
    if pathlib.Path(sys.argv[2]).is_absolute():
        os.nice(10)
except (AttributeError, OSError):
    pass
try:
    job.mkdir(mode=0o700, parents=True, exist_ok=True)
    (job / 'pid').write_text(str(os.getpid()))
    report(state='scanning')
    if sys.version_info < (3, 8):
        raise RuntimeError('The Jupyter terminal needs Python 3.8 or newer for ZIP files.')
    if sys.argv[1] == '--verify':
        check_outputs(sys.argv[3])
        report(state='verified', fingerprint=sys.argv[3])
        sys.exit(0)
    if outputs:
        current, sources = output_sources()
        base, stem = job.parent, job.parent / 'outputs'
    elif selection:
        sources = selected_sources()
        base = pathlib.Path(os.path.commonpath([p.parent for p in sources]))
        stem = job.parent / 'selected-files'
    else:
        source = pathlib.Path(sys.argv[1]).absolute()
        if not source.is_dir() or source.is_symlink() or source == pathlib.Path('/'):
            raise ValueError('Select a regular folder below the filesystem root')
        if source.name.startswith('.colab-folder-zip-'):
            raise ValueError('Select your original folder, not a ZIP staging folder')
        sources, base, stem = {source: True}, source.parent, source
    entries = []
    total = 0
    for source, is_directory in sources.items():
        for p, st in archive_entries(source, is_directory):
            if outputs and (p != source or not stat.S_ISREG(st.st_mode)):
                raise ValueError('Output changed during scanning: ' + str(p))
            if not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode) or stat.S_ISLNK(st.st_mode)):
                raise ValueError('Cannot archive special file: ' + str(p))
            entries.append((p, st))
            if stat.S_ISREG(st.st_mode): total += st.st_size
    done = 0
    last = 0
    count = 0
    with zipfile.ZipFile(partial, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=1, allowZip64=True, strict_timestamps=False) as z:
        for p, before in entries:
            check_cancelled()
            rel = p.relative_to(base).as_posix()
            if stat.S_ISLNK(before.st_mode):
                info = zipfile.ZipInfo(rel)
                info.create_system = 3
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
                z.writestr(info, os.readlink(p).encode('utf-8'))
                count += 1
            elif stat.S_ISDIR(before.st_mode):
                info = zipfile.ZipInfo.from_file(p, rel, strict_timestamps=False)
                if not info.is_dir():
                    raise RuntimeError('Folder changed before compression: ' + str(p))
                z.writestr(info, b'')
            else:
                # Refuse a symlink swapped in after enumeration.
                fd = os.open(p, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_NOFOLLOW', 0))
                with os.fdopen(fd, 'rb') as inp:
                    now = os.fstat(inp.fileno())
                    if (not stat.S_ISREG(now.st_mode) or not os.path.samestat(before, now) or
                            (before.st_size, before.st_mtime_ns) != (now.st_size, now.st_mtime_ns)):
                        raise RuntimeError('File changed before compression: ' + str(p))
                    info = zipfile.ZipInfo.from_file(p, rel, strict_timestamps=False)
                    info.compress_type = zipfile.ZIP_DEFLATED
                    info._compresslevel = 1
                    with z.open(info, 'w', force_zip64=True) as out:
                        while True:
                            check_cancelled()
                            chunk = inp.read(1024 * 1024)
                            if not chunk: break
                            out.write(chunk); done += len(chunk)
                            if time.monotonic() - last > 0.5:
                                report(state='compressing', done=done, total=total, files=count)
                                last = time.monotonic()
                    after = os.fstat(inp.fileno())
                    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                        raise RuntimeError('File changed during compression: ' + str(p))
                count += 1
    extra = {}
    if outputs:
        check_outputs(fingerprint(current))
        with partial.open('rb') as data:
            digest = hashlib.sha256()
            last_progress = time.monotonic()
            while True:
                check_cancelled()
                block = data.read(1024 * 1024)
                if not block: break
                digest.update(block)
                if time.monotonic() - last_progress >= 2:
                    report(state='scanning', files=count)
                    last_progress = time.monotonic()
            extra['sha256'] = digest.hexdigest()
    saved = publish_archive(partial, stem)
    partial.unlink(missing_ok=True)
    if outputs:
        info = saved.lstat()
        current[saved.name] = [info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]
        extra['fingerprint'] = fingerprint(current)
    report(state='ready', archive='/content/' + saved.name if outputs else str(saved),
           size=saved.stat().st_size, done=done, total=total, files=count, **extra)
except SystemExit:
    raise
except BaseException as exc:
    # The terminal can use an older interpreter than the notebook kernel.
    # Cleanup must not hide an error or leave a stale "scanning" status.
    try: partial.unlink()
    except OSError: pass
    report(state='cancelled' if isinstance(exc, InterruptedError) else 'error', error=str(exc))
finally:
    try: (job / 'pid').unlink()
    except OSError: pass
