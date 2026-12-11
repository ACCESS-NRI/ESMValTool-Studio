import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pydantic import ValidationError
from esmval_gui import app, run_defaults, recipes
from esmval_gui.remote import RemoteSettings


class RunDefaultsTests(unittest.TestCase):
    def test_partial_profile_stays_partial_and_account_scoped(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / 'one'
            self.assertEqual(run_defaults.read(state), {})
            run_defaults.save(state, RemoteSettings(project='tm70', config_dir='/home/demo/config'))
            self.assertEqual(run_defaults.read(state), {'project': 'tm70', 'config_dir': '/home/demo/config'})
            self.assertEqual(run_defaults.read(Path(directory) / 'two'), {})
            if os.name == 'posix':
                self.assertEqual((state / 'run-defaults.json').stat().st_mode & 0o777, 0o600)

    def test_saved_preferences_are_returned_at_startup_and_validate(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(app, 'STATE', Path(directory)):
            app.save_run_defaults(RemoteSettings(project='tm70'))
            self.assertEqual(app.health()['run_defaults']['project'], 'tm70')
            with self.assertRaises(ValidationError):
                RemoteSettings(project='bad\n#PBS')
            self.assertEqual(run_defaults.read(Path(directory)), {'project': 'tm70'})

    def test_demo_is_bounded_and_has_no_missing_recipe_structure(self):
        demo = app.demo_recipe()
        recipe = recipes.parse_recipe(demo['yaml'])
        self.assertEqual(len(recipe['datasets']), 1)
        self.assertEqual(recipe['datasets'][0]['project'], 'CMIP6')
        self.assertEqual(recipe['diagnostics']['map']['variables']['tas']['timerange'], '2000/P1M')
        self.assertEqual(recipes.summarize(demo['yaml'])['messages'], [])
        self.assertEqual(demo['resource_profile_path'], 'examples/recipe_python.yml')


if __name__ == '__main__':
    unittest.main()
