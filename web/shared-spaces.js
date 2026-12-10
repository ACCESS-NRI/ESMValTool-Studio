// Shared results reuse the authenticated figure/file viewer with a separate
// context. They never become jobs in the reader's private run history.
const sharedState = {spaces: [], space: null, results: [], request: 0, spacesRequest: 0, transferRequest: 0, transfer: null, timer: null, block: null, blockPage: 0, pane: 'runs', resultView: 'gallery', detail: false};

function renderEvaluationSpaces() {
  const options = sharedState.spaces.map(space => `<option value="${escapeHtml(space.id)}" title="${escapeHtml(space.path)}">${escapeHtml(space.name)}</option>`).join('');
  $('evaluationSpaceSelect').innerHTML = '<option value="personal">Personal space</option>'
    + (options ? `<optgroup label="Shared spaces">${options}</optgroup>` : '')
    + '<option value="shared">Load a shared space…</option>';
  $('evaluationSpaceSelect').value = state.view === 'shared' ? sharedState.space || 'shared' : 'personal';
  $('forgetSharedSpace').hidden = !sharedState.space;
}

function selectSharedSpace(id) {
  if (sharedState.space === id) return;
  sharedState.request++;
  sharedState.space = id;
  sharedState.results = [];
  sharedState.pane = 'runs'; sharedState.resultView = 'gallery';
  state.sharedResult = null;
  clearSharedBlock();
  if (state.view === 'shared') {
    resetSharedViewer();
    $('resultsViewer').hidden = true;
  }
  $('sharedResults').replaceChildren();
  $('sharedStatus').textContent = 'Load a shared space to browse its published Studio results.';
  if (!id) for (const field of ['sharedSpaceName', 'sharedSpacePath', 'sharedSpaceGroup']) $(field).value = '';
}

function clearSharedBlock() {
  clearGalleryFigures(sharedState);
  sharedState.block = null; sharedState.blockPage = 0;
  sharedState.detail = false;
  $('sharedBlockPanel').hidden = true;
  $('sharedRecipeHeader').hidden = true;
  $('sharedBlockRecipes').replaceChildren();
  $('sharedBlockRows').replaceChildren();
}

function resetSharedViewer() {
  state.outputFiles = [];
  clearOutputPreview(); clearReport(); renderOutputFiles();
  setResultsMode('report');
  $('outputsSummary').textContent = '';
  $('outputStatus').textContent = '';
}

function switchSharedView(name) {
  if ((name === 'shared') === (state.view === 'shared')) return;
  clearGalleryFigures(sharedState);
  $('monitorAccessPanel').hidden = name === 'shared' || !state.areSession || state.runAccess;
  state.jobRequest++;
  state.jobLoading = null;
  state.jobsRequest = (state.jobsRequest || 0) + 1;
  sharedState.request++;
  resetSharedViewer();
  const parent = name === 'shared' ? $('sharedViewerHost') : $('resultsTab');
  parent.append($('resultsViewer'));
  $('resultsViewer').hidden = name === 'shared' && !state.sharedResult;
}

async function loadSharedSpaces() {
  const request = ++sharedState.spacesRequest;
  try {
    const data = await api('/shared-spaces');
    if (request !== sharedState.spacesRequest) return;
    sharedState.spaces = data.spaces;
    const options = data.spaces.map(space => `<option value="${escapeHtml(space.id)}">${escapeHtml(space.name)} · ${escapeHtml(space.path)}${space.group ? ` · ${escapeHtml(space.group)}` : ' · viewing only'}</option>`).join('');
    for (const id of ['shareDestination', 'evaluationShareDestination']) {
      const previous = $(id).value;
      $(id).innerHTML = '<option value="">Choose a saved shared space</option>' + options;
      $(id).value = previous || sharedState.space || '';
    }
    renderEvaluationSpaces();
    if (state.view === 'shared' && sharedState.space) await loadSharedResults(sharedState.space);
    if (state.runAccess && !sharedState.starting) {
      let saved = sharedState.transfer?.id;
      try { saved ||= localStorage.getItem(storageKey('esmval-shared-transfer')); } catch (_) {}
      if (saved) pollSharedTransfer(saved);
    }
  } catch (error) {
    if (request !== sharedState.spacesRequest) return;
    $('sharedStatus').textContent = $('shareTransferStatus').textContent = $('evaluationShareStatus').textContent = error.message;
  }
}

