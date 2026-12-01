import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from esmval_gui import app, outputs, shared_spaces as shared


@unittest.skipUnless(os.name == 'posix', 'Shared spaces use ARE Unix permissions')
@patch.dict(os.environ, {'ESMVAL_GUI_EXECUTION': 'local'})
class SharedSpaceTests(unittest.TestCase):
    def setUp(self):
        import grp
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.root.chmod(0o755)
        self.state = self.root / 'private-state'
        self.destination = self.root / 'shared'
        self.destination.mkdir(mode=0o750)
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


if __name__ == '__main__':
    unittest.main()
