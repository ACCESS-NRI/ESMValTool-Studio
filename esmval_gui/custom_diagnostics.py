"""Guide Python diagnostics into recipes without importing or executing their code."""
from __future__ import annotations

import ast
import json
import re
import shutil
import uuid
from pathlib import Path

from ruamel.yaml.comments import CommentedMap

from . import recipes, scripts_catalogue


GUIDE_URL = 'https://docs.esmvaltool.org/en/latest/community/diagnostic.html'
TEMPLATE = '''"""Custom diagnostic: replace calculate() with your scientific analysis.

Inputs are preprocessed Iris cubes. Recipe parameters are available in cfg.
This scaffold is incomplete until calculate() is implemented.
"""
import iris

from esmvaltool.diag_scripts.shared import run_diagnostic, save_data


def calculate(cube, cfg):
    """Return an Iris cube containing your result.

    Move your calculation here, preserving units and coordinates.
    Read a recipe parameter with cfg.get("parameter_name", default_value).
    For multi-input calculations, adapt main() to group the input metadata.
    """
    raise NotImplementedError("Replace calculate() with your analysis")


def main(cfg):
    """Load connected inputs and save each result with its provenance."""
    for index, metadata in enumerate(cfg["input_data"].values()):
        filename = metadata["filename"]
        cube = iris.load_cube(filename)
        result = calculate(cube, cfg)
        provenance = {
            "caption": "Describe the calculation and its scientific meaning.",
            "ancestors": [filename],
        }
        # save_data writes to cfg["work_dir"] and records provenance.
        save_data(f"custom_result_{index}", provenance, cfg, result)
        # For a Matplotlib figure, import save_figure from the same module:
        # save_figure(f"custom_plot_{index}", provenance, cfg, figure=figure)


if __name__ == "__main__":
    with run_diagnostic() as cfg:
        main(cfg)
'''


def _name(value: str, label: str) -> str:
    if len(value) > 120 or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]*', value):
        raise ValueError(f'{label} must start with a letter and contain only letters, numbers, underscores or hyphens.')
    return value


def inspect_code(source: str) -> list[dict]:
    """Report syntax errors and advisory interface signals, never compatibility."""
    def check(level, label, detail):
        return {'level': level, 'label': label, 'detail': detail}

    if not source.strip() or '\x00' in source or len(source.encode('utf-8')) > scripts_catalogue.MAX_SOURCE_BYTES:
        return [check('error', 'Python source', 'Provide non-empty UTF-8 Python code smaller than 500 KB, without NUL characters.')]
    try:
        tree = ast.parse(source)
        compile(tree, '<custom diagnostic>', 'exec')
    except (SyntaxError, ValueError, RecursionError) as exc:
        return [check('error', 'Python syntax', f'Line {getattr(exc, "lineno", "?")}: {getattr(exc, "msg", str(exc))}')]
    checks = [check('ok', 'Python syntax', 'The code compiles. It has not been imported or executed.')]
    aliases = {}
    imports = set()
    relative = False
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            relative |= bool(node.level)
            if node.module:
                imports.add(node.module.split('.')[0])
            for item in node.names:
                aliases[item.asname or item.name] = f'{node.module}.{item.name}'
        elif isinstance(node, ast.Import):
            for item in node.names:
                imports.add(item.name.split('.')[0])
                aliases[item.asname or item.name.split('.')[0]] = item.name if item.asname else item.name.split('.')[0]

    def qualified(node):
        if isinstance(node, ast.Name):
            return aliases.get(node.id, node.id)
        if isinstance(node, ast.Attribute):
            return f'{qualified(node.value)}.{node.attr}'
        return ''

    calls = {qualified(node.func) for node in ast.walk(tree) if isinstance(node, ast.Call)}
    shared = 'esmvaltool.diag_scripts.shared.'
    strings = {node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str)}
    signals = [
        (shared + 'run_diagnostic' in calls and '__main__' in strings,
         'Configuration entry point', 'Call main(cfg) inside with run_diagnostic() under the __main__ guard.'),
        ('input_data' in strings, 'Preprocessed inputs', 'Use cfg["input_data"] metadata and its filename entries instead of hard-coded input paths.'),
        (any(shared + name in calls for name in ('save_data', 'save_figure', 'get_diagnostic_filename', 'get_plot_filename'))
         or bool({'work_dir', 'plot_dir'} & strings),
         'Output locations', 'Save data in cfg["work_dir"] and figures in cfg["plot_dir"], or use save_data / save_figure.'),
        (any(shared + name in calls for name in ('save_data', 'save_figure', 'ProvenanceLogger')),
         'Output provenance', 'Record a caption and the actual ancestor filenames for every output; save_data / save_figure accept a provenance record.'),
    ]
    for detected, label, advice in signals:
        checks.append(check('ok' if detected else 'warning', label,
                            ('Found a related code pattern. ' if detected else 'No standard pattern detected. ') + advice))
    placeholders = any(isinstance(node, ast.Raise) and
                       (qualified(node.exc.func) if isinstance(node.exc, ast.Call) else qualified(node.exc)) == 'NotImplementedError'
                       for node in ast.walk(tree))
    if placeholders:
        checks.append(check('error', 'Unfinished calculation', 'Replace the NotImplementedError placeholder with your calculation before adding this diagnostic.'))
    if relative:
        checks.append(check('warning', 'Supporting modules', 'Relative imports need adaptation: the script is saved as a standalone file. Supporting files are not uploaded.'))
    checks.append(check('info', 'Runtime dependencies', 'Ensure these imports and any supporting files are available on the execution host: ' + (', '.join(sorted(imports)) or '(no imports detected)') + '. Packages have not been checked.'))
    return checks


