import copy
import unittest

from esmval_gui.notebook_datasets import automatic_supplementaries, definitions


class NotebookDatasetTests(unittest.TestCase):
    def test_scoped_facets_and_supplementary_overrides_do_not_mutate_recipe(self):
        recipe = {
            'datasets': [{'project': 'CMIP6', 'dataset': 'A', 'exp': 'historical',
                          'start_year': 1980, 'end_year': 1990,
                          'supplementary_variables': [{'short_name': 'areacella', 'ensemble': 'r2i1p1f1'}]}],
            'diagnostics': {'temperature': {
                'additional_datasets': [{'project': 'obs4mips', 'dataset': 'B', 'timerange': '2000/2010'}],
                'variables': {'temperature': {
                    'short_name': 'tas', 'exp': 'piControl', 'preprocessor': 'mean',
                    'supplementary_variables': [{'short_name': 'areacella', 'mip': 'fx', 'ensemble': '*'},
                                                {'short_name': 'sftlf', 'skip': True}],
                    'additional_datasets': [{'project': 'OBS', 'dataset': 'C', 'timerange': '2001/2002'}],
                }},
            }, 'other': {'variables': {'pr': None}}},
        }
        before = copy.deepcopy(recipe)
        result = definitions(recipe)
        self.assertEqual(recipe, before)
        self.assertEqual([item['facets']['dataset'] for item in result], ['A', 'B', 'C', 'A'])
        first = result[0]
        self.assertEqual(first['facets']['timerange'], '1980/1990')
        self.assertEqual(first['facets']['exp'], 'historical')
        self.assertEqual(first['facets']['short_name'], 'tas')
        self.assertEqual(first['facets']['variable_group'], 'temperature')
        self.assertNotIn('start_year', first['facets'])
        self.assertNotIn('supplementary_variables', first['facets'])
        self.assertEqual(first['supplementaries'][0],
                         {'short_name': 'areacella', 'mip': 'fx', 'ensemble': 'r2i1p1f1'})
        self.assertEqual(result[1]['facets']['project'], 'obs4MIPs')
        self.assertEqual(result[1]['facets']['exp'], 'piControl')
        self.assertEqual(result[3]['facets']['short_name'], 'pr')
        self.assertEqual(result[3]['facets']['preprocessor'], 'default')

    def test_automatic_weights_are_serializable_and_disabled_steps_are_ignored(self):
        self.assertEqual(automatic_supplementaries({'mean': {
            'area_statistics': {'operator': 'mean'}, 'mask_landsea': False,
            'weighting_landsea_fraction': {'area_type': 'land'},
        }}), {'mean': [['areacella', 'areacello'], ['sftlf', 'sftof']]})

    def test_incomplete_or_conflicting_years_fail_clearly(self):
        for facets in ({'start_year': 2000}, {'timerange': '2000/2001', 'start_year': 2000, 'end_year': 2001}):
            with self.subTest(facets=facets), self.assertRaisesRegex(ValueError, 'timerange'):
                definitions({'datasets': [facets], 'diagnostics': {'test': {'variables': {'tas': None}}}})


if __name__ == '__main__':
    unittest.main()
