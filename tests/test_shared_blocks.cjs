const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
const evaluations = fs.readFileSync(path.join(__dirname, '../web/evaluations.js'), 'utf8');
const shared = fs.readFileSync(path.join(__dirname, '../web/shared-spaces.js'), 'utf8');

function setup() {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, {value: '', textContent: '', innerHTML: '', hidden: true,
      handlers: {}, setAttribute() {}, focus() {}, replaceChildren() {this.innerHTML = '';}, addEventListener(name, fn) {this.handlers[name] = fn;},
      append(child) {child.parentElement = this;}});
    return elements.get(id);
  };
  const state = {view: 'shared', runAccess: true};
  const pending = [];
  const context = vm.createContext({$, state, evaluationState: {run: null},
    clearOutputPreview() {}, clearReport() {}, renderOutputFiles() {}, setResultsMode() {}, updateReport() {},
    clearGalleryFigures() {}, observeGalleryFigures() {}, recordNavigation() {}, realmLabel: String, URLSearchParams,
    escapeHtml: value => String(value ?? '').replaceAll('<', '&lt;'),
    api: url => new Promise((resolve, reject) => pending.push({url, resolve, reject})),
    setTimeout() {}, clearTimeout() {}, fileSize: String, storageKey: String, localStorage: {setItem() {}},
  });
  vm.runInContext(app.slice(app.indexOf('function currentResult()'), app.indexOf('function updateReport(')), context);
  vm.runInContext(app.slice(app.indexOf('function recipeCardMarkup('), app.indexOf('function renderRecipeGallery(')), context);
  vm.runInContext(app.slice(app.indexOf('async function galleryFigureSource('), app.indexOf('async function loadGalleryFigure(')), context);
  vm.runInContext(evaluations.slice(evaluations.indexOf('const evaluationLabels ='), evaluations.indexOf('function evaluationMessage(')), context);
  vm.runInContext(evaluations.slice(evaluations.indexOf('function evaluationLibraryItem('), evaluations.indexOf('function evaluationCardItem(')), context);
  vm.runInContext(evaluations.slice(evaluations.indexOf('function evaluationCountsMarkup('), evaluations.indexOf('function renderEvaluationRun(')), context);
  vm.runInContext(shared, context);
  return {context, state, $, pending, shared: vm.runInContext('sharedState', context)};
}

test('a delayed block response cannot replace a newly selected standalone result', async () => {
  const h = setup();
  h.shared.space = 'space';
  h.shared.results = [{id: 'block', kind: 'evaluation'}, {id: 'single'}];
  const block = h.context.openSharedResult('space', 'block');
  const single = h.context.openSharedResult('space', 'single');
  assert.equal(h.pending[0].url, '/shared-spaces/space/results/block/block');
  h.pending[1].resolve({files: [{path: 'correct.png'}], available: true}); await single;
  h.pending[0].resolve({id: 'block', items: []}); await block;
  assert.equal(h.state.sharedResult, 'shared:space:single');
  assert.equal(h.shared.block, null);
  assert.equal(h.$('sharedBlockPanel').hidden, true);
  assert.equal(h.state.outputFiles[0].path, 'correct.png');
});

test('block pagination and outcome filters retain recipes without outputs', () => {
  const h = setup();
  h.shared.block = {id: 'block', title: 'CM3', description: '', evaluated_at: '2026-12-01',
    total: 32, output_count: 31, counts: {passed: 31, blocked: 1},
    items: Array.from({length: 32}, (_, index) => ({index, path: `recipe_${index}.yml`,
      status: index === 31 ? 'blocked' : 'passed', has_outputs: index !== 31, note: 'No job submitted'}))};
  h.context.renderSharedBlock();
  assert.equal((h.$('sharedBlockRecipes').innerHTML.match(/class="evaluation-recipe-card"/g) || []).length, 25);
  h.$('sharedBlockNext').handlers.click();
  assert.equal(h.$('sharedBlockPage').textContent, '32 recipes · Page 2 of 2');
  assert.match(h.$('sharedBlockRecipes').innerHTML, /recipe_31.yml/);
  h.$('sharedBlockFilter').value = 'blocked';
  h.$('sharedBlockFilter').handlers.change();
  assert.equal(h.$('sharedBlockCount').textContent, '1 of 32 recipes · 31 with output files');
  assert.match(h.$('sharedBlockRecipes').innerHTML, /No job submitted/);
  assert.match(h.$('sharedBlockRecipes').innerHTML, /data-shared-item="31" disabled/);
  assert.doesNotMatch(h.$('sharedBlockRecipes').innerHTML, />Results<\/button>/);
});

