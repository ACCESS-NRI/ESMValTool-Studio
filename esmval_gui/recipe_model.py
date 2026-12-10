"""Source-linked, data-independent interpretation of an ESMValTool recipe.

This describes declared tasks and inherited facets, not discovered input files.
Keep execution-dependent conclusions out of this model.
"""
from __future__ import annotations

import fnmatch
import json


def path_id(path: list) -> str:
    return json.dumps(path, separators=(',', ':'))


def combine_facets(variable: dict, dataset: dict, group: str) -> tuple[dict, list]:
    """Combine one variable/dataset pair, also used by notebook export."""
    from .recipes import plain
    # Strip YAML alias/referrer metadata before copying values. Deep-copying a
    # CommentedMap can traverse the entire recipe for every input definition.
    facets = plain({key: value for key, value in variable.items() if key != 'additional_datasets'})
    dataset = plain(dataset)
    supplementaries = {}
    for scope in (facets.pop('supplementary_variables', []), dataset.get('supplementary_variables', [])):
        if not isinstance(scope, list):
            raise ValueError('supplementary_variables must be a list')
        for extra in scope:
            if not isinstance(extra, dict) or not isinstance(extra.get('short_name'), str):
                raise ValueError('Each supplementary variable needs a short_name')
            supplementaries.setdefault(extra['short_name'], {}).update(extra)
    facets.update({key: value for key, value in dataset.items() if key != 'supplementary_variables'})
    facets.setdefault('short_name', group)
    facets.setdefault('preprocessor', 'default')
    return facets, list(supplementaries.values())


def task_ids(recipe: dict) -> set[str]:
    return {f'{name}/{key}' for name, diagnostic in (recipe.get('diagnostics') or {}).items()
            if isinstance(diagnostic, dict) for section in ('variables', 'scripts')
            for key in (diagnostic.get(section) or {})}


