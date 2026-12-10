/* Editable diagnostic code and recipe parameters, with isolated local revisions. */
globalThis.StudioDiagnosticEditor = (() => {
  const drafts = new Map();
  let dialog, current, baseline, originalCode = null, request = 0, saving = false, returnFocus;
  let language = '', highlightTimer, highlightController, resizeObserver, viewing = null;
  const h = value => escapeHtml(value);
  const scripts = () => viewing?.scripts || state.summary?.model?.scripts || [];
  const fingerprint = script => JSON.stringify([script.path, script.parameters]);
  const typeOf = value => value === null || typeof value === 'object' ? 'json' : typeof value;
  const rawValue = value => typeOf(value) === 'json' ? JSON.stringify(value, null, 2) : String(value);
  const rows = () => [...dialog.querySelectorAll('.de-parameter')].map(row => ({
    name: row.querySelector('[data-param-name]').value,
    type: row.querySelector('[data-param-type]').value,
    raw: row.querySelector('[data-param-value]').value,
  }));
  function rowMarkup(name, value, type = typeOf(value)) {
    const raw = typeof value === 'string' && type === 'json' ? value : rawValue(value);
    return `<div class="de-parameter"><div><input data-param-name aria-label="Parameter name" value="${h(name)}"><button type="button" class="button ghost small-button" data-remove-param aria-label="Remove ${h(name || 'parameter')}">×</button></div><select data-param-type aria-label="Type of ${h(name || 'parameter')}">${['string', 'number', 'boolean', 'json'].map(kind => `<option ${kind === type ? 'selected' : ''}>${kind}</option>`).join('')}</select><textarea data-param-value aria-label="Value of ${h(name || 'parameter')}" rows="${type === 'json' ? 4 : 1}" spellcheck="false">${h(raw)}</textarea></div>`;
  }
  function capture() {
    if (viewing || !dialog?.open || !current || saving) return;
    const draft = {code: $('deCode').value, parameters: rows(), baseline, originalCode};
    const unchanged = draft.code === (originalCode ?? '') && JSON.stringify(draft.parameters) === JSON.stringify(
      Object.entries(current.parameters).map(([name, value]) => ({name, type: typeOf(value), raw: rawValue(value)})));
    if (unchanged) drafts.delete(current.id); else drafts.set(current.id, draft);
    $('deDraftStatus').textContent = unchanged ? 'Changes apply to this script only.' : 'Pending edits · closing keeps this draft.';
  }
  function stopHighlighting() {
    clearTimeout(highlightTimer); highlightController?.abort();
  }
  function syncCodeScroll() {
    const input = $('deCode'), painted = $('deHighlight');
    // Match the textarea's content viewport, including its native scrollbars.
    painted.style.width = `${input.clientWidth}px`; painted.style.height = `${input.clientHeight}px`;
    $('deGutter').style.height = `${input.clientHeight}px`;
    painted.scrollTop = input.scrollTop; painted.scrollLeft = input.scrollLeft;
    $('deGutter').scrollTop = input.scrollTop;
  }
  function paintCode(lines) {
    const source = $('deCode').value;
    // Server HTML is escaped by Pygments. Unsaved text uses the same escaping
    // locally until its debounced response arrives; never paint stale text.
    $('deHighlight').innerHTML = lines ? lines.join('\n') + (source.endsWith('\n') ? '\n' : '') : h(source);
    // A zero-width final character gives an empty last line its full height.
    $('deHighlight').append(document.createTextNode('\u200b'));
    const count = source.split('\n').length;
    $('deGutter').textContent = Array.from({length: count}, (_, index) => index + 1).join('\n');
    $('deCodeMeta').textContent = language ? `${language} · ${count} line${count === 1 ? '' : 's'}` : '';
    syncCodeScroll();
  }
  function highlightCode() {
    stopHighlighting(); paintCode();
    if (!language) return;
    const source = $('deCode').value, seq = request, lang = language;
    highlightTimer = setTimeout(async () => {
      const controller = new AbortController(); highlightController = controller;
      try {
        const result = await api('/scripts/highlight', {method: 'POST', signal: controller.signal,
          body: JSON.stringify({source, language: lang})});
        if (!controller.signal.aborted && seq === request && dialog?.open && $('deCode').value === source) paintCode(result.highlighted_lines);
      } catch (_) { /* Keep the exact, editable plain text if highlighting is unavailable. */ }
    }, 200);
  }
  function close() {
    if (saving) return;
    capture(); request++; stopHighlighting(); resizeObserver?.disconnect(); dialog?.close();
    const readOnly = Boolean(viewing);
    viewing?.controller.abort(); viewing = null; current = null;
    if (!readOnly) StudioDiagnostics.render();
    if (returnFocus?.isConnected) returnFocus.focus({preventScroll: true});
  }
  function reset() { request++; stopHighlighting(); resizeObserver?.disconnect(); viewing?.controller.abort(); viewing = null; drafts.clear(); dialog?.remove(); dialog = null; current = null; }
  async function load(id) {
    capture();
    current = scripts().find(script => script.id === id); if (!current) return;
    const seq = ++request, script = current, draft = viewing ? null : drafts.get(id);
    stopHighlighting(); language = '';
    baseline = draft?.baseline || fingerprint(script); originalCode = draft?.originalCode ?? null;
    $('deScriptSelect').value = id;
    $('dePath').textContent = script.path;
    $('deCode').value = draft?.code || ''; $('deCode').disabled = true;
    $('deCode').scrollTop = 0; $('deCode').scrollLeft = 0; paintCode(); $('deCopy').disabled = $('deDownload').disabled = true;
    $('deParameters').innerHTML = draft ? draft.parameters.map(param => rowMarkup(param.name, param.raw, param.type)).join('')
      : Object.entries(script.parameters || {}).map(([key, value]) => rowMarkup(key, value)).join('')
        || (viewing ? `<p class="dw-note">${script.parameters == null ? 'Recipe parameters were not included with this source copy.' : 'No parameters are configured for this script.'}</p>` : '');
    $('deParameters').querySelectorAll('input,select,textarea,button').forEach(input => input.disabled = Boolean(viewing) || !state.summary?.model?.editable);
    if (viewing) $('deParameters').querySelectorAll('[data-remove-param]').forEach(button => button.hidden = true);
    $('deMessage').textContent = 'Loading script…'; $('deMessage').classList.remove('de-error');
    $('deDraftStatus').textContent = viewing ? viewing.note : draft ? 'Pending edits · closing keeps this draft.' : 'Changes apply to this script only.';
    $('deMethod').textContent = '';
    try {
      const result = viewing ? await viewing.loadSource(script.sourceEntry, viewing.controller.signal) : await api(scriptSourceUrl(script.path));
      if (seq !== request || !dialog?.open) return;
      originalCode = draft?.originalCode ?? result.source;
      $('deCode').value = draft ? draft.code : result.source; $('deCode').disabled = !viewing && !state.summary.model.editable;
      language = result.language; $('deCopy').disabled = $('deDownload').disabled = false;
      if ($('deCode').value === result.source) paintCode(result.highlighted_lines); else highlightCode();
      $('deMethod').textContent = result.documentation || 'This script has no module documentation. Its configured parameters are shown alongside the code.';
      $('deMessage').textContent = viewing ? result.provenance || (result.external_reference
        ? 'Current file referenced by this saved recipe; code was not archived with the run.'
        : result.local_copy ? 'Saved local script revision.' : 'Current installed diagnostic; its execution-time version was not archived.') : result.external_reference
        ? 'Current file referenced by this run; code was not archived with the run. Applying changes creates a local copy.'
        : result.local_copy ? 'Editing a local copy. Applying code changes saves a new revision.' : 'Applying code changes creates a local copy and updates this recipe.';
      capture();
    } catch (error) {
      if (seq === request && dialog?.open) $('deMessage').textContent = error.message + (viewing ? '' : ' You can still edit the recipe parameters.');
    }
  }
  function values() {
    const parameters = Object.create(null);
    for (const {name, type, raw} of rows()) {
      if (!name.trim() || name !== name.trim()) throw Error('Give every parameter a name without surrounding spaces.');
      if (name in parameters) throw Error(`Duplicate parameter: ${name}`);
      if (['script', 'ancestors'].includes(name)) throw Error(`Edit ${name} through Method & settings.`);
      let value = raw;
      if (type === 'number') {
        if (!raw.trim() || !Number.isFinite(Number(raw))) throw Error(`${name} needs a number.`);
        value = Number(raw);
      } else if (type === 'boolean') {
        if (!['true', 'false'].includes(raw.trim())) throw Error(`${name} must be true or false.`);
        value = raw.trim() === 'true';
      } else if (type === 'json') {
        try { value = JSON.parse(raw); } catch (_) { throw Error(`${name} needs valid JSON for a list, object or null.`); }
      }
      parameters[name] = value;
    }
    return parameters;
  }
  async function apply() {
    if (viewing || saving || !current || !state.summary?.model?.editable) return;
    capture();
    const script = scripts().find(item => item.id === current.id), yaml = state.yaml, version = state.recipeVersion;
    try {
      if (!script || fingerprint(script) !== baseline) throw Error('This script changed elsewhere. Reset to its current definition before applying your draft.');
      const parameters = values();
      const code = originalCode !== null && $('deCode').value !== originalCode ? $('deCode').value : null;
      saving = true; $('deApply').disabled = true;
      const result = await post('/scripts/edit', {yaml, diagnostic: script.diagnostic, name: script.name, source: code, parameters, ...evaluationScriptContext()});
      if (version !== state.recipeVersion || yaml !== state.yaml) throw Error('The recipe changed while saving. Your draft is kept; apply it again to the current recipe.');
      drafts.delete(script.id); current = null;
      applyEdit(result);
      saving = false; await load(script.id);
      $('deMessage').textContent = result.created_copy ? `Local copy saved. The recipe now uses ${result.script_path}` : 'Parameters updated in the recipe.';
      toast(result.created_copy ? 'Code copy saved and recipe updated.' : 'Diagnostic parameters updated.');
    } catch (error) {
      $('deMessage').textContent = error.message; $('deMessage').classList.add('de-error');
    } finally { saving = false; $('deApply').disabled = !state.summary?.model?.editable; }
  }
  function open(diagnosticId, scriptId) {
    const available = (state.summary?.model?.scripts || []).filter(script => script.diagnostic === diagnosticId);
    if (!available.length) return toast('Add a script in Method & settings first.');
    capture(); current = null;
    viewing?.controller.abort(); viewing = null;
    const diagnostic = state.summary.model.diagnostics.find(item => item.id === diagnosticId);
    mount(diagnostic.title, available);
    load(scriptId || available[0].id);
  }
  function options(available) {
    $('deScriptSelect').innerHTML = available.map(script => `<option value="${h(script.id)}">${h(viewing ? `${script.diagnostic} / ${script.name}` : script.name)}</option>`).join('');
    $('deScriptSelect').disabled = !available.length;
    dialog.querySelector('.de-script-choice').hidden = available.length === 1;
  }
  async function openReadOnly(title, loadListing, loadSource) {
    if (saving) return;
    capture(); current = null; viewing?.controller.abort();
    viewing = {scripts: [], loadSource, controller: new AbortController(), note: 'Read only'};
    const context = viewing, seq = ++request;
    mount(title, []);
    $('deMessage').textContent = 'Loading diagnostics…';
    try {
      const listing = await loadListing(context.controller.signal);
      if (seq !== request || context.controller.signal.aborted || !dialog?.open) return;
      context.note = listing.note || 'Read only · viewing does not change the recipe or run.';
      context.scripts = listing.scripts.map((script, index) => ({...script, id: String(index), sourceEntry: script}));
      options(context.scripts);
      if (context.scripts.length) await load(context.scripts[0].id);
      else { $('deMessage').textContent = 'This recipe does not declare any diagnostic scripts.'; $('deDraftStatus').textContent = context.note; }
    } catch (error) {
      if (seq === request && !context.controller.signal.aborted && dialog?.open) $('deMessage').textContent = error.message;
    }
  }
  function mount(title, available) {
    returnFocus = document.activeElement;
    stopHighlighting(); resizeObserver?.disconnect(); dialog?.remove();
    dialog = document.createElement('dialog'); dialog.id = 'diagnosticCodeEditor'; dialog.className = 'de-dialog';
    dialog.setAttribute('aria-labelledby', 'deTitle');
    dialog.innerHTML = `<div class="de-header"><div><h2 id="deTitle">${h(title)} · Code & parameters${viewing ? ' <span class="badge neutral">Read only</span>' : ''}</h2><label class="de-script-choice" ${available.length === 1 ? 'hidden' : ''}>Script<select id="deScriptSelect">${available.map(script => `<option value="${h(script.id)}">${h(script.name)}</option>`).join('')}</select></label><p id="dePath"></p></div><button type="button" class="button ghost small-button" id="deClose">Close</button></div><div class="de-layout"><section class="de-source"><div class="de-source-heading"><label for="deCode">Diagnostic code</label><span id="deCodeMeta"></span><button type="button" class="button subtle small-button" id="deCopy">Copy source</button><button type="button" class="button subtle small-button" id="deDownload" ${viewing ? '' : 'hidden'}>Download source</button></div><div class="de-code-editor"><pre id="deGutter" aria-hidden="true"></pre><div class="de-code-viewport"><pre id="deHighlight" class="syntax-code" aria-hidden="true"></pre><textarea id="deCode" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="Editable diagnostic code"></textarea></div></div></section><section class="de-settings"><h3>Recipe parameters</h3><p class="dw-note">${viewing ? 'Values declared in the saved recipe, when available. This view is read only.' : 'Values passed to this script. Change a value or add a parameter supported by the code.'}</p><div id="deParameters"></div><button type="button" class="button subtle small-button" id="deAdd">+ Parameter</button><details><summary>Script documentation</summary><pre id="deMethod"></pre></details></section></div><div class="de-footer"><div><p id="deMessage" role="status"></p><p id="deDraftStatus" class="dw-note"></p></div><button type="button" class="button ghost small-button" id="deReset">Reset draft</button><button type="button" class="button primary" id="deApply">Apply changes</button></div>`;
    document.body.append(dialog);
    options(available);
    $('deCode').readOnly = Boolean(viewing);
    $('deCode').disabled = $('deCopy').disabled = $('deDownload').disabled = true;
    $('deCode').setAttribute('aria-label', viewing ? 'Read-only diagnostic code' : 'Editable diagnostic code');
    for (const id of ['deAdd', 'deReset', 'deApply']) $(id).hidden = Boolean(viewing);
    $('deClose').onclick = close;
    $('deScriptSelect').onchange = event => load(event.target.value);
    $('deAdd').onclick = () => { $('deParameters').insertAdjacentHTML('beforeend', rowMarkup('', '')); capture(); };
    $('deParameters').onclick = event => { const button = event.target.closest('[data-remove-param]'); if (button) {button.closest('.de-parameter').remove(); capture();} };
    $('deReset').onclick = () => {const id = current.id; drafts.delete(id); current = null; load(id);};
    $('deApply').onclick = apply;
    $('deCopy').onclick = async () => {
      try { await navigator.clipboard.writeText($('deCode').value); toast('Script source copied.'); }
      catch (_) { toast('Could not copy script source.', true); }
    };
    $('deDownload').onclick = () => {
      const url = URL.createObjectURL(new Blob([$('deCode').value], {type: 'text/plain;charset=utf-8'}));
      const link = document.createElement('a'); link.href = url; link.download = current?.path.split('/').pop() || 'diagnostic.txt';
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    $('deCode').addEventListener('scroll', syncCodeScroll);
    resizeObserver = new ResizeObserver(syncCodeScroll); resizeObserver.observe($('deCode'));
    dialog.addEventListener('input', event => {if (viewing) return; capture(); if (event.target.id === 'deCode') highlightCode();});
    dialog.addEventListener('cancel', event => {event.preventDefault(); close();});
    dialog.addEventListener('click', event => {
      if (event.target === dialog) {const box = dialog.getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();}
    });
    dialog.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {event.preventDefault(); event.stopPropagation(); apply();}
      if (!viewing && event.key === 'Tab' && event.target.id === 'deCode' && !event.shiftKey && !event.target.disabled) {
        event.preventDefault(); const input = event.target; input.setRangeText('    ', input.selectionStart, input.selectionEnd, 'end'); capture(); highlightCode();
      }
    });
    if (!viewing && !state.summary?.model?.editable) dialog.querySelectorAll('#deCode,#deApply,#deAdd,#deReset').forEach(input => input.disabled = true);
    dialog.showModal();
  }
  return {open, openReadOnly, reset, hasPending: () => drafts.size > 0,
    hasDraft: diagnostic => [...drafts.keys()].some(id => id.startsWith(diagnostic + '/')),
    review: () => {const id = drafts.keys().next().value, script = scripts().find(item => item.id === id); if (script) open(script.diagnostic, id);}};
})();
