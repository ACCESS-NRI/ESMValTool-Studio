// Shared results reuse the authenticated figure/file viewer with a separate
// context. They never become jobs in the reader's private run history.
const sharedState = {spaces: [], space: null, results: [], request: 0, transfer: null, timer: null};

function resetSharedViewer() {
  state.outputFiles = [];
  clearOutputPreview(); clearReport(); renderOutputFiles();
  setResultsMode('report');
  $('outputsSummary').textContent = '';
  $('outputStatus').textContent = '';
}

function switchSharedView(name) {
  if ((name === 'shared') === (state.view === 'shared')) return;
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
  try {
    const data = await api('/shared-spaces');
    sharedState.spaces = data.spaces;
    const options = data.spaces.map(space => `<option value="${escapeHtml(space.id)}">${escapeHtml(space.name)} · ${escapeHtml(space.path)}${space.group ? ` · ${escapeHtml(space.group)}` : ' · viewing only'}</option>`).join('');
    const previous = $('shareDestination').value;
    $('sharedSpaceSelect').innerHTML = '<option value="">Choose a space</option>' + options;
    $('shareDestination').innerHTML = '<option value="">Choose a saved shared space</option>' + options;
    $('shareDestination').value = previous || sharedState.space || '';
    $('sharedSpaceSelect').value = sharedState.space || '';
    if (state.view === 'shared' && sharedState.space) await loadSharedResults(sharedState.space);
    if (state.runAccess && !sharedState.transfer) {
      let saved;
      try { saved = localStorage.getItem(storageKey('esmval-shared-transfer')); } catch (_) {}
      if (saved) pollSharedTransfer(saved);
    }
  } catch (error) {
    $('sharedStatus').textContent = $('shareTransferStatus').textContent = error.message;
  }
}

async function loadSharedResults(spaceId) {
  const request = ++sharedState.request;
  const changed = sharedState.space !== spaceId;
  sharedState.space = spaceId;
  if (changed) { state.sharedResult = null; resetSharedViewer(); }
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
    const selected = data.results.find(item => `shared:${spaceId}:${item.id}` === state.sharedResult);
    if (selected) await openSharedResult(spaceId, selected.id);
    else { state.sharedResult = null; resetSharedViewer(); $('resultsViewer').hidden = true; }
  } catch (error) {
    if (request !== sharedState.request) return;
    state.sharedResult = null; resetSharedViewer(); $('resultsViewer').hidden = true;
    $('sharedStatus').textContent = error.message;
  }
}

function renderSharedResults() {
  $('sharedResults').innerHTML = sharedState.results.map(result => `<button type="button" class="shared-result ${state.sharedResult === `shared:${sharedState.space}:${result.id}` ? 'selected' : ''}" data-shared-result="${escapeHtml(result.id)}"><strong>${escapeHtml(result.title || result.recipe_path || 'Shared result')}</strong><span>${escapeHtml(result.recipe_path)}</span><small>${escapeHtml(result.published_by)} · ${escapeHtml(new Date(result.published_at).toLocaleString())} · ${escapeHtml(result.state)}</small></button>`).join('');
}

async function openSharedResult(spaceId, resultId) {
  const request = ++sharedState.request;
  const key = `shared:${spaceId}:${resultId}`;
  state.sharedResult = key;
  resetSharedViewer(); renderSharedResults();
  $('resultsViewer').hidden = false;
  try {
    const listing = await api(`${resultApiBase(key)}/outputs`);
    if (request !== sharedState.request || currentResult() !== key) return;
    state.outputFiles = listing.files;
    $('outputsSummary').textContent = `${listing.files.length} files · ${listing.root || ''}${listing.truncated ? ' · Listing limit reached' : ''}`;
    $('outputStatus').textContent = listing.detail || '';
    renderOutputFiles(); updateReport(listing);
  } catch (error) {
    if (request === sharedState.request && currentResult() === key) $('reportStatus').textContent = error.message;
  }
}

