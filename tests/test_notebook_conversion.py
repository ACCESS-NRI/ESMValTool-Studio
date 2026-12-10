import ast
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

from esmval_gui import notebook_cells, notebook_conversion, notebooks


class NotebookConversionTests(unittest.TestCase):
    def test_multiline_and_aliased_helpers_are_embedded_bindings(self):
        source = '''from esmvaltool.diag_scripts.shared import (
    group_metadata as group,
    select_metadata,
    run_diagnostic as run,
)
from esmvaltool.diag_scripts.shared.plot import quickplot as plot

def main(cfg):
    return group(select_metadata(cfg['input_data'].values(), dataset='*'), 'dataset')

if __name__ == '__main__':
    with run() as config:
        main(config)
'''
        transformed, has_main = notebooks._python_source(source)
        converted, helpers = notebook_conversion.replace_helpers(transformed)
        self.assertTrue(has_main)
        self.assertEqual(helpers, ['group_metadata', 'select_metadata'])
        self.assertIn('group = _nb_group_metadata', converted)
        self.assertNotIn('plot = _nb_quickplot', converted)
        self.assertIn('#     with run() as config:', converted)
        self.assert_no_tool_imports(converted)

    def assert_no_tool_imports(self, source):
        for node in ast.walk(ast.parse(source)):
            if isinstance(node, ast.Import):
                self.assertFalse(any(alias.name.startswith('esmvaltool') for alias in node.names))
            if isinstance(node, ast.ImportFrom):
                self.assertFalse((node.module or '').startswith('esmvaltool'))

    def test_indented_and_same_line_imports_remain_valid(self):
        source = '''def main(cfg):
    from esmvaltool.diag_scripts.shared import group_metadata as group
    if cfg: from esmvaltool.diag_scripts.shared import select_metadata as select
    return group(select([], dataset='*'), 'dataset')
'''
        converted, _ = notebook_conversion.replace_helpers(source)
        namespace = {'_nb_group_metadata': lambda data, key: {'result': data},
                     '_nb_select_metadata': lambda data, **keys: data}
        exec(converted, namespace)
        self.assertEqual(namespace['main']({'enabled': True}), {'result': []})

    def test_unresolved_dependencies_and_indirect_execution_are_reference_only(self):
        sources = [
            'from esmvaltool.diag_scripts.shared import io',
            'import esmvaltool as tool',
            'from esmvaltool.diag_scripts.shared import *',
            'from esmvaltool.diag_scripts.shared import run_diagnostic\nrun_diagnostic()',
            'import importlib\nimportlib.import_module("esmvaltool")',
            'from builtins import __import__ as load\nload("esmvaltool")',
            'import subprocess\nsubprocess.run(["esmvaltool", "run", "recipe.yml"])',
            'from os import system as launch\nlaunch("esmvaltool run recipe.yml")',
            'import os as system\nlaunch = system.system\nlaunch("esmvaltool run recipe.yml")',
            'import os\ngetattr(os, "system")("esmvaltool run recipe.yml")',
            'from .helpers import compute',
            'from pkg_resources import resource_filename\nresource_filename("esmvaltool", "data.csv")',
            'eval("1 + 2")',
        ]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'recipes').mkdir()
            (root / 'diag_scripts').mkdir()
            recipe = 'documentation: {title: Example}\ndiagnostics: {test: {scripts: {plot: {script: plot.py}}}}'
            for source in sources:
                with self.subTest(source=source):
                    with self.assertRaises(ValueError):
                        notebook_conversion.replace_helpers(source)
                    (root / 'diag_scripts/plot.py').write_text(source)
                    result = notebooks.export_notebook(recipe, 'recipe.yml', root / 'recipes')
                    self.assertTrue(any('reference only' in warning for warning in result['warnings']))
                    code = '\n'.join(''.join(cell['source']) for cell in result['notebook']['cells'] if cell['cell_type'] == 'code')
                    self.assert_no_tool_imports(code)
                    self.assertNotIn('main(cfg)', code)
                    self.assertTrue(any(source in ''.join(cell['source']) for cell in result['notebook']['cells']
                                        if cell['cell_type'] == 'markdown'))

    def test_unused_cli_runner_import_is_removed_without_runtime_stub(self):
        converted, helpers = notebook_conversion.replace_helpers('from esmvaltool.diag_scripts.shared import run_diagnostic')
        self.assertEqual(converted, 'pass')
        self.assertEqual(helpers, [])

    def test_helper_source_is_standalone_and_namespace_conflicts_are_rejected(self):
        self.assert_no_tool_imports(notebook_conversion.helper_source())
        for source in ['_nb_iris = None', 'def _nb_save_data():\n    pass', 'import iris as _nb_iris']:
            with self.assertRaisesRegex(ValueError, 'namespace'):
                notebook_conversion.replace_helpers(source)

    def test_docstring_attribution_does_not_create_a_dependency(self):
        source = '\"\"\"Adapted from esmvaltool.diag_scripts.example.\"\"\"\ndef main(cfg):\n    return cfg\n'
        converted, _ = notebook_conversion.replace_helpers(source)
        self.assertEqual(converted, source)

    def test_support_code_contains_only_reachable_definitions(self):
        support = notebook_conversion.helper_source('selection = _nb_select_metadata(records, short_name="tas")')
        self.assertNotIn('import ', support)
        self.assertNotIn('_nb_save_data', support)
        namespace = {}
        exec(support, namespace)
        records = [{'short_name': 'tas'}, {'short_name': 'pr'}, {}]
        self.assertEqual(namespace['_nb_select_metadata'](records, short_name='tas'), records[:1])
        support = notebook_conversion.helper_source('save_figure = _nb_save_figure')
        self.assertIn('class _nb_ProvenanceLogger', support)
        self.assertIn('import yaml', support)
        self.assertNotIn('_nb_select_metadata', support)
        self.assertNotIn('_nb_quickplot', support)

    def test_inlined_plotting_preserves_input_assignment_and_options(self):
        source = '''from esmvaltool.diag_scripts.shared.plot import quickplot as plot
def main(cube, options):
    cube = plot(cube, 'plot')
    second = plot(cube, **options)
    return cube, second
'''
        source, _ = notebook_conversion.replace_helpers(source)
        source = notebook_conversion.inline_simple_helpers(source)
        plotted, saved, figures = [], [], []
        def figure():
            obj = SimpleNamespace(savefig=lambda path: saved.append(path))
            figures.append(obj)
            return obj
        namespace = {'_nb_plt': SimpleNamespace(figure=figure),
                     '_nb_quickplot_module': SimpleNamespace(plot=lambda cube, **kwargs: plotted.append((cube, kwargs)))}
        exec(source, namespace)
        options = {'plot_type': 'plot', 'filename': 'result.png', 'color': 'red'}
        result = namespace['main']('original cube', options)
        self.assertEqual(result, tuple(figures))
        self.assertEqual(plotted, [('original cube', {}), (figures[0], {'color': 'red'})])
        self.assertEqual(saved, ['result.png'])
        self.assertEqual(options['plot_type'], 'plot')
        self.assertNotIn('_nb_quickplot\n', source)

    def test_inlining_keeps_shadowed_complex_and_semicolon_calls_intact(self):
        for body in [
            'def main(plot, cube):\n    plot(cube, "plot")\n',
            'def main(cube):\n    plot(cube.copy(), "plot")\n',
            'def main(cube):\n    plot(cube, "plot"); print(cube)\n',
            'def plot(cube, kind):\n    return cube\ndef main(cube):\n    plot(cube, "plot")\n',
        ]:
            source, _ = notebook_conversion.replace_helpers(
                'from esmvaltool.diag_scripts.shared.plot import quickplot as plot\n' + body)
            self.assertEqual(notebook_conversion.inline_simple_helpers(source), source)

    def test_setup_blocks_optional_tool_loading_and_requires_fresh_kernel(self):
        before_scientific_imports = notebook_cells.SETUP.split('import iris', 1)[0]
        with patch.dict(sys.modules, {'esmvaltool': None}):
            exec(before_scientific_imports, {})
            with self.assertRaises(ModuleNotFoundError):
                __import__('esmvaltool')
        already_loaded = ModuleType('esmvaltool')
        with patch.dict(sys.modules, {'esmvaltool': already_loaded}):
            with self.assertRaisesRegex(RuntimeError, 'fresh kernel'):
                exec(before_scientific_imports, {})
            self.assertIs(sys.modules['esmvaltool'], already_loaded)


if __name__ == '__main__':
    unittest.main()
