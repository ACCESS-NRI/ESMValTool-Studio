import unittest

from esmval_gui.recipes import (delete_node, edit_node, edit_profile, parse_recipe,
                                read_node, set_variable_profile, summarize)
from esmval_gui.notebook_datasets import definitions


SOURCE = '''# Keep this comment
documentation: {title: Model test}
datasets:
  - {dataset: ModelA, project: CMIP6, ensemble: r1i1p1f1, start_year: 1980, end_year: 2000}
  - {dataset: ModelA, project: CMIP6, ensemble: r2i1p1f1, start_year: 1990, end_year: 2010}
preprocessors:
  field: {time_statistics: {operator: mean}}
  scalar: {area_statistics: {operator: mean}}
diagnostics:
  science:
    title: Compare temperature fields
    description: Scientific purpose.
    variables:
      tas: {preprocessor: field, mip: Amon, start_year: 1985, end_year: 2005}
    scripts:
      compute: {script: compute.py, ancestors: [tas], custom_option: {keep: true}}
      plot: {script: plot.py, ancestors: [compute]}
  child:
    scripts:
      report: {script: report.py, ancestors: [science/plot]}
'''


class RecipeModelTests(unittest.TestCase):
    def test_effective_inputs_remain_distinct_and_have_source_origins(self):
        model = summarize(SOURCE)['model']
        self.assertEqual(len(model['inputs']), 2)
        self.assertEqual([item['facets']['start_year'] for item in model['inputs']], [1980, 1990])
        first = model['inputs'][0]
        self.assertEqual(model['sources'][first['origins']['start_year']]['path'], ['datasets', 0, 'start_year'])
        self.assertEqual(model['sources'][first['origins']['mip']]['path'], ['diagnostics', 'science', 'variables', 'tas', 'mip'])
        self.assertEqual(model['sources'][first['source']]['line'], 4)
        notebook = definitions(parse_recipe(SOURCE))
        self.assertEqual([d['facets']['ensemble'] for d in notebook], [d['facets']['ensemble'] for d in model['inputs']])

    def test_science_parameters_and_real_script_dependencies(self):
        model = summarize(SOURCE)['model']
        self.assertEqual(model['diagnostics'][0]['title'], 'Compare temperature fields')
        self.assertEqual(model['scripts'][0]['parameters'], {'custom_option': {'keep': True}})
        self.assertEqual([(e['from'], e['to']) for e in model['edges']],
                         [('science/tas', 'science/compute'), ('science/compute', 'science/plot'), ('science/plot', 'child/report')])
        self.assertEqual(model['issues'], [])
        bad = summarize(SOURCE.replace('[science/plot]', '[science/missing]'))
        self.assertTrue(any('no task matches' in message for message in bad['messages']))
        cycle = summarize(SOURCE.replace('ancestors: [tas]', 'ancestors: [plot]'))
        self.assertTrue(any('cycle' in message for message in cycle['messages']))

    def test_distinct_profile_metadata_is_reported_as_conflicting(self):
        changed = SOURCE.replace('ensemble: r2i1p1f1,', 'ensemble: r2i1p1f1, preprocessor: scalar,')
        summary = summarize(changed)
        self.assertTrue(summary['model']['groups'][0]['profile_conflict'])
        self.assertTrue(any('one profile per variable group' in message for message in summary['messages']))

    def test_renames_and_deletes_update_script_dependencies(self):
        source, _ = edit_node(SOURCE, 'diagnostic', ['diagnostics', 'science'],
                             read_node(SOURCE, 'diagnostic', ['diagnostics', 'science'])['definition'], 'renamed')
        self.assertEqual(parse_recipe(source)['diagnostics']['child']['scripts']['report']['ancestors'], ['renamed/plot'])
        path = ['diagnostics', 'renamed', 'variables', 'tas']
        source, _ = edit_node(source, 'variable', path, read_node(source, 'variable', path)['definition'], 'temperature')
        self.assertEqual(parse_recipe(source)['diagnostics']['renamed']['variables']['temperature']['short_name'], 'tas')
        self.assertEqual(parse_recipe(source)['diagnostics']['renamed']['scripts']['compute']['ancestors'], ['temperature'])
        source = delete_node(source, 'variable', ['diagnostics', 'renamed', 'variables', 'temperature'])
        self.assertEqual(parse_recipe(source)['diagnostics']['renamed']['scripts']['compute']['ancestors'], [])
        self.assertEqual(summarize(source)['messages'], [])
        self.assertIn('# Keep this comment', source)
        self.assertEqual(parse_recipe(source)['diagnostics']['renamed']['scripts']['compute']['custom_option'], {'keep': True})

    def test_script_rename_updates_local_and_cross_diagnostic_refs(self):
        path = ['diagnostics', 'science', 'scripts', 'plot']
        source, _ = edit_node(SOURCE, 'script', path, read_node(SOURCE, 'script', path)['definition'], 'figure')
        self.assertEqual(parse_recipe(source)['diagnostics']['child']['scripts']['report']['ancestors'], ['science/figure'])

    def test_wildcard_rename_preserves_matching_set_or_refuses(self):
        source = SOURCE.replace('[science/plot]', '[science/*]')
        path = ['diagnostics', 'science']
        changed, _ = edit_node(source, 'diagnostic', path, read_node(source, 'diagnostic', path)['definition'], 'new')
        self.assertEqual(parse_recipe(changed)['diagnostics']['child']['scripts']['report']['ancestors'], ['new/*'])
        source = SOURCE.replace('[tas]', '[ta*]')
        path = ['diagnostics', 'science', 'variables', 'tas']
        with self.assertRaisesRegex(ValueError, 'would change meaning'):
            edit_node(source, 'variable', path, read_node(source, 'variable', path)['definition'], 'temperature')

    def test_profile_references_at_all_scopes_follow_rename_and_delete(self):
        source = SOURCE.replace('ensemble: r2i1p1f1,', 'ensemble: r2i1p1f1, preprocessor: scalar,')
        path = ['preprocessors', 'scalar']
        source, _ = edit_node(source, 'profile', path, read_node(source, 'profile', path)['definition'], 'new_scalar')
        self.assertEqual(parse_recipe(source)['datasets'][1]['preprocessor'], 'new_scalar')
        source = delete_node(source, 'profile', ['preprocessors', 'new_scalar'])
        self.assertNotIn('preprocessor', parse_recipe(source)['datasets'][1])

    def test_assignment_and_profile_edits_isolate_yaml_aliases(self):
        source = '''documentation: {title: Shared}
preprocessors:
  one: &profile {time_statistics: {operator: mean}}
  copy: *profile
  two: {}
diagnostics:
  example:
    variables:
      tas: &variable {short_name: tas, preprocessor: one}
      copy: *variable
    scripts: {}
'''
        node = read_node(source, 'variable', ['diagnostics', 'example', 'variables', 'copy'])
        self.assertEqual(len(node['shared_paths']), 2)
        changed = parse_recipe(set_variable_profile(source, 'example', 'copy', 'two'))
        self.assertEqual(changed['diagnostics']['example']['variables']['tas']['preprocessor'], 'one')
        self.assertEqual(changed['diagnostics']['example']['variables']['copy']['preprocessor'], 'two')
        changed = parse_recipe(edit_profile(source, 'copy', 'time_statistics', 'operator: max'))
        self.assertEqual(changed['preprocessors']['one']['time_statistics']['operator'], 'mean')
        self.assertEqual(changed['preprocessors']['copy']['time_statistics']['operator'], 'max')

    def test_duplicate_keys_are_read_only_and_unknown_values_are_retained(self):
        model = summarize(SOURCE + '\ncustom: first\ncustom: second\n')['model']
        self.assertFalse(model['editable'])
        self.assertTrue(any('duplicate keys' in item['message'] for item in model['issues']))


if __name__ == '__main__':
    unittest.main()
