// STUDIO_BROWSER_TESTS=1 node --test tests/test_notebook_export_browser.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');

test('exports a notebook from unsaved YAML through the authenticated UI',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 60000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_ACCESS_TOKEN='notebook-export-browser-test-token', ESMVAL_GUI_DEPLOYMENT='', ESMVAL_GUI_EXECUTION='local')
import uvicorn
from esmval_gui import app
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    app.STATE = root / 'state'
    recipes = root / 'recipes'; recipes.mkdir()
    scripts = root / 'diag_scripts'; scripts.mkdir()
    os.environ['ESMVAL_GUI_RECIPE_ROOT'] = str(recipes)
    (recipes / 'recipe_notebook.yml').write_text('''documentation:
  title: Notebook export example
  description: Explore this recipe in Jupyter.
datasets: [{dataset: OriginalModel, project: CMIP6}]
preprocessors:
  annual:
    annual_statistics: {operator: mean}
diagnostics:
  example:
    variables:
      tas: {mip: Amon, preprocessor: annual}
    scripts:
      plot: {script: plot.py}
''')
    (scripts / 'plot.py').write_text('from esmvaltool.diag_scripts.shared import group_metadata, run_diagnostic\n\ndef main(cfg):\n    return "Full diagnostic source"\n')
    sock = socket.socket(); sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1]}), flush=True)
    uvicorn.Server(uvicorn.Config(app.app, log_level='error')).run(sockets=[sock])
`], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '', browser;
    server.stderr.on('data', chunk => {stderr += chunk;});
    try {
      const {port} = await new Promise((resolve, reject) => {
        let output = '';
        server.stdout.on('data', chunk => {
          output += chunk;
          if (output.includes('\n')) resolve(JSON.parse(output.split('\n')[0]));
        });
        server.on('error', reject);
        server.on('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)));
      });
      browser = await chromium.launch({headless: true, executablePath: process.env.STUDIO_CHROME_BIN, args: ['--no-sandbox']});
      const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${port}`);
      await page.waitForFunction(() => document.getElementById('authError').textContent.length > 0);
      await page.locator('#authTokenInput').fill('notebook-export-browser-test-token');
      await page.locator('#authSubmit').click();
      await page.locator('.recipe-card').first().click();
      await page.locator('[data-tab="yaml"]').click();
      const editor = page.locator('#yamlEditor');
      await editor.fill((await editor.inputValue()).replace('OriginalModel', 'UnsavedModel'));
      const downloadEvent = page.waitForEvent('download');
      await page.locator('#exportNotebook').click();
      const download = await downloadEvent;
      assert.equal(download.suggestedFilename(), 'recipe_notebook.ipynb');
      const stream = await download.createReadStream();
      const chunks = []; for await (const chunk of stream) chunks.push(chunk);
      const notebook = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(notebook.nbformat, 4);
      assert.match(notebook.cells[0].source.join(''), /About this recipe/);
      const code = notebook.cells.filter(cell => cell.cell_type === 'code').map(cell => cell.source.join('')).join('\n');
      assert.match(code, /UnsavedModel/);
      assert.match(code, /def main\(cfg\):\n    return "Full diagnostic source"/);
      assert.match(code, /Dataset\(/);
      assert.doesNotMatch(code, /Dataset.from_recipe|def diagnostic_config/);
      assert.doesNotMatch(JSON.stringify(notebook), /Original recipe|Standalone diagnostic helpers/);
      assert.match(code, /pp.annual_statistics/);
      assert.match(code, /main\(cfg\)/);
      assert.doesNotMatch(code, /subprocess|%%writefile|esmvaltool run/);
      assert.doesNotMatch(code, /^\s*(?:from|import)\s+esmvaltool\b/m);
      assert.doesNotMatch(code, /def _nb_group_metadata\(/); // Unused imports need no support code.
      assert.equal(await page.locator('#dirtyMark').isVisible(), true);
      assert.equal(await page.locator('#exportNotebook').isEnabled(), true);
      await page.locator('[data-tab="about"]').click();
      if (process.env.STUDIO_TEST_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_TEST_SCREENSHOT});
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      server.kill('SIGTERM');
    }
  });
