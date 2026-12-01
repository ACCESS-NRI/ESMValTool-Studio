const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../web/workspace.js'), 'utf8');

function setup() {
  const elements = new Map(), stored = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {dataset: {}, hidden: true, disabled: false, checked: false, value: '',
      innerHTML: '', textContent: '', addEventListener() {}});
    return elements.get(id);
  };
  const state = {yaml: 'original', name: 'recipe.yml', libraryPath: null, dirty: false};
  const context = vm.createContext({state, $: element, storageKey: key => key, Date, clearTimeout,
    persistDraft() {}, parseCurrent: async () => {},
    runState: job => job.cancelled ? 'cancelled' : job.state || job.last_status?.state || 'unchecked',
    activeJobStates: ['queued', 'running', 'held'],
    localStorage: {getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value)},
  });
  vm.runInContext(source, context);
  return {ux: context.StudioUX, context, state, element, stored};
}

test('undo and redo preserve exact YAML and track the saved file baseline', async () => {
  const {ux, state, element} = setup();
  ux.resetRecipe(state.yaml, true);
  ux.recordEdit(state.yaml); state.yaml = '# comment\nfirst change';
  ux.recordEdit(state.yaml); state.yaml = '# comment\nsecond change';
  ux.didSave(state.yaml);
  await ux.travel(false);
  assert.equal(state.yaml, '# comment\nfirst change'); assert.equal(state.dirty, true);
  await ux.travel(true);
  assert.equal(state.yaml, '# comment\nsecond change'); assert.equal(state.dirty, false);
  assert.equal(element('redoRecipe').disabled, true);
  await ux.travel(false); ux.recordEdit(state.yaml); state.yaml = 'new branch';
  assert.equal(element('redoRecipe').disabled, true);
  ux.resetRecipe('another recipe', true);
  assert.equal(element('undoRecipe').disabled, true, 'history must not cross recipes');
});

test('run outcomes never call PBS exit zero scientific success', () => {
  const {ux} = setup();
  assert.equal(ux.runOutcome({state: 'finished', exit_status: 0}), 'PBS exit 0 · inspect results');
  assert.equal(ux.runOutcome({last_status: {state: 'finished', exit_status: 137}}), 'PBS exit 137 · inspect logs');
  assert.equal(ux.runOutcome({state: 'finished'}), 'Analysis outcome unverified');
  assert.equal(ux.runOutcome({state: 'running', last_status: {exit_status: 0}}), 'Analysis pending');
  assert.equal(ux.runOutcome({cancelled: true, exit_status: 0}), 'Cancelled');
});

test('recent and favourite collections retain exact recipe identity and recent order', () => {
  const {ux, stored, state} = setup();
  const items = [{path: 'examples/recipe_python.yml'}, {path: 'other/recipe_python.yml'}, {path: 'recipe_sanity_checks.yml'}];
  stored.set('esmval-studio-favourites', JSON.stringify([items[1].path]));
  state.recipeCollection = 'favourites';
  assert.deepEqual(Array.from(ux.filterGallery(items)), [items[1]]);
  stored.set('esmval-studio-recent', JSON.stringify([items[2].path, items[0].path]));
  state.recipeCollection = 'recent';
  assert.deepEqual(Array.from(ux.filterGallery(items)), [items[2], items[0]]);
  state.recipeCollection = 'starters';
  assert.deepEqual(Array.from(ux.filterGallery(items)), [items[0], items[2]]);
  state.recipeCollection = 'all';
  assert.equal(ux.filterGallery(items), items);
});

test('recovered component drafts stay separate from applied YAML and clear independently', () => {
  const {ux, state} = setup();
  const a = JSON.stringify(['variable', 'map/tos', '0']), b = JSON.stringify(['profile', 'mean', '0']);
  const drafts = {[a]: {fields: [['nodeName', 'temperature']], removed: []}, [b]: {fields: [], removed: []}};
  ux.resetRecipe(state.yaml, true, drafts);
  assert.equal(ux.hasPending(), true); assert.equal(state.yaml, 'original');
  ux.forgetNode('variable', 'map/tos');
  assert.deepEqual(Object.keys(ux.getDrafts()), [b]);
  ux.resetRecipe('other', true);
  assert.equal(ux.hasPending(), false);
});

test('blocked local storage does not prevent opening and editing a recipe', () => {
  const {ux, context, state} = setup();
  context.localStorage = {getItem() {throw Error('blocked');}, setItem() {throw Error('blocked');}};
  state.libraryPath = 'examples/recipe_python.yml';
  assert.doesNotThrow(() => ux.resetRecipe(state.yaml, true));
  state.recipeCollection = 'recent';
  assert.equal(ux.filterGallery([{path: state.libraryPath}]).length, 0);
});
