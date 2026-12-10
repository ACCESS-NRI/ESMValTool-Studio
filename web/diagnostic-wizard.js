/* Guided, non-executing import of a Python diagnostic into the current recipe. */
globalThis.StudioDiagnosticWizard = (() => {
  const h = value => escapeHtml(value);
  const guide = 'https://docs.esmvaltool.org/en/latest/community/diagnostic.html';
  const titles = ['Describe the diagnostic', 'Connect its inputs', 'Adapt your Python code', 'Review and add'];
  let dialog, step = 0, dirty = false, busy = false, reviewed = null, template = '', generation = 0, returnFocus;
  let highlightTimer, highlightController, resizeObserver, highlightedCode = null, highlightedTemplate = null;
  const value = id => $(id).value;

  function stopHighlighting() {
    clearTimeout(highlightTimer); highlightController?.abort();
  }
  function syncCodeScroll() {
    if (!dialog?.open || step !== 2) return;
    const input = $('cwCode'), painted = $('cwHighlight');
    painted.style.width = `${input.clientWidth}px`; painted.style.height = `${input.clientHeight}px`;
    $('cwGutter').style.height = `${input.clientHeight}px`;
    painted.scrollTop = input.scrollTop; painted.scrollLeft = input.scrollLeft;
    $('cwGutter').scrollTop = input.scrollTop;
  }
  function paintCode(lines) {
    const source = value('cwCode');
    // Only the authenticated highlighter supplies HTML. Drafts are escaped
    // immediately, including while a request is pending or unavailable.
    $('cwHighlight').innerHTML = lines ? lines.join('\n') + (source.endsWith('\n') ? '\n' : '') : h(source);
    $('cwHighlight').append(document.createTextNode('\u200b'));
    $('cwGutter').textContent = Array.from({length: source.split('\n').length}, (_, index) => index + 1).join('\n');
    syncCodeScroll();
  }
  function highlightCode() {
    stopHighlighting();
    const source = value('cwCode'), seq = generation;
    if (highlightedCode?.source === source) { paintCode(highlightedCode.lines); return; }
    paintCode();
    if (!source) return;
    highlightTimer = setTimeout(async () => {
      const controller = new AbortController(); highlightController = controller;
      try {
        const result = await api('/scripts/highlight', {method: 'POST', signal: controller.signal,
          body: JSON.stringify({source, language: 'Python'})});
        if (!controller.signal.aborted && seq === generation && dialog?.open && step === 2 && value('cwCode') === source) {
          highlightedCode = {source, lines: result.highlighted_lines}; paintCode(result.highlighted_lines);
        }
      } catch (_) { /* Leave the exact draft visible and editable. */ }
    }, 200);
  }
  async function highlightReference() {
    const seq = generation, source = template;
    $('cwReference').textContent = source;
    try {
      if (!highlightedTemplate) highlightedTemplate = (await post('/scripts/highlight', {source, language: 'Python'})).highlighted_lines;
      if (seq === generation && dialog?.open && $('cwReferenceDetails').open) {
        $('cwReference').innerHTML = highlightedTemplate.join('\n') + (source.endsWith('\n') ? '\n' : '');
      }
    } catch (_) { /* The reference remains readable without highlighting. */ }
  }
  function message(text, error = false) {
    $('cwStatus').textContent = text;
    $('cwStatus').classList.toggle('cw-error', error);
  }
  function lock(locked) {
    busy = locked;
    $('cwFields').disabled = locked;
    for (const id of ['cwBack', 'cwNext', 'cwClose', 'cwDiscard']) $(id).disabled = locked;
    if (!locked) showStep(false);
  }
  function invalidate() {
    dirty = true; reviewed = null;
    if (step === 3) $('cwNext').disabled = true;
  }
  function reset() {
    stopHighlighting(); resizeObserver?.disconnect(); highlightedCode = null;
    generation++; dialog?.remove(); dialog = null;
    step = 0; dirty = false; busy = false; reviewed = null;
  }
  function close() {
    if (busy) return;
    stopHighlighting(); resizeObserver?.disconnect();
    dialog.close(); returnFocus?.focus({preventScroll: true});
  }
  function showStep(focus = true) {
    dialog.querySelectorAll('[data-cw-step]').forEach(panel => { panel.hidden = Number(panel.dataset.cwStep) !== step; });
    dialog.querySelectorAll('[data-cw-progress]').forEach(item => {
      const active = Number(item.dataset.cwProgress) === step;
      if (active) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
    });
    $('cwStepTitle').textContent = titles[step];
    $('cwBack').hidden = step === 0;
    $('cwNext').textContent = step === 2 ? 'Check & review' : step === 3 ? 'Add to recipe' : 'Continue';
    $('cwNext').disabled = busy || (step === 3 && !reviewed?.result.can_create);
    if (step === 2) {
      highlightCode(); resizeObserver.observe($('cwCode'));
    } else { stopHighlighting(); resizeObserver.disconnect(); }
    if (focus) { $('cwBody').scrollTop = 0; $('cwStepTitle').focus(); }
  }
  function inputMode() {
    const mode = value('cwInputMode');
    $('cwExistingInputs').hidden = mode !== 'existing';
    $('cwNewInput').hidden = mode !== 'new';
    $('cwNoInputs').hidden = mode !== 'none';
  }
  function refreshInputs() {
    const selected = new Set([...dialog.querySelectorAll('[data-cw-input]:checked')].map(input => input.value));
    const groups = state.summary.model.groups;
    $('cwInputList').innerHTML = groups.map(group => `<label class="cw-input-option"><input type="checkbox" data-cw-input value="${h(group.id)}" ${selected.has(group.id) ? 'checked' : ''}><span><strong>${StudioVariables.html(state.summary?.graph.variables.find(item => item.id === group.id) || group)}</strong><small>${h(group.id)} · ${group.inputs.length} dataset${group.inputs.length === 1 ? '' : 's'} · ${h(group.profile)} preprocessing</small></span></label>`).join('') || '<p class="hint">There are no variable inputs yet. Choose “Define a new variable” below, or close this wizard and add inputs in the recipe workspace.</p>';
    const previous = value('cwProfile');
    $('cwProfile').innerHTML = state.summary.model.profiles.map(profile => `<option value="${h(profile.id)}">${h(profile.id)}</option>`).join('');
    if ([...$('cwProfile').options].some(option => option.value === previous)) $('cwProfile').value = previous;
  }
  function payload() {
    let parameters;
    try { parameters = JSON.parse(value('cwParameters')); }
    catch (_) { throw Error('Recipe parameters must be a JSON object, for example {"threshold": 2, "label": "Mean"}.'); }
    if (!parameters || Array.isArray(parameters) || typeof parameters !== 'object') throw Error('Recipe parameters must be a JSON object. Use {} for no parameters.');
    const mode = value('cwInputMode');
    return {yaml: state.yaml, diagnostic: value('cwName'), script_name: value('cwScriptName'),
      description: value('cwDescription'), code: value('cwCode'), parameters, input_mode: mode,
      ancestors: mode === 'existing' ? [...dialog.querySelectorAll('[data-cw-input]:checked')].map(input => input.value) : [],
      variable: mode === 'new' ? {name: value('cwVariableName'), short_name: value('cwShortName'), mip: value('cwMip'), preprocessor: value('cwProfile')} : null};
  }
  function validateStep() {
    const fields = step === 0 ? ['cwName', 'cwScriptName', 'cwDescription']
      : step === 1 && value('cwInputMode') === 'new' ? ['cwVariableName', 'cwShortName', 'cwMip'] : step === 2 ? ['cwCode'] : [];
    for (const id of fields) if (!$(id).reportValidity()) return false;
    if (step === 0 && state.summary.model.diagnostics.some(item => item.id === value('cwName'))) {
      message('This diagnostic name is already in use. Choose a new name.', true); $('cwName').focus(); return false;
    }
    if (step === 1 && value('cwInputMode') === 'existing' && !dialog.querySelector('[data-cw-input]:checked')) {
      message('Select at least one input, define a new variable, or choose no data inputs.', true); return false;
    }
    return true;
  }
  function renderReview(result) {
    $('cwChecks').innerHTML = result.checks.map(check => `<li class="cw-check cw-${h(check.level)}"><span class="cw-check-label">${h({ok: 'Detected', warning: 'Review', error: 'Fix', info: 'Manual check'}[check.level])}</span><div><strong>${h(check.label)}</strong><p>${h(check.detail)}</p></div></li>`).join('');
    $('cwYaml').textContent = result.yaml;
    $('cwReviewSummary').textContent = `${value('cwName')} / ${value('cwScriptName')}.py · ${value('cwDescription')}`;
  }
  async function next() {
    if (busy || !validateStep()) return;
    message('');
    if (step < 2) { step++; showStep(); return; }
    const seq = generation, version = state.recipeVersion;
    try {
      const data = payload(), fingerprint = JSON.stringify(data);
      if (step === 3 && (!reviewed || reviewed.key !== fingerprint || reviewed.version !== version)) {
        reviewed = null; step = 2; showStep(); throw Error('The recipe or code changed. Check & review again before adding.');
      }
      lock(true); message(step === 3 ? 'Saving the script and updating the recipe…' : 'Checking Python and recipe connections…');
      const creating = step === 3;
      const result = await post(`/diagnostics/custom/${creating ? 'create' : 'review'}`, data);
      if (seq !== generation) return;
      if (version !== state.recipeVersion || data.yaml !== state.yaml) {
        reviewed = null; step = 2;
        throw Error('The recipe changed during the request. Your code draft is kept; check & review again.');
      }
      if (creating) {
        state.selected = {kind: 'diagnostic', id: data.diagnostic};
        globalThis.StudioDiagnostics?.reset();
        applyEdit(result); reset(); setTab('diagnostics');
        toast('Custom diagnostic added. Save the recipe to keep its new script reference.');
        return;
      }
      reviewed = {key: fingerprint, result, version};
      renderReview(result); step = 3; showStep();
      message(result.can_create ? 'Review the manual checks before adding. The code has not been executed.' : 'Fix the errors in Adapt code, then check again.', !result.can_create);
    } catch (error) { if (seq === generation) message(error.message, true); }
    finally { if (seq === generation && dialog) lock(false); }
  }
  async function loadFile() {
    const file = $('cwFile').files[0]; if (!file || busy) return;
    const seq = generation;
    try {
      if (!/\.py$/i.test(file.name)) throw Error('Choose a Python (.py) file. This wizard currently supports Python diagnostics.');
      if (file.size > 512000) throw Error('Choose a Python file smaller than 500 KB.');
      lock(true);
      const source = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
      if (seq !== generation) return;
      if (source.includes('\0')) throw Error('Choose a UTF-8 Python text file without NUL characters.');
      if (value('cwCode') && !window.confirm('Replace the current code draft with this file?')) return;
      $('cwCode').value = source; invalidate();
      message(`Imported ${file.name}. Adapt the interface using the guide alongside your code.`);
    } catch (error) { if (seq === generation) message(error.message, true); }
    finally { if (seq === generation) { $('cwFile').value = ''; lock(false); } }
  }
  async function scaffold() {
    if (busy) return;
    const seq = generation;
    try {
      lock(true);
      if (!template) template = (await api('/diagnostics/custom/template')).source;
      if (seq !== generation) return;
      if ($('cwReferenceDetails').open) highlightReference();
      if (value('cwCode') && !window.confirm('Replace the current code draft with the scaffold?')) return;
      $('cwCode').value = template; invalidate();
      message('Scaffold inserted. Replace calculate() and its NotImplementedError with your analysis.');
    } catch (error) { if (seq === generation) message(error.message, true); }
    finally { if (seq === generation) lock(false); }
  }
  function downloadCode() {
    const url = URL.createObjectURL(new Blob([value('cwCode')], {type: 'text/x-python;charset=utf-8'}));
    const link = document.createElement('a'); link.href = url; link.download = `${value('cwScriptName') || 'diagnostic'}.py`;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function build() {
    dialog = document.createElement('dialog'); dialog.id = 'customDiagnosticWizard'; dialog.className = 'cw-dialog';
    dialog.setAttribute('aria-labelledby', 'cwTitle');
    dialog.innerHTML = `<header class="cw-header"><div><div class="eyebrow">CUSTOM DIAGNOSTIC · PYTHON</div><h2 id="cwTitle">Bring your analysis to ESMValTool</h2><p>Connect your code to recipe inputs, outputs and provenance.</p></div><button type="button" id="cwClose" class="button ghost">Close · keep draft</button></header>
      <ol class="cw-progress" aria-label="Wizard progress">${['Describe', 'Inputs', 'Adapt code', 'Review'].map((title, index) => `<li data-cw-progress="${index}"><span>${index + 1}</span>${title}</li>`).join('')}</ol>
      <div id="cwBody" class="cw-body"><h3 id="cwStepTitle" tabindex="-1"></h3><fieldset id="cwFields">
      <section data-cw-step="0"><p class="hint">Add a new diagnostic to the open recipe. Your Python file will be stored as a local copy that you can edit later.</p><div class="cw-grid">
        <label class="field">Diagnostic name<input id="cwName" required pattern="[A-Za-z][A-Za-z0-9_\\-]*" maxlength="120" placeholder="e.g. regional_temperature"></label>
        <label class="field">Script name<input id="cwScriptName" required pattern="[A-Za-z][A-Za-z0-9_\\-]*" maxlength="120" value="calculate"></label>
      </div><label class="field">What does it calculate?<textarea id="cwDescription" rows="4" required maxlength="4000" placeholder="Describe the method, expected inputs and outputs."></textarea></label>
      <p class="hint">Names start with a letter and use letters, numbers, underscores or hyphens. R and NCL scripts can still use the existing script editor; this guided flow supports Python.</p></section>
      <section data-cw-step="1"><p>ESMValTool finds and preprocesses the data before passing file metadata to your script. Choose the inputs your calculation needs.</p>
        <label class="field">Input source<select id="cwInputMode"><option value="existing">Reuse recipe inputs</option><option value="new">Define a new variable</option><option value="none">No data inputs</option></select></label>
        <div id="cwExistingInputs"><div id="cwInputList" class="cw-input-list"></div><p class="hint">Connections retain the selected inputs’ datasets and preprocessing. Your script receives them through cfg["input_data"].</p></div>
        <div id="cwNewInput" hidden><div class="cw-grid"><label class="field">Variable group<input id="cwVariableName" required maxlength="120" pattern="[A-Za-z][A-Za-z0-9_\\-]*" placeholder="temperature"></label><label class="field">Climate variable (short_name)<input id="cwShortName" required maxlength="120" pattern="[A-Za-z][A-Za-z0-9_\\-]*" placeholder="tas"></label><label class="field">MIP table<input id="cwMip" required maxlength="120" pattern="[A-Za-z][A-Za-z0-9_\\-]*" value="Amon"></label><label class="field">Preprocessing profile<select id="cwProfile"></select></label></div><p class="hint">This variable inherits recipe-wide datasets. You can add more variables, edit datasets and build preprocessing profiles in the workspace after creating the diagnostic.</p></div>
        <p id="cwNoInputs" class="hint" hidden>Your script will have an explicit empty ancestor list. Choose this only if it does not need preprocessed data.</p></section>
      <section data-cw-step="2"><div class="cw-code-layout"><div><div class="cw-code-actions"><label class="button subtle cw-file">Import .py<input id="cwFile" type="file" accept=".py,text/x-python"></label><button id="cwScaffold" type="button" class="button subtle">Use scaffold</button><button id="cwDownload" type="button" class="button ghost">Download code</button></div>
        <div class="field"><label for="cwCode">Python source</label><div class="de-code-editor cw-code-editor"><pre id="cwGutter" aria-hidden="true"></pre><div class="de-code-viewport"><pre id="cwHighlight" class="syntax-code" aria-hidden="true"></pre><textarea id="cwCode" required spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" placeholder="Import or paste your Python code, or use the scaffold."></textarea></div></div></div>
        <label class="field">Recipe parameters (JSON object)<textarea id="cwParameters" class="cw-code cw-parameters" rows="3" spellcheck="false">{}</textarea></label><p class="hint">For example {"threshold": 2, "label": "Mean"}. Read these as cfg["threshold"] in your code.</p></div>
        <aside class="cw-guide"><h4>Adapt the interface</h4><ol><li><strong>Start with configuration</strong><p>Define main(cfg). Under the __main__ guard, call it inside <code>with run_diagnostic() as cfg:</code>.</p></li><li><strong>Read prepared inputs</strong><p>Iterate over <code>cfg["input_data"].values()</code>. Load each metadata["filename"]. Check units, coordinates and variable names for your method.</p></li><li><strong>Save outputs</strong><p>Use <code>save_data</code> for Iris cubes and <code>save_figure</code> for figures, or write to cfg["work_dir"] / cfg["plot_dir"].</p></li><li><strong>Record provenance</strong><p>Supply a caption and the actual input filenames as ancestors for each output. The saving helpers record this; other writers need ProvenanceLogger.</p></li></ol><a href="${guide}" target="_blank" rel="noopener noreferrer">ESMValTool authoring guide ↗</a><details id="cwReferenceDetails"><summary>Show scaffold for reference</summary><pre id="cwReference" class="syntax-code">Open to load the scaffold.</pre></details></aside></div></section>
      <section data-cw-step="3"><p id="cwReviewSummary" class="cw-review-summary"></p><p>These static checks look for common interface patterns. They do not verify scientific correctness, data availability or runtime compatibility.</p><ul id="cwChecks" class="cw-checks"></ul>
        <div class="cw-delivery"><strong>Before running</strong><p>Install required packages and make supporting files available on the execution host. The script copy is stored with Studio; for SSH runs, copy it to the execution host and update the recipe path. Studio does not upload custom scripts automatically.</p><p>After adding, save the recipe, use the run preflight, and test with a small dataset. Code & parameters can reopen your saved script.</p></div>
        <details><summary>Preview updated recipe YAML</summary><p class="hint">The preview uses a placeholder script path. Adding replaces it with the saved local file path.</p><pre id="cwYaml" class="cw-yaml"></pre></details></section>
      </fieldset></div><footer class="cw-footer"><div><p id="cwStatus" role="status" aria-live="polite"></p><span class="hint">Closing keeps your draft for this recipe in this tab until you reload.</span></div><button type="button" id="cwDiscard" class="button ghost">Discard draft</button><button type="button" id="cwBack" class="button subtle">Back</button><button type="button" id="cwNext" class="button primary">Continue</button></footer>`;
    document.body.append(dialog);
    resizeObserver = new ResizeObserver(syncCodeScroll);
    $('cwCode').addEventListener('input', highlightCode);
    $('cwCode').addEventListener('scroll', syncCodeScroll);
    let name = 'custom_diagnostic', index = 2;
    while (state.summary.model.diagnostics.some(item => item.id === name)) name = `custom_diagnostic_${index++}`;
    $('cwName').value = name;
    refreshInputs();
    if (!state.summary.model.groups.length) $('cwInputMode').value = 'new';
    inputMode();
    $('cwClose').onclick = close;
    $('cwDiscard').onclick = () => { if (!dirty || window.confirm('Discard this custom diagnostic draft?')) { close(); reset(); } };
    $('cwBack').onclick = () => { if (!busy) { step--; message(''); showStep(); } };
    $('cwNext').onclick = next;
    $('cwInputMode').onchange = inputMode;
    $('cwFile').onchange = loadFile;
    $('cwScaffold').onclick = scaffold;
    $('cwDownload').onclick = downloadCode;
    $('cwReferenceDetails').ontoggle = async () => {
      if (!$('cwReferenceDetails').open) return;
      const seq = generation;
      try {
        if (!template) template = (await api('/diagnostics/custom/template')).source;
        if (seq === generation) await highlightReference();
      } catch (error) { if (seq === generation) $('cwReference').textContent = error.message; }
    };
    dialog.addEventListener('input', invalidate);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  }
  function open() {
    if (!state.summary?.model?.editable) return toast('Open an editable recipe before adding a custom diagnostic.', true);
    if (globalThis.StudioUX?.ensureApplied() === false) return;
    returnFocus = document.activeElement;
    if (!dialog) build(); else { refreshInputs(); reviewed = null; if (step === 3) step = 2; }
    dialog.showModal(); showStep(false);
    $('cwStepTitle').focus();
  }
  return {open, reset, hasPending: () => dirty};
})();
