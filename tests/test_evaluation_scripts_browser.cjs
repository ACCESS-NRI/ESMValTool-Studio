// STUDIO_BROWSER_TESTS=1 STUDIO_TEST_PYTHON=.venv/bin/python node --test tests/test_evaluation_scripts_browser.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');

test('evaluation run loads custom diagnostic code, documentation and isolated edits',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 60000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_EXECUTION='local', ESMVAL_GUI_DEPLOYMENT='are', ESMVAL_GUI_REQUIRE_XSRF='1')
import uvicorn
from esmval_gui import app, auth, evaluations, remote
auth.ACCESS_TOKEN = 'browser-evaluation-scripts-token'
with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp)
    app.STATE = base / 'state'
    library = base / 'recipes'; library.mkdir()
    os.environ['ESMVAL_GUI_RECIPE_ROOT'] = str(library)
    custom = base / 'custom diagnostics' / 'plot.py'; custom.parent.mkdir()
    code = '"""Custom evaluation method."""\nprint("original custom diagnostic")\n'
    custom.write_text(code)
    other = custom.with_name('helper.py')
    other.write_text('print("second diagnostic")\n')
    recipe = json.dumps({'documentation': {'title': 'Custom diagnostic evaluation'},
        'diagnostics': {'example': {'scripts': {'plot': {'script': str(custom), 'threshold': 2},
                                               'helper': {'script': str(other)}}}}})
    (library / 'recipe.yml').write_text(recipe)
    block = evaluations.save_block(app.STATE, evaluations.BlockInput(name='Custom diagnostics',
        recipe_paths=['recipe.yml'], output_dir=str(base / 'outputs')))
    run = evaluations.create_run(app.STATE, block['id'], remote.RemoteSettings(project='ab12'))
    app.recipe_monitor.identity = lambda *args: 'tester'
    app.recipe_monitor.allowed_users = lambda: {'tester'}
    sock = socket.socket(); sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1], 'path': str(custom), 'source': code,
                      'run': run['id'], 'recipe': evaluations.read_source(app.STATE, run['id'], 0)}), flush=True)
    uvicorn.Server(uvicorn.Config(app.app, log_level='error')).run(sockets=[sock])
`], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '', browser;
    server.stderr.on('data', value => {stderr += value;});
    try {
      const fixture = await new Promise((resolve, reject) => {
        let data = '';
        server.stdout.on('data', chunk => {data += chunk; if (data.includes('\n')) resolve(JSON.parse(data.split('\n')[0]));});
        server.on('error', reject);
        server.on('exit', code => reject(Error(`Fixture exited ${code}: ${stderr}`)));
      });
      browser = await chromium.launch({headless: true, executablePath: process.env.STUDIO_CHROME_BIN, args: ['--no-sandbox']});
      const page = await browser.newPage({viewport: {width: 1440, height: 1050}});
      page.setDefaultTimeout(10000);
      const errors = [], sources = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {if (request.url().includes('/api/scripts/source?')) sources.push(request.url());});
      await page.addInitScript(() => {
        sessionStorage.setItem('esmval-gui-access-token', 'browser-evaluation-scripts-token');
        document.cookie = '_xsrf=browser-test; path=/';
      });
      await page.goto(`http://127.0.0.1:${fixture.port}`);
      await page.locator('[data-view="evaluations"]').click();
      await page.locator('#evaluationGalleryPanel').waitFor();
      await page.locator('#evaluationRecipeGallery [data-evaluation-code-path="recipe.yml"]').click();
      await page.waitForFunction(() => !document.getElementById('deCopy').disabled);
      assert.match(await page.locator('#deCode').inputValue(), /original custom diagnostic/);
      await page.locator('#deClose').click();
      await page.locator('#evaluationRunsTab').click();
      const before = await page.evaluate(() => state.yaml);
      await page.locator('#evaluationRunGallery [data-evaluation-code="0"]').click();
      await page.waitForFunction(() => !document.getElementById('deCopy').disabled);
      assert.match(await page.locator('#deCode').inputValue(), /original custom diagnostic/);
      assert.match(await page.locator('#deMessage').textContent(), /Current file referenced/);
      assert.equal(await page.locator('#deCode').getAttribute('readonly'), '');
      assert.equal(await page.locator('#deApply').isVisible(), false);
      assert.equal(await page.evaluate(() => state.yaml), before);
      assert.equal(new URL(sources.at(-1)).searchParams.get('evaluation_run_id'), fixture.run);
      await page.locator('#deScriptSelect').selectOption('1');
      await page.waitForFunction(() => document.getElementById('deCode').value.includes('second diagnostic'));
      assert.doesNotMatch(await page.locator('#deCode').inputValue(), /original custom diagnostic/);
      await page.locator('#deScriptSelect').selectOption('0');
      await page.waitForFunction(() => document.getElementById('deCode').value.includes('original custom diagnostic'));
      const download = page.waitForEvent('download');
      await page.locator('#deDownload').click();
      assert.equal((await download).suggestedFilename(), 'plot.py');
      if (process.env.STUDIO_SOURCE_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_SOURCE_SCREENSHOT});
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#diagnosticCodeEditor').isVisible(), false);
      await page.locator('#evaluationRunGallery [data-evaluation-open="0"]').click();
      await page.locator('[data-tab="diagnostics"]').click();
      await page.locator('[data-dw-editor="example"]').click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      assert.equal(await page.locator('#deCode').inputValue(), fixture.source);
      assert.equal(await page.locator('#deMethod').textContent(), 'Custom evaluation method.');
      assert.match(await page.locator('#deMessage').textContent(), /Current file referenced by this run/);
      assert.ok(await page.locator('#deHighlight [class^="syntax-"]').count());
      assert.equal(new URL(sources.at(-1)).searchParams.get('evaluation_run_id'), fixture.run);
      assert.equal(new URL(sources.at(-1)).searchParams.get('evaluation_item_index'), '0');
      assert.equal(new URL(sources.at(-1)).searchParams.get('path'), fixture.path);
      await page.locator('#deClose').click();
      await page.locator('[data-dw-panel="analysis"]').click();
      const method = page.locator('[data-script="example/plot"]');
      if (!await method.evaluate(el => el.open)) await method.locator(':scope > summary').click();
      if (!await method.locator('.dw-docs').evaluate(el => el.open)) await method.locator('.dw-docs > summary').click();
      await page.waitForFunction(() => document.querySelector('.dw-doc-content').textContent === 'Custom evaluation method.');
      await page.locator('[data-dw-editor="example"]').click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      await page.locator('#deCode').fill(fixture.source + '# first edit\n');
      await page.locator('[data-param-value]').fill('3');
      await page.locator('#deApply').click();
      await page.waitForFunction(() => document.getElementById('deMessage').textContent.startsWith('Local copy saved'));
      const copiedPath = await page.evaluate(() => state.summary.model.scripts[0].path);
      assert.match(copiedPath, /script-copies/);
      assert.equal(fs.readFileSync(fixture.path, 'utf8'), fixture.source);
      assert.equal(fs.readFileSync(copiedPath, 'utf8'), fixture.source + '# first edit\n');
      assert.equal(await page.locator('#deCode').inputValue(), fixture.source + '# first edit\n');
      await page.locator('#deCode').fill(fixture.source + '# second edit\n');
      await page.locator('#deApply').click();
      await page.waitForFunction(previous => state.summary.model.scripts[0].path !== previous, copiedPath);
      await page.waitForFunction(() => document.getElementById('deMessage').textContent.startsWith('Local copy saved'));
      assert.equal(fs.readFileSync(copiedPath, 'utf8'), fixture.source + '# first edit\n');
      const saved = await page.evaluate(async id => api(`/evaluation-runs/${id}/items/0/recipe`), fixture.run);
      assert.equal(saved.yaml, fixture.recipe);
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      server.kill();
    }
  });
