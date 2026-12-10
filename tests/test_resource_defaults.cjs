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
    document: {createElement: () => ({})}, clearRunReview() {}, renderBatch() {}, probeRemote: async () => {}, api: async () => catalogue});
  vm.runInContext(source, context);
  return {context, state, $, base};
}

test('batch keeps per-recipe storage suggestions separate from requested mounts', () => {
  const {context, base} = setup();
  const a = context.batchItemSettings({path:'recipe_a.yml'}, base);
  const b = context.batchItemSettings({path:'recipe_b.yml'}, base);
  assert.equal(a.memory_gb, 20); assert.equal(b.memory_gb, 100);
  assert.equal(a.storage, 'scratch/ab12'); assert.equal(a.suggested_storage, 'gdata/oi10');
  assert.equal(b.walltime, '03:00:00');
  assert.equal(a.project, 'ab12');
});

test('explicit batch edits override that field while retaining other per-recipe defaults', () => {
  const {context, base, state} = setup();
  state.resourceEdited = new Set(['memory_gb']);
  const value = context.batchItemSettings({path:'recipe_b.yml'}, {...base,memory_gb:80});
  assert.equal(value.memory_gb, 80); assert.equal(value.walltime, '03:00:00');
  assert.equal(value.storage, 'scratch/ab12'); assert.equal(value.suggested_storage, 'gdata/ct11');
  state.resourceEdited.add('storage');
  assert.equal(context.batchItemSettings({path:'recipe_b.yml'}, base).suggested_storage, undefined);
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


test('submission discovers missing account paths without a connection-check click', async () => {
  const {context, $} = setup();
  let probes = 0;
  context.probeRemote = async () => {probes++; $('work_dir').value = '/scratch/ab12/user/runs'; $('config_dir').value = '/home/user/config';};
  await context.prepareResourceDefaults();
  assert.equal(probes, 1);
  assert.equal($('memory_gb').value, 20);
  await context.prepareResourceDefaults();
  assert.equal(probes, 1, 'provisioned paths do not require another probe');
});

test('bundled demo uses parent history; next custom recipe does not inherit it', async () => {
  const {context, state, $} = setup();
  state.libraryPath = null; state.demoResourcePath = 'recipe_a.yml';
  await context.prepareResourceDefaults();
  assert.equal($('memory_gb').value, 20);
  assert.match($('resourceHistoryStatus').textContent, /parent Python example/);
  state.demoResourcePath = null;
  await context.prepareResourceDefaults();
  assert.equal($('memory_gb').value, 4);
});

test('saved campaign settings override browser defaults and library estimates', () => {
  const {context, base, state} = setup();
  const item = {path:'recipe_a.yml', savedSettings:{project:'iq82',ncpus:4,memory_gb:64,config_dir:'/scratch/iq82/cm3/config',moppy_source:'/scratch/iq82/cm3/moppy/src',analysis3_module:'conda/analysis3-26.10'}};
  const value=context.batchItemSettings(item,{...base,project:'iq82',work_dir:'/scratch/iq82/reruns'});
  assert.equal(value.project,'iq82');assert.equal(value.memory_gb,64);
  assert.equal(value.config_dir,item.savedSettings.config_dir);
  assert.equal(value.work_dir,'/scratch/iq82/reruns');
  state.resourceEdited=new Set(['memory_gb']);
  assert.equal(context.batchItemSettings(item,{...base,memory_gb:80}).memory_gb,80);
});

test('batch queues only reviewed ready recipes after an explicit second click', async () => {
  const {context, state, $} = setup();
  state.runBatch = {items: [{path: 'a', yaml: 'a'}, {path: 'b', yaml: 'b'}]};
  const calls = [];
  Object.assign(context, {
    reviewSignature: () => 'reviewed', setBatchBusy: busy => {state.batchBusy = busy;},
    renderMonitorSelection() {}, monitorSelection: new Set(),
    post: async (path, body) => {
      calls.push([path, body]);
      return path.endsWith('/preflight')
        ? {ready: body.yaml === 'b', settings: {...body.settings, storage: 'gdata/reviewed'}, checks: []}
        : {id: 'queued', job_id: '11.gadi-pbs'};
    }
  });
  vm.runInContext(app.slice(app.indexOf('async function submitBatch()'), app.indexOf("$('refreshAnalysis3').addEventListener")), context);
  await context.submitBatch();
  assert.deepEqual(calls.map(call => call[0]), ['/remote/preflight', '/remote/preflight']);
  assert.match($('submitButton').textContent, /Queue 1 ready job/);
  await context.submitBatch();
  assert.equal(calls.length, 3);
  assert.equal(calls[2][1].recipe_path, 'b');
  assert.equal(calls[2][1].settings.storage, 'gdata/reviewed');
  assert.deepEqual(state.runBatch.items.map(item => item.status), ['Blocked', 'Submitted']);
});
