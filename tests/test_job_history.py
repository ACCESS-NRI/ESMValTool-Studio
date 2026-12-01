import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from esmval_gui import app


class JobHistoryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for target, value in [('STATE', self.root), ('monitor_user', lambda _: 'test-user')]:
            mock = patch.object(app, target, value)
            mock.start()
            self.addCleanup(mock.stop)

    def save(self, number, recipe_path, submitted_at):
        run_id = f'{number:012x}'
        record = {'id': run_id, 'recipe_path': recipe_path, 'title': 'Same display title',
                  'submitted_at': submitted_at, 'job_id': f'{number}.gadi-pbs'}
        (self.root / f'{run_id}.json').write_text(json.dumps(record))
        return record

    def test_recipe_filter_precedes_pagination_and_reaches_old_runs(self):
        expected = [self.save(i, 'ocean/recipe_demo.yml', f'2025-01-01T{i:03d}') for i in range(70)]
        for i in range(70, 130):
            self.save(i, 'atmos/recipe_demo.yml', f'2026-01-01T{i:03d}')
        page = app.jobs(recipe_path='ocean/recipe_demo.yml', offset=50, limit=25)
        self.assertEqual(page['total'], 70)
        self.assertEqual(page['jobs'], list(reversed(expected))[50:75])
        self.assertEqual(page['offset'], 50)

    def test_exact_path_matching_excludes_unlinked_and_same_title_runs(self):
        expected = self.save(1, 'ocean/recipe_demo.yml', '2026-01-01')
        self.save(2, 'atmos/recipe_demo.yml', '2026-01-02')
        self.save(3, None, '2026-01-03')
        self.assertEqual(app.jobs(recipe_path='ocean/recipe_demo.yml')['jobs'], [expected])
        self.assertEqual(app.jobs()['total'], 3)

    def test_invalid_records_and_missing_history_are_handled(self):
        (self.root / 'aabbccddeeff.json').write_text('{invalid json')
        (self.root / 'bbccddeeff00.json').write_text('[]')
        self.assertEqual(app.jobs()['total'], 0)
        with patch.object(app, 'STATE', self.root / 'missing'):
            self.assertEqual(app.jobs(offset=25), {'jobs': [], 'total': 0, 'offset': 25, 'limit': 50})