async function loadSharedResults(spaceId) {
  const request = ++sharedState.request;
  const changed = sharedState.space !== spaceId;
  sharedState.space = spaceId;
  if (changed) { state.sharedResult = null; resetSharedViewer(); clearSharedBlock(); }
  $('resultsViewer').hidden = !state.sharedResult;
  $('sharedResults').replaceChildren();
  $('sharedStatus').textContent = 'Loading shared results…';
  const space = sharedState.spaces.find(item => item.id === spaceId);
  if (space) {
    $('sharedSpaceName').value = space.name; $('sharedSpacePath').value = space.path;
    $('sharedSpaceGroup').value = space.group;
  }
  try {
    const data = await api(`/shared-spaces/${spaceId}/results`);
    if (request !== sharedState.request || state.view !== 'shared') return;
    sharedState.results = data.results;
    $('sharedStatus').textContent = `${data.results.length} shared results · ${data.space.path}${data.truncated ? ' · Listing limit reached; use a smaller shared collection.' : ''}${data.warnings.length ? ' · ' + data.warnings.join(' ') : ''}${data.results.length ? '' : ' · No published Studio results yet. Copy a finished run here from Results.'}`;
    renderSharedResults();
    const selected = data.results.find(item => state.sharedResult?.split(':')[2] === item.id)
      || data.results.find(item => item.kind === 'evaluation') || data.results[0];
    if (selected) await openSharedResult(spaceId, selected.id, undefined, true);
    else { state.sharedResult = null; resetSharedViewer(); clearSharedBlock(); $('resultsViewer').hidden = true; }
  } catch (error) {
    if (request !== sharedState.request) return;
    state.sharedResult = null; resetSharedViewer(); clearSharedBlock(); $('resultsViewer').hidden = true;
    $('sharedStatus').textContent = error.message;
  }
}

function renderSharedResults() {
  $('sharedResults').innerHTML = sharedState.results.map(result => `<button type="button" class="evaluation-block ${state.sharedResult?.split(':')[2] === result.id ? 'active' : ''}" aria-pressed="${state.sharedResult?.split(':')[2] === result.id}" data-shared-result="${escapeHtml(result.id)}"><strong>${escapeHtml(result.title || result.recipe_path || 'Shared result')}</strong><small>${result.kind === 'evaluation' ? `Evaluation block · ${result.total} recipes · ${result.output_count} with outputs` : escapeHtml(result.recipe_path)}</small><small>${escapeHtml(result.published_by)} · ${escapeHtml(new Date(result.published_at).toLocaleString())}${result.kind === 'evaluation' ? '' : ' · ' + escapeHtml(result.state)}</small></button>`).join('') || '<p class="hint">No published blocks or results in this space yet.</p>';
}

function sharedRecipeCard(item) {
  const block = sharedState.block;
  const libraryItem = evaluationLibraryItem(item.path);
  const recipe = {...libraryItem, title: item.title || libraryItem.title,
    figure: item.has_outputs ? {resultKey: `shared:${sharedState.space}:${block.id}:${item.index}`} : null};
  const status = `<span class="monitor-state ${escapeHtml(item.status)}">${escapeHtml(evaluationLabels[item.status] || item.status)}</span>`;
  return `<article class="evaluation-recipe-card">${recipeCardMarkup(recipe, {sharedItem: item.index, disabled: !item.has_outputs})}<div class="evaluation-card-result">${status}<p class="evaluation-card-path">${escapeHtml(item.path)}</p><div class="evaluation-actions"><button class="button ghost small-button" type="button" data-shared-code="${item.index}">Diagnostic code</button>${item.has_outputs ? `<button class="button subtle small-button" type="button" data-shared-item="${item.index}">Results</button>` : `<span class="hint">${escapeHtml(item.note || 'No output files')}</span>`}</div></div></article>`;
}

