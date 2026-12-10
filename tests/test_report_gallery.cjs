const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');

function setup() {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, {value: '', hidden: false, textContent: '', innerHTML: ''});
    return elements.get(id);
  };
  const state = {selectedJob: 'first', reportRequest: 0, reportPath: null};
  const figureGallery = {data: null};
  const pending = [];
  const context = vm.createContext({$, state, figureGallery, escapeHtml: value => value,
    clearFigureGallery() {figureGallery.data = null;},
    renderFigureGallery(data, job) {figureGallery.data = data; figureGallery.job = job;},
    activeRunTab: () => 'results',
    api: url => new Promise((resolve, reject) => pending.push({url, resolve, reject})),
  });
  vm.runInContext(app.slice(app.indexOf('function clearReport()'), app.indexOf('function fileSize(')), context);
  return {context, $, state, figureGallery, pending};
}

test('a late report cannot replace figures from a newly selected run', async () => {
  const h = setup();
  const first = h.context.loadReport('recipe/index.html');
  h.context.clearReport(); h.state.selectedJob = 'second';
  const second = h.context.loadReport('other/index.html');
  h.pending[1].resolve({title: 'Second run'}); await second;
  h.pending[0].resolve({title: 'First run'}); await first;
  assert.equal(h.figureGallery.job, 'second');
  assert.equal(h.figureGallery.data.title, 'Second run');
  assert.equal(h.state.reportPath, 'other/index.html');
});

test('a failed old request cannot hide a newer collection and errors allow retry', async () => {
  const h = setup();
  const first = h.context.loadReport('first.html');
  const second = h.context.loadReport('second.html');
  h.pending[1].resolve({title: 'Current'}); await second;
  h.pending[0].reject(Error('Old request failed')); await first;
  assert.equal(h.$('reportStatus').hidden, true);
  assert.equal(h.figureGallery.data.title, 'Current');
  const failed = h.context.loadReport('missing.html');
  h.pending[2].reject(Error('Report disappeared')); await failed;
  assert.equal(h.state.reportPath, null);
  assert.equal(h.figureGallery.data, null);
  assert.equal(h.$('reportStatus').textContent, 'Report disappeared');
});

test('a run without a report loads a gallery and polling preserves filters until refresh', async () => {
  const h = setup();
  h.context.updateReport({available: true, reports: []});
  assert.equal(h.pending[0].url, '/jobs/first/gallery?path=');
  h.pending[0].resolve({title: 'Available figures'}); await new Promise(resolve => setImmediate(resolve));
  h.context.updateReport({available: true, reports: []});
  assert.equal(h.pending.length, 1, 'Polling must not clear gallery selection or filters');
  h.context.updateReport({available: true, reports: ['recipe/index.html']});
  assert.equal(h.pending[1].url, '/jobs/first/gallery?path=recipe%2Findex.html');
});

test('clearing a run invalidates a pending gallery response', async () => {
  const h = setup();
  const load = h.context.loadReport('index.html');
  h.context.clearReport();
  h.pending[0].resolve({title: 'Stale'}); await load;
  assert.equal(h.figureGallery.data, null);
  assert.equal(h.state.reportPath, null);
  assert.equal(h.$('reportToolbar').hidden, true);
});

test('shared results load their own gallery without using the private selected job', async () => {
  const h = setup();
  h.state.view = 'shared';
  h.state.sharedResult = 'shared:1234567890abcdef:abcdef1234567890';
  const load = h.context.loadReport('index.html');
  assert.equal(h.pending[0].url, '/shared-spaces/1234567890abcdef/results/abcdef1234567890/gallery?path=index.html');
  h.pending[0].resolve({title: 'Shared CM3'}); await load;
  assert.equal(h.figureGallery.job, h.state.sharedResult);
  assert.equal(h.figureGallery.data.title, 'Shared CM3');
});

test('leaving shared results invalidates a pending gallery even when the private job is unchanged', async () => {
  const h = setup();
  h.state.view = 'shared';
  h.state.sharedResult = 'shared:1234567890abcdef:abcdef1234567890';
  const load = h.context.loadReport('index.html');
  h.state.view = 'results';
  h.pending[0].resolve({title: 'Late shared result'}); await load;
  assert.equal(h.figureGallery.data, null);
});
