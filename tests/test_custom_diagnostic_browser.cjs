// STUDIO_BROWSER_TESTS=1 STUDIO_TEST_PYTHON=.venv/bin/python node --test tests/test_custom_diagnostic_browser.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');

test('custom diagnostic wizard imports code, validates, preserves drafts and supports undo',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 90000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..'), token = 'custom-diagnostic-browser-test-token';
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_ACCESS_TOKEN='custom-diagnostic-browser-test-token', ESMVAL_GUI_DEPLOYMENT='', ESMVAL_GUI_EXECUTION='local')
import uvicorn
from esmval_gui import app
with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp); library = base / 'recipes'; library.mkdir()
    os.environ['ESMVAL_GUI_RECIPE_ROOT'] = str(library)
    app.STATE = base / 'state'
    (library / 'recipe_custom.yml').write_text('''documentation:
  title: Custom diagnostic test
datasets:
  - {dataset: Example, project: CMIP6, exp: historical, ensemble: r1i1p1f1, timerange: '2000/2001'}
preprocessors:
  annual:
    annual_statistics: {operator: mean}
diagnostics:
  temperature:
    variables:
      tas: {mip: Amon, preprocessor: annual}
    scripts: {}
''')
    sock = socket.socket(); sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1]}), flush=True)
    uvicorn.Server(uvicorn.Config(app.app, log_level='error')).run(sockets=[sock])
`], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '', browser;
    server.stderr.on('data', chunk => {stderr += chunk;});
    try {
      const fixture = await new Promise((resolve, reject) => {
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
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${fixture.port}`);
      await page.waitForFunction(() => document.getElementById('authError').textContent.length > 0);
      await page.locator('#authTokenInput').fill(token); await page.locator('#authSubmit').click();
      await page.locator('.recipe-card').first().click();
      await page.locator('[data-tab="diagnostics"]').click();
      const initial = await page.evaluate(() => state.yaml);
      await page.locator('#dwCustomDiagnostic').click();
      await page.locator('#cwName').fill('regional_temperature');
      await page.locator('#cwDescription').fill('Calculate a regional temperature diagnostic.');
      await page.locator('#cwNext').click();
      await page.locator('#cwNext').click();
      assert.match(await page.locator('#cwStatus').textContent(), /Select at least one input/);
      await page.locator('[data-cw-input]').check(); await page.locator('#cwNext').click();
      await page.locator('#cwScaffold').click();
      await page.waitForFunction(() => document.getElementById('cwCode').value.includes('NotImplementedError'));
      const scaffold = await page.locator('#cwCode').inputValue();
      await page.waitForFunction(() => document.querySelector('#cwHighlight .syntax-k'));
      assert.equal(await page.locator('#cwHighlight').textContent(), scaffold + '\u200b');
      assert.equal(await page.locator('#cwGutter').textContent(), scaffold.split('\n').map((_, index) => index + 1).join('\n'));
      assert.notEqual(await page.locator('#cwHighlight .syntax-k').first().evaluate(el => getComputedStyle(el).color),
        await page.locator('#cwHighlight').evaluate(el => getComputedStyle(el).color));
      await page.locator('#cwNext').click();
      await page.waitForFunction(() => document.getElementById('cwStepTitle').textContent === 'Review and add');
      assert.equal(await page.locator('#cwNext').isDisabled(), true);
      assert.match(await page.locator('#cwChecks').textContent(), /Unfinished calculation/);
      assert.equal(await page.evaluate(() => state.yaml), initial);
      await page.locator('#cwBack').click();
      await page.locator('#cwCode').fill('def invalid('); await page.locator('#cwNext').click();
      await page.waitForFunction(() => document.getElementById('cwStepTitle').textContent === 'Review and add');
      assert.match(await page.locator('#cwChecks').textContent(), /Python syntax/);
      assert.equal(await page.locator('#cwNext').isDisabled(), true);
      await page.locator('#cwBack').click();
      const code = scaffold.replace('raise NotImplementedError("Replace calculate() with your analysis")', 'return cube.copy()') + '\n# <img src=x onerror="window.badCode=true">\n';
      page.once('dialog', dialog => dialog.accept());
      await page.locator('#cwFile').setInputFiles({name: 'my_calculation.py', mimeType: 'text/x-python', buffer: Buffer.from(code)});
      await page.waitForFunction(() => document.getElementById('cwStatus').textContent.includes('Imported'));
      await page.locator('#cwParameters').fill('{"threshold": 2, "enabled": true, "label": "2"}');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#customDiagnosticWizard').isVisible(), false);
      assert.equal(await page.evaluate(() => state.yaml), initial);
      await page.locator('#dwCustomDiagnostic').click();
      assert.equal(await page.locator('#cwCode').inputValue(), code);
      assert.equal(await page.locator('[data-cw-input]').isChecked(), true);
      await page.waitForFunction(() => document.querySelector('#cwHighlight .syntax-k'));
      assert.equal(await page.locator('#cwHighlight').textContent(), code + '\u200b');
      assert.equal(await page.locator('#customDiagnosticWizard img').count(), 0);

      // Editing, tabs, trailing blank lines and HTML-looking strings keep exact text.
      const liveCode = '\n# <img src=x onerror="window.badCode=true">\ndef live_edit():\n\treturn "Température", 42\n\n';
      await page.locator('#cwCode').fill(liveCode);
      await page.waitForFunction(() => document.querySelector('#cwHighlight .syntax-nf')?.textContent === 'live_edit');
      assert.equal(await page.locator('#cwHighlight').textContent(), liveCode + '\u200b');
      assert.equal(await page.locator('#cwHighlight img, #cwHighlight script').count(), 0);
      assert.equal(await page.evaluate(() => window.badCode), undefined);

      // If highlighting is unavailable, the draft stays readable and editable.
      let failedHighlight;
      const unavailable = new Promise(resolve => {failedHighlight = resolve;});
      await page.route('**/api/scripts/highlight', async route => {
        await route.fulfill({status: 503, contentType: 'application/json', body: '{"detail":"Unavailable"}'});
        failedHighlight();
      });
      const fallback = liveCode + '# highlight fallback\n';
      await page.locator('#cwCode').fill(fallback);
      await unavailable;
      assert.equal(await page.locator('#cwCode').inputValue(), fallback);
      assert.equal(await page.locator('#cwHighlight').textContent(), fallback + '\u200b');
      assert.equal(await page.locator('#cwHighlight img').count(), 0);
      await page.unroute('**/api/scripts/highlight');

      // A delayed response for an older draft must never overwrite newer text.
      let requested, release;
      const started = new Promise(resolve => {requested = resolve;});
      const gate = new Promise(resolve => {release = resolve;});
      await page.route('**/api/scripts/highlight', async route => {
        if (route.request().postDataJSON().source !== '# delayed draft\n') return route.continue();
        requested(); await gate;
        await route.fulfill({json: {highlighted_lines: ['stale draft']}}).catch(() => {});
      });
      await page.locator('#cwCode').fill('# delayed draft\n'); await started;
      const scrollingCode = code + '# ' + 'Long comment '.repeat(50) + '\n' + '# More lines\n'.repeat(50);
      await page.locator('#cwCode').fill(scrollingCode);
      release();
      await page.waitForFunction(() => document.querySelector('#cwHighlight .syntax-k'));
      assert.equal(await page.locator('#cwHighlight').textContent(), scrollingCode + '\u200b');
      await page.unroute('**/api/scripts/highlight');
      await page.locator('#cwCode').focus(); await page.keyboard.press('Control+End');
      await page.locator('#cwCode').evaluate(el => {el.scrollLeft = 200;});
      await page.waitForFunction(() => {
        const input = document.getElementById('cwCode'), painted = document.getElementById('cwHighlight');
        return input.scrollTop > 0 && input.scrollLeft > 0 && input.scrollTop === painted.scrollTop
          && input.scrollLeft === painted.scrollLeft && document.getElementById('cwGutter').scrollTop === input.scrollTop;
      });
      await page.setViewportSize({width: 780, height: 900});
      await page.waitForFunction(() => document.getElementById('cwHighlight').clientWidth === document.getElementById('cwCode').clientWidth);
      await page.setViewportSize({width: 1440, height: 1000});
      await page.locator('#cwCode').fill(code);
      await page.waitForFunction(() => document.querySelector('#cwHighlight .syntax-k'));
      await page.locator('#cwReferenceDetails summary').click();
      await page.waitForFunction(() => document.querySelector('#cwReference .syntax-k'));
      assert.equal(await page.locator('#cwReference').textContent(), scaffold);
      if (process.env.STUDIO_TEST_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_TEST_SCREENSHOT});
      await page.locator('#cwNext').click();
      await page.waitForFunction(() => document.getElementById('cwNext').textContent === 'Add to recipe' && !document.getElementById('cwNext').disabled);
      await page.locator('#cwNext').click();
      await page.waitForFunction(() => !document.getElementById('customDiagnosticWizard'));
      const added = await page.evaluate(() => state.summary.model.scripts.find(script => script.diagnostic === 'regional_temperature'));
      assert.deepEqual(added.parameters, {threshold: 2, enabled: true, label: '2'});
      assert.deepEqual(added.ancestors, ['temperature/tas']);
      assert.match(added.path, /script-copies\/[^/]+\/custom_diagnostics\/regional_temperature\/calculate.py$/);
      await page.locator('#undoRecipe').click();
      await page.waitForFunction(() => !state.summary.model.scripts.some(script => script.diagnostic === 'regional_temperature'));
      assert.equal(await page.evaluate(() => state.yaml), initial);
      await page.locator('#redoRecipe').click();
      await page.waitForFunction(() => state.summary.model.scripts.some(script => script.diagnostic === 'regional_temperature'));
      await page.evaluate(() => StudioDiagnosticEditor.open('regional_temperature'));
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      assert.equal(await page.locator('#deCode').inputValue(), code);
      await page.keyboard.press('Escape');

      // A second diagnostic can introduce an input with the chosen preparation.
      await page.locator('#dwCustomDiagnostic').click();
      await page.locator('#cwName').fill('new_input');
      await page.locator('#cwDescription').fill('New variable input');
      await page.locator('#cwNext').click();
      await page.locator('#cwInputMode').selectOption('new');
      await page.locator('#cwVariableName').fill('air_temperature');
      await page.locator('#cwShortName').fill('tas');
      await page.locator('#cwProfile').selectOption('annual');
      await page.locator('#cwNext').click(); await page.locator('#cwCode').fill(code);
      await page.locator('#cwNext').click();
      await page.waitForFunction(() => document.getElementById('cwNext').textContent === 'Add to recipe' && !document.getElementById('cwNext').disabled);
      // Changes during review must require another review, never overwrite edits.
      await page.evaluate(() => {state.yaml += '# Intervening edit\n';});
      await page.locator('#cwNext').click();
      assert.match(await page.locator('#cwStatus').textContent(), /changed/);
      assert.equal(await page.locator('#cwStepTitle').textContent(), 'Adapt your Python code');
      await page.locator('#cwNext').click();
      await page.waitForFunction(() => document.getElementById('cwNext').textContent === 'Add to recipe' && !document.getElementById('cwNext').disabled);
      await page.locator('#cwNext').click();
      await page.waitForFunction(() => !document.getElementById('customDiagnosticWizard'));
      const group = await page.evaluate(() => state.summary.model.groups.find(group => group.id === 'new_input/air_temperature'));
      assert.equal(group.profile, 'annual'); assert.equal(group.inputs.length, 1);
      assert.match(await page.evaluate(() => state.yaml), /Intervening edit/);
      assert.deepEqual(errors, []);
    } finally { if (browser) await browser.close(); server.kill('SIGTERM'); }
  });
