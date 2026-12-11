import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from esmval_gui import app, custom_diagnostics as custom, recipes, script_editor, scripts_catalogue


class CustomDiagnosticTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.copies = self.base / 'copies'
        self.source = '''# Preserve this recipe
datasets:
  - {dataset: Example, project: CMIP6, exp: historical, ensemble: r1i1p1f1, timerange: '2000/2001'}
preprocessors:
  annual:
    annual_statistics: {operator: mean}
diagnostics:
  original:
    variables:
      tas: {mip: Amon, preprocessor: annual} # Keep preparation
    scripts:
      plot: {script: original.py, ancestors: [tas]}
'''
        self.code = custom.TEMPLATE.replace('raise NotImplementedError("Replace calculate() with your analysis")', 'return cube.copy()')
        self.values = dict(source=self.source, diagnostic='my_analysis', script_name='calculate',
                           description='A custom calculation', code=self.code, parameters={'scale': 2, 'label': '2', 'enabled': True, 'bounds': [0, 10]},
                           input_mode='existing', ancestors=['original/tas'], variable=None)

    def review(self, **overrides):
        return custom.review(**{**self.values, **overrides})

    def create(self, **overrides):
        return custom.create(**{**self.values, **overrides}, root=None, copies_root=self.copies)

    def test_review_is_read_only_and_create_is_one_edit_with_exact_source_and_types(self):
        preview = self.review()
        self.assertTrue(preview['can_create'])
        self.assertFalse(self.copies.exists())
        result = self.create()
        path = Path(result['script_path'])
        self.assertTrue(path.is_relative_to(self.copies))
        self.assertEqual(path.read_text(), self.code)
        self.assertIn('# Preserve this recipe', result['yaml'])
        self.assertIn('# Keep preparation', result['yaml'])
        old, new = result['summary']['model']['scripts']
        self.assertEqual(old['path'], 'original.py')
        self.assertEqual(old['ancestors'], ['original/tas'])
        self.assertEqual(new['ancestors'], ['original/tas'])
        self.assertEqual(new['parameters'], self.values['parameters'])
        read = scripts_catalogue.read_source(None, str(path), self.copies)
        self.assertEqual(read['origin_path'], 'custom_diagnostics/my_analysis/calculate.py')
        edited = script_editor.edit(result['yaml'], 'my_analysis', 'calculate', self.code + '# edit\n',
                                    self.values['parameters'], None, self.copies)
        self.assertNotEqual(edited['script_path'], str(path))
        self.assertEqual(path.read_text(), self.code, 'Original revision remains available to undo')

    def test_code_is_never_imported_or_executed(self):
        sentinel = self.base / 'executed'
        code = f'from pathlib import Path\nPath({str(sentinel)!r}).write_text("executed")\n'
        self.assertTrue(self.review(code=code)['can_create'])
        self.create(code=code)
        self.assertFalse(sentinel.exists())

    def test_syntax_and_placeholders_block_creation_before_writing(self):
        for code in ('', 'def broken(', 'return 42', 'def f(a, a): pass', custom.TEMPLATE,
                     'x = "\x00"', '#' * 512001, '# é' * 200000):
            with self.subTest(code=code[:50]):
                result = self.review(code=code)
                self.assertFalse(result['can_create'])
                with self.assertRaises(ValueError):
                    self.create(code=code)
                self.assertFalse(self.copies.exists())

    def test_interface_checks_use_code_not_comments_and_allow_alternative_interfaces(self):
        checks = self.review(code='# run_diagnostic __main__ input_data save_data\nprint("hello")')['checks']
        self.assertEqual(len([item for item in checks if item['level'] == 'warning']), 4)
        self.assertTrue(self.review(code='print("alternate implementation")')['can_create'])
        aliased = self.code.replace('import run_diagnostic, save_data', 'import run_diagnostic as run, save_data as save').replace('with run_diagnostic()', 'with run()').replace('        save_data(', '        save(')
        self.assertFalse(any(item['level'] == 'warning' for item in self.review(code=aliased)['checks']))

    def test_new_variable_inherits_datasets_and_named_preprocessing(self):
        result = self.create(input_mode='new', ancestors=[], variable={
            'name': 'temperature', 'short_name': 'tas', 'mip': 'Amon', 'preprocessor': 'annual'})
        group = result['summary']['model']['groups'][-1]
        self.assertEqual(group['profile'], 'annual')
        self.assertEqual(len(group['inputs']), 1)
        self.assertEqual(result['summary']['model']['scripts'][-1]['ancestors'], ['my_analysis/temperature'])

    def test_no_inputs_is_explicit_and_missing_datasets_are_advisory(self):
        result = self.create(input_mode='none', ancestors=[])
        self.assertEqual(result['summary']['model']['scripts'][-1]['ancestor_patterns'], [])
        preview = self.review(source='diagnostics: {}\n', input_mode='new', ancestors=[], variable={
            'name': 'temperature', 'short_name': 'tas', 'mip': 'Amon', 'preprocessor': 'default'})
        self.assertTrue(any(item['label'] == 'Input datasets' for item in preview['checks']))

    def test_bad_names_duplicate_diagnostics_and_invalid_connections_do_not_write(self):
        invalid = [dict(diagnostic='../escape'), dict(script_name='/tmp/escape'), dict(diagnostic='original'),
                   dict(ancestors=[]), dict(ancestors=['original/plot']), dict(ancestors=['missing/tas']),
                   dict(ancestors=['original/tas', 'original/tas']), dict(input_mode='none'),
                   dict(parameters={'script': 'outside.py'}), dict(parameters={'input_data': {}}),
                   dict(parameters={'value': float('nan')}), dict(description=' '),
                   dict(source='diagnostics:\n  a: {}\n  a: {}\n')]
        for values in invalid:
            with self.subTest(values=values), self.assertRaises(ValueError):
                self.create(**values)
            self.assertFalse(self.copies.exists())
        for variable in ({'name': 'calculate', 'short_name': 'tas', 'mip': 'Amon', 'preprocessor': 'default'},
                         {'name': 'tas', 'short_name': 'tas', 'mip': 'Amon', 'preprocessor': 'missing'}):
            with self.assertRaises(ValueError):
                self.create(input_mode='new', ancestors=[], variable=variable)

    def test_aliases_are_not_modified_and_wildcard_changes_are_visible(self):
        source = self.source.replace('diagnostics:\n', 'diagnostics: &diagnostics\n') + 'saved_diagnostics: *diagnostics\n'
        result = self.create(source=source)
        _, parsed = recipes._editable(result['yaml'])
        self.assertNotIn('my_analysis', parsed['saved_diagnostics'])
        source = self.source.replace('ancestors: [tas]', 'ancestors: ["*/temperature"]')
        # A pre-existing unmatched pattern is itself an error and must be fixed first.
        with self.assertRaises(ValueError):
            self.create(source=source)
        source = self.source.replace('ancestors: [tas]', 'ancestors: ["*/tas"]')
        reviewed = self.review(source=source, input_mode='new', ancestors=[], variable={
            'name': 'tas', 'short_name': 'tas', 'mip': 'Amon', 'preprocessor': 'default'})
        self.assertTrue(any(item['label'] == 'Existing wildcard connections' for item in reviewed['checks']))

    def test_save_failure_removes_partial_revision(self):
        with patch.object(Path, 'write_text', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.create()
        self.assertEqual(list(self.copies.iterdir()), [])

    def test_wildcard_characters_cannot_silently_connect_extra_inputs(self):
        source = self.source.replace('tas: {mip:', '"t*": {mip:').replace('ancestors: [tas]', 'ancestors: ["t*"]')
        source = source.replace('    scripts:', '      tas: {mip: Amon}\n    scripts:')
        with self.assertRaisesRegex(ValueError, 'wildcard'):
            self.create(source=source, ancestors=['original/t*'])
        self.assertFalse(self.copies.exists())

    def test_api_revalidates_create_and_maps_errors(self):
        values = dict(self.values)
        values['yaml'] = values.pop('source')
        body = app.CustomDiagnostic(**values)
        with patch.object(app, 'script_copies_root', return_value=self.copies), patch.object(recipes, 'available_recipe_root', return_value=None):
            self.assertTrue(app.review_custom_diagnostic(body)['can_create'])
            bad = body.model_copy(update={'code': 'def invalid('})
            with self.assertRaises(HTTPException) as caught:
                app.create_custom_diagnostic(bad)
            self.assertEqual(caught.exception.status_code, 400)
            self.assertFalse(self.copies.exists())
            self.assertTrue(Path(app.create_custom_diagnostic(body)['script_path']).exists())


if __name__ == '__main__':
    unittest.main()
