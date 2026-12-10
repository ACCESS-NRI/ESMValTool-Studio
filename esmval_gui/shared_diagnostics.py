"""Read diagnostic code attached to a published evaluation, without private job access."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import stat

from . import recipes, scripts_catalogue, shared_spaces


def _read(root: Path, relative: str, limit: int) -> bytes:
    """Keep all metadata-selected files inside the shared tree, without symlinks."""
    if not isinstance(relative, str) or not relative or '\0' in relative:
        raise ValueError('Invalid published source path')
    path = Path(relative)
    if path.is_absolute() or '..' in path.parts:
        raise ValueError('Published source paths must stay inside the shared copy')
    target = shared_spaces.directory(str(root))
    for part in path.parts:
        target /= part
        if target.is_symlink():
            raise ValueError('Published source paths cannot contain symbolic links')
    descriptor = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, 'rb') as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError('Choose a regular published source file')
        content = handle.read(limit + 1)
    if len(content) > limit:
        raise ValueError('Published source or metadata exceeds the size limit')
    return content


def _json(root, relative):
    return json.loads(_read(root, relative, shared_spaces.MAX_MANIFEST_BYTES))


def _checked(content, expected):
    if not isinstance(expected, str) or hashlib.sha256(content).hexdigest() != expected:
        raise ValueError('Published source checksum does not match its manifest')
    return content


def _context(state, space_id, result_id, index):
    run, metadata = shared_spaces._bundle(state, space_id, result_id)
    if metadata['format'] != shared_spaces.BLOCK_FORMAT:
        raise ValueError('Choose a recipe in a shared evaluation block')
    items = shared_spaces._block_items(metadata)
    if not 0 <= index < len(items):
        raise FileNotFoundError('Shared recipe not found')
    item = items[index]
    source_root = run / 'items' / str(index) / 'output' / 'diagnostic-source'
    try:
        mapping = _json(run, f'items/{index}/output/diagnostic-source/scripts.json')
    except FileNotFoundError:
        source_root = run.parent / 'diagnostic-sources'
        try:
            entries = _json(run.parent, 'diagnostic-sources/recipes.json')
        except FileNotFoundError:
            entries = []
        if not isinstance(entries, list) or len(entries) > 10000:
            raise ValueError('Invalid published diagnostic recipe list')
        matches = [entry for entry in entries if isinstance(entry, dict)
                   and entry.get('block_id') == result_id and entry.get('index') == index
                   and entry.get('recipe_path') == item['path']]
        if len(matches) > 1:
            raise ValueError('Ambiguous published diagnostic recipe mapping')
        mapping = matches[0] if matches else None
    if mapping is not None:
        if not isinstance(mapping, dict) or (mapping.get('block_id'), mapping.get('index'), mapping.get('recipe_path')) != (result_id, index, item['path']):
            raise ValueError('Published diagnostic mapping belongs to a different recipe')
        scripts = mapping.get('scripts')
        if not isinstance(scripts, list) or len(scripts) > 1000 or any(not isinstance(entry, dict) for entry in scripts):
            raise ValueError('Invalid published diagnostic script list')
        if any(not all(isinstance(entry.get(key), str) for key in
                       ('diagnostic', 'task', 'declared_script', 'source', 'sha256')) for entry in scripts):
            raise ValueError('Invalid published diagnostic script metadata')
        return item, source_root, scripts, True

    # Older shared copies may contain a recipe but no archived diagnostic code.
    return item, run, _recipe_scripts(run, item), False


def _recipe_scripts(run, item):
    """Read declared parameters only from the matching, intact published recipe."""
    try:
        block = _json(run, 'recipe-block.json')
    except FileNotFoundError as exc:
        raise FileNotFoundError('Diagnostic code was not included in this shared copy. Ask its publisher to include the recipe and diagnostic sources.') from exc
    if not isinstance(block, dict) or not isinstance(block.get('recipes'), list):
        raise ValueError('Invalid published recipe list')
    matches = [entry for entry in block['recipes'] if isinstance(entry, dict) and entry.get('path') == item['path']]
    if len(matches) != 1:
        raise FileNotFoundError('This shared copy has no unambiguous saved recipe for this item')
    entry = matches[0]
    content = _checked(_read(run, entry.get('source'), recipes.MAX_RECIPE_BYTES), entry.get('sha256'))
    recipe = recipes.parse_recipe(content.decode('utf-8'))
    scripts = []
    diagnostics = recipe.get('diagnostics') or {}
    if not isinstance(diagnostics, dict):
        raise ValueError('Invalid diagnostic definitions in the published recipe')
    for diagnostic, definition in diagnostics.items():
        if not isinstance(definition, dict):
            continue
        definitions = definition.get('scripts') or {}
        if not isinstance(definitions, dict):
            raise ValueError('Invalid script definitions in the published recipe')
        for name, settings in definitions.items():
            if isinstance(settings, dict) and isinstance(settings.get('script'), str):
                scripts.append({'diagnostic': diagnostic, 'task': name, 'declared_script': settings['script'],
                                'parameters': recipes.plain({key: value for key, value in settings.items()
                                                            if key not in {'script', 'ancestors'}})})
    return scripts


def listing(state, space_id, result_id, index):
    item, _, scripts, archived = _context(state, space_id, result_id, index)
    declared = scripts
    if archived:
        run, _ = shared_spaces._bundle(state, space_id, result_id)
        try:
            declared = _recipe_scripts(run, item)
        except FileNotFoundError:
            declared = []  # Code copies can be shared without recipe parameters.
    parameters = {(entry['diagnostic'], entry['task'], entry['declared_script']): entry.get('parameters')
                  for entry in declared}
    return {'recipe_path': item['path'],
            'note': 'Published diagnostic sources.' if archived else 'Saved recipe; diagnostic source was not archived. Available code is from the current installation.',
            'scripts': [{'id': number, 'diagnostic': str(entry.get('diagnostic') or ''),
                         'name': str(entry.get('task') or ''), 'path': str(entry.get('declared_script') or entry.get('source') or ''),
                         'archived': archived,
                         'parameters': parameters.get((entry.get('diagnostic'), entry.get('task'), entry.get('declared_script')))}
                        for number, entry in enumerate(scripts)]}


def source(state, space_id, result_id, index, script_index, library_root):
    _, source_root, scripts, archived = _context(state, space_id, result_id, index)
    if not 0 <= script_index < len(scripts):
        raise FileNotFoundError('Diagnostic script not found in this recipe')
    entry = scripts[script_index]
    if not archived:
        path = entry['declared_script']
        # A publisher cannot authorize reading arbitrary files in a reader's account.
        if Path(path).is_absolute() or '..' in Path(path).parts:
            raise FileNotFoundError('This custom diagnostic was not included in the shared copy. Ask its publisher to share the source.')
        result = scripts_catalogue.read_source(library_root, path)
        return {**result, 'provenance': 'Current installed diagnostic; its execution-time version was not archived.'}
    path = entry.get('source')
    content = _checked(_read(source_root, path, scripts_catalogue.MAX_SOURCE_BYTES), entry.get('sha256'))
    result = scripts_catalogue.source_content(content, path)
    return {**result, 'archived': True, 'sha256': entry['sha256'],
            'provenance': 'Published source copy · checksum verified against the published manifest. This alone does not verify the version executed by the run.'}