function renderSharedBlock() {
  clearGalleryFigures(sharedState);
  const block = sharedState.block;
  $('sharedBlockPanel').hidden = !block || sharedState.detail;
  $('sharedRecipeHeader').hidden = !block || !sharedState.detail;
  if (!block) return;
  if (sharedState.detail) {
    const item = block.items.find(item => String(item.index) === state.sharedResult?.split(':')[3]);
    $('sharedRecipeBack').textContent = `← Back to ${block.title}`;
    $('sharedRecipeTitle').textContent = item?.title || item?.path || 'Shared recipe results';
    $('sharedRecipePath').textContent = item?.path || '';
    $('sharedRecipeStatus').textContent = `${evaluationLabels[item?.status] || item?.status || ''} · Shared snapshot · ${new Date(block.evaluated_at).toLocaleString()}`;
    return;
  }
  const runs = sharedState.pane === 'runs';
  $('sharedDefinitionPanel').hidden = sharedState.pane !== 'definition';
  $('sharedCollectionPanel').hidden = sharedState.pane === 'definition';
  for (const [id, pane] of [['sharedGalleryTab','gallery'], ['sharedDefinitionTab','definition'], ['sharedRunsTab','runs']]) $(id).setAttribute('aria-pressed', String(sharedState.pane === pane));
  for (const id of ['sharedRunControls', 'sharedBlockCounts', 'sharedBlockFilterLabel', 'sharedResultViews', 'sharedOutcomeNote']) $(id).hidden = !runs;
  $('sharedBlockName').value = block.title;
  $('sharedBlockRelease').value = block.release_label || '';
  $('sharedBlockDescription').value = block.description || '';
  $('sharedBlockPublication').textContent = `${block.total} recipes · Published by ${block.published_by} · ${new Date(block.published_at).toLocaleString()}`;
  $('sharedBlockRun').innerHTML = `<option>${escapeHtml(new Date(block.evaluated_at).toLocaleString())}${block.release_label ? ' · ' + escapeHtml(block.release_label) : ''}</option>`;
  $('sharedBlockSummary').textContent = `${block.title}${block.release_label ? ` · ${block.release_label}` : ''} · ${new Date(block.evaluated_at).toLocaleString()} · Read-only shared snapshot`;
  $('sharedBlockCounts').innerHTML = evaluationCountsMarkup(block.total, block.counts);
  const query = $('sharedBlockSearch').value.trim().toLowerCase();
  const status = runs ? $('sharedBlockFilter').value : '';
  const items = block.items.filter(item => (!status || item.status === status) && `${item.path} ${item.title}`.toLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(items.length / 25));
  sharedState.blockPage = Math.min(sharedState.blockPage, pages - 1);
  const visible = items.slice(sharedState.blockPage * 25, (sharedState.blockPage + 1) * 25);
  $('sharedBlockCount').textContent = `${items.length} of ${block.total} recipes · ${block.output_count} with output files`;
  $('sharedBlockPage').textContent = `${items.length} recipes · Page ${sharedState.blockPage + 1} of ${pages}`;
  $('sharedBlockPrevious').disabled = sharedState.blockPage === 0;
  $('sharedBlockNext').disabled = sharedState.blockPage + 1 >= pages;
  const gallery = !runs || sharedState.resultView === 'gallery';
  $('sharedBlockRecipes').hidden = !gallery;
  $('sharedBlockTable').hidden = gallery;
  $('sharedResultsGallery').setAttribute('aria-pressed', String(gallery));
  $('sharedResultsTable').setAttribute('aria-pressed', String(!gallery));
  $('sharedBlockRecipes').innerHTML = visible.map(sharedRecipeCard).join('') || '<p class="hint">No recipes match these filters.</p>';
  $('sharedBlockRows').innerHTML = visible.map(item => `<tr><td>${escapeHtml(item.title || item.path)}<small>${escapeHtml(item.path)}</small></td><td><span class="monitor-state ${escapeHtml(item.status)}">${escapeHtml(evaluationLabels[item.status] || item.status)}</span></td><td>${escapeHtml(item.note || (item.has_outputs ? 'Published output files available' : 'No output files'))}</td><td><div class="monitor-actions"><button class="button ghost small-button" type="button" data-shared-code="${item.index}">Diagnostic code</button>${item.has_outputs ? `<button class="button subtle small-button" type="button" data-shared-item="${item.index}">Results</button>` : ''}</div></td></tr>`).join('');
  if (state.view === 'shared' && sharedState.pane !== 'definition' && gallery) observeGalleryFigures($('sharedBlockRecipes'), $('evaluationsTab'), sharedState);
}

