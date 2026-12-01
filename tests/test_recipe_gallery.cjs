const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');

function setup() {
  const recipe = (path, hash) => ({path, name: path.split('/').pop(), group: '.',
    title: 'Shared title', content_sha256: hash, realms: ['atmos'], projects: ['CMIP6'],
    figure: {url: '/api/docs-figure/shared.png'}});
  const library = [recipe('copies/examples/recipe_demo.yml', 'same'),
    recipe('examples/recipe_demo.yml', 'same'), recipe('recipe_variant.yml', 'different')];
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {value: '', innerHTML: '', textContent: '', querySelectorAll: () => []});
    return elements.get(id);
  };
  const state = {library, view: 'gallery'};
  const h = {state, element};
  h.context = vm.createContext({state, $: element, realmLabel: value => value,
    observationProjects: new Set(), libraryFilters: {}, escapeHtml: value => String(value),
    renderActiveLibraryFilters() {}, renderRecipeGallery: items => {h.visible = items;}});
  vm.runInContext(app.slice(app.indexOf('function uniqueLibraryRecipes('), app.indexOf('function renderLibraryFacetOptions(')), h.context);
  vm.runInContext(app.slice(app.indexOf('function renderLibrary()'), app.indexOf('function clearGalleryFigures(')), h.context);
  return h;
}

test('gallery collapses identical copies and retains different recipes with matching titles/figures', () => {
  const h = setup();
  h.context.renderLibrary();
  assert.equal(h.visible.length, 2);
  assert.deepEqual(Array.from(h.visible, item => item.path), ['examples/recipe_demo.yml', 'recipe_variant.yml']);
  assert.equal(h.element('recipeCount').textContent, 2);
  assert.equal(h.state.library.length, 3, 'original paths remain available for search and history');
  h.context.renderLibrary();
  assert.equal(h.visible.length, 2, 'rerendering does not append copies');
});

test('searching a copied folder opens that specific recipe path', () => {
  const h = setup();
  h.element('recipeSearch').value = 'copies/';
  h.context.renderLibrary();
  assert.deepEqual(Array.from(h.visible, item => item.path), ['copies/examples/recipe_demo.yml']);
  assert.match(h.element('recipeList').innerHTML, /data-path="copies\/examples\/recipe_demo.yml"/);
});

test('realm and project counts match the unique gallery recipes', () => {
  const h = setup();
  h.context.renderRealmFilter();
  assert.match(h.element('realmFilter').innerHTML, /All realms \(2\)/);
  assert.match(h.element('realmFilter').innerHTML, /atmos \(2\)/);
  assert.equal(h.context.libraryFacetOptions('projects')[0].count, 2);
});

test('missing fingerprints never merge unrelated recipe paths', () => {
  const h = setup();
  h.state.library.forEach(item => {item.content_sha256 = null;});
  h.context.renderLibrary();
  assert.equal(h.visible.length, 3);
});

test('canonical choice is stable regardless of incoming order', () => {
  const h = setup();
  const before = h.context.uniqueLibraryRecipes(h.state.library).find(item => item.content_sha256 === 'same');
  const after = h.context.uniqueLibraryRecipes([...h.state.library].reverse()).find(item => item.content_sha256 === 'same');
  assert.equal(before.path, after.path);
  assert.equal(after.path, 'examples/recipe_demo.yml');
});

function figureSetup(dataset, replies) {
  const calls = [];
  const context = vm.createContext({URLSearchParams, api: async (url, options) => {
    calls.push(url); assert.equal(options.signal.aborted, false);
    if (!replies.length) throw Error('Unexpected request');
    const result = replies.shift(); if (result instanceof Error) throw result; return result;
  }});
  vm.runInContext(app.slice(app.indexOf('async function galleryFigureSource('), app.indexOf('async function loadGalleryFigure(')), context);
  return {calls, load: () => context.galleryFigureSource({dataset, alt: 'Documentation figure'}, {aborted: false})};
}

test('run cards use their exact job output, prefer images, and encode filenames', async () => {
  const h = figureSetup({figureJob: 'aabbccddeeff'}, [{files: [
    {path: 'huge.png', kind: 'image', size: 30 * 1024 * 1024},
    {path: 'a.pdf', kind: 'pdf', size: 20}, {path: 'plots/a & b.png', kind: 'image', size: 10},
  ]}]);
  const figure = await h.load();
  assert.deepEqual(h.calls, ['/jobs/aabbccddeeff/outputs']);
  assert.equal(figure.path, '/api/jobs/aabbccddeeff/output?path=plots%2Fa+%26+b.png');
  assert.equal(figure.label, 'Run output');
});

test('recipe cards find the latest linked evaluation job even without recipe_path or a YAML snapshot', async () => {
  const h = figureSetup({figureBlock: '111122223333', figurePath: 'diagnostic_only/metrics'}, [
    {runs: [{id: 'unsubmitted'}, {job: {id: 'aabbccddeeff', recipe_path: null}}, {job: {id: '999999999999'}}]},
    {files: [{path: 'metrics.pdf', kind: 'pdf', size: 100}]},
  ]);
  const figure = await h.load();
  assert.equal(h.calls[0], '/evaluation-blocks/111122223333/recipe-history?recipe_path=diagnostic_only%2Fmetrics');
  assert.equal(h.calls[1], '/jobs/aabbccddeeff/outputs');
  assert.equal(figure.path, '/api/jobs/aabbccddeeff/output?path=metrics.pdf');
  assert.equal(figure.label, 'Latest run output');
});

test('cards fall back to a clearly labelled documentation figure when no run image exists', async () => {
  for (const result of [{files: []}, Error('Outputs unavailable')]) {
    const h = figureSetup({figureJob: 'aabbccddeeff', figure: '/api/docs-figure/example.png'}, [result]);
    const figure = await h.load();
    assert.equal(figure.path, '/api/docs-figure/example.png');
    assert.equal(figure.label, 'Documentation example');
  }
  const missing = figureSetup({figureJob: 'aabbccddeeff'}, [{files: []}]);
  await assert.rejects(missing.load(), /No output figure yet/);
});
