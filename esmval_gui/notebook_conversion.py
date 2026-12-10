"""Conservative conversion of diagnostic imports to embedded notebook helpers."""

from __future__ import annotations

import ast
import re
from pathlib import Path


BASE_HELPERS = {
    'select_metadata', 'group_metadata', 'sorted_metadata', 'sorted_group_metadata',
    'extract_variables', 'variables_available', 'get_plot_filename',
    'get_diagnostic_filename', 'save_data', 'save_figure', 'ProvenanceLogger',
}
HELPER_MODULES = {
    'esmvaltool.diag_scripts.shared': BASE_HELPERS,
    'esmvaltool.diag_scripts.shared._base': BASE_HELPERS,
    'esmvaltool.diag_scripts.shared.plot': {'quickplot'},
    'esmvaltool.diag_scripts.shared.plot._plot': {'quickplot'},
}
EXTERNAL_EXECUTION = {
    'system', 'popen', 'Popen', 'import_module', 'run_module', 'run_path',
    'get_ipython', 'execv', 'execve', 'execl', 'execle', 'execlp', 'execlpe', 'execvp', 'execvpe',
    'spawnl', 'spawnle', 'spawnlp', 'spawnlpe', 'spawnv', 'spawnve', 'spawnvp', 'spawnvpe',
    'posix_spawn', 'posix_spawnp',
    'create_subprocess_exec', 'create_subprocess_shell',
}


def helper_source(used_source: str | None = None) -> str:
    """Include only definitions/imports reached by this diagnostic's code."""
    source = Path(__file__).with_name('notebook_helpers.py').read_text(encoding='utf-8')
    if used_source is None:
        return source
    tree = ast.parse(source)
    definitions = {}
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
            definitions[node.name] = node
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                definitions[alias.asname or alias.name.split('.')[0]] = node
    needed = {node.id for node in ast.walk(ast.parse(used_source)) if isinstance(node, ast.Name)} & definitions.keys()
    pending = list(needed)
    while pending:
        node = definitions[pending.pop()]
        dependencies = {item.id for item in ast.walk(node) if isinstance(item, ast.Name)} & definitions.keys()
        new = dependencies - needed
        needed.update(new)
        pending.extend(new)
    selected = {id(definitions[name]) for name in needed}
    return '\n\n'.join(ast.get_source_segment(source, node) for node in tree.body if id(node) in selected) + '\n' if selected else ''


def inline_simple_helpers(source: str) -> str:
    """Expand simple plotting/saving statements; preserve complex calls intact."""
    tree = ast.parse(source)
    aliases = {}
    for node in tree.body:
        if (isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
                and isinstance(node.value, ast.Name) and node.value.id in {'_nb_save_data', '_nb_quickplot'}):
            aliases[node.targets[0].id] = (node.value.id, node)
    edits = []
    replaced_names = set()
    consumed_loads = set()
    content = source.encode('utf-8')
    lines = content.splitlines(keepends=True)

    def replace(node, replacement):
        start = sum(map(len, lines[:node.lineno - 1])) + node.col_offset
        end = sum(map(len, lines[:node.end_lineno - 1])) + node.end_col_offset
        edits.append((start, end, replacement.encode('utf-8')))

    for node in ast.walk(tree):
        if not isinstance(node, (ast.Expr, ast.Assign)) or not isinstance(node.value, ast.Call):
            continue
        call = node.value
        if not isinstance(call.func, ast.Name) or call.func.id not in aliases:
            continue
        name = call.func.id
        helper, binding = aliases[name]
        # Do not rewrite a name that may be shadowed by a local definition.
        stores = [item for item in ast.walk(tree) if isinstance(item, ast.Name) and item.id == name and isinstance(item.ctx, ast.Store)]
        shadowed = any(
            isinstance(item, ast.arg) and item.arg == name
            or isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and item.name == name
            or isinstance(item, ast.alias) and (item.asname or item.name.split('.')[0]) == name
            for item in ast.walk(tree))
        if len(stores) != 1 or shadowed:
            continue
        if lines[node.lineno - 1][:node.col_offset].strip():
            continue  # Keep one-line compound suites and semicolon statements unchanged.
        remainder = lines[node.end_lineno - 1][node.end_col_offset:].strip()
        if remainder and not remainder.startswith(b'#'):
            continue
        if not all(isinstance(arg, (ast.Name, ast.Constant)) for arg in call.args):
            continue
        statements = []
        if helper == '_nb_save_data' and isinstance(node, ast.Expr) and len(call.args) == 4 and not call.keywords:
            basename, provenance, cfg, cube = map(ast.unparse, call.args)
            statements = [f'_nb_output = _nb_Path({cfg}["work_dir"]) / (str({basename}) + ".nc")',
                          '_nb_output.parent.mkdir(parents=True, exist_ok=True)',
                          f'_nb_iris.save({cube}, target=str(_nb_output))',
                          f'with _nb_ProvenanceLogger({cfg}) as _nb_records:',
                          f'    _nb_records.log(_nb_output, {provenance})']
        elif helper == '_nb_quickplot' and 1 <= len(call.args) <= 2:
            cube = ast.unparse(call.args[0])
            if isinstance(node, ast.Assign) and (len(node.targets) != 1 or not isinstance(node.targets[0], ast.Name)):
                continue
            target = ast.unparse(node.targets[0]) if isinstance(node, ast.Assign) else '_nb_figure'
            if len(call.args) == 2 and not call.keywords:
                kind = ast.unparse(call.args[1])
                statements = ['_nb_figure = _nb_plt.figure()', f'getattr(_nb_quickplot_module, {kind})({cube})']
            elif (len(call.args) == 1 and len(call.keywords) == 1 and call.keywords[0].arg is None):
                options = ast.unparse(call.keywords[0].value)
                statements = [f'_nb_plot_options = dict({options})',
                              '_nb_plot_kind = _nb_plot_options.pop("plot_type")',
                              '_nb_plot_filename = _nb_plot_options.pop("filename", None)',
                              '_nb_figure = _nb_plt.figure()',
                              f'getattr(_nb_quickplot_module, _nb_plot_kind)({cube}, **_nb_plot_options)',
                              'if _nb_plot_filename:', '    _nb_figure.savefig(_nb_plot_filename)']
            if statements and target != '_nb_figure':
                statements.append(f'{target} = _nb_figure')
        if statements:
            replace(node, ('\n' + ' ' * node.col_offset).join(statements))
            consumed_loads.add(id(call.func))
            replaced_names.add(name)
    for name in replaced_names:
        remaining = [node for node in ast.walk(tree) if isinstance(node, ast.Name) and node.id == name
                     and isinstance(node.ctx, ast.Load) and id(node) not in consumed_loads]
        if not remaining:
            replace(aliases[name][1], 'pass')
    for start, end, replacement in sorted(edits, reverse=True):
        content = content[:start] + replacement + content[end:]
    converted = content.decode('utf-8')
    ast.parse(converted)
    return converted


