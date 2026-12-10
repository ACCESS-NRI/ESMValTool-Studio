const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/app.js'), 'utf8');
const fn = source.slice(source.indexOf('async function exportRecipeNotebook()'), source.indexOf('async function openRecipeFile()'));

function setup(post = async () => ({filename: 'recipe.ipynb', notebook: {nbformat: 4, cells: []}, warnings: []})) {
  const state = {yaml: '# Unsaved edits\ndatasets: []\n', name: 'library/recipe.yml', dirty: true};
  const button = {disabled: false, textContent: 'Export notebook'};
  const downloads = [], notices = [], blobs = [], requests = [];
  const context = vm.createContext({state, $: () => button, toast: (...args) => notices.push(args),
    post: async (...args) => {requests.push(args); return post(...args);},
    document: {body: {append() {}}, createElement: () => ({click() {downloads.push(this.download);}, remove() {}})},
    Blob, URL: {createObjectURL: blob => {blobs.push(blob); return 'blob:export';}, revokeObjectURL() {}},
    setTimeout() {}, StudioUX: {ensureApplied: () => true},
  });
  vm.runInContext(fn, context);
  return {state, button, downloads, notices, blobs, requests, context};
}

test('exports unsaved editor snapshot without marking the recipe saved', async () => {
  const h = setup(); await h.context.exportRecipeNotebook();
  assert.equal(h.requests[0][0], '/recipe/notebook');
  assert.equal(h.requests[0][1].yaml, h.state.yaml);
  assert.equal(h.requests[0][1].name, h.state.name);
  assert.deepEqual(h.downloads, ['recipe.ipynb']);
  assert.equal(JSON.parse(await h.blobs[0].text()).nbformat, 4);
  assert.equal(h.state.dirty, true);
  assert.equal(h.button.disabled, false);
});

test('pending component edits and empty recipes prevent export', async () => {
  const h = setup(); h.context.StudioUX.ensureApplied = () => false;
  await h.context.exportRecipeNotebook();
  h.state.yaml = ' '; await h.context.exportRecipeNotebook();
  assert.equal(h.requests.length, 0);
});

test('one request at a time; editing while exporting retains the original snapshot', async () => {
  let finish;
  const h = setup(() => new Promise(resolve => {finish = resolve;}));
  const exporting = h.context.exportRecipeNotebook();
  h.state.yaml = 'new recipe';
  await h.context.exportRecipeNotebook();
  assert.equal(h.requests.length, 1);
  assert.equal(h.button.disabled, true);
  finish({filename: 'original.ipynb', notebook: {}, warnings: []}); await exporting;
  assert.deepEqual(h.downloads, ['original.ipynb']);
  assert.equal(h.state.yaml, 'new recipe');
  assert.equal(h.button.disabled, false);
});

test('failed exports recover and missing-source notes are surfaced', async () => {
  const failed = setup(async () => {throw new Error('Invalid recipe');});
  await failed.context.exportRecipeNotebook();
  assert.equal(failed.downloads.length, 0);
  assert.match(failed.notices[0][0], /Invalid recipe/);
  assert.equal(failed.button.disabled, false);
  const warning = setup(async () => ({filename: 'recipe.ipynb', notebook: {}, warnings: ['Missing source']}));
  await warning.context.exportRecipeNotebook();
  assert.match(warning.notices[0][0], /1 export note/);
  assert.equal(warning.notices[0][1], true);
});
