/* Workspace presentation and local drafts. Card coordinates never enter recipe YAML. */
globalThis.StudioUX = (() => {
  let identity = '', positions = null, undo = [], redo = [], baseline = null;
  let drafts = {}, lastTyping = 0, dragging = null;
  const nodeKey = card => JSON.stringify([card.dataset.kind, card.dataset.id]);
  const read = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(storageKey(key))) ?? fallback; } catch (_) { return fallback; }
  };
  function write(key, value) {
    try { localStorage.setItem(storageKey(key), JSON.stringify(value)); return true; } catch (_) { return false; }
  }
  function resetRecipe(source, saved, recovered = {}) {
    identity = state.libraryPath || `file:${state.name}`;
    positions = read('esmval-studio-layouts', {})[identity] || null;
    undo = []; redo = []; baseline = saved ? source : null; drafts = recovered; lastTyping = 0;
    $('connectedOnly').checked = false;
    if (state.libraryPath) {
      const recent = read('esmval-studio-recent', []).filter(path => path !== state.libraryPath);
      write('esmval-studio-recent', [state.libraryPath, ...recent].slice(0, 30));
    }
    updateHistory(); pendingStatus();
  }
  function recordEdit(source, typing = false) {
    const now = Date.now();
    if (!typing || now - lastTyping > 900 || !undo.length) {
      if (undo.at(-1) !== source) undo.push(source);
      if (undo.length > 50) undo.shift();
    }
    lastTyping = typing ? now : 0; redo = []; updateHistory();
  }
  function updateHistory() {
    $('undoRecipe').disabled = !undo.length;
    $('redoRecipe').disabled = !redo.length;
  }
  async function travel(forward) {
    if (!ensureApplied()) return;
    const from = forward ? redo : undo, to = forward ? undo : redo;
    if (!from.length) return;
    to.push(state.yaml); state.yaml = from.pop(); lastTyping = 0;
    state.dirty = state.yaml !== baseline;
    $('yamlEditor').value = state.yaml; $('dirtyMark').hidden = !state.dirty;
    clearTimeout(state.parseTimer); persistDraft(); updateHistory(); await parseCurrent();
  }
  function snapshot(editor) {
    return {
      fields: [...editor.querySelectorAll('input,textarea,select')].filter(el => el.id !== 'nodeOccurrence')
        .map(el => [el.id || `field:${el.dataset.field}`, el.type === 'checkbox' ? el.checked : el.value]),
      removed: [...editor.querySelectorAll('.node-field-row.removed [data-remove-field]')].map(el => el.dataset.removeField),
    };
  }
  function draftAddress(kind, item, occurrence = '0') {
    if (kind !== 'dataset') return JSON.stringify([kind, item.id, occurrence]);
    const entry = item.occurrences[Number(occurrence)];
    const same = item.occurrences.slice(0, Number(occurrence)).filter(other => other.scope === entry.scope && other.summary === entry.summary).length;
    return JSON.stringify([kind, JSON.stringify([item.label, item.detail]), JSON.stringify([entry.scope, entry.summary, same])]);
  }
  function editorReady(kind, item, editor) {
    const occurrence = editor.querySelector('#nodeOccurrence')?.value || '0';
    const key = draftAddress(kind, item, occurrence);
    editor.dataset.draftKey = key;
    editor._baseline = JSON.stringify(snapshot(editor));
    editor._baseDefinition = editor.querySelector('#nodeDefinition').value;
    editor._draftConflict = false;
    const draft = drafts[key];
    if (draft) {
      if (draft.baseDefinition && draft.baseDefinition !== editor._baseDefinition) {
        editor._draftConflict = true;
        $('nodeEditStatus').textContent = 'This component changed after your pending edit. Copy the preserved draft below, then reset to edit the current definition.';
        const preserved = document.createElement('details'); preserved.className = 'node-advanced';
        const heading = document.createElement('summary'); heading.textContent = 'Preserved edits'; preserved.append(heading);
        const text = document.createElement('pre'); text.textContent = JSON.stringify(draft, null, 2); preserved.append(text); editor.append(preserved);
        pendingStatus(); return;
      }
      const values = new Map(draft.fields);
      editor.querySelectorAll('input,textarea,select').forEach(el => {
        const field = el.id || `field:${el.dataset.field}`;
        if (el.id === 'nodeOccurrence' || !values.has(field)) return;
        if (el.type === 'checkbox') el.checked = values.get(field); else el.value = values.get(field);
      });
      editor.querySelectorAll('[data-remove-field]').forEach(button => {
        const removed = draft.removed.includes(button.dataset.removeField);
        button.closest('.node-field-row').classList.toggle('removed', removed);
        button.textContent = removed ? '↶' : '×';
        button.setAttribute('aria-label', `${removed ? 'Restore' : 'Remove'} ${button.dataset.removeField}`);
      });
      $('nodeEditStatus').textContent = 'Your unapplied changes have been restored.';
    }
    pendingStatus();
  }
  function captureEditor() {
    const editor = $('nodeEditor');
    if (!editor?.dataset.draftKey || editor._draftConflict) return;
    const value = snapshot(editor), key = editor.dataset.draftKey;
    if (JSON.stringify(value) === editor._baseline) delete drafts[key]; else drafts[key] = {...value, baseDefinition: editor._baseDefinition};
    pendingStatus(); persistDraft();
  }
  function discardEditor(editor = $('nodeEditor')) {
    if (editor?.dataset.draftKey) delete drafts[editor.dataset.draftKey];
    pendingStatus(); persistDraft();
  }
  function pendingStatus() {
    const count = Object.keys(drafts).length, panel = $('pendingEdits');
    panel.hidden = !count;
    panel.innerHTML = count ? `<span>${count} component${count === 1 ? ' has' : 's have'} unapplied edits. Apply or discard them before saving or running.</span><button id="reviewPendingEdits" class="button subtle small-button" type="button">Review edits</button><button id="discardPendingEdits" class="button ghost small-button" type="button">Discard pending edits</button>` : '';
    $('reviewPendingEdits')?.addEventListener('click', reviewPending);
    $('discardPendingEdits')?.addEventListener('click', () => {
      if (!window.confirm('Discard all unapplied component edits? Applied recipe changes will be kept.')) return;
      drafts = {}; pendingStatus(); persistDraft();
      if (state.selected) selectItem(state.selected.kind, state.selected.id);
    });
  }
  function reviewPending() {
    const key = Object.keys(drafts)[0]; if (!key) return;
    let [kind, id, occurrence] = JSON.parse(key);
    if (kind === 'dataset') {
      const item = state.summary?.graph.datasets.find(item => JSON.stringify([item.label, item.detail]) === id);
      const index = item?.occurrences.findIndex((entry, index) => draftAddress(kind, item, String(index)) === key);
      if (!item || index < 0) { toast('This edited component is no longer in the recipe. Undo the removal or discard its pending edits.', true); return; }
      id = item.id; occurrence = String(index);
    }
    setTab('pipeline'); selectItem(kind, id);
    const select = $('nodeOccurrence');
    if (select && select.value !== occurrence) { select.value = occurrence; select.dispatchEvent(new Event('change')); }
    $('pendingEdits').scrollIntoView({block: 'nearest'});
  }
  function ensureApplied() {
    if (globalThis.StudioDiagnosticEditor?.hasPending()) {
      StudioDiagnosticEditor.review(); toast('Apply or reset the pending code and parameter edits first.', true); return false;
    }
    captureEditor();
    if (!Object.keys(drafts).length) return true;
    reviewPending(); toast('Apply or discard pending component edits first.', true); return false;
  }
  function forgetNode(kind, id, editor = null, allOccurrences = true) {
    if (kind === 'dataset' && editor && !allOccurrences) { discardEditor(editor); return; }
    if (kind === 'dataset') {
      const item = state.summary?.graph.datasets.find(item => item.id === id);
      if (item) id = JSON.stringify([item.label, item.detail]);
    }
    for (const key of Object.keys(drafts)) {
      const [k, i] = JSON.parse(key);
      if ((kind === k && id === i) || (kind === 'diagnostic' && k === 'variable' && i.startsWith(id + '/'))) delete drafts[key];
    }
    pendingStatus();
  }
  function saveLayout() {
    const layouts = read('esmval-studio-layouts', {});
    delete layouts[identity];
    if (positions) layouts[identity] = positions;
    const entries = Object.entries(layouts).slice(-40);
    $('layoutStatus').textContent = write('esmval-studio-layouts', Object.fromEntries(entries))
      ? 'Layout saved in this browser. Recipe processing order is unchanged.'
      : 'Layout changed for this session. Browser storage is unavailable.';
  }
  function beginLayout() {
    if (positions) return;
    const pipeline = $('pipeline'), root = pipeline.getBoundingClientRect();
    positions = {};
    pipeline.querySelectorAll('.pipeline-node').forEach(row => {
      const rect = row.getBoundingClientRect(), card = row.querySelector('.pipeline-item');
      positions[nodeKey(card)] = {x: rect.left - root.left + pipeline.scrollLeft, y: rect.top - root.top + pipeline.scrollTop, width: Math.max(220, rect.width)};
    });
    applyPositions();
  }
  function applyPositions() {
    const pipeline = $('pipeline');
    pipeline.classList.toggle('arranged', !!positions);
    if (!positions) return;
    let right = 980, bottom = 330;
    pipeline.querySelectorAll('.pipeline-node').forEach((row, index) => {
      const key = nodeKey(row.querySelector('.pipeline-item'));
      let point = positions[key];
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        const occupied = Object.values(positions).filter(p => Number.isFinite(p.y));
        point = positions[key] = {x: 24 + (index % 4) * 252, y: Math.max(60, ...occupied.map(p => p.y + 96)), width: 240};
      }
      point.x = Math.max(16, Math.min(10000, point.x)); point.y = Math.max(60, Math.min(10000, point.y));
      point.width = Math.max(220, Math.min(420, point.width || 240));
      Object.assign(row.style, {left: `${point.x}px`, top: `${point.y}px`, width: `${point.width}px`});
      right = Math.max(right, point.x + point.width + 30); bottom = Math.max(bottom, point.y + row.offsetHeight + 30);
    });
    pipeline.style.setProperty('--board-width', `${right}px`);
    pipeline.style.setProperty('--board-height', `${bottom}px`);
    scheduleConnections();
  }
  function moveCard(key, x, y) {
    const point = positions[key];
    point.x = Math.max(16, Math.min(10000, x)); point.y = Math.max(60, Math.min(10000, y));
    applyPositions();
  }
  function settleCard(key) {
    const rows = [...$('pipeline').querySelectorAll('.pipeline-node')];
    const row = rows.find(row => nodeKey(row.querySelector('.pipeline-item')) === key);
    const point = positions[key];
    // Keep every card reachable after a drop, including cards hidden by focus mode.
    for (let attempt = 0; attempt < rows.length; attempt++) {
      const collisions = rows.filter(other => {
        const otherKey = nodeKey(other.querySelector('.pipeline-item')), p = positions[otherKey];
        return otherKey !== key && p && point.x < p.x + p.width + 10 && point.x + point.width + 10 > p.x
          && point.y < p.y + (other.offsetHeight || 84) + 10 && point.y + (row.offsetHeight || 84) + 10 > p.y;
      });
      if (!collisions.length) break;
      point.y = Math.max(...collisions.map(other => positions[nodeKey(other.querySelector('.pipeline-item'))].y + (other.offsetHeight || 84) + 12));
    }
    applyPositions();
  }
  function mountPipeline() {
    const pipeline = $('pipeline');
    pipeline.querySelectorAll('.pipeline-item').forEach(card => {
      let row = card.closest('.pipeline-node');
      if (!row) { row = document.createElement('div'); row.className = 'pipeline-node'; card.before(row); row.append(card); }
      const handle = document.createElement('button'); handle.type = 'button'; handle.className = 'card-drag-handle'; handle.textContent = '⠿';
      const label = card.querySelector('strong').textContent;
      handle.setAttribute('aria-label', `Move ${label}`);
      handle.title = 'Drag to move. Arrow keys move; Shift + arrow moves precisely.';
      row.append(handle); card.title ||= `${label} · ${card.querySelector('small').textContent}`;
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault(); handle.focus(); beginLayout();
        const key = nodeKey(card), point = positions[key];
        dragging = {key, start: {...point}, clientX: event.clientX, clientY: event.clientY, scrollX: pipeline.scrollLeft, scrollY: pipeline.scrollTop};
        handle.setPointerCapture(event.pointerId); row.classList.add('dragging');
      });
      handle.addEventListener('pointermove', event => {
        if (!dragging || dragging.key !== nodeKey(card)) return;
        const box = pipeline.getBoundingClientRect();
        if (event.clientY > box.bottom - 35) pipeline.scrollTop += 12;
        if (event.clientY < box.top + 35) pipeline.scrollTop -= 12;
        if (event.clientX > box.right - 35) pipeline.scrollLeft += 12;
        if (event.clientX < box.left + 35) pipeline.scrollLeft -= 12;
        moveCard(dragging.key, dragging.start.x + event.clientX - dragging.clientX + pipeline.scrollLeft - dragging.scrollX,
          dragging.start.y + event.clientY - dragging.clientY + pipeline.scrollTop - dragging.scrollY);
      });
      const finish = (cancel = false) => {
        if (!dragging || dragging.key !== nodeKey(card)) return;
        if (cancel) positions[dragging.key] = dragging.start;
        else settleCard(dragging.key);
        dragging = null; row.classList.remove('dragging'); applyPositions(); saveLayout();
      };
      handle.addEventListener('pointerup', () => finish());
      handle.addEventListener('pointercancel', () => finish(true));
      handle.addEventListener('lostpointercapture', () => finish(true));
      handle.addEventListener('keydown', event => {
        if (event.key === 'Escape' && dragging) { finish(true); return; }
        const directions = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
        if (!directions[event.key]) return;
        event.preventDefault(); beginLayout();
        const key = nodeKey(card), point = positions[key], step = event.shiftKey ? 8 : 24;
        moveCard(key, point.x + directions[event.key][0] * step, point.y + directions[event.key][1] * step); settleCard(key); saveLayout();
      });
    });
    applyPositions();
  }
  function filterConnections(active, selected) {
    const only = $('connectedOnly').checked && selected;
    $('pipeline').querySelectorAll('.pipeline-node').forEach(row => {
      const card = row.querySelector('.pipeline-item');
      row.hidden = !!only && !active.has(`${card.dataset.kind}:${card.dataset.id}`);
    });
    $('connectedOnly').disabled = !selected;
  }
  function filterGallery(items) {
    const collection = state.recipeCollection || 'all';
    const favourites = read('esmval-studio-favourites', []), recent = read('esmval-studio-recent', []);
    if (collection === 'recent') return items.filter(item => recent.includes(item.path)).sort((a, b) => recent.indexOf(a.path) - recent.indexOf(b.path));
    if (collection === 'favourites') return items.filter(item => favourites.includes(item.path));
    if (collection === 'starters') return items.filter(item => /(^|\/)examples\//.test(item.path) || /recipe_(sanity_checks|model_evaluation_basics)\.yml$/.test(item.path));
    return items;
  }
  function decorateGallery(items) {
    const favourites = read('esmval-studio-favourites', []);
    $('recipeCards').querySelectorAll('.recipe-card').forEach(card => {
      const item = items.find(item => item.path === card.dataset.path); if (!item) return;
      const container = document.createElement('article'); container.className = 'recipe-card-wrap'; card.before(container); container.append(card);
      const star = document.createElement('button'); star.className = 'recipe-favourite'; star.type = 'button'; star.textContent = favourites.includes(item.path) ? '★' : '☆';
      star.setAttribute('aria-label', `Favourite ${item.title || item.name}`); star.setAttribute('aria-pressed', String(favourites.includes(item.path)));
      star.addEventListener('click', () => {
        const current = read('esmval-studio-favourites', []), selected = current.includes(item.path);
        if (!write('esmval-studio-favourites', selected ? current.filter(path => path !== item.path) : [...current, item.path])) return toast('Browser storage is unavailable.', true);
        if (state.recipeCollection === 'favourites') renderLibrary();
        else { star.textContent = selected ? '☆' : '★'; star.setAttribute('aria-pressed', String(!selected)); }
      }); container.append(star);

    });
  }
  function renderRunNavigation() {
    const tab = activeRunTab(), active = runTabs.includes(tab), nav = $('runWorkspaceNav');
    nav.hidden = !active || isRecipeView(); if (nav.hidden) return;
    $('studioGlobalView').insertBefore(nav, $('runsTab'));
    $('runScope').value = 'all';
    $('runScopeRecipe').textContent = state.evaluationRecipe?.blockId ? 'This evaluation recipe' : 'This recipe';
    $('runScopeRecipe').disabled = !state.libraryPath;
    nav.querySelectorAll('[data-run-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.runTab === tab)));
    const record = state.selectedRun;
    $('runContextSummary').textContent = record ? `${record.title || 'Recipe'} · ${record.job_id || record.id} · ${record.recipe_path || 'Local recipe'}` : 'Choose a run to explore its results and logs.';
  }
  function runOutcome(job) {
    const status = job.last_status || {}, code = job.exit_status ?? status.exit_status;
    const current = runState(job);
    if (current === 'cancelled') return 'Cancelled';
    if (activeJobStates.includes(current)) return 'Analysis pending';
    if (code === 0) return 'PBS exit 0 · inspect results';
    if (code != null) return `PBS exit ${code} · inspect logs`;
    return 'Analysis outcome unverified';
  }
  function renderRunHelp(job, logs) {
    const panel = $('runHelp'); if (!panel) return;
    let message = '';
    const text = `${logs?.stderr || ''}\n${logs?.stdout || ''}`;
    if (/exceeded.*(?:mem|vmem)|out.of.memory|oom.kill|memory.*limit.*exceed/i.test(text)) message = 'The log reports a memory limit problem. Review the memory request before submitting another run.';
    else if (/walltime.*exceed|exceed.*walltime|walltime.*limit/i.test(text)) message = 'The log reports a walltime limit. Review the requested duration before submitting another run.';
    else if (/No such file or directory|FileNotFoundError/.test(text)) message = 'The log reports a missing file. Check input paths, configuration and mounted storage.';
    else if (runState(job) === 'failed') message = 'The job failed. Check standard error below for the cause before submitting another run.';
    else if (runState(job) === 'finished') message = 'The PBS job has finished. Review the report and figures to assess the analysis.';
    panel.hidden = !message; panel.textContent = message;
  }
  function configureRunDialog() {
    const grid = $('runModal').querySelector('.form-grid');
    const groups = [
      ['Resource overrides', ['queue', 'walltime', 'ncpus', 'memory_gb', 'jobfs_gb', 'storage']],
      ['Connection and runtime', ['host', 'username', 'analysis3_module', 'esmvaltool_command', 'setup_command', 'config_dir', 'config_file', 'moppy_source']],
    ];
    for (const [title, ids] of groups) {
      const details = document.createElement('details'); details.className = 'run-options wide';
      const summary = document.createElement('summary'); summary.textContent = title; details.append(summary);
      const fields = document.createElement('div'); fields.className = 'form-grid'; details.append(fields);
      for (const id of ids) fields.append($(id).closest('label'));
      grid.append(details);
    }
    grid.insertAdjacentHTML('beforebegin', '<ol id="runSteps" class="run-steps"><li aria-current="step">1. Configure</li><li>2. Check</li><li>3. Submit</li></ol><div id="runSetupSummary" class="run-setup-summary"></div>');
    const refresh = () => {
      const datasets = state.runBatch ? `${state.runBatch.items.length} recipes · Review each recipe's inputs and resource estimate below.` : state.summary?.graph.datasets.map(item => item.label).join(', ') || 'No explicit datasets';
      $('runSetupSummary').innerHTML = `<strong>${escapeHtml(state.runBatch ? 'Batch submission' : state.summary?.title || 'Recipe')}</strong><p>${escapeHtml(datasets)}</p><p>${escapeHtml(`${$('ncpus').value} CPUs · ${$('memory_gb').value} GB memory · ${$('walltime').value} walltime`)}</p><small>Review the defaults below. Expand resource or runtime settings to make changes.</small>`;
      const step = /Queue|Submitting/.test($('submitButton').textContent) ? 2 : /Checking/.test($('submitButton').textContent) ? 1 : 0;
      $('runSteps').querySelectorAll('li').forEach((item, i) => { if (i === step) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current'); });
    };
    $('runModal').addEventListener('input', refresh); $('runModal').addEventListener('change', refresh);
    new MutationObserver(refresh).observe($('runModal'), {attributes: true, attributeFilter: ['hidden']});
    new MutationObserver(refresh).observe($('submitButton'), {childList: true, attributes: true, attributeFilter: ['disabled']});
    new MutationObserver(refresh).observe($('resourceHistoryStatus'), {childList: true});
  }
  function initialize() {
    $('undoRecipe').addEventListener('click', () => travel(false)); $('redoRecipe').addEventListener('click', () => travel(true));
    document.addEventListener('keydown', event => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || state.view !== 'editor' || document.querySelector('.modal-backdrop:not([hidden])')) return;
      if (event.target.matches('input,textarea,[contenteditable=true]')) return;
      event.preventDefault(); travel(event.shiftKey);
    });
    $('inspectorContent').addEventListener('input', captureEditor);
    $('inspectorContent').addEventListener('change', event => { if (event.target.id !== 'nodeOccurrence') captureEditor(); });
    $('inspectorContent').addEventListener('click', event => { if (event.target.closest('[data-remove-field]')) captureEditor(); });
    $('connectedOnly').addEventListener('change', updateConnections);
    $('resetLayout').addEventListener('click', () => { positions = null; saveLayout(); $('pipeline').classList.remove('arranged'); renderSummary(); });
    $('toggleLibrary').addEventListener('click', () => {
      const shell = document.querySelector('.shell');
      const hidden = window.innerWidth < 1200 ? !shell.classList.toggle('library-expanded') : shell.classList.toggle('library-collapsed');
      $('toggleLibrary').textContent = hidden ? 'Show library' : 'Hide library'; $('toggleLibrary').setAttribute('aria-expanded', String(!hidden)); scheduleConnections();
    });
    const libraryLabel = () => {
      const shell = document.querySelector('.shell');
      const shown = window.innerWidth < 1200 ? shell.classList.contains('library-expanded') : !shell.classList.contains('library-collapsed');
      $('toggleLibrary').textContent = shown ? 'Hide library' : 'Show library'; $('toggleLibrary').setAttribute('aria-expanded', String(shown));
    };
    window.addEventListener('resize', libraryLabel); libraryLabel();
    const separator = $('inspectorResize');
    const resize = width => { width = Math.max(280, Math.min(560, width)); document.querySelector('.shell').style.setProperty('--inspector-width', `${width}px`); separator.setAttribute('aria-valuenow', String(width)); scheduleConnections(); };
    separator.addEventListener('pointerdown', event => {
      if (event.button !== 0) return; event.preventDefault(); separator.setPointerCapture(event.pointerId);
      const start = event.clientX, width = $('recipeInspector').getBoundingClientRect().width;
      separator.onpointermove = e => resize(width + start - e.clientX);
      separator.onpointerup = separator.onpointercancel = () => { separator.onpointermove = null; };
    });
    separator.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return; event.preventDefault(); resize(Number(separator.getAttribute('aria-valuenow')) + (event.key === 'ArrowLeft' ? 20 : -20));
    });
    document.querySelectorAll('[data-collection]').forEach(button => button.addEventListener('click', () => {
      state.recipeCollection = button.dataset.collection;
      document.querySelectorAll('[data-collection]').forEach(item => item.setAttribute('aria-pressed', String(item === button))); renderLibrary();
    }));
    $('studioGlobalView').insertAdjacentHTML('afterbegin', '<div id="runWorkspaceNav" class="run-workspace-nav" hidden><div class="run-workspace-controls"><label>Scope <select id="runScope"><option value="all">All recipes</option><option id="runScopeRecipe" value="recipe">This recipe</option></select></label><div role="group" aria-label="Run views"><button class="button subtle small-button" data-run-tab="runs" type="button">Run history</button><button class="button subtle small-button" data-run-tab="results" type="button">Results</button><button class="button subtle small-button" data-run-tab="logs" type="button">Logs</button></div></div><p id="runContextSummary"></p></div>');
    $('runWorkspaceNav').querySelectorAll('[data-run-tab]').forEach(button => button.addEventListener('click', () => showRunTab(button.dataset.runTab)));
    $('runScope').addEventListener('change', () => $('runScope').value === 'recipe' ? setTab('runs') : setView('runs'));
    $('jobDetails').insertAdjacentHTML('afterbegin', '<p id="runHelp" class="run-help" role="status" hidden></p>');
    configureRunDialog();
  }
  return {initialize, resetRecipe, recordEdit, editorReady, discardEditor, ensureApplied, forgetNode, mountPipeline, filterConnections,
    filterGallery, decorateGallery, renderRunNavigation, runOutcome, renderRunHelp,
    hasPending: () => !!Object.keys(drafts).length, getDrafts: () => drafts,
    didSave: source => { baseline = source; }, travel};
})();
