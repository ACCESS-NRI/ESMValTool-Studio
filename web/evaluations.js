/* Evaluation definitions and durable batches share Studio's authenticated API. */
const evaluationState = {blocks: [], id: null, sourceKind: 'library', selected: new Set(), run: null, page: 0, version: 0, loaded: false, loading: false, refreshing: false, removing: false, pollOffset: 0, pane: 'definition', resultView: 'gallery'};
const evaluationLabels = {passed: 'Passed', failed: 'Failed', blocked: 'Blocked before submission', active: 'Active', ready: 'Ready', not_run: 'Not checked', checking: 'Checking', unknown: 'Unknown', submission_unknown: 'Submission uncertain', cancelled: 'Cancelled'};

function evaluationMessage(message, error = false) {
  $('evaluationStatus').textContent = message;
  $('evaluationStatus').classList.toggle('batch-error', error);
}
function evaluationDefinition() {
  return {name: $('evaluationName').value.trim(), description: $('evaluationDescription').value.trim(),
    release_label: $('evaluationReleaseLabel').value.trim(), recipe_paths: [...evaluationState.selected],
    ...(Object.keys(evaluationState.recipeSources || {}).length ? {recipe_sources: Object.fromEntries(Object.entries(evaluationState.recipeSources).filter(([path]) => evaluationState.selected.has(path)))} : {}),
    ...(Object.keys(evaluationState.recipeSettings || {}).length ? {recipe_settings: Object.fromEntries(Object.entries(evaluationState.recipeSettings).filter(([path]) => evaluationState.selected.has(path)))} : {}),
    dataset_yaml: $('evaluationAddDataset').checked ? $('evaluationDataset').value : '',
    output_dir: $('evaluationOutputDir').value.trim(), visibility: $('evaluationVisibility').value,
    shared_group: $('evaluationVisibility').value === 'shared' ? $('evaluationGroup').value.trim() : ''};
}
function renderEvaluationAccess() {
  const tracking = evaluationState.sourceKind === 'existing_runs';
  $('evaluationRun').disabled = !state.runAccess || tracking || !evaluationState.selected.size || evaluationState.removing;
  $('evaluationRunAgain').disabled = !state.runAccess || !evaluationState.id || tracking || !evaluationState.selected.size || evaluationState.removing;
  $('evaluationRemoveBlock').hidden = !evaluationState.id;
  $('evaluationRemoveBlock').disabled = !!evaluationRemovalBusy(evaluationState.run);
  $('evaluationRunAgain').hidden = tracking;
  $('evaluationRunAccess').textContent = tracking
    ? 'Tracks existing jobs with their original recipe snapshots. Open Runs & results to refresh status, view outputs and read logs.'
    : state.runAccess ? 'Review resources and preflight checks before queueing PBS jobs.' : 'You can save blocks here. Running and monitoring evaluations requires an authorized ARE session.';
  if (!state.runAccess) {
    evaluationState.run = null;
    $('evaluationRunDetails').hidden = true;
  }
}
async function loadEvaluations() {
  renderEvaluationAccess();
  if (evaluationState.loading) return;
  if (evaluationState.loaded) { renderEvaluationChoices(); renderEvaluationGallery(); if (evaluationState.pane === 'runs') renderEvaluationRun(); return; }
  evaluationState.loading = true;
  evaluationMessage('Loading evaluation blocks…');
  try {
    if (!state.library) await loadLibrary();
    evaluationState.blocks = (await api('/evaluation-blocks')).blocks;
    evaluationState.loaded = true;
    renderEvaluationBlocks();
    if (!state.evaluationDirty && evaluationState.blocks.length) selectEvaluation(evaluationState.blocks[0], true);
    else if (!state.evaluationDirty) newEvaluation();
    evaluationMessage('');
  } catch (error) { evaluationMessage(error.message, true); }
  finally { evaluationState.loading = false; }
}
function renderEvaluationBlocks() {
  $('evaluationBlocks').innerHTML = evaluationState.blocks.map(block => `<button type="button" class="evaluation-block ${block.id === evaluationState.id ? 'active' : ''}" data-block="${escapeHtml(block.id)}"><strong>${escapeHtml(block.name)}</strong><small>${block.recipe_paths.length} recipes · ${block.visibility === 'shared' ? 'Shared outputs' : 'Private outputs'}</small>${block.release_label ? `<small>${escapeHtml(block.release_label)}</small>` : ''}</button>`).join('') || '<p class="hint">Save your first block, or start with a release test.</p>';
}
function evaluationCanReplace() {
  return !state.evaluationDirty || window.confirm('Discard unsaved changes to this evaluation block?');
}
function selectEvaluation(block, replaceHistory = false) {
  state.evaluationRecipe = null;
  state.resultRecipe = null;
  $('evaluationRecipeContext').hidden = true;
  $('recipeComparison').innerHTML = '<option value="opened">Recipe when opened</option>';
  evaluationState.version++;
  evaluationState.id = block.id || null;
  evaluationState.sourceKind = block.source_kind || 'library';
  evaluationState.recipeSources = block.recipe_sources || {};
  evaluationState.recipeSettings = block.recipe_settings || {};
  evaluationState.run = null;
  evaluationState.selected = new Set(block.recipe_paths || []);
  for (const [id, key] of [['evaluationName','name'],['evaluationDescription','description'],['evaluationReleaseLabel','release_label'],['evaluationDataset','dataset_yaml'],['evaluationOutputDir','output_dir'],['evaluationVisibility','visibility'],['evaluationGroup','shared_group']]) $(id).value = block[key] || (key === 'visibility' ? 'private' : '');
  $('evaluationAddDataset').checked = !!block.dataset_yaml;
  $('evaluationRecipeSearch').value = '';
  $('evaluationGallerySearch').value = '';
  const unique = new Set(uniqueLibraryRecipes(state.library || []).map(item => item.path));
  $('evaluationIncludeCopies').checked = [...evaluationState.selected].some(path => !unique.has(path));
  $('evaluationPreviewDetails').hidden = true;
  $('evaluationRunDetails').hidden = true;
  state.evaluationDirty = false;
  evaluationPane(evaluationState.sourceKind === 'existing_runs' ? 'runs' : block.id ? 'gallery' : 'definition', true, replaceHistory);
  renderEvaluationFields(); renderEvaluationChoices(); renderEvaluationBlocks(); renderEvaluationAccess();
}
function newEvaluation(release = false) {
  if (!evaluationCanReplace()) return;
  selectEvaluation({name: release ? 'ESMValTool release test' : '',
    description: release ? 'Test every recipe path in the loaded ESMValTool library.' : '',
    recipe_paths: release ? (state.library || []).map(item => item.path) : [],
    output_dir: $('work_dir').value, visibility: 'private'});
  state.evaluationDirty = release;
  $('evaluationName').focus();
}
function renderEvaluationFields() {
  const tracking = evaluationState.sourceKind === 'existing_runs';
  for (const id of ['evaluationName','evaluationDescription','evaluationReleaseLabel','evaluationVisibility',
    'evaluationOutputDir','evaluationGroup','evaluationAddDataset','evaluationDataset','evaluationIncludeCopies',
    'evaluationSelectMatching','evaluationClearRecipes','evaluationSave','evaluationDuplicate']) $(id).disabled = tracking;
  const shared = $('evaluationVisibility').value === 'shared';
  $('evaluationGroupLabel').hidden = !shared;
  $('evaluationGroup').required = shared;
  $('evaluationDatasetFields').hidden = !$('evaluationAddDataset').checked;
  $('evaluationDataset').required = $('evaluationAddDataset').checked;
  $('evaluationOutputHint').textContent = shared
    ? 'Choose an existing project directory accessible to your Unix group. New runs are group-readable; existing directory permissions are unchanged.'
    : 'New run directories are readable only by your account, even when the parent directory is shared.';
}
function evaluationChoices() {
  if (evaluationState.sourceKind === 'existing_runs') {
    const query = $('evaluationRecipeSearch').value.toLowerCase().trim();
    return [...evaluationState.selected].map(path => ({path, title: 'Saved submitted recipe'}))
      .filter(item => item.path.toLowerCase().includes(query));
  }
  const library = state.library || [];
  const items = $('evaluationIncludeCopies').checked ? [...library] : uniqueLibraryRecipes(library);
  const paths = new Set(items.map(item => item.path));
  for (const path of evaluationState.selected) if (!paths.has(path)) {
    items.push(library.find(item => item.path === path) || {path, title: evaluationState.recipeSources?.[path] ? 'Saved campaign recipe' : 'Recipe unavailable in the current library'});
  }
  const query = $('evaluationRecipeSearch').value.toLowerCase().trim();
  return items.filter(item => `${item.title || ''} ${item.path}`.toLowerCase().includes(query));
}
function renderEvaluationChoices() {
  const items = evaluationChoices();
  $('evaluationSelectionCount').textContent = `${evaluationState.selected.size} selected · ${items.length} shown`;
  $('evaluationRecipeChoices').innerHTML = items.map(item => `<article class="evaluation-recipe-card ${evaluationState.selected.has(item.path) ? 'selected' : ''}">${recipeCardMarkup(item)}<div class="evaluation-actions"><button class="button ghost small-button" type="button" data-evaluation-code-path="${escapeHtml(item.path)}">Diagnostic code</button></div><label class="evaluation-recipe-choice"><input type="checkbox" data-evaluation-recipe="${escapeHtml(item.path)}" ${evaluationState.selected.has(item.path) ? 'checked' : ''} ${evaluationState.sourceKind === 'existing_runs' ? 'disabled' : ''}><span>Include in block<small>${escapeHtml(item.path)}</small></span></label></article>`).join('') || '<p class="hint">No matching recipes.</p>';
  if (evaluationState.pane === 'definition' && state.view === 'evaluations') observeGalleryFigures($('evaluationRecipeChoices'), $('evaluationRecipeChoices'), evaluationState);
  const previous = $('evaluationPreviewRecipe').value;
  $('evaluationPreviewRecipe').innerHTML = [...evaluationState.selected].map(path => `<option value="${escapeHtml(path)}">${escapeHtml(path)}</option>`).join('');
  if (evaluationState.selected.has(previous)) $('evaluationPreviewRecipe').value = previous;
  $('evaluationPreview').disabled = !evaluationState.selected.size || evaluationState.sourceKind === 'existing_runs';
  renderEvaluationAccess();
}
function evaluationLibraryItem(path) {
  return (state.library || []).find(item => item.path === path) || {path, name: path.split('/').pop()};
}
function evaluationCardItem(path, job = null, latest = false) {
  const item = evaluationLibraryItem(path);
  if (!state.runAccess || (!job && !(latest && evaluationState.id))) return item;
  return {...item, figure: {...item.figure, jobId: job?.id,
    blockId: latest ? evaluationState.id : null, recipePath: path}};
}
function renderEvaluationGallery() {
  const query = $('evaluationGallerySearch').value.toLowerCase().trim();
  const items = [...evaluationState.selected].map(evaluationLibraryItem)
    .filter(item => `${item.path} ${item.title || ''}`.toLowerCase().includes(query));
  $('evaluationGallerySummary').textContent = `${items.length} of ${evaluationState.selected.size} recipes · Open a card for its pipeline, YAML, changes and run history.`;
  $('evaluationRecipeGallery').innerHTML = items.map(item => `<article class="evaluation-recipe-card">${recipeCardMarkup(evaluationCardItem(item.path, null, true))}<p class="evaluation-card-path">${escapeHtml(item.path)}</p><div class="evaluation-actions"><button class="button ghost small-button" type="button" data-evaluation-code-path="${escapeHtml(item.path)}">Diagnostic code</button><button class="button danger small-button" type="button" data-evaluation-remove-recipe="${escapeHtml(item.path)}" aria-label="Remove ${escapeHtml(item.path)} from block" ${evaluationState.removing ? 'disabled' : ''}>Remove from block</button></div></article>`).join('') || '<p class="hint">No recipes to show. Edit the selection to add recipes, or clear your search.</p>';
  $('evaluationEditSelection').hidden = evaluationState.sourceKind === 'existing_runs';
  if (evaluationState.pane === 'gallery' && state.view === 'evaluations') observeGalleryFigures($('evaluationRecipeGallery'), $('evaluationsTab'), evaluationState);
}
function evaluationVersionKey(run) { return `${run.id}:${run.index}`; }
function evaluationVersionLabel(run) {
  return `${new Date(run.created_at).toLocaleString()}${run.release_label ? ' · ' + run.release_label : ''} · ${evaluationLabels[run.status] || run.status} · ${run.id}`;
}
async function openEvaluationRecipe(path, snapshot = null, tab = state.runAccess && evaluationState.sourceKind === 'existing_runs' ? 'results' : 'about', previousContext = null) {
  const request = state.libraryRequest = (state.libraryRequest || 0) + 1;
  const version = evaluationState.version, current = state.yaml;
  const context = previousContext ? {...previousContext, path} : {
    blockId: evaluationState.id, blockName: $('evaluationName').value || 'Unsaved evaluation',
    sourceKind: evaluationState.sourceKind, datasetYaml: evaluationDefinition().dataset_yaml,
    paths: [...evaluationState.selected],
    pane: evaluationState.pane, path,
  };
  // A definition card may be opened before it is included in the block.
  if (!context.paths.includes(path)) context.paths = [...context.paths, path];
  state.openingRequest = request;
  $('recipeLoading').hidden = false;
  $('recipeWorkspace').setAttribute('aria-busy', 'true');
  const isCurrent = () => request === state.libraryRequest && version === evaluationState.version;
  try {
    let history = [];
    if (state.runAccess && context.blockId) {
      const result = await api(`/evaluation-blocks/${context.blockId}/recipe-history?${new URLSearchParams({recipe_path: path})}`);
      history = result.runs;
    }
    if (!snapshot && previousContext?.snapshot && previousContext.path !== path) {
      snapshot = history.find(run => run.id === previousContext.snapshot.id);
      if (!snapshot) throw Error('This recipe is not part of the selected evaluation run. Return to the block to choose another run.');
    }
    if (!snapshot && (runTabs.includes(tab) || context.sourceKind === 'existing_runs')) {
      snapshot = history.find(run => run.job) || (context.sourceKind === 'existing_runs' ? history.find(run => run.prepared_sha256) : null);
    }
    if (snapshot) snapshot = history.find(run => evaluationVersionKey(run) === evaluationVersionKey(snapshot)) || snapshot;
    context.history = history; context.snapshot = snapshot;
    if ((snapshot && !snapshot.prepared_sha256) || (!snapshot && context.sourceKind === 'existing_runs')) {
      if (!isCurrent()) return false;
      state.resultRecipe = context;
      setTab(runTabs.includes(tab) ? tab : 'results', 'recipe-results');
      if (snapshot?.job) await selectJob(snapshot.job.id, snapshot.job);
      $('recipeTitle').focus();
      return true;
    }
    if (!isCurrent() || !canReplaceRecipe()) return false;
    const result = snapshot
      ? await api(`/evaluation-runs/${snapshot.id}/items/${snapshot.index}/recipe`)
      : await post('/evaluation-blocks/preview', {recipe_path: path, dataset_yaml: context.datasetYaml, recipe_source: evaluationState.recipeSources?.[path]});
    if (!isCurrent() || (state.yaml !== current && !canReplaceRecipe())) return false;
    setRecipe(result.yaml, path, false, result.library_info, false, path, {}, null);
    state.recipeBaseline = result.original_yaml ?? result.yaml;
    state.evaluationRecipe = context;
    setTab(tab, 'editor');
    renderEvaluationRecipeContext();
    if (snapshot?.job && runTabs.includes(tab)) await selectJob(snapshot.job.id, snapshot.job);
    $('recipeTitle').focus();
    return true;
  } catch (error) { if (isCurrent()) toast(error.message, true); return false; }
  finally {
    if (state.openingRequest === request) {
      state.openingRequest = null; $('recipeLoading').hidden = true;
      $('recipeWorkspace').removeAttribute('aria-busy');
    }
  }
}
function renderEvaluationRecipeContext() {
  const context = activeEvaluationRecipe();
  $('evaluationRecipeContext').hidden = !context || runTabs.includes(activeRunTab());
  $('evaluationRecipeBack').hidden = !context;
  $('recipeGalleryBack').hidden = !!context;
  if (!context) return;
  $('evaluationRecipeBack').textContent = `← Back to ${context.blockName}`;
  renderEvaluationSidebar();
  const versions = context.history.map(run => `<option value="${escapeHtml(evaluationVersionKey(run))}" ${run.prepared_sha256 ? '' : 'disabled'}>${escapeHtml(evaluationVersionLabel(run))}${run.prepared_sha256 ? '' : ' · No snapshot'}</option>`).join('');
  $('evaluationRecipeVersionNote').textContent = `${context.snapshot ? 'Recipe saved for ' + evaluationVersionLabel(context.snapshot) : 'Current block recipe'}. Edits are a working copy; use Save as to keep them.`;
  $('evaluationCurrentRecipe').hidden = !context.snapshot || context.sourceKind === 'existing_runs';
  if (state.comparisonContext === context) return;
  state.comparisonContext = context;
  $('recipeComparison').innerHTML = `<option value="opened">${context.snapshot ? 'Snapshot when opened' : 'Library recipe before block dataset'}</option><option value="library">Current library recipe</option>${versions}`;
  const currentIndex = context.history.findIndex(run => context.snapshot && evaluationVersionKey(run) === evaluationVersionKey(context.snapshot));
  const previous = currentIndex >= 0 ? context.history.slice(currentIndex + 1).find(run => run.prepared_sha256) : null;
  $('recipeComparison').value = previous ? evaluationVersionKey(previous) : 'opened';
}
function renderEvaluationSidebar() {
  const context = activeEvaluationRecipe();
  if (!context) return;
  if (state.sidebarBlock !== context.blockId) {
    state.sidebarBlock = context.blockId;
    $('blockRecipeSearch').value = '';
  }
  $('blockSidebarName').textContent = context.blockName;
  const query = $('blockRecipeSearch').value.trim().toLowerCase();
  const items = [...new Set(context.paths)].map(evaluationLibraryItem)
    .filter(item => `${item.path} ${item.title || ''}`.toLowerCase().includes(query));
  $('blockRecipeCount').textContent = `${items.length} / ${new Set(context.paths).size}`;
  $('blockRecipeList').innerHTML = items.map(item => `<button type="button" class="recipe-entry ${item.path === context.path ? 'active' : ''}" data-block-recipe="${escapeHtml(item.path)}" ${item.path === context.path ? 'aria-current="page"' : ''}><span class="recipe-entry-name">${escapeHtml(item.title || item.name)}</span><span class="recipe-entry-group">${escapeHtml(item.path)}</span></button>`).join('') || '<p class="empty">No recipes in this block match your search.</p>';
}
async function renderRecipeChanges() {
  const request = state.comparisonRequest = (state.comparisonRequest || 0) + 1;
  const source = state.yaml, version = state.recipeVersion;
  const selected = $('recipeComparison').value;
  const context = state.evaluationRecipe;
  const current = () => request === state.comparisonRequest && version === state.recipeVersion && source === state.yaml && selected === $('recipeComparison').value;
  $('recipeChanges').textContent = '';
  $('recipeChangesStatus').textContent = 'Comparing recipe YAML…';
  try {
    let original = state.recipeBaseline;
    if (selected === 'library') original = (await api('/recipes/' + state.libraryPath.split('/').map(encodeURIComponent).join('/'))).yaml;
    else if (selected !== 'opened') {
      const run = context?.history.find(run => evaluationVersionKey(run) === selected);
      if (!run) throw Error('Select an available recipe version.');
      original = (await api(`/evaluation-runs/${run.id}/items/${run.index}/recipe`)).yaml;
    }
    const result = await post('/recipe-diff', {original, yaml: source});
    if (!current()) return;
    $('recipeChangesStatus').textContent = result.diff ? 'Removed lines start with −; added lines start with +.' : 'No YAML differences from the selected version.';
    $('recipeChanges').innerHTML = result.diff.split('\n').map(line => `<span class="${line.startsWith('+') ? 'diff-added' : line.startsWith('-') ? 'diff-removed' : ''}">${escapeHtml(line)}\n</span>`).join('');
  } catch (error) { if (current()) $('recipeChangesStatus').textContent = error.message; }
}
async function saveEvaluation() {
  if (evaluationState.sourceKind === 'existing_runs' || evaluationState.removing) return null;
  if (!$('evaluationForm').reportValidity()) return null;
  $('evaluationSave').disabled = true;
  const body = evaluationDefinition();
  const version = evaluationState.version;
  try {
    const block = await post('/evaluation-blocks' + (evaluationState.id ? '/' + evaluationState.id : ''), body);
    evaluationState.blocks = [...evaluationState.blocks.filter(item => item.id !== block.id), block].sort((a,b) => a.name.localeCompare(b.name));
    if (version === evaluationState.version) {
      evaluationState.id = block.id;
      state.evaluationDirty = JSON.stringify(body) !== JSON.stringify(evaluationDefinition());
      renderEvaluationBlocks(); renderEvaluationAccess();
      evaluationMessage(`Saved ${block.name} with ${block.recipe_paths.length} recipes.`);
    }
    return block;
  } catch (error) { evaluationMessage(error.message, true); return null; }
  finally { $('evaluationSave').disabled = false; }
}
function renderEvaluationRemoval() {
  renderEvaluationAccess(); renderEvaluationGallery(); renderEvaluationRun();
}
async function removeEvaluationBlock() {
  const id = evaluationState.id;
  if (!id || evaluationState.removing || state.batchBusy) return;
  const block = evaluationState.blocks.find(block => block.id === id);
  if (!window.confirm(`Remove evaluation block "${block?.name || $('evaluationName').value}" and all its evaluation run history?${state.evaluationDirty ? '\nUnsaved block changes will be discarded.' : ''}\nPBS jobs, output files and shared copies will be kept.`)) return;
  evaluationState.removing = true; evaluationState.version++; renderEvaluationRemoval();
  try {
    await api(`/evaluation-blocks/${id}`, {method: 'DELETE'});
    evaluationState.blocks = evaluationState.blocks.filter(block => block.id !== id);
    if (evaluationState.id === id) {
      selectEvaluation(evaluationState.blocks[0] || {name: '', recipe_paths: [], output_dir: $('work_dir').value, visibility: 'private'}, true);
      evaluationMessage('Evaluation block and its run history removed.');
    } else renderEvaluationBlocks();
  } catch (error) { evaluationMessage(error.message, true); }
  finally { evaluationState.removing = false; renderEvaluationRemoval(); }
}
async function removeEvaluationRecipe(path) {
  if (!evaluationState.selected.has(path) || evaluationState.removing) return;
  if (!window.confirm(`Remove "${path}" from this block?\nExisting evaluation runs, library files and output files will be kept.`)) return;
  const id = evaluationState.id;
  const saved = evaluationState.blocks.find(block => block.id === id)?.recipe_paths.includes(path);
  if (!saved) {
    evaluationState.selected.delete(path); state.evaluationDirty = true;
    renderEvaluationChoices(); renderEvaluationGallery();
    evaluationMessage('Recipe removed from the selection. Save the block to keep this change.');
    return;
  }
  evaluationState.removing = true; evaluationState.version++; renderEvaluationRemoval();
  try {
    const block = await api(`/evaluation-blocks/${id}/recipes?${new URLSearchParams({recipe_path: path})}`, {method: 'DELETE'});
    evaluationState.blocks = evaluationState.blocks.map(item => item.id === id ? block : item);
    if (evaluationState.id === id) {
      evaluationState.selected.delete(path);
      const definition = evaluationDefinition();
      state.evaluationDirty = evaluationState.sourceKind !== 'existing_runs' && JSON.stringify(definition) !== JSON.stringify(Object.fromEntries(Object.keys(definition).map(key => [key, block[key]])));
      $('evaluationPreviewDetails').hidden = true;
      renderEvaluationChoices();
      evaluationMessage('Recipe removed from the block. Existing runs are unchanged.');
    }
    renderEvaluationBlocks();
  } catch (error) { evaluationMessage(error.message, true); }
  finally { evaluationState.removing = false; renderEvaluationRemoval(); }
}
function evaluationRemovalBusy(run) {
  return evaluationState.removing || state.batchBusy || run?.submission_active || run?.items.some(item => item.phase === 'checking');
}
async function removeEvaluationRun(index = null) {
  const run = evaluationState.run;
  if (!run || !state.runAccess || evaluationRemovalBusy(run)) return;
  const item = index === null ? null : run.items.find(item => item.index === index);
  if (index !== null && !item) return;
  const prompt = item ? `Remove "${item.path}" from this evaluation run?\nThe block's recipe selection and other runs will be kept.`
    : `Remove evaluation run ${run.id} from "${run.block.name}"?\nThe block and its other runs will be kept.`;
  if (!window.confirm(`${prompt}\nPBS jobs, output files and shared copies will be kept.`)) return;
  evaluationState.removing = true;
  const version = ++evaluationState.version;
  renderEvaluationRemoval();
  try {
    const updated = await api(`/evaluation-runs/${run.id}${item ? '/items/' + index : ''}`, {method: 'DELETE'});
    if (version !== evaluationState.version || evaluationState.run?.id !== run.id) return;
    evaluationState.run = item ? updated : null;
    if (!item) await loadEvaluationHistory();
    evaluationMessage(item ? 'Recipe removed from this run.' : 'Evaluation run removed.');
  } catch (error) { evaluationMessage(error.message, true); }
  finally { evaluationState.removing = false; renderEvaluationRemoval(); }
}
function evaluationRemoveItemButton(item, run) {
  return `<button class="button danger small-button" type="button" data-evaluation-remove-item="${item.index}" aria-label="Remove ${escapeHtml(item.path)} from this run" ${evaluationRemovalBusy(run) ? 'disabled' : ''}>Remove from run</button>`;
}
function evaluationPane(pane, reload = true, replaceHistory = false) {
  evaluationState.pane = pane;
  clearGalleryFigures(evaluationState);
  const runs = pane === 'runs';
  $('evaluationForm').hidden = pane !== 'definition';
  $('evaluationGalleryPanel').hidden = pane !== 'gallery';
  $('evaluationHistoryPanel').hidden = !runs;
  $('evaluationDefinitionTab').setAttribute('aria-pressed', String(pane === 'definition'));
  $('evaluationGalleryTab').setAttribute('aria-pressed', String(pane === 'gallery'));
  $('evaluationRunsTab').setAttribute('aria-pressed', String(runs));
  if (runs) {
    if (reload || !evaluationState.run) loadEvaluationHistory();
    else renderEvaluationRun();
  }
  if (pane === 'gallery') renderEvaluationGallery();
  if (pane === 'definition') renderEvaluationChoices();
  if (state.view === 'evaluations') recordNavigation(replaceHistory);
}
async function loadEvaluationHistory(preferred) {
  if (!state.runAccess || !evaluationState.id) {
    $('evaluationHistory').innerHTML = '<option>Save a block and open an authorized ARE session to see runs.</option>';
    return;
  }
  const id = evaluationState.id; const version = evaluationState.version;
  try {
    const data = await api(`/evaluation-blocks/${id}/runs`);
    if (id !== evaluationState.id || version !== evaluationState.version) return;
    const selection = preferred || evaluationState.run?.id || data.runs[0]?.id;
    $('evaluationHistory').innerHTML = data.runs.map(run => `<option value="${escapeHtml(run.id)}">${escapeHtml(new Date(run.created_at).toLocaleString())}${run.release_label ? ` · ${escapeHtml(run.release_label)}` : ''} · ${escapeHtml(run.id)}</option>`).join('') || '<option value="">No evaluation runs yet</option>';
    if (data.runs.some(run => run.id === selection)) { $('evaluationHistory').value = selection; await loadEvaluationRun(selection); }
    else { evaluationState.run = null; renderEvaluationRun(); }
  } catch (error) { evaluationMessage(error.message, true); }
}
async function loadEvaluationRun(id) {
  const version = ++evaluationState.version;
  try {
    const run = await api(`/evaluation-runs/${id}`);
    if (version !== evaluationState.version || run.block_id !== evaluationState.id) return;
    evaluationState.run = run; evaluationState.page = 0; renderEvaluationRun();
  } catch (error) { evaluationMessage(error.message, true); }
}
function evaluationVisibleItems() {
  const filter = $('evaluationResultFilter').value;
  const items = (evaluationState.run?.items || []).filter(item => !filter || item.status === filter);
  const pages = Math.max(1, Math.ceil(items.length / 25));
  evaluationState.page = Math.min(evaluationState.page, pages - 1);
  return {items, pages, visible: items.slice(evaluationState.page * 25, (evaluationState.page + 1) * 25)};
}
function evaluationCountsMarkup(total, counts) {
  return [['total','Recipes'],['passed','Passed'],['failed','Failed'],['blocked','Blocked'],['active','Active'],
    ...['ready','not_run','checking','unknown','submission_unknown','cancelled'].filter(key => counts[key]).map(key => [key,evaluationLabels[key]])]
    .map(([key,label]) => `<div class="evaluation-count"><strong>${key === 'total' ? total : counts[key] || 0}</strong>${escapeHtml(label)}</div>`).join('');
}
function renderEvaluationRun() {
  const run = evaluationState.run;
  $('evaluationRunDetails').hidden = !run;
  $('evaluationRemoveRun').hidden = !run;
  $('evaluationRemoveRun').disabled = !run || evaluationRemovalBusy(run);
  if (typeof renderEvaluationSharing === 'function') renderEvaluationSharing(run);
  if (!run) return;
  const counts = run.counts;
  const tracking = run.block.source_kind === 'existing_runs';
  $('evaluationRunContext').textContent = `${run.block.name}${run.block.release_label ? ` · ${run.block.release_label}` : ''} · ${new Date(run.created_at).toLocaleString()} · ${run.block.visibility === 'shared' ? 'Shared with ' + run.block.shared_group : 'Private'} · ${run.block.output_dir}${run.block.dataset_yaml ? ' · Dataset added to recipe snapshots' : ''}`;
  $('evaluationRunCounts').innerHTML = evaluationCountsMarkup(run.total, counts);
  const pending = run.items.filter(item => ['pending','checking'].includes(item.phase));
  $('evaluationCheckRemaining').hidden = tracking || !pending.length;
  $('evaluationQueueReady').hidden = tracking;
  $('evaluationCheckRemaining').disabled = state.batchBusy || run.submission_active || evaluationState.removing;
  $('evaluationQueueReady').disabled = !counts.ready || pending.length > 0 || run.submission_active || state.batchBusy || evaluationState.removing;
  $('evaluationQueueReady').textContent = `Queue ${counts.ready} ready ${counts.ready === 1 ? 'recipe' : 'recipes'}`;
  $('evaluationStopQueue').hidden = !run.submission_active;
  $('evaluationStopQueue').disabled = run.stop_requested;
  $('evaluationRefreshAll').disabled = evaluationState.refreshing;
  $('evaluationProgress').textContent = tracking ? run.block.description || 'Tracking existing submitted jobs.' : run.submission_active
    ? 'Submitting in the ARE session. You may close this browser tab; keep the ARE session running. Stopping further submissions does not cancel queued PBS jobs.'
    : counts.submission_unknown ? 'A submission was interrupted or uncertain. Check its run directory and qstat before starting another run. Studio will not retry that recipe automatically.'
    : pending.length ? `${pending.length} recipes still need preflight checks. No unchecked recipe can be queued.`
    : `${counts.ready} ready to queue · ${counts.blocked} blocked before submission. Statuses refresh while this panel is visible.`;
  const {items,pages,visible} = evaluationVisibleItems();
  $('evaluationResultsPage').textContent = `${items.length} recipes · Page ${evaluationState.page + 1} of ${pages}`;
  $('evaluationResultsPrevious').disabled = !evaluationState.page;
  $('evaluationResultsNext').disabled = evaluationState.page + 1 >= pages;
  $('evaluationResultRows').innerHTML = visible.map(item => `<tr><td><button class="evaluation-recipe-link" type="button" data-evaluation-open="${item.index}" ${item.prepared_sha256 ? '' : 'disabled'}>${escapeHtml(item.path)}</button><small>${escapeHtml(item.job?.job_id || '')}</small></td><td><span class="monitor-state ${escapeHtml(item.status)}">${escapeHtml(evaluationLabels[item.status])}</span><small>${escapeHtml(item.job?.last_status?.checked_at ? 'Checked ' + new Date(item.job.last_status.checked_at).toLocaleString() : '')}</small></td><td>${item.error ? `<p class="batch-error">${escapeHtml(item.error)}</p>` : ''}<details><summary>Checks, resources &amp; destination</summary><p>${escapeHtml(resourceSummary(item.settings))}</p><p>${escapeHtml(item.job?.remote_dir || `${run.block.output_dir}/${item.run_id}`)}</p><p>Recipe SHA-256: ${escapeHtml(item.prepared_sha256 || 'Not prepared')}</p>${(item.checks || []).map(check => `<p>${escapeHtml(check.level)} · ${escapeHtml(check.label)}: ${escapeHtml(check.detail)}</p>`).join('')}</details></td><td><div class="monitor-actions"><button class="button ghost small-button" type="button" data-evaluation-code="${item.index}">Diagnostic code</button>${item.job ? `<button class="button subtle small-button" type="button" data-evaluation-job="${escapeHtml(item.job.id)}" data-destination="results">Results</button><button class="button ghost small-button" type="button" data-evaluation-job="${escapeHtml(item.job.id)}" data-destination="logs">Logs</button>` : ''}${item.prepared_sha256 ? `<button class="button ghost small-button" type="button" data-evaluation-source="${item.index}">Download YAML</button>` : ''}${evaluationRemoveItemButton(item, run)}</div></td></tr>`).join('');
  $('evaluationResultTable').hidden = evaluationState.resultView !== 'table';
  $('evaluationRunGallery').hidden = evaluationState.resultView !== 'gallery';
  $('evaluationResultsGallery').setAttribute('aria-pressed', String(evaluationState.resultView === 'gallery'));
  $('evaluationResultsTable').setAttribute('aria-pressed', String(evaluationState.resultView === 'table'));
  $('evaluationRunGallery').innerHTML = visible.map(item => `<article class="evaluation-recipe-card">${recipeCardMarkup(evaluationCardItem(item.path, item.job))}<div class="evaluation-card-result"><span class="monitor-state ${escapeHtml(item.status)}">${escapeHtml(evaluationLabels[item.status])}</span><p class="evaluation-card-path">${escapeHtml(item.path)}</p>${item.error ? `<p class="batch-error">${escapeHtml(item.error)}</p>` : ''}<div class="evaluation-actions"><button class="button ghost small-button" type="button" data-evaluation-code="${item.index}">Diagnostic code</button>${item.prepared_sha256 ? `<button class="button subtle small-button" type="button" data-evaluation-open="${item.index}" data-evaluation-tab="yaml">View YAML</button>` : '<span class="hint">No saved snapshot</span>'}${item.job ? `<button class="button subtle small-button" type="button" data-evaluation-job="${escapeHtml(item.job.id)}" data-destination="results">Results</button><button class="button ghost small-button" type="button" data-evaluation-job="${escapeHtml(item.job.id)}" data-destination="logs">Logs</button>` : ''}${evaluationRemoveItemButton(item, run)}</div></div></article>`).join('') || '<p class="hint">No recipes match this result filter.</p>';
  if (evaluationState.pane === 'runs' && state.view === 'evaluations') {
    if (evaluationState.resultView === 'gallery') observeGalleryFigures($('evaluationRunGallery'), $('evaluationsTab'), evaluationState);
    else clearGalleryFigures(evaluationState);
  }
}
async function openEvaluationReview() {
  if (!state.runAccess || state.batchBusy || evaluationState.sourceKind === 'existing_runs') return;
  if (!evaluationState.selected.size) { evaluationMessage('Select at least one recipe before starting a run.', true); return; }
  if (!state.monitorUser) await checkMonitorAccess();
  if (!state.monitorUser) return;
  const block = await saveEvaluation();
  if (!block) return;
  restoreEvaluationWorkDir();
  const originalWorkDir = $('work_dir').value;
  openMonitorBatch(block.recipe_paths);
  state.runBatch.evaluationBlock = block;
  const saved = Object.values(block.recipe_settings || {});
  if (saved.length && saved.every(value => value.project === saved[0].project)) $('project').value = saved[0].project;
  for (const item of state.runBatch.items) {
    item.savedSettings = block.recipe_settings?.[item.path];
    item.yaml = block.recipe_sources?.[item.path];
  }
  state.runBatch.originalWorkDir = originalWorkDir;
  $('work_dir').value = block.output_dir; $('work_dir').readOnly = true;
  $('runTitle').textContent = 'Review evaluation: ' + block.name;
  $('batchHint').textContent = 'Each recipe uses a saved YAML snapshot and gets one PBS job. Blocked recipes remain in the report; only ready recipes are queued. Submission continues in the ARE session if this browser tab closes.';
  renderBatch();
}
function renderEvaluationBatch() {
  const batch = state.runBatch;
  $('batchSummary').textContent = `${batch.evaluationBlock.name} · ${batch.items.length} recipes · ${batch.evaluationBlock.visibility === 'shared' ? 'Shared with ' + batch.evaluationBlock.shared_group : 'Private outputs'} · ${batch.evaluationBlock.output_dir}`;
  $('batchRecipes').innerHTML = batch.items.map(item => `<div class="batch-item"><div><strong>${escapeHtml(item.path)}</strong><span>${escapeHtml(item.status || 'Not checked')}</span><p>${escapeHtml(resourceSummary(item.reviewedSettings || batchItemSettings(item)))}</p>${item.savedSettings ? `<p>Saved settings · Project: ${escapeHtml(item.savedSettings.project)} · Runtime: ${escapeHtml(item.savedSettings.analysis3_module)} · Config: ${escapeHtml(item.savedSettings.config_dir)} · Adapter: ${escapeHtml(item.savedSettings.moppy_source)}</p>` : ''}${item.error ? `<p class="batch-error">${escapeHtml(item.error)}</p>` : ''}${preflightDetails(item.checks || [])}</div></div>`).join('');
}
async function checkEvaluationRecipes(run, onItem = () => {}) {
  const pending = run.items.filter(item => ['pending','checking'].includes(item.phase));
  let next = 0;
  await Promise.all(Array.from({length: Math.min(3,pending.length)}, async () => {
    while (next < pending.length && !state.batchStop) {
      const item = pending[next++];
      const checked = await post(`/evaluation-runs/${run.id}/items/${item.index}/check`, {});
      onItem(checked);
    }
  }));
  return api(`/evaluation-runs/${run.id}`);
}
async function submitEvaluationBatch() {
  const batch = state.runBatch;
  if (!batch || batch.closed || state.batchBusy || state.resourcesLoading) return;
  const queue = state.reviewSignature && state.reviewSignature === reviewSignature();
  state.batchStop = false; setBatchBusy(true);
  try {
    if (queue) {
      const run = await post(`/evaluation-runs/${batch.evaluationRunId}/queue`, {});
      $('runModal').hidden = true;
      restoreEvaluationWorkDir();
      batch.closed = true;
      evaluationState.run = run;
      setView('evaluations'); evaluationPane('runs');
      await loadEvaluationHistory(run.id);
      toast('Evaluation submission started.');
    } else {
      clearRunReview();
      const run = await post(`/evaluation-blocks/${batch.evaluationBlock.id}/runs`, {settings: settings(), recipe_settings: Object.fromEntries(batch.items.map(item => [item.path, batchItemSettings(item)]))});
      batch.evaluationRunId = run.id;
      const update = item => {
        Object.assign(batch.items[item.index], {status: evaluationLabels[item.status], error: item.error, checks: item.checks, reviewedSettings: item.settings});
        renderBatch();
      };
      run.items.forEach(update);
      $('batchProgress').textContent = 'Checking the saved recipe snapshots. No jobs submitted.';
      const checked = await checkEvaluationRecipes(run, item => {
        update(item);
        $('batchProgress').textContent = `${batch.items.filter(item => item.checks?.length || item.error).length} of ${batch.items.length} checked. No jobs submitted.`;
      });
      checked.items.forEach(update);
      evaluationState.run = checked;
      if (!state.batchStop && !checked.counts.not_run && !checked.counts.checking && checked.counts.ready) {
        state.reviewSignature = reviewSignature();
        $('submitButton').textContent = `Queue ${checked.counts.ready} ready jobs ↗`;
      }
      $('batchProgress').textContent = `${checked.counts.ready} ready · ${checked.counts.blocked} blocked · ${checked.counts.not_run + checked.counts.checking} still need checks. Only ready recipes will be queued; every recipe remains in this run's report.`;
    }
  } catch (error) { $('submitError').textContent = error.message; $('submitError').hidden = false; }
  finally { setBatchBusy(false); }
}
async function refreshEvaluation(all = false) {
  if (!state.runAccess || !evaluationState.run || evaluationState.refreshing || evaluationState.removing) return;
  evaluationState.refreshing = true;
  const runId = evaluationState.run.id; const version = evaluationState.version;
  $('evaluationRefreshAll').disabled = true;
  try {
    let run = await api(`/evaluation-runs/${runId}`);
    const candidates = run.items.filter(item => item.job && (all || ['active','unknown'].includes(item.status)));
    const selected = all ? candidates : [...candidates.slice(evaluationState.pollOffset), ...candidates.slice(0,evaluationState.pollOffset)].slice(0,25);
    for (let start = 0; start < selected.length; start += 25) {
      run = await post(`/evaluation-runs/${runId}/refresh`, {indices: selected.slice(start,start + 25).map(item => item.index)});
      if (version !== evaluationState.version || evaluationState.run?.id !== runId) return;
      evaluationState.run = run; renderEvaluationRun();
      if (all) $('evaluationProgress').textContent = `Refreshed ${Math.min(start + 25, selected.length)} of ${selected.length} submitted recipes…`;
    }
    if (!all && candidates.length) evaluationState.pollOffset = (evaluationState.pollOffset + 25) % candidates.length;
    if (version === evaluationState.version && evaluationState.run?.id === runId) { evaluationState.run = run; renderEvaluationRun(); }
  } catch (error) { if (version === evaluationState.version) evaluationMessage(error.message, true); }
  finally { evaluationState.refreshing = false; $('evaluationRefreshAll').disabled = false; }
}

