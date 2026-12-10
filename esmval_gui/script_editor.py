"""Save isolated diagnostic revisions and update their recipe task."""
from __future__ import annotations

import ast
import json
import shutil
import uuid
from pathlib import Path

from . import recipes, scripts_catalogue


def edit(source: str, diagnostic: str, name: str, code: str | None,
         parameters: dict, root: Path | None, copies_root: Path,
         *, referenced_paths: frozenset[str] = frozenset()) -> dict:
    path = ['diagnostics', diagnostic, 'scripts', name]
    settings = recipes.read_node(source, 'script', path)['settings']
    original_path = settings.get('script', '')
    if any(key in {'script', 'ancestors'} or not key.strip() or any(c in key for c in '\r\n\x00')
           for key in parameters):
        raise ValueError('Use script parameters only; edit script connections in Method & settings.')
    # Validate the serializable parameter tree before creating a file.
    json.dumps(parameters, allow_nan=False)
    script_path = original_path
    directory = None
    try:
        if code is not None:
            original = scripts_catalogue.read_source(root, original_path, copies_root,
                                                     referenced_paths=referenced_paths)
            if len(code.encode('utf-8')) > scripts_catalogue.MAX_SOURCE_BYTES or '\x00' in code:
                raise ValueError('Script must be UTF-8 text smaller than 500 KB.')
            if original['language'] == 'Python':
                try:
                    ast.parse(code)
                except SyntaxError as exc:
                    raise ValueError(f'Python syntax error on line {exc.lineno}: {exc.msg}') from exc
            if code != original['source']:
                copies_root.mkdir(parents=True, exist_ok=True, mode=0o700)
                directory = copies_root.resolve() / uuid.uuid4().hex
                directory.mkdir(mode=0o700)
                origin = Path(original['origin_path'])
                if origin.is_absolute() or '..' in origin.parts:
                    raise ValueError('Invalid original script path.')
                target_path = directory / origin
                target_path.parent.mkdir(parents=True, exist_ok=True)
                script_path = str(target_path)
                Path(script_path).write_text(code, encoding='utf-8')
                target_path.with_suffix(target_path.suffix + '.origin.json').write_text(json.dumps({'origin_path': original['origin_path']}))
        parser, recipe = recipes._editable(source)
        recipes._detach_anchored_containers(recipe, [*path, 'script'])
        target = recipes._value_at(recipe, path)
        for key in list(target):
            if key not in {'script', 'ancestors'} and key not in parameters:
                del target[key]
        for key, value in parameters.items():
            if key not in target or recipes.plain(target[key]) != value:
                target[key] = value
        target['script'] = script_path
        updated = recipes._dump_edit(parser, recipe, source)
        return {'yaml': updated, 'summary': recipes.summarize(updated, root),
                'script_path': script_path, 'created_copy': directory is not None}
    except Exception:
        if directory is not None:
            shutil.rmtree(directory)
        raise
