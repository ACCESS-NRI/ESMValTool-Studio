"""Export editable recipe notebooks without importing the scientific runtime."""

from __future__ import annotations

import ast
import keyword
import re
from pathlib import Path
from pprint import pformat

from . import catalogue, notebook_cells, notebook_conversion, notebook_datasets, recipes, scripts_catalogue


MAX_EMBEDDED_SOURCE_BYTES = 10_000_000


def _literal(value) -> str:
    return pformat(recipes.plain(value), width=100, sort_dicts=False)


def _fenced(source: str, language: str = "") -> str:
    fence = "`" * max(3, max((len(run) + 1 for run in re.findall(r"`+", source)), default=3))
    return f"{fence}{language}\n{source}\n{fence}"


def _python_source(source: str) -> tuple[str, bool]:
    """Turn CLI entry points into reference comments, retaining their bodies."""
    source = source.removeprefix('\ufeff')
    tree = ast.parse(source)
    lines = source.encode('utf-8').splitlines(keepends=True)
    edits = []
    has_main = False
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == 'main':
            arguments = node.args.posonlyargs + node.args.args
            has_main = (len(arguments) == 1 and arguments[0].arg in {'cfg', 'config', 'settings'}
                        and not node.args.kwonlyargs and not node.decorator_list)
        if not isinstance(node, ast.If):
            continue
        test = node.test
        if not (isinstance(test, ast.Compare) and len(test.ops) == 1 and isinstance(test.ops[0], ast.Eq)):
            continue
        pair = [test.left, test.comparators[0]]
        if not (any(isinstance(value, ast.Name) and value.id == '__name__' for value in pair)
                and any(isinstance(value, ast.Constant) and value.value == '__main__' for value in pair)):
            continue
        if node.orelse:
            raise ValueError('A CLI guard with an else branch needs manual notebook adaptation.')
        start = sum(map(len, lines[:node.lineno - 1]))
        end = sum(map(len, lines[:node.end_lineno]))
        original = b''.join(b'# ' + line for line in lines[node.lineno - 1:node.end_lineno])
        edits.append((start, end, b'# Original CLI entry point (reference only):\n' + original))
    content = source.encode('utf-8')
    for start, end, replacement in reversed(edits):
        content = content[:start] + replacement + content[end:]
    return content.decode('utf-8'), has_main


