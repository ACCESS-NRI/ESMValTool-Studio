const $ = (id) => document.getElementById(id);
const appBase = new URL('.', document.currentScript.src);
const appUrl = (path) => new URL(path.replace(/^\//, ''), appBase);
const storageKey = (key) => appBase.pathname === '/' ? key : `${key}:${appBase.pathname}`;
const tokenKey = storageKey('esmval-gui-access-token');
const settingsKey = storageKey('esmval-gui-settings');
function requestHeaders() {
  const headers = accessToken ? {'X-ESMVal-Token': accessToken} : {};
  const xsrf = document.cookie.split('; ').find((item) => item.startsWith('_xsrf='));
  if (xsrf) headers['X-XSRFToken'] = decodeURIComponent(xsrf.slice(6));
  return headers;
}
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const variableName = (item) => item.short_name || item.name;
const variableGroup = (item) => item.name !== variableName(item) ? `Group ${item.name}` : '';
const variableListName = (item) => StudioVariables.text(item) + (variableGroup(item) ? ` · ${item.name}` : '');
StudioVariables.installTooltips();
const realmNames = { atmos: 'Atmosphere', atmosChem: 'Atmospheric chemistry', land: 'Land', ocean: 'Ocean', ocnBgchem: 'Ocean biogeochemistry', seaIce: 'Sea ice' };
const realmLabel = (realm) => realmNames[realm] || realm;
const observationProjects = new Set(['obs', 'obs6', 'obs4mips', 'ana4mips']);
const libraryFilters = { projects: new Set(), datasets: new Set(), variables: new Set() };
const libraryLoadingMarkup = $('recipeCards').innerHTML;
const state = { yaml: '', summary: null, name: '', libraryInfo: null, dirty: false, selected: null, jobs: [], selectedJob: null, parseTimer: null, draftTimer: null, figureUrl: null, figureSource: null, figureRequest: 0, catalogue: null, builderProfile: '', builderBrick: '', builderEditing: false, isNewRecipe: false, recipePreviewTimer: null, recipePreviewVersion: 0, configFiles: [], configSummary: null, configVersion: 0 };
Object.assign(state, {executionMode: 'ssh', outputFiles: [], outputPath: null, outputUrl: null, outputRequest: 0, jobRequest: 0, reportRequest: 0, reportPath: null});
let accessToken = sessionStorage.getItem(tokenKey) || '';
const draftKey = storageKey('esmval-gui-recipe-draft');
function setTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('themeToggle').innerHTML = dark ? '<span aria-hidden="true">☀</span><span class="theme-label">Day</span>' : '<span aria-hidden="true">☾</span><span class="theme-label">Night</span>';
  $('themeToggle').setAttribute('aria-label', dark ? 'Switch to day mode' : 'Switch to night mode');
  $('themeToggle').setAttribute('aria-pressed', String(dark));
  try { localStorage.setItem('esmval-studio-theme', dark ? 'dark' : 'light'); } catch (_) {}
}
setTheme(document.documentElement.dataset.theme);
$('themeToggle').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
function persistDraft() {
  clearTimeout(state.draftTimer);
  if ((!state.dirty && !globalThis.StudioUX?.hasPending()) || !state.yaml) { sessionStorage.removeItem(draftKey); return; }
  state.draftTimer = setTimeout(flushDraft, 500);
}
function flushDraft() {
  clearTimeout(state.draftTimer);
  try {
    if ((!state.dirty && !globalThis.StudioUX?.hasPending()) || !state.yaml) sessionStorage.removeItem(draftKey);
    else sessionStorage.setItem(draftKey, JSON.stringify({yaml: state.yaml, name: state.name, libraryPath: state.libraryPath, savedAt: Date.now(), componentDrafts: globalThis.StudioUX?.getDrafts()}));
  } catch (_) { toast('Draft recovery is unavailable in this browser session.', true); }
}
function canReplaceRecipe() {
  return (!state.dirty && !globalThis.StudioUX?.hasPending() && !globalThis.StudioDiagnosticEditor?.hasPending() && !globalThis.StudioDiagnosticWizard?.hasPending()) || window.confirm('This recipe has unsaved edits. Replace it and discard those edits?');
}
window.addEventListener('beforeunload', (event) => {
  flushDraft();
  if (state.dirty || globalThis.StudioUX?.hasPending() || globalThis.StudioDiagnosticEditor?.hasPending() || globalThis.StudioDiagnosticWizard?.hasPending() || state.evaluationDirty || state.batchBusy) { event.preventDefault(); event.returnValue = ''; }
});

function showAuth(message = '') {
  accessToken = '';
  sessionStorage.removeItem(tokenKey);
  document.querySelector('.shell').inert = true;
  $('authError').textContent = message;
  $('authGate').hidden = false;
  $('authTokenInput').value = '';
  $('authTokenInput').focus();
}

async function api(path, options = {}) {
  const response = await fetch(appUrl('api' + path), { ...options, headers: { 'Content-Type': 'application/json', ...requestHeaders(), ...options.headers } });
  const body = await response.json();
  if (response.status === 401) showAuth('The token is missing or no longer valid. Enter the token from the server terminal.');
  if (response.status === 403 && (path.startsWith('/jobs') || path.startsWith('/recipe-monitor') || path.startsWith('/evaluation-runs') || /^\/evaluation-blocks\/[^/]+\/runs/.test(path))) {
    resetMonitorAccess();
    showMonitorAccess(typeof body.detail === 'string' ? body.detail : 'ARE run access was denied.');
  }
  if (!response.ok) throw Object.assign(new Error(typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail || body)), {status: response.status});
  return body;
}
function post(path, body) { return api(path, { method: 'POST', body: JSON.stringify(body) }); }
const esgfProjects = ['CMIP6', 'CMIP5', 'CMIP3', 'CMIP7', 'obs4MIPs'];
function esgfSearchMarkup() {
  return `<div class="esgf-search"><div class="eyebrow">FIND ON ESGF</div><div class="esgf-search-controls"><select class="esgf-project" aria-label="ESGF project">${esgfProjects.map((project) => `<option value="${project}">${project}</option>`).join('')}</select><input class="esgf-query" aria-label="Search model or dataset" placeholder="Model name, e.g. ACCESS" autocomplete="off"><button class="button subtle small-button esgf-go" type="button">Search</button></div><div class="esgf-filters"><input class="esgf-experiment" aria-label="Filter ESGF experiment" placeholder="Experiment" autocomplete="off"><input class="esgf-variable" aria-label="Filter ESGF variable" placeholder="Variable" autocomplete="off"><input class="esgf-ensemble" aria-label="Filter ESGF ensemble" placeholder="Ensemble" autocomplete="off"></div><p class="esgf-status hint" role="status">Search ESGF to fill the dataset fields, or enter them manually. Refine by experiment or variable if needed.</p><div class="esgf-results" role="listbox" aria-label="ESGF datasets"></div></div>`;
}
function attachEsgfSearch(form, fields, onApplied = () => {}) {
  const panel = form.querySelector('.esgf-search');
  const query = panel.querySelector('.esgf-query');
  const project = panel.querySelector('.esgf-project');
  const experiment = panel.querySelector('.esgf-experiment');
  const variable = panel.querySelector('.esgf-variable');
  const ensemble = panel.querySelector('.esgf-ensemble');
  const status = panel.querySelector('.esgf-status');
  const results = panel.querySelector('.esgf-results');
  const button = panel.querySelector('.esgf-go');
  let timer; let sequence = 0;
  const search = async () => {
    const term = query.value.trim();
    if (term.length < 2) { status.textContent = 'Enter at least two characters from a model name.'; results.replaceChildren(); return; }
    const current = ++sequence;
    button.disabled = true; status.textContent = 'Searching ESGF…'; results.replaceChildren();
    try {
      const data = await api(`/esgf/datasets?${new URLSearchParams({query: term, project: project.value, experiment: experiment.value.trim(), variable: variable.value.trim(), ensemble: ensemble.value.trim()})}`);
      if (current !== sequence || !form.isConnected) return;
      status.textContent = data.results.length ? `${data.results.length} matching records${data.total > data.results.length ? ` from ${data.total} ESGF hits; refine your search for more` : ''}. Choose one to fill the fields.` : 'No matching datasets found. Try a longer model name or enter facets manually.';
      results.innerHTML = data.results.map((item, index) => `<button type="button" class="esgf-result" data-esgf-index="${index}" role="option"><strong>${escapeHtml(item.dataset)}</strong><span>${escapeHtml([item.exp, item.ensemble, item.grid].filter(Boolean).join(' · ') || item.project)}</span><small>${escapeHtml([item.mip, item.variable, item.version && `v${item.version}`].filter(Boolean).join(' · '))}</small></button>`).join('');
      results.querySelectorAll('[data-esgf-index]').forEach((choice) => choice.addEventListener('click', () => {
        const item = data.results[Number(choice.dataset.esgfIndex)];
        for (const [facet, selector] of Object.entries(fields)) {
          const input = form.querySelector(selector);
          if (input && item[facet] !== undefined) input.value = item[facet];
        }
        status.textContent = `Selected ${item.dataset}. Review the facets before adding it; ESGF availability does not confirm files on Gadi.`;
        results.replaceChildren(); onApplied(item);
      }));
    } catch (error) {
      if (current === sequence && form.isConnected) status.textContent = error.message;
    } finally { if (current === sequence && form.isConnected) button.disabled = false; }
  };
  const queueSearch = () => {
    clearTimeout(timer); sequence++; button.disabled = false; results.replaceChildren();
    if (query.value.trim().length >= 2) timer = setTimeout(search, 500);
    else status.textContent = 'Enter at least two characters from a model name.';
  };
  button.addEventListener('click', () => { clearTimeout(timer); search(); });
  query.addEventListener('input', queueSearch);
  experiment.addEventListener('input', queueSearch);
  variable.addEventListener('input', queueSearch);
  ensemble.addEventListener('input', queueSearch);
  query.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); clearTimeout(timer); search(); } });
  project.addEventListener('change', () => { if (query.value.trim().length >= 2) search(); });
}
function attachScriptPicker(container, pathInput) {
  const picker = document.createElement('details');
  picker.className = 'script-picker';
  picker.innerHTML = '<summary>Browse recipe diagnostic scripts</summary><input type="search" aria-label="Search diagnostic scripts" placeholder="Search by script or purpose"><div class="script-results"></div>';
  container.append(picker);
  const input = picker.querySelector('input');
  const results = picker.querySelector('.script-results');
  let timer; let sequence = 0;
  async function search() {
    const current = ++sequence;
    results.textContent = 'Searching scripts…';
    try {
      const found = await api('/scripts?' + new URLSearchParams({query: input.value.trim()}));
      if (!picker.isConnected || current !== sequence) return;
      results.innerHTML = found.scripts.map((item) => `<button type="button" class="script-result" data-path="${escapeHtml(item.path)}"><strong>${escapeHtml(item.path)}</strong><small>${escapeHtml(item.summary || `Used in ${item.used_by} recipe definition${item.used_by === 1 ? '' : 's'}.`)}</small></button>`).join('') || '<p class="hint">No matching local scripts. You can enter a path manually.</p>';
      if (found.total > found.scripts.length) results.insertAdjacentHTML('beforeend', `<p class="hint">Showing ${found.scripts.length} of ${found.total}; refine the search.</p>`);
      results.querySelectorAll('[data-path]').forEach((button) => button.addEventListener('click', () => {
        pathInput.value = button.dataset.path; pathInput.dispatchEvent(new Event('input', {bubbles: true})); picker.open = false;
      }));
    } catch (error) { if (current === sequence) results.textContent = error.message; }
  }
  picker.addEventListener('toggle', () => { if (picker.open) search(); });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 250); });
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); clearTimeout(timer); search(); } });
}
function evaluationScriptContext() {
  const snapshot = state.evaluationRecipe?.snapshot;
  return snapshot?.id && Number.isInteger(snapshot.index)
    ? {evaluation_run_id: snapshot.id, evaluation_item_index: snapshot.index} : {};
}
function scriptSourceUrl(path) {
  return '/scripts/source?' + new URLSearchParams({path, ...evaluationScriptContext()});
}
function toast(message, error = false) {
  const node = $('toast'); node.textContent = message; node.classList.toggle('error', error); node.classList.add('show');
  clearTimeout(node.timer); node.timer = setTimeout(() => node.classList.remove('show'), 4200);
}
const runTabs = ['runs', 'results', 'logs'];
const activeJobStates = ['queued', 'running', 'held', 'waiting', 'exiting', 'suspended', 'moving'];
const navigation = {ready: false, restoring: false, queued: false, replace: false};
const navigationKey = 'esmvalStudioNavigation';
const editorTabs = ['about', 'diagnostics', 'pipeline', 'builder', 'yaml', 'changes', ...runTabs];
const evaluationPanes = ['definition', 'gallery', 'runs'];
function currentNavigation() {
  const route = {view: state.view || 'gallery'};
  if (isRecipeView()) route.tab = state.editorTab || 'pipeline';
  if (route.view === 'evaluations') route.pane = evaluationState.pane;
  if (route.view === 'shared' && typeof sharedState !== 'undefined') {
    route.pane = sharedState.pane;
    route.space = sharedState.space;
    route.result = state.sharedResult || null;
  }
  return route;
}
function writeNavigation(replace = false) {
  const route = currentNavigation();
  if (!replace && JSON.stringify(window.history.state?.[navigationKey]) === JSON.stringify(route)) return;
  // Keep the current URL, including ARE's proxy prefix, and store only view names.
  window.history[replace ? 'replaceState' : 'pushState']({...window.history.state, [navigationKey]: route}, '');
}
function recordNavigation(replace = false) {
  if (!navigation.ready || navigation.restoring) return;
  navigation.replace ||= replace;
  if (navigation.queued) return;
  navigation.queued = true;
  // Opening a recipe may select Pipeline and then Results in the same action.
  // Record the final view once, without adding an intermediate Back stop.
  queueMicrotask(() => {
    navigation.queued = false;
    const replace = navigation.replace;
    navigation.replace = false;
    writeNavigation(replace);
  });
}
function restoreNavigation(route) {
  let view = ['gallery', 'editor', 'recipe-results', 'evaluations', 'shared', 'monitor', ...runTabs].includes(route.view) ? route.view : 'gallery';
  if (view === 'shared' && !state.areSession) view = 'gallery';
  let tab = editorTabs.includes(route.tab) ? route.tab : 'pipeline';
  if ((runTabs.includes(view) && !state.runAccess) || (view === 'monitor' && (!state.runAccess || !state.monitorUser))) view = state.yaml ? 'editor' : 'gallery';
  if (view === 'editor' && !state.yaml) view = 'gallery';
  if (view === 'recipe-results' && (!state.resultRecipe || !state.runAccess)) view = 'evaluations';
  if (view === 'recipe-results' && !runTabs.includes(tab)) tab = 'results';
  if (runTabs.includes(tab) && !state.runAccess) tab = 'pipeline';
  navigation.restoring = true;
  try {
    if (['editor', 'recipe-results'].includes(view)) setTab(tab, view);
    else {
      if (view === 'shared' && typeof sharedState !== 'undefined') {
        selectSharedSpace(/^[a-f0-9]{16}$/.test(route.space || '') ? route.space : null);
        state.sharedResult = /^shared:[a-f0-9]{16}:[a-f0-9]{16}(?::\d+)?$/.test(route.result || '')
          && route.result.split(':')[1] === sharedState.space ? route.result : null;
        sharedState.pane = evaluationPanes.includes(route.pane) ? route.pane : 'runs';
        $('sharedSpaceSettings').open = !sharedState.space;
      }
      setView(view);
      if (view === 'evaluations' && evaluationPanes.includes(route.pane)) evaluationPane(route.pane, false);
    }
  } finally { navigation.restoring = false; }
  // Normalize entries whose view is no longer available, without trapping Back.
  writeNavigation(true);
}
function initializeNavigation() {
  navigation.ready = true;
  writeNavigation(true);
  window.addEventListener('popstate', (event) => {
    const route = event.state?.[navigationKey];
    if (route) restoreNavigation(route);
  });
}
function isRecipeView() { return ['editor', 'recipe-results'].includes(state.view); }
function activeEvaluationRecipe() { return state.view === 'recipe-results' ? state.resultRecipe : state.view === 'editor' ? state.evaluationRecipe : null; }
function activeRunTab() { return isRecipeView() ? state.editorTab : state.view; }
function showRunTab(name) { if (isRecipeView()) setTab(name); else setView(name); }
function setView(name) {
  if ([...runTabs, 'monitor', 'recipe-results'].includes(name) && !state.runAccess) return;
  if (name === 'monitor' && !state.monitorUser) return;
  if (name === 'shared' && !state.areSession) return;
  if (typeof switchSharedView === 'function') switchSharedView(name);
  state.view = name;
  if (['evaluations', 'shared'].includes(name)) {
    state.evaluationView = name;
    $('evaluationPersonalPanel').hidden = name === 'shared';
    $('evaluationPersonalActions').hidden = name === 'shared';
    $('evaluationSharedPanel').hidden = name !== 'shared';
    $('refreshShared').hidden = name !== 'shared';
    if (typeof renderEvaluationSpaces === 'function') renderEvaluationSpaces();
  }
  const editing = isRecipeView();
  const evaluation = activeEvaluationRecipe();
  const browsing = name === 'gallery';
  $('recipeWorkspace').hidden = !(editing || browsing);
  $('studioGlobalView').hidden = editing || browsing;
  $('recipeGallery').hidden = !browsing;
  $('recipeEditor').hidden = !editing;
  const recipeRuns = editing && runTabs.includes(state.editorTab);
  const wideRecipe = recipeRuns || (editing && (['about', 'changes'].includes(state.editorTab)
    || state.editorTab === 'diagnostics' && !state.selected));
  $('recipeInspector').hidden = !editing || wideRecipe;
  $('recipeList').hidden = !editing;
  $('librarySidebar').hidden = !!evaluation;
  $('evaluationSidebar').hidden = !evaluation;
  $('recipeGalleryBack').hidden = !!evaluation;
  $('evaluationRecipeBack').hidden = !evaluation;
  $('validationStatus').hidden = name === 'recipe-results';
  $('recipeActions').hidden = name !== 'editor';
  $('resumeRecipe').hidden = !state.yaml;
  document.querySelector('.shell').classList.toggle('global-view-active', !editing);
  document.querySelector('.shell').classList.toggle('gallery-view-active', browsing);
  document.querySelector('.shell').classList.toggle('recipe-runs-active', wideRecipe);
  document.querySelector('.shell').classList.toggle('diagnostic-focus', editing && state.editorTab === 'diagnostics');
  document.querySelector('.shell').classList.toggle('results-only', name === 'recipe-results');
  document.body.classList.toggle('gallery-active', browsing);
  if (state.openingRequest) {
    state.libraryRequest++;
    state.openingRequest = null;
    $('recipeLoading').hidden = true;
    $('recipeWorkspace').removeAttribute('aria-busy');
  }
  document.querySelectorAll('[data-view]').forEach((button) => {
    const active = button.dataset.view === name || (name === 'shared' && button.dataset.view === 'evaluations') || (editing && button.dataset.view === (evaluation ? 'evaluations' : 'gallery'));
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  if (editing || runTabs.includes(name)) {
    const parent = editing ? $('recipeEditor') : $('studioGlobalView');
    for (const view of runTabs) if ($(view + 'Tab').parentElement !== parent) parent.append($(view + 'Tab'));
    syncRunContext();
  }
  for (const view of [...editorTabs, 'monitor', 'evaluations']) {
    $(view + 'Tab').classList.toggle('active', editing ? view === (state.editorTab || 'pipeline') : view === (name === 'shared' ? 'evaluations' : name));
  }
  document.querySelectorAll('[data-tab]').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === (state.editorTab || 'pipeline'));
    tab.hidden = runTabs.includes(tab.dataset.tab) ? !state.runAccess : name === 'recipe-results';
  });
  if (editing) renderRecipeHeading();
  if (typeof renderEvaluationRecipeContext === 'function') renderEvaluationRecipeContext();
  if (runTabs.includes(activeRunTab())) refreshJobs();
  if (name === 'monitor') loadMonitor();
  if (name === 'evaluations') {
    loadEvaluations();
    if (state.areSession) loadSharedSpaces();
  }
  if (name === 'shared') loadSharedSpaces();
  if (name !== 'evaluations' && typeof evaluationState !== 'undefined') clearGalleryFigures(evaluationState);
  if (editing && state.editorTab === 'changes') renderRecipeChanges();
  if (browsing && state.library) renderLibrary();
  if (!browsing) clearGalleryFigures();
  if (editing) scheduleConnections();
  globalThis.StudioUX?.renderRunNavigation();
  recordNavigation();
}
function setTab(name, view = state.view === 'recipe-results' && runTabs.includes(name) ? 'recipe-results' : 'editor') {
  if (runTabs.includes(name) && !state.runAccess) return;
  state.editorTab = name;
  setView(view);
  if (name === 'builder') renderBuilder();
}
function renderRecipeHeading() {
  const context = activeEvaluationRecipe();
  const resultsOnly = state.view === 'recipe-results';
  const item = resultsOnly ? state.library?.find(item => item.path === context.path) : null;
  $('recipeTitle').textContent = resultsOnly ? item?.title || context.path.split('/').pop() : state.summary?.title || state.libraryInfo?.title || state.name || 'Recipe';
  $('recipeDescription').textContent = resultsOnly ? 'Results from this evaluation recipe.' : state.summary?.description || 'ESMValTool recipe';
  $('recipePath').textContent = context?.path || state.libraryPath || state.name || '';
}
function configOrigin(summary, path) {
  return summary.origins.find((item) => JSON.stringify(item.path) === JSON.stringify(path))?.file || '';
}
function configSourceBadge(summary, path) {
  const source = configOrigin(summary, path);
  return source ? `<span class="config-source" title="Defined in ${escapeHtml(source)}">${escapeHtml(source.split('/').pop())}</span>` : '';
}
function configValue(value, key) {
  if (/(password|token|secret|credential|api[_-]?key|private[_-]?key)/i.test(key)) return '<span class="config-redacted">•••••• (hidden)</span>';
  if (value === null) return '<code>null</code>';
  if (Array.isArray(value)) return `<code>${escapeHtml(JSON.stringify(value))}</code>`;
  return `<code>${escapeHtml(String(value))}</code>`;
}
function configTree(value, path, summary) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return `<div class="config-tree">${Object.entries(value).map(([key, child]) => {
      const next = [...path, key];
      if (/(password|token|secret|credential|api[_-]?key|private[_-]?key)/i.test(key)) return `<div class="config-leaf"><span class="config-leaf-key">${escapeHtml(key)}</span><span class="config-leaf-value"><span class="config-redacted">•••••• (hidden)</span></span>${configSourceBadge(summary, next)}</div>`;
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        return `<details class="config-branch"><summary><strong>${escapeHtml(key)}</strong><span class="config-child-count">${Object.keys(child).length} settings</span></summary>${configTree(child, next, summary)}</details>`;
      }
      return `<div class="config-leaf"><span class="config-leaf-key">${escapeHtml(key)}</span><span class="config-leaf-value">${configValue(child, key)}</span>${configSourceBadge(summary, next)}</div>`;
    }).join('')}</div>`;
  }
  return `<div class="config-leaf">${configValue(value, path.at(-1) || '')}${configSourceBadge(summary, path)}</div>`;
}
function renderConfig() {
  const files = state.configFiles;
  $('configFileList').innerHTML = files.length ? `<div class="config-section-label">MERGE ORDER <span>low → high priority</span></div>${files.map((file, index) => `<div class="config-file"><span class="config-file-index">${index + 1}</span><div class="config-file-name" title="${escapeHtml(file.name)}"><strong>${escapeHtml(file.name)}</strong><small>${index === files.length - 1 ? 'Highest priority' : `${Math.round(file.content.length / 1024)} KB`}</small></div><div class="config-file-actions"><button data-config-action="up" data-index="${index}" type="button" aria-label="Move ${escapeHtml(file.name)} earlier" ${index === 0 ? 'disabled' : ''}>↑</button><button data-config-action="down" data-index="${index}" type="button" aria-label="Move ${escapeHtml(file.name)} later" ${index === files.length - 1 ? 'disabled' : ''}>↓</button><button data-config-action="remove" data-index="${index}" type="button" aria-label="Remove ${escapeHtml(file.name)}">×</button></div></div>`).join('')}` : '<div class="config-empty">Open one or more YAML files, a local folder, or a configuration directory on Gadi.</div>';
  const summary = state.configSummary;
  if (!summary) { ['configOverview','configSources','configSettings','configOverrides'].forEach((id) => $(id).replaceChildren()); return; }
  const count = summary.counts;
  $('configOverview').innerHTML = `<div class="config-stats"><div><strong>${count.files}</strong><span>files</span></div><div><strong>${count.sections}</strong><span>sections</span></div><div><strong>${count.projects}</strong><span>projects</span></div><div><strong>${count.data_sources}</strong><span>data sources</span></div></div>`;
  const projects = summary.effective.projects;
  $('configSources').innerHTML = projects && typeof projects === 'object' && !Array.isArray(projects) && Object.keys(projects).length ? `<div class="config-section-label">DATA LOCATIONS</div><div class="config-projects">${Object.entries(projects).map(([project, settings]) => {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return '';
    const data = settings.data && typeof settings.data === 'object' && !Array.isArray(settings.data) ? settings.data : {};
    return `<section class="config-project"><h3>${escapeHtml(project)} <small>${Object.keys(data).length} sources</small></h3>${Object.entries(data).map(([source, values]) => `<details class="config-data-source"><summary>${escapeHtml(source)}</summary>${configTree(values, ['projects', project, 'data', source], summary)}</details>`).join('') || '<p class="config-muted">No data sources defined.</p>'}${Object.keys(settings).filter((key) => key !== 'data').length ? `<details class="config-project-other"><summary>Other ${escapeHtml(project)} settings</summary>${configTree(Object.fromEntries(Object.entries(settings).filter(([key]) => key !== 'data')), ['projects', project], summary)}</details>` : ''}</section>`;
  }).join('')}</div>` : '';
  const other = Object.fromEntries(Object.entries(summary.effective).filter(([key]) => key !== 'projects'));
  $('configSettings').innerHTML = `<div class="config-section-label">MERGED SETTINGS</div><div class="config-settings-card">${Object.keys(other).length ? configTree(other, [], summary) : '<p class="config-muted">No other settings in these files.</p>'}</div>`;
  $('configOverrides').innerHTML = summary.overrides.length ? `<details class="config-overrides"><summary>${summary.overrides.length} overridden setting${summary.overrides.length === 1 ? '' : 's'}</summary>${summary.overrides.map((item) => `<div><code>${escapeHtml(item.path.join('.'))}</code><span>${escapeHtml(item.previous.split('/').pop())} → ${escapeHtml(item.file.split('/').pop())}</span></div>`).join('')}</details>` : '';
}
async function inspectConfig() {
  const version = ++state.configVersion;
  state.configSummary = null;
  renderConfig();
  if (!state.configFiles.length) { $('configStatus').textContent = ''; return; }
  $('configStatus').textContent = 'Merging configuration files…';
  try {
    const result = await post('/config/inspect', {files: state.configFiles});
    if (version !== state.configVersion) return;
    state.configSummary = result;
    $('configStatus').textContent = `Showing ${result.files.length} selected file${result.files.length === 1 ? '' : 's'} in priority order.`;
  } catch (error) { if (version === state.configVersion) $('configStatus').textContent = error.message; }
  if (version === state.configVersion) renderConfig();
}
async function addConfigFiles(files) {
  const incoming = [...files].filter((file) => /\.ya?ml$/i.test(file.name)).sort((a,b) => a.name.localeCompare(b.name, 'en'));
  if (!incoming.length) { $('configStatus').textContent = 'Choose .yml or .yaml files.'; return; }
  const names = new Set(state.configFiles.map((file) => file.name));
  const additions = [];
  try {
    for (const file of incoming) {
      if (file.size > 1_000_000) throw new Error(`${file.name}: file exceeds the 1 MB limit.`);
      let name = file.webkitRelativePath || file.name;
      if (names.has(name)) { let number = 2; while (names.has(`${name} (${number})`)) number++; name = `${name} (${number})`; }
      names.add(name);
      additions.push({name, content: await file.text()});
    }
    if (state.configFiles.length + additions.length > 50 || [...state.configFiles, ...additions].reduce((total, file) => total + file.content.length, 0) > 3_000_000) throw new Error('Choose at most 50 files with no more than 3 MB of YAML in total.');
    state.configFiles.push(...additions); await inspectConfig();
  } catch (error) { $('configStatus').textContent = error.message; }
}
function setYamlFeedback(message = '', kind = '') {
  const feedback = $('yamlFeedback');
  feedback.textContent = message;
  feedback.className = `yaml-feedback${kind ? ` ${kind}` : ''}`;
  feedback.hidden = !message;
}
function updateYamlFeedback(summary) {
  const messages = summary?.messages || [];
  setYamlFeedback(messages.length ? messages.join('\n') : '', messages.length ? 'issue' : '');
}
function setRecipe(yaml, name, dirty = false, libraryInfo = null, isNewRecipe = false, libraryPath = null, componentDrafts = {}, initialTab = 'diagnostics') {
  state.demoResourcePath = null;
  state.libraryRequest = (state.libraryRequest || 0) + 1;
  state.recipeVersion = (state.recipeVersion || 0) + 1;
  globalThis.StudioDiagnostics?.reset();
  globalThis.StudioDiagnosticEditor?.reset();
  globalThis.StudioDiagnosticWizard?.reset();
  state.fileHandle = null;
  state.libraryPath = libraryPath;
  state.evaluationRecipe = null;
  state.recipeBaseline = yaml;
  $('evaluationRecipeContext').hidden = true;
  $('recipeComparison').innerHTML = '<option value="opened">Recipe when opened</option>';
  state.yaml = yaml; state.name = name; state.summary = null; state.libraryInfo = libraryInfo; state.dirty = dirty; state.selected = null; state.builderProfile = ''; state.builderBrick = ''; state.isNewRecipe = isNewRecipe;
  globalThis.StudioUX?.resetRecipe(yaml, !dirty, componentDrafts);
  $('yamlEditor').value = yaml; $('documentName').textContent = name; $('yamlFileName').textContent = name.split('/').pop() || 'recipe.yml'; $('dirtyMark').hidden = !dirty;
  persistDraft();
  setYamlFeedback(); $('recipeGuide').hidden = true;
  parseCurrent(); if (initialTab) setTab(initialTab, 'editor');
}
const recipeFileTypes = [{description: 'ESMValTool recipe YAML', accept: {'text/yaml': ['.yml', '.yaml']}}];
async function saveRecipe(saveAs = false) {
  if (!state.yaml) return toast('Open or create a recipe first.', true);
  if (state.savingRecipe || globalThis.StudioUX?.ensureApplied() === false) return;
  const source = state.yaml;
  const version = state.recipeVersion;
  const filename = state.name.split('/').pop() || 'recipe.yml';
  state.savingRecipe = true;
  $('saveFile').disabled = true; $('saveRecipeAs').disabled = true;
  let writable;
  try {
    let handle = saveAs ? null : state.fileHandle;
    if (!handle && typeof window.showSaveFilePicker !== 'function') {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([source], {type: 'text/yaml'}));
      link.download = filename;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      // Downloads provide no completion signal. Keep the draft until a save is confirmed.
      toast('YAML download started. Your recovery draft is kept in this tab.');
      return;
    }
    if (!handle) handle = await window.showSaveFilePicker({suggestedName: filename, types: recipeFileTypes});
    writable = await handle.createWritable();
    await writable.write(source);
    await writable.close();
    writable = null;
    if (state.recipeVersion !== version) return;
    state.fileHandle = handle;
    state.name = handle.name;
    $('documentName').textContent = handle.name; $('yamlFileName').textContent = handle.name;
    globalThis.StudioUX?.didSave(source);
    state.dirty = state.yaml !== source;
    $('dirtyMark').hidden = !state.dirty;
    persistDraft();
    toast(state.dirty ? `Saved ${handle.name}. Newer edits still need saving.` : `Saved ${handle.name}.`);
  } catch (error) {
    if (writable) { try { await writable.abort(); } catch (_) {} }
    if (error.name !== 'AbortError') toast(`Could not save recipe: ${error.message}`, true);
  } finally {
    state.savingRecipe = false;
    $('saveFile').disabled = false; $('saveRecipeAs').disabled = false;
  }
}
async function exportRecipeNotebook() {
  if (!state.yaml.trim()) return toast('Open or create a recipe first.', true);
  if (state.exportingNotebook || globalThis.StudioUX?.ensureApplied() === false) return;
  const source = state.yaml;
  const name = state.name;
  state.exportingNotebook = true;
  const button = $('exportNotebook');
  button.disabled = true; button.textContent = 'Exporting…';
  try {
    const result = await post('/recipe/notebook', {yaml: source, name});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(result.notebook, null, 2) + '\n'], {type: 'application/x-ipynb+json'}));
    link.download = result.filename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    const notes = result.warnings.length;
    toast(notes ? `Notebook downloaded with ${notes} export note${notes === 1 ? '' : 's'}. See About this recipe in the notebook.` : 'Notebook downloaded. Open the .ipynb file in JupyterLab or Jupyter Notebook.', notes > 0);
  } catch (error) {
    toast(`Could not export notebook: ${error.message}`, true);
  } finally {
    state.exportingNotebook = false;
    button.disabled = false; button.textContent = 'Export notebook';
  }
}
async function openRecipeFile() {
  if (typeof window.showOpenFilePicker !== 'function') { $('fileInput').click(); return; }
  if (!canReplaceRecipe()) return;
  const version = state.recipeVersion;
  const source = state.yaml;
  try {
    const [handle] = await window.showOpenFilePicker({multiple: false, types: recipeFileTypes});
    const file = await handle.getFile();
    const yaml = await file.text();
    if ((state.recipeVersion !== version || state.yaml !== source) && !canReplaceRecipe()) return;
    setRecipe(yaml, file.name);
    state.fileHandle = handle;
  } catch (error) {
    if (error.name !== 'AbortError') toast(`Could not open recipe: ${error.message}`, true);
  }
}
async function parseCurrent() {
  if (state.selected) $('inspectorContent').innerHTML = '<p class="empty" role="status">Updating component settings…</p>';
  if (!state.yaml.trim()) {
    state.summary = null; state.selected = null;
    globalThis.StudioDiagnostics?.render();
    $('validationStatus').textContent = 'Empty YAML'; $('validationStatus').classList.add('invalid');
    $('overview').innerHTML = ''; $('messages').innerHTML = '';
    $('pipeline').innerHTML = '<div class="empty-state">Add recipe YAML to see its structure.</div>';
    renderRecipeHeading();
    $('recipeStory').hidden = true;
    $('recipeGuide').hidden = true;
    $('builderSteps').innerHTML = '<p class="empty">Add recipe YAML to edit preprocessors.</p>';
    setYamlFeedback('Add recipe YAML to begin.', 'issue');
    return;
  }
  const source = state.yaml;
  try {
    const summary = await post('/parse', { yaml: source });
    if (state.yaml !== source) return;
    state.summary = summary; renderSummary(); updateYamlFeedback(summary);
    $('validationStatus').textContent = summary.messages.length ? `${summary.messages.length} structure issue${summary.messages.length === 1 ? '' : 's'}` : 'YAML structure checked';
    $('validationStatus').classList.toggle('invalid', !!summary.messages.length);
  } catch (err) {
    if (state.yaml !== source) return;
    state.summary = null; $('validationStatus').textContent = 'YAML error'; $('validationStatus').classList.add('invalid');
    globalThis.StudioDiagnostics?.render();
    setYamlFeedback(err.message, 'error');
    $('messages').innerHTML = `<div class="message error-message">${escapeHtml(err.message)}</div>`;
    $('pipeline').innerHTML = '<div class="empty-state">Fix the YAML error to see the pipeline.</div>';
    $('overview').innerHTML = '';
    renderRecipeHeading();
    $('recipeStory').hidden = true;
    $('recipeGuide').hidden = true;
    $('builderSteps').innerHTML = '<p class="empty">Fix the YAML to edit preprocessors.</p>';
  }
}
function renderSummary() {
  const summary = state.summary; if (!summary) return;
  renderRecipeHeading();
  renderRecipeStory();
  renderRecipeGuide();
  globalThis.StudioDiagnostics?.render();
  $('overview').innerHTML = [
    ['Datasets', summary.counts.datasets, '◫'],
    ['Named profiles', summary.counts.profiles, '▤'],
    ['Variables', summary.counts.variables, '◌'],
    ['Diagnostics', summary.counts.diagnostics, '◇'],
  ].map(([label, count, icon]) => `<div class="stat"><span class="stat-icon">${icon}</span><div><strong>${count}</strong><span>${label}</span></div></div>`).join('');
  const datasets = summary.graph.datasets.map((item) => `<button class="pipeline-item dataset" data-kind="dataset" data-id="${escapeHtml(item.id)}"><div class="item-icon">◫</div><div><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.detail || item.scope)}${item.definition_count > 1 ? ` · ${item.definition_count} inputs` : ''}</small></div><span class="item-arrow">›</span></button>`).join('') || '<p class="empty">No explicit datasets</p>';
  const profiles = pipelineProfiles().map((item) => `<button class="pipeline-item profile" data-kind="profile" data-id="${escapeHtml(item.id)}"><div class="item-icon">▤</div><div><strong>${escapeHtml(item.label)}</strong><small>${item.default ? 'ESMValCore defaults' : `${item.steps.length} steps${item.custom_order ? ' · custom order' : ''}`}</small></div><span class="item-arrow">›</span></button>`).join('') || '<p class="empty">No preprocessing profiles</p>';
  const variables = summary.graph.variables.map((item) => `<button class="pipeline-item variable" data-kind="variable" data-id="${escapeHtml(item.id)}" data-variable-description="${escapeHtml(`${StudioVariables.description(item)}${variableGroup(item) ? ` · ${variableGroup(item)}` : ''} · ${item.diagnostic} · ${item.profile}`)}"><div class="item-icon">◌</div><div><strong>${StudioVariables.html(item, true)}</strong><small>${escapeHtml(variableGroup(item) ? `${variableGroup(item)} · ${item.diagnostic}` : `${item.diagnostic} · ${item.profile}`)}</small></div><span class="item-arrow">›</span></button>`).join('') || '<p class="empty">No variables</p>';
  const diagnostics = summary.graph.diagnostics.map((item) => `<button class="pipeline-item diagnostic" data-kind="diagnostic" data-id="${escapeHtml(item.id)}"><div class="item-icon">◇</div><div><strong>${escapeHtml(item.label)}</strong><small>${item.variables.length} variables · ${item.scripts.length} scripts</small></div><span class="item-arrow">›</span></button>`).join('') || '<p class="empty">No diagnostics</p>';
  const heading = (number, label, kind) => `<div class="column-title"><div><span>${number}</span> ${label}</div><button class="column-add" data-create-kind="${kind}" type="button" title="Add ${kind === 'profile' ? 'preprocessor' : kind}" aria-label="Add ${kind === 'profile' ? 'preprocessor' : kind}">+</button></div>`;
  $('pipeline').innerHTML = `<svg id="pipelineConnections" class="pipeline-connections" aria-hidden="true"></svg><div class="pipeline-column">${heading('01', 'DATASETS', 'dataset')}${datasets}</div><div class="pipeline-column">${heading('02', 'PREPROCESSORS', 'profile')}${profiles}</div><div class="pipeline-column">${heading('03', 'VARIABLES', 'variable')}${variables}</div><div class="pipeline-column">${heading('04', 'DIAGNOSTICS', 'diagnostic')}${diagnostics}</div>`;
  $('pipeline').querySelectorAll('button[data-kind]').forEach((button) => button.addEventListener('click', () => selectItem(button.dataset.kind, button.dataset.id)));
  $('pipeline').querySelectorAll('.pipeline-item').forEach((button) => {
    const kind = button.dataset.kind;
    const items = kind === 'profile' ? pipelineProfiles() : summary.graph[kind === 'dataset' ? 'datasets' : kind === 'variable' ? 'variables' : 'diagnostics'];
    const item = items.find((entry) => entry.id === button.dataset.id);
    if (item.default) return;
    const row = document.createElement('div'); row.className = 'pipeline-node';
    button.before(row); row.append(button);
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'pipeline-delete';
    const label = `Delete ${kind === 'profile' ? 'preprocessor' : kind} ${item.label || variableListName(item)}`;
    remove.title = label; remove.setAttribute('aria-label', label);
    remove.innerHTML = deleteIcon;
    remove.addEventListener('click', () => deleteRecipeNode(kind, item, null, kind === 'dataset', remove));
    row.append(remove);
  });
  $('pipeline').querySelectorAll('[data-create-kind]').forEach((button) => button.addEventListener('click', () => mountCreateForm(button.dataset.createKind)));
  globalThis.StudioUX?.mountPipeline();
  $('messages').innerHTML = summary.messages.map((message) => `<div class="message error-message">${escapeHtml(message)}</div>`).join('');
  if (state.selected) selectItem(state.selected.kind, state.selected.id);
  else updateConnections();
  renderBuilder();
}
function renderRecipeGuide() {
  const guide = $('recipeGuide');
  guide.hidden = !state.isNewRecipe;
  if (!state.isNewRecipe) return;
  const hasScript = state.summary.graph.diagnostics.some((diagnostic) => diagnostic.scripts.some((script) => script.path));
  const hasProfile = state.summary.graph.profiles.length > 0;
  const unassigned = state.summary.graph.variables.find((variable) => variable.profile === 'default');
  const profileAction = hasProfile && unassigned ? '<button type="button" data-guide="assign">Assign preprocessor →</button>'
    : `<button type="button" data-guide="profile">${hasProfile ? 'Edit preprocessor →' : '+ Preprocessor'}</button>`;
  guide.innerHTML = `<div class="guide-head"><div><div class="eyebrow">RECIPE BUILDER</div><h2>Continue building</h2><p>Your first dataset, variable and diagnostic are ready. Add processing and any missing inputs, then save the recipe.</p></div><span class="guide-progress">${hasScript ? 'Script added' : 'Preprocessing only'}</span></div><div class="guide-actions"><button type="button" data-guide="dataset">+ Dataset</button>${profileAction}<button type="button" data-guide="variable">+ Variable</button><button type="button" data-guide="diagnostic">+ Diagnostic</button>${hasScript ? '' : '<button type="button" data-guide="script">Add script →</button>'}</div>`;
  guide.querySelectorAll('[data-guide]').forEach((button) => button.addEventListener('click', () => {
    const action = button.dataset.guide;
    if (action === 'profile') { setTab('builder'); if (!hasProfile) $('newProfile').click(); else $('builderProfile').focus(); }
    else if (action === 'assign') { setTab('pipeline'); selectItem('variable', unassigned.id); $('variableProfile')?.focus(); }
    else if (action === 'script') {
      const diagnostic = state.summary.graph.diagnostics[0];
      if (diagnostic) { selectItem('diagnostic', diagnostic.id); $('scriptPath')?.focus(); }
    } else mountCreateForm(action);
  }));
}
function renderRecipeStory() {
  const summary = state.summary;
  const doc = summary.documentation || {};
  const info = state.libraryInfo || {};
  const people = (items) => (items || []).map((person) => person.orcid
    ? `<a href="${escapeHtml(person.orcid)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(person.institute)}">${escapeHtml(person.name)}</a>`
    : `<span title="${escapeHtml(person.institute)}">${escapeHtml(person.name)}</span>`).join(', ');
  const authors = people(doc.authors);
  const maintainers = people(doc.maintainers);
  const references = doc.references || [];
  const refs = references.map((ref) => `<li>${ref.url
    ? `<a href="${escapeHtml(ref.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ref.title)} ↗</a>`
    : escapeHtml(ref.title)}</li>`).join('');
  const projects = (doc.projects || []).map((project) => `<span title="${escapeHtml(project.id)}">${escapeHtml(project.name)}</span>`).join(' · ');
  const meta = [
    info.source_path ? `<div class="story-meta-row"><dt>Source</dt><dd><code>${escapeHtml(info.source_path)}</code>${info.source_url ? ` <a href="${escapeHtml(info.source_url)}" target="_blank" rel="noopener noreferrer">View source ↗</a>` : ''}</dd></div>` : '',
    authors ? `<div class="story-meta-row"><dt>Authors</dt><dd>${authors}</dd></div>` : '',
    maintainers ? `<div class="story-meta-row"><dt>Maintainers</dt><dd>${maintainers}</dd></div>` : '',
    projects ? `<div class="story-meta-row"><dt>Projects</dt><dd>${projects}</dd></div>` : '',
  ].filter(Boolean).join('');
  const links = info.docs_url ? `<a class="story-link" href="${escapeHtml(info.docs_url)}" target="_blank" rel="noopener noreferrer">Recipe documentation ↗</a>` : '';
  const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const overview = normalize(info.overview) && !normalize(summary.description).includes(normalize(info.overview))
    ? `<div class="story-overview"><strong>From the documentation</strong><p>${escapeHtml(info.overview)}</p></div>` : '';
  const figure = info.figure ? `<figure class="story-figure">${info.docs_url ? `<a href="${escapeHtml(info.docs_url)}" target="_blank" rel="noopener noreferrer" title="View figure in documentation">` : ''}<img alt="${escapeHtml(info.figure.caption || 'Example figure from ESMValTool documentation')}" loading="lazy">${info.docs_url ? '</a>' : ''}<figcaption><span class="figure-source">${info.figure.scope === 'documentation' ? 'SHARED DOCUMENTATION EXAMPLE' : 'DOCUMENTED EXAMPLE OUTPUT'}</span>${escapeHtml(info.figure.caption || 'Example figure from ESMValTool documentation')}</figcaption></figure>` : '';
  const story = $('recipeStory');
  story.hidden = false;
  story.innerHTML = `<div class="story-main"><div class="story-eyebrow">ABOUT THIS RECIPE</div><p class="story-description">${escapeHtml(summary.description || 'No description provided in this recipe.')}</p>${overview}${meta ? `<dl class="story-meta">${meta}</dl>` : ''}${refs ? `<details class="story-references" ${references.length <= 3 ? 'open' : ''}><summary>References <span>${references.length}</span></summary><ul>${refs}</ul></details>` : ''}${links ? `<div class="story-links">${links}</div>` : ''}</div>${figure}`;
  const source = info.figure?.url || null;
  if (source !== state.figureSource) {
    state.figureRequest++;
    if (state.figureUrl) URL.revokeObjectURL(state.figureUrl);
    state.figureUrl = null; state.figureSource = source;
  }
  if (source) {
    const image = story.querySelector('img');
    if (state.figureUrl) image.src = state.figureUrl;
    else loadRecipeFigure(source, image, ++state.figureRequest);
  }
}
async function loadRecipeFigure(path, image, request) {
  if (!path.startsWith('/api/docs-figure/')) return;
  try {
    const response = await fetch(appUrl(path), {headers: requestHeaders()});
    if (response.status === 401) { showAuth('The token is no longer valid. Enter the token from the server terminal.'); return; }
    if (!response.ok) throw new Error('Figure unavailable');
    const url = URL.createObjectURL(await response.blob());
    if (request !== state.figureRequest || state.figureSource !== path) { URL.revokeObjectURL(url); return; }
    state.figureUrl = url;
    const current = $('recipeStory').querySelector('img');
    if (current) current.src = url;
  } catch (_) { if (image.isConnected) image.closest('figure')?.remove(); }
}
function pipelineProfiles() {
  const profiles = state.summary?.graph.profiles || [];
  return state.summary?.graph.variables.some((variable) => variable.profile === 'default') && !profiles.some((profile) => profile.id === 'default')
    ? [{id: 'default', label: 'Default', steps: [], custom_order: false, default: true}, ...profiles]
    : profiles;
}
function activeVariables(kind, id) {
  const variables = state.summary?.graph.variables || [];
  if (kind === 'variable') return variables.filter((variable) => variable.id === id);
  if (kind === 'profile') return variables.filter((variable) => variable.profile === id);
  if (kind === 'diagnostic') return variables.filter((variable) => variable.diagnostic === id);
  if (kind === 'dataset') return variables.filter((variable) => variable.dataset_ids?.includes(id));
  return [];
}
function updateConnections() {
  const pipeline = $('pipeline');
  const layer = $('pipelineConnections'); if (!layer) return;
  const selected = state.selected;
  const variables = selected ? activeVariables(selected.kind, selected.id) : [];
  const active = new Set();
  const edges = new Map();
  const key = (kind, id) => `${kind}:${id}`;
  const edge = (fromKind, fromId, toKind, toId) => edges.set(`${key(fromKind, fromId)}|${key(toKind, toId)}`, [key(fromKind, fromId), key(toKind, toId)]);
  for (const variable of variables) {
    active.add(key('variable', variable.id));
    active.add(key('profile', variable.profile));
    active.add(key('diagnostic', variable.diagnostic));
    const datasetIds = selected.kind === 'dataset' ? [selected.id] : (variable.dataset_ids || []);
    for (const datasetId of datasetIds) {
      active.add(key('dataset', datasetId));
      edge('dataset', datasetId, 'profile', variable.profile);
    }
    edge('profile', variable.profile, 'variable', variable.id);
    edge('variable', variable.id, 'diagnostic', variable.diagnostic);
  }
  if (selected) active.add(key(selected.kind, selected.id));
  const items = new Map([...pipeline.querySelectorAll('.pipeline-item[data-kind]')].map((element) => [key(element.dataset.kind, element.dataset.id), element]));
  for (const [itemKey, element] of items) {
    element.classList.toggle('selected', !!selected && itemKey === key(selected.kind, selected.id));
    element.classList.toggle('related', !!selected && active.has(itemKey) && itemKey !== key(selected.kind, selected.id));
    element.classList.toggle('dimmed', !!selected && !active.has(itemKey));
  }
  globalThis.StudioUX?.filterConnections(active, selected);
  const width = pipeline.scrollWidth; const height = pipeline.scrollHeight;
  layer.setAttribute('viewBox', `0 0 ${width} ${height}`);
  layer.style.width = `${width}px`; layer.style.height = `${height}px`;
  const root = pipeline.getBoundingClientRect();
  const point = (element, side) => {
    const rect = element.getBoundingClientRect();
    return {x: (side === 'right' ? rect.right : rect.left) - root.left + pipeline.scrollLeft,
            y: rect.top + rect.height / 2 - root.top + pipeline.scrollTop};
  };
  const paths = [];
  for (const [fromKey, toKey] of edges.values()) {
    const from = items.get(fromKey); const to = items.get(toKey);
    if (!from || !to || from.closest('.pipeline-node')?.hidden || to.closest('.pipeline-node')?.hidden) continue;
    const a = point(from, 'right'); const b = point(to, 'left');
    const bend = Math.max(12, (b.x - a.x) * 0.45);
    paths.push(`<path d="M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}"/>`);
  }
  layer.innerHTML = paths.join('');
}
const deleteIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>';
async function deleteRecipeNode(kind, item, editor = null, allOccurrences = false, button = null) {
  const label = {dataset: 'dataset', variable: 'variable', profile: 'preprocessor', diagnostic: 'diagnostic', script: 'script'}[kind];
  const name = item.label || item.name || item.id;
  const path = kind === 'script' ? ['diagnostics', item.diagnostic, 'scripts', item.name] : nodePath(kind, item, editor);
  let detail = 'This removes it from the current recipe.';
  if (kind === 'dataset') detail = allOccurrences
    ? `This removes all ${item.occurrences.length} input definition(s) in this dataset group.`
    : `This removes only the selected definition in ${item.occurrences.find((entry) => JSON.stringify(entry.path) === JSON.stringify(path)).scope}.`;
  if (kind === 'profile') detail = 'Variables using this preprocessor will use ESMValCore defaults.';
  if (kind === 'diagnostic') detail = `This also removes its ${item.variables.length} variables and ${item.scripts.length} scripts, and explicit ancestor references to this diagnostic.`;
  if (kind === 'script') detail = 'This also removes explicit ancestor references to this script.';
  if (!window.confirm(`Delete ${label} “${name}”?\n\n${detail}`)) return;
  if (button) button.disabled = true;
  const source = state.yaml;
  try {
    const result = await post('/node/delete', {yaml: source, kind, path, all_occurrences: allOccurrences});
    if (state.yaml !== source) { toast('The recipe changed while deleting. Please try again.', true); return; }
    clearTimeout(state.parseTimer);
    state.selected = kind === 'script' ? {kind: 'diagnostic', id: item.diagnostic} : null;
    if (kind === 'profile') { state.builderBrick = ''; state.builderEditing = false; }
    $('inspectorContent').innerHTML = '<div class="empty-state small">Select a component or use + to add one.</div>';
    globalThis.StudioUX?.forgetNode(kind, item.id, editor, allOccurrences);
    applyEdit(result);
    toast(`${label[0].toUpperCase() + label.slice(1)} deleted from recipe.`);
  } catch (err) { toast(err.message, true); }
  finally { if (button?.isConnected) button.disabled = false; }
}
function nodePath(kind, item, editor) {
  if (kind === 'dataset') return item.occurrences[Number(editor?.querySelector('#nodeOccurrence')?.value || 0)].path;
  if (kind === 'variable') return ['diagnostics', item.diagnostic, 'variables', item.name];
  if (kind === 'diagnostic') return ['diagnostics', item.id];
  if (kind === 'script') return ['diagnostics', item.diagnostic, 'scripts', item.name];
  return ['preprocessors', item.id];
}
function nodeSelection(kind, summary, path) {
  if (kind === 'dataset') {
    const item = summary.graph.datasets.find((dataset) => dataset.occurrences.some((occurrence) => JSON.stringify(occurrence.path) === JSON.stringify(path)));
    return item ? {kind, id: item.id} : null;
  }
  return {kind, id: ['variable', 'script'].includes(kind) ? `${path[1]}/${path[3]}` : path[path.length - 1]};
}
async function loadNodeEditor(kind, item, editor) {
  delete editor.dataset.draftKey;
  const source = state.yaml;
  const path = nodePath(kind, item, editor);
  const textarea = editor.querySelector('#nodeDefinition');
  const saveFields = editor.querySelector('#saveNodeFields');
  const saveYaml = editor.querySelector('#saveNodeYaml');
  const status = editor.querySelector('#nodeEditStatus');
  const nameInput = editor.querySelector('#nodeName');
  if (nameInput) nameInput.disabled = true;
  textarea.value = ''; textarea.disabled = true; saveFields.disabled = true; saveYaml.disabled = true;
  editor.querySelector('#nodeFields').innerHTML = '<p class="hint">Loading settings…</p>';
  status.textContent = 'Loading definition…';
  try {
    const result = await post('/node/read', {yaml: source, kind, path});
    if (state.yaml !== source || !editor.isConnected || state.selected?.kind !== kind || state.selected?.id !== item.id
        || JSON.stringify(nodePath(kind, item, editor)) !== JSON.stringify(path)) return;
    textarea.value = result.definition; textarea.disabled = false; saveFields.disabled = false; saveYaml.disabled = false;
    if (nameInput) { nameInput.value = result.name; nameInput.disabled = false; }
    const settings = result.settings && typeof result.settings === 'object' && !Array.isArray(result.settings) ? result.settings : {};
    const scalarFields = Object.entries(settings).filter(([, value]) => value === null || typeof value !== 'object');
    if (kind === 'variable' && !('preprocessor' in settings)) scalarFields.push(['preprocessor', 'default']);
    const nestedFields = Object.entries(settings).filter(([key, value]) => value !== null && typeof value === 'object' && !(kind === 'script' && key === 'ancestors')).map(([key]) => key);
    editor.querySelector('#nodeFields').innerHTML = scalarFields.map(([key, value]) => {
      const raw = value === null ? 'null' : String(value);
      const control = kind === 'variable' && key === 'preprocessor'
        ? `<select id="variableProfile" data-field="preprocessor">${[...new Set(['default', raw, ...state.summary.graph.profiles.map(profile => profile.id)])].map(name => `<option value="${escapeHtml(name)}" ${name === raw ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select>`
        : raw.includes('\n') || raw.length > 90
        ? `<textarea data-field="${escapeHtml(key)}" rows="3">${escapeHtml(raw)}</textarea>`
        : `<input data-field="${escapeHtml(key)}" value="${escapeHtml(raw)}">`;
      return `<div class="node-field-row"><label class="field">${escapeHtml(key)}${control}</label><button class="node-remove" data-remove-field="${escapeHtml(key)}" type="button" title="Remove ${escapeHtml(key)}" aria-label="Remove ${escapeHtml(key)}">×</button></div>`;
    }).join('') || '<p class="hint">No simple settings. Use the builder or advanced YAML for nested settings.</p>';
    if (kind === 'script') globalThis.StudioDiagnostics?.mountAncestors(editor, item, settings);
    if (kind === 'dataset') {
      const bindings = (state.summary.model?.inputs || []).filter(input => JSON.stringify(state.summary.model.sources[input.source]?.path) === JSON.stringify(path));
      if (bindings.length) editor.querySelector('#nodeFields').insertAdjacentHTML('afterbegin', `<p class="hint">${escapeHtml(bindings[0].scope)} dataset definition · used by ${bindings.length} input route${bindings.length === 1 ? '' : 's'}. Edits apply everywhere this definition is used.</p>`);
    }
    if (result.shared_paths?.length > 1) editor.querySelector('#nodeFields').insertAdjacentHTML('afterbegin', `<p class="hint">This YAML definition is shared in ${result.shared_paths.length} places. Applying an edit here creates a separate definition for this location.</p>`);
    if (nestedFields.length) editor.querySelector('#nodeFields').insertAdjacentHTML('beforeend', `<p class="hint">${escapeHtml(nestedFields.join(', '))}: edit in Advanced YAML.</p>`);
    editor.querySelectorAll('[data-field]').forEach((input) => { input.dataset.originalValue = input.value; });
    editor.querySelectorAll('[data-remove-field]').forEach((button) => button.addEventListener('click', () => {
      const row = button.closest('.node-field-row');
      row.classList.toggle('removed');
      button.textContent = row.classList.contains('removed') ? '↶' : '×';
      button.setAttribute('aria-label', `${row.classList.contains('removed') ? 'Restore' : 'Remove'} ${button.dataset.removeField}`);
    }));
    status.textContent = '';
    globalThis.StudioUX?.editorReady(kind, item, editor);
  } catch (err) { if (editor.isConnected) status.textContent = err.message; }
}
function mountNodeEditor(kind, item) {
  globalThis.StudioDiagnostics?.mountClose();
  if (kind === 'profile' && item.default) {
    $('inspectorContent').querySelector('.inspector-title').insertAdjacentHTML('afterend', '<div class="inspector-section"><div class="eyebrow">EDIT PROFILE</div><p class="hint">Default preprocessing is built into ESMValCore. Create a named profile to configure steps.</p><button id="createProfileFromDefault" class="button primary small-button">Open preprocessor builder →</button></div>');
    $('createProfileFromDefault').addEventListener('click', () => setTab('builder'));
    return;
  }
  const label = {dataset: 'Dataset', variable: 'Variable', profile: 'Preprocessor', diagnostic: 'Diagnostic', script: 'Script'}[kind];
  const occurrences = kind === 'dataset' ? item.occurrences || [] : [];
  const choices = occurrences.length > 1 ? `<label class="field">Definition<select id="nodeOccurrence">${occurrences.map((occurrence, index) => `<option value="${index}">${escapeHtml(`${index + 1}. ${occurrence.scope}${occurrence.summary ? ` · ${occurrence.summary}` : ''}`)}</option>`).join('')}</select></label>` : (occurrences.length ? `<p class="hint">Defined in ${escapeHtml(occurrences[0].scope)}</p>` : '');
  const name = kind === 'dataset' ? '' : `<label class="field">${kind === 'variable' ? 'Variable group' : kind === 'profile' ? 'Profile name' : kind === 'script' ? 'Script name' : 'Diagnostic name'}<input id="nodeName" value="${escapeHtml(item.name || item.id)}"></label>`;
  const profileBuilder = kind === 'profile' ? '<button id="editorBuilder" class="button subtle small-button">Edit steps in builder →</button>' : '';
  const variableHint = kind === 'variable' ? '<p class="hint">Task dependencies follow renames. Check any group names embedded in custom script parameters.</p>' : '';
  const anchor = kind === 'diagnostic' ? $('diagnosticVariables') : $('inspectorContent').querySelector('.inspector-title');
  anchor.insertAdjacentHTML('afterend', `<div id="nodeEditor" class="inspector-section node-editor"><div class="eyebrow">EDIT ${label.toUpperCase()}</div>${profileBuilder}${choices}${name}${variableHint}<div id="nodeFields"></div><details class="node-advanced"><summary>Advanced YAML</summary><p class="hint">Edit nested settings or the complete definition here.</p><label class="field">Definition (YAML)<textarea id="nodeDefinition" rows="10" spellcheck="false" aria-label="${label} YAML definition"></textarea></label><button id="saveNodeYaml" class="button subtle small-button">Apply YAML to recipe</button></details><div class="node-editor-actions"><button id="saveNodeFields" class="button primary small-button">Apply to recipe</button><button id="resetNode" class="button ghost small-button">Reset</button></div><details class="node-add"><summary>Add setting</summary><label class="field">Name<input id="newNodeField" placeholder="e.g. start_year"></label><label class="field">Value<input id="newNodeValue" placeholder="e.g. 2000"></label></details><p id="nodeEditStatus" class="hint" role="status"></p></div>`);
  const editor = $('nodeEditor');
  const deletion = document.createElement('div'); deletion.className = 'node-delete-actions';
  deletion.innerHTML = `<button id="deleteNode" type="button" class="button danger small-button">${deleteIcon} Delete ${kind === 'dataset' && occurrences.length > 1 ? 'selected definition' : label.toLowerCase()}</button>${occurrences.length > 1 ? '<button id="deleteDatasetGroup" type="button" class="button danger small-button">Delete all definitions</button>' : ''}`;
  editor.querySelector('.eyebrow').after(deletion);
  deletion.querySelector('#deleteNode').addEventListener('click', (event) => deleteRecipeNode(kind, item, editor, false, event.currentTarget));
  deletion.querySelector('#deleteDatasetGroup')?.addEventListener('click', (event) => deleteRecipeNode(kind, item, editor, true, event.currentTarget));
  editor.querySelector('#editorBuilder')?.addEventListener('click', () => { state.builderProfile = item.id; state.builderBrick = ''; setTab('builder'); });
  editor.querySelector('#nodeOccurrence')?.addEventListener('change', () => loadNodeEditor(kind, item, editor));
  editor.querySelector('#resetNode').addEventListener('click', () => { globalThis.StudioUX?.discardEditor(editor); loadNodeEditor(kind, item, editor); });
  const save = async (endpoint, payload, button) => {
    if (editor._draftConflict) { toast('Reset this component after copying its preserved edits before applying changes.', true); return; }
    button.disabled = true; editor.inert = true;
    const source = state.yaml;
    try {
      const result = await post(endpoint, {yaml: source, kind, path: nodePath(kind, item, editor),
        name: editor.querySelector('#nodeName')?.value, ...payload});
      if (state.yaml !== source) throw new Error('The recipe changed during this edit. Your pending changes are kept; apply them again.');
      globalThis.StudioUX?.discardEditor(editor);
      state.selected = nodeSelection(kind, result.summary, result.path);
      applyEdit(result); toast(`${label} updated in recipe.`);
    } catch (err) { editor.querySelector('#nodeEditStatus').textContent = err.message; toast(err.message, true); }
    finally { editor.inert = false; if (button.isConnected) button.disabled = false; }
  };
  editor.querySelector('#saveNodeFields').addEventListener('click', () => {
    const removed = [...editor.querySelectorAll('.node-field-row.removed [data-remove-field]')].map((button) => button.dataset.removeField);
    const fields = Object.fromEntries([...editor.querySelectorAll('.node-field-row:not(.removed) [data-field]')]
      .filter((input) => input.value !== input.dataset.originalValue).map((input) => [input.dataset.field, input.value]));
    const newName = editor.querySelector('#newNodeField').value.trim();
    if (newName) fields[newName] = editor.querySelector('#newNodeValue').value;
    save('/node/edit-fields', {fields, removed}, editor.querySelector('#saveNodeFields'));
  });
  editor.querySelector('#saveNodeYaml').addEventListener('click', () => save('/node/edit',
    {definition: editor.querySelector('#nodeDefinition').value}, editor.querySelector('#saveNodeYaml')));
  loadNodeEditor(kind, item, editor);
}
function mountCreateForm(kind) {
  if (!state.summary) return toast('Open a valid recipe first.', true);
  const previous = state.selected;
  const diagnostics = state.summary.graph.diagnostics;
  const variables = state.summary.graph.variables;
  const profiles = state.summary.graph.profiles;
  const selectedVariable = previous?.kind === 'variable' ? variables.find((item) => item.id === previous.id) : null;
  const selectedDiagnostic = selectedVariable?.diagnostic || (previous?.kind === 'diagnostic' ? previous.id : diagnostics[0]?.id || '');
  const diagnosticOptions = diagnostics.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === selectedDiagnostic ? 'selected' : ''}>${escapeHtml(item.label)}</option>`).join('');
  const label = {dataset: 'Dataset', profile: 'Preprocessor', variable: 'Variable', diagnostic: 'Diagnostic', script: 'Script'}[kind];
  if (!label) return;
  state.selected = null;
  updateConnections();
  const name = `<label class="field">${kind === 'dataset' ? 'Dataset name' : kind === 'variable' ? 'Variable group' : `${label} name`}<input id="createName" required maxlength="120" placeholder="${kind === 'dataset' ? 'e.g. ACCESS-ESM1-5' : kind === 'variable' ? 'e.g. tas' : kind === 'diagnostic' ? 'e.g. temperature_maps' : 'e.g. annual_mean'}"></label>`;
  const details = kind === 'dataset' ? `${esgfSearchMarkup()}<label class="field">Project<input id="createProject" placeholder="e.g. CMIP6"></label><label class="field">Experiment <span class="optional">optional</span><input id="createExp" placeholder="e.g. historical"></label><label class="field">Ensemble <span class="optional">optional</span><input id="createEnsemble" placeholder="e.g. r1i1p1f1"></label><label class="field">Grid <span class="optional">optional</span><input id="createGrid" placeholder="e.g. gn"></label><label class="field">MIP table <span class="optional">optional</span><input id="createMip" placeholder="e.g. Amon"></label><label class="field">Used by<select id="createScope"><option value="recipe" ${previous?.kind !== 'diagnostic' && !selectedVariable ? 'selected' : ''}>Whole recipe</option><option value="diagnostic" ${previous?.kind === 'diagnostic' ? 'selected' : ''}>One diagnostic</option><option value="variable" ${selectedVariable ? 'selected' : ''}>One variable</option></select></label><div id="createTarget"><label class="field" id="createDiagnosticField">Diagnostic<select id="createDiagnostic">${diagnosticOptions}</select></label><label class="field" id="createVariableField">Variable<select id="createVariable"></select></label></div><p class="hint">The scope controls which variables use this dataset.</p>`
    : kind === 'variable' ? `<label class="field">Diagnostic<select id="createDiagnostic">${diagnosticOptions}</select></label><label class="field">Climate variable <span class="optional">short_name</span><input id="createShortName" placeholder="e.g. tas (defaults to group name)"></label><label class="field">Preprocessor<select id="createProfile"><option value="default">Default</option>${profiles.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}</option>`).join('')}</select></label><p class="hint">The group name is the YAML key. Set short_name when the group name differs from the climate variable.</p>${diagnostics.length ? '' : '<button id="createPrerequisite" class="button subtle small-button" type="button">Add a diagnostic first →</button>'}`
    : kind === 'diagnostic' ? `<p class="hint">A diagnostic holds variables and scripts. You can add variables after creating it.</p><label class="field">Script name <span class="optional">optional</span><input id="createScriptName" placeholder="e.g. plot"></label><label class="field">Script path <span class="optional">optional</span><input id="createScriptPath" placeholder="e.g. examples/diagnostic.py"></label>`
    : '<p class="hint">Create a named profile, then add documented ESMValCore bricks in the preprocessor builder.</p>';
  $('inspectorContent').innerHTML = `<div class="inspector-title"><span class="inspector-icon">+</span><h3>Add ${label.toLowerCase()}</h3><p>New recipe component</p></div><form id="createNodeForm" class="node-editor create-node-form"><div class="eyebrow">${label.toUpperCase()}</div>${kind === 'dataset' ? `${datasetSourceMarkup()}<fieldset class="dataset-manual">${name}${details}</fieldset><div class="dataset-native" hidden></div>` : name + details}<div class="node-editor-actions"><button id="saveNewNode" class="button primary small-button" type="submit">Add ${label.toLowerCase()}</button><button id="cancelNewNode" class="button ghost small-button" type="button">Cancel</button></div><p id="createStatus" class="hint" role="status"></p></form>`;
  const form = $('createNodeForm');
  if (kind === 'dataset') attachEsgfSearch(form, {dataset: '#createName', project: '#createProject', exp: '#createExp', ensemble: '#createEnsemble', grid: '#createGrid', mip: '#createMip'});
  let nativePicker = null;
  const value = (id) => form.querySelector('#' + id)?.value.trim() || '';
  const updateTargets = () => {
    if (kind !== 'dataset') return;
    if (nativePicker?.active) {
      form.querySelector('#saveNewNode').disabled = !nativePicker.ready;
      form.querySelector('#createStatus').textContent = '';
      return;
    }
    const scope = value('createScope');
    form.querySelector('#createTarget').hidden = scope === 'recipe';
    form.querySelector('#createDiagnosticField').hidden = scope === 'recipe';
    form.querySelector('#createVariableField').hidden = scope !== 'variable';
    const available = variables.filter((item) => item.diagnostic === value('createDiagnostic'));
    const select = form.querySelector('#createVariable');
    const previousValue = select.value || selectedVariable?.name;
    select.innerHTML = available.map((item) => `<option value="${escapeHtml(item.name)}" ${item.name === previousValue ? 'selected' : ''}>${escapeHtml(variableListName(item))}</option>`).join('');
    const blocked = (scope === 'diagnostic' && !diagnostics.length) || (scope === 'variable' && !available.length);
    form.querySelector('#saveNewNode').disabled = blocked;
    form.querySelector('#createStatus').textContent = blocked ? (scope === 'variable' ? 'Add a variable to this diagnostic first.' : 'Add a diagnostic first.') : '';
  };
  form.querySelector('#createScope')?.addEventListener('change', updateTargets);
  form.querySelector('#createDiagnostic')?.addEventListener('change', updateTargets);
  if (kind === 'variable' && !diagnostics.length) {
    form.querySelector('#saveNewNode').disabled = true;
    form.querySelector('#createStatus').textContent = 'Add a diagnostic first.';
    form.querySelector('#createPrerequisite').addEventListener('click', () => mountCreateForm('diagnostic'));
  }
  if (kind === 'dataset') nativePicker = attachNativeInputPicker(form, {target: true, preferredVariable: selectedVariable?.id || '', onChange: updateTargets});
  updateTargets();
  form.querySelector('#cancelNewNode').addEventListener('click', () => { $('inspectorContent').innerHTML = '<div class="empty-state small">Select a component or use + to add one.</div>'; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('#saveNewNode');
    button.disabled = true;
    const payload = {yaml: state.yaml, kind, name: value('createName'), diagnostic: value('createDiagnostic'),
      variable: value('createVariable'), scope: value('createScope') || 'recipe', project: value('createProject'),
      exp: value('createExp'), ensemble: value('createEnsemble'), grid: value('createGrid'), mip: value('createMip'),
      short_name: value('createShortName'), profile: value('createProfile') || 'default',
      script_name: value('createScriptName'), script_path: value('createScriptPath')};
    try {
      let result;
      if (nativePicker?.active) {
        const {entry, settings: runSettings, target} = nativePicker.selection();
        const variable = state.summary.graph.variables.find(item => item.id === target);
        if (!variable) throw new Error('Select a recipe variable for this input.');
        const original = state.yaml;
        result = await post('/native/attach', {settings: runSettings, yaml: original,
          diagnostic: variable.diagnostic, variable: variable.name, manifest: entry.manifest,
          source: entry.source, index: entry.index, facets: entry.facets});
        if (!form.isConnected) return;
        if (state.yaml !== original) throw new Error('The recipe changed. Select the variable again before adding this input.');
        if (dataConnectionKey(runSettings) !== dataConnectionKey(settings())) throw new Error('Data settings changed. Inspect the inputs again.');
        const current = nativePicker.selection();
        if (current.target !== target || current.entry.index !== entry.index || current.entry.manifest !== entry.manifest || current.entry.source !== entry.source) {
          throw new Error('The selected native input changed. Add the current selection again.');
        }
      } else result = await post('/node/create', payload);
      state.selected = nodeSelection(kind, result.summary, result.path);
      applyEdit(result);
      toast(`${label} added to recipe.`);
    } catch (err) { form.querySelector('#createStatus').textContent = err.message; button.disabled = false; }
  });
  form.querySelector('#createName').focus();
}
function mountScriptCreator(item) {
  const existing = new Set(item.scripts.map((script) => script.name));
  let suggested = 'plot'; let number = 2;
  while (existing.has(suggested)) suggested = `plot_${number++}`;
  $('diagnosticScripts').insertAdjacentHTML('afterend', `<form id="scriptCreate" class="inspector-section script-create"><div class="eyebrow">ADD SCRIPT</div><label class="field">Name<input id="scriptName" required value="${suggested}" placeholder="e.g. plot"></label><label class="field">Script path<input id="scriptPath" required placeholder="e.g. examples/diagnostic.py"></label><button class="button subtle small-button" type="submit">Add script</button><p id="scriptCreateStatus" class="hint" role="status"></p></form>`);
  attachScriptPicker($('scriptCreate'), $('scriptPath'));
  $('scriptCreate').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type=submit]'); button.disabled = true;
    try {
      const result = await post('/script/create', {yaml: state.yaml, diagnostic: item.id,
        name: form.querySelector('#scriptName').value.trim(), path: form.querySelector('#scriptPath').value.trim()});
      state.selected = {kind: 'diagnostic', id: item.id};
      applyEdit(result); toast('Script added to diagnostic.');
    } catch (err) { form.querySelector('#scriptCreateStatus').textContent = err.message; button.disabled = false; }
  });
}
function selectItem(kind, id) {
  state.selected = { kind, id };
  $('inspectorContent').scrollTop = 0;
  updateConnections();
  const items = kind === 'script' ? state.summary.model?.scripts || [] : kind === 'profile' ? pipelineProfiles() : state.summary.graph[kind === 'dataset' ? 'datasets' : kind === 'variable' ? 'variables' : 'diagnostics'];
  const item = items.find((x) => x.id === id);
  if (!item) return;
  if (kind === 'script') {
    $('inspectorContent').innerHTML = `<div class="inspector-title"><h3>${escapeHtml(item.name)}</h3><p>${escapeHtml(item.path)}</p></div>`;
    mountNodeEditor(kind, item);
    return;
  }
  if (kind === 'dataset') {
    const linked = activeVariables(kind, id);
    $('inspectorContent').innerHTML = `<div class="inspector-title"><span class="inspector-icon">◫</span><h3>${escapeHtml(item.label)}</h3><p>Dataset group · ${item.definition_count} input definition${item.definition_count === 1 ? '' : 's'}</p></div><div class="inspector-section"><div class="eyebrow">USED BY</div>${linked.map((variable) => `<div class="detail-row"><strong>${StudioVariables.html(variable)}${variableGroup(variable) ? `<small class="variable-group">${escapeHtml(variableGroup(variable))}</small>` : ''}</strong><span>${escapeHtml(variable.diagnostic)}</span></div>`).join('') || '<p class="empty">No direct variable uses this dataset.</p>'}</div><div class="inspector-section"><div class="eyebrow">DEFINED IN</div><p class="hint">${escapeHtml(item.scopes.join(', '))}${item.definition_count > item.scopes.length ? ', and other variable scopes' : ''}</p></div><div class="inspector-section"><div class="eyebrow">EXAMPLE INPUT SETTINGS</div>${Object.entries(item.settings).map(([name, value]) => `<div class="detail-row"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(typeof value === 'object' ? JSON.stringify(value) : value)}</span></div>`).join('')}</div>`;
    $('inspectorContent').querySelector('.inspector-section:last-child').remove();
    mountNodeEditor(kind, item);
    return;
  }
  if (kind === 'variable') {
    $('inspectorContent').innerHTML = `<div class="inspector-title"><span class="inspector-icon">◌</span><h3>${StudioVariables.html(item)}</h3>${StudioVariables.details(item)}<p>${escapeHtml(variableGroup(item) ? `${variableGroup(item)} · Diagnostic ${item.diagnostic}` : `Variable · Diagnostic ${item.diagnostic}`)}</p></div>`;
    mountNodeEditor(kind, item);
    return;
  }
  if (kind === 'diagnostic') {
    const scriptRows = item.scripts.map((script, index) => `<div class="detail-stack diagnostic-script"><strong>${escapeHtml(script.name)}</strong><code>${escapeHtml(script.path || 'No script path')}</code>${script.path ? `<button class="button subtle small-button view-script" type="button" data-script-index="${index}">View source ↗</button>` : ''}</div>`).join('') || '<p class="empty">No scripts</p>';
    const variableRows = item.variables.map((variable) => `<div class="detail-row"><strong>${StudioVariables.html(variable)}${variableGroup(variable) ? `<small class="variable-group">${escapeHtml(variableGroup(variable))}</small>` : ''}</strong><span>${escapeHtml(variable.profile)}</span></div>`).join('') || '<p class="empty">No variables</p>';
    $('inspectorContent').innerHTML = `<div class="inspector-title"><span class="inspector-icon">◇</span><h3>${escapeHtml(item.label)}</h3><p>Diagnostic · ${item.variables.length} variables</p></div>
      <div id="diagnosticScripts" class="inspector-section"><div class="eyebrow">SCRIPTS</div>${scriptRows}</div>
      <div id="diagnosticVariables" class="inspector-section"><div class="eyebrow">VARIABLES</div>${variableRows}</div>
      ${item.ancestors.length ? `<div class="inspector-section"><div class="eyebrow">ANCESTORS</div><p>${escapeHtml(item.ancestors.join(', '))}</p></div>` : ''}
      <p class="hint">Select a variable in the pipeline to assign its preprocessor.</p>`;
    $('inspectorContent').querySelectorAll('.view-script').forEach((button) => {
      button.addEventListener('click', () => StudioDiagnosticEditor.open(item.id, `${item.id}/${item.scripts[Number(button.dataset.scriptIndex)].name}`));
    });
    mountNodeEditor(kind, item);
    $('diagnosticScripts').querySelectorAll('.diagnostic-script').forEach((row, index) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'button danger small-button';
      button.textContent = 'Delete script';
      button.setAttribute('aria-label', `Delete script ${item.scripts[index].name}`);
      button.addEventListener('click', () => deleteRecipeNode('script', {...item.scripts[index], diagnostic: item.id}, null, false, button));
      row.append(button);
    });
    mountScriptCreator(item);
    return;
  }
  $('inspectorContent').innerHTML = `<div class="inspector-title"><span class="inspector-icon">▤</span><h3>${escapeHtml(item.label)}</h3><p>${item.default ? 'Default preprocessing' : `Preprocessor profile · ${item.custom_order ? 'custom' : 'ESMValCore'} order`}</p></div><div class="inspector-section"><div class="eyebrow">VARIABLES USING THIS PROFILE</div>${activeVariables('profile', item.id).map((variable) => `<div class="detail-row"><strong>${StudioVariables.html(variable)}${variableGroup(variable) ? `<small class="variable-group">${escapeHtml(variableGroup(variable))}</small>` : ''}</strong><span>${escapeHtml(variable.diagnostic)}</span></div>`).join('') || '<p class="empty">No variables</p>'}</div>${item.default ? '<p class="hint">Variables without a named profile use ESMValCore defaults.</p>' : `<div class="inspector-section"><div class="eyebrow">STEPS</div><div class="step-list">${item.steps.map((step, index) => `<div class="step"><span class="step-index">${String(index + 1).padStart(2, '0')}</span><span>${escapeHtml(step.name)}</span></div>`).join('') || '<p class="empty">No steps</p>'}</div></div><div class="inspector-section"><button id="openBuilder" class="button primary">Open builder →</button><p class="hint">Search documented ESMValCore bricks and configure their parameters.</p></div>`}`;
  $('openBuilder')?.addEventListener('click', () => { state.builderProfile = item.id; state.builderBrick = ''; setTab('builder'); });
  mountNodeEditor(kind, item);
}
function applyEdit(result) {
  globalThis.StudioUX?.recordEdit(state.yaml);
  state.yaml = result.yaml; state.summary = result.summary; state.dirty = true;
  persistDraft();
  $('yamlEditor').value = result.yaml; $('dirtyMark').hidden = false; renderSummary(); updateYamlFeedback(result.summary);
  $('validationStatus').textContent = result.summary.messages.length ? `${result.summary.messages.length} structure issue${result.summary.messages.length === 1 ? '' : 's'}` : 'YAML structure checked';
  $('validationStatus').classList.toggle('invalid', !!result.summary.messages.length);
}
function renderBuilder() {
  const profiles = state.summary?.graph.profiles || [];
  if (!profiles.some((item) => item.id === state.builderProfile)) state.builderProfile = profiles[0]?.id || '';
  $('builderProfile').innerHTML = profiles.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === state.builderProfile ? 'selected' : ''}>${escapeHtml(item.label)}</option>`).join('') || '<option value="">No profiles yet</option>';
  const profile = profiles.find((item) => item.id === state.builderProfile);
  $('customOrder').checked = !!profile?.custom_order;
  $('customOrder').disabled = !profile;
  $('builderOrderNote').textContent = profile?.custom_order ? 'Steps run in the order shown in YAML.' : 'ESMValCore applies its standard step order.';
  const order = state.catalogue?.order || [];
  const steps = profile ? [...profile.steps] : [];
  if (profile && !profile.custom_order) steps.sort((a, b) => (order.indexOf(a.name) < 0 ? 999 : order.indexOf(a.name)) - (order.indexOf(b.name) < 0 ? 999 : order.indexOf(b.name)));
  $('builderStepCount').textContent = profile ? `${steps.length} configured` : '';
  $('builderSteps').innerHTML = profile ? (steps.map((step, index) => `<div class="builder-step-row"><button class="builder-step ${state.builderBrick === step.name && state.builderEditing ? 'active' : ''} ${step.parameters === false ? 'disabled-step' : ''}" data-step="${escapeHtml(step.name)}"><span class="step-index">${String(index + 1).padStart(2, '0')}</span><strong>${escapeHtml(step.name)}</strong>${step.parameters === false ? '<em>Off</em>' : ''}<span>›</span></button>${profile.custom_order ? `<div class="move-controls"><button data-move="-1" data-step="${escapeHtml(step.name)}" aria-label="Move ${escapeHtml(step.name)} up" ${index === 0 ? 'disabled' : ''}>↑</button><button data-move="1" data-step="${escapeHtml(step.name)}" aria-label="Move ${escapeHtml(step.name)} down" ${index === steps.length - 1 ? 'disabled' : ''}>↓</button></div>` : ''}</div>`).join('') || '<p class="empty">No steps yet. Add a brick below.</p>') : '<p class="empty">Create a profile to begin building.</p>';
  $('builderSteps').querySelectorAll('.builder-step').forEach((button) => button.addEventListener('click', () => { state.builderBrick = button.dataset.step; state.builderEditing = true; renderBuilder(); }));
  $('builderSteps').querySelectorAll('[data-move]').forEach((button) => button.addEventListener('click', async () => {
    try { const result = await post('/profile/move', { yaml: state.yaml, profile: state.builderProfile, step: button.dataset.step, direction: Number(button.dataset.move) }); applyEdit(result); }
    catch (err) { toast(err.message, true); }
  }));
  renderBrickList(); renderBrickDetails();
}
function renderBrickList() {
  const query = $('brickSearch').value.toLowerCase().trim();
  const bricks = state.catalogue?.bricks || [];
  const filtered = bricks.filter((brick) => `${brick.name} ${brick.category} ${brick.summary}`.toLowerCase().includes(query));
  $('brickList').innerHTML = filtered.map((brick) => `<button class="brick-entry ${state.builderBrick === brick.name && !state.builderEditing ? 'active' : ''}" data-brick="${escapeHtml(brick.name)}"><span><strong>${escapeHtml(brick.name)}</strong><small>${escapeHtml(brick.category)}</small></span><span>+</span></button>`).join('') || '<p class="empty">No matching bricks.</p>';
  $('brickList').querySelectorAll('[data-brick]').forEach((button) => button.addEventListener('click', () => {
    state.builderBrick = button.dataset.brick;
    state.builderEditing = !!state.summary?.graph.profiles.find((profile) => profile.id === state.builderProfile)?.steps.find((step) => step.name === state.builderBrick);
    renderBuilder();
  }));
}
function inputValue(value) { return value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value); }
function renderBrickDetails() {
  const brick = state.catalogue?.bricks.find((item) => item.name === state.builderBrick);
  const profile = state.summary?.graph.profiles.find((item) => item.id === state.builderProfile);
  const existing = profile?.steps.find((step) => step.name === state.builderBrick);
  if (!brick) {
    $('brickDetails').innerHTML = state.catalogue ? '<div class="empty-state">Select a brick to see its documentation and parameters.</div>' : '<div class="empty-state">Loading ESMValCore bricks…</div>';
    return;
  }
  const values = state.builderEditing && existing && typeof existing.parameters === 'object' && existing.parameters ? existing.parameters : {};
  const known = new Set(brick.parameters.map((parameter) => parameter.name));
  const extras = Object.fromEntries(Object.entries(values).filter(([name]) => !known.has(name)));
  $('brickDetails').innerHTML = `<div class="brick-detail-head"><span class="brick-category">${escapeHtml(brick.category)}</span><h3>${escapeHtml(brick.name)}</h3><p>${escapeHtml(brick.summary)}</p>${existing?.parameters === false ? '<p class="brick-disabled-note">This step is disabled in the recipe. Add its required parameters to enable it.</p>' : ''}</div><div class="brick-param-list"><div class="builder-subhead">PARAMETERS</div>${brick.parameters.map((parameter) => `<label class="brick-param"><span><strong>${escapeHtml(parameter.name)}</strong>${parameter.required ? '<em>required</em>' : `<em>default ${escapeHtml(inputValue(parameter.default))}</em>`}</span><small>${escapeHtml(parameter.description || parameter.type || 'Optional processing setting.')}</small><textarea data-param="${escapeHtml(parameter.name)}" rows="1" placeholder="${escapeHtml(parameter.required ? 'Enter a value' : inputValue(parameter.default))}">${escapeHtml(inputValue(values[parameter.name]))}</textarea></label>`).join('') || '<p class="empty">This brick has no recipe parameters.</p>'}<label class="brick-param"><span><strong>Additional parameters</strong><em>optional YAML</em></span><small>For advanced options accepted by this brick.</small><textarea id="brickExtras" rows="3" placeholder="key: value">${escapeHtml(Object.keys(extras).length ? JSON.stringify(extras, null, 2) : '')}</textarea></label></div><details class="brick-doc"><summary>Full ESMValCore documentation</summary><pre>${escapeHtml(brick.documentation)}</pre></details><div class="brick-actions"><button id="saveBrick" class="button primary" ${profile ? '' : 'disabled'}>${existing?.parameters === false ? 'Enable step' : existing && state.builderEditing ? 'Update step' : 'Add step'}</button>${existing && state.builderEditing ? `<button id="${existing.parameters === false ? 'removeBrick' : 'disableBrick'}" class="button ghost">${existing.parameters === false ? 'Remove' : 'Disable'}</button>${existing.parameters === false ? '' : '<button id="removeBrick" class="button ghost">Remove</button>'}` : ''}</div>`;
  $('saveBrick').addEventListener('click', saveBrick);
  $('removeBrick')?.addEventListener('click', removeBrick);
  $('disableBrick')?.addEventListener('click', disableBrick);
}
async function saveBrick() {
  if (!state.builderProfile || !state.builderBrick) return toast('Create a profile first.', true);
  const fields = Object.fromEntries([...$('brickDetails').querySelectorAll('[data-param]')].map((element) => [element.dataset.param, element.value]));
  try {
    const result = await post('/profile/edit-fields', { yaml: state.yaml, profile: state.builderProfile, step: state.builderBrick, fields, extra: $('brickExtras').value });
    state.builderEditing = true; applyEdit(result); toast('Preprocessor step saved.');
  } catch (err) { toast(err.message, true); }
}
async function removeBrick() {
  try { const result = await post('/profile/edit', { yaml: state.yaml, profile: state.builderProfile, step: state.builderBrick, remove: true }); state.builderEditing = false; applyEdit(result); toast('Step removed.'); }
  catch (err) { toast(err.message, true); }
}
async function disableBrick() {
  try { const result = await post('/profile/edit', { yaml: state.yaml, profile: state.builderProfile, step: state.builderBrick, parameters: 'false' }); applyEdit(result); toast('Step disabled.'); }
  catch (err) { toast(err.message, true); }
}
async function loadCatalogue() {
  try { state.catalogue = await api('/preprocessors'); renderBuilder(); }
  catch (err) { $('brickDetails').innerHTML = `<p class="empty">${escapeHtml(err.message)}</p>`; }
}
async function loadLibrary() {
  $('recipeGallery').setAttribute('aria-busy', 'true');
  clearGalleryFigures();
  $('recipeCards').innerHTML = libraryLoadingMarkup;
  $('gallerySummary').textContent = '';
  try {
    const result = await api('/recipes'); state.library = result.recipes;
    $('libraryStatus').textContent = result.root ? 'Local ESMValTool collection' : 'Set ESMVAL_GUI_RECIPE_ROOT to show recipes';
    renderRealmFilter();
    renderLibrary();
  } catch (err) {
    $('recipeList').innerHTML = `<p class="empty">${escapeHtml(err.message)}</p>`;
    $('gallerySummary').textContent = 'The recipe library could not be loaded.';
    $('recipeCards').innerHTML = `<div class="gallery-empty"><h2>Unable to load recipes</h2><p>${escapeHtml(err.message)}</p><button id="retryLibrary" class="button subtle" type="button">Try again</button></div>`;
    $('retryLibrary').addEventListener('click', () => {
      $('retryLibrary').disabled = true;
      $('gallerySummary').textContent = 'Loading recipes…';
      loadLibrary();
    });
  } finally { $('recipeGallery').setAttribute('aria-busy', 'false'); }
}
function uniqueLibraryRecipes(items) {
  // Group only identical source files, never recipes with a shared title/figure.
  // Prefer the shortest library path; filtering first still exposes other copies.
  const recipes = new Map();
  for (const item of items) {
    const key = item.content_sha256 ? `content:${item.content_sha256}` : `path:${item.path}`;
    const previous = recipes.get(key);
    if (!previous || item.path.split('/').length < previous.path.split('/').length
        || (item.path.split('/').length === previous.path.split('/').length && item.path.localeCompare(previous.path) < 0)) {
      recipes.set(key, item);
    }
  }
  return [...recipes.values()];
}
function renderRealmFilter() {
  const counts = new Map(); let unspecified = 0;
  const recipes = uniqueLibraryRecipes(state.library || []);
  for (const item of recipes) {
    if (!item.realms?.length) unspecified++;
    for (const realm of item.realms || []) counts.set(realm, (counts.get(realm) || 0) + 1);
  }
  const options = [...counts].sort(([a], [b]) => realmLabel(a).localeCompare(realmLabel(b)));
  $('realmFilter').innerHTML = `<option value="">All realms (${recipes.length})</option>${options.map(([realm, count]) => `<option value="${escapeHtml(realm)}">${escapeHtml(realmLabel(realm))} (${count})</option>`).join('')}<option value="__unspecified__">Realm unspecified (${unspecified})</option>`;
}
function libraryFacetOptions(facet) {
  const counts = new Map();
  const recipes = uniqueLibraryRecipes(state.library || []);
  for (const item of recipes) {
    for (const value of new Set(item[facet] || [])) counts.set(value, (counts.get(value) || 0) + 1);
  }
  const options = [...counts].map(([value, count]) => ({value, count}));
  if (facet === 'projects') {
    const count = recipes.filter((item) => (item.projects || []).some((project) => observationProjects.has(project.toLowerCase()))).length;
    if (count) options.push({value: '__observations__', label: 'All observations', count});
  }
  return options;
}
function renderLibraryFacetOptions(facet) {
  const singular = {projects: 'project', datasets: 'dataset', variables: 'variable'}[facet];
  const query = $(`${singular}FilterSearch`).value.toLowerCase().trim();
  const container = $(`${singular}FilterOptions`);
  const selected = libraryFilters[facet];
  const options = libraryFacetOptions(facet).filter((item) => (facet === 'variables' ? StudioVariables.search(item.value) : (item.label || item.value).toLowerCase()).includes(query));
  let groups;
  if (facet === 'projects') {
    const isObservation = (item) => item.value === '__observations__' || observationProjects.has(item.value.toLowerCase());
    groups = [
      ['CMIP', options.filter((item) => /^CMIP\d+$/i.test(item.value)).sort((a, b) => a.value.localeCompare(b.value, undefined, {numeric: true}))],
      ['Observations / reanalysis', options.filter(isObservation).sort((a, b) => a.value === '__observations__' ? -1 : b.value === '__observations__' ? 1 : a.value.localeCompare(b.value))],
      ['Other projects', options.filter((item) => !/^CMIP\d+$/i.test(item.value) && !isObservation(item)).sort((a, b) => a.value.localeCompare(b.value))],
    ];
  } else {
    options.sort((a, b) => Number(selected.has(b.value)) - Number(selected.has(a.value)) || b.count - a.count || a.value.localeCompare(b.value));
    const limit = query ? 30 : 12;
    groups = [['', options.slice(0, limit)]];
    if (options.length > limit) groups.push(['hint', [{value: '', label: query ? 'Refine your search for more results.' : `Search to see ${options.length - limit} more.`}]]);
  }
  container.innerHTML = groups.map(([heading, items]) => !items.length ? '' : heading === 'hint'
    ? `<p class="facet-option-hint">${escapeHtml(items[0].label)}</p>`
    : `${heading ? `<div class="facet-group-name">${escapeHtml(heading)}</div>` : ''}${items.map((item) => `<label class="facet-option ${item.value === '__observations__' ? 'facet-option-wide' : ''}"><input type="checkbox" data-value="${escapeHtml(item.value)}" ${selected.has(item.value) ? 'checked' : ''}><span>${facet === 'variables' ? StudioVariables.html(item.value) : escapeHtml(item.label || item.value)}</span><small>${item.count}</small></label>`).join('')}`).join('') || '<p class="facet-option-hint">No matching options.</p>';
  container.querySelectorAll('input[type="checkbox"]').forEach((input) => input.addEventListener('change', () => {
    if (input.checked) selected.add(input.dataset.value); else selected.delete(input.dataset.value);
    renderLibrary();
  }));
}
function matchesLibraryFilter(item, facet) {
  const selected = libraryFilters[facet];
  if (!selected.size) return true;
  return [...selected].some((value) => value === '__observations__'
    ? (item.projects || []).some((project) => observationProjects.has(project.toLowerCase()))
    : (item[facet] || []).some((candidate) => candidate.toLowerCase() === value.toLowerCase()));
}
function renderActiveLibraryFilters() {
  const chips = [];
  const realm = $('realmFilter').value;
  if (realm) chips.push({facet: 'realm', value: realm, label: realm === '__unspecified__' ? 'Realm unspecified' : realmLabel(realm)});
  for (const facet of Object.keys(libraryFilters)) {
    for (const value of libraryFilters[facet]) chips.push({facet, value, label: value === '__observations__' ? 'All observations' : value});
  }
  $('filterActiveCount').textContent = chips.length ? String(chips.length) : '';
  $('activeLibraryFilters').hidden = !chips.length;
  $('activeLibraryFilters').innerHTML = chips.map((chip) => `<button type="button" class="filter-chip" data-facet="${chip.facet}" data-value="${escapeHtml(chip.value)}" aria-label="Remove ${escapeHtml(chip.facet === 'variables' ? StudioVariables.text(chip.value) : chip.label)} filter" ${chip.facet === 'variables' ? `data-variable-description="${escapeHtml(StudioVariables.description(chip.value))}"` : ''}>${escapeHtml(chip.label)} <span aria-hidden="true">×</span></button>`).join('');
  $('activeLibraryFilters').querySelectorAll('button').forEach((button) => button.addEventListener('click', () => {
    if (button.dataset.facet === 'realm') $('realmFilter').value = '';
    else libraryFilters[button.dataset.facet].delete(button.dataset.value);
    renderLibrary();
  }));
  $('clearLibraryFilters').hidden = !(chips.length || $('recipeSearch').value.trim());
}
function renderLibrary() {
  if (!state.library) return;
  const terms = $('recipeSearch').value.toLowerCase().match(/\S+/g) || [];
  const realm = $('realmFilter').value;
  const matching = uniqueLibraryRecipes(state.library.filter(item => {
    if (realm && (realm === '__unspecified__' ? item.realms?.length : !item.realms?.includes(realm))) return false;
    if (!Object.keys(libraryFilters).every(facet => matchesLibraryFilter(item, facet))) return false;
    if (!terms.length) return true;
    const variables = (item.variables || []).map(value => StudioVariables.search(value));
    const searchable = [item.title, item.path, ...variables].join(' ').toLowerCase();
    return terms.every(term => searchable.includes(term));
  }));
  matching.sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
  $('recipeCount').textContent = matching.length;
  $('recipeList').innerHTML = matching.map(item => `<button class="recipe-entry ${state.name === item.path ? 'active' : ''}" data-path="${escapeHtml(item.path)}">
    <span class="recipe-entry-name">${escapeHtml(item.title)}</span>
    <span class="recipe-entry-group" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</span>
    <span class="recipe-entry-realm">${escapeHtml(item.realms?.length ? item.realms.map(realmLabel).join(' · ') : 'Realm unspecified')}</span>
  </button>`).join('') || '<p class="empty">No recipes match these filters.</p>';
  $('recipeList').querySelectorAll('.recipe-entry').forEach((button) => button.addEventListener('click', () => openLibraryRecipe(button.dataset.path)));
  for (const facet of Object.keys(libraryFilters)) renderLibraryFacetOptions(facet);
  renderActiveLibraryFilters();
  if (state.view === 'gallery') renderRecipeGallery(matching);
}

function clearGalleryFigures(owner = state) {
  owner.galleryObserver?.disconnect();
  owner.galleryController?.abort();
  for (const url of owner.galleryUrls || []) URL.revokeObjectURL(url);
  owner.galleryUrls = new Set();
}
function recipeCardMarkup(item, options = {}) {
  const name = item.name || item.path.split('/').pop();
  const title = item.title || name.replace(/^recipe_/, '').replace(/\.ya?ml$/, '').replaceAll('_', ' ');
  const figure = item.figure;
  const shared = options.sharedItem !== undefined;
  const action = shared ? `data-shared-item="${escapeHtml(options.sharedItem)}"` : `data-path="${escapeHtml(item.path)}"`;
  return `<button class="recipe-card" type="button" ${action} ${options.disabled ? 'disabled' : ''} aria-label="${shared ? 'Open results' : 'Open recipe'}: ${escapeHtml(title)} (${escapeHtml(item.path)})">
    <span class="recipe-card-figure"><span class="recipe-card-placeholder"><span aria-hidden="true">▧</span><span>${figure ? 'Loading figure…' : shared ? 'No shared output figure' : 'No example figure'}</span></span>${figure ? `<img data-figure="${escapeHtml(figure.url || '')}" data-figure-result="${escapeHtml(figure.resultKey || '')}" data-figure-job="${escapeHtml(figure.jobId || '')}" data-figure-block="${escapeHtml(figure.blockId || '')}" data-figure-path="${escapeHtml(figure.recipePath || '')}" alt="${escapeHtml(figure.caption || `Example output for ${title}`)}" decoding="async" hidden><span class="example-label">${escapeHtml(figure.resultKey ? 'Shared run output' : figure.jobId ? 'Run output' : figure.blockId ? 'Latest run output' : 'Documentation example')}</span>` : ''}</span>
    <span class="recipe-card-body"><span class="recipe-card-title">${escapeHtml(title)}</span><span class="recipe-card-meta">${escapeHtml(item.realms?.map(realmLabel).join(' · ') || 'ESMValTool recipe')}</span><span class="recipe-card-purpose">${escapeHtml(item.description?.trim() || `Analysis: ${title}`)}</span>${item.variables?.length ? `<span class="recipe-card-variables" data-variable-description="${escapeHtml(item.variables.map(value => StudioVariables.description(value)).join('\n'))}">${item.variables.slice(0, 6).map(value => StudioVariables.html(value, true)).join(' · ')}${item.variables.length > 6 ? ` +${item.variables.length - 6}` : ''}</span>` : ''}<span class="recipe-card-footer"><span title="${escapeHtml(item.path)}">${escapeHtml(name)}</span><span aria-hidden="true">↗</span></span></span>
  </button>`;
}
function renderRecipeGallery(items) {
  items = globalThis.StudioUX?.filterGallery(items) || items;
  clearGalleryFigures();
  const total = uniqueLibraryRecipes(state.library).length;
  $('gallerySummary').textContent = `${items.length} ${items.length === 1 ? 'recipe' : 'recipes'}${items.length !== total ? ` of ${total}` : ''} · Select a card to open its recipe`;
  $('resumeRecipe').hidden = !state.yaml;
  const sorted = state.recipeCollection === 'recent' ? items : [...items].sort((a, b) => Number(Boolean(b.figure)) - Number(Boolean(a.figure)) || (a.title || a.name).localeCompare(b.title || b.name));
  $('recipeCards').innerHTML = sorted.map(recipeCardMarkup).join('') || `<div class="gallery-empty"><h2>${total ? 'No matching recipes' : 'Your recipe library is empty'}</h2><p>${total ? 'Try another search or clear the filters to explore the collection.' : 'Open a YAML file or create a new recipe to get started. Set ESMVAL_GUI_RECIPE_ROOT on the server to browse a local ESMValTool collection.'}</p></div>`;
  $('recipeCards').querySelectorAll('[data-path]').forEach((button) => button.addEventListener('click', async () => {
    if (await openLibraryRecipe(button.dataset.path)) $('recipeTitle').focus();
  }));
  globalThis.StudioUX?.decorateGallery(items);
  observeGalleryFigures($('recipeCards'), $('recipeGallery'));
}
function observeGalleryFigures(container, root, owner = state) {
  // Fetch only nearby figures, with the same authentication as the recipe API.
  clearGalleryFigures(owner);
  const controller = new AbortController();
  owner.galleryController = controller;
  const queue = [];
  let active = 0;
  const pump = () => {
    while (active < 4 && queue.length && !controller.signal.aborted) {
      const image = queue.shift();
      active++;
      loadGalleryFigure(image, controller.signal, owner).finally(() => { active--; pump(); });
    }
  };
  owner.galleryObserver = new IntersectionObserver((entries, observer) => {
    for (const entry of entries) if (entry.isIntersecting) {
      observer.unobserve(entry.target);
      queue.push(entry.target.querySelector('img'));
    }
    pump();
  }, {root, rootMargin: '250px'});
  container.querySelectorAll('img[data-figure]').forEach((image) => owner.galleryObserver.observe(image.parentElement));
}
async function galleryFigureSource(image, signal) {
  const fallback = image.dataset.figure;
  const resultKey = image.dataset.figureResult;
  if (resultKey) {
    if (!/^shared:[a-f0-9]{16}:[a-f0-9]{16}:\d+$/.test(resultKey)) throw Error('Invalid shared recipe');
    const base = resultApiBase(resultKey);
    const outputs = await api(`${base}/outputs`, {signal});
    const previewable = outputs.files.filter(file => file.size <= 25 * 1024 * 1024);
    const figure = previewable.find(file => file.kind === 'image') || previewable.find(file => file.kind === 'pdf');
    if (!figure) throw Error('No output figure yet');
    return {path: `/api${base}/output?${new URLSearchParams({path: figure.path})}`, label: 'Shared run output', caption: figure.path};
  }
  let jobId = image.dataset.figureJob;
  const blockId = image.dataset.figureBlock;
  try {
    if (blockId) {
      if (!/^[a-f0-9]{12}$/.test(blockId)) throw Error('Invalid evaluation');
      const history = await api(`/evaluation-blocks/${blockId}/recipe-history?${new URLSearchParams({recipe_path: image.dataset.figurePath})}`, {signal});
      jobId = history.runs.find(run => run.job)?.job.id;
    }
    if (jobId) {
      if (!/^[a-f0-9]{12}$/.test(jobId)) throw Error('Invalid job');
      const outputs = await api(`/jobs/${jobId}/outputs`, {signal});
      const previewable = outputs.files.filter(file => file.size <= 25 * 1024 * 1024);
      const figure = previewable.find(file => file.kind === 'image') || previewable.find(file => file.kind === 'pdf');
      if (figure) return {path: `/api/jobs/${jobId}/output?${new URLSearchParams({path: figure.path})}`,
        label: blockId ? 'Latest run output' : 'Run output', caption: figure.path};
    }
  } catch (error) {
    if (signal.aborted || !fallback) throw error;
  }
  if (fallback?.startsWith('/api/docs-figure/')) return {path: fallback, label: 'Documentation example', caption: image.alt};
  throw Error('No output figure yet');
}
async function loadGalleryFigure(image, signal, owner = state) {
  const placeholder = image.previousElementSibling;
  let url;
  try {
    const {path, label, caption} = await galleryFigureSource(image, signal);
    const response = await fetch(appUrl(path), {headers: requestHeaders(), signal});
    if (response.status === 401) { showAuth('The token is no longer valid. Enter the token from the server terminal.'); }
    if (!response.ok) throw new Error('Figure unavailable');
    const blob = await response.blob();
    if (signal.aborted) return;
    url = URL.createObjectURL(blob);
    owner.galleryUrls.add(url);
    image.src = url;
    await image.decode();
    if (signal.aborted || !image.isConnected) return;
    image.alt = caption;
    image.nextElementSibling.textContent = label;
    image.hidden = false;
    placeholder.hidden = true;
  } catch (error) {
    if (url) { URL.revokeObjectURL(url); owner.galleryUrls.delete(url); }
    if (!signal.aborted && image.isConnected) {
      placeholder.lastElementChild.textContent = error.message === 'No output figure yet' ? error.message : 'Figure unavailable';
      image.nextElementSibling.hidden = true;
    }
  }
}
async function openLibraryRecipe(path, background = false) {
  const tab = 'about';
  if (state.libraryPath === path && state.yaml && !state.evaluationRecipe) { setTab(tab, 'editor'); return true; }
  if (!canReplaceRecipe()) return;
  const current = state.yaml;
  const request = (state.libraryRequest = (state.libraryRequest || 0) + 1);
  state.openingRequest = request;
  $('recipeLoading').hidden = false;
  $('recipeWorkspace').setAttribute('aria-busy', 'true');
  try {
    const result = await api('/recipes/' + path.split('/').map(encodeURIComponent).join('/'));
    if (background && state.view && state.view !== 'editor') return;
    if (request !== state.libraryRequest || (state.yaml !== current && !canReplaceRecipe())) return;
    setRecipe(result.yaml, path, false, result.library_info, false, path, {}, tab); renderLibrary(); return true;
  }
  catch (err) { toast(err.message, true); }
  finally {
    if (state.openingRequest === request) {
      state.openingRequest = null;
      $('recipeLoading').hidden = true;
      $('recipeWorkspace').removeAttribute('aria-busy');
    }
  }
}
function settings() {
  const ids = ['host','username','project','queue','walltime','ncpus','memory_gb','jobfs_gb','storage','work_dir','esmvaltool_command','setup_command','analysis3_module','config_dir','config_file','moppy_source'];
  const value = Object.fromEntries(ids.map((id) => [id, $(id).value.trim()]));
  ['ncpus','memory_gb','jobfs_gb'].forEach((id) => value[id] = Number(value[id]));
  // Recipe estimates are per-run values, not the user's global fallback defaults.
  const block = state.runBatch?.evaluationBlock;
  localStorage.setItem(settingsKey, JSON.stringify({...value, ...(state.resourceBase || {}),
    ...(block ? {work_dir: state.runBatch.originalWorkDir} : {})}));
  renderStudioSettings();
  return block ? {...value, work_dir: block.output_dir, output_visibility: block.visibility, output_group: block.shared_group} : value;
}
const resourceFields = ['ncpus', 'memory_gb', 'jobfs_gb', 'walltime', 'storage'];
let resourceRequest = 0;
function resourceProfile(path) {
  // Only library identity is trusted. A local file with the same basename can
  // contain an entirely different workload.
  return path ? state.resourceCatalogue?.profiles?.[path] : null;
}
function resourceDescription(profile) {
  if (!profile) return 'No matching run history. Review the fallback resources before submitting.';
  const used = profile.used;
  return `${profile.status === 'success' ? 'Completed run' : 'Unsuccessful run'} · ${profile.date || 'date unknown'} · measured ${used.memory_gb ?? '?'} GB memory, ${used.walltime_seconds ?? '?'} seconds, ${used.jobfs_gb ?? '?'} GB jobfs. ${profile.warnings.join(' ')} CPU count retains the historical allocation; it is not an optimized minimum. Historical max_parallel_tasks: ${profile.max_parallel_tasks ?? 'unknown'}.`;
}
function batchItemSettings(item, base = settings()) {
  let value = {...base, ...(item.savedSettings || {})};
  if (item.savedSettings) {
    for (const key of state.resourceEdited || []) value[key] = base[key];
    value.work_dir = base.work_dir;
    value.project = base.project;
  }
  if (!item.savedSettings && $('useResourceHistory').checked) {
    const profile = resourceProfile(item.path);
    if (profile) {
      value = {...value, ...profile.suggested};
      if (!state.resourceEdited?.has('storage')) value.suggested_storage = profile.storage.join('+');
      for (const key of state.resourceEdited || []) value[key] = base[key];
    }
  }
  return value;
}
function resourceSummary(value) {
  return `${value.ncpus} CPUs · ${value.memory_gb} GB memory · ${value.jobfs_gb} GB jobfs · ${value.walltime} · storage: ${value.storage || 'not yet detected'}`;
}
async function prepareResourceDefaults() {
  const request = ++resourceRequest;
  if (state.resourceBase) for (const key of resourceFields) $(key).value = state.resourceBase[key];
  const base = settings();
  state.resourceBase = Object.fromEntries(resourceFields.map(key => [key, base[key]]));
  state.resourceEdited = new Set();
  $('useResourceHistory').checked = true;
  $('resourceHistoryStatus').textContent = 'Loading recipe run history…';
  $('resourceHistoryDetails').replaceChildren();
  state.resourcesLoading = true;
  $('submitButton').disabled = true;
  try {
    if (!state.resourceCatalogue) state.resourceCatalogue = await api('/remote/resource-profiles');
    if (request !== resourceRequest) return;
    applyResourceDefaults();
    // Discover account paths automatically, after applying recipe estimates.
    // A provisioned account profile skips this extra round trip entirely.
    if (!$('project').value.trim() || !$('work_dir').value.trim()
        || (!$('config_dir').value.trim() && !$('config_file').value.trim())) await probeRemote(true);
  } catch (error) {
    if (request === resourceRequest) $('resourceHistoryStatus').textContent = `Run history unavailable: ${error.message}. Review resources manually.`;
  } finally {
    if (request === resourceRequest) { state.resourcesLoading = false; $('submitButton').disabled = false; }
  }
}
function applyResourceDefaults() {
  const enabled = $('useResourceHistory').checked;
  const historyPath = state.libraryPath || state.demoResourcePath;
  const items = state.runBatch?.items || [{path: historyPath}];
  const matched = items.filter(item => resourceProfile(item.path));
  if (!state.runBatch) {
    const profile = enabled ? resourceProfile(historyPath) : null;
    const value = {...state.resourceBase, ...(profile?.suggested || {})};
    for (const key of resourceFields) if (!state.resourceEdited.has(key)) $(key).value = value[key];
  }
  $('resourceHistoryStatus').textContent = enabled
    ? `${matched.length} of ${items.length} recipes have run history. ${state.runBatch ? 'Each job uses its own estimate; editing a resource below overrides that field for every job.' : 'Estimates are editable below.'} Review after changing datasets, years, parallelism or software. Preflight adds storage from your Gadi data configuration.`
    : 'Using the resource fields below for every job. Preflight adds storage from your Gadi data configuration.';
  if (!state.runBatch) $('resourceHistoryStatus').textContent += ' ' + resourceDescription(resourceProfile(historyPath));
  if (state.demoResourcePath) $('resourceHistoryStatus').textContent += ' This short demo uses the estimates from its parent Python example.';
  $('resourceHistoryDetails').replaceChildren();
  const policy = document.createElement('p');
  policy.textContent = `${state.resourceCatalogue?.source || ''}. ${state.resourceCatalogue?.policy || ''} Log storage paths are incomplete and may include attempted inputs.`;
  $('resourceHistoryDetails').append(policy);
  for (const item of items) {
    const p = document.createElement('p');
    p.textContent = `${item.path || 'Custom recipe'}: ${resourceDescription(resourceProfile(item.path))}`;
    $('resourceHistoryDetails').append(p);
  }
  clearRunReview();
  if (state.runBatch) renderBatch();
}
$('useResourceHistory').addEventListener('change', () => {
  state.resourceEdited = new Set();
  applyResourceDefaults();
});
function renderStudioSettings() {
  const project = $('project').value.trim();
  $('studioProjectLabel').textContent = project ? `Project: ${project}` : '';
}
function openStudioSettings() {
  if (state.batchBusy) return;
  state.settingsReturnFocus = document.activeElement;
  $('defaultComputeProject').value = $('project').value.trim();
  for (const [id, key] of Object.entries(dataSettingsFields)) $(id).value = $(key).value;
  $('settingsError').hidden = true;
  document.querySelector('.shell').inert = true;
  $('runModal').inert = true;
  $('newRecipeModal').inert = $('remoteRecipeModal').inert = true;
  $('settingsModal').hidden = false;
  $('defaultComputeProject').focus();
}
function closeStudioSettings() {
  $('settingsModal').hidden = true;
  document.querySelector('.shell').inert = !$('authGate').hidden;
  $('runModal').inert = false;
  $('newRecipeModal').inert = $('remoteRecipeModal').inert = false;
  state.settingsReturnFocus?.focus();
}
$('studioSettingsButton').addEventListener('click', openStudioSettings);
$('runSettingsButton').addEventListener('click', openStudioSettings);
for (const id of ['closeSettings', 'cancelSettings']) $(id).addEventListener('click', closeStudioSettings);
$('settingsModal').addEventListener('click', (event) => { if (event.target === $('settingsModal')) closeStudioSettings(); });
$('settingsModal').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.stopPropagation(); closeStudioSettings(); }
  if (event.key === 'Tab') {
    const fields = [...$('settingsModal').querySelectorAll('button,input,select,summary')];
    const first = fields[0], last = fields.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
$('studioSettingsForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.batchBusy) return;
  const previous = Object.fromEntries(['project', 'config_file', ...Object.values(dataSettingsFields)].map(key => [key, $(key).value]));
  $('project').value = $('defaultComputeProject').value.trim();
  for (const [id, key] of Object.entries(dataSettingsFields)) {
    const value = $(id).value.trim();
    if (key === 'analysis3_module' && value) addRuntimeOption($(key), value);
    $(key).value = value;
  }
  if ($('config_dir').value) $('config_file').value = '';
  try {
    syncRuntimeFields(); settings();
    await post('/remote/defaults', JSON.parse(localStorage.getItem(settingsKey)));
  }
  catch (error) {
    for (const [key, value] of Object.entries(previous)) $(key).value = value;
    syncRuntimeFields(); settings();
    $('settingsError').textContent = `Could not save settings: ${error.message}`;
    $('settingsError').hidden = false;
    return;
  }
  clearRunReview();
  if (state.runBatch) renderBatch();
  closeStudioSettings();
  refreshNativeInputSettings();
  toast('Studio settings saved.');
});
$('project').addEventListener('change', async () => {
  settings();
  try { await post('/remote/defaults', JSON.parse(localStorage.getItem(settingsKey))); }
  catch (error) { toast(`Could not save account defaults: ${error.message}`, true); }
});

let monitorVersion = 0;
let monitorBusy = false;
const monitorPageSize = 25;
const monitorSelection = new Set();
function monitorConnection() { return {}; }
function showMonitorAccess(message, checking = false) {
  $('monitorAccessPanel').hidden = !state.areSession || state.view === 'shared';
  $('monitorAccessStatus').textContent = message;
  $('retryMonitorAccess').disabled = checking;
}
function setRunAccess(allowed) {
  state.runAccess = allowed;
  if (typeof renderEvaluationAccess === 'function') renderEvaluationAccess();
  for (const view of [...runTabs, 'monitor']) {
    document.querySelector(`[data-view="${view}"]`).hidden = !allowed;
  }
  for (const tab of runTabs) document.querySelector(`[data-tab="${tab}"]`).hidden = !allowed;
  if (!allowed) {
    state.jobsRequest = (state.jobsRequest || 0) + 1;
    state.jobs = []; state.jobsTotal = 0; state.jobsOffset = 0;
    clearSelectedJob(); renderJobs();
    if (runTabs.includes(state.editorTab)) state.editorTab = 'pipeline';
    if ([...runTabs, 'monitor', 'recipe-results'].includes(state.view)) setView(state.yaml ? 'editor' : 'gallery');
    else if (state.view === 'editor') setView('editor');
    recordNavigation(true);
  }
}
function resetMonitorAccess() {
  monitorVersion++;
  state.monitorUser = null; state.monitorRecipes = [];
  monitorSelection.clear(); state.analysis3Loaded = false;
  setRunAccess(false);
  $('monitorRows').replaceChildren();
  showMonitorAccess('Runs and Recipe monitor require an authorized ARE account.');
  if (state.view === 'monitor') setView('editor');
}
async function checkMonitorAccess() {
  resetMonitorAccess();
  if (!state.areSession) return;
  const version = monitorVersion;
  showMonitorAccess('Checking ARE account for Runs and Recipe monitor…', true);
  try {
    const access = await post('/recipe-monitor/access', monitorConnection());
    if (version !== monitorVersion) return;
    state.monitorUser = access.user;
    setRunAccess(true);
    $('monitorAccessPanel').hidden = true;
  } catch (error) {
    if (version !== monitorVersion) return;
    showMonitorAccess(error.status === 404
      ? 'Recipe monitor is unavailable in the running server. Restart Studio with the updated installation, then reload this page.'
      : `Recipe monitor is unavailable: ${error.message}`);
  }
}
$('monitorAccessPanel').addEventListener('submit', (event) => {
  event.preventDefault();
  checkMonitorAccess();
});
function monitorStatus(recipe) {
  const job = recipe.last_run;
  if (!job) return 'never';
  if (job.state === 'finished') return job.exit_status === 0 ? 'succeeded' : job.exit_status == null ? 'unknown' : 'failed';
  return job.state || 'unknown';
}
function monitorMatches() {
  const query = $('monitorSearch').value.toLowerCase().trim();
  const filter = $('monitorStatusFilter').value;
  return (state.monitorRecipes || []).filter((recipe) => {
    const status = monitorStatus(recipe);
    return `${recipe.path} ${(recipe.realms || []).map(realmLabel).join(' ')}`.toLowerCase().includes(query)
      && (!filter || status === filter || (filter === 'active' && ['queued','running','held','waiting','exiting','suspended','moving'].includes(status)));
  });
}
function monitorVisible() {
  const matches = monitorMatches();
  const pages = Math.max(1, Math.ceil(matches.length / monitorPageSize));
  state.monitorPage = Math.min(state.monitorPage || 0, pages - 1);
  return {matches, pages, rows: matches.slice(state.monitorPage * monitorPageSize, (state.monitorPage + 1) * monitorPageSize)};
}
function monitorDate(value) { return value ? new Date(value).toLocaleString() : '—'; }
function renderMonitor() {
  const {matches, pages, rows} = monitorVisible();
  $('monitorPage').textContent = `${matches.length} recipes · Page ${(state.monitorPage || 0) + 1} of ${pages}`;
  $('monitorPrevious').disabled = monitorBusy || !state.monitorPage;
  $('monitorNext').disabled = monitorBusy || state.monitorPage + 1 >= pages;
  renderMonitorSelection(rows);
  $('monitorRows').innerHTML = rows.map((recipe) => {
    const job = recipe.last_run;
    const status = monitorStatus(recipe);
    const used = job?.resources_used || {};
    const requested = job?.requested_resources || {};
    const resource = (value, request) => `${escapeHtml(value ?? '—')}<small>${escapeHtml(request)}</small>`;
    return `<tr><td><input type="checkbox" data-monitor-select="${escapeHtml(recipe.path)}" aria-label="Select ${escapeHtml(recipe.path)}" ${monitorSelection.has(recipe.path) ? 'checked' : ''}></td><td><strong>${escapeHtml(recipe.name.replace(/^recipe_/, '').replace(/\.ya?ml$/, '').replaceAll('_', ' '))}</strong><small>${escapeHtml(recipe.path)}</small><small>${escapeHtml((recipe.realms || []).map(realmLabel).join(' · '))}</small></td>
      <td>${escapeHtml(monitorDate(job?.submitted_at))}<small>${escapeHtml(job ? `${job.job_id} · ${job.project} / ${job.queue}${job.analysis3_module ? ` · ${job.analysis3_module}` : ''}` : '')}</small></td>
      <td><span class="monitor-state ${escapeHtml(status)}">${escapeHtml(status === 'never' ? 'Not run' : status[0].toUpperCase() + status.slice(1))}</span><small>${escapeHtml(job ? `Checked: ${monitorDate(job.checked_at)}` : 'No linked Studio run')}</small>${job?.detail ? `<small>${escapeHtml(job.detail)}</small>` : ''}</td>
      <td>${resource(used.cput, requested.ncpus ? `${requested.ncpus} CPUs requested` : 'CPUs: —')}</td>
      <td>${resource(used.mem, `Requested: ${requested.mem || '—'}`)}</td>
      <td>${resource(used.walltime, `Limit: ${requested.walltime || '—'}`)}</td>
      <td>${resource(used.jobfs, `Requested: ${requested.jobfs || '—'}`)}<small>${job?.usage_checked_at ? `Usage: ${escapeHtml(monitorDate(job.usage_checked_at))}` : ''}</small></td>
      <td><div class="monitor-actions"><button class="button subtle small-button" data-monitor-run="${escapeHtml(recipe.path)}">Run…</button>${job ? `<button class="button ghost small-button" data-monitor-job="${escapeHtml(job.id)}">Details</button>` : ''}</div></td></tr>`;
  }).join('') || '<tr><td colspan="9">No recipes match these filters.</td></tr>';
}
async function loadMonitor() {
  if (!state.monitorUser || monitorBusy) return;
  if (!state.analysis3Loaded) loadAnalysis3Versions();
  monitorBusy = true;
  const version = monitorVersion;
  $('refreshMonitor').disabled = true;
  $('monitorSummary').textContent = 'Loading recipe runs…';
  try {
    const data = await post('/recipe-monitor', monitorConnection());
    if (version !== monitorVersion) return;
    state.monitorRecipes = data.recipes;
    const available = new Set(data.recipes.map((recipe) => recipe.path));
    for (const path of monitorSelection) if (!available.has(path)) monitorSelection.delete(path);
    $('monitorNote').textContent = `${data.unlinked_runs} older or imported runs have no library link; view them in Runs. Edited library recipes keep their source link. Usage values are the last PBS samples collected by Studio.`;
    renderMonitor();
    const pending = monitorVisible().rows.filter((recipe) => recipe.last_run);
    let failures = 0;
    $('monitorSummary').textContent = `${data.user} · Updating ${pending.length} visible runs from Gadi…`;
    await Promise.all(Array.from({length: Math.min(4, pending.length)}, async () => {
      while (pending.length && version === monitorVersion) {
        const recipe = pending.shift();
        try {
          const latest = await api('/jobs/' + recipe.last_run.id);
          if (version !== monitorVersion) return;
          recipe.last_run = latest;
          if (latest.stale) failures++;
        } catch (error) { failures++; recipe.last_run.detail = error.message; }
        if (version === monitorVersion) renderMonitor();
      }
    }));
    if (version === monitorVersion) $('monitorSummary').textContent = data.library_available
      ? `${data.user} · ${data.recipes.length} library recipes · Visible runs checked at ${new Date().toLocaleTimeString()}${failures ? ` · ${failures} checks unavailable; see row details` : ''}`
      : 'No recipe library configured on this Studio server.';
  } catch (error) {
    if (version === monitorVersion) {
      resetMonitorAccess();
      showMonitorAccess(`Recipe monitor is unavailable: ${error.message}`);
      toast(error.message, true);
    }
  } finally {
    monitorBusy = false; $('refreshMonitor').disabled = false;
    if (version === monitorVersion) renderMonitor();
  }
}
$('refreshMonitor').addEventListener('click', loadMonitor);
for (const id of ['monitorSearch', 'monitorStatusFilter']) $(id).addEventListener('input', () => { state.monitorPage = 0; renderMonitor(); });
for (const [id, direction] of [['monitorPrevious', -1], ['monitorNext', 1]]) $(id).addEventListener('click', () => { state.monitorPage += direction; renderMonitor(); loadMonitor(); });
$('monitorRows').addEventListener('click', async (event) => {
  const run = event.target.closest('[data-monitor-run]');
  if (run) openMonitorBatch([run.dataset.monitorRun]);
  const details = event.target.closest('[data-monitor-job]');
  if (details) { setView('logs'); selectJob(details.dataset.monitorJob); }
});
function addRuntimeOption(select, value) {
  if (![...select.options].some((option) => option.value === value)) select.add(new Option(value, value));
}
async function loadAnalysis3Versions() {
  if (state.analysis3Loading || !state.monitorUser) return;
  state.analysis3Loading = true;
  const version = monitorVersion;
  $('refreshAnalysis3').disabled = true;
  $('analysis3Status').textContent = 'Reading available analysis3 modules from Gadi…';
  try {
    const result = await post('/recipe-monitor/analysis3', monitorConnection());
    if (version !== monitorVersion) return;
    for (const id of ['monitorAnalysis3', 'analysis3_module']) {
      const select = $(id); const previous = select.value;
      select.replaceChildren(new Option('Current / custom environment', ''));
      for (const module of result.modules) addRuntimeOption(select, module);
      if (previous) addRuntimeOption(select, previous);
      select.value = previous;
    }
    state.analysis3Loaded = true;
    $('analysis3Status').textContent = result.modules.length
      ? 'Versions available on Gadi. The chosen version applies to each recipe in the batch; PBS loads it when the job starts.'
      : 'No analysis3 modules found. Use the current/custom environment or check access to gdata/xp65.';
  } catch (error) {
    if (version === monitorVersion) $('analysis3Status').textContent = `Could not list analysis3 versions: ${error.message}. Saved modules can still be submitted to PBS.`;
  } finally { state.analysis3Loading = false; $('refreshAnalysis3').disabled = false; }
}
function syncRuntimeFields() {
  const module = $('analysis3_module').value;
  $('setup_command').readOnly = $('esmvaltool_command').readOnly = !!module;
  if (module) {
    $('setup_command').value = `module purge; module use /opt/Modules/modulefiles /apps/Modules/modulefiles /apps/Modules/restricted-modulefiles /g/data/xp65/public/modules; module load ${module}`;
    $('esmvaltool_command').value = 'esmvaltool';
  }
}
function renderMonitorSelection(rows = monitorVisible().rows) {
  const selected = rows.filter((recipe) => monitorSelection.has(recipe.path)).length;
  $('monitorSelectPage').checked = !!rows.length && selected === rows.length;
  $('monitorSelectPage').indeterminate = selected > 0 && selected < rows.length;
  $('monitorSelectPage').disabled = !rows.length;
  $('monitorRunSelected').disabled = !monitorSelection.size || !!state.batchBusy;
  $('monitorRunSelected').textContent = `Run selected (${monitorSelection.size})…`;
  $('monitorRunAll').disabled = !state.monitorRecipes?.length || !!state.batchBusy;
  $('monitorRunAll').textContent = `Run all ${state.monitorRecipes?.length || 0} recipes…`;
  const matchingSelected = monitorMatches().filter((recipe) => monitorSelection.has(recipe.path)).length;
  $('monitorSelectionSummary').textContent = `${monitorSelection.size} selected across all pages${monitorSelection.size > matchingSelected ? ` · ${monitorSelection.size - matchingSelected} hidden by current filters` : ''}. Each recipe becomes one PBS job. Run all includes the entire library, regardless of filters.`;
}
function restoreEvaluationWorkDir() {
  if (state.runBatch?.evaluationBlock) $('work_dir').value = state.runBatch.originalWorkDir;
  $('work_dir').readOnly = false;
}
function openMonitorBatch(paths) {
  if (!state.monitorUser || state.batchBusy || !paths.length) return;
  restoreEvaluationWorkDir();
  state.runBatch = {items: [...new Set(paths)].map((path) => ({path, status: 'Not checked'})), closed: false};
  $('work_dir').readOnly = false;
  $('batchHint').textContent = 'One PBS job per recipe, using library YAML and the settings below. Editor drafts are not included. Keep this tab open until submission finishes.';
  $('host').value = 'gadi.nci.org.au';
  if (state.executionMode === 'ssh') $('username').value = state.monitorUser;
  const module = $('monitorAnalysis3').value;
  if (module) addRuntimeOption($('analysis3_module'), module);
  $('analysis3_module').value = module; syncRuntimeFields();
  clearRunReview();
  $('batchReview').hidden = false;
  $('runTitle').textContent = 'Run library recipes on Gadi';
  $('batchProgress').textContent = 'Review the selection and per-job resources, then check the recipes.';
  $('pbsScript').textContent = 'Preview shows the PBS script for the first selected recipe.';
  $('submitButton').disabled = false;
  renderBatch();
  $('runModal').hidden = false;
  prepareResourceDefaults();
}
function preflightDetails(checks = []) {
  const row = check => `<div class="review-check ${escapeHtml(check.level)}"><span>${check.level === 'ok' ? '✓' : check.level === 'error' ? '×' : '!'}</span><b>${escapeHtml(check.label)}</b><span>${escapeHtml(check.detail)}</span></div>`;
  const errors = checks.filter(check => check.level === 'error');
  const warnings = checks.filter(check => check.level === 'warning');
  const passed = checks.filter(check => check.level === 'ok');
  const details = (items, label) => items.length ? `<details><summary>${items.length} ${label}</summary>${items.map(row).join('')}</details>` : '';
  return errors.map(row).join('') + details(warnings, warnings.length === 1 ? 'non-blocking warning' : 'non-blocking warnings')
    + details(passed, passed.length === 1 ? 'check passed' : 'checks passed');
}
function renderBatch() {
  const batch = state.runBatch;
  if (!batch) return;
  if (batch.evaluationBlock) return renderEvaluationBatch();
  const count = batch.items.length;
  $('batchSummary').textContent = `${count} recipe${count === 1 ? '' : 's'} / ${count} PBS job${count === 1 ? '' : 's'} · ${$('analysis3_module').value || 'Current/custom environment'} · Resources shown per recipe below · Charging project: ${$('project').value || 'not set'}`;
  $('batchRecipes').innerHTML = batch.items.map((item, index) => `<div class="batch-item"><div><strong>${escapeHtml(item.path)}</strong><span>${escapeHtml(item.status)}${item.job ? ` · ${escapeHtml(item.job.job_id)}` : ''}</span><p>${escapeHtml(resourceSummary(item.reviewedSettings || batchItemSettings(item)))}</p><p>${escapeHtml(resourceDescription(resourceProfile(item.path)))}</p>${item.error ? `<p class="batch-error">${escapeHtml(item.error)}</p>` : ''}${preflightDetails(item.checks || [])}</div>${!batch.closed && !state.batchBusy ? `<button class="button ghost small-button" data-batch-remove="${index}" type="button" aria-label="Remove ${escapeHtml(item.path)}">Remove</button>` : ''}</div>`).join('');
}
function setBatchBusy(busy) {
  state.batchBusy = busy;
  $('runModal').querySelectorAll('input,select').forEach((input) => { input.disabled = busy; });
  for (const id of ['previewButton', 'probeButton', 'closeModal', 'studioSettingsButton', 'runSettingsButton']) $(id).disabled = busy;
  $('submitButton').disabled = busy || !!state.runBatch?.closed || !state.runBatch?.items.length;
  $('stopBatch').hidden = !busy;
  $('stopBatch').disabled = false;
  renderBatch();
  renderMonitor();
}
async function submitBatch() {
  if (state.runBatch?.evaluationBlock) return submitEvaluationBatch();
  const batch = state.runBatch;
  if (!batch || batch.closed || state.batchBusy || state.resourcesLoading || !batch.items.length) return;
  const queue = state.reviewSignature && state.reviewSignature === reviewSignature();
  const runSettings = settings();
  state.batchStop = false;
  setBatchBusy(true);
  $('submitError').hidden = true;
  try {
    if (!queue) {
      clearRunReview();
      let next = 0; let checked = 0;
      await Promise.all(Array.from({length: Math.min(3, batch.items.length)}, async () => {
        while (next < batch.items.length && !state.batchStop) {
          const item = batch.items[next++];
          item.status = 'Checking'; item.error = ''; item.checks = null;
          renderBatch();
          try {
            if (!item.yaml) item.yaml = (await api('/recipes/' + item.path.split('/').map(encodeURIComponent).join('/'))).yaml;
            const result = await post('/remote/preflight', {yaml: item.yaml, settings: batchItemSettings(item, runSettings)});
            item.reviewedSettings = result.settings || batchItemSettings(item, runSettings);
            item.checks = result.checks;
            item.status = result.ready ? 'Ready' : 'Blocked';
          } catch (error) { item.status = 'Blocked'; item.error = error.message; }
          checked++;
          $('batchProgress').textContent = `Checked ${checked} of ${batch.items.length} recipes. No jobs submitted.`;
          renderBatch();
        }
      }));
      const ready = batch.items.filter(item => item.status === 'Ready').length;
      if (!state.batchStop && checked === batch.items.length && ready) {
        state.reviewSignature = reviewSignature();
        $('submitButton').textContent = `Queue ${ready} ready ${ready === 1 ? 'job' : 'jobs'} ↗`;
        $('batchProgress').textContent = `${ready} ready · ${checked - ready} blocked. Review the results before queueing the ready recipes.`;
      } else {
        $('batchProgress').textContent = state.batchStop ? 'Checks stopped. No jobs submitted. Review & check to start again.' : 'No jobs submitted. Remove blocked recipes or fix their settings, then review & check again.';
      }
    } else {
      // Sequential submission stops at the first failure; never automatically retry qsub.
      let submitted = 0;
      const ready = batch.items.filter(item => item.status === 'Ready');
      for (const item of ready) {
        if (state.batchStop) break;
        item.status = 'Submitting'; renderBatch();
        $('batchProgress').textContent = `Submitting ${submitted + 1} of ${ready.length} ready recipes…`;
        try {
          item.job = await post('/remote/submit', {yaml: item.yaml, recipe_path: item.path, settings: item.reviewedSettings});
          item.status = 'Submitted'; submitted++;
          monitorSelection.delete(item.path);
        } catch (error) {
          item.status = 'Submission stopped'; item.error = error.message;
          $('submitError').textContent = 'Submission stopped. Check Runs and qstat on Gadi before retrying this recipe; the request may have reached PBS. Remaining recipes were not submitted.';
          $('submitError').hidden = false;
          break;
        }
        renderBatch();
      }
      batch.closed = true;
      for (const item of batch.items) if (item.status === 'Ready') item.status = 'Not submitted';
      state.reviewSignature = null;
      $('submitButton').textContent = 'Batch finished';
      $('batchProgress').textContent = `${submitted} of ${batch.items.length} jobs confirmed submitted. See each result above. Close to return to the monitor; refresh to see their status.`;
      renderMonitorSelection();
    }
  } finally { setBatchBusy(false); }
}
$('refreshAnalysis3').addEventListener('click', loadAnalysis3Versions);
$('analysis3_module').addEventListener('change', () => {
  syncRuntimeFields();
  const value = $('analysis3_module').value;
  if (value) addRuntimeOption($('monitorAnalysis3'), value);
  $('monitorAnalysis3').value = value;
});
$('monitorRows').addEventListener('change', (event) => {
  const input = event.target.closest('[data-monitor-select]');
  if (!input) return;
  if (input.checked) monitorSelection.add(input.dataset.monitorSelect); else monitorSelection.delete(input.dataset.monitorSelect);
  renderMonitorSelection();
});
$('monitorSelectPage').addEventListener('change', () => {
  const select = $('monitorSelectPage').checked;
  for (const recipe of monitorVisible().rows) if (select) monitorSelection.add(recipe.path); else monitorSelection.delete(recipe.path);
  renderMonitor();
});
$('monitorSelectMatching').addEventListener('click', () => { for (const recipe of monitorMatches()) monitorSelection.add(recipe.path); renderMonitor(); });
$('monitorClearSelection').addEventListener('click', () => { monitorSelection.clear(); renderMonitor(); });
$('monitorRunSelected').addEventListener('click', () => openMonitorBatch([...monitorSelection]));
$('monitorRunAll').addEventListener('click', () => openMonitorBatch((state.monitorRecipes || []).map((recipe) => recipe.path)));
$('batchRecipes').addEventListener('click', (event) => {
  const button = event.target.closest('[data-batch-remove]');
  if (!button || state.batchBusy || state.runBatch?.closed) return;
  state.runBatch.items.splice(Number(button.dataset.batchRemove), 1);
  clearRunReview(); renderBatch();
  $('submitButton').disabled = !state.runBatch.items.length;
});
$('stopBatch').addEventListener('click', () => {
  state.batchStop = true;
  $('stopBatch').disabled = true;
  $('batchProgress').textContent = 'Stopping after the current requests finish…';
});

function restoreSettings(accountDefaults = {}) {
  try {
    const saved = {...JSON.parse(localStorage.getItem(settingsKey) || '{}'), ...accountDefaults};
    if (accountDefaults.config_dir) saved.config_file = '';
    if (accountDefaults.config_file) saved.config_dir = '';
    if (!saved.username && /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+$/.test(saved.host || '')) {
      [saved.username, saved.host] = saved.host.split('@');
    }
    Object.entries(saved).forEach(([id, value]) => { if (id === 'analysis3_module' && value) addRuntimeOption($(id), value); if ($(id)) $(id).value = value; });
    $('monitorAnalysis3').value = '';
    if (saved.analysis3_module) { addRuntimeOption($('monitorAnalysis3'), saved.analysis3_module); $('monitorAnalysis3').value = saved.analysis3_module; }
    syncRuntimeFields();
  } catch (_) {}
  renderStudioSettings();
}
async function probeRemote(defaultsOnly = false) {
  $('probeResult').textContent = 'Connecting…';
  $('probeError').hidden = true;
  $('probeError').textContent = '';
  try {
    const s = settings(); const result = await post('/remote/probe', { defaults_only: defaultsOnly, host: s.host, username: s.username, esmvaltool_command: s.esmvaltool_command, setup_command: s.setup_command, analysis3_module: s.analysis3_module, moppy_source: s.moppy_source });
    // Do not overwrite edits made while SSH discovery was in flight, or apply
    // paths from an account/runtime that has since been changed.
    if (['host', 'username', 'esmvaltool_command', 'setup_command', 'analysis3_module'].some(key => $(key).value.trim() !== s[key])) return;
    if (s.esmvaltool_command === 'esmvaltool' && !s.analysis3_module && result.esmvaltool_path) $('esmvaltool_command').value = result.esmvaltool_path;
    if (!$('project').value.trim() && result.project) $('project').value = result.project;
    const project = $('project').value.trim();
    if (!$('config_dir').value.trim() && !$('config_file').value.trim()) {
      if (result.config_dir) $('config_dir').value = result.config_dir;
      else if (result.config_file) $('config_file').value = result.config_file;
    }
    if (!$('work_dir').value.trim() && project && result.user) $('work_dir').value = `/scratch/${project}/${result.user}/esmval-gui-jobs`;
    $('probeResult').textContent = result.pbs === 'yes' ? (result.esmvaltool_path ? 'PBS and ESMValTool ready' : defaultsOnly ? 'PBS available' : 'PBS available · runtime unverified in this session') : 'PBS unavailable';
    $('connectionBadge').textContent = result.execution_mode === 'local' ? (state.areSession ? 'ARE · direct PBS' : 'Direct PBS') : (result.pbs === 'yes' ? 'Gadi connected' : 'SSH connected');
    $('connectionBadge').classList.add('connected'); settings(); if (!state.runBatch) checkMonitorAccess();
  } catch (err) {
    const reason = err.message.trim().split('\n').filter(Boolean).at(-1) || 'SSH connection failed.';
    const authenticationFailed = /Permission denied \(publickey/i.test(reason);
    $('probeResult').textContent = authenticationFailed ? 'SSH authentication failed' : 'Connection failed';
    $('probeError').textContent = authenticationFailed
      ? 'Gadi rejected SSH authentication. Load the key configured for this host into your SSH agent, and check that its public key is authorized on Gadi. This check cannot prompt for a key passphrase.'
      : reason;
    $('probeError').hidden = false;
  }
}
async function previewScript(expand = true) {
  try {
    const item = state.runBatch?.items[0];
    if (item && !item.yaml) item.yaml = state.runBatch?.evaluationBlock
      ? (await post('/evaluation-blocks/preview', {recipe_path: item.path, dataset_yaml: state.runBatch.evaluationBlock.dataset_yaml})).yaml
      : (await api('/recipes/' + item.path.split('/').map(encodeURIComponent).join('/'))).yaml;
    const result = await post('/remote/preview', { yaml: item ? item.yaml : state.yaml, settings: item ? item.reviewedSettings || batchItemSettings(item) : state.reviewedSettings || settings() }); $('pbsScript').textContent = result.script; if (expand) document.querySelector('.script-preview').open = true; return true; }
  catch (err) { $('submitError').hidden = false; $('submitError').textContent = err.message; toast(err.message, true); return false; }
}
function reviewSignature() { return JSON.stringify({recipes: state.runBatch ? state.runBatch.items.map(item => ({path: item.path, yaml: item.yaml, settings: batchItemSettings(item)})) : state.yaml, settings: settings()}); }
function clearRunReview() {
  state.reviewedSettings = null;
  for (const item of state.runBatch?.items || []) {
    delete item.reviewedSettings;
    if (!state.runBatch.closed) { item.status = 'Not checked'; item.checks = null; item.error = ''; }
  }
  state.reviewSignature = null;
  $('runReview').hidden = true;
  $('runReview').replaceChildren();
  $('submitError').hidden = true;
  $('submitError').textContent = '';
  $('submitButton').textContent = 'Review & check ↗';
}
async function submitJob() {
  if (!state.runBatch && globalThis.StudioUX?.ensureApplied() === false) { $('runModal').hidden = true; return; }
  if (state.resourcesLoading) return;
  if (state.runBatch) return submitBatch();
  const signature = reviewSignature();
  const button = $('submitButton');
  if (state.reviewSignature !== signature) {
    clearRunReview(); button.disabled = true; button.textContent = 'Checking Gadi…';
    try {
      const requested = settings();
      if ($('useResourceHistory').checked && !state.resourceEdited?.has('storage')) {
        requested.suggested_storage = resourceProfile(state.libraryPath || state.demoResourcePath)?.storage.join('+') || '';
      }
      const result = await post('/remote/preflight', {yaml: state.yaml, settings: requested});
      if (reviewSignature() !== signature) return;
      state.reviewedSettings = result.settings;
      if (result.ready && (!await previewScript(false) || reviewSignature() !== signature)) return;
      $('runReview').hidden = false;
      $('runReview').innerHTML = `<strong>${escapeHtml(result.summary.title)} · ${result.ready ? 'Ready to queue' : 'Fix blocking checks'}</strong><p>${escapeHtml([requested.project, requested.queue, resourceSummary(result.settings || requested)].join(' · '))}</p>${preflightDetails(result.checks)}`;
      if (result.ready) state.reviewSignature = signature;
    } catch (err) { $('submitError').hidden = false; $('submitError').textContent = err.message; toast(err.message, true); }
    finally { if (!$('runReview').hidden) $('runReview').scrollIntoView({block: 'nearest', behavior: 'smooth'}); button.disabled = false; button.textContent = state.reviewSignature === reviewSignature() ? 'Queue job ↗' : 'Review & check ↗'; }
    return;
  }
  button.disabled = true; button.textContent = 'Submitting…';
  $('submitError').hidden = true;
  try {
    const result = await post('/remote/submit', {yaml: state.yaml, settings: state.reviewedSettings, recipe_path: state.libraryPath});
    $('runModal').hidden = true; clearRunReview(); toast('Submitted PBS job ' + result.job_id);
    state.jobsOffset = 0;
    if (state.runAccess) {
      if (state.libraryPath) setTab('logs'); else setView('logs');
      selectJob(result.id, result);
    }
  } catch (err) {
    $('submitError').textContent = `Submission failed: ${err.message}`;
    $('submitError').hidden = false;
  }
  finally { button.disabled = false; if (state.reviewSignature === signature) button.textContent = 'Queue job ↗'; }
}
function runContextKey() {
  const evaluation = activeEvaluationRecipe();
  if (evaluation) return 'evaluation:' + JSON.stringify([evaluation.blockId, evaluation.path]);
  return state.view === 'editor' ? `recipe:${state.libraryPath || ''}` : 'all';
}
function jobMatchesRunContext(record) {
  if (state.runContext?.startsWith('evaluation:')) {
    return !!record && activeEvaluationRecipe()?.history.some(run => run.job?.id === record.id);
  }
  return !state.runContext?.startsWith('recipe:') || record?.recipe_path === state.runContext.slice(7);
}
function syncRunContext() {
  const context = runContextKey();
  if (state.runContext !== context) {
    state.runContext = context;
    state.jobsRequest = (state.jobsRequest || 0) + 1;
    state.jobs = []; state.jobsOffset = 0; state.jobsTotal = 0;
    clearSelectedJob();
    renderJobs();
  }
  const scoped = context !== 'all';
  const evaluation = context.startsWith('evaluation:');
  document.querySelectorAll('.run-scope-label').forEach((label) => { label.textContent = evaluation ? 'EVALUATION RECIPE / PBS RUNS' : scoped ? 'THIS RECIPE / PBS RUNS' : 'STUDIO / ALL RECIPES'; });
  const recipe = activeEvaluationRecipe();
  $('runsDescription').textContent = scoped ? `Previous runs of ${recipe?.path || state.libraryPath || state.name}, newest first.` : 'Previous PBS runs across all recipes, newest first.';
  for (const id of ['resultsRunLabel', 'logsRunLabel']) $(id).textContent = scoped ? 'Run of this recipe' : 'Run';
  $('runHistoryNote').textContent = evaluation
    ? `Runs linked to this recipe in ${recipe.blockName}, including imported jobs and older snapshots.` : scoped
    ? 'Runs are linked by their library recipe path, including edited versions. Older runs without a recipe link are available in the global Runs page.'
    : 'Status is the last PBS check. Open Logs to monitor a run; PBS completion does not confirm every diagnostic succeeded.';
}
function clearSelectedJob() {
  state.jobRequest++; state.selectedJob = null; state.selectedRun = null; state.jobState = null;
  state.jobLoading = null; state.jobStatusFailed = false;
  if (state.view !== 'shared') {
    state.outputFiles = []; clearOutputPreview(); clearReport(); renderOutputFiles();
    $('outputsSummary').textContent = 'Select a run to view its results.';
    $('outputStatus').textContent = '';
    $('reportStatus').textContent = 'Select a run to view its report.';
  }
  $('jobDetails').hidden = true; $('logsEmpty').hidden = false;
  $('logsEmpty').textContent = 'Select a run to view its logs.';
  $('stdoutLog').textContent = ''; $('stderrLog').textContent = '';
  $('resultsLogs').disabled = true; $('resultsRunStatus').textContent = '';
  for (const id of ['resultsRun', 'logsRun']) $(id).value = '';
}
function runState(job) { return job.cancelled ? 'cancelled' : job.state || job.last_status?.state || 'unchecked'; }
function runLabel(job) {
  return `${job.job_id} · ${new Date(job.submitted_at).toLocaleString()} · ${runState(job)}${state.runContext === 'all' ? ` · ${job.title || 'Untitled recipe'}` : ''}`;
}
function renderJobs() {
  const jobs = state.jobs;
  const choices = state.selectedRun && !jobs.some((job) => job.id === state.selectedRun.id) ? [state.selectedRun, ...jobs] : jobs;
  for (const id of ['resultsRun', 'logsRun']) {
    $(id).innerHTML = '<option value="">Select a run</option>' + choices.map((job) => `<option value="${escapeHtml(job.id)}">${escapeHtml(runLabel(job))}</option>`).join('');
    $(id).value = state.selectedJob || '';
  }
  $('jobsList').innerHTML = jobs.map((job) => `<article class="run-entry ${job.id === state.selectedJob ? 'selected' : ''}">
    <div class="run-entry-main"><strong>${escapeHtml(job.title || job.job_id)}</strong><span>${escapeHtml(job.job_id)} · ${escapeHtml(new Date(job.submitted_at).toLocaleString())}</span><small>${escapeHtml([job.recipe_path, job.project, job.queue].filter(Boolean).join(' · '))}</small></div>
    <div class="run-state-summary"><span class="run-state" data-state="${escapeHtml(runState(job))}">PBS: ${escapeHtml(runState(job))}</span><small>${escapeHtml(globalThis.StudioUX?.runOutcome(job) || '')}</small></div>
    <div class="run-entry-actions"><button class="button subtle small-button" data-job="${escapeHtml(job.id)}" data-open="logs" type="button">Monitor / logs</button><button class="button ghost small-button" data-job="${escapeHtml(job.id)}" data-open="results" type="button">Results</button></div>
  </article>`).join('') || '<p class="empty">No runs found.</p>';
  $('jobsList').querySelectorAll('[data-job]').forEach((button) => button.addEventListener('click', () => {
    const record = state.jobs.find((job) => job.id === button.dataset.job);
    openRecipeRun(button.dataset.job, button.dataset.open, record);
  }));
  const offset = state.jobsOffset || 0;
  const total = state.jobsTotal || 0;
  $('jobsPage').textContent = total ? `${offset + 1}–${Math.min(offset + jobs.length, total)} of ${total} runs` : '0 runs';
  $('jobsPrevious').disabled = !offset;
  $('jobsNext').disabled = offset + jobs.length >= total;
  globalThis.StudioUX?.renderRunNavigation();
}
async function refreshJobs() {
  if (!state.runAccess) return;
  const context = state.runContext;
  const version = monitorVersion;
  const request = state.jobsRequest = (state.jobsRequest || 0) + 1;
  if (context === 'recipe:') {
    $('jobsStatus').textContent = 'This local file has no library recipe link. Use the global Runs page to browse its submissions.';
    $('logsEmpty').textContent = $('reportStatus').textContent = $('jobsStatus').textContent;
    return;
  }
  const params = new URLSearchParams({offset: state.jobsOffset || 0, limit: 25});
  if (context?.startsWith('recipe:')) params.set('recipe_path', context.slice(7));
  $('jobsStatus').textContent = 'Loading run history…';
  try {
    let result;
    if (context?.startsWith('evaluation:')) {
      const evaluation = activeEvaluationRecipe();
      const history = evaluation.blockId ? await api(`/evaluation-blocks/${evaluation.blockId}/recipe-history?${new URLSearchParams({recipe_path: evaluation.path})}`) : {runs: []};
      if (!state.runAccess || version !== monitorVersion || request !== state.jobsRequest || context !== state.runContext) return;
      evaluation.history = history.runs;
      // Imported jobs may have no library recipe_path. Use the saved evaluation
      // links, keeping their original records and exact job identities intact.
      const jobs = [...new Map(history.runs.filter(run => run.job).map(run => [run.job.id, run.job])).values()]
        .sort((a, b) => (b.submitted_at || '').localeCompare(a.submitted_at || '') || b.id.localeCompare(a.id));
      const offset = state.jobsOffset || 0;
      result = {jobs: jobs.slice(offset, offset + 25), total: jobs.length};
    } else result = await api('/jobs?' + params);
    if (!state.runAccess || version !== monitorVersion || request !== state.jobsRequest || context !== state.runContext) return;
    state.jobs = result.jobs.filter(jobMatchesRunContext); state.jobsTotal = result.total;
    if (state.jobsOffset >= result.total && state.jobsOffset > 0) {
      state.jobsOffset = Math.max(0, Math.floor((result.total - 1) / 25) * 25);
      return refreshJobs();
    }
    renderJobs();
    $('jobsStatus').textContent = result.total ? `${result.total} saved ${result.total === 1 ? 'run' : 'runs'} · History updated at ${new Date().toLocaleTimeString()}` : context === 'all' ? 'No saved runs yet.' : 'No runs have been submitted for this recipe yet.';
    const snapshot = context?.startsWith('evaluation:') ? activeEvaluationRecipe().snapshot : null;
    const snapshotJob = snapshot?.job;
    if (!state.selectedJob && snapshot && !snapshotJob) {
      $('logsEmpty').textContent = $('reportStatus').textContent = 'No job was submitted for this evaluation version. Choose a submitted run from history.';
      return;
    }
    if (!state.selectedJob && snapshotJob) await selectJob(snapshotJob.id, snapshotJob);
    else if (!state.selectedJob && state.jobs.length) await selectJob(state.jobs[0].id, state.jobs[0]);
    else if (state.selectedJob && (!state.jobLoading || state.jobLoadingTab !== activeRunTab())) await selectJob(state.selectedJob, state.selectedRun);
    if (activeRunTab() === 'runs' && request === state.jobsRequest) refreshHistoryStatuses(request);
    if (!result.total && !state.selectedJob) {
      $('logsEmpty').textContent = $('reportStatus').textContent = 'No runs yet. Submit this recipe to start tracking its logs and results.';
    }
  } catch (err) {
    if (request === state.jobsRequest) {
      $('jobsStatus').textContent = err.message;
      if (!state.selectedJob) $('logsEmpty').textContent = $('reportStatus').textContent = err.message;
    }
  }
}
async function refreshHistoryStatuses(request) {
  const pending = state.jobs.filter((job) => job.id !== state.selectedJob && (activeJobStates.includes(runState(job)) || ['unknown', 'unchecked'].includes(runState(job))));
  state.historyLoading = request;
  await Promise.all(Array.from({length: Math.min(4, pending.length)}, async () => {
    while (pending.length && request === state.jobsRequest && state.runAccess && activeRunTab() === 'runs') {
      const job = pending.shift();
      try {
        const status = await api('/jobs/' + job.id);
        if (request !== state.jobsRequest || !state.runAccess) return;
        state.jobs = state.jobs.map((item) => item.id === job.id ? status : item);
        renderJobs();
      } catch (_) { /* Preserve the last recorded status when PBS is unavailable. */ }
    }
  }));
  if (state.historyLoading === request) state.historyLoading = null;
}
async function selectJob(id, record = null) {
  if (!state.runAccess) return;
  record = record || state.jobs.find((job) => job.id === id) || (state.selectedRun?.id === id ? state.selectedRun : null);
  if (!jobMatchesRunContext(record)) return;
  const changed = state.selectedJob !== id;
  if (changed) { clearSelectedJob(); setResultsMode('report'); }
  const request = ++state.jobRequest;
  const tab = activeRunTab();
  state.jobLoading = request; state.jobLoadingTab = tab;
  state.selectedJob = id; state.selectedRun = record;
  state.jobState = record ? runState(record) : null;
  $('jobDetails').hidden = false; $('logsEmpty').hidden = true;
  $('resultsLogs').disabled = false;
  $('selectedJobTitle').textContent = 'PBS job ' + (record?.job_id || id);
  if (changed) {
    if (runTabs.includes(tab)) $(tab + 'Tab').scrollTop = 0;
    $('selectedJobState').textContent = $('resultsRunStatus').textContent = 'Checking PBS status…';
    $('stdoutLog').textContent = $('stderrLog').textContent = 'Loading logs…';
    $('cancelJob').hidden = true;
    $('logRefreshStatus').textContent = '';
  }
  renderJobs();
  try {
    const [statusResult, logsResult, outputsResult] = await Promise.allSettled([
      api('/jobs/' + id),
      tab === 'logs' ? api('/jobs/' + id + '/logs') : Promise.resolve(null),
      tab === 'results' ? api('/jobs/' + id + '/outputs') : Promise.resolve(null),
    ]);
    if (request !== state.jobRequest) return;
    const status = statusResult.value;
    state.jobStatusFailed = !status;
    if (status) {
      state.selectedRun = status;
      state.jobState = runState(status);
      state.jobs = state.jobs.map((job) => job.id === id ? status : job);
      renderJobs();
    }
    const detail = status ? `${state.jobState}${status.exit_status != null ? ' · PBS exit ' + status.exit_status : ''} · ${status.remote_dir}${status.detail ? ' · ' + status.detail : ''}` : `Status unavailable: ${statusResult.reason.message}`;
    $('selectedJobTitle').textContent = 'PBS job ' + (status?.job_id || record?.job_id || id);
    $('selectedJobState').textContent = $('resultsRunStatus').textContent = detail;
    $('cancelJob').hidden = !activeJobStates.includes(status?.state);
    if (tab === 'logs') {
      const logs = logsResult.value;
      globalThis.StudioUX?.renderRunHelp(status || record || {}, logs);
      for (const stream of ['stdout', 'stderr']) {
        const panel = $(stream + 'Log');
        panel.textContent = logs ? (logs[stream] || (stream === 'stdout' ? 'No standard output yet.' : 'No standard error yet.')) : `Logs unavailable: ${logsResult.reason.message}`;
        if ($('followLogs').checked) panel.scrollTop = panel.scrollHeight;
      }
      $('logRefreshStatus').textContent = `${logs ? 'Logs updated' : 'Log check failed'} at ${new Date().toLocaleTimeString()}${activeJobStates.includes(state.jobState) || statusResult.status === 'rejected' ? ' · Refreshing every 30 seconds while this tab is open.' : ' · Automatic refresh paused; use Refresh logs to check again.'}`;
    }
    if (tab !== 'results') return;
    if (outputsResult.status === 'rejected') {
      clearReport(); $('reportStatus').textContent = outputsResult.reason.message;
      $('outputsSummary').textContent = outputsResult.reason.message;
      return;
    }
    const outputs = outputsResult.value;
    state.outputFiles = outputs.files;
    updateReport(outputs);
    $('outputsSummary').textContent = outputs.available ? `${outputs.files.length} files · ${outputs.root}${outputs.truncated ? ' · listing limit reached; narrow the run output collection' : ''}` : outputs.detail;
    $('outputStatus').textContent = outputs.detail || (outputs.files.length ? '' : 'No outputs yet. Refresh after the job starts writing results.');
    renderOutputFiles();
    if (!state.outputPath && outputs.files.length && !$('resultFiles').hidden) {
      const first = outputs.files.find((file) => ['image', 'pdf'].includes(file.kind)) || outputs.files.find((file) => file.kind !== 'html');
      if (first) previewOutput(first.path);
    }
  } catch (err) {
    if (request === state.jobRequest) $('selectedJobState').textContent = $('resultsRunStatus').textContent = err.message;
  } finally { if (state.jobLoading === request) state.jobLoading = null; }
}

async function openRecipeRun(id, tab = activeRunTab(), record = null) {
  const context = activeEvaluationRecipe();
  const snapshot = context?.history.find(run => run.job?.id === id);
  if (context && !snapshot) return;
  if (snapshot && (!context.snapshot || evaluationVersionKey(snapshot) !== evaluationVersionKey(context.snapshot))) {
    if (!await openEvaluationRecipe(context.path, snapshot, tab, context)) renderJobs();
    return;
  }
  showRunTab(tab);
  await selectJob(id, record);
}

function setResultsMode(mode) {
  $('resultReport').hidden = mode !== 'report';
  $('resultFiles').hidden = mode !== 'files';
  $('reportMode').setAttribute('aria-pressed', String(mode === 'report'));
  $('filesMode').setAttribute('aria-pressed', String(mode === 'files'));
}
function clearReport() {
  state.reportRequest++;
  state.reportPath = null;
  clearFigureGallery();
  $('reportToolbar').hidden = true;
  $('reportStatus').hidden = false;
  $('reportStatus').textContent = 'Loading figure gallery…';
}
function currentResult() {
  return state.view === 'shared' ? state.sharedResult || null : state.selectedJob;
}
function resultApiBase(key) {
  if (!key) throw Error('Select a result first');
  if (key.startsWith('shared:')) {
    const [, space, result, item] = key.split(':');
    return `/shared-spaces/${space}/results/${result}${item === undefined ? '' : `/items/${item}`}`;
  }
  return `/jobs/${key}`;
}
function updateReport(outputs) {
  const reports = outputs.reports || [];
  const previous = state.reportPath;
  $('reportSelect').innerHTML = reports.length
    ? reports.map((path) => `<option value="${escapeHtml(path)}">${escapeHtml(path)}</option>`).join('')
    : '<option value="">Available figures</option>';
  $('reportToolbar').hidden = !outputs.available;
  if (!outputs.available) {
    clearReport(); $('reportStatus').textContent = outputs.detail; return;
  }
  const path = reports.includes(previous) ? previous : reports[0] || '';
  $('reportSelect').value = path;
  if (['results', 'shared'].includes(activeRunTab()) && (previous !== path || !figureGallery.data)) loadReport(path);
}
async function loadReport(path) {
  if (!currentResult()) return;
  const request = ++state.reportRequest;
  const job = currentResult();
  state.reportPath = path;
  clearFigureGallery();
  $('reportStatus').hidden = false;
  $('reportStatus').textContent = 'Loading figure gallery…';
  try {
    const result = await api(`${resultApiBase(job)}/gallery?path=${encodeURIComponent(path)}`);
    if (request !== state.reportRequest || job !== currentResult()) return;
    renderFigureGallery(result, job);
    $('reportStatus').hidden = true;
  } catch (error) {
    if (request !== state.reportRequest || job !== currentResult()) return;
    state.reportPath = null;
    $('reportStatus').textContent = error.message;
  }
}

function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function clearOutputPreview() {
  state.outputRequest++;
  if (state.outputUrl) URL.revokeObjectURL(state.outputUrl);
  state.outputUrl = null; state.outputPath = null;
  $('downloadOutput').disabled = true;
  $('outputPreview').innerHTML = '<p class="empty">Select a file to preview it.</p>';
}
function renderOutputFiles() {
  const query = $('outputSearch').value.trim().toLowerCase();
  const kind = $('outputKind').value;
  const files = state.outputFiles.filter((file) => file.path.toLowerCase().includes(query) &&
    (kind === 'all' || (kind === 'plots' ? ['image', 'pdf'].includes(file.kind) : file.kind === kind)));
  $('outputFiles').innerHTML = files.map((file) => `<button class="output-file ${file.path === state.outputPath ? 'selected' : ''}" data-path="${escapeHtml(file.path)}"><strong>${escapeHtml(file.name)}</strong><small>${escapeHtml(file.path)}</small><span>${escapeHtml(file.kind.toUpperCase())} · ${fileSize(file.size)}</span></button>`).join('') || '<p class="empty">No matching files.</p>';
}
function outputUrl(path, download = false) {
  const url = appUrl(`api${resultApiBase(currentResult())}/output`);
  url.searchParams.set('path', path);
  if (download) url.searchParams.set('download', 'true');
  return url;
}
async function outputResponse(url, options = {}) {
  const response = await fetch(url, {...options, headers: requestHeaders()});
  if (!response.ok) {
    if (response.status === 401) showAuth('The session is no longer authenticated. Reload Studio from ARE.');
    const error = await response.json().catch(() => ({}));
    throw new Error(error.detail || 'Could not read this output file.');
  }
  return response;
}
async function previewOutput(path, page = 0) {
  const file = state.outputFiles.find((item) => item.path === path);
  if (!file) return;
  clearOutputPreview(); state.outputPath = path; renderOutputFiles();
  const request = state.outputRequest;
  $('downloadOutput').disabled = false;
  $('outputStatus').textContent = `${file.path} · ${fileSize(file.size)}`;
  if (file.kind === 'html') {
    setResultsMode('report'); $('reportSelect').value = path; loadReport(path); return;
  }
  const container = $('outputPreview');
  if (file.kind === 'data') {
    container.innerHTML = '<p class="empty">Download this file for analysis. NetCDF and other data files are preserved in the run output directory.</p>';
    return;
  }
  container.innerHTML = '<p class="empty">Loading preview…</p>';
  try {
    const url = outputUrl(path); url.searchParams.set('page', page);
    const response = await outputResponse(url);
    if (file.kind === 'text') {
      const text = await response.text();
      if (request !== state.outputRequest) return;
      const preview = document.createElement('pre'); preview.textContent = text;
      container.replaceChildren(preview);
      if (response.headers.get('X-Studio-Truncated') === 'true') $('outputStatus').textContent += ' · preview truncated; download the full file';
    } else {
      const blob = await response.blob();
      if (request !== state.outputRequest) return;
      state.outputUrl = URL.createObjectURL(blob);
      const preview = document.createElement('img'); preview.alt = file.name;
      preview.src = state.outputUrl; container.replaceChildren(preview);
      if (file.kind === 'pdf') {
        const pages = Number(response.headers.get('X-Studio-Pages'));
        const controls = document.createElement('div'); controls.className = 'pdf-pages';
        const previous = document.createElement('button'); previous.className = 'button subtle small-button'; previous.textContent = 'Previous page'; previous.disabled = page === 0;
        previous.addEventListener('click', () => previewOutput(path, page - 1));
        const label = document.createElement('span'); label.textContent = `Page ${page + 1} of ${pages}`;
        const next = document.createElement('button'); next.className = 'button subtle small-button'; next.textContent = 'Next page'; next.disabled = page + 1 >= pages;
        next.addEventListener('click', () => previewOutput(path, page + 1));
        controls.append(previous, label, next); container.prepend(controls);
      }
    }
  } catch (err) { if (request === state.outputRequest) container.textContent = err.message; }
}
async function downloadOutput() {
  const file = state.outputFiles.find((item) => item.path === state.outputPath);
  if (!file) return;
  const link = document.createElement('a'); link.download = file.name;
  try {
    if (accessToken) {
      const response = await outputResponse(outputUrl(file.path, true));
      link.href = URL.createObjectURL(await response.blob());
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } else {
      // ARE authenticates the request and supplies the API token server-side.
      // A regular download streams large files without buffering them in JS.
      link.href = outputUrl(file.path, true);
    }
    document.body.append(link); link.click(); link.remove();
  } catch (err) { $('outputStatus').textContent = err.message; }
}
document.querySelectorAll('[data-tab]').forEach((button) => button.addEventListener('click', () => setTab(button.dataset.tab)));
document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view === 'evaluations' ? state.evaluationView || 'evaluations' : button.dataset.view)));
$('resumeRecipe').addEventListener('click', () => setView('editor'));
const newRecipeForm = $('newRecipeForm');
attachScriptPicker(newRecipeForm.querySelector('.recipe-form-section:last-of-type'), newRecipeForm.elements.script_path);
newRecipeForm.querySelector('.esgf-wizard-search').innerHTML = esgfSearchMarkup();
attachEsgfSearch(newRecipeForm, {dataset: '[name="dataset"]', project: '[name="project"]', exp: '[name="exp"]', ensemble: '[name="ensemble"]', grid: '[name="grid"]'}, (item) => {
  if (item.mip && item.project !== 'CMIP7') newRecipeForm.elements.mip.value = item.mip;
  if (item.variable) newRecipeForm.elements.variable.value = item.variable;
  scheduleNewRecipePreview();
});
newRecipeForm.querySelector('.dataset-source-choice').innerHTML = datasetSourceMarkup();
const newRecipeNative = attachNativeInputPicker(newRecipeForm, {onChange: entry => {
  if (entry && newRecipeNative.active) {
    newRecipeForm.elements.variable.value = entry.facets.short_name;
    newRecipeForm.elements.short_name.value = '';
    newRecipeForm.elements.mip.value = entry.facets.mip;
  }
  scheduleNewRecipePreview();
}});
const newRecipeValues = () => nativeRecipeValues(newRecipeForm, newRecipeNative);
function closeNewRecipeBuilder() { $('newRecipeModal').hidden = true; clearTimeout(state.recipePreviewTimer); state.recipePreviewVersion++; }
function scheduleNewRecipePreview() {
  clearTimeout(state.recipePreviewTimer);
  const version = ++state.recipePreviewVersion;
  $('createRecipe').disabled = newRecipeNative.active && !newRecipeNative.ready;
  if ($('createRecipe').disabled || !newRecipeForm.checkValidity()) {
    $('newRecipePreview').textContent = 'Fill the required fields to preview the recipe.';
    $('newRecipeStatus').textContent = '';
    return;
  }
  state.recipePreviewTimer = setTimeout(async () => {
    try {
      const result = await post('/recipe/new', newRecipeValues());
      if (version !== state.recipePreviewVersion || $('newRecipeModal').hidden) return;
      $('newRecipePreview').textContent = result.yaml;
      $('newRecipeStatus').textContent = '';
    } catch (err) {
      if (version !== state.recipePreviewVersion || $('newRecipeModal').hidden) return;
      $('newRecipePreview').textContent = 'Preview unavailable until the fields are valid.';
      $('newRecipeStatus').textContent = err.message;
    }
  }, 300);
}
$('newRecipeButton').addEventListener('click', () => { $('newRecipeModal').hidden = false; newRecipeForm.elements.title.focus(); scheduleNewRecipePreview(); });
$('closeNewRecipe').addEventListener('click', closeNewRecipeBuilder);
$('cancelNewRecipe').addEventListener('click', closeNewRecipeBuilder);
$('newRecipeModal').addEventListener('click', (event) => { if (event.target === $('newRecipeModal')) closeNewRecipeBuilder(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('newRecipeModal').hidden) closeNewRecipeBuilder(); });
newRecipeForm.addEventListener('input', (event) => {
  if (event.target.name === 'filename') newRecipeForm.elements.filename.dataset.manual = 'true';
  if (event.target.name === 'title' && newRecipeForm.elements.filename.dataset.manual !== 'true') {
    const slug = event.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    newRecipeForm.elements.filename.value = slug ? `recipe_${slug}.yml` : '';
  }
  scheduleNewRecipePreview();
});
newRecipeForm.addEventListener('change', scheduleNewRecipePreview);
newRecipeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('createRecipe'); button.disabled = true;
  try {
    const result = await post('/recipe/new', newRecipeValues());
    if (!canReplaceRecipe()) return;
    closeNewRecipeBuilder();
    setRecipe(result.yaml, result.name, true, null, true);
    newRecipeForm.reset(); newRecipeForm.querySelector('.dataset-source').dispatchEvent(new Event('change'));
    delete newRecipeForm.elements.filename.dataset.manual;
    $('newRecipePreview').textContent = 'Fill the required fields to preview the recipe.';
    toast('Recipe created. Continue in the pipeline.');
  } catch (err) { $('newRecipeStatus').textContent = err.message; }
  finally { button.disabled = false; }
});
$('editYamlButton').addEventListener('click', () => { setTab('yaml'); $('yamlEditor').focus({ preventScroll: true }); });
$('viewPipeline').addEventListener('click', () => setTab('pipeline'));
$('builderProfile').addEventListener('change', (event) => { state.builderProfile = event.target.value; state.builderBrick = ''; renderBuilder(); });
$('brickSearch').addEventListener('input', renderBrickList);
$('newProfile').addEventListener('click', () => {
  if (!state.yaml) return toast('Open or create a recipe first.', true);
  $('profileCreateForm').hidden = false; $('profileCreateName').focus();
});
$('cancelProfileCreate').addEventListener('click', () => { $('profileCreateForm').hidden = true; $('profileCreateStatus').textContent = ''; });
$('profileCreateForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const profile = $('profileCreateName').value.trim();
  const button = $('saveProfileCreate'); button.disabled = true;
  try {
    const result = await post('/profile/create', {yaml: state.yaml, profile});
    state.builderProfile = profile; state.builderBrick = '';
    applyEdit(result);
    $('profileCreateForm').hidden = true; $('profileCreateForm').reset(); $('profileCreateStatus').textContent = '';
    toast('Profile created. Add a preprocessor brick, then assign the profile to a variable.');
  } catch (err) { $('profileCreateStatus').textContent = err.message; }
  finally { button.disabled = false; }
});
$('customOrder').addEventListener('change', async (event) => {
  try { const result = await post('/profile/order', { yaml: state.yaml, profile: state.builderProfile, custom_order: event.target.checked }); applyEdit(result); }
  catch (err) { event.target.checked = !event.target.checked; toast(err.message, true); }
});
$('recipeSearch').addEventListener('input', renderLibrary);
$('realmFilter').addEventListener('change', renderLibrary);
document.querySelectorAll('.library-facet').forEach((section) => section.addEventListener('toggle', () => {
  if (section.open) document.querySelectorAll('.library-facet').forEach((other) => { if (other !== section) other.open = false; });
}));
for (const facet of Object.keys(libraryFilters)) {
  const singular = {projects: 'project', datasets: 'dataset', variables: 'variable'}[facet];
  $(`${singular}FilterSearch`).addEventListener('input', () => renderLibraryFacetOptions(facet));
}
$('clearLibraryFilters').addEventListener('click', () => {
  $('recipeSearch').value = '';
  $('realmFilter').value = '';
  for (const facet of Object.keys(libraryFilters)) {
    libraryFilters[facet].clear();
    const singular = {projects: 'project', datasets: 'dataset', variables: 'variable'}[facet];
    $(`${singular}FilterSearch`).value = '';
  }
  renderLibrary();
});
$('yamlEditor').addEventListener('input', () => { globalThis.StudioUX?.recordEdit(state.yaml, true); state.yaml = $('yamlEditor').value; state.dirty = true; $('dirtyMark').hidden = false; persistDraft(); clearTimeout(state.parseTimer); state.parseTimer = setTimeout(parseCurrent, 400); });
$('yamlEditor').addEventListener('keydown', (event) => {
  if (event.key === 'Tab' && !event.shiftKey) {
    event.preventDefault();
    event.target.setRangeText('  ', event.target.selectionStart, event.target.selectionEnd, 'end');
    event.target.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
$('validateButton').addEventListener('click', async () => { await parseCurrent(); toast(!state.summary ? 'Fix the YAML before checking structure.' : state.summary.messages.length ? 'Recipe structure has issues.' : 'YAML structure checked. Gadi data and runtime compatibility still need review.', !state.summary || !!state.summary.messages.length); });
$('openFile').addEventListener('click', openRecipeFile);
$('fileInput').addEventListener('change', async () => { const file = $('fileInput').files[0]; $('fileInput').value = ''; if (file && canReplaceRecipe()) setRecipe(await file.text(), file.name); });
$('configOpenFiles').addEventListener('click', () => $('configFileInput').click());
$('configOpenFolder').addEventListener('click', () => $('configFolderInput').click());
for (const id of ['configFileInput', 'configFolderInput']) $(id).addEventListener('change', async (event) => { await addConfigFiles(event.target.files); event.target.value = ''; });
$('configClear').addEventListener('click', () => { state.configFiles = []; inspectConfig(); });
$('configFileList').addEventListener('click', (event) => {
  const button = event.target.closest('[data-config-action]');
  if (!button) return;
  const index = Number(button.dataset.index);
  if (button.dataset.configAction === 'remove') state.configFiles.splice(index, 1);
  else {
    const other = index + (button.dataset.configAction === 'up' ? -1 : 1);
    if (other < 0 || other >= state.configFiles.length) return;
    [state.configFiles[index], state.configFiles[other]] = [state.configFiles[other], state.configFiles[index]];
  }
  inspectConfig();
});
$('configRemoteForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('configLoadRemote'); button.disabled = true;
  $('configStatus').textContent = 'Reading YAML files from Gadi…';
  try {
    const result = await post('/config/remote', {host: $('configHost').value.trim(), username: $('configUsername').value.trim(), path: $('configPath').value.trim()});
    if (state.configFiles.length + result.files.length > 50) throw new Error('Choose at most 50 configuration files.');
    const names = new Set(state.configFiles.map((file) => file.name));
    for (const file of result.files) {
      let name = file.name;
      if (names.has(name)) { let number = 2; while (names.has(`${name} (${number})`)) number++; name = `${name} (${number})`; }
      names.add(name); state.configFiles.push({name, content: file.content});
    }
    await inspectConfig();
  } catch (error) { $('configStatus').textContent = error.message; }
  finally { button.disabled = false; }
});
$('saveFile').addEventListener('click', () => saveRecipe());
$('saveRecipeAs').addEventListener('click', () => saveRecipe(true));
$('exportNotebook').addEventListener('click', exportRecipeNotebook);
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && state.view === 'editor') {
    event.preventDefault();
    if ($('settingsModal').hidden) saveRecipe(event.shiftKey);
  }
});
$('openDemoRecipe').addEventListener('click', async () => {
  if (!canReplaceRecipe()) return;
  const current = state.yaml;
  const request = (state.libraryRequest = (state.libraryRequest || 0) + 1);
  $('openDemoRecipe').disabled = true;
  try {
    const demo = await api('/demo/recipe');
    if (request !== state.libraryRequest || state.yaml !== current) return;
    setRecipe(demo.yaml, 'recipe_access_nri_demo.yml');
    state.demoResourcePath = demo.resource_profile_path;
  } catch (error) { toast(error.message, true); }
  finally { $('openDemoRecipe').disabled = false; }
});
$('runButton').addEventListener('click', () => { if (globalThis.StudioUX?.ensureApplied() === false) return; if (!state.yaml) return toast('Open a recipe first.', true); restoreEvaluationWorkDir(); state.runBatch = null; $('batchReview').hidden = true; $('runTitle').textContent = 'Run on Gadi'; $('submitButton').disabled = false; clearRunReview(); $('runModal').hidden = false; prepareResourceDefaults(); });
$('closeModal').addEventListener('click', () => { if (!state.batchBusy) { $('runModal').hidden = true; restoreEvaluationWorkDir(); } });
$('runModal').addEventListener('click', (event) => { if (event.target === $('runModal') && !state.batchBusy) { $('runModal').hidden = true; restoreEvaluationWorkDir(); } });
$('runModal').addEventListener('input', (event) => { if (event.target.matches('input,select,textarea')) { if (resourceFields.includes(event.target.id)) state.resourceEdited?.add(event.target.id); clearRunReview(); if (state.runBatch) renderBatch(); } });
$('runModal').addEventListener('change', (event) => { if (event.target.matches('input,select,textarea')) { if (resourceFields.includes(event.target.id)) state.resourceEdited?.add(event.target.id); clearRunReview(); if (state.runBatch) renderBatch(); } });
$('probeButton').addEventListener('click', () => probeRemote()); $('previewButton').addEventListener('click', previewScript); $('submitButton').addEventListener('click', submitJob);
$('refreshJobs').addEventListener('click', refreshJobs);
$('refreshLog').addEventListener('click', () => state.selectedJob ? selectJob(state.selectedJob, state.selectedRun) : refreshJobs());
$('outputSearch').addEventListener('input', renderOutputFiles);
$('viewResults').addEventListener('click', () => showRunTab('results'));
$('resultsLogs').addEventListener('click', () => showRunTab('logs'));
document.querySelectorAll('[data-run-tab]').forEach((button) => button.addEventListener('click', () => showRunTab(button.dataset.runTab)));
for (const id of ['resultsRun', 'logsRun']) $(id).addEventListener('change', () => {
  if ($(id).value) openRecipeRun($(id).value);
  else { clearSelectedJob(); renderJobs(); }
});
for (const [id, direction] of [['jobsPrevious', -1], ['jobsNext', 1]]) $(id).addEventListener('click', () => {
  state.jobsOffset = Math.max(0, (state.jobsOffset || 0) + direction * 25);
  refreshJobs();
});
$('refreshResults').addEventListener('click', async () => {
  clearReport(); await refreshJobs();
  if (!state.selectedJob) $('reportStatus').textContent = 'No runs selected. Browse run history to choose a previous run.';
});
$('reportMode').addEventListener('click', () => setResultsMode('report'));
$('filesMode').addEventListener('click', () => {
  setResultsMode('files');
  if (!state.outputPath) {
    const first = state.outputFiles.find(file => ['image', 'pdf'].includes(file.kind)) || state.outputFiles.find(file => file.kind !== 'html');
    if (first) previewOutput(first.path);
  }
});
$('reportSelect').addEventListener('change', () => loadReport($('reportSelect').value));
$('reportHome').addEventListener('click', () => loadReport($('reportSelect').value));
initFigureGallery();
$('outputKind').addEventListener('change', renderOutputFiles);
$('outputFiles').addEventListener('click', (event) => { const button = event.target.closest('[data-path]'); if (button) previewOutput(button.dataset.path); });
$('downloadOutput').addEventListener('click', downloadOutput);
setInterval(() => {
  if (document.hidden || !state.runAccess || !runTabs.includes(activeRunTab())) return;
  if (activeRunTab() === 'runs') { if (!state.historyLoading) refreshJobs(); }
  else if (state.selectedJob && !state.jobLoading && (state.jobStatusFailed || activeJobStates.includes(state.jobState) || ['unknown', 'unchecked'].includes(state.jobState))) selectJob(state.selectedJob, state.selectedRun);
}, 30000);
$('cancelJob').addEventListener('click', async () => {
  if (!state.selectedJob || !window.confirm('Cancel this PBS job on Gadi?')) return;
  try { await post('/jobs/' + state.selectedJob + '/cancel', {}); toast('Job cancelled.'); await refreshJobs(); }
  catch (err) { toast(err.message, true); }
});
let connectionFrame = 0;
function scheduleConnections() {
  if (connectionFrame) return;
  connectionFrame = requestAnimationFrame(() => { connectionFrame = 0; updateConnections(); });
}
$('pipeline').addEventListener('scroll', scheduleConnections);
window.addEventListener('resize', scheduleConnections);
new ResizeObserver(scheduleConnections).observe($('pipeline'));
function startStudio(health) {
  restoreSettings(health?.run_defaults || {});
  state.executionMode = health?.execution_mode || 'ssh';
  state.areSession = health?.are_session === true;
  $('evaluationSpaceToolbar').hidden = !state.areSession;
  setRunAccess(state.areSession && health?.run_access?.allowed === true);
  if (state.executionMode === 'local') {
    for (const id of ['host', 'username', 'configHost', 'configUsername']) $(id).closest('label').hidden = true;
    $('host').value = $('configHost').value = 'gadi.nci.org.au';
    $('username').value = $('configUsername').value = '';
    if (!$('setup_command').value && health.runtime_setup) $('setup_command').value = health.runtime_setup;
    if ($('esmvaltool_command').value === 'esmvaltool' && health.runtime_command) $('esmvaltool_command').value = health.runtime_command;
    $('executionHint').textContent = 'Jobs are submitted directly to PBS as the ARE account.';
    $('probeButton').textContent = 'Check Gadi environment';
    $('connectionBadge').textContent = state.areSession ? 'ARE · direct PBS' : 'Direct PBS';
  }
  $('authGate').hidden = true;
  document.querySelector('.shell').inert = false;
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey) || 'null');
    if (draft?.yaml && window.confirm(`Recover the edited draft of ${draft.name || 'recipe.yml'} from this tab?`)) setRecipe(draft.yaml, draft.name || 'recipe.yml', true, null, true, draft.libraryPath || null, draft.componentDrafts || {});
    else sessionStorage.removeItem(draftKey);
  } catch (_) { sessionStorage.removeItem(draftKey); }
  loadCatalogue(); loadLibrary(); checkMonitorAccess();
}
$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  accessToken = $('authTokenInput').value.trim();
  $('authSubmit').disabled = true;
  $('authError').textContent = '';
  try {
    const health = await api('/health');
    sessionStorage.setItem(tokenKey, accessToken);
    $('authTokenInput').value = '';
    startStudio(health);
  } catch (error) {
    $('authError').textContent = error.message === 'GUI access token required' ? 'That token was not accepted.' : error.message;
  } finally { $('authSubmit').disabled = false; }
});
globalThis.StudioUX?.initialize();
renderConfig();
restoreSettings();
setView('gallery');
initializeNavigation();
// An authenticated ARE proxy supplies the API token on the server side.
api('/health').then(startStudio).catch((error) => showAuth(error.message));