function sharedBlockPane(pane) {
  sharedState.pane = pane;
  sharedState.blockPage = 0;
  renderSharedBlock();
  recordNavigation();
}

function returnToSharedBlock() {
  if (!sharedState.block) return;
  sharedState.request++;
  sharedState.detail = false;
  state.sharedResult = `shared:${sharedState.space}:${sharedState.block.id}`;
  resetSharedViewer();
  $('resultsViewer').hidden = true;
  renderSharedBlock();
  recordNavigation();
  $(sharedState.pane === 'definition' ? 'sharedDefinitionTab' : sharedState.pane === 'gallery' ? 'sharedGalleryTab' : 'sharedRunsTab').focus();
}

async function openSharedResult(spaceId, resultId, itemIndex, restoreItem = false) {
  const request = ++sharedState.request;
  const base = `shared:${spaceId}:${resultId}`;
  const previousItem = restoreItem && state.sharedResult?.startsWith(base + ':') ? state.sharedResult.split(':')[3] : undefined;
  const key = base + (itemIndex === undefined ? '' : `:${itemIndex}`);
  state.sharedResult = key;
  recordNavigation(restoreItem);
  resetSharedViewer(); renderSharedResults();
  const block = sharedState.results.find(item => item.id === resultId)?.kind === 'evaluation';
  sharedState.detail = block && itemIndex !== undefined;
  $('resultsViewer').hidden = block && itemIndex === undefined;
  if (!block) clearSharedBlock();
  try {
    if (block && itemIndex === undefined) {
      const changed = sharedState.block?.id !== resultId;
      clearSharedBlock();
      const data = await api(`${resultApiBase(base)}/block`);
      if (request !== sharedState.request || currentResult() !== key) return;
      sharedState.block = data;
      if (changed) {
        $('sharedBlockSearch').value = ''; $('sharedBlockFilter').value = '';
        if (!restoreItem) { sharedState.pane = 'runs'; sharedState.resultView = 'gallery'; }
      }
      renderSharedBlock();
      recordNavigation(true);
      if (previousItem !== undefined && data.items.some(item => item.index === Number(previousItem) && item.has_outputs)) await openSharedResult(spaceId, resultId, Number(previousItem), true);
      return;
    }
    if (block) { renderSharedBlock(); $('sharedRecipeTitle').focus(); }
    const listing = await api(`${resultApiBase(key)}/outputs`);
    if (request !== sharedState.request || currentResult() !== key) return;
    state.outputFiles = listing.files;
    $('outputsSummary').textContent = `${listing.files.length} files · ${listing.root || ''}${listing.truncated ? ' · Listing limit reached' : ''}`;
    $('outputStatus').textContent = listing.detail || '';
    renderOutputFiles(); updateReport(listing);
  } catch (error) {
    if (request === sharedState.request && currentResult() === key) {
      $('reportStatus').textContent = error.message;
      if (block && itemIndex === undefined) $('sharedStatus').textContent = error.message;
    }
  }
}

function renderEvaluationSharing(run) {
  $('evaluationShareSummary').textContent = run ? `${run.block.name} · ${new Date(run.created_at).toLocaleString()} · all ${run.items.length} recipes in this run` : '';
  $('startEvaluationShare').textContent = run ? `Copy all ${run.items.length} recipes` : 'Copy full block';
  $('startEvaluationShare').disabled = !run || !state.runAccess || run.submission_active || sharedState.starting || sharedState.transfer?.status === 'copying';
}