def prepare(source: str, diagnostic: str, script_name: str, description: str,
            code: str, parameters: dict, ancestors: list[str], input_mode: str,
            variable: dict | None, script_path: str) -> tuple[str, list[dict]]:
    _name(diagnostic, 'Diagnostic name')
    _name(script_name, 'Script name')
    if not description.strip() or len(description) > 4000 or '\x00' in description:
        raise ValueError('Describe what your diagnostic calculates (up to 4000 characters).')
    reserved = {'script', 'ancestors', 'input_data', 'run_dir', 'work_dir', 'plot_dir'}
    if any(not isinstance(key, str) or not key.strip() or key != key.strip()
           or key in reserved or any(c in key for c in '\r\n\x00') for key in parameters):
        raise ValueError('Parameter names must be non-empty; script, ancestors, input_data and run/work/plot_dir are managed by ESMValTool.')
    try:
        json.dumps(parameters, allow_nan=False)
    except (TypeError, ValueError, RecursionError) as exc:
        raise ValueError('Parameters must contain finite JSON values.') from exc
    parser, recipe = recipes._editable(source)
    if recipe.get('diagnostics') is None:
        recipe['diagnostics'] = CommentedMap()
    if not isinstance(recipe['diagnostics'], dict):
        raise ValueError('Recipe diagnostics must be a mapping.')
    if diagnostic in recipe['diagnostics']:
        raise ValueError('This diagnostic name is already in use. Choose a new name.')
    before = recipes.summarize(source)['model']
    if any(issue['severity'] == 'error' for issue in before['issues']):
        raise ValueError('Resolve the recipe structure errors before adding a custom diagnostic.')
    checks = inspect_code(code)
    groups = {group['id']: group for group in before['groups']}
    variables = CommentedMap()
    if input_mode == 'existing':
        if not ancestors:
            raise ValueError('Select at least one input, define a new variable, or explicitly choose no data inputs.')
        if variable is not None or len(set(ancestors)) != len(ancestors) or any(item not in groups for item in ancestors):
            raise ValueError('Choose distinct existing variable inputs from this recipe.')
        for item in ancestors:
            if not groups[item]['inputs']:
                checks.append({'level': 'warning', 'label': 'Input datasets', 'detail': f'{item} has no datasets. Add datasets before running.'})
    elif input_mode == 'new':
        if ancestors or variable is None:
            raise ValueError('Provide a new variable without existing input selections.')
        name = _name(variable['name'], 'Variable group')
        short_name = _name(variable['short_name'], 'Climate variable')
        mip = _name(variable['mip'], 'MIP table')
        profile = variable['preprocessor']
        if profile not in {item['id'] for item in before['profiles']}:
            raise ValueError('Choose an existing preprocessing profile.')
        if name == script_name:
            raise ValueError('The variable group and script need different names.')
        settings = CommentedMap({'short_name': short_name, 'mip': mip})
        if profile != 'default':
            settings['preprocessor'] = profile
        variables[name] = settings
        ancestors = [f'{diagnostic}/{name}']
        if not recipe.get('datasets'):
            checks.append({'level': 'warning', 'label': 'Input datasets', 'detail': 'The new variable inherits recipe-wide datasets, but none are defined. Add datasets before running.'})
    elif input_mode == 'none':
        if ancestors or variable is not None:
            raise ValueError('No-input diagnostics must have no selected inputs or new variable.')
        ancestors = []
        checks.append({'level': 'warning', 'label': 'No data inputs', 'detail': 'The script has an explicit empty ancestor list. Ensure its calculation works without preprocessed input data.'})
    else:
        raise ValueError('Choose an input mode.')
    # Adding to an anchored diagnostics mapping must not mutate its aliases.
    recipes._detach_anchored_containers(recipe, ['diagnostics', diagnostic])
    recipe['diagnostics'][diagnostic] = CommentedMap({
        'description': description.strip(), 'variables': variables,
        'scripts': CommentedMap({script_name: CommentedMap({'script': script_path, 'ancestors': ancestors, **parameters})}),
    })
    updated = recipes._dump_edit(parser, recipe, source)
    after = recipes.summarize(updated)['model']
    errors = [item['message'] for item in after['issues'] if item['severity'] == 'error']
    if errors:
        raise ValueError('Adding this diagnostic would introduce a structure error: ' + '; '.join(errors))
    connected = next(item['ancestors'] for item in after['scripts'] if item['id'] == f'{diagnostic}/{script_name}')
    if set(connected) != set(ancestors):
        raise ValueError('An input name contains wildcard characters that change its connections. Rename that input before using the wizard.')
    old_inputs = {script['id']: script['ancestors'] for script in before['scripts']}
    if any(script['id'] in old_inputs and script['ancestors'] != old_inputs[script['id']] for script in after['scripts']):
        checks.append({'level': 'warning', 'label': 'Existing wildcard connections', 'detail': 'An existing script wildcard also matches the new diagnostic. Review its input connections before running.'})
    return updated, checks