async function pollSharedTransfer(id) {
  clearTimeout(sharedState.timer);
  try {
    const transfer = await api(`/shared-transfers/${id}`);
    sharedState.transfer = transfer;
    const copying = transfer.status === 'copying';
    $('startShare').disabled = copying;
    $('openSharedCopy').hidden = transfer.status !== 'complete';
    const message = transfer.status === 'complete'
      ? `Copied ${transfer.files} files (${fileSize(transfer.bytes)}) to ${transfer.path}. Share the space directory with readers.`
      : copying ? `Copying results… ${transfer.files} files · ${fileSize(transfer.bytes)} copied. Keep this ARE session running.`
      : `Transfer ${transfer.status}: ${transfer.detail}`;
    $('shareTransferStatus').textContent = message;
    if (copying) sharedState.timer = setTimeout(() => pollSharedTransfer(id), 1500);
  } catch (error) {
    $('shareTransferStatus').textContent = `Could not check transfer: ${error.message}. Refresh the shared space before retrying the copy.`;
    $('startShare').disabled = false;
  }
}

$('sharedSpaceForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  if (button) button.disabled = true;
  try {
    const space = await post('/shared-spaces', {name: $('sharedSpaceName').value.trim(),
      path: $('sharedSpacePath').value.trim(), group: $('sharedSpaceGroup').value.trim()});
    if (sharedState.space !== space.id) { state.sharedResult = null; resetSharedViewer(); }
    sharedState.space = space.id;
    await loadSharedSpaces();
  } catch (error) { $('sharedStatus').textContent = error.message; }
  finally { if (button) button.disabled = false; }
});
$('sharedSpaceSelect').addEventListener('change', () => {
  const id = $('sharedSpaceSelect').value;
  if (id) loadSharedResults(id);
  else {
    sharedState.request++; sharedState.space = null; state.sharedResult = null;
    resetSharedViewer(); $('resultsViewer').hidden = true; $('sharedResults').replaceChildren();
  }
});
$('sharedResults').addEventListener('click', event => {
  const button = event.target.closest('[data-shared-result]');
  if (button) openSharedResult(sharedState.space, button.dataset.sharedResult);
});
$('refreshShared').addEventListener('click', loadSharedSpaces);
$('forgetSharedSpace').addEventListener('click', async () => {
  if (!sharedState.space) return;
  try {
    await api(`/shared-spaces/${sharedState.space}`, {method: 'DELETE'});
    sharedState.request++; sharedState.space = null; state.sharedResult = null;
    resetSharedViewer(); $('resultsViewer').hidden = true; $('sharedResults').replaceChildren();
    $('sharedStatus').textContent = 'Bookmark removed. Shared files are still available at their original path.';
    await loadSharedSpaces();
  } catch (error) { $('sharedStatus').textContent = error.message; }
});
$('manageSharedSpaces').addEventListener('click', () => setView('shared'));
$('shareResultsPanel').addEventListener('toggle', () => { if ($('shareResultsPanel').open) loadSharedSpaces(); });
$('shareResultsForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.selectedJob || !$('shareDestination').value) {
    $('shareTransferStatus').textContent = 'Select a finished run and a shared destination first.'; return;
  }
  $('startShare').disabled = true;
  $('openSharedCopy').hidden = true;
  $('shareTransferStatus').textContent = 'Checking the run and shared destination…';
  try {
    const transfer = await post(`/jobs/${state.selectedJob}/share`, {space_id: $('shareDestination').value});
    sharedState.transfer = transfer;
    try { localStorage.setItem(storageKey('esmval-shared-transfer'), transfer.id); } catch (_) {}
    await pollSharedTransfer(transfer.id);
  } catch (error) { $('shareTransferStatus').textContent = error.message; $('startShare').disabled = false; }
});
$('openSharedCopy').addEventListener('click', () => {
  const transfer = sharedState.transfer;
  if (transfer?.status !== 'complete') return;
  sharedState.space = transfer.space_id;
  state.sharedResult = `shared:${transfer.space_id}:${transfer.result_id}`;
  setView('shared');
});
