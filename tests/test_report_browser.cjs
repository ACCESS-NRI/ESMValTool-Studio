// STUDIO_BROWSER_TESTS=1 node --test tests/test_report_browser.cjs
// Requires Playwright and Chromium; STUDIO_TEST_PYTHON/STUDIO_CHROME_BIN select executables.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

test('dedicated gallery previews, filters and downloads retain proxy authentication',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 60000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    const fixture = spawnSync(process.env.STUDIO_TEST_PYTHON || 'python', ['-c', String.raw`
import base64, json, os, tempfile
from pathlib import Path
from unittest.mock import patch
os.environ['ESMVAL_GUI_EXECUTION'] = 'local'
from esmval_gui import app
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    output = root / 'run/output/recipe/plots'
    output.mkdir(parents=True)
    png = Path('web/esmvaltool-logo.png').read_bytes()
    (output / 'a plot.png').write_bytes(png)
    (output / 'b.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/><script>parent.svgScriptExecuted=true</script></svg>')
    (output / 'two-pages.pdf').write_bytes(Path('tests/fixtures/two-pages.pdf').read_bytes())
    (output / 'a_citation.bibtex').write_text('@article{reference}')
    (output / 'a_provenance.xml').write_text('<provenance/>')
    source = Path('tests/fixtures/gallery-report.html').read_text()
    for index in range(10):
        (output / f'extra-{index}.png').write_bytes(png)
        source += f'<figure><img src="plots/extra-{index}.png"><figcaption>Extra figure {index}</figcaption></figure>'
    (output.parent / 'index.html').write_text(source)
    record = {'id': 'aabbccddeeff', 'remote_dir': str(root / 'run'), 'transport': 'local'}
    (root / 'aabbccddeeff.json').write_text(json.dumps(record))
    files = {}
    with patch.object(app, 'STATE', root), patch.object(app, 'monitor_user'):
        manifest = app.job_gallery(record['id'], 'recipe/index.html')
        fallback = app.job_gallery(record['id'])
        for target in output.iterdir():
            relative = 'recipe/plots/' + target.name
            for page in range(2 if target.suffix == '.pdf' else 0 if target.suffix == '.bibtex' else 1):
                response = app.job_output(record['id'], relative, page=page)
                data = response.body if hasattr(response, 'body') else Path(response.path).read_bytes()
                files[f'{relative}|{page}'] = {'body': base64.b64encode(data).decode(), 'type': response.media_type, 'headers': dict(response.headers)}
            files[f'{relative}|download'] = {'body': base64.b64encode(target.read_bytes()).decode(), 'type': 'application/octet-stream', 'headers': {'Content-Disposition': f'attachment; filename="{target.name}"'}}
    print(json.dumps({'manifest': manifest, 'fallback': fallback, 'files': files}))
`], {cwd: root, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024});
    assert.equal(fixture.status, 0, fixture.stderr);
    const data = JSON.parse(fixture.stdout);
    const prefix = '/node/test/12345/studio/';
    const app = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
    const results = html.slice(html.indexOf('<section id="resultsTab"'), html.indexOf('<section id="monitorTab"')).replace('tab-content results-tab', 'tab-content results-tab active');
    const bootstrap = `
      const $ = id => document.getElementById(id);
      const appBase = new URL('.', document.currentScript.src);
      const appUrl = path => new URL(path.replace(/^\\//, ''), appBase);
      const accessToken = 'test-output-token';
      const state = {selectedJob: 'aabbccddeeff', reportRequest: 0, reportPath: null};
      const activeRunTab = () => 'results';
      const showAuth = message => {throw Error(message);};
      ${app.slice(app.indexOf('function requestHeaders()'), app.indexOf('const variableName'))}
      ${app.slice(app.indexOf('async function api('), app.indexOf('function post('))}
      ${app.slice(app.indexOf('async function outputResponse('), app.indexOf('async function previewOutput('))}
      ${app.slice(app.indexOf('function setResultsMode('), app.indexOf('function fileSize('))}
      ${app.slice(app.indexOf("$('reportMode').addEventListener"), app.indexOf("$('outputKind').addEventListener"))}
      $('reportToolbar').hidden = false;
      $('reportSelect').innerHTML = '<option value="recipe/index.html">Climate report</option>';
      loadReport('recipe/index.html');
    `;
    let rejected = 0;
    const requests = [];
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://studio.test');
      if (url.pathname === prefix) {
        res.writeHead(200, {'Content-Type': 'text/html', 'Set-Cookie': 'session=test; SameSite=Lax; HttpOnly; Path=/'});
        res.end(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body>${results}<script src="report-gallery.js"></script><script src="bootstrap.js"></script></body></html>`);
      } else if (url.pathname === prefix + 'bootstrap.js') {
        res.writeHead(200, {'Content-Type': 'text/javascript'}); res.end(bootstrap);
      } else if (['style.css', 'report-gallery.js'].some(file => url.pathname === prefix + file)) {
        const file = url.pathname.split('/').pop();
        res.writeHead(200, {'Content-Type': file.endsWith('css') ? 'text/css' : 'text/javascript'});
        res.end(fs.readFileSync(path.join(root, 'web', file)));
      } else if (url.pathname === '/favicon.ico') {
        res.writeHead(204); res.end();
      } else {
        requests.push(req.url);
        if (req.headers.cookie !== 'session=test' || req.headers['x-esmval-token'] !== 'test-output-token') {
          rejected++; res.writeHead(401, {'Content-Type': 'application/json'}); res.end('{"detail":"Jupyter login required"}'); return;
        }
        if (url.pathname === prefix + 'api/jobs/aabbccddeeff/gallery') {
          res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify(url.searchParams.get('path') ? data.manifest : data.fallback));
        } else if (url.pathname === prefix + 'api/jobs/aabbccddeeff/output') {
          const file = data.files[`${url.searchParams.get('path')}|${url.searchParams.has('download') ? 'download' : url.searchParams.get('page') || 0}`];
          if (!file) {res.writeHead(404, {'Content-Type': 'application/json'}); res.end('{"detail":"Output file or job not found"}'); return;}
          const headers = {...file.headers, 'Content-Type': file.type}; delete headers['content-length'];
          res.writeHead(200, headers); res.end(Buffer.from(file.body, 'base64'));
        } else {res.writeHead(404); res.end();}
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
      browser = await chromium.launch({headless: true, executablePath: process.env.STUDIO_CHROME_BIN, args: ['--no-sandbox']});
      const page = await browser.newPage({viewport: {width: 1440, height: 1050}});
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      const location = `http://127.0.0.1:${server.address().port}${prefix}`;
      await page.goto(location);
      await page.locator('#reportOverview h2').waitFor();
      assert.equal(await page.locator('iframe').count(), 0);
      assert.match(await page.locator('#reportOverview').innerText(), /Climate & annual cycles/);
      await page.getByText('Authors', {exact: false}).first().click();
      assert.match(await page.locator('#reportOverview').innerText(), /Climate Scientist/);
      assert.equal(await page.locator('.figure-card').count(), 12);
      await page.waitForFunction(() => document.querySelector('.figure-card img')?.naturalWidth > 0);
      await page.locator('#figureNextPage').click();
      assert.equal(await page.locator('.figure-card').count(), 2);
      await page.locator('#figureSearch').fill('temperature');
      assert.equal(await page.locator('.figure-card').count(), 1);
      await page.locator('.figure-card').click();
      await page.waitForFunction(() => document.querySelector('#figureCanvas img')?.naturalWidth > 0);
      assert.equal(page.url(), location);
      assert.equal(page.frames().length, 1);
      assert.equal(await page.locator('#figureCaption').innerText(), 'Annual temperature cycle & reference.');
      await page.locator('#figureZoom').click();
      assert.equal(await page.locator('#figureZoom').getAttribute('aria-pressed'), 'true');
      let download = page.waitForEvent('download');
      await page.locator('#figureDownload').click();
      assert.equal((await download).suggestedFilename(), 'a plot.png');
      download = page.waitForEvent('download');
      await page.getByRole('button', {name: 'Download provenance'}).click();
      assert.equal((await download).suggestedFilename(), 'a_provenance.xml');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#figureViewer').isVisible(), false);
      assert.equal(await page.locator('.figure-card').evaluate(node => document.activeElement === node), true);
      await page.locator('#figureReset').click();
      await page.locator('#figureDiagnostic').selectOption('Maps');
      assert.equal(await page.locator('.figure-card').count(), 12);
      await page.locator('.figure-card').first().click();
      await page.waitForFunction(() => document.querySelector('#figureCanvas img')?.naturalWidth === 100);
      await page.keyboard.press('ArrowRight');
      await page.getByText('Page 1 of 2', {exact: true}).waitFor();
      await page.locator('#figurePdfNext').click();
      await page.getByText('Page 2 of 2', {exact: true}).waitFor();
      await page.keyboard.press('ArrowRight');
      await page.getByText('Output file or job not found', {exact: true}).waitFor();
      await page.locator('#closeFigureViewer').click();
      await page.locator('#figureKind').selectOption('pdf');
      assert.equal(await page.locator('.figure-card').count(), 1);
      await page.locator('#figureSearch').fill('no matching caption');
      await page.getByText('No figures match these filters.', {exact: true}).waitFor();
      await page.locator('#figureReset').click();
      // Refreshes and changing runs discard outstanding blobs and modal content.
      await page.locator('.figure-card').first().click();
      await page.waitForFunction(() => document.querySelector('#figureCanvas img')?.naturalWidth > 0);
      await page.evaluate(() => clearReport());
      assert.equal(await page.locator('#figureViewer').isVisible(), false);
      assert.equal(await page.locator('#figureCards img').count(), 0);
      await page.evaluate(() => loadReport(''));
      await page.getByText(/Figures available so far/).waitFor();
      await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
      await page.setViewportSize({width: 800, height: 900});
      assert.ok(await page.locator('#figureCards').evaluate(node => node.scrollWidth <= node.clientWidth));
      assert.equal(rejected, 0);
      assert.equal(await page.evaluate(() => !!(window.reportScriptExecuted || window.svgScriptExecuted)), false);
      assert.ok(requests.every(url => url.startsWith(prefix + 'api/jobs/')));
      assert.deepEqual(errors, []);
      if (process.env.STUDIO_TEST_SCREENSHOT) await page.screenshot({path: process.env.STUDIO_TEST_SCREENSHOT, fullPage: true});
    } finally {
      if (browser) await browser.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
