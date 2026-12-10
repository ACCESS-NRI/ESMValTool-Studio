import unittest
from unittest.mock import patch

from esmval_gui import resource_profiles as resources
from esmval_gui.remote import RemoteSettings, script_for


LOG = '''2026-07-13 00:59:39 INFO RECIPE = /install/recipes/examples/recipe_demo.yml
INFO Running tasks using at most 8 processes
INFO Maximum memory used (estimate): 0.1 GB
INFO Run was successful
/g/data/tm70/user/pixi_cache/envs/tool/bin/python
/g/data/oi10/CMIP6/input.nc
/scratch/tm70/user/output
Resource Usage on 2026-07-13 11:16:56:
   Job Id: 123.gadi-pbs
   Exit Status: 0
   NCPUs Requested: 24 CPU Time Used: 02:09:50
   Memory Requested: 128.0GB Memory Used: 86.59GB
   Walltime Requested: 08:00:00 Walltime Used: 00:17:38
   JobFS Requested: 50.0GB JobFS Used: 149.43MB
'''


class ResourceProfileTests(unittest.TestCase):
    def test_accounting_takes_precedence_over_task_memory(self):
        profile = resources.parse_logs(LOG, '', 'misleading.out')
        self.assertEqual(profile['recipe_path'], 'examples/recipe_demo.yml')
        self.assertEqual(profile['suggested'], {'ncpus': 24, 'memory_gb': 104,
                                               'jobfs_gb': 10, 'walltime': '00:30:00'})
        self.assertEqual(profile['used']['cpu_seconds'], 7790)
        self.assertEqual(profile['storage'], ['gdata/oi10'])
        self.assertEqual(profile['max_parallel_tasks'], 8)

    def test_units_and_long_durations(self):
        self.assertEqual(resources.size_gb('0B'), 0)
        self.assertEqual(resources.size_gb('1024MB'), 1)
        self.assertEqual(resources.size_gb('1048576KB'), 1)
        self.assertEqual(resources.size_gb('1TiB'), 1024)
        self.assertEqual(resources.seconds('25:10:00'), 90600)

    def test_failed_run_never_shrinks_previous_allocation(self):
        profile = resources.parse_logs(LOG.replace('Exit Status: 0', 'Exit Status: 1'), '', 'run.out')
        self.assertEqual(profile['status'], 'failed')
        self.assertEqual(profile['suggested'], {'ncpus': 24, 'memory_gb': 128,
                                               'jobfs_gb': 50, 'walltime': '08:00:00'})
        self.assertTrue(profile['warnings'])

    def test_limit_kills_and_incomplete_accounting(self):
        killed = LOG.replace('Exit Status: 0', 'Exit Status: -29').replace('00:17:38', '08:01:00')
        profile = resources.parse_logs(killed, '=>> PBS: job killed: walltime 28860 exceeded limit 28800', 'run.out')
        self.assertEqual(profile['status'], 'walltime')
        self.assertEqual(profile['suggested']['walltime'], '12:05:00')
        memory = resources.parse_logs(killed, 'PBS: job killed: mem exceeded limit', 'run.out')
        self.assertEqual(memory['suggested']['memory_gb'], 154)
        incomplete = resources.parse_logs('INFO Maximum memory used (estimate): 0.1 GB', '', 'run.out')
        self.assertEqual(incomplete['suggested'], {})
        self.assertEqual(incomplete['status'], 'incomplete')
        # Exit 0 alone does not prove ESMValTool completed.
        self.assertEqual(resources.parse_logs(LOG.replace('Run was successful', 'DiagnosticError'), '', 'run.out')['status'], 'failed')

    def test_unsupported_estimate_is_not_silently_clamped(self):
        profile = resources.parse_logs(LOG.replace('86.59GB', '190GB'), '', 'run.out')
        self.assertEqual(profile['suggested'], {})
        self.assertIn('exceeds', profile['warnings'][0])

    def test_repeat_attempts_keep_evidence_and_use_completed_runs(self):
        success = resources.parse_logs(LOG, '', 'success.out')
        failed = resources.parse_logs(LOG.replace('Exit Status: 0', 'Exit Status: 1'), '', 'failed.out')
        combined = resources.combine_samples([failed, success])
        self.assertEqual(combined['suggested'], success['suggested'])
        self.assertEqual(len(combined['samples']), 2)
        self.assertTrue(combined['warnings'])

    def test_storage_selects_recipe_projects_and_supports_both_config_formats(self):
        effective = {'projects': {'CMIP6': {'data': {'replica': {'rootpath': ['/g/data/oi10/CMIP6', '/g/data/fs38/CMIP6']}}},
                                  'CORDEX': {'data': '/g/data/unrelated'}},
                     'rootpath': {'OBS': '/g/data/ct11/obs', 'default': '/g/data/default/data'},
                     'auxiliary_data_dir': '/g/data/kj13/aux', 'output_dir': '/scratch/old/user'}
        self.assertEqual(resources.configured_storage(effective, ['CMIP6', 'OBS']),
                         ['gdata/ct11', 'gdata/default', 'gdata/fs38', 'gdata/kj13', 'gdata/oi10'])
        self.assertEqual(resources.storage_mounts('https://host/g/data/notreal/file /g/data/oi10/foo /scratch/ab12/out'),
                         ['gdata/oi10', 'scratch/ab12'])

    def test_catalogue_profiles_generate_valid_pbs(self):
        catalogue = resources.catalogue()
        self.assertEqual(len(catalogue['profiles']), 203)
        self.assertEqual(sum(len(p['samples']) for p in catalogue['profiles'].values()), 204)
        for path, profile in catalogue['profiles'].items():
            with self.subTest(path=path):
                self.assertTrue(profile['suggested'])
                settings = RemoteSettings(project='ab12', work_dir='/scratch/ab12/user', **profile['suggested'])
                script = script_for(settings, '/scratch/ab12/user/recipe.yml', '/scratch/ab12/user/run')
                self.assertIn(f"#PBS -l mem={profile['suggested']['memory_gb']}GB", script)
        # Filename is wrong; the recipe identity inside the log is authoritative.
        self.assertNotIn('recipe_diagnostic.yml', catalogue['profiles'])
        self.assertEqual(len(catalogue['profiles']['recipe_schlund20esd.yml']['samples']), 2)

    @patch('esmval_gui.app.remote.inspect_scripts', return_value={'scripts': {}})
    @patch('esmval_gui.remote.submission_host', return_value={'pbs': True, 'staging': True, 'groups': {'ab12', 'custom', 'oi10'}, 'executable': '/env/bin/esmvaltool'})
    @patch('esmval_gui.app.configuration.load_remote_files', return_value=[{
        'name': 'data.yml', 'content': 'rootpath: {CMIP6: /g/data/oi10/CMIP6, OBS: /g/data/ct11/obs}\n'}])
    def test_preflight_returns_storage_for_review_without_mutating_request(self, *_):
        from esmval_gui.app import RunInput, preflight, preview
        body = RunInput(yaml='''documentation: {title: Demo}
datasets: [{dataset: Model, project: CMIP6}]
diagnostics: {maps: {variables: {tas: {}}, scripts: {plot: {script: examples/diagnostic.py}}}}
''', settings=RemoteSettings(project='ab12', work_dir='/scratch/ab12/user', storage='gdata/custom'))
        with patch('esmval_gui.app.remote.execution_mode', return_value='ssh'):
            result = preflight(body)
        self.assertTrue(result['ready'])
        self.assertEqual(result['settings']['storage'], 'gdata/custom+gdata/oi10+scratch/ab12')
        self.assertEqual(body.settings.storage, 'gdata/custom')
        body.settings = RemoteSettings(**result['settings'])
        self.assertIn('storage=gdata/custom+gdata/oi10+scratch/ab12', preview(body)['script'])


if __name__ == '__main__':
    unittest.main()
