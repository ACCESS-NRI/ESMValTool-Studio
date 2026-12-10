// Evaluation context for the same diagnostic window used by the recipe explorer.
globalThis.StudioDiagnosticSources = (() => {
  function personal(path, snapshot = null) {
    const blockId = evaluationState.id;
    const recipeSource = evaluationState.recipeSources?.[path];
    const datasetYaml = evaluationDefinition().dataset_yaml;
    let context = {};
    return StudioDiagnosticEditor.openReadOnly(path, async signal => {
      if (!snapshot && blockId && state.runAccess) {
        const history = await api(`/evaluation-blocks/${blockId}/recipe-history?${new URLSearchParams({recipe_path: path})}`, {signal});
        if (history.runs[0]?.prepared_sha256) snapshot = history.runs[0];
      }
      let recipe;
      if (snapshot?.prepared_sha256) {
        recipe = await api(`/evaluation-runs/${snapshot.id}/items/${snapshot.index}/recipe`, {signal});
        context = {evaluation_run_id: snapshot.id, evaluation_item_index: snapshot.index};
      } else {
        recipe = await api('/evaluation-blocks/preview', {method: 'POST', signal,
          body: JSON.stringify({recipe_path: path, recipe_source: recipeSource, dataset_yaml: datasetYaml})});
      }
      const summary = await api('/parse', {method: 'POST', signal, body: JSON.stringify({yaml: recipe.yaml})});
      return {scripts: summary.model.scripts, note: snapshot?.prepared_sha256
        ? `Diagnostics declared in the saved run recipe${snapshot.created_at ? ' from ' + new Date(snapshot.created_at).toLocaleString() : ''}. Viewing code does not change the recipe or run.`
        : 'Diagnostics declared in the current block recipe. No saved run snapshot is being shown.'};
    }, (script, signal) => api('/scripts/source?' + new URLSearchParams({path: script.path, ...context}), {signal}));
  }
  function shared(space, block, item) {
    const base = `/shared-spaces/${space}/results/${block}/items/${item.index}/diagnostics`;
    return StudioDiagnosticEditor.openReadOnly(item.title || item.path, signal => api(base, {signal}),
      (script, signal) => api(`${base}/${script.id}`, {signal}));
  }
  return {personal, shared};
})();