async function pollSharedTransfer(id) {
  clearTimeout(sharedState.timer);
  const request = ++sharedState.transferRequest;
  try {
    const transfer = await api(`/shared-transfers/${id}`);
    if (request !== sharedState.transferRequest) return;
    sharedState.transfer = transfer;
    const copying = transfer.status === 'copying';
    $('startShare').disabled = copying;
    renderEvaluationSharing(evaluationState.run);
    for (const id of ['openSharedCopy', 'openSharedBlockCopy']) $(id).hidden = transfer.status !== 'complete';
    const prefix = transfer.kind === 'evaluation' ? `${transfer.title} · ${transfer.recipes_done}/${transfer.recipes_total} recipes processed · ` : '';
    const message = transfer.status === 'complete'
      ? `${prefix}Copied ${transfer.files} files (${fileSize(transfer.bytes)}) to ${transfer.path}. Share the space directory with readers.`
      : copying ? transfer.phase === 'checking' ? `Checking ${transfer.title}… ${transfer.recipes_checked}/${transfer.recipes_total} recipes. Keep this ARE session running.`
        : `${prefix}Copying results… ${transfer.files} files · ${fileSize(transfer.bytes)} copied. Keep this ARE session running.`
      : `Transfer ${transfer.status}: ${transfer.detail}`;
    $('shareTransferStatus').textContent = $('evaluationShareStatus').textContent = message;
    if (copying) sharedState.timer = setTimeout(() => pollSharedTransfer(id), 1500);
  } catch (error) {
    if (request !== sharedState.transferRequest) return;
    $('shareTransferStatus').textContent = $('evaluationShareStatus').textContent = `Could not check transfer: ${error.message}. Refresh the shared space before retrying the copy.`;
    $('startShare').disabled = false;
    $('startEvaluationShare').disabled = false;
  }
}

