// Optional browser regression: STUDIO_BROWSER_TESTS=1 node --test tests/test_report_browser.cjs
// Requires Playwright and Chromium; STUDIO_TEST_PYTHON and STUDIO_CHROME_BIN can select executables.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

test('report figures render through a SameSite-authenticated proxy without relaxing the sandbox',
  {skip: !process.env.STUDIO_BROWSER_TESTS, timeout: 30000}, async () => {
    const {chromium} = require('playwright');
    const root = path.join(__dirname, '..');
    // Generate responses through the real report handler, using an isolated run.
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
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/></svg>'
    (output / 'a plot.png').write_bytes(png)
    (output / 'b.svg').write_bytes(svg)
    source = '''<!doctype html><html><body><h1>Report figures</h1>
<button onclick="document.body.dataset.filtered='yes'">Filter</button>
<a href="plots/a%20plot.png"><img src="plots/a%20plot.png" alt="PNG figure"></a>
<img src="plots/b.svg" alt="SVG figure"></body></html>'''
    (output.parent / 'index.html').write_text(source)
    record = {'id': 'aabbccddeeff', 'remote_dir': str(root / 'run'), 'transport': 'local'}
    (root / 'aabbccddeeff.json').write_text(json.dumps(record))
    with patch.object(app, 'STATE', root), patch.object(app, 'monitor_user'):
        url = app.job_report(record['id'], 'recipe/index.html')['url']
        _, run, ticket, relative = url.split('/', 3)
        response = app.report_file(run, ticket, relative)
    print(json.dumps({'url': url, 'html': response.body.decode(), 'raw': source,
                      'headers': dict(response.headers), 'png': base64.b64encode(png).decode(),
                      'svg': svg.decode()}))
`], {cwd: root, encoding: 'utf8'});
    assert.equal(fixture.status, 0, fixture.stderr);
    const data = JSON.parse(fixture.stdout);
    const prefix = '/node/test/12345/studio/';
    let rejected = 0;
    const iframe = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8')
      .match(/<iframe id="reportFrame"[^>]*><\/iframe>/)[0].replace(' hidden', '');
    const server = http.createServer((req, res) => {
      if (req.url === prefix || req.url === prefix + '?raw=1') {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader('Set-Cookie', 'session=test; SameSite=Lax; HttpOnly; Path=/');
        res.end(iframe.replace('><', ` src="${prefix + data.url}${req.url.endsWith('?raw=1') ? '?raw=1' : ''}"><`));
        return;
      }
      if (req.headers.cookie !== 'session=test') {
        rejected++;
        res.writeHead(401, {'Content-Type': 'text/html'});
        res.end('Proxy login required');
        return;
      }
      if (req.url.split('?')[0] === prefix + data.url) {
        const headers = {...data.headers};
        delete headers['content-length'];
        res.writeHead(200, headers);
        res.end(req.url.endsWith('?raw=1') ? data.raw : data.html);
      } else if (req.url.endsWith('/a%20plot.png')) {
        res.writeHead(200, {'Content-Type': 'image/png'});
        res.end(Buffer.from(data.png, 'base64'));
      } else if (req.url.endsWith('/b.svg')) {
        res.writeHead(200, {'Content-Type': 'image/svg+xml'});
        res.end(data.svg);
      } else { res.writeHead(404); res.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
      browser = await chromium.launch({headless: true, executablePath: process.env.STUDIO_CHROME_BIN,
        args: ['--no-sandbox']});
      const context = await browser.newContext();
      const page = await context.newPage();
      const origin = `http://127.0.0.1:${server.address().port}`;
      const widths = frame => frame.locator('img').evaluateAll(images => images.map(img => img.naturalWidth));
      await page.goto(origin + prefix + '?raw=1', {waitUntil: 'networkidle'});
      assert.deepEqual(await widths(page.frames()[1]), [0, 0], 'Original image requests lose the proxy cookie');
      assert.equal(rejected, 2);
      rejected = 0;
      await page.goto(origin + prefix, {waitUntil: 'networkidle'});
      const frame = page.frames()[1];
      assert.ok((await widths(frame)).every(width => width > 0));
      assert.equal(rejected, 0, 'Embedded figures need no unauthenticated proxy requests');
      await frame.getByRole('button', {name: 'Filter'}).click();
      assert.equal(await frame.locator('body').getAttribute('data-filtered'), 'yes');
      assert.equal(await frame.evaluate(() => {
        try { return !!parent.document.body; } catch (_) { return false; }
      }), false, 'Report scripts cannot access Studio');
      assert.equal(await frame.locator('a').getAttribute('href'), 'plots/a%20plot.png');
      const separateTab = await context.newPage();
      await separateTab.goto(origin + prefix + data.url, {waitUntil: 'networkidle'});
      assert.ok((await widths(separateTab)).every(width => width > 0), 'Open in new tab also renders figures');
    } finally {
      if (browser) await browser.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
