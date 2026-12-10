"""Saved evaluation blocks and durable, reviewed batches of recipe snapshots."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import threading
from typing import Literal
import uuid

from pydantic import BaseModel, Field, field_validator, model_validator
import yaml

from . import recipes, remote

_LOCK = threading.RLock()
_OPERATIONS: dict[tuple[str, int], threading.Lock] = {}
_WORKERS: dict[str, threading.Thread] = {}


def now():
    return datetime.now(timezone.utc).isoformat()


def dataset_facets(source: str) -> dict | None:
    if not source.strip():
        return None
    try:
        value = yaml.safe_load(source)
    except yaml.YAMLError as exc:
        raise ValueError(f"Invalid dataset YAML: {exc}") from exc
    if not isinstance(value, dict) or not 1 <= len(value) <= 40:
        raise ValueError("Enter one dataset as a YAML mapping of facets")
    for key, item in value.items():
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", key):
            raise ValueError("Dataset facet names must be simple identifiers")
        values = item if isinstance(item, list) else [item]
        if not 1 <= len(values) <= 100 or any(
            not isinstance(v, (str, int, float, bool)) or len(str(v)) > 1024
            or (isinstance(v, float) and not math.isfinite(v)) for v in values
        ):
            raise ValueError("Dataset facets must be scalar values or short lists of scalars")
    for key in ('dataset', 'project'):
        if not isinstance(value.get(key), str) or not value[key].strip():
            raise ValueError(f"The added dataset needs a {key} facet")
    return value


class BlockInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default='', max_length=2000)
    recipe_paths: list[str] = Field(max_length=1000)
    dataset_yaml: str = Field(default='', max_length=10000)
    recipe_sources: dict[str, str] = Field(default_factory=dict, max_length=1000)
    recipe_settings: dict[str, remote.RemoteSettings] = Field(default_factory=dict, max_length=1000)
    output_dir: str = Field(min_length=1, max_length=1000)
    visibility: Literal['private', 'shared'] = 'private'
    shared_group: str = Field(default='', max_length=64)
    release_label: str = Field(default='', max_length=120)

    @field_validator('name')
    @classmethod
    def name_not_blank(cls, value):
        if not value.strip():
            raise ValueError('Name is required')
        return value.strip()

    @field_validator('recipe_paths')
    @classmethod
    def paths_valid(cls, values):
        for value in values:
            path = PurePosixPath(value)
            if (not value or len(value) > 2048 or path.is_absolute() or '..' in path.parts
                    or path.suffix not in ('.yml', '.yaml') or '\\' in value):
                raise ValueError('Choose relative library recipe paths')
        return list(dict.fromkeys(values))

    @field_validator('dataset_yaml')
    @classmethod
    def dataset_valid(cls, value):
        dataset_facets(value)
        return value

    @field_validator('output_dir')
    @classmethod
    def path_valid(cls, value):
        value = remote.RemoteSettings.validate_path(value.strip())
        if not value:
            raise ValueError('Choose an output destination directory')
        return value

    @model_validator(mode='after')
    def sharing_valid(self):
        if (set(self.recipe_sources) | set(self.recipe_settings)) - set(self.recipe_paths):
            raise ValueError('Saved recipes and settings must belong to this block')
        if any(not source.strip() or len(source.encode()) > recipes.MAX_RECIPE_BYTES for source in self.recipe_sources.values()):
            raise ValueError('Saved recipe is empty or exceeds the recipe size limit')
        if sum(len(source.encode()) for source in self.recipe_sources.values()) > 16 * 1024 * 1024:
            raise ValueError('Saved block recipes exceed 16 MiB')
        if self.visibility == 'shared' and not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}', self.shared_group):
            raise ValueError('Choose the Unix group that will read shared outputs')
        if self.visibility == 'private':
            self.shared_group = ''
        return self


def _identifier(value: str):
    if not re.fullmatch(r'[a-f0-9]{12}', value):
        raise FileNotFoundError('Evaluation not found')
    return value


def _root(state: Path):
    root = state / 'evaluations'
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    root.mkdir(mode=0o700, exist_ok=True)
    for name in ('blocks', 'runs'):
        (root / name).mkdir(mode=0o700, exist_ok=True)
    return root


def _write(path: Path, value: dict):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        with temporary.open('x', encoding='utf-8') as handle:
            os.chmod(temporary, 0o600)
            json.dump(value, handle, indent=2)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def _read(path: Path):
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(data, dict):
            raise ValueError('Invalid evaluation record')
        if data.get('removed_at'):
            raise FileNotFoundError('Evaluation not found')
        return data
    except FileNotFoundError as exc:
        raise FileNotFoundError('Evaluation not found') from exc


def block_path(state: Path, block_id: str):
    return _root(state) / 'blocks' / (_identifier(block_id) + '.json')


def save_block(state: Path, spec: BlockInput, block_id: str | None = None):
    with _LOCK:
        previous = _read(block_path(state, block_id)) if block_id else {}
        if previous.get('source_kind') == 'existing_runs':
            raise ValueError('This block tracks existing jobs; its submitted recipe snapshots are read-only')
        # Older open tabs must not erase saved sources/settings they do not know about.
        retained = {key: {path: value for path, value in previous.get(key, {}).items() if path in spec.recipe_paths}
                    for key in ('recipe_sources', 'recipe_settings') if key not in spec.model_fields_set}
        if retained:
            spec = BlockInput(**{**spec.model_dump(), **retained})
        block_id = block_id or uuid.uuid4().hex[:12]
        value = {**spec.model_dump(), 'id': block_id, 'created_at': previous.get('created_at', now()), 'updated_at': now()}
        _write(block_path(state, block_id), value)
        return value


def list_blocks(state: Path):
    result = []
    for path in (_root(state) / 'blocks').glob('*.json'):
        try:
            result.append(_read(path))
        except (ValueError, OSError):
            continue
    return sorted(result, key=lambda block: block['name'].casefold())


def run_path(state: Path, run_id: str):
    return _root(state) / 'runs' / _identifier(run_id) / 'run.json'


def _source_path(state: Path, run_id: str, index: int):
    record = _read(run_path(state, run_id))
    _run_item(record, index)
    return run_path(state, run_id).parent / f'{index}.yml'


def _run_item(record: dict, index: int):
    if index < 0 or index >= len(record['items']) or record['items'][index].get('removed_at'):
        raise FileNotFoundError('Evaluation recipe not found')
    return record['items'][index]


def _ensure_removable(state: Path, run_id: str):
    path = run_path(state, run_id)
    worker = _WORKERS.get(str(path))
    checking = any(Path(source).parent == path.parent and operation.locked()
                   for (source, _), operation in _OPERATIONS.items())
    if (worker and worker.is_alive()) or checking:
        raise ValueError('Wait for preflight checks and submissions to finish before removing this evaluation')


def remove_run(state: Path, run_id: str):
    with _LOCK:
        path = run_path(state, run_id)
        record = _read(path)
        _ensure_removable(state, run_id)
        # Keep snapshots and stable identifiers; removal never touches PBS or outputs.
        record.update(removed_at=now(), stop_requested=True)
        _write(path, record)
    return {'id': run_id}


def remove_block(state: Path, block_id: str):
    with _LOCK:
        path = block_path(state, block_id)
        block = _read(path)
        runs = list_runs(state, block_id)
        for run in runs:
            _ensure_removable(state, run['id'])
        for run in runs:
            remove_run(state, run['id'])
        block['removed_at'] = now()
        _write(path, block)
    return {'id': block_id}


def remove_block_recipe(state: Path, block_id: str, recipe_path: str):
    with _LOCK:
        path = block_path(state, block_id)
        block = _read(path)
        if recipe_path not in block['recipe_paths']:
            raise FileNotFoundError('Evaluation recipe not found')
        block['recipe_paths'] = [item for item in block['recipe_paths'] if item != recipe_path]
        for key in ('recipe_sources', 'recipe_settings'):
            block.get(key, {}).pop(recipe_path, None)
        block['updated_at'] = now()
        _write(path, block)
        return block


def remove_run_item(state: Path, run_id: str, index: int):
    with _LOCK:
        path = run_path(state, run_id)
        record = _read(path)
        item = _run_item(record, index)
        _ensure_removable(state, run_id)
        item['removed_at'] = record['updated_at'] = now()
        _write(path, record)
        return describe_run(state, run_id)


def read_source(state: Path, run_id: str, index: int):
    path = _source_path(state, run_id, index)
    source = path.read_text(encoding='utf-8')
    item = _read(run_path(state, run_id))['items'][index]
    if hashlib.sha256(source.encode()).hexdigest() != item['prepared_sha256']:
        raise ValueError('The saved recipe snapshot has changed; create a new evaluation run')
    return source


def referenced_scripts(state: Path, run_id: str, index: int) -> frozenset[str]:
    """Script references from an intact saved recipe, never from a browser draft."""
    recipe = recipes.parse_recipe(read_source(state, run_id, index))
    diagnostics = recipe.get('diagnostics')
    paths = set()
    if isinstance(diagnostics, dict):
        for diagnostic in diagnostics.values():
            scripts = diagnostic.get('scripts') if isinstance(diagnostic, dict) else None
            if isinstance(scripts, dict):
                for script in scripts.values():
                    path = script.get('script') if isinstance(script, dict) else None
                    if isinstance(path, str):
                        paths.add(path)
    return frozenset(paths)


def prepared_recipe(root: Path | None, path: str, dataset_yaml: str, source: str | None = None):
    if source is None and root is None:
        raise ValueError('Recipe library is unavailable')
    original = source if source is not None else recipes.read_library_recipe(root, path)
    if not original.strip() or len(original.encode()) > recipes.MAX_RECIPE_BYTES:
        raise ValueError('Saved recipe is empty or exceeds the recipe size limit')
    dataset = dataset_facets(dataset_yaml)
    if dataset is None:
        return original, original
    parser, recipe = recipes._editable(original)
    existing = recipe.setdefault('datasets', [])
    if not isinstance(existing, list):
        raise ValueError('Recipe datasets must be a list before a dataset can be added')
    if dataset not in existing:
        existing.append(dataset)
    return original, recipes._dump_edit(parser, recipe, original)


def create_run(state: Path, block_id: str, base: remote.RemoteSettings,
               overrides: dict[str, remote.RemoteSettings] | None = None):
    with _LOCK:
        return _create_run(state, block_id, base, overrides)


def _create_run(state: Path, block_id: str, base: remote.RemoteSettings,
                overrides: dict[str, remote.RemoteSettings] | None = None):
    block = _read(block_path(state, block_id))
    if block.get('source_kind') == 'existing_runs':
        raise ValueError('This block tracks existing jobs. Create a recipe block to submit new jobs')
    spec = BlockInput(**block)
    if not spec.recipe_paths:
        raise ValueError('Select at least one recipe before starting a run')
    root = recipes.available_recipe_root()
    if root is None and set(spec.recipe_paths) - set(spec.recipe_sources):
        raise ValueError('Recipe library is unavailable')
    overrides = overrides or {}
    if set(overrides) - set(spec.recipe_paths):
        raise ValueError('Resource settings include a recipe outside this block')
    run_id = uuid.uuid4().hex[:12]
    target = run_path(state, run_id)
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=False)
    items = []
    for index, path in enumerate(spec.recipe_paths):
        settings = (overrides.get(path) or spec.recipe_settings.get(path) or base).model_copy(update={
            'work_dir': spec.output_dir, 'output_visibility': spec.visibility, 'output_group': spec.shared_group})
        remote.validate_resources(settings)
        item = {'index': index, 'path': path, 'phase': 'pending', 'settings': settings.model_dump(),
                'run_id': uuid.uuid4().hex[:12], 'checks': [], 'error': ''}
        try:
            original, prepared = prepared_recipe(root, path, spec.dataset_yaml, spec.recipe_sources.get(path))
            item.update(source_sha256=hashlib.sha256(original.encode()).hexdigest(),
                        prepared_sha256=hashlib.sha256(prepared.encode()).hexdigest())
            source_path = target.parent / f'{index}.yml'
            source_path.write_text(prepared, encoding='utf-8')
            source_path.chmod(0o600)
        except (ValueError, OSError) as exc:
            item.update(phase='blocked', error=str(exc))
        items.append(item)
    record = {'id': run_id, 'block_id': block_id, 'block': block, 'created_at': now(),
              'library_root': str(root), 'items': items, 'submission_active': False, 'stop_requested': False}
    _write(target, record)
    return describe_run(state, run_id)


def _update_item(state: Path, run_id: str, index: int, **changes):
    with _LOCK:
        path = run_path(state, run_id)
        record = _read(path)
        _run_item(record, index).update(changes)
        record['updated_at'] = now()
        _write(path, record)
        return record


def check_item(state: Path, run_id: str, index: int, check):
    if _read(run_path(state, run_id))['block'].get('source_kind') == 'existing_runs':
        raise ValueError('Existing jobs retain their original checks and recipe snapshots')
    path = _source_path(state, run_id, index)
    with _LOCK:
        operation = _OPERATIONS.setdefault((str(path), index), threading.Lock())
    with operation:
        with _LOCK:
            record = _read(run_path(state, run_id))
            item = _run_item(record, index)
            worker = _WORKERS.get(str(run_path(state, run_id)))
            if (worker and worker.is_alive()) or item['phase'] in ('submitting', 'submitted', 'submission_unknown'):
                raise ValueError('A queued recipe cannot be checked or submitted again in this run')
            if not path.is_file():
                return describe_item(state, run_id, index)
            _update_item(state, run_id, index, phase='checking', error='')
        try:
            result = check(read_source(state, run_id, index), remote.RemoteSettings(**item['settings']))
            _update_item(state, run_id, index, phase='ready' if result['ready'] else 'blocked',
                         checks=result['checks'], settings=result.get('settings', item['settings']), checked_at=now())
        except (ValueError, RuntimeError, OSError) as exc:
            _update_item(state, run_id, index, phase='blocked', error=str(exc), checked_at=now())
    return describe_item(state, run_id, index)


def item_status(item: dict, job: dict | None):
    if job:
        snapshot = job.get('last_status', {})
        status = snapshot.get('state', 'unchecked')
        if job.get('cancelled') or status == 'cancelled':
            return 'cancelled'
        if status == 'finished' and snapshot.get('exit_status') == 0:
            return 'passed'
        if status == 'failed' or (status == 'finished' and snapshot.get('exit_status') not in (None, 0)):
            return 'failed'
        if status in ('queued', 'running', 'held', 'waiting', 'exiting', 'moving', 'suspended'):
            return 'active'
        return 'unknown'
    return {'pending': 'not_run', 'checking': 'checking', 'ready': 'ready', 'blocked': 'blocked',
            'submitting': 'submission_unknown', 'submission_unknown': 'submission_unknown'}.get(item['phase'], 'unknown')


def describe_run(state: Path, run_id: str):
    record = _read(run_path(state, run_id))
    record['items'] = [item for item in record['items'] if not item.get('removed_at')]
    counts = {key: 0 for key in ('passed', 'failed', 'blocked', 'active', 'ready', 'not_run', 'checking', 'unknown', 'submission_unknown', 'cancelled')}
    for item in record['items']:
        job = None
        try:
            candidate = remote.read_job(state, item['run_id'])
            if isinstance(candidate, dict) and candidate.get('evaluation_id') == run_id:
                job = candidate
        except (ValueError, OSError):
            pass
        item['job'] = job
        item['status'] = item_status(item, job)
        counts[item['status']] += 1
    worker = _WORKERS.get(str(run_path(state, run_id)))
    record['submission_active'] = bool(worker and worker.is_alive())
    record['counts'] = counts
    record['total'] = len(record['items'])
    return record


def describe_item(state: Path, run_id: str, index: int):
    for item in describe_run(state, run_id)['items']:
        if item['index'] == index:
            return item
    raise FileNotFoundError('Evaluation recipe not found')


def list_runs(state: Path, block_id: str):
    _identifier(block_id)
    runs = []
    for path in (_root(state) / 'runs').glob('*/run.json'):
        try:
            record = _read(path)
            if record['block_id'] == block_id:
                runs.append({'id': record['id'], 'created_at': record['created_at'],
                             'name': record['block']['name'], 'release_label': record['block']['release_label']})
        except (KeyError, ValueError, OSError):
            continue
    return sorted(runs, key=lambda run: run['created_at'], reverse=True)


def recipe_history(state: Path, block_id: str, recipe_path: str):
    _read(block_path(state, block_id))
    history = []
    for run in list_runs(state, block_id):
        record = _read(run_path(state, run['id']))
        for item in record['items']:
            if item.get('removed_at') or item['path'] != recipe_path:
                continue
            job = None
            try:
                candidate = remote.read_job(state, item['run_id'])
                if isinstance(candidate, dict) and candidate.get('evaluation_id') == run['id']:
                    job = candidate
            except (ValueError, OSError):
                pass
            history.append({**run, 'index': item['index'], 'status': item_status(item, job),
                            'prepared_sha256': item.get('prepared_sha256'), 'job': job})
    return history


def _submit_ready(state: Path, run_id: str):
    try:
        total = len(_read(run_path(state, run_id))['items'])
        for index in range(total):
            with _LOCK:
                record = _read(run_path(state, run_id))
                item = record['items'][index]
                if record['stop_requested']:
                    break
                if item.get('removed_at') or item['phase'] != 'ready':
                    continue
                # Persist the claim before qsub: interrupted or ambiguous submissions
                # are never retried, even after the ARE process restarts.
                _update_item(state, run_id, index, phase='submitting')
            try:
                source = read_source(state, run_id, index)
                job = remote.submit(remote.RemoteSettings(**item['settings']), source, state,
                                    title=item['path'], recipe_path=item['path'], run_id=item['run_id'],
                                    evaluation_id=run_id, evaluation_block_id=record['block_id'])
                _update_item(state, run_id, index, phase='submitted', job_id=job['id'])
            except remote.SubmissionBlocked as exc:
                _update_item(state, run_id, index, phase='blocked', error=str(exc))
            except Exception as exc:
                _update_item(state, run_id, index, phase='submission_unknown', error=str(exc))
                # A timeout may have reached PBS. Stop the queue and require review.
                break
    finally:
        with _LOCK:
            path = run_path(state, run_id)
            record = _read(path)
            record['submission_active'] = False
            _write(path, record)


def queue_run(state: Path, run_id: str):
    with _LOCK:
        path = run_path(state, run_id)
        worker = _WORKERS.get(str(path))
        if worker and worker.is_alive():
            return describe_run(state, run_id)
        record = _read(path)
        if record['block'].get('source_kind') == 'existing_runs':
            raise ValueError('This block tracks existing jobs; no new jobs can be queued')
        items = [item for item in record['items'] if not item.get('removed_at')]
        if any(item['phase'] in ('pending', 'checking') for item in items):
            raise ValueError('Check every recipe before queueing the ready recipes')
        if not any(item['phase'] == 'ready' for item in items):
            raise ValueError('No checked recipes are ready to submit')
        record.update(submission_active=True, stop_requested=False)
        _write(path, record)
        worker = threading.Thread(target=_submit_ready, args=(state, run_id), daemon=True)
        _WORKERS[str(path)] = worker
        worker.start()
    return describe_run(state, run_id)


def stop_queue(state: Path, run_id: str):
    with _LOCK:
        path = run_path(state, run_id)
        record = _read(path)
        record['stop_requested'] = True
        _write(path, record)
    return describe_run(state, run_id)


def refresh_run(state: Path, run_id: str, indices: list[int]):
    record = describe_run(state, run_id)
    items = {item['index']: item for item in record['items']}
    if any(index not in items for index in indices):
        raise ValueError('Invalid recipe index')
    def refresh(index):
        item = items[index]
        if item['job']:
            try:
                remote.refresh_status(state, item['run_id'])
            except (ValueError, RuntimeError, OSError) as exc:
                _update_item(state, run_id, index, error=f'Could not refresh PBS status: {exc}')
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(refresh, set(indices)))
    return describe_run(state, run_id)
