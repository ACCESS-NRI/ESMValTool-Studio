"""Account-local bookmarks and portable, group-readable result snapshots on ARE."""
from __future__ import annotations

from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor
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

from . import evaluations, outputs, remote

MANIFEST = 'studio-result.json'
MAX_ENTRIES = 100_000
MAX_MANIFEST_BYTES = 4 * 1024 * 1024
RESULT_FORMAT = 'esmval-studio-result-v1'
BLOCK_FORMAT = 'esmval-studio-evaluation-v1'
OUTCOMES = {'passed', 'failed', 'blocked', 'ready', 'not_run', 'unknown', 'cancelled'}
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


def _read(path, limit=64 * 1024):
    with path.open(encoding='utf-8') as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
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


def _bundle(state, space_id, result_id):
    space = get_space(state, space_id)
    run = directory(str(Path(space['path']) / f'studio-{_id(result_id)}'))
    metadata_path = run / MANIFEST
    if metadata_path.is_symlink() or not metadata_path.is_file():
        raise ValueError('This is not a published Studio result')
    metadata = _read(metadata_path, MAX_MANIFEST_BYTES)
    if metadata.get('format') not in {RESULT_FORMAT, BLOCK_FORMAT} or metadata.get('id') != result_id:
        raise ValueError('Unsupported shared result format')
    return run, metadata


def _block_items(metadata):
    items = metadata.get('items')
    if not isinstance(items, list) or not 1 <= len(items) <= 1000:
        raise ValueError('Invalid shared evaluation recipe list')
    result = []
    for index, item in enumerate(items):
        if not isinstance(item, dict) or item.get('status') not in OUTCOMES:
            raise ValueError('Invalid shared evaluation outcome')
        result.append({'index': index, 'path': str(item.get('path', ''))[:2048],
                       'title': str(item.get('title', ''))[:200], 'status': item['status'],
                       'has_outputs': item.get('has_outputs') is True,
                       'note': str(item.get('note', ''))[:300]})
    return result


def result_record(state, space_id, result_id, item_index=None):
    run, metadata = _bundle(state, space_id, result_id)
    # A shared manifest never chooses a filesystem root or a PBS/SSH identity.
    fields = ('title', 'recipe_path', 'published_at', 'published_by', 'source_run_id', 'state')
    record = {key: str(metadata.get(key) or '')[:2048] for key in fields}
    record.update(id=result_id, remote_dir=str(run), transport='local')
    if metadata['format'] == BLOCK_FORMAT:
        items = _block_items(metadata)
        if item_index is None:
            record.update(kind='evaluation', total=len(items),
                          description=str(metadata.get('description', ''))[:2000],
                          release_label=str(metadata.get('release_label', ''))[:120],
                          evaluated_at=str(metadata.get('evaluated_at', ''))[:100],
                          counts={status: sum(item['status'] == status for item in items) for status in sorted(OUTCOMES)},
                          output_count=sum(item['has_outputs'] for item in items))
            return record
        if not 0 <= item_index < len(items) or not items[item_index]['has_outputs']:
            raise ValueError('This recipe has no shared output files')
        item = items[item_index]
        run = directory(str(run / 'items' / str(item_index)))
        record.update(title=item['title'] or item['path'], recipe_path=item['path'],
                      state=item['status'], remote_dir=str(run), kind='recipe')
    elif item_index is not None:
        raise ValueError('This shared result is not an evaluation block')
    directory(str(run / 'output'))
    return record


def block_result(state, space_id, result_id):
    record = result_record(state, space_id, result_id)
    if record.get('kind') != 'evaluation':
        raise ValueError('Choose a shared evaluation block')
    _, metadata = _bundle(state, space_id, result_id)
    return {**record, 'items': _block_items(metadata)}


def output_record(state, space_id, result_id, item_index=None):
    record = result_record(state, space_id, result_id, item_index)
    if record.get('kind') == 'evaluation':
        raise ValueError('Choose a recipe within this shared evaluation block')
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


