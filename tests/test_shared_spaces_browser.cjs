// STUDIO_BROWSER_TESTS=1 node tests/test_shared_spaces_browser.cjs
// Uses a disposable local ARE fixture; no connection to Gadi is made.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const path = require('node:path');

test('personal and shared evaluation spaces share one workspace, including reader results',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 60000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import grp, hashlib, json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_EXECUTION='local', ESMVAL_GUI_DEPLOYMENT='are', ESMVAL_GUI_REQUIRE_XSRF='1')
import uvicorn
from esmval_gui import app, auth, evaluations, remote, shared_spaces
auth.ACCESS_TOKEN = 'browser-shared-space-test-token'
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    root.chmod(0o755)
    app.STATE = root / 'publisher-state'
    app.STATE.mkdir()
    library = root / 'recipes'
    library.mkdir()
    recipe = 'documentation: {title: CM3 comparison, description: Shared result test, authors: [test]}\ndatasets: []\ndiagnostics: {}\n'
    (library / 'recipe_cm3.yml').write_text(recipe)
    os.environ['ESMVAL_GUI_RECIPE_ROOT'] = str(library)
    output = root / 'run/output'
    output.mkdir(parents=True)
    (output / 'map.png').write_bytes(Path('web/esmvaltool-logo.png').read_bytes())
    (output / 'index.html').write_text('<h1>CM3 comparison</h1><figure><img src="map.png"><figcaption>CM3 output map</figcaption></figure>')
    (output / 'provenance.yml').write_text('caption: CM3 output map\n')
    record = dict(id='aabbccddeeff', title='CM3 comparison', recipe_path='recipe_cm3.yml', remote_dir=str(output.parent),
                  transport='local', job_id='123.gadi-pbs', submitted_at='2026-12-01T00:00:00Z', state='finished', exit_status=0,
                  evaluation_id='eeeeeeeeeeee', last_status={'state': 'finished', 'exit_status': 0})
    (app.STATE / 'aabbccddeeff.json').write_text(json.dumps(record))
    second_output = root / 'second-run/output'
    second_output.mkdir(parents=True)
    (second_output / 'map.png').write_bytes(Path('web/esmvaltool-logo.png').read_bytes())
    second_job = {**record, 'id': '112233445566', 'remote_dir': str(second_output.parent), 'title': 'CM3 ocean',
                  'recipe_path': 'recipe_ocean.yml', 'job_id': '124.gadi-pbs', 'state': 'failed', 'exit_status': 1,
                  'last_status': {'state': 'failed', 'exit_status': 1}}
    (app.STATE / '112233445566.json').write_text(json.dumps(second_job))
    for filename in ('recipe_ocean.yml', 'recipe_blocked.yml'):
        (library / filename).write_text(recipe)
    block = dict(id='bbbbbbbbbbbb', name='CM3 complete block', description='All CM3 component results',
                 recipe_paths=['recipe_cm3.yml', 'recipe_ocean.yml', 'recipe_blocked.yml'], output_dir=str(root),
                 visibility='private', dataset_yaml='', release_label='v1', source_kind='existing_runs')
    items = [dict(index=index, path=job['recipe_path'], run_id=job['id'], phase='submitted',
                  settings=remote.RemoteSettings(project='xp65').model_dump()) for index, job in enumerate([record, second_job])]
    items.append(dict(index=2, path='recipe_blocked.yml', run_id='999999999999', phase='blocked',
                      settings=remote.RemoteSettings(project='xp65').model_dump()))
    evaluations._write(evaluations.block_path(app.STATE, block['id']), block)
    evaluations._write(evaluations.run_path(app.STATE, record['evaluation_id']),
                      dict(id=record['evaluation_id'], block_id=block['id'], block=block,
                           created_at=record['submitted_at'], items=items, submission_active=False))
    remote.refresh_status = lambda state, identifier: remote.read_job(state, identifier)
    app.recipe_monitor.identity = lambda *args: 'publisher'
    app.recipe_monitor.allowed_users = lambda: {'publisher'}
    destination = root / 'project-results'
    destination.mkdir(mode=0o750)
    other_destination = root / 'other-results'
    other_destination.mkdir(mode=0o750)
    group = grp.getgrgid(os.getegid()).gr_name
    @app.app.post('/api/test-reader')
    def reader():
        # Published sources also cover recipes that have no output directory.
        archive = destination / 'diagnostic-sources'
        (archive / 'custom').mkdir(parents=True)
        source = b'"""Published method."""\nprint("published diagnostic")\n'
        (archive / 'custom/plot.py').write_bytes(source)
        entries = []
        for bundle in destination.glob('studio-*'):
            metadata = json.loads((bundle / shared_spaces.MANIFEST).read_text())
            if metadata['format'] != shared_spaces.BLOCK_FORMAT:
                continue
            for index, item in enumerate(metadata['items']):
                entries.append({'block_id': metadata['id'], 'index': index, 'recipe_path': item['path'],
                    'scripts': [{'diagnostic': 'comparison', 'task': 'plot', 'declared_script': '/old/private/plot.py',
                        'source': 'custom/plot.py', 'sha256': hashlib.sha256(source).hexdigest()}]})
        (archive / 'recipes.json').write_text(json.dumps(entries))
        app.STATE = root / 'reader-state'
        app.recipe_monitor.identity = lambda *args: 'reader'
        output.rename(root / 'original-unavailable')
        second_output.rename(root / 'second-original-unavailable')
        return {'ok': True}
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1], 'destination': str(destination), 'other_destination': str(other_destination), 'group': group}), flush=True)
    uvicorn.Server(uvicorn.Config(app.app, log_level='error')).run(sockets=[sock])
`], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '';
    server.stderr.on('data', data => {stderr += data;});
    const fixture = await new Promise((resolve, reject) => {
      let buffer = '';
      server.stdout.on('data', chunk => {
        buffer += chunk;
        if (buffer.includes('\n')) resolve(JSON.parse(buffer.split('\n')[0]));
      });
      server.on('exit', code => reject(Error(`Fixture exited ${code}: ${stderr}`)));
    });
    let browser, page;
    const errors = [];
    try {
      browser = await chromium.launch({headless: true, executablePath: process.env.STUDIO_CHROME_BIN,
        args: ['--no-sandbox']});
      const context = await browser.newContext({viewport: {width: 1440, height: 1100}});
      page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        sessionStorage.setItem('esmval-gui-access-token', 'browser-shared-space-test-token');
        document.cookie = '_xsrf=browser-test; path=/';
      });
      const url = `http://127.0.0.1:${fixture.port}`;
      await page.goto(url);
      await page.locator('[data-view="evaluations"]').click();
      assert.equal(await page.locator('[data-view="shared"]').count(), 0);
      await page.locator('#evaluationRunDetails').waitFor({state: 'visible'});
      const personalCounts = await page.locator('#evaluationRunCounts .evaluation-count').allTextContents();
      await page.locator('#evaluationNew').click();
      await page.locator('#evaluationName').fill('My unfinished evaluation');
      await page.locator('#evaluationDescription').fill('Keep this draft when switching spaces');
      await page.locator('#evaluationSpaceSelect').selectOption('shared');
      assert.equal(await page.locator('[data-view="evaluations"]').getAttribute('aria-current'), 'page');
      assert.equal(await page.locator('#evaluationPersonalPanel').isVisible(), false);
      assert.equal(await page.locator('#evaluationNew').isVisible(), false);
      await page.locator('#sharedSpaceName').fill('CM3 outputs');
      await page.locator('#sharedSpacePath').fill(fixture.destination);
      await page.locator('#sharedSpaceGroup').fill(fixture.group);
      await page.getByRole('button', {name: 'Load shared space', exact: true}).click();
      await page.waitForFunction(() => document.getElementById('sharedStatus').textContent.includes('No published Studio results'));
      await page.locator('[data-view="runs"]').click();
      await page.locator('#runWorkspaceNav [data-run-tab="results"]').click();
      await page.locator('#resultsRun').selectOption('aabbccddeeff');
      await page.locator('.figure-card').first().waitFor();
      await page.locator('#shareResultsPanel summary').click();
      await page.waitForFunction(() => document.getElementById('shareDestination').options.length === 2);
      await page.locator('#shareDestination').selectOption({index: 1});
      await page.locator('#startShare').click();
      await page.locator('#openSharedCopy').waitFor({state: 'visible'});
      assert.match(await page.locator('#shareTransferStatus').textContent(), /Copied 3 files/);
      await page.locator('#openSharedCopy').click();
      await page.locator('#evaluationSharedPanel .figure-card').first().waitFor();
      await page.locator('[data-view="runs"]').click();
      await page.locator('#runWorkspaceNav [data-run-tab="results"]').click();
      await page.locator('#resultsTab .figure-card').first().waitFor();
      await page.locator('[data-view="evaluations"]').click();
      await page.locator('#evaluationSharedPanel .figure-card').first().waitFor();
      await page.locator('#evaluationSpaceSelect').selectOption('personal');
      assert.equal(await page.locator('#evaluationName').inputValue(), 'My unfinished evaluation');
      assert.equal(await page.locator('#evaluationDescription').inputValue(), 'Keep this draft when switching spaces');
      assert.equal(await page.locator('#evaluationSharedPanel').isVisible(), false);
      page.once('dialog', dialog => dialog.accept());
      await page.locator('[data-block="bbbbbbbbbbbb"]').click();
      await page.locator('#evaluationRunDetails').waitFor({state: 'visible'});
      await page.locator('#evaluationResultFilter').selectOption('passed');
      await page.locator('#evaluationSharePanel summary').click();
      await page.waitForFunction(() => document.getElementById('evaluationShareDestination').options.length === 2);
      await page.locator('#evaluationShareDestination').selectOption({index: 1});
      assert.equal(await page.locator('#startEvaluationShare').textContent(), 'Copy all 3 recipes');
      await page.locator('#startEvaluationShare').click();
      await page.waitForFunction(() => document.getElementById('evaluationShareStatus').textContent.includes('3/3 recipes processed'));
      await page.locator('#openSharedBlockCopy').click();
      await page.locator('#sharedBlockPanel').waitFor({state: 'visible'});
      assert.equal(await page.locator('#sharedBlockRecipes .evaluation-recipe-card').count(), 3);
      // Change the fixture to a reader with no job history, and remove the source.
      await page.evaluate(async () => {
        const response = await fetch('/api/test-reader', {method: 'POST', headers: {
          'X-ESMVal-Token': 'browser-shared-space-test-token', 'X-XSRFToken': 'browser-test'}});
        if (!response.ok) throw Error('Could not prepare reader');
      });
      await page.reload();
      const privateReaderRequests = [];
      page.on('request', request => { if (/\/api\/(jobs|evaluation-runs)\b/.test(new URL(request.url()).pathname)) privateReaderRequests.push(request.url()); });
      await page.locator('[data-view="evaluations"]').click();
      assert.equal(await page.locator('[data-view="runs"]').isVisible(), false);
      await page.locator('#evaluationSpaceSelect').selectOption('shared');
      await page.locator('#sharedSpaceName').fill('Shared CM3');
      await page.locator('#sharedSpacePath').fill(fixture.destination);
      await page.getByRole('button', {name: 'Load shared space', exact: true}).click();
      await page.locator('#sharedBlockPanel').waitFor({state: 'visible'});
      const readerSpace = await page.locator('#evaluationSpaceSelect').inputValue();
      assert.notEqual(readerSpace, 'shared');
      assert.equal(await page.locator('#evaluationsTab').isVisible(), true);
      assert.equal(await page.locator('[data-view="evaluations"]').getAttribute('aria-current'), 'page');
      await page.locator('#evaluationSpaceSelect').selectOption('personal');
      await page.locator('#evaluationForm').waitFor({state: 'visible'});
      await page.goBack();
      await page.locator('#sharedBlockPanel').waitFor({state: 'visible'});
      assert.equal(await page.locator('#evaluationSpaceSelect').inputValue(), readerSpace);
      await page.goForward();
      await page.locator('#evaluationForm').waitFor({state: 'visible'});
      await page.locator('#evaluationSpaceSelect').selectOption(readerSpace);
      await page.locator('#sharedBlockPanel').waitFor({state: 'visible'});
      assert.equal(await page.locator('#sharedBlockRecipes .evaluation-recipe-card').count(), 3);
      assert.deepEqual(await page.locator('#sharedBlockCounts .evaluation-count').allTextContents(), personalCounts);
      assert.match(await page.locator('#sharedBlockCounts').textContent(), /1Passed/);
      assert.match(await page.locator('#sharedBlockCounts').textContent(), /1Failed/);
      assert.deepEqual(await page.locator('#sharedBlockPanel .evaluation-tabs button').allTextContents(), ['Recipes', 'Definition', 'Runs & results']);
      await page.waitForFunction(() => [...document.querySelectorAll('#sharedBlockRecipes img')].some(img => !img.hidden && img.complete && img.naturalWidth > 0));
      await page.locator('#sharedDefinitionTab').click();
      await page.goBack();
      await page.locator('#sharedBlockCounts').waitFor({state: 'visible'});
      await page.goForward();
      await page.locator('#sharedDefinitionPanel').waitFor({state: 'visible'});
      assert.equal(await page.locator('#sharedBlockName').inputValue(), 'CM3 complete block');
      assert.equal(await page.locator('#sharedBlockName').getAttribute('readonly'), '');
      assert.equal(await page.locator('#sharedBlockRecipes').isVisible(), false);
      await page.locator('#sharedGalleryTab').click();
      assert.equal(await page.locator('#sharedBlockFilter').isVisible(), false);
      assert.equal(await page.locator('#sharedBlockRecipes .recipe-card').count(), 3);
      await page.locator('#sharedRunsTab').click();
      await page.locator('#sharedResultsTable').click();
      assert.equal(await page.locator('#sharedBlockRows tr').count(), 3);
      assert.equal(await page.locator('#sharedBlockRecipes').isVisible(), false);
      await page.locator('#sharedBlockRows [data-shared-item="1"]').click();
      await page.locator('#sharedRecipeHeader').waitFor({state: 'visible'});
      assert.equal(await page.locator('#sharedRecipeTitle').textContent(), 'CM3 ocean');
      await page.locator('#sharedRecipeCode').click();
      await page.waitForFunction(() => !document.getElementById('deCopy').disabled);
      assert.match(await page.locator('#deCode').inputValue(), /published diagnostic/);
      await page.locator('#deClose').click();
      await page.goBack();
      await page.locator('#sharedBlockTable').waitFor({state: 'visible'});
      await page.goForward();
      await page.locator('#sharedRecipeHeader').waitFor({state: 'visible'});
      await page.locator('#sharedRecipeBack').click();
      assert.equal(await page.locator('#sharedBlockTable').isVisible(), true);
      await page.locator('#sharedResultsGallery').click();
      await page.locator('#sharedBlockRecipes .evaluation-actions [data-shared-item="1"]').click();
      await page.locator('.figure-card').first().waitFor();
      await page.locator('#sharedRecipeBack').click();
      await page.locator('#sharedBlockFilter').selectOption('blocked');
      assert.equal(await page.locator('#sharedBlockRecipes .evaluation-recipe-card').count(), 1);
      assert.match(await page.locator('#sharedBlockRecipes').textContent(), /No job was submitted/);
      await page.locator('#sharedBlockRecipes [data-shared-code="2"]').click();
      await page.waitForFunction(() => !document.getElementById('deCopy').disabled);
      assert.match(await page.locator('#deCode').inputValue(), /published diagnostic/);
      assert.match(await page.locator('#deMessage').textContent(), /Published source copy/);
      assert.equal(await page.locator('#deCode').getAttribute('readonly'), '');
      assert.equal(await page.locator('#deApply').isVisible(), false);
      await page.locator('#deClose').click();
      await page.locator('#sharedBlockFilter').selectOption('');
      const summaryDownload = page.waitForEvent('download');
      await page.locator('#downloadSharedBlock').click();
      assert.match((await summaryDownload).suggestedFilename(), /^shared-evaluation-.*\.json$/);
      await page.locator('#sharedBlockRecipes .evaluation-actions [data-shared-item="0"]').click();
      await page.locator('.figure-card').first().click();
      await page.waitForFunction(() => {
        const img = document.querySelector('#figureCanvas img');
        return img && img.complete && img.naturalWidth > 0;
      });
      assert.match(await page.locator('#figureCaption').textContent(), /CM3 output map/);
      const download = page.waitForEvent('download');
      await page.locator('#figureDownload').click();
      assert.equal((await download).suggestedFilename(), 'map.png');
      await page.locator('#closeFigureViewer').click();
      await page.locator('#filesMode').click();
      await page.locator('[data-path="provenance.yml"]').click();
      await page.waitForFunction(() => document.getElementById('outputPreview').textContent.includes('caption: CM3 output map'));
      await page.locator('#reportMode').click();
      await page.locator('#sharedRecipeBack').click();
      await page.locator('#evaluationsTab').evaluate(el => {el.scrollTop = 0;});
      if (process.env.STUDIO_SHARED_SCREENSHOT) {
        await page.waitForFunction(() => [...document.querySelectorAll('#sharedBlockRecipes img')].every(img => !img.hidden && img.complete && img.naturalWidth > 0));
        await page.screenshot({path: process.env.STUDIO_SHARED_SCREENSHOT, fullPage: true});
      }
      await page.locator('#evaluationSpaceSelect').selectOption('shared');
      await page.locator('#sharedSpaceName').fill('Another space');
      await page.locator('#sharedSpacePath').fill(fixture.other_destination);
      await page.getByRole('button', {name: 'Load shared space', exact: true}).click();
      await page.waitForFunction(() => document.getElementById('sharedStatus').textContent.includes('No published Studio results'));
      assert.equal(await page.locator('#sharedBlockPanel').isVisible(), false);
      assert.equal(await page.locator('#resultsViewer').isVisible(), false);
      await page.locator('#evaluationSpaceSelect').selectOption(readerSpace);
      await page.locator('#sharedBlockPanel').waitFor({state: 'visible'});
      await page.locator('#sharedSpaceSettings summary').click();
      await page.locator('#forgetSharedSpace').click();
      await page.waitForFunction(() => document.getElementById('sharedStatus').textContent.includes('Bookmark removed'));
      assert.equal(await page.locator('#resultsViewer').isVisible(), false);
      assert.equal(await page.locator('#evaluationSpaceSelect').inputValue(), 'shared');
      assert.equal(await page.locator(`#evaluationSpaceSelect option[value="${readerSpace}"]`).count(), 0);
      await page.locator('#evaluationSpaceSelect').selectOption('personal');
      await page.locator('#evaluationForm').waitFor({state: 'visible'});
      assert.deepEqual(privateReaderRequests, []);
      assert.deepEqual(errors, []);
    } catch (error) {
      if (page) {
        const status = await page.locator('#monitorAccessStatus').textContent();
        console.error(`Browser errors: ${JSON.stringify(errors)}\nRun access: ${status}\nServer: ${stderr}`);
        console.error(await page.locator('[data-view="results"]').evaluate(el => ({html: el.outerHTML, display: getComputedStyle(el).display})));
      }
      throw error;
    } finally {
      await browser?.close();
      server.kill();
    }
  });
