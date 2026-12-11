import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from esmval_gui import app, evaluations, outputs, remote, shared_spaces as shared


@unittest.skipUnless(os.name == 'posix', 'Shared spaces use ARE Unix permissions')
@patch.dict(os.environ, {'ESMVAL_GUI_EXECUTION': 'local'})
class SharedSpaceTests(unittest.TestCase):
    def setUp(self):
        import grp
        # The selected group must be able to traverse every ancestor of the test space.
        self.tmp = tempfile.TemporaryDirectory(dir=Path('/tmp').resolve())
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.root.chmod(0o755)
        self.state = self.root / 'private-state'
        self.destination = self.root / 'shared'
        self.destination.mkdir(mode=0o700)
        # A new directory can inherit the temporary parent's group on macOS.
        os.chown(self.destination, -1, os.getegid())
        self.destination.chmod(0o750)
        self.source = self.root / 'run/output'
        self.source.mkdir(parents=True)
        (self.source / 'plots').mkdir()
        (self.source / 'plots/map.png').write_bytes(b'example-figure')
        (self.source / 'index.html').write_text('<h1>CM3 comparison</h1><figure><img src="plots/map.png"><figcaption>CM3 map</figcaption></figure>')
        (self.source.parent / 'job.pbs').write_text('private setup')
        self.record = {'id': 'aabbccddeeff', 'remote_dir': str(self.source.parent),
                       'transport': 'local', 'state': 'finished', 'title': 'CM3',
                       'recipe_path': 'recipe_cm3.yml', 'host': 'private-host', 'config_file': 'private-config'}
        self.group = grp.getgrgid(os.getegid()).gr_name
        self.space = shared.save_space(self.state, shared.SpaceInput(
            name='CM3', path=str(self.destination), group=self.group))

    def publish(self):
        transfer = shared.start_transfer(self.state, self.record, self.space['id'], 'publisher')
        shared._WORKERS[transfer['id']][0].join(timeout=5)
        return shared.transfer_status(self.state, transfer['id'])

    def test_copy_can_be_loaded_from_another_account_without_the_source_or_job_history(self):
        transfer = self.publish()
        self.assertEqual(transfer['status'], 'complete', transfer)
        self.assertEqual(transfer['files'], 2)
        copied = Path(transfer['path'])
        self.assertFalse((copied / 'job.pbs').exists())
        self.assertEqual((copied / 'output/plots/map.png').read_bytes(), b'example-figure')
        metadata = json.loads((copied / shared.MANIFEST).read_text())
        self.assertNotIn('host', metadata)
        self.assertNotIn('config_file', metadata)
        for target in (copied, copied / 'output', copied / 'output/plots'):
            self.assertEqual(target.stat().st_mode & 0o7777, 0o2750)
            self.assertEqual(target.stat().st_gid, os.getegid())
        self.assertEqual((copied / 'output/plots/map.png').stat().st_mode & 0o777, 0o640)
        self.assertTrue((self.source / 'plots/map.png').exists())
        self.source.rename(self.root / 'removed-original-output')
        reader_state = self.root / 'reader-state'
        reader_space = shared.save_space(reader_state, shared.SpaceInput(name='Reader CM3', path=str(self.destination)))
        with patch.object(app, 'STATE', reader_state), patch.object(app.recipe_monitor, 'identity', return_value='reader'), \
                patch.object(app.recipe_monitor, 'allowed_users', return_value={'publisher'}), \
                patch.object(app.remote, 'execute') as execute:
            listing = app.shared_results(reader_space['id'])
            self.assertEqual(len(listing['results']), 1)
            result_id = listing['results'][0]['id']
            self.assertEqual(len(app.shared_outputs(reader_space['id'], result_id)['files']), 2)
            gallery = app.shared_gallery(reader_space['id'], result_id, 'index.html')
            self.assertEqual(gallery['figures'][0]['caption'], 'CM3 map')
            response = app.shared_output(reader_space['id'], result_id, 'plots/map.png', download=True)
            self.assertIn('attachment', response.headers['content-disposition'])
            with self.assertRaises(HTTPException) as denied:
                app.jobs()
            self.assertEqual(denied.exception.status_code, 403)
            execute.assert_not_called()

    def test_read_only_bookmark_needs_no_group_and_forgetting_keeps_results(self):
        self.publish()
        value = shared.save_space(self.state, shared.SpaceInput(name='Read only', path=str(self.destination)))
        self.assertEqual(value['id'], self.space['id'])
        with self.assertRaisesRegex(ValueError, 'Unix group'):
            shared.start_transfer(self.state, self.record, value['id'], 'publisher')
        shared.forget_space(self.state, value['id'])
        self.assertEqual(shared.list_spaces(self.state), [])
        self.assertEqual(len(list(self.destination.glob('studio-*'))), 1)

    def test_active_and_ssh_runs_cannot_be_copied(self):
        for changes in ({'state': 'running'}, {'state': 'unknown'}, {'transport': 'ssh'}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                shared.start_transfer(self.state, {**self.record, **changes}, self.space['id'], 'publisher')
        self.assertEqual(list(self.destination.iterdir()), [])

    def test_failed_copy_is_cleaned_up_and_does_not_hide_previous_results(self):
        first = self.publish()
        (self.source / 'outside').symlink_to(self.root / 'private-state')
        failed = self.publish()
        self.assertEqual(failed['status'], 'failed')
        self.assertIn('symbolic links', failed['detail'])
        self.assertFalse(list(self.destination.glob('.studio-transfer-*')))
        listing = shared.list_results(self.state, self.space['id'])
        self.assertEqual([item['id'] for item in listing['results']], [first['id']])

    def test_copy_failure_and_interruption_never_publish_partial_results(self):
        with patch.object(shared, '_copy_tree', side_effect=OSError('Disk quota exceeded')):
            failed = self.publish()
        self.assertEqual(failed['status'], 'failed')
        self.assertIn('quota', failed['detail'])
        self.assertEqual(shared.list_results(self.state, self.space['id'])['results'], [])
        identifier = '0123456789abcdef'
        shared._write(self.state / 'shared-transfers' / f'{identifier}.json', {'id': identifier, 'status': 'copying'})
        self.assertEqual(shared.transfer_status(self.state, identifier)['status'], 'interrupted')

    def test_group_access_is_checked_without_modifying_existing_permissions(self):
        self.destination.chmod(0o700)
        with self.assertRaises(PermissionError):
            shared.start_transfer(self.state, self.record, self.space['id'], 'publisher')
        self.assertEqual(self.destination.stat().st_mode & 0o777, 0o700)
        self.destination.chmod(0o750)
        with patch.object(shared.os, 'getgroups', return_value=[]), patch.object(shared.os, 'getegid', return_value=-1):
            with self.assertRaisesRegex(PermissionError, 'not a member'):
                shared.publish_destination(self.space)

    def test_manifest_paths_are_ignored_and_output_traversal_is_rejected(self):
        transfer = self.publish()
        metadata_path = Path(transfer['path']) / shared.MANIFEST
        metadata = json.loads(metadata_path.read_text())
        metadata.update(remote_dir=str(self.root), output_dir=str(self.root), transport='ssh')
        metadata_path.write_text(json.dumps(metadata))
        record = shared.result_record(self.state, self.space['id'], transfer['id'])
        self.assertEqual(record['remote_dir'], transfer['path'])
        for path in ('../studio-result.json', '/etc/passwd', '..\\secret'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                outputs.resolve_file(record, path)
        (Path(transfer['path']) / 'output/link').symlink_to(self.root)
        with self.assertRaises(ValueError):
            outputs.resolve_file(record, 'link/private-state')

    def test_symlinked_spaces_results_and_missing_mounts_are_rejected(self):
        link = self.root / 'link'
        link.symlink_to(self.destination, target_is_directory=True)
        with self.assertRaises(ValueError):
            shared.save_space(self.state, shared.SpaceInput(name='link', path=str(link)))
        with self.assertRaises(PermissionError):
            shared.save_space(self.state, shared.SpaceInput(name='missing', path=str(self.root / 'missing')))
        identifier = '0123456789abcdef'
        (self.destination / f'studio-{identifier}').symlink_to(self.source.parent)
        with self.assertRaises(ValueError):
            shared.result_record(self.state, self.space['id'], identifier)

    def test_shared_endpoints_require_are_but_do_not_require_the_monitor_allowlist(self):
        with patch.object(app.recipe_monitor, 'identity', side_effect=RuntimeError('Not ARE')), \
                patch.object(shared, 'list_spaces') as listing:
            with self.assertRaises(HTTPException) as denied:
                app.shared_space_list()
            self.assertEqual(denied.exception.status_code, 403)
            listing.assert_not_called()

    def make_evaluation(self):
        run_id = 'eeeeeeeeeeee'
        block_id = 'bbbbbbbbbbbb'
        jobs = []
        for index, status in enumerate(('finished', 'failed', 'finished')):
            run_dir = self.root / f'evaluation-job-{index}'
            run_dir.mkdir()
            if index < 2:
                (run_dir / 'output').mkdir()
                (run_dir / 'output/map.png').write_bytes(f'recipe-{index}'.encode())
                (run_dir / 'output/index.html').write_text(f'<figure><img src="map.png"><figcaption>Recipe {index}</figcaption></figure>')
            job = {**self.record, 'id': f'{100 + index:012x}', 'remote_dir': str(run_dir),
                   'title': f'Recipe {index}', 'evaluation_id': run_id, 'state': status,
                   'exit_status': 0 if status == 'finished' else 1,
                   'last_status': {'state': status, 'exit_status': 0 if status == 'finished' else 1}}
            shared._write(self.state / (job['id'] + '.json'), job)
            jobs.append(job)
        items = [{'index': index, 'path': f'recipe_{index}.yml', 'phase': 'submitted',
                  'run_id': job['id'], 'settings': {'setup_command': 'private setup'}, 'error': ''}
                 for index, job in enumerate(jobs)]
        items.extend([{'index': 3, 'path': 'blocked.yml', 'phase': 'blocked', 'run_id': 'cccccccccccc',
                       'error': 'private configuration error'},
                      {'index': 4, 'path': 'pending.yml', 'phase': 'pending', 'run_id': 'dddddddddddd'}])
        run = {'id': run_id, 'block_id': block_id,
               'block': {'name': 'CM3 full evaluation', 'description': 'Compare CM3 components',
                         'release_label': 'v1', 'dataset_yaml': 'password: private-secret'},
               'created_at': '2026-12-01T00:00:00Z', 'items': items, 'submission_active': False}
        evaluations._write(evaluations.run_path(self.state, run_id), run)
        return run, jobs

    def publish_evaluation(self, run):
        with patch.object(remote, 'refresh_status', side_effect=lambda state, identifier: remote.read_job(state, identifier)):
            transfer = shared.start_evaluation_transfer(self.state, run['id'], self.space['id'], 'publisher')
            shared._WORKERS[transfer['id']][0].join(timeout=5)
            self.assertFalse(shared._WORKERS[transfer['id']][0].is_alive())
        return shared.transfer_status(self.state, transfer['id'])

    def test_full_block_retains_all_outcomes_and_reader_opens_each_recipe_without_originals(self):
        run, jobs = self.make_evaluation()
        transfer = self.publish_evaluation(run)
        self.assertEqual(transfer['status'], 'complete', transfer)
        self.assertEqual((transfer['recipes_total'], transfer['recipes_done'], transfer['files']), (5, 5, 4))
        metadata_text = (Path(transfer['path']) / shared.MANIFEST).read_text()
        self.assertNotIn('private', metadata_text)
        self.assertNotIn('settings', metadata_text)
        for job in jobs:
            Path(job['remote_dir']).rename(self.root / f'removed-{job["id"]}')
        reader_state = self.root / 'reader-state'
        bookmark = shared.save_space(reader_state, shared.SpaceInput(name='Shared CM3', path=str(self.destination)))
        with patch.object(app, 'STATE', reader_state), patch.object(app.recipe_monitor, 'identity', return_value='reader'), \
                patch.object(app.recipe_monitor, 'allowed_users', return_value={'publisher'}), patch.object(remote, 'execute') as execute:
            listing = app.shared_results(bookmark['id'])['results']
            self.assertEqual(len(listing), 1)
            self.assertEqual(listing[0]['kind'], 'evaluation')
            self.assertEqual(listing[0]['output_count'], 2)
            self.assertNotIn('items', listing[0], 'Space listing should not duplicate the full recipe roster')
            report = app.shared_block(bookmark['id'], transfer['id'])
            self.assertEqual(report['title'], run['block']['name'])
            self.assertEqual(report['counts']['passed'], 2)
            self.assertEqual(report['counts']['failed'], 1)
            self.assertEqual(report['counts']['blocked'], 1)
            self.assertEqual(report['counts']['not_run'], 1)
            self.assertEqual([item['has_outputs'] for item in report['items']], [True, True, False, False, False])
            for index in (0, 1):
                gallery = app.shared_gallery(bookmark['id'], transfer['id'], 'index.html', item_index=index)
                self.assertEqual(gallery['figures'][0]['caption'], f'Recipe {index}')
                downloaded = app.shared_output(bookmark['id'], transfer['id'], 'map.png', download=True, item_index=index)
                self.assertEqual(Path(downloaded.path).read_bytes(), f'recipe-{index}'.encode())
            for index in (None, -1, 2, 999):
                with self.subTest(index=index), self.assertRaises(HTTPException):
                    app.shared_outputs(bookmark['id'], transfer['id'], index)
            with self.assertRaises(HTTPException):
                app.shared_output(bookmark['id'], transfer['id'], '../1/output/map.png', item_index=0)
            with self.assertRaises(HTTPException):
                app.share_evaluation(run['id'], shared.ShareInput(space_id=bookmark['id']))
            execute.assert_not_called()

    def test_full_block_waits_for_active_or_uncertain_jobs_and_does_not_publish(self):
        run, jobs = self.make_evaluation()
        for state in ('running', 'queued', 'unknown'):
            with self.subTest(state=state):
                job = {**jobs[0], 'state': state}
                shared._write(self.state / f'{job["id"]}.json', job)
                result = self.publish_evaluation(run)
                self.assertEqual(result['status'], 'failed')
                self.assertIn('wait for all submitted jobs', result['detail'])
                self.assertEqual(shared.list_results(self.state, self.space['id'])['results'], [])

    def test_large_block_summary_preserves_every_recipe_beyond_private_record_size_limit(self):
        run, _ = self.make_evaluation()
        run['items'] = [{'index': index, 'path': 'recipes/' + 'x' * 250 + f'_{index}.yml',
                         'phase': 'blocked', 'run_id': f'{1000 + index:012x}'} for index in range(300)]
        evaluations._write(evaluations.run_path(self.state, run['id']), run)
        result = self.publish_evaluation(run)
        self.assertEqual(result['status'], 'complete', result)
        self.assertGreater((Path(result['path']) / shared.MANIFEST).stat().st_size, 64 * 1024)
        report = shared.block_result(self.state, self.space['id'], result['id'])
        self.assertEqual(len(report['items']), 300)
        self.assertEqual(report['counts']['blocked'], 300)
        self.assertEqual(report['output_count'], 0)

    def test_full_block_copy_failure_is_atomic_and_preserves_previous_publications(self):
        run, jobs = self.make_evaluation()
        first = self.publish_evaluation(run)
        (Path(jobs[1]['remote_dir']) / 'output/secret').symlink_to(self.state)
        failed = self.publish_evaluation(run)
        self.assertEqual(failed['status'], 'failed')
        self.assertFalse(list(self.destination.glob('.studio-transfer-*')))
        self.assertEqual([item['id'] for item in shared.list_results(self.state, self.space['id'])['results']], [first['id']])

    def test_missing_run_directory_is_an_error_but_empty_outputs_are_reported(self):
        run, jobs = self.make_evaluation()
        (Path(jobs[2]['remote_dir']) / 'output').mkdir()
        copied = self.publish_evaluation(run)
        self.assertEqual(copied['status'], 'complete')
        report = shared.block_result(self.state, self.space['id'], copied['id'])
        self.assertEqual(report['items'][2]['note'], 'The job produced no output files.')
        Path(jobs[2]['remote_dir']).rename(self.root / 'missing-job')
        failed = self.publish_evaluation(run)
        self.assertEqual(failed['status'], 'failed')
        self.assertIn('Cannot read', failed['detail'])

    def test_duplicate_block_transfers_are_rejected_while_the_worker_is_active(self):
        import threading
        run, _ = self.make_evaluation()
        ready, release = threading.Event(), threading.Event()
        def wait(*args):
            ready.set()
            release.wait(timeout=5)
            raise ValueError('Stopped test worker')
        with patch.object(shared, '_prepare_evaluation', side_effect=wait):
            transfer = shared.start_evaluation_transfer(self.state, run['id'], self.space['id'], 'publisher')
            self.assertTrue(ready.wait(timeout=3))
            try:
                with self.assertRaisesRegex(ValueError, 'already being transferred'):
                    shared.start_evaluation_transfer(self.state, run['id'], self.space['id'], 'publisher')
            finally:
                release.set()
                shared._WORKERS[transfer['id']][0].join(timeout=5)


if __name__ == '__main__':
    unittest.main()
