import tempfile
import unittest
from pathlib import Path

from esmval_gui import recipes, script_editor, scripts_catalogue, notebooks


class ScriptEditorTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name).resolve()
        self.root = base / 'recipes'; self.root.mkdir()
        self.scripts = base / 'diag_scripts' / 'example'; self.scripts.mkdir(parents=True)
        self.copies = base / 'copies'
        self.code = '"""A local diagnostic."""\nprint("Original")\n'
        (self.scripts / 'plot.py').write_text(self.code)
        self.yaml = '''# Keep recipe comments
diagnostics:
  first:
    scripts:
      plot: &shared
        script: example/plot.py
        ancestors: []
        count: 2  # keep this
        nested: {enabled: true, bounds: [0, 10]}
  second:
    scripts:
      plot: *shared
'''

    def edit(self, source=None, code=None, parameters=None):
        return script_editor.edit(source or self.yaml, 'first', 'plot', code,
                                  parameters if parameters is not None else {'count': 2, 'nested': {'enabled': True, 'bounds': [0, 10]}},
                                  self.root, self.copies)

    def test_copy_updates_only_selected_task_and_keeps_original_and_previous_revisions(self):
        code = self.code.replace('Original', 'Edited')
        result = self.edit(code=code)
        path = Path(result['script_path'])
        self.assertTrue(path.is_relative_to(self.copies))
        self.assertEqual(path.parts[-2:], ('example', 'plot.py'))
        self.assertEqual(path.read_text(), code)
        self.assertEqual((self.scripts / 'plot.py').read_text(), self.code)
        model = result['summary']['model']
        self.assertEqual(model['scripts'][1]['path'], 'example/plot.py')
        self.assertIn('# Keep recipe comments', result['yaml'])
        self.assertIn('# keep this', result['yaml'])
        loaded = scripts_catalogue.read_source(self.root, str(path), self.copies)
        self.assertTrue(loaded['local_copy'])
        self.assertEqual(loaded['origin_path'], 'example/plot.py')
        revision = self.edit(result['yaml'], code=code + '# Next revision\n')
        self.assertNotEqual(revision['script_path'], str(path))
        self.assertEqual(path.read_text(), code, 'Undo must retain the old source revision')

    def test_parameter_only_changes_preserve_types_connections_and_other_tasks(self):
        params = {'count': 3, 'nested': {'enabled': False, 'bounds': [1, 9]}, 'label': '42', 'optional': None}
        result = self.edit(parameters=params)
        self.assertFalse(result['created_copy'])
        self.assertFalse(self.copies.exists())
        first, second = result['summary']['model']['scripts']
        self.assertEqual(first['parameters'], params)
        self.assertEqual(first['ancestor_patterns'], [])
        self.assertEqual(second['parameters']['count'], 2)

    def test_invalid_code_or_reserved_parameters_leave_no_copy(self):
        for code, parameters in [('def invalid(', None), (None, {'script': 'outside.py'}), (None, {'ancestors': []})]:
            with self.subTest(code=code, parameters=parameters), self.assertRaises(ValueError):
                self.edit(code=code, parameters=parameters)
        self.assertFalse(self.copies.exists())

    def test_copy_reader_does_not_allow_other_files_or_symlink_escape(self):
        outside = self.root.parent / 'secret.py'; outside.write_text('secret')
        self.copies.mkdir()
        (self.copies / 'escape.py').symlink_to(outside)
        for path in [str(outside), str(self.copies / 'escape.py'), '../secret.py']:
            with self.subTest(path=path), self.assertRaises(ValueError):
                scripts_catalogue.read_source(self.root, path, self.copies)

    def test_notebook_includes_the_edited_source(self):
        result = self.edit(code=self.code + '# CUSTOM REVISION\n')
        exported = notebooks.export_notebook(result['yaml'], 'edited.yml', self.root, self.copies)
        self.assertIn('CUSTOM REVISION', str(exported))

    def test_ncl_and_r_can_be_copied_without_execution(self):
        for filename, code in [('plot.ncl', 'begin\nend\n'), ('plot.R', 'x <- 1\n')]:
            (self.scripts / filename).write_text(code)
            source = self.yaml.replace('plot.py', filename)
            result = self.edit(source, code=code + '\n')
            self.assertEqual(Path(result['script_path']).read_text(), code + '\n')
