const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
const source = app.slice(app.indexOf('function runContextKey()'), app.indexOf('function setResultsMode(mode)'));
const record = (id, recipe = 'ocean/recipe_demo.yml') => ({id, recipe_path: recipe, job_id: `${id}.pbs`, title: 'Same title', submitted_at: '2026-01-01', state: 'running', remote_dir: `/sample/${id}`});
function setup(tab = 'logs') {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {value: '', textContent: '', innerHTML: '', hidden: false, checked: true, querySelectorAll: () => []});
    return elements.get(id);
  };
  const state = {view: 'editor', editorTab: tab, runAccess: true, libraryPath: 'ocean/recipe_demo.yml', runContext: 'recipe:ocean/recipe_demo.yml', jobs: [record('a'), record('b')], jobsTotal: 2, jobRequest: 0};
  const calls = [];
  const context = vm.createContext({state, $: element, document: {querySelectorAll: () => []}, monitorVersion: 0,
    runTabs: ['runs','results','logs'],
    activeJobStates: ['queued','running','held','waiting','exiting','suspended','moving'],
    escapeHtml: text => String(text ?? ''), URLSearchParams,
    clearOutputPreview() {}, clearReport() {state.reportPath = null;}, renderOutputFiles() {}, setResultsMode() {},
    updateReport() {}, previewOutput() {},
    api: async url => {calls.push(url); if (url.startsWith('/jobs?')) return {jobs: state.jobs, total: state.jobsTotal};
      if (url.endsWith('/logs')) return {stdout: 'Latest output', stderr: ''};
      if (url.endsWith('/outputs')) return {available: true, root: '/sample', files: []};
      return record(url.split('/')[2]);},
  });
  vm.runInContext(app.slice(app.indexOf('function isRecipeView()'), app.indexOf('function setView(name)')), context);
  vm.runInContext(source, context);
  return {state, context, calls, element};
}

function evaluationSetup(tab = 'results') {
  const h = setup(tab);
  const older = {id: 'version-1', index: 0, job: {...record('older', null), submitted_at: '2026-01-01'}};
  const newer = {id: 'version-2', index: 0, job: {...record('newer', null), submitted_at: '2026-02-01'}};
  h.state.evaluationRecipe = {blockId: 'block', blockName: 'Imported evaluation', path: h.state.libraryPath,
    history: [newer, older], snapshot: older};
  h.context.syncRunContext();
  h.context.api = async url => {
    h.calls.push(url);
    if (url.includes('/recipe-history?')) return {runs: h.state.evaluationRecipe.history};
    if (url.endsWith('/outputs')) return {available: true, root: '/sample/older', files: [{path: 'older.png', kind: 'image'}]};
    if (url.endsWith('/logs')) return {stdout: 'Imported run output', stderr: ''};
    return record(url.split('/')[2], null);
  };
  return h;
}

test('imported evaluation jobs load results by saved job link and keep the selected historical version', async () => {
  const h = evaluationSetup();
  await h.context.refreshJobs();
  assert.equal(h.calls[0], '/evaluation-blocks/block/recipe-history?recipe_path=ocean%2Frecipe_demo.yml');
  assert.equal(h.state.selectedJob, 'older');
  assert.equal(h.state.jobs[0].id, 'newer');
  assert.ok(h.calls.includes('/jobs/older/outputs'));
  assert.ok(!h.calls.some(url => url.startsWith('/jobs?')));
  assert.equal(h.state.outputFiles[0].path, 'older.png');
  h.calls.length = 0;
  h.state.editorTab = 'logs';
  await h.context.refreshJobs();
  assert.ok(h.calls.includes('/jobs/older/logs'));
  assert.equal(h.element('stdoutLog').textContent, 'Imported run output');
  assert.equal(h.state.selectedRun.recipe_path, null);
});

