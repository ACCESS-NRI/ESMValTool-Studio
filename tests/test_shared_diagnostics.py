import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from esmval_gui import app, shared_diagnostics as diagnostics, shared_spaces as shared


@unittest.skipUnless(os.name == 'posix', 'Reading published archives uses ARE POSIX file descriptors')
class SharedDiagnosticTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.state = self.root / 'reader-state'
        self.space = shared.save_space(self.state, shared.SpaceInput(name='Shared', path=str(self.root)))
        self.identifier = '0123456789abcdef'
        self.bundle = self.root / ('studio-' + self.identifier)
        self.bundle.mkdir()
        self.write(self.bundle / shared.MANIFEST, {'format': shared.BLOCK_FORMAT, 'id': self.identifier,
            'items': [{'path': 'recipe.yml', 'status': 'passed', 'has_outputs': True},
                      {'path': 'blocked.yml', 'status': 'blocked', 'has_outputs': False}]})
        self.code = b'"""Published diagnostic."""\nprint("archive, never execute")\n'
        self.archive = self.root / 'diagnostic-sources'
        (self.archive / 'custom').mkdir(parents=True)
        (self.archive / 'custom/plot.py').write_bytes(self.code)
        self.entry = {'diagnostic': 'compare', 'task': 'plot', 'declared_script': '/private/campaign/plot.py',
                      'source': 'custom/plot.py', 'sha256': hashlib.sha256(self.code).hexdigest()}
        self.mapping = [{'block_id': self.identifier, 'index': index, 'recipe_path': path, 'scripts': [self.entry]}
                        for index, path in enumerate(['recipe.yml', 'blocked.yml'])]
        self.write(self.archive / 'recipes.json', self.mapping)

    def write(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value))

    def read(self, index=0, script=0):
        return diagnostics.source(self.state, self.space['id'], self.identifier, index, script, None)

    def test_reader_can_view_published_code_without_outputs_or_private_history(self):
        with patch.object(app, 'STATE', self.state), patch.object(app, 'shared_user', return_value='reader'), \
                patch.object(app, 'monitor_user', side_effect=AssertionError('Private run access is forbidden')):
            listing = app.shared_diagnostic_list(self.space['id'], self.identifier, 1)
            self.assertEqual(listing['scripts'][0]['path'], '/private/campaign/plot.py')
            result = app.shared_diagnostic_source(self.space['id'], self.identifier, 1, 0)
            self.assertEqual(result['source'], self.code.decode())
            self.assertTrue(result['archived'])
            self.assertIn('checksum verified', result['provenance'])
            self.assertTrue(result['highlighted_lines'])

    def test_per_recipe_archive_takes_precedence_and_never_runs_code(self):
        local = self.bundle / 'items/0/output/diagnostic-source'
        self.write(local / 'scripts.json', self.mapping[0])
        (local / 'custom').mkdir()
        (local / 'custom/plot.py').write_bytes(self.code)
        (self.archive / 'custom/plot.py').unlink()
        self.assertEqual(self.read()['source'], self.code.decode())

    def test_parameters_come_from_the_matching_intact_published_recipe(self):
        recipe = json.dumps({'diagnostics': {'compare': {'scripts': {'plot': {
            'script': self.entry['declared_script'], 'threshold': 2, 'ancestors': ['input']}}}}})
        (self.bundle / 'recipes').mkdir()
        snapshot = self.bundle / 'recipes/0.yml'; snapshot.write_text(recipe)
        self.write(self.bundle / 'recipe-block.json', {'recipes': [{'path': 'recipe.yml', 'source': 'recipes/0.yml',
            'sha256': hashlib.sha256(recipe.encode()).hexdigest()}]})
        result = diagnostics.listing(self.state, self.space['id'], self.identifier, 0)
        self.assertEqual(result['scripts'][0]['parameters'], {'threshold': 2})
        snapshot.write_text(recipe + '\n')
        with self.assertRaisesRegex(ValueError, 'checksum'):
            diagnostics.listing(self.state, self.space['id'], self.identifier, 0)

    def test_changed_code_wrong_recipe_and_invalid_script_indices_are_rejected(self):
        (self.archive / 'custom/plot.py').write_text('different code')
        with self.assertRaisesRegex(ValueError, 'checksum'):
            self.read()
        (self.archive / 'custom/plot.py').write_bytes(self.code)
        for index, script in [(-1, 0), (2, 0), (0, -1), (0, 1)]:
            with self.subTest(index=index, script=script), self.assertRaises(FileNotFoundError):
                self.read(index, script)
        self.write(self.bundle / 'items/0/output/diagnostic-source/scripts.json', self.mapping[1])
        with self.assertRaisesRegex(ValueError, 'different recipe'):
            self.read()

    def test_shared_metadata_cannot_escape_the_archive_or_follow_symlinks(self):
        secret = self.root / 'private.py'
        secret.write_bytes(self.code)
        (self.archive / 'link.py').symlink_to(secret)
        (self.archive / 'linked').symlink_to(self.root, target_is_directory=True)
        for path in [str(secret), '../private.py', 'link.py', 'linked/private.py']:
            self.entry['source'] = path
            self.write(self.archive / 'recipes.json', self.mapping)
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.read()

    def test_missing_and_oversized_archives_return_clear_errors(self):
        with patch.object(diagnostics.scripts_catalogue, 'MAX_SOURCE_BYTES', 5):
            with self.assertRaisesRegex(ValueError, 'size limit'):
                self.read()
        (self.archive / 'recipes.json').unlink()
        with self.assertRaisesRegex(FileNotFoundError, 'not included'):
            self.read()

    def test_recipe_only_fallback_is_labelled_current_and_rejects_external_references(self):
        (self.archive / 'recipes.json').unlink()
        library = self.root / 'recipes'; library.mkdir()
        installed = self.root / 'diag_scripts'; installed.mkdir()
        (installed / 'plot.py').write_bytes(self.code)
        def snapshot(path):
            recipe = f'diagnostics:\n  example:\n    scripts:\n      plot: {{script: {path}}}\n'
            (self.bundle / 'recipes').mkdir(exist_ok=True)
            (self.bundle / 'recipes/0.yml').write_text(recipe)
            self.write(self.bundle / 'recipe-block.json', {'recipes': [{'path': 'recipe.yml', 'source': 'recipes/0.yml',
                'sha256': hashlib.sha256(recipe.encode()).hexdigest()}]})
        snapshot('plot.py')
        result = diagnostics.source(self.state, self.space['id'], self.identifier, 0, 0, library)
        self.assertIn('Current installed', result['provenance'])
        snapshot(str(installed / 'plot.py'))
        with self.assertRaisesRegex(FileNotFoundError, 'not included'):
            diagnostics.source(self.state, self.space['id'], self.identifier, 0, 0, library)


class SharedDiagnosticAccessTests(unittest.TestCase):
    def test_unauthenticated_or_non_are_reader_cannot_access_sources(self):
        with patch.object(app, 'shared_user', side_effect=HTTPException(403, 'ARE required')), \
                patch.object(diagnostics, 'source') as read:
            with self.assertRaises(HTTPException):
                app.shared_diagnostic_source('space', 'result', 0, 0)
            read.assert_not_called()


if __name__ == '__main__':
    unittest.main()