def export_notebook(source: str, name: str, root: Path | None, copies_root: Path | None = None) -> dict:
    recipe = recipes.plain(recipes.parse_recipe(source))
    # These sections become editable Python mappings; fail clearly on malformed YAML.
    for key in ("documentation", "preprocessors", "diagnostics"):
        if key in recipe and not isinstance(recipe[key], dict):
            raise ValueError(f"'{key}' must be a mapping to export a notebook")
    if "datasets" in recipe and not isinstance(recipe["datasets"], list):
        raise ValueError("'datasets' must be a list to export a notebook")
    summary = recipes.summarize(source, root)
    diagnostics = recipe.get("diagnostics", {})
    sources = {}
    warnings = list(summary["messages"])
    bindings = []
    total_bytes = 0
    for diagnostic_name, diagnostic in diagnostics.items():
        if not isinstance(diagnostic, dict):
            raise ValueError(f"Diagnostic '{diagnostic_name}' must be a mapping")
        scripts = diagnostic.get("scripts", {})
        if not isinstance(scripts, dict):
            raise ValueError(f"Diagnostic '{diagnostic_name}' scripts must be a mapping")
        for script_name, settings in scripts.items():
            if not isinstance(settings, dict):
                raise ValueError(f"Script '{diagnostic_name}/{script_name}' must be a mapping")
            path = settings.get("script")
            if not isinstance(path, str) or not path.strip():
                warnings.append(f"{diagnostic_name}/{script_name}: no diagnostic source path.")
                continue
            if path not in sources:
                try:
                    item = scripts_catalogue.read_source(root, path, copies_root)
                except (OSError, ValueError) as exc:
                    sources[path] = {"error": str(exc)}
                    warnings.append(f"{path}: {exc}")
                else:
                    total_bytes += len(item["source"].encode("utf-8"))
                    if total_bytes > MAX_EMBEDDED_SOURCE_BYTES:
                        raise ValueError("Diagnostic sources exceed the 10 MB notebook export limit")
                    sources[path] = item
            bindings.append((diagnostic_name, script_name, path))

    for path, item in sources.items():
        if 'error' in item:
            continue
        if item['language'] != 'Python':
            warnings.append(f'{path}: {item["language"]} source is included for reference; adapt it to Python to run in this kernel.')
            continue
        try:
            converted, has_main = _python_source(item['source'])
            converted, _ = notebook_conversion.replace_helpers(converted)
            converted = notebook_conversion.inline_simple_helpers(converted)
        except (SyntaxError, ValueError) as exc:
            item['conversion_issue'] = str(exc)
            warnings.append(f'{path}: reference only; manual conversion required ({exc}).')
        else:
            item.update(notebook_source=converted, has_main=has_main,
                        support_source=notebook_conversion.helper_source(converted))
            if not item['has_main']:
                warnings.append(f'{path}: adapt the entry point to consume cfg or the processed cubes.')
    for diagnostic_name, diagnostic in diagnostics.items():
        if diagnostic.get('ancestors') or any(settings.get('ancestors') for settings in diagnostic.get('scripts', {}).values()):
            warnings.append(f'{diagnostic_name}: wire diagnostic ancestor inputs explicitly in the notebook.')
    profiles = {'default': {}, **recipe.get('preprocessors', {})}
    order = catalogue.get_catalogue()['order']
    profile_steps = {}
    for profile_name, profile in profiles.items():
        if not isinstance(profile, dict):
            raise ValueError(f"Preprocessor '{profile_name}' must be a mapping")
        steps = [step for step, value in profile.items() if step != 'custom_order' and value is not False]
        profile_steps[profile_name] = steps if profile.get('custom_order') else (
            [step for step in order if step in steps] + [step for step in steps if step not in order])
        for step in steps:
            if step in {'derive', 'ensemble_statistics', 'bias', 'distance_metric', 'mask_multimodel', 'mask_fillvalues'}:
                warnings.append(f'{profile_name}/{step}: adapt this operation for notebook cubes before loading data.')
            parameters = profile[step]
            if isinstance(parameters, dict) and ('exclude' in parameters or step == 'multi_model_statistics' and parameters.get('groupby')):
                warnings.append(f'{profile_name}/{step}: adapt dataset selection/grouping before loading data.')

    datasets = notebook_datasets.definitions(recipe)
    cells = []

    def add(kind: str, text: str, **metadata):
        cell = {"cell_type": kind, "id": f"cell-{len(cells) + 1:03d}",
                "metadata": metadata, "source": text.splitlines(keepends=True)}
        if kind == "code":
            cell.update(execution_count=None, outputs=[])
        cells.append(cell)

    def markdown(text):
        add("markdown", text)

    def code(text, **metadata):
        add("code", text, **metadata)

    about = [f"# {summary['title']}", "## About this recipe", summary["description"]]
    for label, key in (("Authors", "authors"), ("Maintainers", "maintainers"), ("Projects", "projects")):
        values = summary["documentation"][key]
        if values:
            about.append(f"**{label}:** " + "; ".join(item["name"] for item in values))
    references = summary["documentation"]["references"]
    if references:
        about.append("**References**\n\n" + "\n".join(
            f"- [{item['title']}]({item['url']})" if item["url"] else f"- {item['title']}"
            for item in references))
    about.extend([
        "An ESMValCore notebook exported from Studio. Edit the explicit `Dataset(...)` definitions "
        "and `esmvalcore.preprocessor` calls below to load and process Iris cubes in this kernel. "
        "Inspect `core_datasets`, `loaded`, and `processed` between cells. Climate data and auxiliary "
        "files are not bundled.",
        "Executable diagnostic cells have no ESMValTool imports or calls. Supported helper "
        "imports are replaced with the code needed by each diagnostic, placed beside it. CLI entry points "
        "are retained as comments; the following cell calls `main(cfg)` with notebook inputs. "
        "Diagnostics with unresolved dependencies or dynamic execution, and R/NCL scripts, "
        "are included as reference text only. They require conversion before they can run.",
    ])
    if warnings:
        about.append("### Export notes\n\n" + "\n".join(f"- {warning}" for warning in warnings)
                     + "\n\nReview these notes before running the affected cells.")
    markdown("\n\n".join(part for part in about if part))

    markdown("### Environment\n\nUse a Python kernel with ESMValCore, Iris and PyYAML. "
             "Set your configuration directories below, or use the existing Core configuration. "
             "Execution takes place in this kernel. See the "
             "[ESMValCore notebook guide](https://docs.esmvaltool.org/projects/ESMValCore/en/latest/notebooks/loading-and-processing-data.html).")
    code(notebook_cells.SETUP)
    markdown("## Datasets\n\nEdit the dataset facets, time ranges, variables, and preprocessor "
             "assignments below. Each definition includes its inherited settings. "
             "Supplementary inputs, such as cell-area weights, are resolved when loading data.")
    definitions = []
    for index, dataset in enumerate(datasets, start=1):
        variable = f'dataset_{index}'
        facets = dataset['facets']
        if all(isinstance(key, str) and key.isidentifier() and not keyword.iskeyword(key) for key in facets):
            definition = variable + ' = Dataset(\n' + ''.join(
                f'    {key}={_literal(value)},\n' for key, value in facets.items()) + ')\n'
        else:
            definition = f'{variable} = Dataset(**{_literal(facets)})\n'
        excluded = []
        extras = []
        for supplementary in dataset['supplementaries']:
            extra = dict(supplementary)
            if extra.pop('skip', False):
                excluded.append(extra['short_name'])
            else:
                extras.append(extra)
        if extras:
            definition += f'{variable}_supplementaries = {_literal(extras)}\n'
        code(definition)
        extra_definitions = f'{variable}_supplementaries' if extras else '[]'
        definitions.append(f'    ({variable}, {extra_definitions}, {excluded!r}),\n')
    code('# Dataset objects, explicit supplementary facets, and excluded supplementary variables.\n'
         'dataset_definitions = [\n' + ''.join(definitions) + ']\n\n'
         '# Automatic supplementary inputs required by these profiles (atmosphere, ocean).\n'
         'supplementary_variables = ' + _literal(notebook_datasets.automatic_supplementaries(profiles)) + '\n')
    markdown("## Preprocessing\n\nThe profile parameters and their explicit Python functions "
             "are below. Default order follows ESMValCore; custom order follows the recipe. "
             "Edit parameter values directly. If you add or reorder steps, update the function "
             "and its expected step list as well. `Dataset.load` handles standard loading and "
             "CMOR checks. Overrides to those stages need manual adaptation.")
    code("preprocessors = " + _literal(profiles) + "\n")
    profile_support = notebook_cells.PROFILE_HELPERS
    if not any('multi_model_statistics' in steps for steps in profile_steps.values()):
        profile_support = profile_support.split('\n\ndef combine_models', 1)[0] + '\n'
    code(profile_support)
    functions = {}
    for index, (profile_name, steps) in enumerate(profile_steps.items()):
        function = f'preprocess_{index}'
        functions[profile_name] = function
        lines = [f'def {function}(items):', f'    profile = preprocessors[{profile_name!r}]',
                 f'    check_profile(profile, {steps!r})']
        for step in steps:
            if step == 'multi_model_statistics':
                lines.append(f'    items = combine_models(items, profile[{step!r}])')
            else:
                call = f'getattr(pp, {step!r})'
                if step.isidentifier() and not keyword.iskeyword(step):
                    call = f'pp.{step}'
                lines.extend(['    for item in items:',
                              f'        item["cube"] = {call}(item["cube"], **(profile[{step!r}] or {{}}))'])
        lines.append('    return items')
        markdown(f'### Profile: {profile_name}')
        code('\n'.join(lines) + '\n')
    code('profile_functions = {\n' + ''.join(f'    {name!r}: {function},\n' for name, function in functions.items())
         + '}\n\n# Check supported operations before searching for or loading data.\n'
         + ''.join(f'check_profile(preprocessors[{name!r}], {profile_steps[name]!r})\n' for name in functions))
    markdown("### Load and preprocess data\n\nThese cells access the datasets and perform "
             "the computations. `loaded` retains the original cubes; `processed` contains the "
             "results. Rerunning preprocessing starts from copies of the loaded cubes.")
    code(notebook_cells.LOAD_DATA)
    code(notebook_cells.PROCESS_DATA)
    markdown("### Inspect the result\n\nSelect a different item or use Iris/Matplotlib to plot it.")
    code("processed[0]['cube'] if processed else 'No datasets selected'\n")
    markdown("## Diagnostic calculations\n\nRun each source cell and its invocation before moving "
             "to the next script: functions are defined in the notebook namespace. Edit the "
             "full code directly, set breakpoints, or work with `processed` yourself. "
             "Scripts that need sibling files or command-line arguments require adaptation.")
    embedded = {path: item for path, item in sources.items() if "error" not in item}
    if any('notebook_source' in item for item in embedded.values()):
        markdown('### Prepare diagnostic inputs\n\nThese diagnostics consume filenames. Save the '
                 'processed cubes to NetCDF and construct their metadata. The cubes remain in memory.')
        code(notebook_cells.SAVE_DATA)
    for index, (path, item) in enumerate(embedded.items()):
        used_by = ", ".join(f"{diagnostic}/{script}" for diagnostic, script, ref in bindings if ref == path)
        markdown(f"### {path}\n\n{item['language']} · Used by: {used_by}")
        if 'notebook_source' in item:
            code(f"# Compatibility for scripts using __file__; copy any sibling resources here.\n"
                 f"__file__ = str(notebook_directory / 'diagnostic_sources' / {Path(path).name!r})\n"
                 "main = None  # Do not reuse the previous script if this source cell fails.\n")
            if item['support_source']:
                code('# Supporting code used by this diagnostic.\n' + item['support_source'])
            code(item['notebook_source'] or '# Empty diagnostic source.\n',
                 esmvaltool={"source_path": path, "language": item["language"], 'original_source': item['source']})
            if item['has_main']:
                for binding_index, (diagnostic_name, script_name, ref) in enumerate(bindings):
                    if ref == path:
                        diagnostic = diagnostics[diagnostic_name]
                        settings = diagnostic['scripts'][script_name]
                        prefix = ''
                        if settings.get('ancestors') or diagnostic.get('ancestors'):
                            prefix = 'raise NotImplementedError("Wire this diagnostic\'s ancestor inputs explicitly before calling it.")\n'
                        code(prefix + 'if not callable(main):\n    raise RuntimeError("Run the diagnostic source cell successfully first.")\n'
                             f'directory = notebook_directory / "diagnostics" / "script_{binding_index:03d}"\n'
                             'cfg = {\n'
                             '    "input_data": {path: copy.deepcopy(metadata) for path, metadata in input_data.items()\n'
                             f'                   if metadata["diagnostic"] == {diagnostic_name!r}}},\n'
                             '    "output_file_type": "png", "log_level": "info",\n'
                             '    "write_plots": True, "write_netcdf": True,\n'
                             '}\n'
                             'for key in ("output_file_type", "log_level", "auxiliary_data_dir"):\n'
                             '    if key in session:\n        cfg[key] = str(session[key])\n'
                             '# Editable settings for this calculation.\n'
                             f'cfg.update({_literal({key: value for key, value in settings.items() if key != "script"})})\n'
                             f'cfg["script"] = {script_name!r}\n'
                             'cfg["profile_diagnostic"] = False\n'
                             'for key in ("run_dir", "work_dir", "plot_dir"):\n'
                             '    folder = directory / key\n    folder.mkdir(parents=True, exist_ok=True)\n'
                             '    cfg[key] = str(folder)\n\nmain(cfg)\n')
            else:
                markdown('Adapt the entry point above to use `processed` or the filenames and metadata in `input_data`.')
        else:
            if item.get('conversion_issue'):
                markdown('**Reference only — not executable.** ' + item['conversion_issue']
                         + '\n\nThis script has no invocation cell. Convert its remaining dependencies '
                         'to standalone code before running it.')
            markdown(_fenced(item['source'], item['language'].lower()))
    for path, item in sources.items():
        if "error" in item:
            markdown(f"### Unavailable source: {path}\n\n{item['error']}\n\n"
                     "Paste the full source into a new cell and adapt its entry point to the notebook inputs.")
    if not sources:
        markdown("This recipe has no available diagnostic source files. A recipe without scripts "
                 "can still run the ESMValCore loading and preprocessing cells.")
    markdown("## Plots\n\nThe full plotting code remains with its diagnostic above. Preview saved "
             "PNG and SVG figures here, or add your own plotting cells using `processed`.")
    code(notebook_cells.PLOTS, plot_preview=True)
    basename = name.replace("\\", "/").rsplit("/", 1)[-1]
    stem = re.sub(r"(?i)\.(ya?ml|ipynb)$", "", basename)
    stem = re.sub(r"[^\w.-]+", "_", stem).strip("._")[:100] or "recipe"
    notebook = {"nbformat": 4, "nbformat_minor": 5, "cells": cells, "metadata": {
        "kernelspec": {"display_name": "Python 3 (ipykernel)", "language": "python", "name": "python3"},
        "language_info": {"name": "python", "file_extension": ".py", "mimetype": "text/x-python",
                          "pygments_lexer": "ipython3", "codemirror_mode": {"name": "ipython", "version": 3}},
        "esmvaltool_studio": {"recipe_name": basename, "warnings": warnings,
                              "embedded_scripts": list(embedded)},
    }}
    return {"filename": stem + ".ipynb", "notebook": notebook, "warnings": warnings}
