import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from esmval_gui.app import library
from esmval_gui.recipes import list_recipes


class RecipeGalleryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.project = Path(temporary.name)
        self.root = self.project / 'esmvaltool' / 'recipes'
        self.root.mkdir(parents=True)
        self.docs = self.project / 'doc' / 'sphinx' / 'source'
        self.env = patch.dict('os.environ', {'ESMVAL_GUI_DOCS_ROOT': str(self.docs)})
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_library_endpoint_includes_title_and_documented_figure(self):
        (self.root / 'recipe_demo.yml').write_text('documentation: {title: "A climate analysis"}\ndiagnostics: {}\n')
        figures = self.docs / 'recipes' / 'figures'
        figures.mkdir(parents=True)
        (figures / 'map.png').write_bytes(b'example')
        (self.docs / 'recipes' / 'recipe_demo.rst').write_text(
            'Demo\n====\n\n.. figure:: /recipes/figures/map.png\n\n   A temperature map.\n')
        with patch('esmval_gui.recipes.available_recipe_root', return_value=self.root):
            item = library(query='')['recipes'][0]
        self.assertEqual(item['title'], 'A climate analysis')
        self.assertEqual(item['path'], 'recipe_demo.yml')
        self.assertEqual(item['figure']['url'], '/api/docs-figure/recipes/figures/map.png')
        self.assertEqual(item['figure']['caption'], 'A temperature map.')
        self.assertNotIn('figure', list_recipes(self.root)[0])

    def test_missing_docs_and_invalid_yaml_keep_recipes_browsable(self):
        for name, content in [('missing_title', 'diagnostics: {}'),
                              ('broken_yaml', 'documentation: [invalid'),
                              ('wrong_title', 'documentation: {title: [not, text]}')]:
            (self.root / f'recipe_{name}.yml').write_text(content)
        items = list_recipes(self.root, include_gallery=True)
        self.assertEqual(len(items), 3)
        for item in items:
            self.assertEqual(item['title'], Path(item['name']).stem.removeprefix('recipe_').replace('_', ' '))
            self.assertIsNone(item['figure'])

    def test_gallery_title_refreshes_when_recipe_changes(self):
        path = self.root / 'recipe_demo.yml'
        path.write_text('documentation: {title: First}\n')
        self.assertEqual(list_recipes(self.root)[0]['title'], 'First')
        path.write_text('documentation: {title: A revised title}\n')
        self.assertEqual(list_recipes(self.root)[0]['title'], 'A revised title')

    def test_identical_copies_share_fingerprint_but_keep_their_paths(self):
        source = 'documentation: {title: Same title}\ndiagnostics: {}\n'
        (self.root / 'recipe_demo.yml').write_text(source)
        copies = self.root / 'collection'
        copies.mkdir()
        (copies / 'recipe_demo.yml').write_text(source)
        (self.root / 'recipe_variant.yml').write_text(source + 'datasets: []\n')
        items = {item['path']: item for item in list_recipes(self.root, include_gallery=True)}
        self.assertEqual(len(items), 3)
        original = items['recipe_demo.yml']['content_sha256']
        self.assertTrue(original)
        self.assertEqual(original, items['collection/recipe_demo.yml']['content_sha256'])
        self.assertNotEqual(original, items['recipe_variant.yml']['content_sha256'])
        (copies / 'recipe_demo.yml').write_text(source + 'datasets: [{dataset: ACCESS-ESM1-5}]\n')
        revised = {item['path']: item for item in list_recipes(self.root)}
        self.assertNotEqual(original, revised['collection/recipe_demo.yml']['content_sha256'])