def review(**values) -> dict:
    path = f'custom_diagnostics/{values["diagnostic"]}/{values["script_name"]}.py'
    updated, checks = prepare(**values, script_path=path)
    return {'yaml': updated, 'checks': checks,
            'can_create': not any(item['level'] == 'error' for item in checks)}


def create(*, root: Path | None, copies_root: Path, **values) -> dict:
    # Validate everything before allocating a revision. Recheck on create even
    # if a browser has already called review.
    reviewed = review(**values)
    if not reviewed['can_create']:
        raise ValueError('; '.join(item['detail'] for item in reviewed['checks'] if item['level'] == 'error'))
    origin = f'custom_diagnostics/{values["diagnostic"]}/{values["script_name"]}.py'
    copies_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory = copies_root.resolve() / uuid.uuid4().hex
    directory.mkdir(mode=0o700)
    try:
        path = directory / origin
        path.parent.mkdir(parents=True)
        path.write_text(values['code'], encoding='utf-8')
        path.with_suffix('.py.origin.json').write_text(json.dumps({'origin_path': origin}), encoding='utf-8')
        updated, checks = prepare(**values, script_path=str(path))
        return {'yaml': updated, 'summary': recipes.summarize(updated, root),
                'script_path': str(path), 'checks': checks, 'created_copy': True}
    except Exception:
        shutil.rmtree(directory)
        raise
