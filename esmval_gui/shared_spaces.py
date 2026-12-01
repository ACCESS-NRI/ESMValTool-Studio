"""Account-local bookmarks and portable, group-readable result snapshots on ARE."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import threading
import time
import uuid

from pydantic import BaseModel, Field

from . import outputs

MANIFEST = 'studio-result.json'
MAX_ENTRIES = 100_000
_LOCK = threading.RLock()
_WORKERS = {}


class SpaceInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    path: str = Field(min_length=1, max_length=2048)
    group: str = Field(default='', max_length=64, pattern=r'^([A-Za-z0-9_][A-Za-z0-9_.-]*)?$')


class ShareInput(BaseModel):
    space_id: str = Field(pattern=r'^[a-f0-9]{16}$')


def now():
    return datetime.now(timezone.utc).isoformat()


def _id(value):
    if not re.fullmatch(r'[a-f0-9]{16}', value):
        raise ValueError('Invalid shared-space identifier')
    return value


def _write(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        with temporary.open('x', encoding='utf-8') as handle:
            os.chmod(temporary, 0o600)
            json.dump(value, handle, indent=2)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def _read(path):
    with path.open(encoding='utf-8') as handle:
        data = handle.read(64 * 1024 + 1)
    if len(data) > 64 * 1024:
        raise ValueError('Shared result metadata is too large')
    value = json.loads(data)
    if not isinstance(value, dict):
        raise ValueError('Invalid shared result metadata')
    return value


def directory(value):
    path = Path(value)
    if not path.is_absolute() or '..' in path.parts or '\0' in str(path) or path == Path('/'):
        raise ValueError('Choose an absolute shared directory path')
    for part in (*reversed(path.parents), path):
        if part.is_symlink():
            raise ValueError('Use the real shared directory path, without symbolic links')
    if not path.is_dir() or not os.access(path, os.R_OK | os.X_OK):
        raise PermissionError('Cannot read this shared space. Check project access and the filesystem in ARE Storage.')
    return path


def save_space(state, spec):
    root = directory(spec.path.strip())
    identifier = hashlib.sha256(str(root).encode()).hexdigest()[:16]
    value = {'id': identifier, 'name': spec.name.strip() or root.name,
             'path': str(root), 'group': spec.group}
    _write(state / 'shared-spaces' / f'{identifier}.json', value)
    return value


def list_spaces(state):
    return [_read(path) for path in sorted((state / 'shared-spaces').glob('*.json'))]


def get_space(state, identifier):
    value = _read(state / 'shared-spaces' / f'{_id(identifier)}.json')
    directory(value['path'])  # Recheck access after mount or permission changes.
    return value


def forget_space(state, identifier):
    (state / 'shared-spaces' / f'{_id(identifier)}.json').unlink(missing_ok=True)


def result_record(state, space_id, result_id):
    space = get_space(state, space_id)
    run = directory(str(Path(space['path']) / f'studio-{_id(result_id)}'))
    metadata_path = run / MANIFEST
    if metadata_path.is_symlink() or not metadata_path.is_file():
        raise ValueError('This is not a published Studio result')
    metadata = _read(metadata_path)
    if metadata.get('format') != 'esmval-studio-result-v1' or metadata.get('id') != result_id:
        raise ValueError('Unsupported shared result format')
    # A shared manifest never chooses a filesystem root or a PBS/SSH identity.
    fields = ('title', 'recipe_path', 'published_at', 'published_by', 'source_run_id', 'state')
    record = {key: str(metadata.get(key) or '')[:2048] for key in fields}
    record.update(id=result_id, remote_dir=str(run), transport='local')
    directory(str(run / 'output'))
    return record


def list_results(state, space_id):
    space = get_space(state, space_id)
    results, warnings = [], []
    truncated = False
    with os.scandir(space['path']) as entries:
        for index, entry in enumerate(entries):
            if index >= 10_000 or len(results) >= 1000:
                truncated = True
                break
            if not re.fullmatch(r'studio-[a-f0-9]{16}', entry.name):
                continue
            try:
                results.append(result_record(state, space_id, entry.name[7:]))
            except (OSError, ValueError):
                if len(warnings) < 20:
                    warnings.append(f'{entry.name} is unreadable or incomplete.')
    results.sort(key=lambda result: result['published_at'], reverse=True)
    return {'space': space, 'results': results, 'warnings': warnings, 'truncated': truncated}


def publish_destination(space):
    import grp
    root = directory(space['path'])
    if not space['group']:
        raise ValueError('Set a Unix group for this shared space before transferring results')
    try:
        group = grp.getgrnam(space['group'])
    except KeyError as exc:
        raise ValueError('The selected Unix group does not exist') from exc
    if group.gr_gid not in {*os.getgroups(), os.getegid()}:
        raise PermissionError(f'You are not a member of {space["group"]}')
    if not os.access(root, os.W_OK | os.X_OK):
        raise PermissionError('You can view this shared space, but cannot write to it')
    for path in (root, *root.parents):
        info = path.stat()
        required = 0o5 if path == root else 0o1
        bits = required << 3 if info.st_gid == group.gr_gid else required
        if info.st_mode & bits != bits:
            raise PermissionError(f'{space["group"]} cannot browse {path}; choose a group-accessible destination')
    return root, group.gr_gid


def _copy_tree(source, destination, gid, progress, depth=0):
    """Open children relative to directory FDs; never dereference source links."""
    if depth > 32:
        raise ValueError('Output tree exceeds the transfer depth limit')
    destination.mkdir(mode=0o700)
    os.chown(destination, -1, gid)
    os.chmod(destination, 0o2750)
    with os.scandir(source) as entries:
        for entry in entries:
            progress['entries'] += 1
            if progress['entries'] > MAX_ENTRIES:
                raise ValueError('Output tree exceeds the transfer file limit')
            before = entry.stat(follow_symlinks=False)
            target = destination / entry.name
            if stat.S_ISDIR(before.st_mode):
                descriptor = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=source)
                try:
                    _copy_tree(descriptor, target, gid, progress, depth + 1)
                finally:
                    os.close(descriptor)
            elif stat.S_ISREG(before.st_mode):
                descriptor = os.open(entry.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=source)
                with os.fdopen(descriptor, 'rb') as original:
                    opened = os.fstat(original.fileno())
                    if not stat.S_ISREG(opened.st_mode) or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
                        raise ValueError('An output changed during transfer; retry after the run finishes')
                    with target.open('xb') as copied:
                        os.fchown(copied.fileno(), -1, gid)
                        os.fchmod(copied.fileno(), 0o640)
                        while chunk := original.read(1024 * 1024):
                            copied.write(chunk)
                            progress['bytes'] += len(chunk)
                            progress['update']()
                    after = os.fstat(original.fileno())
                    if (opened.st_size, opened.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                        raise ValueError('An output changed during transfer; retry after the run finishes')
                progress['files'] += 1
            else:
                raise ValueError(f'Cannot share symbolic links or special files: {entry.name}')


def _transfer(state, transfer, record, space, user):
    status_path = state / 'shared-transfers' / f'{transfer["id"]}.json'
    staging = None
    progress = {'files': 0, 'bytes': 0, 'entries': 0}
    last_update = 0

    def update(force=False):
        nonlocal last_update
        if force or time.monotonic() - last_update > 1:
            transfer.update(files=progress['files'], bytes=progress['bytes'])
            _write(status_path, transfer)
            last_update = time.monotonic()

    progress['update'] = update
    try:
        root, gid = publish_destination(space)
        source = directory(str(outputs.root_for(record)))
        if root == source or root.is_relative_to(source):
            raise ValueError('The shared destination must be outside the source outputs')
        staging = root / f'.studio-transfer-{transfer["id"]}'
        staging.mkdir(mode=0o700)
        os.chown(staging, -1, gid)
        descriptor = os.open(source, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            _copy_tree(descriptor, staging / 'output', gid, progress)
        finally:
            os.close(descriptor)
        if not progress['files']:
            raise ValueError('This run has no output files to share')
        metadata = {key: record.get(key) for key in ('title', 'recipe_path', 'state')}
        metadata.update(format='esmval-studio-result-v1', id=transfer['id'], source_run_id=record['id'],
                        published_at=now(), published_by=user)
        with (staging / MANIFEST).open('x', encoding='utf-8') as handle:
            json.dump(metadata, handle, indent=2)
            os.fchown(handle.fileno(), -1, gid)
            os.fchmod(handle.fileno(), 0o640)
        os.chmod(staging, 0o2750)
        published = root / f'studio-{transfer["id"]}'
        if published.exists():
            raise ValueError('A result already exists at the destination')
        staging.rename(published)
        staging = None
        transfer.update(status='complete', path=str(published), result_id=transfer['id'])
    except Exception as exc:
        transfer.update(status='failed', detail=str(exc))
    finally:
        if staging is not None:
            shutil.rmtree(staging, ignore_errors=True)
        update(True)


def start_transfer(state, record, space_id, user):
    space = get_space(state, space_id)
    publish_destination(space)
    directory(str(outputs.root_for(record)))
    if record.get('state') not in {'finished', 'failed', 'cancelled'}:
        raise ValueError('Wait for the run to finish before sharing its results')
    with _LOCK:
        active = [item for item in _WORKERS.values() if item[0].is_alive()]
        if any(item[1] == (str(state), record['id'], space_id) for item in active):
            raise ValueError('This run is already being transferred to that space')
        if len(active) >= 2:
            raise ValueError('Two transfers are running. Wait for one to finish.')
        identifier = uuid.uuid4().hex[:16]
        transfer = {'id': identifier, 'space_id': space_id, 'source_run_id': record['id'],
                    'status': 'copying', 'created_at': now(), 'files': 0, 'bytes': 0}
        _write(state / 'shared-transfers' / f'{identifier}.json', transfer)
        worker = threading.Thread(target=_transfer, args=(state, dict(transfer), record, space, user), daemon=True)
        _WORKERS[identifier] = (worker, (str(state), record['id'], space_id))
        worker.start()
    return transfer


def transfer_status(state, identifier):
    path = state / 'shared-transfers' / f'{_id(identifier)}.json'
    value = _read(path)
    with _LOCK:
        worker = _WORKERS.get(identifier)
        if value['status'] == 'copying' and (not worker or not worker[0].is_alive()):
            value = _read(path)  # The worker may have completed since the first read.
            if value['status'] == 'copying':
                value.update(status='interrupted', detail='The Studio session stopped during transfer. Start a new transfer; the incomplete copy is hidden.')
    return value