def _prepare_evaluation(state, run, transfer, update):
    """Refresh only the jobs linked to this saved evaluation, never other runs."""
    def inspect(item):
        result = {'path': str(item['path'])[:2048], 'title': '', 'status': item['status'],
                  'has_outputs': False, 'note': 'No job was submitted for this recipe.'}
        job = item['job']
        if job is None:
            if item['phase'] not in {'pending', 'ready', 'blocked'}:
                raise ValueError(f'{item["path"]}: resolve the missing or uncertain submission before sharing the block')
            return result, None
        job = remote.refresh_status(state, job['id'])
        if job.get('evaluation_id') != run['id']:
            raise ValueError('An evaluation job link changed. Reload the evaluation before sharing.')
        status = job.get('state')
        if status not in {'finished', 'failed', 'cancelled'}:
            raise ValueError(f'{item["path"]}: wait for all submitted jobs to finish before sharing the full block ({status or "unknown"})')
        result['status'] = ('cancelled' if status == 'cancelled' else 'failed' if status == 'failed'
                            or job.get('exit_status') not in (0, None) else 'passed' if job.get('exit_status') == 0 else 'unknown')
        result['title'] = str(job.get('title') or '')[:200]
        # A missing mount/run is an error. A finished job with no output directory
        # is retained in the report, explicitly marked as having no outputs.
        directory(job['remote_dir'])
        source = outputs.root_for(job)
        if not source.exists():
            result['note'] = 'The job produced no output directory.'
            return result, None
        directory(str(source))
        result['note'] = ''
        return result, job

    items, sources = [], []
    with ThreadPoolExecutor(max_workers=4) as pool:
        for index, (item, job) in enumerate(pool.map(inspect, run['items'])):
            items.append(item)
            if job is not None:
                sources.append((index, job))
            transfer['recipes_checked'] = index + 1
            update()
    metadata = {'format': BLOCK_FORMAT, 'title': str(run['block']['name'])[:120],
                'description': str(run['block'].get('description') or '')[:2000],
                'release_label': str(run['block'].get('release_label') or '')[:120],
                'evaluated_at': run['created_at'], 'source_evaluation_id': run['id'],
                'source_block_id': run['block_id'], 'state': 'snapshot', 'items': items}
    return metadata, sources


def _shared_directory(path, gid):
    path.mkdir(mode=0o700)
    os.chown(path, -1, gid)
    os.chmod(path, 0o2750)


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
        is_block = transfer.get('kind') == 'evaluation'
        if is_block:
            metadata, sources = _prepare_evaluation(state, record, transfer, update)
        else:
            metadata = {key: record.get(key) for key in ('title', 'recipe_path', 'state')}
            metadata.update(format=RESULT_FORMAT, source_run_id=record['id'])
            sources = [(0, record)]
        for _, job in sources:
            source = directory(str(outputs.root_for(job)))
            if root == source or root.is_relative_to(source):
                raise ValueError('The shared destination must be outside the source outputs')
        transfer['phase'] = 'copying'
        staging = root / f'.studio-transfer-{transfer["id"]}'
        staging.mkdir(mode=0o700)
        os.chown(staging, -1, gid)
        if is_block:
            _shared_directory(staging / 'items', gid)
            transfer['recipes_done'] = len(metadata['items']) - len(sources)
        for index, job in sources:
            target = staging
            if is_block:
                target = staging / 'items' / str(index)
                _shared_directory(target, gid)
                transfer['current_recipe'] = metadata['items'][index]['path']
            source = directory(str(outputs.root_for(job)))
            descriptor = os.open(source, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            before = progress['files']
            try:
                _copy_tree(descriptor, target / 'output', gid, progress)
            finally:
                os.close(descriptor)
            if is_block:
                metadata['items'][index].update(has_outputs=progress['files'] > before,
                                               note='' if progress['files'] > before else 'The job produced no output files.')
                transfer['recipes_done'] += 1
                update()
        if not is_block and not progress['files']:
            raise ValueError('This run has no output files to share')
        metadata.update(id=transfer['id'], published_at=now(), published_by=user)
        if len(json.dumps(metadata).encode()) > MAX_MANIFEST_BYTES:
            raise ValueError('Shared evaluation metadata exceeds the size limit')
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
    return _start_worker(state, record, space, user, 'recipe')


def start_evaluation_transfer(state, evaluation_id, space_id, user):
    space = get_space(state, space_id)
    publish_destination(space)
    record = evaluations.describe_run(state, evaluation_id)
    if not 1 <= len(record['items']) <= 1000:
        raise ValueError('Choose an evaluation with between 1 and 1000 recipes')
    if record['submission_active'] or any(item['phase'] == 'checking' for item in record['items']):
        raise ValueError('Wait for evaluation checking and submission to finish before sharing')
    return _start_worker(state, record, space, user, 'evaluation')


def _start_worker(state, record, space, user, kind):
    space_id = space['id']
    key = (str(state), kind + ':' + record['id'], space_id)
    with _LOCK:
        active = [item for item in _WORKERS.values() if item[0].is_alive()]
        if any(item[1] == key for item in active):
            raise ValueError('These results are already being transferred to that space')
        if len(active) >= 2:
            raise ValueError('Two transfers are running. Wait for one to finish.')
        identifier = uuid.uuid4().hex[:16]
        transfer = {'id': identifier, 'space_id': space_id, 'source_run_id': record['id'], 'kind': kind,
                    'status': 'copying', 'phase': 'checking' if kind == 'evaluation' else 'copying',
                    'created_at': now(), 'files': 0, 'bytes': 0}
        if kind == 'evaluation':
            transfer.update(title=str(record['block']['name'])[:120], recipes_total=len(record['items']),
                            recipes_done=0, recipes_checked=0)
        _write(state / 'shared-transfers' / f'{identifier}.json', transfer)
        worker = threading.Thread(target=_transfer, args=(state, dict(transfer), record, space, user), daemon=True)
        _WORKERS[identifier] = (worker, key)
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
