import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from esmval_gui import app, evaluations as ev, recipes, remote

SOURCE = '''# Preserve the reference recipe
documentation: {title: Evaluation example}
datasets:
  - {dataset: Reference, project: OBS6, type: reanaly, version: v1, tier: 2}
preprocessors: {}
diagnostics:
  example:
    variables:
      tas: {mip: Amon, preprocessor: default, additional_datasets: [{dataset: LocalReference, project: OBS}]}
    scripts: {plot: {script: examples/diagnostic.py}}
'''


class EvaluationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.library = self.root/'library'
        self.library.mkdir()
        (self.library/'recipe_a.yml').write_text(SOURCE)
        (self.library/'recipe_b.yml').write_text(SOURCE)
        self.state = self.root/'state'
        self.spec = ev.BlockInput(name='Release test', recipe_paths=['recipe_a.yml','recipe_b.yml'],
                                  output_dir='/scratch/ab12/outputs', release_label='2.15')
        self.settings = remote.RemoteSettings(project='ab12', work_dir='/ignored')
        self.block = ev.save_block(self.state,self.spec)
        patcher = patch.object(recipes,'available_recipe_root',return_value=self.library)
        patcher.start(); self.addCleanup(patcher.stop)

    def make_run(self, spec=None):
        block = ev.save_block(self.state,spec) if spec else self.block
        return ev.create_run(self.state,block['id'],self.settings)

    @staticmethod
    def ready(source, settings):
        return {'ready':True,'checks':[{'level':'ok','label':'Test','detail':'Ready'}], 'settings':settings.model_dump()}

    def check(self, run):
        for item in run['items']:
            ev.check_item(self.state,run['id'],item['index'],self.ready)

    def wait(self, run):
        worker = ev._WORKERS[str(ev.run_path(self.state,run['id']))]
        worker.join(timeout=5)
        self.assertFalse(worker.is_alive())

    def test_definitions_persist_and_remain_account_local(self):
        self.assertEqual(ev.list_blocks(self.state)[0]['recipe_paths'],self.spec.recipe_paths)
        self.assertEqual(ev.list_blocks(self.root/'different-user'),[])
        revised = self.spec.model_copy(update={'name':'Updated'})
        saved = ev.save_block(self.state,revised,self.block['id'])
        self.assertEqual(saved['id'],self.block['id'])
        self.assertEqual(saved['created_at'],self.block['created_at'])
        if os.name == 'posix':
            self.assertEqual(ev.block_path(self.state, saved['id']).stat().st_mode & 0o777, 0o600)

    def test_recipe_history_matches_exact_paths_and_block(self):
        first = self.make_run()
        second = self.make_run()
        unrelated = self.make_run(self.spec.model_copy(update={'name': 'Other block'}))
        history = ev.recipe_history(self.state, self.block['id'], 'recipe_a.yml')
        self.assertEqual({run['id'] for run in history}, {first['id'], second['id']})
        self.assertNotIn(unrelated['id'], {run['id'] for run in history})
        self.assertTrue(all(run['index'] == 0 and run['prepared_sha256'] for run in history))
        self.assertEqual(ev.recipe_history(self.state, self.block['id'], 'copies/recipe_a.yml'), [])
        self.assertEqual(ev.recipe_history(self.state, self.block['id'], 'missing.yml'), [])

    def test_remove_block_hides_its_runs_and_preserves_jobs_and_files(self):
        first, second = self.make_run(), self.make_run()
        other = self.make_run(self.spec.model_copy(update={'name': 'Keep'}))
        output = self.root / 'outputs' / 'plot.png'
        job = {'id': first['items'][0]['run_id'], 'evaluation_id': first['id'], 'output_dir': str(output.parent)}
        job_path = self.state / (job['id'] + '.json')
        ev._write(job_path, job)
        output.parent.mkdir(); output.write_bytes(b'output')
        snapshot = ev._source_path(self.state, first['id'], 0)
        with patch.object(remote, 'cancel') as cancel:
            ev.remove_block(self.state, self.block['id'])
            cancel.assert_not_called()
        self.assertEqual([block['id'] for block in ev.list_blocks(self.state)], [other['block_id']])
        self.assertEqual(ev.list_runs(self.state, self.block['id']), [])
        for run in (first, second):
            with self.assertRaises(FileNotFoundError): ev.describe_run(self.state, run['id'])
            with self.assertRaises(FileNotFoundError): ev.read_source(self.state, run['id'], 0)
        with self.assertRaises(FileNotFoundError): ev.create_run(self.state, self.block['id'], self.settings)
        with self.assertRaises(FileNotFoundError): ev.save_block(self.state, self.spec, self.block['id'])
        self.assertEqual(snapshot.read_text(), SOURCE)
        self.assertEqual(ev._read(job_path), job)
        self.assertEqual(output.read_bytes(), b'output')
        self.assertEqual((self.library / 'recipe_a.yml').read_text(), SOURCE)
        self.assertEqual(ev.describe_run(self.state, other['id'])['total'], 2)

    def test_remove_run_only_removes_that_run_from_history(self):
        first, second = self.make_run(), self.make_run()
        ev.remove_run(self.state, first['id'])
        self.assertEqual([run['id'] for run in ev.list_runs(self.state, self.block['id'])], [second['id']])
        self.assertEqual([run['id'] for run in ev.recipe_history(self.state, self.block['id'], 'recipe_a.yml')], [second['id']])
        self.assertEqual(ev.list_blocks(self.state)[0], self.block)
        with self.assertRaises(FileNotFoundError): ev.queue_run(self.state, first['id'])
        with self.assertRaises(FileNotFoundError): ev.check_item(self.state, first['id'], 0, self.ready)

    def test_removing_block_recipes_preserves_history_and_allows_empty_blocks(self):
        run = self.make_run()
        for path in self.spec.recipe_paths:
            ev.remove_block_recipe(self.state, self.block['id'], path)
        block = ev.list_blocks(self.state)[0]
        self.assertEqual(block['recipe_paths'], [])
        ev.save_block(self.state, ev.BlockInput(**block), block['id'])
        self.assertEqual(ev.describe_run(self.state, run['id'])['total'], 2)
        self.assertEqual(len(ev.recipe_history(self.state, block['id'], 'recipe_a.yml')), 1)
        with self.assertRaisesRegex(ValueError, 'at least one recipe'):
            ev.create_run(self.state, block['id'], self.settings)
        with self.assertRaises(FileNotFoundError):
            ev.remove_block_recipe(self.state, block['id'], 'missing.yml')
        self.assertEqual((self.library / 'recipe_a.yml').read_text(), SOURCE)

    def test_remove_item_preserves_indices_and_only_queues_remaining_recipes(self):
        run = self.make_run()
        removed = ev.remove_run_item(self.state, run['id'], 0)
        self.assertEqual(removed['total'], 1)
        self.assertEqual(removed['counts']['not_run'], 1)
        self.assertEqual([item['index'] for item in removed['items']], [1])
        self.assertEqual(ev.recipe_history(self.state, self.block['id'], 'recipe_a.yml'), [])
        self.assertEqual(ev.list_blocks(self.state)[0]['recipe_paths'], self.spec.recipe_paths)
        for index in (-1, 0, 2):
            with self.assertRaises(FileNotFoundError): ev.read_source(self.state, run['id'], index)
            with self.assertRaises(FileNotFoundError): ev.check_item(self.state, run['id'], index, self.ready)
        with patch.object(app, 'STATE', self.state), patch.object(app, 'monitor_user', return_value='sample'):
            self.assertEqual(app.evaluation_recipe(run['id'], 1)['yaml'], SOURCE)
        self.assertEqual(ev.check_item(self.state, run['id'], 1, self.ready)['index'], 1)
        job_id = run['items'][1]['run_id']
        ev._write(self.state / (job_id + '.json'), {'id': job_id, 'evaluation_id': run['id']})
        with patch.object(remote, 'refresh_status') as refresh:
            ev.refresh_run(self.state, run['id'], [1])
            refresh.assert_called_once_with(self.state, job_id)
            with self.assertRaises(ValueError): ev.refresh_run(self.state, run['id'], [0])
        with patch.object(remote, 'submit', return_value={'id': job_id}) as submit:
            ev.queue_run(self.state, run['id']); self.wait(run)
            self.assertEqual(submit.call_count, 1)
            self.assertEqual(submit.call_args.kwargs['recipe_path'], 'recipe_b.yml')
        empty = ev.remove_run_item(self.state, run['id'], 1)
        self.assertEqual(empty['total'], 0)
        self.assertTrue(all(count == 0 for count in empty['counts'].values()))
        with self.assertRaisesRegex(ValueError, 'No checked recipes'):
            ev.queue_run(self.state, run['id'])

    def test_removal_is_supported_for_imported_blocks_and_recipes_without_snapshots(self):
        run = self.make_run()
        block = {**self.block, 'source_kind': 'existing_runs', 'recipe_paths': ['diagnostic_only/metrics']}
        ev._write(ev.block_path(self.state, block['id']), block)
        record = ev._read(ev.run_path(self.state, run['id']))
        record['block'] = block
        record['items'][0].update(path='diagnostic_only/metrics')
        record['items'][0].pop('prepared_sha256')
        ev._write(ev.run_path(self.state, run['id']), record)
        self.assertEqual(ev.remove_block_recipe(self.state, block['id'], 'diagnostic_only/metrics')['recipe_paths'], [])
        self.assertEqual(ev.remove_run_item(self.state, run['id'], 0)['total'], 1)
        ev.remove_block(self.state, block['id'])
        self.assertEqual(ev.list_blocks(self.state), [])

    def test_removal_during_preflight_is_rejected_without_partial_block_removal(self):
        earlier, run = self.make_run(), self.make_run()
        entered, release = threading.Event(), threading.Event()
        failures = []
        def check(source, settings):
            entered.set(); release.wait(timeout=5)
            return self.ready(source, settings)
        def work():
            try: ev.check_item(self.state, run['id'], 0, check)
            except Exception as exc: failures.append(exc)
        worker = threading.Thread(target=work)
        worker.start()
        try:
            self.assertTrue(entered.wait(timeout=2))
            for remove in (lambda: ev.remove_block(self.state, self.block['id']),
                           lambda: ev.remove_run(self.state, run['id']),
                           lambda: ev.remove_run_item(self.state, run['id'], 0)):
                with self.assertRaisesRegex(ValueError, 'Wait for preflight'): remove()
            self.assertEqual(ev.describe_run(self.state, earlier['id'])['total'], 2)
        finally:
            release.set(); worker.join(timeout=5)
        self.assertFalse(worker.is_alive()); self.assertEqual(failures, [])
        ev.remove_block(self.state, self.block['id'])

    def test_removal_api_permissions_and_missing_records(self):
        run = self.make_run()
        with patch.object(app, 'STATE', self.state), patch.object(app, 'monitor_user', side_effect=HTTPException(403, 'Denied')):
            for action in (lambda: app.evaluation_remove_run(run['id']),
                           lambda: app.evaluation_remove_run_item(run['id'], 0),
                           lambda: app.evaluation_remove_block(self.block['id'])):
                with self.assertRaises(HTTPException) as caught: action()
                self.assertEqual(caught.exception.status_code, 403)
        self.assertEqual(ev.describe_run(self.state, run['id'])['total'], 2)
        with patch.object(app, 'STATE', self.state), patch.object(app, 'monitor_user', return_value='sample'):
            self.assertEqual(app.evaluation_remove_run_item(run['id'], 0)['total'], 1)
            with self.assertRaises(HTTPException) as caught: app.evaluation_remove_run_item(run['id'], 0)
            self.assertEqual(caught.exception.status_code, 404)
            app.evaluation_remove_run(run['id'])
            app.evaluation_remove_block(self.block['id'])
            with self.assertRaises(HTTPException) as caught: app.evaluation_remove_block(self.block['id'])
            self.assertEqual(caught.exception.status_code, 404)

    def test_snapshot_workspace_survives_missing_library_and_checks_integrity(self):
        run = self.make_run()
        (self.library/'recipe_a.yml').unlink()
        with patch.object(app, 'STATE', self.state), patch.object(app, 'monitor_user', return_value='sample'):
            result = app.evaluation_recipe(run['id'], 0)
            self.assertEqual(result['yaml'], SOURCE)
            ev._source_path(self.state, run['id'], 0).write_text('changed')
            with self.assertRaises(HTTPException) as caught:
                app.evaluation_recipe(run['id'], 0)
            self.assertEqual(caught.exception.status_code, 400)

    def test_history_keeps_imported_job_links_without_recipe_paths_or_snapshots(self):
        run = self.make_run()
        record = ev._read(ev.run_path(self.state, run['id']))
        item = record['items'][0]
        item.pop('prepared_sha256', None)
        ev._write(ev.run_path(self.state, run['id']), record)
        job = {'id': item['run_id'], 'evaluation_id': run['id'], 'recipe_path': None,
               'last_status': {'state': 'finished', 'exit_status': 0}}
        job_file = self.state / (job['id'] + '.json')
        ev._write(job_file, job)
        before = job_file.read_bytes()
        with patch.object(app, 'STATE', self.state), patch.object(app, 'monitor_user', return_value='sample'):
            history = app.evaluation_recipe_history(self.block['id'], item['path'])['runs']
        self.assertEqual(history[0]['job']['id'], job['id'])
        self.assertIsNone(history[0]['job']['recipe_path'])
        self.assertFalse(history[0]['prepared_sha256'])
        self.assertEqual(job_file.read_bytes(), before)

    def test_snapshot_and_history_require_run_access(self):
        with patch.object(app, 'monitor_user', side_effect=HTTPException(403, 'Denied')):
            for action in (lambda: app.evaluation_recipe('unused', 0),
                           lambda: app.evaluation_recipe_history(self.block['id'], 'recipe_a.yml')):
                with self.assertRaises(HTTPException) as caught:
                    action()
                self.assertEqual(caught.exception.status_code, 403)

    def test_recipe_comparison_preserves_comments_and_reports_no_changes(self):
        changed = SOURCE.replace('title: Evaluation example', 'title: Updated example')
        result = app.recipe_diff(app.RecipeComparison(yaml=changed, original=SOURCE))
        self.assertIn('-documentation: {title: Evaluation example}', result['diff'])
        self.assertIn('+documentation: {title: Updated example}', result['diff'])
        self.assertEqual(app.recipe_diff(app.RecipeComparison(yaml=SOURCE, original=SOURCE))['diff'], '')
        no_newline = app.recipe_diff(app.RecipeComparison(yaml='new', original='old'))['diff']
        self.assertIn('-old\n\\ No newline at end of file\n+new\n', no_newline)

    def test_existing_run_block_keeps_snapshots_and_cannot_submit_again(self):
        run = self.make_run()
        self.check(run)
        block = {**self.block, 'source_kind': 'existing_runs'}
        ev._write(ev.block_path(self.state, block['id']), block)
        record = ev._read(ev.run_path(self.state, run['id']))
        record['block'] = block
        ev._write(ev.run_path(self.state, run['id']), record)
        job_id = record['items'][0]['run_id']
        ev._write(self.state / (job_id + '.json'), {'id': job_id, 'evaluation_id': run['id'],
                  'last_status': {'state': 'finished', 'exit_status': 0}})
        with patch.object(remote, 'submit') as submit, patch.object(recipes, 'available_recipe_root') as library:
            with self.assertRaisesRegex(ValueError, 'tracks existing jobs'):
                ev.save_block(self.state, self.spec, block['id'])
            with self.assertRaisesRegex(ValueError, 'tracks existing jobs'):
                ev.create_run(self.state, block['id'], self.settings)
            with self.assertRaisesRegex(ValueError, 'Existing jobs'):
                ev.check_item(self.state, run['id'], 1, self.ready)
            with self.assertRaisesRegex(ValueError, 'tracks existing jobs'):
                ev.queue_run(self.state, run['id'])
            submit.assert_not_called(); library.assert_not_called()
        self.assertEqual(ev.read_source(self.state, run['id'], 0), SOURCE)
        self.assertEqual(ev.describe_run(self.state, run['id'])['counts']['passed'], 1)
        with patch.object(remote, 'refresh_status') as refresh:
            ev.refresh_run(self.state, run['id'], [0])
            refresh.assert_called_once_with(self.state, job_id)

    def test_dataset_is_additive_preserves_references_and_never_edits_library(self):
        dataset = 'project: CMIP6\ndataset: ACCESS-ESM1-5\nexp: historical\nensemble: r1i1p1f1\n'
        spec = self.spec.model_copy(update={'dataset_yaml':dataset})
        run = self.make_run(spec)
        for item in run['items']:
            source = ev.read_source(self.state,run['id'],item['index'])
            value = recipes.parse_recipe(source)
            self.assertEqual(value['datasets'][0]['dataset'],'Reference')
            self.assertEqual(value['datasets'][1]['dataset'],'ACCESS-ESM1-5')
            self.assertEqual(value['diagnostics']['example']['variables']['tas']['additional_datasets'][0]['dataset'],'LocalReference')
            self.assertIn('# Preserve the reference recipe',source)
            self.assertEqual((self.library/item['path']).read_text(),SOURCE)

    def test_duplicate_global_dataset_is_not_added_twice(self):
        dataset = 'dataset: Reference\nproject: OBS6\ntype: reanaly\nversion: v1\ntier: 2\n'
        _,source = ev.prepared_recipe(self.library,'recipe_a.yml',dataset)
        self.assertEqual(len(recipes.parse_recipe(source)['datasets']),1)

    def test_bad_dataset_and_paths_are_rejected(self):
        for value in ['[dataset]', 'project: CMIP6', 'dataset: X\nproject: CMIP6\nexp: {nested: value}', 'dataset: X\nproject: CMIP6\nvalue: .nan']:
            with self.subTest(value=value),self.assertRaises(ValueError): ev.dataset_facets(value)
        for value in ['../recipe_outside.yml','/recipe_outside.yml','recipe.txt']:
            with self.assertRaises(ValidationError): ev.BlockInput(**{**self.spec.model_dump(),'recipe_paths':[value]})
        with self.assertRaises(FileNotFoundError): ev.describe_run(self.state,'../outside')

    def test_snapshots_are_immutable_and_missing_recipes_stay_in_report(self):
        spec = self.spec.model_copy(update={'recipe_paths':['recipe_a.yml','recipe_missing.yml']})
        run = self.make_run(spec)
        (self.library/'recipe_a.yml').write_text('documentation: {title: Changed}\n')
        self.assertEqual(ev.read_source(self.state,run['id'],0),SOURCE)
        self.assertEqual(run['counts']['blocked'],1)
        self.assertEqual(run['total'],2)
        ev._source_path(self.state,run['id'],0).write_text('changed snapshot')
        with self.assertRaisesRegex(ValueError,'snapshot has changed'): ev.read_source(self.state,run['id'],0)

    def test_destination_and_visibility_are_owned_by_block_not_request(self):
        spec = self.spec.model_copy(update={'visibility':'shared','shared_group':'ab12'})
        run = self.make_run(spec)
        for item in run['items']:
            self.assertEqual(item['settings']['work_dir'],spec.output_dir)
            self.assertEqual(item['settings']['output_visibility'],'shared')
            self.assertEqual(item['settings']['output_group'],'ab12')

    def test_blocked_preflight_is_preserved_and_only_ready_jobs_are_submitted(self):
        run = self.make_run()
        ev.check_item(self.state,run['id'],0,self.ready)
        ev.check_item(self.state,run['id'],1,lambda *_: {'ready':False,'checks':[{'level':'error','label':'Input','detail':'Missing'}]})
        with patch.object(remote,'submit',return_value={'id':'aabbccddeeff'}) as submit:
            ev.queue_run(self.state,run['id']); self.wait(run)
        self.assertEqual(submit.call_count,1)
        self.assertEqual(submit.call_args.kwargs['evaluation_id'],run['id'])
        self.assertEqual(submit.call_args.kwargs['recipe_path'],'recipe_a.yml')
        self.assertEqual(ev.describe_run(self.state,run['id'])['items'][1]['status'],'blocked')
        self.assertEqual(len(ev.list_runs(self.state,self.block['id'])),1)

    def test_membership_change_before_staging_blocks_only_the_affected_item(self):
        run = self.make_run()
        self.check(run)
        with patch.object(remote, 'submit', side_effect=[remote.SubmissionBlocked('Missing Unix group'), {'id': 'aabbccddeeff'}]) as submit:
            ev.queue_run(self.state, run['id'])
            self.wait(run)
        items = ev.describe_run(self.state, run['id'])['items']
        self.assertEqual(submit.call_count, 2)
        self.assertEqual(items[0]['phase'], 'blocked')
        self.assertEqual(items[0]['error'], 'Missing Unix group')
        self.assertEqual(items[1]['phase'], 'submitted')

    def test_queue_requires_checks_and_never_retries_an_ambiguous_submission(self):
        run = self.make_run()
        with self.assertRaisesRegex(ValueError,'Check every recipe'): ev.queue_run(self.state,run['id'])
        self.check(run)
        with patch.object(remote,'submit',side_effect=RuntimeError('qsub timed out')) as submit:
            ev.queue_run(self.state,run['id']); self.wait(run)
            after = ev.describe_run(self.state,run['id'])
            self.assertEqual(after['items'][0]['status'],'submission_unknown')
            self.assertEqual(after['items'][1]['status'],'ready')
            ev.queue_run(self.state,run['id']); self.wait(run)
            self.assertEqual(submit.call_count,2)
            self.assertEqual(submit.call_args.kwargs['recipe_path'],'recipe_b.yml')
        with self.assertRaises(ValueError): ev.check_item(self.state,run['id'],0,self.ready)

    def test_duplicate_queue_requests_and_stop_do_not_duplicate_jobs(self):
        run = self.make_run(); self.check(run)
        entered = threading.Event(); release = threading.Event()
        def submit(*args,**kwargs):
            entered.set(); release.wait(timeout=5); return {'id':kwargs['run_id']}
        with patch.object(remote,'submit',side_effect=submit) as submit_job:
            ev.queue_run(self.state,run['id'])
            self.assertTrue(entered.wait(timeout=2))
            try:
                ev.queue_run(self.state,run['id'])
                with self.assertRaises(ValueError): ev.check_item(self.state,run['id'],1,self.ready)
                with self.assertRaises(ValueError): ev.remove_run(self.state, run['id'])
                with self.assertRaises(ValueError): ev.remove_run_item(self.state, run['id'], 1)
                with self.assertRaises(ValueError): ev.remove_block(self.state, self.block['id'])
                ev.stop_queue(self.state,run['id'])
            finally: release.set()
            self.wait(run)
            self.assertEqual(submit_job.call_count,1)
        self.assertEqual(ev.describe_run(self.state,run['id'])['items'][1]['status'],'ready')

    def test_passing_requires_confirmed_zero_exit_and_reports_keep_previous_runs(self):
        run = self.make_run()
        for index,(status,code) in enumerate([('finished',0),('finished',None)]):
            item=run['items'][index]
            record={'id':item['run_id'],'evaluation_id':run['id'],'last_status':{'state':status,'exit_status':code}}
            (self.state/(item['run_id']+'.json')).write_text(json.dumps(record))
        result=ev.describe_run(self.state,run['id'])
        self.assertEqual(result['counts']['passed'],1)
        self.assertEqual(result['counts']['unknown'],1)
        second=self.make_run()
        self.assertEqual(second['counts']['passed'],0)
        self.assertEqual(len(ev.list_runs(self.state,self.block['id'])),2)

    def test_run_endpoints_enforce_are_access_before_io_or_submissions(self):
        body=app.EvaluationRunInput(settings=self.settings)
        calls=[(app.evaluation_start,(self.block['id'],body)),(app.evaluation_history,(self.block['id'],)),
               (app.evaluation_run,('aabbccddeeff',)),(app.evaluation_check,('aabbccddeeff',0)),
               (app.evaluation_queue,('aabbccddeeff',)),(app.evaluation_stop,('aabbccddeeff',)),
               (app.evaluation_refresh,('aabbccddeeff',app.EvaluationRefresh())),
               (app.evaluation_source,('aabbccddeeff',0))]
        with patch.object(app,'monitor_user',side_effect=HTTPException(403,'Denied')),patch.object(remote,'submit') as submit:
            for endpoint,args in calls:
                with self.subTest(endpoint=endpoint.__name__),self.assertRaises(HTTPException) as error: endpoint(*args)
                self.assertEqual(error.exception.status_code,403)
            submit.assert_not_called()


