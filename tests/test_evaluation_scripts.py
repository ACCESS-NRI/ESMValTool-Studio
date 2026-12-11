import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from esmval_gui import app, evaluations, recipes, remote, scripts_catalogue


class EvaluationScriptTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.library = self.root / 'recipes'
        self.library.mkdir()
        self.state = self.root / 'state'
        self.custom = self.root / 'custom' / 'diagnostic.py'
        self.custom.parent.mkdir()
        self.code = '"""Custom evaluation method."""\nprint("original")\n'
        self.custom.write_text(self.code)
        self.source = f'diagnostics:\n  example:\n    scripts:\n      plot:\n        script: {self.custom}\n        threshold: 2\n'
        (self.library / 'recipe.yml').write_text(self.source)
        for patcher in (patch.object(app, 'STATE', self.state),
                        patch.object(recipes, 'available_recipe_root', return_value=self.library),
                        patch.dict(os.environ, {'ESMVAL_GUI_SCRIPT_COPIES_DIR': str(self.state / 'copies')})):
            patcher.start()
            self.addCleanup(patcher.stop)
        block = evaluations.save_block(self.state, evaluations.BlockInput(
            name='Custom diagnostics', recipe_paths=['recipe.yml'], output_dir='/scratch/ab12/outputs'))
        self.run = evaluations.create_run(self.state, block['id'], remote.RemoteSettings(project='ab12'))

    def read(self, path=None, index=0):
        return app.script_source(str(path or self.custom), self.run['id'], index)

    def edit(self, source=None, code=None):
        return app.edit_script(app.ScriptEdit(yaml=source or self.source, diagnostic='example', name='plot',
            source=code or self.code + '# edited\n', parameters={'threshold': 3},
            evaluation_run_id=self.run['id'], evaluation_item_index=0))

    @patch.object(app, 'monitor_user', return_value='tester')
    def test_snapshot_authorizes_only_its_exact_custom_script(self, monitor):
        result = self.read()
        self.assertEqual(result['source'], self.code)
        self.assertEqual(result['documentation'], 'Custom evaluation method.')
        self.assertTrue(result['external_reference'])
        self.assertTrue(result['highlighted_lines'])
        self.assertEqual(result['origin_path'], 'diagnostic.py')
        monitor.assert_called_once()
        sibling = self.custom.with_name('unrelated.py')
        sibling.write_text('private = 1\n')
        alias = self.custom.with_name('alias.py')
        alias.symlink_to(self.custom)
        for path in (sibling, alias, str(self.custom.parent) + '/../custom/diagnostic.py'):
            with self.subTest(path=path), self.assertRaises(HTTPException) as error:
                self.read(path)
            self.assertEqual(error.exception.status_code, 400)
        with self.assertRaises(HTTPException) as error:
            app.script_source(str(self.custom))
        self.assertEqual(error.exception.status_code, 400)

    @patch.object(app, 'monitor_user', return_value='tester')
    def test_edits_create_revisions_and_preserve_snapshot_and_external_file(self, _monitor):
        snapshot = evaluations.read_source(self.state, self.run['id'], 0)
        result = self.edit()
        copied = Path(result['script_path'])
        self.assertTrue(copied.is_relative_to(app.script_copies_root()))
        self.assertEqual(copied.read_text(), self.code + '# edited\n')
        self.assertEqual(self.custom.read_text(), self.code)
        self.assertEqual(evaluations.read_source(self.state, self.run['id'], 0), snapshot)
        self.assertEqual(result['summary']['model']['scripts'][0]['parameters']['threshold'], 3)
        revision = self.edit(result['yaml'], self.code + '# second revision\n')
        self.assertNotEqual(revision['script_path'], str(copied))
        self.assertEqual(copied.read_text(), self.code + '# edited\n')
        self.assertTrue(app.script_source(revision['script_path'])['local_copy'])

    @patch.object(app, 'monitor_user', return_value='tester')
    def test_browser_yaml_cannot_authorize_an_unrelated_script(self, _monitor):
        unrelated = self.custom.with_name('unrelated.py')
        unrelated.write_text(self.code)
        with self.assertRaises(HTTPException) as error:
            self.edit(self.source.replace(str(self.custom), str(unrelated)))
        self.assertEqual(error.exception.status_code, 400)
        self.assertFalse(app.script_copies_root().exists())

    def test_run_access_is_checked_before_reading_the_snapshot_or_script(self):
        with patch.dict(os.environ, {'ESMVAL_GUI_DEPLOYMENT': ''}), \
                patch.object(evaluations, 'referenced_scripts') as references, \
                patch.object(scripts_catalogue, 'read_source') as read:
            for action in (self.read, self.edit):
                with self.assertRaises(HTTPException) as error:
                    action()
                self.assertEqual(error.exception.status_code, 403)
            references.assert_not_called()
            read.assert_not_called()

    @patch.object(app, 'monitor_user', return_value='tester')
    def test_missing_context_removed_items_and_tampered_snapshots_are_rejected(self, _monitor):
        for run_id, index in ((self.run['id'], None), (None, 0), (self.run['id'], 99)):
            with self.subTest(run_id=run_id, index=index), self.assertRaises(HTTPException):
                app.script_source(str(self.custom), run_id, index)
        snapshot = evaluations._source_path(self.state, self.run['id'], 0)
        snapshot.write_text(self.source + '# changed\n')
        with self.assertRaises(HTTPException) as error:
            self.read()
        self.assertEqual(error.exception.status_code, 400)
        snapshot.write_text(self.source)
        evaluations.remove_run_item(self.state, self.run['id'], 0)
        with self.assertRaises(HTTPException) as error:
            self.read()
        self.assertEqual(error.exception.status_code, 404)

    @patch.object(app, 'monitor_user', return_value='tester')
    def test_missing_or_unreadable_custom_script_returns_an_actionable_error(self, _monitor):
        with patch.object(Path, 'open', side_effect=PermissionError('unreadable')):
            # Isolate file permissions from the already verified snapshot read.
            with patch.object(evaluations, 'referenced_scripts', return_value=frozenset({str(self.custom)})):
                with self.assertRaises(HTTPException) as error:
                    self.read()
        self.assertEqual(error.exception.status_code, 400)
        self.assertIn('permissions', error.exception.detail)
        self.custom.unlink()
        with self.assertRaises(HTTPException) as error:
            self.read()
        self.assertEqual(error.exception.status_code, 404)
        self.assertIn('ARE Storage', error.exception.detail)

    @patch.object(app, 'monitor_user', return_value='tester')
    def test_external_scripts_keep_size_and_text_validation(self, _monitor):
        for content, message in ((b'x' * (scripts_catalogue.MAX_SOURCE_BYTES + 1), 'too large'),
                                 (b'\xff', 'UTF-8')):
            self.custom.write_bytes(content)
            with self.assertRaises(HTTPException) as error:
                self.read()
            self.assertEqual(error.exception.status_code, 400)
            self.assertIn(message, error.exception.detail)
