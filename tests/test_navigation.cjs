const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
const evaluations = fs.readFileSync(path.join(__dirname, '../web/evaluations.js'), 'utf8');

function setup({yaml = 'recipe: draft', runAccess = true} = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {hidden: false, dataset: {},
      classList: {toggle() {}}, setAttribute() {}, removeAttribute() {},
      append(child) {child.parentElement = this;}});
    return elements.get(id);
  };
  const state = {view: 'gallery', yaml, dirty: true, editorTab: 'pipeline', runAccess,
    monitorUser: 'sample', libraryRequest: 0};
  const evaluationState = {pane: 'definition'};
  const listeners = {};
  // Model the browser stack, including the page before Studio and forward entries.
  const entries = [{external: true}, {unrelated: 'preserved'}];
  let index = 1;
  const writes = [];
  const history = {
    get state() {return entries[index];},
    replaceState(value, title, url) {entries[index] = structuredClone(value); writes.push({method: 'replace', url});},
    pushState(value, title, url) {entries.splice(++index, Infinity, structuredClone(value)); writes.push({method: 'push', url});},
    go(delta) {
      const next = index + delta;
      if (next < 0 || next >= entries.length) return;
      index = next;
      listeners.popstate({state: structuredClone(entries[index])});
    },
  };
  const calls = [];
  const context = vm.createContext({state, evaluationState, $: element, queueMicrotask,
    window: {history, addEventListener: (name, callback) => {listeners[name] = callback;}},
    document: {body: element('body'), querySelector: element, querySelectorAll: () => []},
    syncRunContext() {}, refreshJobs() {calls.push('jobs');}, loadMonitor() {calls.push('monitor');},
    loadEvaluations() {}, loadSharedSpaces() {calls.push('shared');}, clearGalleryFigures() {}, renderLibrary() {}, scheduleConnections() {},
    renderRecipeChanges() {calls.push('changes');}, renderBuilder() {calls.push('builder');},
    loadEvaluationHistory() {calls.push('evaluation history');}, renderEvaluationRun() {},
    renderEvaluationGallery() {}, renderEvaluationChoices() {},
  });
  vm.runInContext(app.slice(app.indexOf('const runTabs ='), app.indexOf('function configOrigin(')), context);
  vm.runInContext(evaluations.slice(evaluations.indexOf('function evaluationPane('), evaluations.indexOf('async function loadEvaluationHistory(')), context);
  context.setView('gallery');
  context.initializeNavigation();
  return {state, evaluationState, context, history, entries, writes, calls, element,
    get index() {return index;}, flush: () => new Promise(resolve => queueMicrotask(resolve))};
}

test('initial gallery replaces the current entry and preserves unrelated history state and URL', async () => {
  const h = setup();
  await h.flush();
  assert.equal(h.entries.length, 2);
  assert.equal(h.history.state.unrelated, 'preserved');
  assert.deepEqual(h.history.state.esmvalStudioNavigation, {view: 'gallery'});
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].url, undefined, 'leave the URL and proxy prefix untouched');
  h.history.go(-1);
  assert.equal(h.index, 0, 'Back can still leave Studio at the beginning of its history');
});

test('ARE readers can revisit shared spaces without private run access', async () => {
  const h = setup({runAccess: false});
  h.state.areSession = true;
  h.context.setView('shared'); await h.flush();
  assert.equal(h.state.view, 'shared');
  assert.ok(h.calls.includes('shared'));
  assert.ok(!h.calls.includes('jobs'));
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'gallery');
  h.history.go(1); await h.flush();
  assert.equal(h.state.view, 'shared');
  h.state.areSession = false;
  h.context.restoreNavigation({view: 'shared'});
  assert.equal(h.state.view, 'gallery');
});

test('Back and Forward revisit main views and editor tabs without changing recipe edits', async () => {
  const h = setup();
  h.context.setTab('pipeline'); await h.flush();
  h.context.setTab('yaml'); await h.flush();
  h.context.setView('evaluations'); await h.flush();
  const length = h.entries.length;
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'editor');
  assert.equal(h.state.editorTab, 'yaml');
  assert.equal(h.element('recipeEditor').hidden, false);
  h.history.go(-1); await h.flush();
  assert.equal(h.state.editorTab, 'pipeline');
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'gallery');
  h.history.go(1); h.history.go(1); h.history.go(1); await h.flush();
  assert.equal(h.state.view, 'evaluations');
  assert.equal(h.entries.length, length, 'restoring a view must not push another entry');
  assert.equal(h.state.yaml, 'recipe: draft');
  assert.equal(h.state.dirty, true);
});

