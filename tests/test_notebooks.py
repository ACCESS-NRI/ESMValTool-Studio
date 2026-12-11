import ast
import copy
import inspect
from collections import defaultdict
from types import SimpleNamespace
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import yaml
from fastapi import HTTPException

from esmval_gui import app, notebooks


RECIPE = '''# Keep this comment and the anchors in the archive.
documentation:
  title: Temperature notebook
  description: An editable example with température.
  authors: [example_author]
  references: [example_reference]
datasets:
  - &model {dataset: Example, project: CMIP6, exp: historical}
preprocessors:
  annual:
    custom_order: true
    area_statistics: {operator: mean}
    annual_statistics: {operator: mean}
diagnostics:
  temperature:
    additional_datasets: [{dataset: DiagnosticOnly, project: OBS}]
    variables:
      tas:
        preprocessor: annual
        mip: Amon
        additional_datasets: [{dataset: VariableOnly, project: OBS}]
    scripts:
      plot: {script: examples/plot.py, title: 'A title'}
  comparison:
    scripts:
      other: {script: examples/plot.py}
'''
SCRIPT = '''"""A complete diagnostic, including its entry point."""
from pathlib import Path

seen = []

def main(cfg):
    seen.append(cfg)
    return "température"

if __name__ == "__main__":
    raise RuntimeError("Export and preparation must not execute diagnostic code")
'''


class NotebookTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="notebook test ")
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.root = self.directory / "recipes"
        self.root.mkdir()
        self.scripts = self.directory / "diag_scripts"
        (self.scripts / "examples").mkdir(parents=True)
        (self.scripts / "examples/plot.py").write_text(SCRIPT, encoding="utf-8")

    def export(self, source=RECIPE, name="examples/recipe_temperature.yml"):
        return notebooks.export_notebook(source, name, self.root)

    def prepare(self, result, edit=None):
        class Cube:
            var_name = 'tas'
            long_name = 'Temperature'
            standard_name = 'air_temperature'
            units = 'K'
            def __init__(self, value=1): self.value = value
            def copy(self): return Cube(self.value)
            def coords(self, name): return []
            def summary(self, shorten=False): return str(self.value)
        def area_statistics(cube, operator):
            self.assertIn(operator, ['mean', 'max'])
            return Cube(cube.value * 2)
        def annual_statistics(cube, operator):
            return Cube(cube.value + 1)
        class Dataset:
            def __init__(self, **facets):
                self.facets = facets
                self.supplementaries = []
            def add_supplementary(self, **facets):
                self.supplementaries.append(Dataset(**{**self.facets, **facets}))
            def from_ranges(self): return [self]
            def from_files(self): return [self]
            def copy(self): return copy.deepcopy(self)
            def augment_facets(self): pass
            def load(self): return Cube()
        namespace = {'notebook_directory': self.directory / 'working folder', 'session': {},
                     'copy': copy, 'inspect': inspect, 'defaultdict': defaultdict, 'Path': Path,
                     'inf': float('inf'), 'nan': float('nan'),
                     'Dataset': Dataset,
                     'iris': SimpleNamespace(save=lambda cube, path: Path(path).write_text(str(cube.value))),
                     'pp': SimpleNamespace(DEFAULT_ORDER=['area_statistics', 'annual_statistics', 'multi_model_statistics'],
                         INITIAL_STEPS=[], FINAL_STEPS=[], area_statistics=area_statistics,
                         annual_statistics=annual_statistics, remove_supplementary_variables=lambda cube: cube)}
        for cell in result['notebook']['cells']:
            if cell['cell_type'] != 'code' or cell['metadata'].get('plot_preview'):
                continue
            source = ''.join(cell['source'])
            if 'from esmvalcore.config import CFG' in source:
                continue
            if edit and source.startswith('def profile_order'):
                edit(namespace)
            with redirect_stdout(io.StringIO()):
                exec(compile(source, '<notebook>', 'exec'), namespace)
        return namespace

    def test_structure_full_source_deduplication_and_no_original_yaml(self):
        result = self.export()
        notebook = json.loads(json.dumps(result["notebook"]))
        self.assertEqual(result["filename"], "recipe_temperature.ipynb")
        self.assertEqual(result["warnings"], [])
        self.assertEqual((notebook["nbformat"], notebook["nbformat_minor"]), (4, 5))
        self.assertEqual(notebook["metadata"]["kernelspec"]["name"], "python3")
        self.assertEqual(len({cell["id"] for cell in notebook["cells"]}), len(notebook["cells"]))
        about = "".join(notebook["cells"][0]["source"])
        for text in ("About this recipe", "Temperature notebook", "example author", "example reference"):
            self.assertIn(text, about)
        scripts = [cell for cell in notebook["cells"] if "esmvaltool" in cell["metadata"]]
        self.assertEqual(len(scripts), 1)
        self.assertEqual(scripts[0]['metadata']['esmvaltool']['original_source'], SCRIPT)
        self.assertIn('# Original CLI entry point', ''.join(scripts[0]['source']))
        all_code = '\n'.join(''.join(c['source']) for c in notebook['cells'] if c['cell_type'] == 'code')
        self.assertIn('Dataset(', all_code)
        self.assertIn('pp.area_statistics', all_code)
        self.assertIn('main(cfg)', all_code)
        for forbidden in ['subprocess', '%%writefile', 'esmvaltool run', 'RUN_RECIPE',
                          'Dataset.from_recipe', 'recipe =', 'diagnostics =', 'diagnostic_settings =',
                          'def diagnostic_config', 'def combine_models']:
            self.assertNotIn(forbidden, all_code)
        all_text = '\n'.join(''.join(cell['source']) for cell in notebook['cells'])
        self.assertNotIn(RECIPE, all_text)
        self.assertNotIn('Original recipe', all_text)
        self.assertNotIn('Standalone diagnostic helpers', all_text)
        headings = [line for line in all_text.splitlines() if line.startswith('## ')]
        self.assertEqual(headings, ['## About this recipe', '## Datasets', '## Preprocessing',
                                    '## Diagnostic calculations', '## Plots'])
        for cell in notebook["cells"]:
            if cell["cell_type"] == "code":
                self.assertEqual(cell["outputs"], [])
                self.assertIsNone(cell["execution_count"])
                source = "".join(cell["source"])
                if not source.startswith("%%"):
                    ast.parse(source)

    def test_core_pipeline_uses_edits_scopes_and_inline_diagnostics(self):
        def edit(namespace):
            namespace['dataset_1'].facets['dataset'] = 'EditedModel'
            namespace['preprocessors']['annual']['area_statistics']['operator'] = 'max'
        namespace = self.prepare(self.export(), edit)
        self.assertEqual([dataset.facets['dataset'] for dataset in namespace['core_datasets']],
                         ['EditedModel', 'DiagnosticOnly', 'VariableOnly'])
        self.assertTrue(all(dataset.facets['variable_group'] == 'tas' for dataset in namespace['core_datasets']))
        self.assertTrue(all(dataset.supplementaries[0].facets['short_name'] == 'areacella'
                            for dataset in namespace['core_datasets']))
        self.assertEqual(namespace['loaded'][0]['cube'].value, 1)
        self.assertEqual(namespace['processed'][0]['cube'].value, 3)
        self.assertEqual(len(namespace['seen']), 2)
        self.assertEqual(namespace['seen'][0]['title'], 'A title')
        metadata = next(iter(namespace['seen'][0]['input_data'].values()))
        self.assertEqual(metadata['dataset'], 'EditedModel')
        self.assertEqual(metadata['units'], 'K')
        self.assertEqual(Path(metadata['filename']).read_text(), '3')
        from esmval_gui.notebook_cells import PROCESS_DATA
        exec(PROCESS_DATA, namespace)
        self.assertEqual(namespace['processed'][0]['cube'].value, 3)

    def test_missing_sources_are_visible_but_core_preprocessing_still_works(self):
        result = self.export(RECIPE.replace('examples/plot.py', 'missing.py'))
        self.assertEqual(len(result['warnings']), 1)
        self.assertIn('missing.py', ''.join(result['notebook']['cells'][0]['source']))
        namespace = self.prepare(result)
        self.assertEqual(namespace['processed'][0]['cube'].value, 3)
        self.assertNotIn('main', namespace)

    def test_sources_cannot_escape_script_root_including_symlinks(self):
        outside = self.directory / "private.py"
        outside.write_text("SECRET_OUTSIDE_SCRIPT_ROOT")
        (self.scripts / "linked.py").symlink_to(outside)
        for path in ("../private.py", str(outside), "linked.py"):
            with self.subTest(path=path):
                result = self.export(RECIPE.replace("examples/plot.py", path))
                self.assertTrue(result["warnings"])
                self.assertNotIn("SECRET_OUTSIDE_SCRIPT_ROOT", json.dumps(result))

    def test_r_and_ncl_are_reference_source_not_python_code(self):
        for name, source in [('plot.R', 'plot(1:10)\n'), ('plot.ncl', 'begin\nprint(42)\nend\n')]:
            (self.scripts / name).write_text(source)
            result = self.export(RECIPE.replace('examples/plot.py', name))
            self.assertTrue(result['warnings'])
            self.assertTrue(any(source in ''.join(cell['source']) for cell in result['notebook']['cells']
                                if cell['cell_type'] == 'markdown'))
            self.prepare(result)

    def test_no_library_preprocessing_only_and_invalid_sections(self):
        result = notebooks.export_notebook(RECIPE, "recipe.yml", None)
        self.assertIn("No local ESMValTool", " ".join(result["warnings"]))
        source = "documentation: {title: Preprocessing}\ndiagnostics: {}\n"
        for source in ("[not, a, recipe]", "datasets: {}", "preprocessors: []", "documentation: null",
                       "diagnostics: {bad: []}", "diagnostics: {bad: {scripts: []}}",
                       "diagnostics: {bad: {scripts: {plot: null}}}"):
            with self.subTest(source=source), self.assertRaises(ValueError):
                self.export(source)

    def test_hostile_text_is_data_and_names_are_download_safe(self):
        recipe = yaml.safe_load(RECIPE)
        recipe["documentation"]["description"] = "'''\nraise RuntimeError('injected')\n```"
        result = self.export(yaml.safe_dump(recipe), "C:\\dir\\unsafe\r\nrecipe.yaml")
        self.assertEqual(result["filename"], "unsafe_recipe.ipynb")
        self.prepare(result)

    def test_source_size_budget_and_route_errors(self):
        with patch.object(notebooks, "MAX_EMBEDDED_SOURCE_BYTES", 1), self.assertRaisesRegex(ValueError, "10 MB"):
            self.export()
        with patch.object(app.recipes, "available_recipe_root", return_value=self.root):
            response = app.export_recipe_notebook(app.NotebookExport(yaml=RECIPE, name="example.yml"))
            self.assertEqual(response["filename"], "example.ipynb")
            with self.assertRaises(HTTPException) as raised:
                app.export_recipe_notebook(app.NotebookExport(yaml="[]"))
            self.assertEqual(raised.exception.status_code, 400)

    def test_empty_scripts_and_nonfinite_yaml_numbers_prepare(self):
        (self.scripts / 'examples/plot.py').write_text('')
        self.prepare(self.export())
        (self.scripts / 'examples/plot.py').write_text(SCRIPT, encoding='utf-8')
        source = RECIPE.replace("title: 'A title'", 'missing_value: .nan, upper_bound: .inf')
        namespace = self.prepare(self.export(source))
        self.assertEqual(namespace['seen'][0]['upper_bound'], float('inf'))

    def test_custom_order_and_changed_steps(self):
        recipe = yaml.safe_load(RECIPE)
        recipe['preprocessors']['annual'] = {'custom_order': True, 'annual_statistics': {'operator': 'mean'},
                                             'area_statistics': {'operator': 'mean'}}
        namespace = self.prepare(self.export(yaml.safe_dump(recipe, sort_keys=False)))
        self.assertEqual(namespace['processed'][0]['cube'].value, 4)
        def change_steps(namespace):
            namespace['preprocessors']['annual'].pop('annual_statistics')
        with self.assertRaisesRegex(ValueError, 'Profile steps changed'):
            self.prepare(self.export(), change_steps)

    def test_exclusions_and_ancestor_dependencies_are_not_silently_ignored(self):
        recipe = yaml.safe_load(RECIPE)
        recipe['preprocessors']['annual']['area_statistics']['exclude'] = ['Example']
        result = self.export(yaml.safe_dump(recipe))
        self.assertTrue(result['warnings'])
        with self.assertRaisesRegex(NotImplementedError, 'exclusions'):
            self.prepare(result)
        recipe = yaml.safe_load(RECIPE)
        recipe['diagnostics']['comparison']['ancestors'] = ['temperature/plot']
        result = self.export(yaml.safe_dump(recipe))
        self.assertTrue(result['warnings'])
        with self.assertRaisesRegex(NotImplementedError, 'ancestor'):
            self.prepare(result)

    def test_future_import_and_unicode_before_main_guard_remain_valid(self):
        source = 'from __future__ import annotations\nlabel = "é"\n' + SCRIPT
        transformed, has_main = notebooks._python_source(source)
        self.assertTrue(has_main)
        namespace = {'__name__': '__main__'}
        exec(transformed, namespace)
        namespace['main']({})
        self.assertEqual(namespace['seen'], [{}])

    def test_multimodel_metadata_and_keep_input_datasets(self):
        from esmval_gui.notebook_cells import PROFILE_HELPERS
        namespace = {'copy': copy, 'pp': SimpleNamespace(multi_model_statistics=lambda cubes, **kwargs: {'mean': 5})}
        exec(PROFILE_HELPERS, namespace)
        items = [{'cube': 3, 'metadata': {'dataset': 'A', 'alias': 'A', 'variable_group': 'tas', 'version': 'v1'}},
                 {'cube': 7, 'metadata': {'dataset': 'B', 'alias': 'B', 'variable_group': 'tas', 'version': 'v2'}}]
        parameters = {'statistics': ['mean'], 'span': 'overlap', 'keep_input_datasets': False}
        result = namespace['combine_models'](items, parameters)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['metadata'], {'dataset': 'MultiModelMean', 'alias': 'MultiModelMean',
                         'variable_group': 'tas', 'multi_model_statistics': 'MultiModelMean'})
        self.assertFalse(parameters['keep_input_datasets'])
        parameters['keep_input_datasets'] = True
        self.assertEqual(len(namespace['combine_models'](items, parameters)), 3)


if __name__ == "__main__":
    unittest.main()