@unittest.skipUnless(os.name == 'posix', 'Unix groups and PBS shell scripts require POSIX')
class OutputVisibilityTests(unittest.TestCase):
    @patch.dict(os.environ,{'ESMVAL_GUI_EXECUTION':'local'})
    def test_private_and_shared_files_have_the_chosen_permissions_with_fake_pbs(self):
        import grp
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            root.chmod(0o750)
            group=grp.getgrgid(os.getgid()).gr_name
            binary=root/'bin'; binary.mkdir()
            fake=binary/'esmvaltool'
            fake.write_text('#!/bin/bash\nprintf result > output/result.txt\n')
            fake.chmod(0o700)
            qsub=binary/'qsub'; qsub.write_text('#!/bin/bash\nbash "$1"\nprintf "12345.gadi-pbs\\n"\n'); qsub.chmod(0o700)
            with patch.dict(os.environ,{'PATH':str(binary)+os.pathsep+os.environ['PATH']}):
                for visibility,mask in [('private',0o600),('shared',0o640)]:
                    settings=remote.RemoteSettings(project=group,work_dir=str(root),esmvaltool_command=str(fake),
                        output_visibility=visibility,output_group=group if visibility=='shared' else '',setup_command='umask 000')
                    # The sandbox's ancestors may be owner-only; access validation is tested separately.
                    with patch.object(remote,'shared_output_checks',return_value=[]):
                        record=remote.submit(settings,SOURCE,root/'state',evaluation_id='aabbccddeeff')
                    directory=Path(record['remote_dir'])
                    self.assertEqual((directory/'output/result.txt').stat().st_mode&0o777,mask)
                    self.assertEqual(directory.stat().st_mode&0o777,0o700 if visibility=='private' else 0o750)
                    self.assertEqual((directory/'recipe.yml').stat().st_mode&0o777,mask)
                    self.assertEqual(record['evaluation_id'],'aabbccddeeff')
            self.assertEqual(root.stat().st_mode&0o777,0o750,'existing destination unchanged')

    @patch.dict(os.environ,{'ESMVAL_GUI_EXECUTION':'local'})
    def test_shared_destination_and_group_are_checked_before_submit(self):
        settings=remote.RemoteSettings(project='ab12',work_dir='/definitely/missing',output_visibility='shared',output_group='missing_studio_group')
        self.assertEqual(remote.shared_output_checks(settings)[0]['level'],'error')
        with tempfile.TemporaryDirectory() as tmp, patch.object(remote, 'submission_host', return_value={
                'pbs': True, 'staging': True, 'groups': {'ab12'}, 'executable': ''}), patch.object(remote,'execute') as execute:
            with self.assertRaisesRegex(ValueError, 'missing_studio_group'): remote.submit(settings,SOURCE,Path(tmp))
            execute.assert_not_called()

    @patch.dict(os.environ,{'ESMVAL_GUI_EXECUTION':'local'})
    def test_selected_group_permissions_take_precedence_over_other_permissions(self):
        import grp
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            directory.chmod(0o705)
            settings=remote.RemoteSettings(project='ab12',work_dir=tmp,output_visibility='shared',
                output_group=grp.getgrgid(directory.stat().st_gid).gr_name)
            checks=remote.shared_output_checks(settings)
            self.assertEqual(checks[0]['level'],'error')
            self.assertIn('cannot browse',checks[0]['detail'])
