// STUDIO_BROWSER_TESTS=1 STUDIO_TEST_PYTHON=.venv/bin/python node --test tests/test_diagnostic_workspace_browser.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');

test('diagnostic workspace edits exact inputs, task connections and YAML with undo',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 90000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..'), token = 'diagnostic-workspace-browser-test-token';
    const server = spawn(process.env.STUDIO_TEST_PYTHON || 'python', ['-u', '-c', String.raw`
import json, os, socket, tempfile
from pathlib import Path
os.environ.update(ESMVAL_GUI_ACCESS_TOKEN='diagnostic-workspace-browser-test-token', ESMVAL_GUI_EXECUTION='local', ESMVAL_GUI_DEPLOYMENT='')
import uvicorn
from esmval_gui import app
with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp); library = base / 'recipes'; library.mkdir()
    scripts = base / 'diag_scripts'; scripts.mkdir()
    os.environ['ESMVAL_GUI_RECIPE_ROOT'] = str(library)
    app.STATE = base / 'state'
    config = base / 'config'; config.mkdir()
    (config / 'gadi.yml').write_text('log_level: info')
    os.environ['ESMVALTOOL_CONFIG_DIR'] = str(config)
    docs = base / 'docs'; figures = docs / 'recipes' / 'figures'; figures.mkdir(parents=True)
    os.environ['ESMVAL_GUI_DOCS_ROOT'] = str(docs)
    blocks = []
    for number in ['1', '10', '11']:
        (figures / f'figure_{number}.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="lightblue"/></svg>')
        blocks.append(f'.. figure:: /recipes/figures/figure_{number}.svg\n\n   Figure {number}: Example output.\n')
    (docs / 'recipes' / 'recipe_workspace.rst').write_text('Workspace\n=========\n\n' + '\n'.join(blocks))
    (library / 'recipe_workspace.yml').write_text(Path('tests/fixtures/recipe_diagnostic_workspace.yml').read_text())
    for name in ['compute', 'plot', 'report']:
        (scripts / f'example_{name}.py').write_text('"""Compare temperature inputs.\n\nProduces a documented example output.\n"""\n')
    sock = socket.socket(); sock.bind(('127.0.0.1', 0))
    print(json.dumps({'port': sock.getsockname()[1]}), flush=True)
    uvicorn.Server(uvicorn.Config(app.app, log_level='error')).run(sockets=[sock])
`], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '', browser;
    server.stderr.on('data', value => {stderr += value;});
    try {
      const port = await new Promise((resolve, reject) => {
        let data = '';
        server.stdout.on('data', chunk => { data += chunk; if (data.includes('\n')) resolve(JSON.parse(data.split('\n')[0]).port); });
        server.on('error', reject); server.on('exit', code => reject(Error(`Server exited ${code}: ${stderr}`)));
      });
      browser = await chromium.launch({headless: true, executablePath: process.env.STUDIO_CHROME_BIN});
      const page = await browser.newPage({viewport: {width: 1600, height: 1100}});
      page.setDefaultTimeout(10000);
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(value => sessionStorage.setItem('esmval-gui-access-token', value), token);
      await page.goto(`http://127.0.0.1:${port}`);
      await page.locator('#studioSettingsButton').click();
      await page.getByText('ESMValTool configuration', {exact: true}).click();
      const picker = page.waitForEvent('filechooser');
      await page.getByRole('button', {name: 'Open YAML files'}).click();
      await (await picker).setFiles([
        {name: 'base.yml', mimeType: 'application/yaml', buffer: Buffer.from('output_dir: /base')},
        {name: 'site.yml', mimeType: 'application/yaml', buffer: Buffer.from('output_dir: /site')},
      ]);
      const merged = page.locator('#configSettings');
      await merged.getByText('/site', {exact: true}).waitFor();
      await page.getByRole('button', {name: 'Move site.yml earlier'}).click();
      await merged.getByText('/base', {exact: true}).waitFor();
      await page.locator('#cancelSettings').click();
      await page.locator('.recipe-card').first().click();
      await page.locator('[data-tab="diagnostics"]').click();
      await page.getByRole('heading', {name: 'Compare temperature climatologies', exact: true}).waitFor();
      assert.equal(await page.locator('.dw-flow>section').count(), 6);
      assert.equal(await page.locator('#dwDiagnostic').count(), 0);
      assert.equal(await page.locator('[data-dw-diagnostic="report"]').isVisible(), true);
      assert.equal(await page.locator('.dw-recipe-examples .dw-thumbnail').count(), 3);
      const example = page.locator('.dw-recipe-examples .dw-thumbnail').first();
      await example.scrollIntoViewIfNeeded();
      await example.locator('img:not([hidden])').waitFor();
      await example.click();
      await page.locator('#dwFigureViewer img:not([hidden])').waitFor();
      assert.match(await page.locator('#dwFigureViewer').textContent(), /not a result from your run/);
      await page.keyboard.press('Escape');
      await page.locator('#dwFigureViewer').waitFor({state: 'detached'});
      assert.equal(await page.locator('#dwFigureViewer').count(), 0);
      await page.locator('[data-dw-diagnostic="report"] [data-dw-panel="analysis"]').click();
      assert.match(await page.locator('#dwPanelHeading').textContent(), /Summarise the comparison/);
      assert.equal(await page.locator('[data-script="report/summary"]').isVisible(), true);
      await page.locator('[data-dw-panel=""]').click();
      assert.equal(await page.locator('#dwPanel').isVisible(), false);
      assert.equal(await page.locator('#librarySidebar').isVisible(), false);
      assert.equal(await page.locator('#diagnosticWorkspace table:visible').count(), 0);
      for (const tab of ['pipeline', 'builder', 'yaml', 'changes']) {
        assert.equal(await page.locator(`[data-tab="${tab}"]`).isVisible(), true, `${tab} must remain accessible`);
      }
      assert.equal(await page.locator('[data-tab="config"], [data-dw-tab="config"]').count(), 0);
      await page.locator('#studioSettingsButton').click();
      assert.equal(await merged.getByText('/base', {exact: true}).isVisible(), true);
      await page.locator('#configClear').click();
      await page.locator('#configFileList .config-empty').waitFor();
      await page.locator('#defaultComputeProject').fill('ab12');
      await page.getByRole('button', {name: 'Load from Gadi'}).click();
      await merged.getByText('info', {exact: true}).waitFor();
      assert.doesNotMatch(await page.locator('#studioProjectLabel').textContent(), /ab12/);
      await page.getByRole('button', {name: 'Save settings'}).click();
      await page.locator('#settingsModal').waitFor({state: 'hidden'});
      assert.match(await page.locator('#studioProjectLabel').textContent(), /ab12/);
      await page.locator('[data-dw-editor="temperature"]').click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      const originalCode = await page.locator('#deCode').inputValue();
      if (process.env.STUDIO_TEST_EDITOR_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_TEST_EDITOR_SCREENSHOT});
      await page.locator('#deCode').fill('def broken(');
      await page.locator('#deApply').click();
      await page.waitForFunction(() => document.getElementById('deMessage').textContent.includes('syntax error'));
      assert.equal(await page.evaluate(() => state.summary.model.scripts[0].path), 'example_compute.py');
      await page.locator('#deCode').fill(originalCode + '\n# Local code edit\n');
      await page.locator('[data-param-value]').fill('{"preserve_this": true, "threshold": 2}');
      await page.locator('#deApply').click();
      await page.waitForFunction(() => state.summary.model.scripts[0].path.includes('/script-copies/'));
      await page.waitForFunction(() => document.getElementById('deMessage').textContent.startsWith('Local copy saved'));
      const copiedPath = await page.evaluate(() => state.summary.model.scripts[0].path);
      assert.equal(await page.evaluate(() => state.summary.model.scripts[0].parameters.custom_options.threshold), 2);
      const sourceCopies = await page.evaluate(async () => ({
        original: await api('/scripts/source?path=example_compute.py'),
        copy: await api('/scripts/source?path=' + encodeURIComponent(state.summary.model.scripts[0].path)),
      }));
      assert.equal(sourceCopies.original.source, originalCode);
      assert.match(sourceCopies.copy.source, /Local code edit/);
      assert.equal(sourceCopies.copy.origin_path, 'example_compute.py');
      await page.locator('#deCode').fill(originalCode + '\n# Pending draft\n');
      await page.mouse.click(5, 5);
      await page.locator('#diagnosticCodeEditor').waitFor({state: 'hidden'});
      await page.locator('[data-tab="pipeline"]').click();
      await page.locator('.pipeline-item.diagnostic').first().click();
      await page.locator('.view-script').first().click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      assert.match(await page.locator('#deCode').inputValue(), /Pending draft/);
      assert.match(await page.locator('[data-param-value]').inputValue(), /"threshold": 2/);
      await page.locator('#deClose').click();
      await page.locator('[data-tab="diagnostics"]').click();
      await page.locator('[data-dw-editor="temperature"]').click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      assert.match(await page.locator('#deCode').inputValue(), /Pending draft/);
      await page.locator('#deReset').click();
      await page.waitForFunction(() => !document.getElementById('deCode').disabled);
      await page.locator('#deClose').click();
      await page.locator('#undoRecipe').click();
      await page.waitForFunction(() => state.summary.model.scripts[0].path === 'example_compute.py');
      await page.locator('#redoRecipe').click();
      await page.waitForFunction(path => state.summary.model.scripts[0].path === path, copiedPath);
      await page.locator('#undoRecipe').click();
      await page.waitForFunction(() => state.summary.model.scripts[0].path === 'example_compute.py');
      await page.locator('[data-dw-input-group="temperature/model_tas"]').click();
      await page.locator('.dw-count').click();
      assert.equal(await page.locator('#dwPanel').isVisible(), false);
      await page.locator('[data-dw-input-group="temperature/model_tas"]').click();
      assert.equal(await page.locator('[data-group="temperature/model_tas"] tbody tr').count(), 2);
      assert.match(await page.locator('[data-group="temperature/model_tas"]').textContent(), /1980–2000/);
      await page.locator('[data-dw-input="temperature/model_tas:1"]').click();
      assert.match(await page.locator('.dw-effective').textContent(), /r2i1p1f1/);
      assert.match(await page.locator('.dw-effective').textContent(), /1990/);

      await page.locator('[data-group="temperature/model_tas"] [data-dw-edit="dataset"]').nth(1).click();
      await page.waitForFunction(() => document.querySelector('[data-field="ensemble"]')?.value === 'r2i1p1f1');
      await page.locator('[data-field="start_year"]').fill('1992');
      await page.locator('#saveNodeFields').click();
      await page.waitForFunction(() => state.summary.model.inputs[1].facets.start_year === 1992);
      assert.equal(await page.evaluate(() => state.summary.model.inputs[0].facets.start_year), 1980);
      await page.locator('#undoRecipe').click();
      await page.waitForFunction(() => state.summary.model.inputs[1].facets.start_year === 1990);

      await page.locator('[data-dw-profile="temperature/model_tas"]').selectOption('annual');
      await page.waitForFunction(() => state.summary.model.groups[0].profile === 'annual');
      await page.locator('[data-dw-diagnostic="temperature"] .dw-purpose [data-dw-panel="analysis"]').click();
      assert.equal(await page.locator('.dw-input-table:visible').count(), 0);
      await page.locator('[data-script="temperature/compute"]>summary').click();
      await page.locator('[data-script="temperature/compute"] [data-dw-edit="script"]').click();
      await page.locator('[data-dw-ancestor="reference_tas"]').uncheck();
      await page.locator('#saveNodeFields').click();
      await page.waitForFunction(() => state.summary.model.scripts[0].ancestors.length === 1);
      assert.deepEqual(await page.evaluate(() => state.summary.model.scripts[0].parameters), {custom_options: {preserve_this: true}});
      await page.locator('#undoRecipe').click();
      await page.waitForFunction(() => state.summary.model.scripts[0].ancestors.length === 2);

      await page.locator('.dw-analysis-actions [data-dw-edit="diagnostic"]').click();
      await page.locator('#nodeName').fill('climate');
      await page.locator('#saveNodeFields').click();
      await page.waitForFunction(() => state.summary.model.scripts.some(script => script.id === 'report/summary' && script.ancestors.includes('climate/plot')));
      await page.locator('[data-script="climate/compute"]>summary').click();
      await page.locator('[data-script="climate/compute"] .dw-docs summary').click();
      await page.waitForFunction(() => document.querySelector('[data-script="climate/compute"] .dw-doc-content').textContent.includes('Produces a documented'));
      await page.locator('.dw-options>summary').click();
      await page.locator('.dw-options [data-dw-source]').click();
      assert.equal(await page.locator('#yamlTab').evaluate(el => el.classList.contains('active')), true);
      assert.match(await page.locator('#yamlEditor').evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), /climate:/);
      await page.locator('[data-tab="diagnostics"]').click();
      await page.locator('[data-dw-panel=""]').click();
      if (process.env.STUDIO_TEST_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_TEST_SCREENSHOT, fullPage: true});
      const lightBackground = await page.locator('.dw-purpose').first().evaluate(el => getComputedStyle(el).backgroundColor);
      await page.locator('#themeToggle').click();
      assert.notEqual(await page.locator('.dw-purpose').first().evaluate(el => getComputedStyle(el).backgroundColor), lightBackground);
      await page.locator('[data-dw-diagnostic="climate"] [data-dw-panel="outputs"]').click();
      assert.match(await page.locator('.dw-products').textContent(), /recipe does not list its output products separately/);
      await page.locator('[data-dw-panel=""]').click();
      await page.setViewportSize({width: 768, height: 1000});
      assert.equal(await page.locator('#diagnosticWorkspace').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      await page.locator('[data-dw-input-group="climate/model_tas"]').click();
      assert.equal(await page.locator('#diagnosticWorkspace').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      await page.setViewportSize({width: 1600, height: 1100});
      await page.locator('[data-dw-diagnostic="report"] [data-dw-panel="analysis"]').click();
      await page.locator('.dw-analysis-actions [data-dw-edit="diagnostic"]').click();
      await page.locator('#nodeName').fill('summary_report');
      await page.locator('#saveNodeFields').click();
      await page.locator('[data-dw-diagnostic="summary_report"] #dwPanel').waitFor();
      assert.match(await page.locator('#dwPanelHeading').textContent(), /Summarise the comparison/);
      // Numbered diagnostics must use their own examples, not the recipe's hero image.
      await page.setViewportSize({width: 1600, height: 1100});
      await page.route('**/api/docs-figure/recipes/figures/figure_11.svg', route => route.fulfill({status: 404, body: 'Missing'}));
      await page.evaluate(() => setRecipe('diagnostics: {Figure_1: {description: First}, Figure_10: {description: Tenth}, Figure_11: {description: Missing image}, Other: {description: No match}}', 'numbered.yml', false, state.libraryInfo));
      await page.locator('[data-dw-diagnostic="Figure_10"]').waitFor();
      assert.equal(await page.locator('.dw-diagnostic-row').count(), 4);
      assert.match(await page.locator('[data-dw-diagnostic="Figure_1"] img').getAttribute('data-dw-image'), /figure_1\.svg$/);
      assert.match(await page.locator('[data-dw-diagnostic="Figure_10"] img').getAttribute('data-dw-image'), /figure_10\.svg$/);
      assert.equal(await page.locator('[data-dw-diagnostic="Other"] img').count(), 0);
      await page.locator('[data-dw-diagnostic="Figure_10"] img:not([hidden])').waitFor();
      await page.locator('[data-dw-diagnostic="Figure_11"]').scrollIntoViewIfNeeded();
      await page.getByText('Example unavailable', {exact: true}).waitFor();
      await page.locator('[data-dw-diagnostic="Figure_10"] .dw-thumbnail').click();
      await page.locator('#dwFigureViewer img:not([hidden])').waitFor();
      assert.match(await page.locator('#dwFigureViewer').textContent(), /Figure 10:/);
      await page.keyboard.press('Escape');
      await page.locator('#dwFigureViewer').waitFor({state: 'detached'});
      await page.evaluate(() => setRecipe('diagnostics: {Figure_1: {}, Figure_1-2: {}}', 'variants.yml', false, state.libraryInfo));
      await page.locator('[data-dw-diagnostic="Figure_1-2"]').waitFor();
      assert.equal(await page.locator('.dw-diagnostic-row img').count(), 0, 'Ambiguous variants must not receive an arbitrary image');
      assert.equal(await page.locator('.dw-recipe-examples .dw-thumbnail').count(), 3);
      await page.evaluate(() => setRecipe('diagnostics: {Local: {description: No documentation}}', 'local.yml'));
      await page.locator('[data-dw-diagnostic="Local"]').waitFor();
      assert.equal(await page.locator('#diagnosticWorkspace img').count(), 0);
      assert.equal(await page.locator('#dwFigureViewer').count(), 0);
      assert.deepEqual(errors, []);
    } finally { if (browser) await browser.close(); server.kill('SIGTERM'); }
  });