test('repeat clicks and refreshes do not add duplicate Back stops', async () => {
  const h = setup();
  h.context.setTab('yaml'); await h.flush();
  h.context.setTab('yaml'); await h.flush();
  h.context.setView('editor'); await h.flush();
  assert.equal(h.entries.length, 3);
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'gallery');
});

test('one action opening a recipe directly in Results records only its final tab', async () => {
  const h = setup();
  h.context.setTab('pipeline');
  h.context.setTab('results'); await h.flush();
  assert.equal(h.entries.length, 3);
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'gallery');
  h.history.go(1); await h.flush();
  assert.equal(h.state.editorTab, 'results');
  assert.ok(h.calls.includes('jobs'));
});

test('navigating after Back replaces the forward branch', async () => {
  const h = setup();
  h.context.setTab('yaml'); await h.flush();
  h.context.setView('runs'); await h.flush();
  h.history.go(-1); await h.flush();
  h.context.setTab('builder'); await h.flush();
  h.history.go(1); await h.flush();
  assert.equal(h.state.editorTab, 'builder');
  h.history.go(-1); await h.flush();
  assert.equal(h.state.editorTab, 'yaml');
  h.history.go(1); await h.flush();
  assert.equal(h.calls.filter(call => call === 'builder').length, 2);
});

test('evaluation panes participate in Back and Forward while initial loading replaces the entry', async () => {
  const h = setup();
  h.context.setView('evaluations'); await h.flush();
  h.context.evaluationPane('gallery', true, true); await h.flush();
  assert.equal(h.entries.length, 3, 'automatic initial block selection is not a user navigation');
  h.context.evaluationPane('definition'); await h.flush();
  h.context.evaluationPane('runs'); await h.flush();
  h.context.setTab('pipeline'); await h.flush();
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'evaluations');
  assert.equal(h.evaluationState.pane, 'runs');
  assert.equal(h.element('evaluationHistoryPanel').hidden, false);
  h.history.go(-1); await h.flush();
  assert.equal(h.evaluationState.pane, 'definition');
  h.history.go(-1); await h.flush();
  assert.equal(h.evaluationState.pane, 'gallery');
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'gallery');
  h.history.go(1); await h.flush();
  assert.equal(h.evaluationState.pane, 'gallery');
});

test('restricted history entries fall back safely after run access is lost', async () => {
  const h = setup();
  h.context.setTab('logs'); await h.flush();
  h.context.setView('monitor'); await h.flush();
  h.context.setView('gallery'); await h.flush();
  h.state.runAccess = false; h.state.monitorUser = null; h.calls.length = 0;
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'editor');
  assert.equal(h.state.editorTab, 'pipeline');
  h.history.go(-1); await h.flush();
  assert.equal(h.state.editorTab, 'pipeline');
  assert.equal(h.calls.length, 0, 'do not request restricted data');
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'gallery');
});

test('entries requiring a missing recipe or an unknown view normalize to the gallery', async () => {
  const h = setup({yaml: ''});
  h.history.pushState({esmvalStudioNavigation: {view: 'editor', tab: 'yaml'}}, '');
  h.history.pushState({esmvalStudioNavigation: {view: 'unknown'}}, '');
  h.history.go(-1); await h.flush();
  assert.equal(h.state.view, 'gallery');
  assert.deepEqual(h.history.state.esmvalStudioNavigation, {view: 'gallery'});
  h.history.go(1); await h.flush();
  assert.equal(h.state.view, 'gallery');
  assert.equal(h.entries.length, 4);
});

test('Back cancels a pending recipe opening through the normal view lifecycle', async () => {
  const h = setup();
  h.context.setTab('changes'); await h.flush();
  h.state.libraryRequest = 10; h.state.openingRequest = 10;
  h.history.go(-1); await h.flush();
  assert.equal(h.state.libraryRequest, 11);
  assert.equal(h.state.openingRequest, null);
  assert.equal(h.element('recipeLoading').hidden, true);
  h.history.go(1); await h.flush();
  assert.equal(h.calls.filter(call => call === 'changes').length, 2);
});
