// STUDIO_BROWSER_TESTS=1 node tests/test_shared_spaces_browser.cjs
// Uses a disposable local ARE fixture; no connection to Gadi is made.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const path = require('node:path');

test('publish results and load them as a reader without the original run or monitor access',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 60000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import grp, json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_EXECUTION='local', ESMVAL_GUI_DEPLOYMENT='are', ESMVAL_GUI_REQUIRE_XSRF='1')
import uvicorn
from esmval_gui import app, auth, remote, shared_spaces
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
                  transport='local', job_id='123.gadi-pbs', submitted_at='2026-12-01T00:00:00Z', state='finished', exit_status=0)
    (app.STATE / 'aabbccddeeff.json').write_text(json.dumps(record))
    remote.refresh_status = lambda state, identifier: remote.read_job(state, identifier)
    app.recipe_monitor.identity = lambda *args: 'publisher'
    app.recipe_monitor.allowed_users = lambda: {'publisher'}
    destination = root / 'project-results'
    destination.mkdir(mode=0o750)
    group = grp.getgrgid(os.getegid()).gr_name
    @app.app.post('/api/test-reader')
    def reader():
        app.STATE = root / 'reader-state'
        app.recipe_monitor.identity = lambda *args: 'reader'
        output.rename(root / 'original-unavailable')
        return {'ok': True}
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1], 'destination': str(destination), 'group': group}), flush=True)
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
      await page.locator('#sharedNavButton').click();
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
      await page.locator('#sharedTab .figure-card').first().waitFor();
      await page.locator('[data-view="runs"]').click();
      await page.locator('#runWorkspaceNav [data-run-tab="results"]').click();
      await page.locator('#resultsTab .figure-card').first().waitFor();
      await page.locator('#sharedNavButton').click();
      await page.locator('#sharedTab .figure-card').first().waitFor();
      // Change the fixture to a reader with no job history, and remove the source.
      await page.evaluate(async () => {
        const response = await fetch('/api/test-reader', {method: 'POST', headers: {
          'X-ESMVal-Token': 'browser-shared-space-test-token', 'X-XSRFToken': 'browser-test'}});
        if (!response.ok) throw Error('Could not prepare reader');
      });
      await page.reload();
      await page.locator('#sharedNavButton').click();
      assert.equal(await page.locator('[data-view="runs"]').isVisible(), false);
      await page.locator('#sharedSpaceName').fill('Shared CM3');
      await page.locator('#sharedSpacePath').fill(fixture.destination);
      await page.getByRole('button', {name: 'Load shared space', exact: true}).click();
      await page.locator('[data-shared-result]').first().click();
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
      await page.locator('#sharedTab').evaluate(el => {el.scrollTop = 0;});
      if (process.env.STUDIO_SHARED_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_SHARED_SCREENSHOT, fullPage: true});
      await page.locator('#forgetSharedSpace').click();
      await page.waitForFunction(() => document.getElementById('sharedStatus').textContent.includes('Bookmark removed'));
      assert.equal(await page.locator('#resultsViewer').isVisible(), false);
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
