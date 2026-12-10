import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from esmval_gui.app import library
from esmval_gui.recipes import list_recipes, library_recipe_info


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

    def test_library_query_matches_yaml_title_words_and_file_paths(self):
        (self.root / 'recipe_russell18jgr.yml').write_text(
            'documentation:\n  title: >\n    Southern Ocean\n    Metrics\n')
        (self.root / 'recipe_arctic.yml').write_text('documentation: {title: Arctic Ocean Metrics}\n')
        with patch('esmval_gui.recipes.available_recipe_root', return_value=self.root):
            for query in ['  METRICS   southern ', 'russell18jgr.yml']:
                with self.subTest(query=query):
                    self.assertEqual([(item['title'], item['path']) for item in library(query=query)['recipes']],
                                     [('Southern Ocean Metrics', 'recipe_russell18jgr.yml')])
            self.assertEqual(library(query='southern arctic')['recipes'], [])

    def test_documentation_returns_all_figures_with_exact_caption_numbers(self):
        (self.root / 'recipe_demo.yml').write_text('diagnostics: {}\n')
        figures = self.docs / 'recipes' / 'figures'
        figures.mkdir(parents=True)
        for name in ['one', 'ten', 'three_a', 'unnumbered']:
            (figures / f'{name}.png').write_bytes(b'example')
        (self.docs / 'recipes' / 'recipe_demo.rst').write_text(
            'Demo\n====\n\n'
            '.. figure:: /recipes/figures/one.png\n\n   Figure 1: Wind stress.\n\n'
            '.. figure:: /recipes/figures/ten.png\n\n   Figure 10: Temperature.\n\n'
            '.. figure:: /recipes/figures/three_a.png\n\n   Figure 3a: Front position.\n\n'
            '.. figure:: /recipes/figures/unnumbered.png\n\n   Mean over 10 years.\n\n'
            '.. figure:: /recipes/figures/missing.png\n\n   Figure 2: Missing file.\n\n'
            '.. figure:: https://example.com/remote.png\n\n   Remote.\n')
        info = library_recipe_info(self.root, 'recipe_demo.yml')
        self.assertEqual([item['figure_id'] for item in info['figures']], ['1', '10', '3a', None])
        self.assertTrue(all(item['scope'] == 'recipe' for item in info['figures']))
        self.assertEqual(info['figure']['url'], info['figures'][0]['url'])

    def test_shared_documentation_figures_are_not_assigned_to_each_recipe(self):
        (self.root / 'recipe_demo.yml').write_text('diagnostics: {}\n')
        figures = self.docs / 'recipes' / 'figures'
        figures.mkdir(parents=True)
        (figures / 'shared.png').write_bytes(b'example')
        (self.docs / 'recipes' / 'collection.rst').write_text(
            'Recipes: recipe_demo.yml, recipe_other.yml\n\n'
            '.. figure:: /recipes/figures/shared.png\n\n   Figure 1: A shared example.\n')
        info = library_recipe_info(self.root, 'recipe_demo.yml')
        self.assertEqual(info['figures'][0]['scope'], 'documentation')

    def test_front_examples_use_verified_script_links_and_preserve_source_captions(self):
        (self.root / 'recipe_russell18jgr.yml').write_text('diagnostics: {}\n')
        figures = self.docs / 'recipes' / 'figures' / 'russell18jgr'
        figures.mkdir(parents=True)
        (figures / 'Fig3_Subantarctic-Fronts.png').write_bytes(b'example')
        (figures / 'Fig3_Polar-Front.png').write_bytes(b'example')
        (self.docs / 'recipes' / 'recipe_russell18jgr.rst').write_text(
            '.. figure:: /recipes/figures/russell18jgr/Fig3_Subantarctic-Fronts.png\n\n   Figure 3b: Polar Front.\n\n'
            '.. figure:: /recipes/figures/russell18jgr/Fig3_Polar-Front.png\n\n   Figure 3a: Subantarctic Front.\n')
        info = library_recipe_info(self.root, 'recipe_russell18jgr.yml')
        first, second = info['figures']
        self.assertEqual(first['scripts'], ['russell18jgr/russell18jgr-fig3b.ncl'])
        self.assertIn('Subantarctic', first['caption'])
        self.assertIn('Polar', first['documentation_caption'])
        self.assertEqual(second['scripts'], ['russell18jgr/russell18jgr-fig3b-2.ncl'])
        self.assertIn('Polar', second['caption'])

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
