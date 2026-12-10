/* A source-linked view of the recipe model. Edits use the existing YAML/undo flow. */
globalThis.StudioDiagnostics = (() => {
  let selected = '', panel = '', inputGroup = '', focusedScript = '', inspectedInput = '', documentation = new Map();
  let imageObserver, imageController = new AbortController();
  const images = new Map();
  const h = value => escapeHtml(value);
  const model = () => state.summary?.model;
  const source = key => model()?.sources[key];
  const pathKey = path => JSON.stringify(path);
  const display = value => value === undefined ? 'Not specified' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const action = (label, kind, key) => `<button type="button" class="button ghost small-button" data-dw-edit="${h(kind)}" data-source="${h(key)}" ${model()?.editable ? '' : 'disabled'}>${h(label)}</button>`;
  const sourceButton = key => `<button type="button" class="dw-source" data-dw-source="${h(key)}">YAML${source(key)?.line ? ` · line ${source(key).line}` : ''}</button>`;
  function reset() {
    selected = ''; panel = ''; inputGroup = ''; focusedScript = ''; inspectedInput = '';
    imageObserver?.disconnect(); imageController.abort(); imageController = new AbortController();
    for (const entry of images.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    images.clear(); $('dwFigureViewer')?.remove();
  }
  function inputName(group) {
    return StudioVariables.text(variableInfo(group));
  }
  function variableInfo(group) {
    return state.summary?.graph.variables.find(item => item.id === group.id) || group;
  }
  function revealSource(key) {
    const item = source(key); if (!item) return;
    setTab('yaml');
    const editor = $('yamlEditor');
    if (item.line) {
      const lines = state.yaml.split('\n');
      const start = lines.slice(0, item.line - 1).reduce((sum, line) => sum + line.length + 1, 0);
      editor.focus(); editor.setSelectionRange(start, start + (lines[item.line - 1] || '').length);
      editor.scrollTop = Math.max(0, (item.line - 5) * (parseFloat(getComputedStyle(editor).lineHeight) || 20));
    }
    $('yamlFeedback').hidden = false;
    $('yamlFeedback').textContent = `Definition: ${item.path.join(' → ')}${item.line ? ` · line ${item.line}` : ' · source line unavailable'}`;
  }
  function openComponent(kind, key) {
    const item = source(key); if (!item || !model().editable) return;
    const path = item.path;
    let id, occurrence = 0;
    if (kind === 'dataset') {
      const group = state.summary.graph.datasets.find(group => group.occurrences.some(entry => pathKey(entry.path) === pathKey(path)));
      if (!group) return;
      id = group.id; occurrence = group.occurrences.findIndex(entry => pathKey(entry.path) === pathKey(path));
    } else id = kind === 'diagnostic' || kind === 'profile' ? path[1] : `${path[1]}/${path[3]}`;
    selectItem(kind, id);
    setView(state.view);
    if (kind === 'dataset' && $('nodeOccurrence')) {
      $('nodeOccurrence').value = String(occurrence);
      $('nodeOccurrence').dispatchEvent(new Event('change'));
    }
    $('recipeInspector').scrollIntoView({block: 'nearest', behavior: 'smooth'});
  }
  function mountClose() {
    if (state.editorTab !== 'diagnostics' || $('dwCloseDetails')) return;
    const close = document.createElement('button'); close.id = 'dwCloseDetails'; close.type = 'button'; close.className = 'button ghost small-button'; close.textContent = 'Close details';
    close.onclick = () => { state.selected = null; setView(state.view); };
    $('inspectorContent').prepend(close);
  }
  function period(facets) {
    return facets.timerange || (facets.start_year !== undefined || facets.end_year !== undefined
      ? `${facets.start_year ?? '?'}–${facets.end_year ?? '?'}` : 'Not specified');
  }
  function renderInput(item) {
    const f = item.facets;
    return `<tr><td><strong>${h(f.dataset || 'Unnamed dataset')}</strong><small>${h(f.project || 'Project unspecified')} · ${StudioVariables.html(f, true)}</small></td><td>${h(f.exp || '—')}<small>${h(display(f.ensemble ?? 'Member unspecified'))}${f.grid ? ` · ${h(f.grid)}` : ''}</small></td><td>${h(period(f))}${item.unresolved ? '<small>Selection expands at runtime</small>' : ''}</td><td><button type="button" class="dw-source" data-dw-input="${h(item.id)}">Effective settings</button>${action('Edit dataset', 'dataset', item.source)}</td></tr>`;
  }
  function renderGroup(group) {
    const m = model(), profile = m.profiles.find(profile => profile.id === group.profile);
    const inputs = m.inputs.filter(item => item.group === group.id);
    const steps = profile?.steps || [];
    const activeSteps = steps.filter(step => step.enabled);
    return `<section class="dw-group" data-group="${h(group.id)}">
      <div class="dw-group-body"><div class="dw-section-head"><h3>${StudioVariables.html(variableInfo(group))}</h3><button type="button" class="button subtle small-button" data-dw-add-dataset="${h(group.id)}" ${m.editable ? '' : 'disabled'}>+ Dataset</button></div>
      ${StudioVariables.details(variableInfo(group))}<div class="dw-profile"><label>Prepare these datasets with<select data-dw-profile="${h(group.id)}" aria-label="Preprocessor for ${h(group.name)}" ${!m.editable || group.profile_overrides ? 'disabled' : ''}>${[...new Set([group.profile, ...m.profiles.map(p => p.id)])].map(name => `<option ${name === group.profile ? 'selected' : ''}>${h(name)}</option>`).join('')}</select></label><button type="button" class="button subtle small-button" data-dw-builder="${h(group.profile)}" ${!m.editable || !profile || profile.builtin ? 'disabled' : ''}>Edit preparation</button></div>
      ${group.profile_overrides ? '<p class="dw-note">Dataset definitions specify a profile. Edit those definitions to change the assignment; Core runs one profile for this whole group.</p>' : ''}
      <details class="dw-technical"><summary>Preparation steps & variable settings</summary><p class="dw-steps">${activeSteps.length ? activeSteps.map(step => h(step.name)).join(' → ') : 'ESMValCore default processing'}${steps.some(step => !step.enabled) ? ` · ${steps.filter(step => !step.enabled).length} disabled` : ''}</p><p class="dw-note">${profile?.custom_order ? 'Custom step order' : 'Core step order'} · ${profile?.groups.length || 0} group(s) use this profile. Built-in loading, fixes and saving also apply.</p><div class="dw-actions">${action('Edit variable group', 'variable', group.source)}${sourceButton(group.source)}</div></details>
      <div class="dw-table-wrap"><table class="dw-input-table"><thead><tr><th>Dataset / variable</th><th>Experiment / member</th><th>Period</th><th>Definition</th></tr></thead><tbody>${inputs.map(renderInput).join('')}</tbody></table></div>
      ${inputs.length ? '' : '<p class="dw-note">No datasets connected. Add a dataset to provide this input.</p>'}</div></section>`;
  }
  function inputDetails() {
    const input = model().inputs.find(item => item.id === inspectedInput && item.diagnostic === selected);
    if (!input) return '';
    const origins = input.origins;
    const rows = Object.entries(input.facets).map(([key, value]) => {
      const origin = source(origins[key]);
      const fromDataset = origin?.path.includes('datasets') || origin?.path.includes('additional_datasets');
      return `<tr><th>${h(key)}</th><td>${h(display(value))}</td><td>${fromDataset ? h(input.scope) + ' dataset' : 'Variable group / default'} ${sourceButton(origins[key])}</td></tr>`;
    }).join('');
    return `<section class="dw-effective"><div class="dw-section-head"><h3>Effective input: ${h(input.facets.dataset)}</h3><button type="button" class="button ghost small-button" data-dw-close-input>Close</button></div><p class="dw-note">Dataset values override variable values. These are declared settings; files, CMOR defaults and scientific compatibility have not been checked.</p><div class="dw-table-wrap"><table><thead><tr><th>Setting</th><th>Effective value</th><th>Source</th></tr></thead><tbody>${rows}</tbody></table></div>${input.supplementaries.length ? `<h4>Explicit supplementary inputs</h4><pre>${h(JSON.stringify(input.supplementaries, null, 2))}</pre>` : '<p class="dw-note">Derived variables and any automatic supplementary inputs are resolved by Core at runtime.</p>'}</section>`;
  }
  function taskButton(id) {
    return `<button type="button" class="dw-task-link" data-dw-task="${h(id)}">${h(id)}</button>`;
  }
  function scriptCard(script) {
    const docs = documentation.get(scriptSourceUrl(script.path));
    return `<details class="dw-script" data-script="${h(script.id)}" ${focusedScript === script.id ? 'open' : ''}><summary><strong>${h(script.name)}</strong><span>${script.ancestors.length} connected input task${script.ancestors.length === 1 ? '' : 's'}</span></summary><div class="dw-script-body">
      <details class="dw-docs" data-doc-script="${h(script.path)}" ${focusedScript === script.id ? 'open' : ''}><summary>Read the method</summary><div class="dw-doc-content">${h(docs || 'Open to read documentation from the installed script.')}</div></details>
      <div class="dw-ancestors"><span>Receives ${script.implicit_ancestors ? '(implicit: all variable groups)' : '(explicit connections)'}</span>${script.ancestors.length ? script.ancestors.map(taskButton).join('') : '<p>No input tasks selected</p>'}</div>
      ${script.ancestor_patterns.some(pattern => /[*?[]/.test(pattern)) ? `<p class="dw-note">Patterns: ${h(script.ancestor_patterns.join(', '))}</p>` : ''}
      <div class="dw-actions">${action('Edit script & inputs', 'script', script.source)}</div>
      <details class="dw-technical"><summary>Code, parameters & YAML</summary><code>${h(script.path || 'Script path missing')}</code><pre>${h(JSON.stringify(script.parameters, null, 2))}</pre><div class="dw-actions">${sourceButton(script.source)}<button type="button" class="button ghost small-button" data-dw-code="${h(script.id)}" ${script.path ? '' : 'disabled'}>View code</button></div></details></div></details>`;
  }
  async function loadDocumentation(details) {
    if (!details.open) return;
    const path = details.dataset.docScript;
    const url = scriptSourceUrl(path);
    if (documentation.has(url)) return;
    const content = details.querySelector('.dw-doc-content'); content.textContent = 'Loading script documentation…';
    try {
      const result = await api(url);
      const text = result.documentation || 'No module documentation is available. View the code or consult the recipe documentation.';
      documentation.set(url, text); content.textContent = text;
    } catch (error) { content.textContent = error.message; }
  }
  function recipeFigures() {
    const info = state.libraryInfo || {};
    return (info.figures || (info.figure ? [info.figure] : [])).filter(figure => figure.url?.startsWith('/api/docs-figure/'));
  }
  function figuresFor(diagnostic) {
    const figures = recipeFigures().filter(figure => figure.scope === 'recipe');
    const paths = model().scripts.filter(script => script.diagnostic === diagnostic.id).map(script => script.path);
    const linked = figures.filter(figure => figure.scripts?.some(path => paths.some(current => current === path || current.endsWith('/' + path))));
    if (linked.length) return linked;
    const unlinked = figures.filter(figure => !figure.scripts?.length);
    const number = /^(?:figure|fig)[_ -]?(\d+[a-z]?(?:\.\d+)*)$/i.exec(diagnostic.id)?.[1].toLowerCase();
    // A numbered task with variants (e.g. Figure_3b and Figure_3b-2) is
    // ambiguous without an explicit mapping. Keep its examples at recipe level.
    if (number && model().diagnostics.some(item => item.id.toLowerCase().startsWith(diagnostic.id.toLowerCase() + '-'))) return [];
    if (number) return unlinked.filter(figure => figure.figure_id === number);
    return model().diagnostics.length === 1 ? unlinked : [];
  }
  function figureCaption(figure) {
    return (figure.caption || 'Example output from the documentation').replace(/:(?:sup|sub):`([^`]+)`/g, '$1').replace(/\\ /g, ' ').replace(/\\/g, '');
  }
  function thumbnails(figures, limit = figures.length) {
    return `<div class="dw-thumbnails">${figures.slice(0, limit).map(figure => `<button type="button" class="dw-thumbnail" data-dw-figure="${h(figure.url)}" aria-label="Enlarge documentation example: ${h(figureCaption(figure))}"><span class="dw-thumb-image"><span>Loading example…</span><img data-dw-image="${h(figure.url)}" alt="${h(figureCaption(figure))}" decoding="async" hidden></span><span class="dw-thumb-caption">${h(figureCaption(figure))}</span></button>`).join('')}</div>`;
  }
  async function loadImage(image) {
    const path = image.dataset.dwImage, signal = imageController.signal;
    if (!path?.startsWith('/api/docs-figure/')) return;
    let entry = images.get(path);
    if (!entry) {
      entry = {};
      entry.promise = (async () => {
        const response = await fetch(appUrl(path), {headers: requestHeaders(), signal});
        if (response.status === 401) showAuth('The token is no longer valid. Enter the token from the server terminal.');
        if (!response.ok) throw Error('Example unavailable');
        const blob = await response.blob();
        if (signal.aborted) return null;
        return entry.url = URL.createObjectURL(blob);
      })();
      images.set(path, entry);
    }
    try {
      const url = await entry.promise;
      if (!url || signal.aborted || !image.isConnected) return;
      image.src = url; await image.decode();
      if (signal.aborted || !image.isConnected) return;
      image.hidden = false; image.previousElementSibling.hidden = true;
    } catch (_) {
      if (!signal.aborted && image.isConnected) image.previousElementSibling.textContent = 'Example unavailable';
    }
  }
  function observeImages(root) {
    imageObserver?.disconnect();
    imageObserver = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) {imageObserver.unobserve(entry.target); loadImage(entry.target.querySelector('img'));}
    }), {rootMargin: '200px'});
    root.querySelectorAll('.dw-thumb-image').forEach(frame => imageObserver.observe(frame));
  }
  function openFigure(path) {
    const figure = recipeFigures().find(item => item.url === path); if (!figure) return;
    $('dwFigureViewer')?.remove();
    const dialog = document.createElement('dialog'); dialog.id = 'dwFigureViewer'; dialog.className = 'dw-figure-viewer';
    dialog.setAttribute('aria-labelledby', 'dwFigureTitle');
    dialog.innerHTML = `<div class="dw-section-head"><h2 id="dwFigureTitle">Documentation example</h2><button type="button" class="button ghost small-button">Close</button></div><div class="dw-full-image"><span>Loading example…</span><img data-dw-image="${h(path)}" alt="${h(figureCaption(figure))}" hidden></div><p>${h(figureCaption(figure))}</p>${figure.mapping_note ? `<p class="dw-note">${h(figure.mapping_note)}</p>` : ''}<p class="dw-note">Example from the recipe documentation, not a result from your run.</p>`;
    document.body.append(dialog);
    const trigger = [...$('diagnosticWorkspace').querySelectorAll('[data-dw-figure]')].find(button => button.dataset.dwFigure === path);
    dialog.querySelector('button').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {dialog.remove(); trigger?.focus({preventScroll: true});});
    dialog.showModal(); loadImage(dialog.querySelector('img'));
  }
  function renderFlow(diagnostic, detail) {
    const m = model(), groups = m.groups.filter(item => item.diagnostic === diagnostic.id);
    const scripts = m.scripts.filter(item => item.diagnostic === diagnostic.id);
    const externalInputs = scripts.flatMap(script => script.ancestors).filter(id => !groups.some(group => group.id === id) && !scripts.some(script => script.id === id));
    const current = selected === diagnostic.id ? panel : '';
    const figures = figuresFor(diagnostic);
    const inputRows = groups.slice(0, 3).map(group => `<button type="button" class="dw-input-link" data-dw-input-group="${h(group.id)}"><strong>${StudioVariables.html(variableInfo(group))}</strong><span>${groups.filter(item => item.short_name === group.short_name).length > 1 ? `${h(group.name)} · ` : ''}${group.inputs.length} dataset selection${group.inputs.length === 1 ? '' : 's'}</span></button>`).join('');
    return `<article class="dw-diagnostic-row" data-dw-diagnostic="${h(diagnostic.id)}" aria-label="${h(diagnostic.title)}"><div class="dw-flow" aria-label="Inputs flow into the diagnostic, which produces outputs">
      <section class="dw-flow-inputs ${current === 'inputs' ? 'dw-current' : ''}"><h3>Inputs</h3>${inputRows || `<p class="dw-note">${externalInputs.length ? 'Results from other diagnostics' : 'No direct data inputs'}</p>`}${groups.length > 3 ? `<p class="dw-note">+ ${groups.length - 3} more inputs</p>` : ''}${groups.length && externalInputs.length ? '<p class="dw-note">Also uses other diagnostics</p>' : ''}<button type="button" class="button ghost small-button" data-dw-panel="inputs" aria-expanded="${current === 'inputs'}" aria-controls="dwPanel">Review inputs</button></section>
      <span class="dw-flow-arrow" aria-hidden="true">→</span>
      <section class="dw-purpose ${current === 'analysis' ? 'dw-current' : ''}"><div class="dw-flow-label">Diagnostic</div><h2>${h(diagnostic.title)}</h2><p class="dw-purpose-summary">${h(diagnostic.description || 'Read the method to understand this diagnostic.')}</p><button type="button" class="button subtle small-button" data-dw-panel="analysis" aria-expanded="${current === 'analysis'}" aria-controls="dwPanel">Method & settings</button><button type="button" class="button primary small-button" data-dw-editor="${h(diagnostic.id)}" ${scripts.length ? '' : 'disabled'}>Code & parameters${globalThis.StudioDiagnosticEditor?.hasDraft(diagnostic.id) ? ' · draft' : ''}</button></section>
      <span class="dw-flow-arrow" aria-hidden="true">→</span>
      <section class="dw-flow-outputs ${current === 'outputs' ? 'dw-current' : ''}"><h3>Outputs</h3>${figures.length ? `${thumbnails(figures, 2)}<p class="dw-note">Documentation example${figures.length > 1 ? 's' : ''}${figures.length > 2 ? ` · + ${figures.length - 2} more` : ''}</p>` : '<p class="dw-note">No diagnostic preview available.</p>'}<button type="button" class="button ghost small-button" data-dw-panel="outputs" aria-expanded="${current === 'outputs'}" aria-controls="dwPanel">Explore outputs</button></section>
      </div>${selected === diagnostic.id ? detail : ''}</article>`;
  }
  function choosePanel(next, groupId = '', diagnosticId = selected) {
    if (selected !== diagnosticId) inputGroup = '';
    selected = diagnosticId;
    panel = next; inspectedInput = '';
    if (groupId) inputGroup = groupId;
    const scripts = model()?.scripts.filter(item => item.diagnostic === selected) || [];
    focusedScript = scripts.length === 1 ? scripts[0].id : '';
    state.selected = null; setView(state.view); render();
    if (next) { $('dwPanelHeading')?.focus({preventScroll: true}); $('dwPanel')?.scrollIntoView({block: 'nearest'}); }
  }
  function render() {
    const root = $('diagnosticWorkspace'); if (!root) return;
    const m = model();
    if (!m) { root.innerHTML = '<p class="empty-state">Open valid recipe YAML to explore its diagnostics.</p>'; return; }
    if (!m.diagnostics.some(item => item.id === selected)) {
      selected = m.diagnostics.find(item => state.selected?.kind === 'diagnostic' && item.id === state.selected.id)?.id || m.diagnostics[0]?.id || '';
      inputGroup = '';
    }
    const diagnostic = m.diagnostics.find(item => item.id === selected);
    if (!diagnostic) { root.innerHTML = `<p class="empty-state">This recipe has no diagnostics yet.</p><button type="button" class="button primary" id="dwCustomDiagnostic" ${m.editable ? '' : 'disabled'}>Create custom diagnostic…</button> <button type="button" class="button subtle" id="dwFirstDiagnostic" ${m.editable ? '' : 'disabled'}>Add diagnostic manually</button>`; root.querySelector('#dwCustomDiagnostic').onclick = () => StudioDiagnosticWizard.open(); root.querySelector('#dwFirstDiagnostic').onclick = () => {state.selected = {kind: 'diagnostic', id: ''}; setView(state.view); mountCreateForm('diagnostic');}; return; }
    const groups = m.groups.filter(item => item.diagnostic === selected), scripts = m.scripts.filter(item => item.diagnostic === selected);
    const issues = m.issues;
    const downstream = m.edges.filter(edge => scripts.some(script => script.id === edge.from) && !scripts.some(script => script.id === edge.to));
    if (!groups.some(item => item.id === inputGroup)) inputGroup = groups[0]?.id || '';
    const currentGroup = groups.find(item => item.id === inputGroup);
    const externalInputs = [...new Set(scripts.flatMap(script => script.ancestors).filter(id => !groups.some(group => group.id === id) && !scripts.some(script => script.id === id)))];
    let content = '';
    if (panel === 'inputs') content = `<div class="dw-section-head"><label class="dw-input-picker">Input<select id="dwInputGroup" aria-label="Choose input">${groups.map(group => `<option value="${h(group.id)}" ${group.id === inputGroup ? 'selected' : ''}>${h(inputName(group))} · ${h(group.name)} · ${group.inputs.length} datasets</option>`).join('')}</select></label><button type="button" class="button subtle small-button" data-dw-create="variable" ${m.editable ? '' : 'disabled'}>+ Input</button></div>${currentGroup ? renderGroup(currentGroup) : '<p class="dw-note">This diagnostic has no direct variable inputs.</p>'}${externalInputs.length ? `<h3>Inputs from other diagnostics</h3>${externalInputs.map(taskButton).join('')}` : ''}${inputDetails()}<p class="dw-note">Data availability and scientific compatibility have not been checked.</p>`;
    if (panel === 'analysis') content = `<p class="dw-method-description">${h(diagnostic.description || 'No method description is provided in this recipe. Read the script documentation below.')}</p><div class="dw-section-head"><p class="dw-note">${scripts.length === 1 ? 'One script performs this diagnostic.' : `${scripts.length} scripts make up this diagnostic. Open one to see what it does.`}</p><button type="button" class="button subtle small-button" data-dw-add-script ${m.editable ? '' : 'disabled'}>+ Script</button></div>${scripts.map(scriptCard).join('')}<div class="dw-actions dw-analysis-actions">${action('Edit description', 'diagnostic', diagnostic.source)}</div>`;
    if (panel === 'outputs') content = `<section class="dw-products">${figuresFor(diagnostic).length ? `<p class="dw-note">Documentation examples · click to enlarge</p>${thumbnails(figuresFor(diagnostic))}` : ''}<p>The expected outputs are described in the recipe and script documentation.</p><div class="dw-actions"><button type="button" class="button subtle" data-dw-about>Documentation & examples</button><button type="button" class="button ghost" data-dw-panel="analysis">Read the method</button>${state.runAccess ? '<button type="button" class="button ghost" data-dw-results>Run results</button>' : ''}</div><p class="dw-note">This recipe does not list its output products separately.</p>${downstream.length ? `<h3>Used by another diagnostic</h3>${downstream.map(edge => taskButton(edge.to)).join('')}` : ''}</section>`;
    const detail = `<section id="dwPanel" class="dw-detail-panel" ${panel ? '' : 'hidden'}><div class="dw-section-head dw-panel-heading"><h2 id="dwPanelHeading" tabindex="-1">${{inputs: 'Inputs', analysis: 'Method & settings', outputs: 'Outputs'}[panel] || ''} · ${h(diagnostic.title)}</h2><button type="button" class="button ghost small-button" data-dw-panel="">Close details</button></div>${content}</section>`;
    const assigned = new Set(m.diagnostics.flatMap(item => figuresFor(item).map(figure => figure.url)));
    const sharedFigures = recipeFigures().filter(figure => !assigned.has(figure.url));
    root.innerHTML = `<div class="dw-toolbar"><p class="dw-count">${m.diagnostics.length} diagnostic${m.diagnostics.length === 1 ? '' : 's'}</p><button type="button" class="button primary small-button" id="dwCustomDiagnostic" ${m.editable ? '' : 'disabled'}>Create custom diagnostic…</button><details class="dw-options"><summary>Advanced tools</summary><div><button type="button" data-dw-tab="yaml">YAML editor</button><button type="button" data-dw-tab="pipeline">Complete recipe graph</button><button type="button" data-dw-tab="builder">Preprocessor builder</button><button type="button" data-dw-tab="changes">Review changes</button><button type="button" data-dw-tab="config">Configuration</button><button type="button" data-dw-save-as>Save a copy</button><button type="button" data-dw-export>Export notebook</button><button type="button" data-dw-create="diagnostic" ${m.editable ? '' : 'disabled'}>Add diagnostic</button>${sourceButton(diagnostic.source)}</div></details></div>
      ${issues.length ? `<details class="dw-issues"><summary>${m.editable ? `${issues.length} item${issues.length === 1 ? '' : 's'} to review` : 'This recipe requires YAML editing'}</summary>${issues.map(item => `<p class="dw-issue ${item.severity === 'error' ? 'dw-error' : ''}">${h(item.message)} ${sourceButton(item.source)}</p>`).join('')}</details>` : ''}
      <div class="dw-diagnostics">${m.diagnostics.map(item => renderFlow(item, detail)).join('')}</div>
      ${sharedFigures.length ? `<section class="dw-recipe-examples"><h3>Recipe documentation examples</h3><p class="dw-note">These examples are not linked to a specific diagnostic.</p>${thumbnails(sharedFigures)}</section>` : ''}`;
    root.querySelector('#dwCustomDiagnostic').onclick = () => StudioDiagnosticWizard.open();
    root.querySelectorAll('[data-dw-panel]').forEach(button => button.onclick = () => choosePanel(button.dataset.dwPanel, '', button.closest('[data-dw-diagnostic]')?.dataset.dwDiagnostic || selected));
    root.querySelectorAll('[data-dw-input-group]').forEach(button => button.onclick = () => choosePanel('inputs', button.dataset.dwInputGroup, button.closest('[data-dw-diagnostic]').dataset.dwDiagnostic));
    root.querySelectorAll('[data-dw-figure]').forEach(button => button.onclick = () => openFigure(button.dataset.dwFigure));
    root.querySelector('.dw-options').addEventListener('click', event => {
      if (event.target.closest('button')) root.querySelector('.dw-options').open = false;
    }, true);
    root.querySelectorAll('[data-dw-editor]').forEach(button => button.onclick = () => StudioDiagnosticEditor.open(button.dataset.dwEditor));
    observeImages(root);
    root.querySelector('#dwInputGroup')?.addEventListener('change', event => {inputGroup = event.target.value; inspectedInput = ''; render();});
    root.querySelectorAll('[data-dw-tab]').forEach(button => button.onclick = () => {root.querySelector('.dw-options').open = false; setTab(button.dataset.dwTab);});
    root.querySelector('[data-dw-save-as]').onclick = () => saveRecipe(true);
    root.querySelector('[data-dw-export]').onclick = () => exportRecipeNotebook();
    root.querySelectorAll('.dw-script').forEach(details => details.addEventListener('toggle', () => {if (!details.isConnected) return; if (details.open) focusedScript = details.dataset.script; else if (focusedScript === details.dataset.script) focusedScript = '';}));
    root.querySelectorAll('[data-dw-source]').forEach(button => button.onclick = () => revealSource(button.dataset.dwSource));
    root.querySelectorAll('[data-dw-edit]').forEach(button => button.onclick = () => openComponent(button.dataset.dwEdit, button.dataset.source));
    root.querySelectorAll('[data-dw-input]').forEach(button => button.onclick = () => { inspectedInput = button.dataset.dwInput; render(); root.querySelector('.dw-effective')?.scrollIntoView({block: 'nearest'}); });
    root.querySelector('[data-dw-close-input]')?.addEventListener('click', () => { inspectedInput = ''; render(); });
    root.querySelectorAll('[data-dw-profile]').forEach(select => select.onchange = () => assignProfile(select));
    root.querySelectorAll('[data-dw-builder]').forEach(button => button.onclick = () => { state.builderProfile = button.dataset.dwBuilder; setTab('builder'); });
    root.querySelectorAll('[data-dw-code]').forEach(button => button.onclick = () => StudioDiagnosticEditor.open(selected, button.dataset.dwCode));
    root.querySelectorAll('[data-dw-task]').forEach(button => button.onclick = () => focusTask(button.dataset.dwTask));
    root.querySelectorAll('[data-doc-script]').forEach(details => {details.addEventListener('toggle', () => loadDocumentation(details)); if (details.open) loadDocumentation(details);});
    root.querySelectorAll('[data-dw-create]').forEach(button => button.onclick = () => { state.selected = {kind: 'diagnostic', id: selected}; setView(state.view); mountCreateForm(button.dataset.dwCreate); });
    root.querySelectorAll('[data-dw-add-dataset]').forEach(button => button.onclick = () => {
      state.selected = {kind: 'variable', id: button.dataset.dwAddDataset}; setView(state.view); mountCreateForm('dataset');
      const scope = $('createScope'); if (scope) {scope.value = 'variable'; scope.dispatchEvent(new Event('change'));}
    });
    root.querySelector('[data-dw-add-script]')?.addEventListener('click', () => {selectItem('diagnostic', selected); setView(state.view); $('scriptPath')?.focus();});
    root.querySelector('[data-dw-about]')?.addEventListener('click', () => setTab('about'));
    root.querySelector('[data-dw-results]')?.addEventListener('click', () => setTab('results'));
  }
  async function assignProfile(select) {
    const group = model().groups.find(item => item.id === select.dataset.dwProfile);
    if (globalThis.StudioUX?.ensureApplied() === false) {select.value = group.profile; return;}
    const yaml = state.yaml; select.disabled = true;
    try {
      const result = await post('/variable/preprocessor', {yaml, diagnostic: group.diagnostic, variable: group.name, profile: select.value});
      if (state.yaml !== yaml) throw Error('The recipe changed. Please choose the profile again.');
      applyEdit(result); toast('Preprocessing assignment updated in YAML.');
    } catch (error) {select.value = group.profile; select.disabled = false; toast(error.message, true);}
  }
  function focusTask(id) {
    const m = model(), task = [...m.groups, ...m.scripts].find(item => item.id === id); if (!task) return;
    selected = task.diagnostic;
    panel = m.groups.includes(task) ? 'inputs' : 'analysis';
    inputGroup = panel === 'inputs' ? task.id : '';
    focusedScript = panel === 'analysis' ? task.id : '';
    inspectedInput = ''; state.selected = null; setView(state.view); render();
    const root = $('diagnosticWorkspace');
    const item = [...root.querySelectorAll('[data-group],[data-script]')].find(el => (el.dataset.group || el.dataset.script) === id);
    item?.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    if (item) {item.classList.add('dw-highlight'); setTimeout(() => item.classList.remove('dw-highlight'), 1500);}
  }
  function mountAncestors(editor, item, settings) {
    const m = model(), current = Array.isArray(settings.ancestors) ? settings.ancestors : m.groups.filter(group => group.diagnostic === item.diagnostic).map(group => group.name);
    const candidates = [...new Set([...current, ...[...m.groups, ...m.scripts].filter(task => task.id !== item.id).map(task => task.diagnostic === item.diagnostic ? task.name : task.id)])];
    editor.querySelector('#nodeFields').insertAdjacentHTML('beforeend', `<div class="node-field-row"><div class="field">Input tasks<input type="hidden" data-field="ancestors" value="${h(JSON.stringify(current))}"><div class="dw-task-choices">${candidates.map((task, index) => `<label><input type="checkbox" id="dwAncestor${index}" data-dw-ancestor="${h(task)}" ${current.includes(task) ? 'checked' : ''}>${h(task)}</label>`).join('')}</div><p class="hint">${'ancestors' in settings ? 'Explicit input tasks and patterns.' : 'Currently inherited from all variable groups; changing this selection makes it explicit.'} Apply to recipe to save connections.</p></div><button type="button" class="node-remove" data-remove-field="ancestors" aria-label="Restore implicit input tasks">×</button></div>`);
    editor.querySelectorAll('[data-dw-ancestor]').forEach(checkbox => checkbox.addEventListener('change', () => {
      const field = editor.querySelector('[data-field="ancestors"]');
      field.value = JSON.stringify([...editor.querySelectorAll('[data-dw-ancestor]:checked')].map(input => input.dataset.dwAncestor));
      field.dispatchEvent(new Event('input', {bubbles: true}));
    }));
  }
  document.addEventListener('click', event => {
    if (state.editorTab !== 'diagnostics' || !panel && !state.selected) return;
    if (event.target.closest('#dwPanel, #recipeInspector, dialog, .modal-backdrop, button, a, input, select, textarea, label, summary, #pendingEdits')) return;
    panel = ''; state.selected = null; setView(state.view); render();
  });
  return {reset, render, revealSource, mountAncestors, mountClose};
})();