test('evaluation history paginates unique job identities, including jobs without YAML snapshots', async () => {
  const h = evaluationSetup();
  const history = Array.from({length: 30}, (_, i) => ({id: `version-${i}`, job: record(String(i).padStart(2, '0'), null)}));
  h.state.evaluationRecipe.history = [...history, history[0]];
  h.state.evaluationRecipe.snapshot = null;
  h.state.jobsOffset = 25;
  await h.context.refreshJobs();
  assert.equal(h.state.jobsTotal, 30);
  assert.deepEqual(Array.from(h.state.jobs, job => job.id), ['04', '03', '02', '01', '00']);
  assert.equal(h.state.selectedJob, '04');
});

test('evaluation scope rejects unrelated jobs even when they have the same recipe path', async () => {
  const h = evaluationSetup();
  await h.context.selectJob('unrelated', record('unrelated'));
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.selectedJob, null);
});

test('a late evaluation history cannot overwrite the same recipe in another block', async () => {
  const h = evaluationSetup(); let finish;
  const previous = h.state.evaluationRecipe;
  h.context.api = () => new Promise(resolve => {finish = resolve;});
  const pending = h.context.refreshJobs();
  h.state.evaluationRecipe = {...previous, blockId: 'other-block', history: []};
  h.context.syncRunContext();
  finish({runs: previous.history}); await pending;
  assert.equal(h.state.jobs.length, 0);
  assert.equal(h.state.evaluationRecipe.history.length, 0);
  assert.equal(h.state.selectedJob, null);
});

test('an unsubmitted evaluation version does not silently show another version’s results', async () => {
  const h = evaluationSetup();
  h.state.evaluationRecipe.snapshot = {id: 'unsubmitted', index: 0};
  await h.context.refreshJobs();
  assert.equal(h.state.selectedJob, null);
  assert.ok(!h.calls.some(url => url.endsWith('/outputs')));
  assert.match(h.element('reportStatus').textContent, /No job was submitted for this evaluation version/);
});

test('recipe history requests an exact path and pagination, retaining an older selected run', async () => {
  const h = setup();
  h.state.jobsOffset = 50;
  h.state.jobsTotal = 70;
  h.state.selectedJob = 'older'; h.state.selectedRun = record('older');
  await h.context.refreshJobs();
  const url = new URL(h.calls[0], 'http://studio.test');
  assert.equal(url.searchParams.get('recipe_path'), 'ocean/recipe_demo.yml');
  assert.equal(url.searchParams.get('offset'), '50');
  assert.equal(h.state.selectedJob, 'older');
  assert.match(h.element('logsRun').innerHTML, /older/);
});

test('an old recipe history response cannot populate a newly selected recipe', async () => {
  const h = setup(); let finish;
  h.context.api = () => new Promise(resolve => {finish = resolve;});
  const pending = h.context.refreshJobs();
  h.state.libraryPath = 'land/recipe_demo.yml';
  h.context.syncRunContext();
  finish({jobs: [record('a')], total: 1}); await pending;
  assert.equal(h.state.jobs.length, 0);
  assert.equal(h.state.selectedJob, null);
});

test('log failures are shown in both streams instead of reporting no errors', async () => {
  const h = setup();
  h.context.api = async url => {if (url.endsWith('/logs')) throw Error('Connection lost'); return record('a');};
  await h.context.selectJob('a');
  assert.match(h.element('stdoutLog').textContent, /Connection lost/);
  assert.match(h.element('stderrLog').textContent, /Connection lost/);
});

test('results and logs fetch their own content, and log refresh preserves the report', async () => {
  const h = setup('results');
  await h.context.selectJob('a');
  assert.ok(h.calls.includes('/jobs/a/outputs'));
  assert.ok(!h.calls.includes('/jobs/a/logs'));
  h.calls.length = 0; h.state.editorTab = 'logs'; h.state.reportPath = 'index.html';
  await h.context.selectJob('a');
  assert.ok(h.calls.includes('/jobs/a/logs'));
  assert.ok(!h.calls.includes('/jobs/a/outputs'));
  assert.equal(h.state.reportPath, 'index.html');
});