$('evaluationNew').addEventListener('click', () => newEvaluation());
$('evaluationRemoveBlock').addEventListener('click', removeEvaluationBlock);
$('evaluationRemoveRun').addEventListener('click', () => removeEvaluationRun());
$('evaluationRelease').addEventListener('click', () => newEvaluation(true));
$('evaluationBlocks').addEventListener('click', event => {
  const button = event.target.closest('[data-block]');
  if (button && evaluationCanReplace()) selectEvaluation(evaluationState.blocks.find(block => block.id === button.dataset.block));
});
$('evaluationForm').addEventListener('input', event => {
  if (!['evaluationRecipeSearch','evaluationIncludeCopies','evaluationPreviewRecipe'].includes(event.target.id)) state.evaluationDirty = true;
});
$('evaluationForm').addEventListener('submit', event => {event.preventDefault(); saveEvaluation();});
for (const id of ['evaluationVisibility','evaluationAddDataset']) $(id).addEventListener('change', renderEvaluationFields);
for (const id of ['evaluationRecipeSearch','evaluationIncludeCopies']) $(id).addEventListener('input', renderEvaluationChoices);
$('evaluationRecipeChoices').addEventListener('change', event => {
  const input = event.target.closest('[data-evaluation-recipe]'); if (!input) return;
  if (evaluationState.sourceKind === 'existing_runs') return;
  if (input.checked) evaluationState.selected.add(input.dataset.evaluationRecipe); else evaluationState.selected.delete(input.dataset.evaluationRecipe);
  state.evaluationDirty = true; renderEvaluationChoices();
});
for (const id of ['evaluationRecipeChoices', 'evaluationRecipeGallery']) $(id).addEventListener('click', event => {
  const code = event.target.closest('[data-evaluation-code-path]');
  if (code) { StudioDiagnosticSources.personal(code.dataset.evaluationCodePath); return; }
  const remove = event.target.closest('[data-evaluation-remove-recipe]');
  if (remove) { removeEvaluationRecipe(remove.dataset.evaluationRemoveRecipe); return; }
  const card = event.target.closest('[data-path]');
  if (card) openEvaluationRecipe(card.dataset.path);
});
$('evaluationGallerySearch').addEventListener('input', renderEvaluationGallery);
$('evaluationGalleryTab').addEventListener('click', () => evaluationPane('gallery'));
$('evaluationEditSelection').addEventListener('click', () => evaluationPane('definition'));
$('evaluationRecipeBack').addEventListener('click', () => {
  const pane = activeEvaluationRecipe()?.pane || 'gallery';
  setView('evaluations'); evaluationPane(pane, false);
});
$('blockRecipeSearch').addEventListener('input', renderEvaluationSidebar);
$('blockRecipeList').addEventListener('click', event => {
  const button = event.target.closest('[data-block-recipe]');
  const context = activeEvaluationRecipe();
  if (button && context) openEvaluationRecipe(button.dataset.blockRecipe, null, undefined, {...context, snapshot: null});
});
$('evaluationCurrentRecipe').addEventListener('click', () => {
  const context = activeEvaluationRecipe();
  if (context) openEvaluationRecipe(context.path, null, 'pipeline', {...context, snapshot: null});
});
$('recipeComparison').addEventListener('change', renderRecipeChanges);
$('refreshRecipeChanges').addEventListener('click', renderRecipeChanges);
for (const [id, view] of [['evaluationResultsGallery', 'gallery'], ['evaluationResultsTable', 'table']]) $(id).addEventListener('click', () => {
  evaluationState.resultView = view; renderEvaluationRun();
});
$('evaluationSelectMatching').addEventListener('click', () => {evaluationChoices().forEach(item => evaluationState.selected.add(item.path)); state.evaluationDirty = true; renderEvaluationChoices();});
$('evaluationClearRecipes').addEventListener('click', () => {evaluationState.selected.clear(); state.evaluationDirty = true; renderEvaluationChoices();});
$('evaluationDuplicate').addEventListener('click', () => {
  const block = evaluationDefinition();
  selectEvaluation({...block, name: block.name + ' (copy)'});
  state.evaluationDirty = true;
});
$('evaluationPreview').addEventListener('click', async () => {
  try {
    const result = await post('/evaluation-blocks/preview', {recipe_path: $('evaluationPreviewRecipe').value, dataset_yaml: evaluationDefinition().dataset_yaml, recipe_source: evaluationState.recipeSources?.[$('evaluationPreviewRecipe').value]});
    $('evaluationPreviewDetails').hidden = false; $('evaluationPreviewDetails').open = true;
    $('evaluationPreviewYaml').textContent = result.yaml;
  } catch (error) {evaluationMessage(error.message, true);}
});
$('evaluationDefinitionTab').addEventListener('click', () => evaluationPane('definition'));
$('evaluationRunsTab').addEventListener('click', () => evaluationPane('runs'));
$('evaluationRun').addEventListener('click', openEvaluationReview);
$('evaluationRunAgain').addEventListener('click', openEvaluationReview);
$('evaluationReloadHistory').addEventListener('click', () => loadEvaluationHistory());
$('evaluationHistory').addEventListener('change', () => {if ($('evaluationHistory').value) loadEvaluationRun($('evaluationHistory').value);});
$('evaluationResultFilter').addEventListener('change', () => {evaluationState.page = 0; renderEvaluationRun();});
for (const [id,step] of [['evaluationResultsPrevious',-1],['evaluationResultsNext',1]]) $(id).addEventListener('click', () => {evaluationState.page += step; renderEvaluationRun();});
$('evaluationRefreshAll').addEventListener('click', () => refreshEvaluation(true));
$('evaluationCheckRemaining').addEventListener('click', async () => {
  const run = evaluationState.run; if (!run || state.batchBusy) return;
  state.batchBusy = true; state.batchStop = false; renderEvaluationRun();
  try { const checked = await checkEvaluationRecipes(run); if (evaluationState.run?.id === run.id) evaluationState.run = checked; }
  catch (error) {evaluationMessage(error.message, true);}
  finally {state.batchBusy = false; renderEvaluationRun();}
});
for (const [id,action] of [['evaluationQueueReady','queue'],['evaluationStopQueue','stop']]) $(id).addEventListener('click', async () => {
  const run = evaluationState.run; if (!run) return;
  $(id).disabled = true;
  try { const updated = await post(`/evaluation-runs/${run.id}/${action}`, {}); if (evaluationState.run?.id === run.id) evaluationState.run = updated; renderEvaluationRun(); }
  catch (error) {evaluationMessage(error.message, true); $(id).disabled = false;}
});
async function openEvaluationResult(event) {
  const run = evaluationState.run;
  if (!run) return;
  const code = event.target.closest('[data-evaluation-code]');
  if (code) {
    const item = run.items.find(item => item.index === Number(code.dataset.evaluationCode));
    if (item) await StudioDiagnosticSources.personal(item.path, {id: run.id, index: item.index, prepared_sha256: item.prepared_sha256});
    return;
  }
  const remove = event.target.closest('[data-evaluation-remove-item]');
  if (remove) { await removeEvaluationRun(Number(remove.dataset.evaluationRemoveItem)); return; }
  const job = event.target.closest('[data-evaluation-job]');
  const open = event.target.closest('[data-evaluation-open]');
  const card = event.target.closest('[data-path]');
  if (job || open || card) {
    const item = run.items.find(item => job ? item.job?.id === job.dataset.evaluationJob : open ? item.index === Number(open.dataset.evaluationOpen) : item.path === card.dataset.path);
    if (!item) return;
    await openEvaluationRecipe(item.path, {id: run.id, index: item.index, created_at: run.created_at, job: item.job, prepared_sha256: item.prepared_sha256, status: item.status}, job?.dataset.destination || open?.dataset.evaluationTab || 'results');
    return;
  }
  const source = event.target.closest('[data-evaluation-source]');
  if (source && evaluationState.run) {
    try {
      const response = await fetch(appUrl(`/api/evaluation-runs/${evaluationState.run.id}/items/${source.dataset.evaluationSource}/source`), {headers: requestHeaders()});
      if (!response.ok) throw Error('Recipe snapshot unavailable');
      const url = URL.createObjectURL(await response.blob()); const link = document.createElement('a');
      link.href = url; link.download = 'evaluation-recipe.yml'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {evaluationMessage(error.message, true);}
  }
}
$('evaluationResultRows').addEventListener('click', openEvaluationResult);
$('evaluationRunGallery').addEventListener('click', openEvaluationResult);
$('evaluationExport').addEventListener('click', () => {
  if (!evaluationState.run) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(evaluationState.run,null,2)], {type:'application/json'}));
  const link = document.createElement('a'); link.href = url; link.download = `evaluation-${evaluationState.run.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url),1000);
});
setInterval(() => {if (!document.hidden && state.view === 'evaluations' && !$('evaluationHistoryPanel').hidden) refreshEvaluation();}, 30000);