def replace_helpers(source: str) -> tuple[str, list[str]]:
    """Replace supported imports, refusing unresolved or indirect execution.

    This handles static Python diagnostics. Dynamic imports, external commands,
    and code evaluation require manual conversion, because their dependencies
    cannot be established from the source.
    """
    tree = ast.parse(source)
    docstrings = {id(node.body[0].value) for node in ast.walk(tree)
                  if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
                  and node.body and isinstance(node.body[0], ast.Expr)
                  and isinstance(node.body[0].value, ast.Constant)
                  and isinstance(node.body[0].value.value, str)}
    used_names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)}
    defined_names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
    defined_names.update(node.name for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.ClassDef)))
    defined_names.update(node.asname or node.name for node in ast.walk(tree) if isinstance(node, ast.alias))
    if any(name.startswith('_nb_') for name in defined_names):
        raise ValueError('Diagnostic names conflict with the embedded helper namespace.')
    os_names = {'os'} | {alias.asname or alias.name for node in ast.walk(tree) if isinstance(node, ast.Import)
                         for alias in node.names if alias.name == 'os'}
    content = source.encode('utf-8')
    lines = content.splitlines(keepends=True)
    edits = []
    helpers = set()
    for node in ast.walk(tree):
        if (isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstrings
                and re.search(r'\besmvaltool\b', node.value)):
            raise ValueError('A package/resource/command reference still depends on ESMValTool.')
        if isinstance(node, ast.ImportFrom) and node.level:
            raise ValueError('Relative diagnostic imports need to be inlined first.')
        modules = []
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            modules = [node.module or '']
            if node.module == 'os' and any(alias.name in EXTERNAL_EXECUTION for alias in node.names):
                raise ValueError('External execution needs manual conversion, including aliased imports.')
        for module in modules:
            if module.split('.')[0] in {'subprocess', 'importlib', 'runpy', 'builtins'}:
                raise ValueError(f'{module}: dynamic imports or external execution need manual conversion.')
            if module == 'esmvaltool' or module.startswith('esmvaltool.'):
                if not isinstance(node, ast.ImportFrom):
                    raise ValueError(f'{module}: module imports need explicit standalone replacements.')
                replacements = []
                for alias in node.names:
                    local_name = alias.asname or alias.name
                    if alias.name == 'run_diagnostic' and module in HELPER_MODULES and local_name not in used_names:
                        continue  # The command-line entry point was converted to comments.
                    if alias.name not in HELPER_MODULES.get(module, set()):
                        raise ValueError(f'{module}.{alias.name}: no standalone replacement is available yet.')
                    if local_name not in used_names:
                        continue
                    replacements.append(f'{local_name} = _nb_{alias.name}')
                    helpers.add(alias.name)
                start = sum(map(len, lines[:node.lineno - 1])) + node.col_offset
                end = sum(map(len, lines[:node.end_lineno - 1])) + node.end_col_offset
                # Semicolons work for indented imports and imports in one-line suites.
                replacement = '; '.join(replacements) or 'pass'
                edits.append((start, end, replacement.encode('utf-8')))
        if isinstance(node, ast.Name) and node.id in {'esmvaltool', '__import__', '__builtins__', 'eval', 'exec', 'compile'}:
            raise ValueError(f'{node.id}: unresolved package access or dynamic execution needs manual conversion.')
        if isinstance(node, ast.Attribute) and node.attr in EXTERNAL_EXECUTION:
            raise ValueError(f'{node.attr}: external execution needs manual conversion.')
        if isinstance(node, ast.Call):
            function = node.func
            name = function.id if isinstance(function, ast.Name) else function.attr if isinstance(function, ast.Attribute) else ''
            if name in EXTERNAL_EXECUTION:
                raise ValueError(f'{name}: external execution needs manual conversion.')
            if name == 'getattr' and node.args and isinstance(node.args[0], ast.Name) and node.args[0].id in os_names:
                raise ValueError('Dynamic access to operating-system functions needs manual conversion.')
    for start, end, replacement in sorted(edits, reverse=True):
        content = content[:start] + replacement + content[end:]
    converted = content.decode('utf-8')
    ast.parse(converted)
    return converted, sorted(helpers)
