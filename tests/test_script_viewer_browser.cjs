// STUDIO_BROWSER_TESTS=1 node --test tests/test_script_viewer_browser.cjs
// Requires Playwright and Chromium; STUDIO_TEST_PYTHON/STUDIO_CHROME_BIN select executables.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');

test('Overview source opens the shared editor with safe live highlighting and exact copying',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 60000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    const token = 'diagnostic-source-browser-test-token';
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_ACCESS_TOKEN='diagnostic-source-browser-test-token',
                  ESMVAL_GUI_DEPLOYMENT='', ESMVAL_GUI_EXECUTION='local')
import uvicorn
from esmval_gui import app
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    app.STATE = root / 'state'
    recipes = root / 'recipes'; recipes.mkdir()
    scripts = root / 'diag_scripts'; scripts.mkdir()
    os.environ['ESMVAL_GUI_RECIPE_ROOT'] = str(recipes)
    (recipes / 'recipe_source.yml').write_text('''documentation:
  title: Diagnostic source demo
  description: Inspect diagnostic code inside Studio.
diagnostics:
  temperature:
    scripts:
      python: {script: plot.py, threshold: 2}
      r: {script: plot.R}
      ncl: {script: plot.ncl}
      empty: {script: empty.py}
      missing: {script: missing.py}
  another_diagnostic:
    scripts:
      python: {script: plot.py, threshold: 9}
''')
    source = '\n"""Plot annual temperature.\n\nKeep blank lines and Unicode: température.\n"""\nimport numpy as np\n\n# Display HTML as code: <img src=x onerror="window.sourceExecuted=true">\ndef annual_mean(values):\n\treturn np.mean(values, axis=0) + 42\n\nlabel = "Annual temperature"\n'
    source += '# A long comment ' + 'for horizontal scrolling ' * 12 + '\n'
    source += '\n'.join(f'# More diagnostic code, line {n}' for n in range(50))
    (scripts / 'plot.py').write_text(source, encoding='utf-8')
    (scripts / 'plot.R').write_text('# R diagnostic\nplot <- function(x) {\n  if (TRUE) print("Temperature")\n  42\n}\n')
    (scripts / 'plot.ncl').write_text('; NCL diagnostic\nbegin\n  x = 42\n  print("Temperature")\nend\n')
    (scripts / 'empty.py').write_text('')
    sock = socket.socket(); sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1], 'source': source}), flush=True)
    uvicorn.Server(uvicorn.Config(app.app, log_level='error')).run(sockets=[sock])
`], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '';
    server.stderr.on('data', chunk => {stderr += chunk;});
    let browser, page;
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
      const context = await browser.newContext({viewport: {width: 1440, height: 1000}, permissions: ['clipboard-read', 'clipboard-write']});
      page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${fixture.port}`);
      // Let the initial unauthenticated health request settle before unlocking.
      await page.waitForFunction(() => document.getElementById('authError').textContent.length > 0);
      await page.locator('#authTokenInput').fill(token);
      await page.locator('#authSubmit').click();
      await page.locator('.recipe-card').first().click();
      await page.locator('[data-tab="pipeline"]').click();
      await page.locator('.pipeline-item.diagnostic').first().click();
      const buttons = page.locator('.view-script');
      await buttons.nth(0).click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      assert.equal(await page.locator('#dePath').textContent(), 'plot.py');
      assert.equal(await page.locator('#deGutter').textContent(), fixture.source.split('\n').map((_, index) => index + 1).join('\n'));
      assert.equal(await page.locator('#deHighlight').textContent(), fixture.source + '\u200b');
      assert.equal(await page.locator('#deCode').inputValue(), fixture.source);
      assert.equal(await page.locator('[data-param-value]').inputValue(), '2');
      assert.equal(await page.locator('#deHighlight img, #deHighlight script').count(), 0);
      assert.equal(await page.evaluate(() => window.sourceExecuted), undefined);
      assert.ok(await page.locator('.syntax-k').count());
      const keywordColour = await page.locator('.syntax-k').first().evaluate(node => getComputedStyle(node).color);
      assert.notEqual(keywordColour, await page.locator('#deHighlight').evaluate(node => getComputedStyle(node).color));
      await page.locator('#deCopy').click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fixture.source);
      const edited = '\n# <img src=x onerror="window.sourceExecuted=true">\ndef edited():\n\treturn "Température", 43\n\n';
      await page.locator('#deCode').fill(edited);
      await page.waitForFunction(() => document.querySelector('#deHighlight .syntax-nf')?.textContent === 'edited');
      assert.equal(await page.locator('#deHighlight').textContent(), edited + '\u200b');
      assert.equal(await page.locator('#deGutter').textContent(), '1\n2\n3\n4\n5\n6');
      assert.equal(await page.locator('#deHighlight img').count(), 0);
      await page.locator('#deCopy').click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), edited);
      await page.locator('#deReset').click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      await page.locator('#deCode').focus();
      await page.keyboard.press('Control+End');
      await page.waitForFunction(() => document.getElementById('deCode').scrollTop > 0);
      assert.equal(await page.locator('#deHighlight').evaluate(el => el.scrollTop), await page.locator('#deCode').evaluate(el => el.scrollTop));
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#diagnosticCodeEditor').isVisible(), false);
      assert.equal(await buttons.nth(0).evaluate(node => node === document.activeElement), true);
      await page.locator('#themeToggle').click();
      await buttons.nth(0).click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      assert.equal(await page.locator('#deHighlight').evaluate(node => node.scrollTop), 0);
      assert.equal(await page.locator('.syntax-k').first().evaluate(node => getComputedStyle(node).color), keywordColour);
      if (process.env.STUDIO_TEST_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_TEST_SCREENSHOT});
      await page.locator('#deClose').click();
      for (const [index, language] of [[1, 'R'], [2, 'NCL']]) {
        await buttons.nth(index).click();
        await page.waitForFunction(() => !document.getElementById('deCode').disabled);
        assert.match(await page.locator('#deCodeMeta').textContent(), new RegExp(`^${language} ·`));
        assert.ok(await page.locator('#deHighlight [class^="syntax-k"]').count());
        await page.keyboard.press('Escape');
      }
      await buttons.nth(3).click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      assert.equal(await page.locator('#deCode').inputValue(), '');
      assert.equal(await page.locator('#deGutter').textContent(), '1');
      await page.keyboard.press('Escape');
      await buttons.nth(4).click();
      await page.waitForFunction(() => document.getElementById('deMessage').textContent.includes('not available'));
      assert.equal(await page.locator('#deCode').isDisabled(), true);
      await page.keyboard.press('Escape');

      // A slow response must not overwrite another script opened after closing it.
      let release;
      const requested = new Promise(resolve => {release = resolve;});
      let finish;
      const responseGate = new Promise(resolve => {finish = resolve;});
      await page.route('**/api/scripts/source?path=plot.ncl', async route => {
        const response = await route.fetch();
        release(); await responseGate; await route.fulfill({response});
      });
      await buttons.nth(2).click(); await requested;
      await page.keyboard.press('Escape');
      await buttons.nth(0).click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      const lateResponse = page.waitForResponse('**/api/scripts/source?path=plot.ncl');
      finish(); await lateResponse;
      assert.equal(await page.locator('#dePath').textContent(), 'plot.py');
      assert.match(await page.locator('#deCodeMeta').textContent(), /^Python ·/);
      await page.setViewportSize({width: 390, height: 844});
      assert.ok(await page.locator('.de-dialog').evaluate(node => node.getBoundingClientRect().right <= innerWidth));
      assert.ok(await page.locator('#deHighlight').evaluate(node => node.scrollWidth > node.clientWidth));
      await page.setViewportSize({width: 1440, height: 1000});
      // Saving from the graph updates this task, even when another diagnostic
      // uses the same script name and original path.
      await page.locator('#deCode').fill(fixture.source + '\n# Saved from Overview\n');
      await page.locator('[data-param-value]').fill('5');
      await page.locator('#deApply').click();
      await page.waitForFunction(() => document.getElementById('deMessage').textContent.startsWith('Local copy saved'));
      const tasks = await page.evaluate(() => state.summary.model.scripts);
      assert.ok(tasks[0].path.includes('/script-copies/'));
      assert.equal(tasks[0].parameters.threshold, 5);
      assert.equal(tasks.at(-1).path, 'plot.py');
      assert.equal(tasks.at(-1).parameters.threshold, 9);
      assert.deepEqual(errors, []);
    } catch (error) {
      const pageState = page ? (await page.locator('body').innerText()).slice(-4000) : '';
      throw new Error(`${error.message}\nPage state: ${pageState}\nServer: ${stderr}`, {cause: error});
    } finally {
      await browser?.close();
      server.kill();
    }
  });
