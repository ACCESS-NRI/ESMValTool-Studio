const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync(require('node:path').join(__dirname, '../web/app.js'), 'utf8');
const source = app.slice(app.indexOf('const resourceFields ='), app.indexOf('function renderStudioSettings()'));
function setup() {
  const elements = {};
  const $ = id => elements[id] ||= {value: '', checked: true, textContent: '', addEventListener() {}, replaceChildren() {}, append() {}};
  const base = {ncpus: 1, memory_gb: 4, jobfs_gb: 10, walltime: '00:20:00', storage: 'scratch/ab12', project: 'ab12'};
  const profile = (memory, time, storage) => ({suggested: {ncpus: 24, memory_gb: memory, jobfs_gb: 10, walltime: time},
    storage, warnings: [], status: 'success', used: {}, date: '2026-07-13'});
  const catalogue = {profiles: {'recipe_a.yml': profile(20, '00:10:00', ['gdata/oi10']), 'recipe_b.yml': profile(100, '03:00:00', ['gdata/ct11'])}};
  const state = {libraryPath: 'recipe_a.yml', resourceCatalogue: catalogue};
  for (const [key,value] of Object.entries(base)) $(key).value = value;
  const context = vm.createContext({state, $, settings: () => ({...base, ...Object.fromEntries(Object.entries(elements).filter(([key])=>key in base).map(([key,e])=>[key,e.value]))}),
    document: {createElement: () => ({})}, clearRunReview() {}, renderBatch() {}, api: async () => catalogue});
  vm.runInContext(source, context);
  return {context, state, $, base};
}

test('batch keeps distinct per-recipe resources and unions storage', () => {
  const {context, base} = setup();
  const a = context.batchItemSettings({path:'recipe_a.yml'}, base);
  const b = context.batchItemSettings({path:'recipe_b.yml'}, base);
  assert.equal(a.memory_gb, 20); assert.equal(b.memory_gb, 100);
  assert.equal(a.storage, 'gdata/oi10+scratch/ab12');
  assert.equal(b.walltime, '03:00:00');
  assert.equal(a.project, 'ab12');
});

test('explicit batch edits override that field while retaining other per-recipe defaults', () => {
  const {context, base, state} = setup();
  state.resourceEdited = new Set(['memory_gb']);
  const value = context.batchItemSettings({path:'recipe_b.yml', detectedStorage:'gdata/fs38'}, {...base,memory_gb:80});
  assert.equal(value.memory_gb, 80); assert.equal(value.walltime, '03:00:00');
  assert.equal(value.storage, 'gdata/ct11+gdata/fs38+scratch/ab12');
});

test('disabled history and unknown paths retain fallbacks, local filenames never match', () => {
  const {context, $, base} = setup();
  assert.equal(context.resourceProfile(null), null);
  assert.equal(context.resourceProfile('local/recipe_a.yml'), undefined);
  assert.equal(context.batchItemSettings({path:'unknown.yml'}, base).memory_gb, 4);
  $('useResourceHistory').checked = false;
  assert.equal(context.batchItemSettings({path:'recipe_a.yml'}, base).memory_gb, 4);
});

test('opening different recipes resets estimates and never carries them into unknown recipes', async () => {
  const {context, state, $} = setup();
  await context.prepareResourceDefaults(); assert.equal($('memory_gb').value,20);
  state.libraryPath='recipe_b.yml'; await context.prepareResourceDefaults(); assert.equal($('memory_gb').value,100);
  state.libraryPath=null; await context.prepareResourceDefaults(); assert.equal($('memory_gb').value,4);
});

test('late catalogue response preserves edits made while loading', async () => {
  const {context, state, $} = setup();
  const catalogue = state.resourceCatalogue; delete state.resourceCatalogue;
  let finish; context.api = () => new Promise(resolve => finish=resolve);
  const pending = context.prepareResourceDefaults();
  $('memory_gb').value=77; state.resourceEdited.add('memory_gb');
  finish(catalogue); await pending;
  assert.equal($('memory_gb').value,77); assert.equal($('ncpus').value,24);
});
