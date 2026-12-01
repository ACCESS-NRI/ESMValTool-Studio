/* Native inputs share the dataset forms and the normal connection/runtime settings. */
const dataSettingsFields = {defaultHost: 'host', defaultUsername: 'username', defaultConfigDir: 'config_dir',
  defaultModule: 'analysis3_module', defaultExecutable: 'esmvaltool_command', defaultSetup: 'setup_command', defaultMoppy: 'moppy_source'};
const nativePickers = new Set();
function dataConnectionKey(value) {
  return JSON.stringify([...Object.values(dataSettingsFields), 'config_file'].map(key => value[key] || ''));
}
function openDataSettings() {
  openStudioSettings(); $('dataRuntimeSettings').open = true; $('defaultConfigDir').focus();
}
function datasetSourceMarkup() {
  return '<label class="field dataset-source-label">Input source<select class="dataset-source"><option value="published">Published / manual</option><option value="native">Native ACCESS run</option></select></label>';
}
function nativeInputMarkup(target = false) {
  return `<p class="native-location hint"></p><div class="dataset-source-actions"><button type="button" class="button subtle small-button native-load">Inspect inputs</button><button type="button" class="button ghost small-button native-settings">Data settings</button></div><p class="native-status hint" role="status">Select the prepared run’s configuration in Data settings.</p><div class="native-choices" hidden><label class="field">Prepared input<select class="native-entry"></select></label><div class="native-entry-detail"></div>${target ? '<label class="field">Use for variable<select class="native-target"></select></label>' : ''}</div>`;
}
function attachNativeInputPicker(form, {target = false, preferredVariable = '', onChange = () => {}} = {}) {
  const mode = form.querySelector('.dataset-source');
  const manual = form.querySelector('.dataset-manual');
  const panel = form.querySelector('.dataset-native');
  panel.innerHTML = nativeInputMarkup(target);
  const find = name => panel.querySelector(`.native-${name}`);
  let listing = null; let sequence = 0; let busy = false; let inspectedKey = '';
  const selected = () => listing?.entries[Number(find('entry').value)] || null;
  const controller = {
    form,
    get active() { return mode.value === 'native'; },
    get ready() { return !busy && Boolean(selected()) && !listing.errors.length && !selected().missing_count
      && inspectedKey === dataConnectionKey(settings()) && (!target || Boolean(find('target').value)); },
    selection() {
      if (!controller.active || !controller.ready) throw new Error('Inspect and select a native input using the current data settings.');
      return {entry: selected(), settings: settings(), target: target ? find('target').value : null};
    },
    invalidate() {
      sequence++; listing = null; busy = false; inspectedKey = ''; find('choices').hidden = true;
      find('load').disabled = false;
      const value = settings();
      find('location').textContent = value.config_dir ? `Configuration: ${value.config_dir}` : 'No data configuration selected.';
      find('status').textContent = 'Select the prepared run’s configuration in Data settings, then inspect its inputs.';
      onChange(null);
    }
  };
  const notify = () => onChange(controller.active && controller.ready ? selected() : null);
  function renderEntry() {
    const entry = selected(); if (!entry) return notify();
    const facets = entry.facets; const detail = find('entry-detail'); detail.replaceChildren();
    const describe = (text, warning = false) => {
      const p = document.createElement('p'); p.textContent = text; p.className = warning ? 'native-warning' : 'hint'; detail.append(p);
    };
    describe(`${facets.dataset} · ${facets.exp} · ${facets.timerange || 'Fixed field'}`);
    describe(`${facets.mip}.${facets.short_name} · ${facets.grid} · ${entry.file_count} input files`);
    if (Object.keys(entry.selection || {}).length) describe(`Prepared subset: ${JSON.stringify(entry.selection)}. Check that it suits this analysis.`, true);
    if (entry.missing_count) describe(`${entry.missing_count} input/grid files are unreadable: ${entry.missing.join(', ')}`, true);
    if (facets.dataset === 'ACCESS-CM3') describe('Control experiments retain their original identity. Check the components available for this run.');
    if (target) {
      const select = find('target'); const previous = select.value || preferredVariable;
      const variables = (state.summary?.graph.variables || []).filter(v => v.short_name === facets.short_name);
      select.replaceChildren(new Option(variables.length ? 'Choose recipe variable…' : 'Add a matching recipe variable first', ''));
      variables.forEach(v => select.add(new Option(`${v.diagnostic} / ${v.name}`, v.id)));
      if (variables.some(v => v.id === previous)) select.value = previous;
      else if (variables.length === 1) select.value = variables[0].id;
    }
    notify();
  }
  mode.addEventListener('change', () => {
    manual.hidden = manual.disabled = controller.active;
    panel.hidden = !controller.active;
    sequence++; busy = false; find('load').disabled = false;
    if (controller.active && inspectedKey !== dataConnectionKey(settings())) controller.invalidate(); else notify();
  });
  find('settings').addEventListener('click', openDataSettings);
  find('entry').addEventListener('change', renderEntry);
  find('target')?.addEventListener('change', notify);
  find('load').addEventListener('click', async () => {
    const version = ++sequence; const value = settings(); const key = dataConnectionKey(value);
    listing = null; busy = true; find('choices').hidden = true; find('load').disabled = true; notify();
    find('status').textContent = 'Checking prepared inputs on Gadi…';
    try {
      const result = await post('/native/inspect', {settings: value});
      if (version !== sequence || !form.isConnected || key !== dataConnectionKey(settings()) || !controller.active) return;
      listing = result; inspectedKey = key;
      find('entry').replaceChildren();
      result.entries.forEach((e, index) => find('entry').add(new Option(`${e.facets.dataset} · ${e.facets.short_name} · ${e.facets.grid} · ${e.facets.version}`, String(index))));
      find('status').textContent = result.errors.length ? result.errors.join('\n') : `${result.entries.length} prepared inputs. The selected input’s identity and period will be retained.`;
      find('choices').hidden = !result.entries.length;
      $('storage').value = mergeStorage($('storage').value, result.storage.join('+')); settings(); clearRunReview();
      renderEntry();
    } catch (error) { if (version === sequence && form.isConnected) find('status').textContent = error.message; }
    finally { if (version === sequence && form.isConnected) {busy = false; find('load').disabled = false; notify();} }
  });
  for (const old of nativePickers) if (!old.form.isConnected) nativePickers.delete(old);
  nativePickers.add(controller);
  return controller;
}
function refreshNativeInputSettings() {
  for (const picker of nativePickers) {
    if (picker.form.isConnected) picker.invalidate(); else nativePickers.delete(picker);
  }
}
function nativeRecipeValues(form, picker) {
  const value = Object.fromEntries(new FormData(form).entries());
  if (!picker.active) return value;
  const {entry} = picker.selection(); const facets = entry.facets;
  if ((value.short_name || value.variable) !== facets.short_name || value.mip !== facets.mip) {
    throw new Error('The first variable and MIP table must match the selected native input.');
  }
  for (const key of ['dataset', 'project', 'exp', 'ensemble', 'grid', 'version', 'frequency', 'timerange']) value[key] = facets[key] || '';
  return value;
}
function installRemoteRecipeOpening() {
  let request = 0; let previousFocus = null;
  const close = () => { request++; $('remoteRecipeModal').hidden = true; $('loadRemoteRecipe').disabled = false; previousFocus?.focus(); };
  $('openRemoteRecipe').addEventListener('click', () => {
    previousFocus = $('openFile'); $('openRecipeMenu').open = false;
    const value = settings();
    $('remoteRecipeConnection').textContent = state.executionMode === 'local' ? 'Open from the current ARE session.' : `Connection: ${value.username ? value.username + '@' : ''}${value.host}`;
    $('remoteRecipeStatus').textContent = ''; $('remoteRecipeModal').hidden = false; $('remoteRecipePath').focus();
  });
  for (const id of ['closeRemoteRecipe', 'cancelRemoteRecipe']) $(id).addEventListener('click', close);
  $('remoteRecipeModal').addEventListener('click', event => {if (event.target === $('remoteRecipeModal')) close();});
  $('remoteRecipeModal').addEventListener('keydown', event => {if (event.key === 'Escape') {event.stopPropagation(); close();}});
  $('remoteRecipeSettings').addEventListener('click', openStudioSettings);
  $('remoteRecipeForm').addEventListener('submit', async event => {
    event.preventDefault(); const version = ++request; const value = settings(); const key = dataConnectionKey(value);
    const path = $('remoteRecipePath').value.trim();
    const script_root = $('remoteScriptRoot').value.trim() || path.slice(0, path.lastIndexOf('/')) || '/';
    $('loadRemoteRecipe').disabled = true; $('remoteRecipeStatus').textContent = 'Opening recipe from Gadi…';
    try {
      const result = await post('/recipe/remote', {settings: value, path, script_root});
      if (version !== request) return;
      if (key !== dataConnectionKey(settings())) throw new Error('Connection settings changed. Open the recipe again.');
      if (!canReplaceRecipe()) return;
      close(); setRecipe(result.yaml, result.name, true); toast('Recipe opened from Gadi.');
    } catch (error) {if (version === request) $('remoteRecipeStatus').textContent = error.message;}
    finally {if (version === request) $('loadRemoteRecipe').disabled = false;}
  });
}
document.addEventListener('DOMContentLoaded', () => {
  installRemoteRecipeOpening();
  for (const id of [...Object.values(dataSettingsFields), 'config_file']) {
    $(id).addEventListener('input', refreshNativeInputSettings);
    $(id).addEventListener('change', refreshNativeInputSettings);
  }
});