def build_model(recipe: dict, *, editable: bool, order: list[str]) -> dict:
    from .recipes import plain

    model = {'version': 1, 'editable': editable, 'diagnostics': [], 'groups': [],
             'inputs': [], 'scripts': [], 'profiles': [], 'edges': [], 'issues': [], 'sources': {}}

    def source(path):
        key = path_id(path)
        if key not in model['sources']:
            current, line = recipe, None
            for part in path:
                try:
                    position = current.lc.key(part) if isinstance(current, dict) else current.lc.item(part)
                    if position is not None:
                        line = position[0] + 1
                except (AttributeError, KeyError, TypeError):
                    pass
                try:
                    current = current[part]
                except (KeyError, IndexError, TypeError):
                    break
            model['sources'][key] = {'path': path, 'line': line}
        return key

    def issue(message, path, severity='warning'):
        model['issues'].append({'message': message, 'source': source(path), 'severity': severity})

    if not editable:
        issue('This YAML contains duplicate keys. Visual editing is unavailable; edit the original YAML to preserve it.', [])
    profiles = recipe.get('preprocessors') or {}
    if not isinstance(profiles, dict):
        profiles = {}
    for name, profile in {'default': {}, **profiles}.items():
        if not isinstance(profile, dict):
            continue
        steps = [{'name': str(key), 'parameters': plain(value), 'enabled': value is not False,
                  'source': source(['preprocessors', name, key])}
                 for key, value in profile.items() if key != 'custom_order']
        custom = bool(profile.get('custom_order'))
        if not custom:
            steps.sort(key=lambda step: order.index(step['name']) if step['name'] in order else len(order))
        model['profiles'].append({'id': str(name), 'steps': steps, 'custom_order': custom,
                                  'builtin': name == 'default' and name not in profiles,
                                  'source': source(['preprocessors', name]), 'groups': []})
    diagnostics = recipe.get('diagnostics') or {}
    if not isinstance(diagnostics, dict):
        return model

    def dataset_entries(values, path, scope):
        if not isinstance(values, list):
            issue('Dataset definitions must be a list.', path, 'error')
            return []
        entries = []
        for index, value in enumerate(values):
            if isinstance(value, dict):
                entries.append((value, [*path, index], scope))
            else:
                issue('Dataset definition must be a mapping.', [*path, index], 'error')
        return entries

    global_datasets = dataset_entries(recipe.get('datasets') or [], ['datasets'], 'Recipe')
    for name, diagnostic in diagnostics.items():
        if not isinstance(diagnostic, dict):
            continue
        dp = ['diagnostics', name]
        variables = diagnostic.get('variables') or {}
        scripts = diagnostic.get('scripts') or {}
        variables = variables if isinstance(variables, dict) else {}
        scripts = scripts if isinstance(scripts, dict) else {}
        model['diagnostics'].append({'id': str(name), 'title': str(diagnostic.get('title') or name),
            'description': str(diagnostic.get('description') or ''), 'source': source(dp),
            'groups': [f'{name}/{key}' for key in variables], 'scripts': [f'{name}/{key}' for key in scripts]})
        if 'ancestors' in diagnostic:
            issue('Dependencies belong to individual scripts. Diagnostic-level ancestors are not used by the local Core task resolver.', [*dp, 'ancestors'])
        inherited = global_datasets + dataset_entries(diagnostic.get('additional_datasets') or [], [*dp, 'additional_datasets'], 'Diagnostic')
        for group_name, variable in variables.items():
            vp = [*dp, 'variables', group_name]
            if variable is None:
                variable = {}
            if not isinstance(variable, dict):
                issue('Variable definition must be a mapping or null.', vp, 'error')
                continue
            group_id = f'{name}/{group_name}'
            group = {'id': group_id, 'name': str(group_name), 'diagnostic': str(name),
                     'short_name': str(variable.get('short_name') or group_name), 'source': source(vp),
                     'profile': str(variable.get('preprocessor', 'default')), 'inputs': []}
            model['groups'].append(group)
            entries = inherited + dataset_entries(variable.get('additional_datasets') or [], [*vp, 'additional_datasets'], 'Variable group')
            for index, (dataset, dataset_path, scope) in enumerate(entries):
                try:
                    facets, supplementaries = combine_facets(variable, dataset, group_name)
                except ValueError as exc:
                    issue(str(exc), dataset_path, 'error')
                    continue
                input_id = f'{group_id}:{index}'
                origins = {str(key): source([*(dataset_path if key in dataset else vp), key]) for key in facets}
                for key in ('short_name', 'preprocessor'):
                    if key not in dataset and key not in variable:
                        origins[key] = source(vp)
                model['inputs'].append({'id': input_id, 'group': group_id, 'diagnostic': str(name),
                    'source': source(dataset_path), 'scope': scope, 'facets': plain(facets),
                    'origins': origins, 'supplementaries': plain(supplementaries),
                    'unresolved': any(isinstance(value, list) or isinstance(value, str) and any(c in value for c in '*?[')
                                      for value in facets.values())})
                group['inputs'].append(input_id)
            inputs = [item for item in model['inputs'] if item['group'] == group_id]
            declared_profiles = {str(item['facets'].get('preprocessor', 'default')) for item in inputs}
            # Core currently selects one profile from the group's first dataset.
            # Do not present per-dataset metadata overrides as independent pipelines.
            if inputs:
                group['profile'] = str(inputs[0]['facets'].get('preprocessor', 'default'))
            group['profile_conflict'] = len(declared_profiles) > 1
            group['profile_overrides'] = any('preprocessor' in dataset for dataset, _, _ in entries)
            if group['profile_conflict']:
                issue(f'{group_id}: datasets declare different profiles. Core uses one profile per variable group; separate the groups or align their settings.', vp, 'error')
            for profile_name in declared_profiles or {group['profile']}:
                if profile_name != 'default' and profile_name not in profiles:
                    issue(f'{group_id}: unknown preprocessor {profile_name!r}.', vp, 'error')
            for profile in model['profiles']:
                if profile['id'] == group['profile']:
                    profile['groups'].append(group_id)
            if not inputs:
                issue(f'{group_id}: no dataset definitions are connected.', vp)
        for script_name, settings in scripts.items():
            sp = [*dp, 'scripts', script_name]
            if not isinstance(settings, dict):
                issue('Script settings must be a mapping.', sp, 'error')
                continue
            ancestors = settings.get('ancestors', list(variables))
            if not isinstance(ancestors, list) or any(not isinstance(value, str) for value in ancestors):
                issue('Script ancestors must be a list of task names or patterns.', [*sp, 'ancestors'], 'error')
                ancestors = []
            model['scripts'].append({'id': f'{name}/{script_name}', 'name': str(script_name), 'diagnostic': str(name),
                'path': str(settings.get('script') or ''), 'source': source(sp),
                'parameters': plain({k: v for k, v in settings.items() if k not in ('script', 'ancestors')}),
                'ancestor_patterns': ancestors, 'implicit_ancestors': 'ancestors' not in settings, 'ancestors': []})
    tasks = [item['id'] for item in [*model['groups'], *model['scripts']]]
    if len(set(tasks)) != len(tasks):
        issue('A variable group and a script have the same task name. Rename one to make dependencies unambiguous.', ['diagnostics'], 'error')
    for script in model['scripts']:
        for pattern in script['ancestor_patterns']:
            normalized = pattern if '/' in pattern else f'{script["diagnostic"]}/{pattern}'
            matches = fnmatch.filter(tasks, normalized)
            if not matches:
                issue(f'{script["id"]}: no task matches ancestor {pattern!r}.', model['sources'][script['source']]['path'], 'error')
            for ancestor in matches:
                if ancestor not in script['ancestors']:
                    script['ancestors'].append(ancestor)
                    model['edges'].append({'from': ancestor, 'to': script['id'], 'pattern': pattern})
    # Kahn's algorithm avoids recursion on large task graphs.
    remaining = {task: set() for task in tasks}
    for edge in model['edges']:
        remaining[edge['to']].add(edge['from'])
    ready = [task for task, ancestors in remaining.items() if not ancestors]
    while ready:
        task = ready.pop()
        remaining.pop(task, None)
        for other, ancestors in remaining.items():
            if task in ancestors:
                ancestors.remove(task)
                if not ancestors:
                    ready.append(other)
    if remaining:
        issue('Dependency cycle affects: ' + ', '.join(sorted(remaining)), ['diagnostics'], 'error')
    return model