$('sharedSpaceForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  if (button) button.disabled = true;
  try {
    const space = await post('/shared-spaces', {name: $('sharedSpaceName').value.trim(),
      path: $('sharedSpacePath').value.trim(), group: $('sharedSpaceGroup').value.trim()});
    selectSharedSpace(space.id);
    $('sharedSpaceSettings').open = false;
    await loadSharedSpaces();
  } catch (error) { $('sharedStatus').textContent = error.message; }
  finally { if (button) button.disabled = false; }
});
$('evaluationSpaceSelect').addEventListener('change', () => {
  const id = $('evaluationSpaceSelect').value;
  if (id === 'personal') { setView('evaluations'); return; }
  selectSharedSpace(id === 'shared' ? null : id);
  $('sharedSpaceSettings').open = !sharedState.space;
  setView('shared');
});
$('sharedResults').addEventListener('click', event => {
  const button = event.target.closest('[data-shared-result]');
  if (button) openSharedResult(sharedState.space, button.dataset.sharedResult);
});
function openSharedDiagnosticCode(index) {
  const block = sharedState.block, item = block?.items.find(item => item.index === index);
  if (item) StudioDiagnosticSources.shared(sharedState.space, block.id, item);
}
$('sharedRecipeCode').addEventListener('click', () => openSharedDiagnosticCode(Number(state.sharedResult?.split(':')[3])));
for (const id of ['sharedBlockRecipes', 'sharedBlockRows']) $(id).addEventListener('click', event => {
  const code = event.target.closest('[data-shared-code]');
  if (code) { openSharedDiagnosticCode(Number(code.dataset.sharedCode)); return; }
  const button = event.target.closest('[data-shared-item]');
  if (button && !button.disabled && sharedState.block) openSharedResult(sharedState.space, sharedState.block.id, Number(button.dataset.sharedItem));
});
for (const [id, pane] of [['sharedGalleryTab','gallery'], ['sharedDefinitionTab','definition'], ['sharedRunsTab','runs']]) $(id).addEventListener('click', () => sharedBlockPane(pane));
for (const [id, view] of [['sharedResultsGallery','gallery'], ['sharedResultsTable','table']]) $(id).addEventListener('click', () => {
  sharedState.resultView = view; renderSharedBlock();
});
$('sharedRecipeBack').addEventListener('click', returnToSharedBlock);
for (const [id, event] of [['sharedBlockSearch', 'input'], ['sharedBlockFilter', 'change']]) $(id).addEventListener(event, () => {
  sharedState.blockPage = 0; renderSharedBlock();
});
for (const [id, step] of [['sharedBlockPrevious', -1], ['sharedBlockNext', 1]]) $(id).addEventListener('click', () => {
  sharedState.blockPage += step; renderSharedBlock();
});
$('downloadSharedBlock').addEventListener('click', () => {
  const block = sharedState.block;
  if (!block) return;
  const summary = Object.fromEntries(['title', 'description', 'release_label', 'evaluated_at', 'published_at', 'published_by', 'total', 'counts', 'items'].map(key => [key, block[key]]));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(summary, null, 2)], {type: 'application/json'}));
  link.download = `shared-evaluation-${block.id}.json`;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
});
$('refreshShared').addEventListener('click', loadSharedSpaces);
$('forgetSharedSpace').addEventListener('click', async () => {
  const spaceId = sharedState.space;
  if (!spaceId) return;
  try {
    await api(`/shared-spaces/${spaceId}`, {method: 'DELETE'});
    sharedState.spaces = sharedState.spaces.filter(space => space.id !== spaceId);
    if (sharedState.space === spaceId) {
      selectSharedSpace(null);
      $('sharedSpaceSettings').open = true;
      $('sharedStatus').textContent = 'Bookmark removed. Shared files are still available at their original path.';
    }
    renderEvaluationSpaces();
    await loadSharedSpaces();
  } catch (error) { $('sharedStatus').textContent = error.message; }
});
for (const id of ['manageSharedSpaces', 'manageEvaluationSpaces']) $(id).addEventListener('click', () => {
  setView('shared');
  $('sharedSpaceSettings').open = true;
});
$('shareResultsPanel').addEventListener('toggle', () => { if ($('shareResultsPanel').open) loadSharedSpaces(); });
$('evaluationSharePanel').addEventListener('toggle', () => { if ($('evaluationSharePanel').open) loadSharedSpaces(); });
$('evaluationShareForm').addEventListener('submit', async event => {
  event.preventDefault();
  const run = evaluationState.run;
  if (!run || !$('evaluationShareDestination').value) {
    $('evaluationShareStatus').textContent = 'Choose an evaluation run and a saved shared destination first.'; return;
  }
  if (sharedState.starting || sharedState.transfer?.status === 'copying') return;
  sharedState.starting = true;
  sharedState.transferRequest++; clearTimeout(sharedState.timer);
  $('startShare').disabled = $('startEvaluationShare').disabled = true;
  $('evaluationShareStatus').textContent = `Preparing all ${run.items.length} recipes in ${run.block.name}…`;
  $('openSharedBlockCopy').hidden = true;
  try {
    const transfer = await post(`/evaluation-runs/${run.id}/share`, {space_id: $('evaluationShareDestination').value});
    sharedState.transfer = transfer;
    try { localStorage.setItem(storageKey('esmval-shared-transfer'), transfer.id); } catch (_) {}
    await pollSharedTransfer(transfer.id);
  } catch (error) {
    $('evaluationShareStatus').textContent = error.message;
    $('startShare').disabled = false;
  } finally { sharedState.starting = false; renderEvaluationSharing(evaluationState.run); }
});
$('shareResultsForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.selectedJob || !$('shareDestination').value) {
    $('shareTransferStatus').textContent = 'Select a finished run and a shared destination first.'; return;
  }
  if (sharedState.starting || sharedState.transfer?.status === 'copying') return;
  sharedState.starting = true;
  sharedState.transferRequest++; clearTimeout(sharedState.timer);
  $('startShare').disabled = $('startEvaluationShare').disabled = true;
  $('openSharedCopy').hidden = true;
  $('shareTransferStatus').textContent = 'Checking the run and shared destination…';
  try {
    const transfer = await post(`/jobs/${state.selectedJob}/share`, {space_id: $('shareDestination').value});
    sharedState.transfer = transfer;
    try { localStorage.setItem(storageKey('esmval-shared-transfer'), transfer.id); } catch (_) {}
    await pollSharedTransfer(transfer.id);
  } catch (error) { $('shareTransferStatus').textContent = error.message; $('startShare').disabled = false; }
  finally { sharedState.starting = false; renderEvaluationSharing(evaluationState.run); }
});
function openSharedTransfer() {
  const transfer = sharedState.transfer;
  if (transfer?.status !== 'complete') return;
  sharedState.space = transfer.space_id;
  state.sharedResult = `shared:${transfer.space_id}:${transfer.result_id}`;
  $('sharedSpaceSettings').open = false;
  setView('shared');
}
for (const id of ['openSharedCopy', 'openSharedBlockCopy']) $(id).addEventListener('click', openSharedTransfer);