test('a late log response cannot replace the newly selected run', async () => {
  const h = setup(); let finish;
  h.context.api = async url => {
    if (url === '/jobs/a/logs') return new Promise(resolve => {finish = resolve;});
    if (url.endsWith('/logs')) return {stdout: 'Run B output', stderr: 'Run B warning'};
    return record(url.split('/')[2]);
  };
  const old = h.context.selectJob('a');
  await h.context.selectJob('b');
  finish({stdout: 'Old output', stderr: 'Old error'}); await old;
  assert.equal(h.state.selectedJob, 'b');
  assert.equal(h.element('stdoutLog').textContent, 'Run B output');
  assert.equal(h.element('stderrLog').textContent, 'Run B warning');
});

test('same-title runs from another recipe cannot be opened within this recipe', async () => {
  const h = setup();
  await h.context.selectJob('other', record('other', 'land/recipe_demo.yml'));
  assert.equal(h.calls.length, 0);
});

test('switching from pending logs to Results still loads the report files', async () => {
  const h = setup(); let finishLogs;
  h.context.api = async url => {
    h.calls.push(url);
    if (url.startsWith('/jobs?')) return {jobs: h.state.jobs, total: 2};
    if (url.endsWith('/logs')) return new Promise(resolve => {finishLogs = resolve;});
    if (url.endsWith('/outputs')) return {available: true, files: [], root: '/sample'};
    return record('a');
  };
  const pending = h.context.selectJob('a');
  h.state.editorTab = 'results';
  await h.context.refreshJobs();
  assert.ok(h.calls.includes('/jobs/a/outputs'));
  finishLogs({stdout: 'Old logs', stderr: ''}); await pending;
  assert.equal(h.state.selectedJob, 'a');
  assert.equal(h.state.jobLoading, null);
});

test('outputs-only evaluation recipes never request the global jobs collection', async () => {
  const h = evaluationSetup();
  h.state.resultRecipe = h.state.evaluationRecipe;
  h.state.evaluationRecipe = {blockId: 'different', path: 'other.yml', history: []};
  h.state.view = 'recipe-results';
  h.context.syncRunContext();
  h.context.api = async url => {
    h.calls.push(url);
    if (url.includes('/recipe-history?')) return {runs: h.state.resultRecipe.history};
    if (url.endsWith('/outputs')) return {available: true, files: [{path: 'only-this-recipe.png', kind: 'image'}]};
    return record('older', null);
  };
  await h.context.refreshJobs();
  assert.equal(h.state.selectedJob, 'older');
  assert.equal(h.state.outputFiles[0].path, 'only-this-recipe.png');
  assert.ok(!h.calls.some(url => url.startsWith('/jobs?')));
  h.calls.length = 0;
  await h.context.selectJob('unrelated', record('unrelated'));
  assert.equal(h.calls.length, 0);
});

test('an unsaved evaluation block has no results from the library recipe or global jobs', async () => {
  const h = setup('results');
  h.state.evaluationRecipe = {blockId: null, path: h.state.libraryPath, blockName: 'Draft', history: []};
  h.context.syncRunContext();
  await h.context.refreshJobs();
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.selectedJob, null);
  assert.equal(h.state.outputFiles.length, 0);
  assert.match(h.element('reportStatus').textContent, /No runs yet/);
});

test('manual run selection opens the corresponding snapshot and rejects other recipes', async () => {
  const h = evaluationSetup();
  h.context.evaluationVersionKey = run => `${run.id}:${run.index}`;
  let opened;
  h.context.openEvaluationRecipe = async (...args) => {opened = args; return true;};
  await h.context.openRecipeRun('unrelated');assert.equal(opened, undefined);
  await h.context.openRecipeRun('newer');
  assert.equal(opened[0], h.state.libraryPath);
  assert.equal(opened[1].id, 'version-2');assert.equal(opened[2], 'results');
});