test('a block recipe requests its own output endpoint', async () => {
  const h = setup();
  h.shared.space = 'space'; h.shared.results = [{id: 'block', kind: 'evaluation'}];
  const selected = h.context.openSharedResult('space', 'block', 7);
  assert.equal(h.pending[0].url, '/shared-spaces/space/results/block/items/7/outputs');
  h.pending[0].resolve({files: [], available: true}); await selected;
  assert.equal(h.state.sharedResult, 'shared:space:block:7');
});

test('stale transfer polling cannot overwrite a newer operation', async () => {
  const h = setup();
  const old = h.context.pollSharedTransfer('old');
  const current = h.context.pollSharedTransfer('current');
  h.pending[1].resolve({id: 'current', status: 'complete', files: 4, bytes: 100, path: '/current'}); await current;
  h.pending[0].resolve({id: 'old', status: 'failed', detail: 'old failure'}); await old;
  assert.equal(h.shared.transfer.id, 'current');
  assert.match(h.$('evaluationShareStatus').textContent, /\/current/);
});

test('leaving a shared space discards pending outputs and restores the private viewer host', async () => {
  const h = setup();
  h.shared.space = 'space'; h.shared.results = [{id: 'block', kind: 'evaluation'}];
  h.state.selectedJob = 'private-job';
  const pending = h.context.openSharedResult('space', 'block', 0);
  h.context.switchSharedView('evaluations');
  h.state.view = 'evaluations';
  h.pending[0].resolve({files: [{path: 'shared.png'}], available: true}); await pending;
  assert.equal(h.state.outputFiles.length, 0);
  assert.equal(h.$('resultsViewer').parentElement, h.$('resultsTab'));
  assert.equal(h.context.currentResult(), 'private-job');
});

test('an older bookmark listing cannot remove a newly loaded shared space from the selector', async () => {
  const h = setup();
  h.state.view = 'evaluations'; h.state.runAccess = false;
  const old = h.context.loadSharedSpaces();
  const current = h.context.loadSharedSpaces();
  h.pending[1].resolve({spaces: [{id: 'space', name: 'Shared CM3', path: '/project/results'}]}); await current;
  h.pending[0].resolve({spaces: []}); await old;
  assert.equal(h.shared.spaces.length, 1);
  assert.match(h.$('evaluationSpaceSelect').innerHTML, /Shared CM3/);
  assert.equal(h.$('evaluationSpaceSelect').value, 'personal');
});


test('shared recipe previews use the shared output endpoint without private job access', async () => {
  const h = setup();
  h.state.runAccess = false;
  const key = 'shared:0123456789abcdef:fedcba9876543210:2';
  const figure = h.context.galleryFigureSource({dataset: {figureResult: key, figureJob: 'private-job'}}, {aborted: false});
  assert.equal(h.pending[0].url, '/shared-spaces/0123456789abcdef/results/fedcba9876543210/items/2/outputs');
  h.pending[0].resolve({files: [{path: 'large.png', size: 26 * 1024 * 1024, kind: 'image'}, {path: 'map.png', size: 512, kind: 'image'}]});
  const source = await figure;
  assert.equal(source.path, '/api/shared-spaces/0123456789abcdef/results/fedcba9876543210/items/2/output?path=map.png');
  assert.equal(source.label, 'Shared run output');
  assert.equal(h.pending.length, 1);
  await assert.rejects(h.context.galleryFigureSource({dataset: {figureResult: 'shared:../bad:result:0'}}, {aborted: false}), /Invalid shared recipe/);
});
