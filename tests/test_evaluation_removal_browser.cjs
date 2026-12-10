// STUDIO_BROWSER_TESTS=1 node tests/test_evaluation_removal_browser.cjs
// Uses disposable state and recipe files; never submits PBS jobs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const path = require('node:path');

test('remove block recipes, run entries, runs and blocks through the UI',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout:60000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_EXECUTION='local', ESMVAL_GUI_DEPLOYMENT='are', ESMVAL_GUI_REQUIRE_XSRF='1')
import uvicorn
from esmval_gui import app, auth, evaluations, remote
auth.ACCESS_TOKEN = 'browser-evaluation-removal-token'
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    app.STATE = root / 'state'
    library = root / 'library'; library.mkdir()
    for name in ('a', 'b'):
        (library / f'recipe_{name}.yml').write_text(f'documentation: {{title: Recipe {name}, authors: [test]}}\ndatasets: []\ndiagnostics: {{}}\n')
    os.environ['ESMVAL_GUI_RECIPE_ROOT'] = str(library)
    block = evaluations.save_block(app.STATE, evaluations.BlockInput(name='Removal test',
        recipe_paths=['recipe_a.yml', 'recipe_b.yml'], output_dir=str(root / 'outputs')))
    settings = remote.RemoteSettings(project='ab12')
    evaluations.create_run(app.STATE, block['id'], settings)
    evaluations.create_run(app.STATE, block['id'], settings)
    app.recipe_monitor.identity = lambda *args: 'tester'
    app.recipe_monitor.allowed_users = lambda: {'tester'}
    sock = socket.socket(); sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1]}), flush=True)
    uvicorn.Server(uvicorn.Config(app.app, log_level='error')).run(sockets=[sock])
`], {cwd:root, stdio:['ignore','pipe','pipe']});
    let stderr = '', browser;
    server.stderr.on('data', data => {stderr += data;});
    try {
      const fixture = await new Promise((resolve,reject) => {
        let buffer = '';
        server.stdout.on('data', chunk => {buffer += chunk; if (buffer.includes('\n')) resolve(JSON.parse(buffer.split('\n')[0]));});
        server.on('exit', code => reject(Error(`Fixture exited ${code}: ${stderr}`)));
      });
      browser = await chromium.launch({headless:true, executablePath:process.env.STUDIO_CHROME_BIN, args:['--no-sandbox']});
      const page = await browser.newPage({viewport:{width:1440,height:1050}});
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        sessionStorage.setItem('esmval-gui-access-token', 'browser-evaluation-removal-token');
        document.cookie = '_xsrf=browser-test; path=/';
      });
      const navigate = async () => {
        await page.locator('[data-view="evaluations"]').click();
        await page.locator('#evaluationGalleryPanel').waitFor();
      };
      const confirm = async (selector, accept = true) => {
        page.once('dialog', dialog => accept ? dialog.accept() : dialog.dismiss());
        await page.locator(selector).click();
      };
      await page.goto(`http://127.0.0.1:${fixture.port}`); await navigate();
      await confirm('[data-evaluation-remove-recipe="recipe_a.yml"]', false);
      assert.equal(await page.locator('[data-evaluation-remove-recipe]').count(), 2);
      await confirm('[data-evaluation-remove-recipe="recipe_a.yml"]');
      await page.waitForFunction(() => document.querySelectorAll('[data-evaluation-remove-recipe]').length === 1);
      await page.reload(); await navigate();
      assert.equal(await page.locator('[data-evaluation-remove-recipe]').count(), 1);
      await page.locator('#evaluationRunsTab').click();
      await page.locator('#evaluationRunGallery [data-evaluation-remove-item="0"]').waitFor();
      assert.equal(await page.locator('#evaluationHistory option').count(), 2);
      if (process.env.STUDIO_REMOVAL_SCREENSHOT) await page.screenshot({path:process.env.STUDIO_REMOVAL_SCREENSHOT,fullPage:true});
      await confirm('#evaluationRunGallery [data-evaluation-remove-item="0"]');
      await page.waitForFunction(() => document.querySelectorAll('#evaluationRunGallery [data-evaluation-remove-item]').length === 1);
      await page.locator('#evaluationResultsTable').click();
      await page.locator('#evaluationResultRows [data-evaluation-open="1"]').click();
      await page.waitForFunction(() => document.getElementById('yamlEditor').value.includes('title: Recipe b'));
      await page.locator('#evaluationRecipeBack').click();
      await confirm('#evaluationResultRows [data-evaluation-remove-item="1"]');
      await page.waitForFunction(() => document.querySelectorAll('#evaluationResultRows tr').length === 0);
      await confirm('#evaluationRemoveRun');
      await page.waitForFunction(() => document.querySelectorAll('#evaluationHistory option').length === 1
        && document.querySelectorAll('#evaluationResultRows tr').length === 2);
      await confirm('#evaluationRemoveBlock');
      await page.waitForFunction(() => document.querySelectorAll('#evaluationBlocks [data-block]').length === 0);
      await page.reload(); await page.locator('[data-view="evaluations"]').click();
      await page.locator('#evaluationForm').waitFor();
      assert.equal(await page.locator('#evaluationBlocks [data-block]').count(), 0);
      assert.equal(await page.locator('#evaluationRemoveBlock').isVisible(), false);
      assert.deepEqual(errors, []);
    } finally {
      if (browser) await browser.close();
      server.kill();
    }
  });
