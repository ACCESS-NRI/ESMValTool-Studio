"""Expand recipe dataset scopes into explicit notebook Dataset definitions."""

from __future__ import annotations

from .recipe_model import combine_facets


# Supplementary inputs used by the public Core cube operations. Alternatives
# are selected using the resolved variable's CMOR modeling_realm in the notebook.
SUPPLEMENTARIES = {
    'area_statistics': [['areacella', 'areacello']],
    'volume_statistics': [['volcello'], ['areacello']],
    'mask_landsea': [['sftlf', 'sftof']],
    'weighting_landsea_fraction': [['sftlf', 'sftof']],
    'mask_landseaice': [['sftgif']],
    'extract_surface_from_atm': [['ps']],
}


def definitions(recipe: dict) -> list[dict]:
    """Match Core's variable-then-dataset facet precedence without importing it."""
    output = []
    for diagnostic_name, diagnostic in recipe.get('diagnostics', {}).items():
        variables = diagnostic.get('variables') or {}
        if not isinstance(variables, dict):
            raise ValueError(f'{diagnostic_name}: variables must be a mapping')
        for variable_name, variable in variables.items():
            variable = {} if variable is None else variable
            if not isinstance(variable, dict):
                raise ValueError(f'{diagnostic_name}/{variable_name}: variable must be a mapping')
            scoped = []
            for scope in (recipe.get('datasets', []), diagnostic.get('additional_datasets', []),
                          variable.get('additional_datasets', [])):
                if not isinstance(scope, list):
                    raise ValueError('Dataset definitions at every scope must be lists')
                scoped.extend(scope)
            for index, dataset in enumerate(scoped):
                if not isinstance(dataset, dict):
                    raise ValueError('Each dataset definition must be a mapping')
                facets, supplementaries = combine_facets(variable, dataset, variable_name)
                if 'start_year' in facets or 'end_year' in facets:
                    if 'timerange' in facets or not {'start_year', 'end_year'} <= facets.keys():
                        raise ValueError('Use either timerange or both start_year and end_year for notebook datasets')
                    facets['timerange'] = f"{int(facets.pop('start_year')):04d}/{int(facets.pop('end_year')):04d}"
                if facets.get('project') in ('obs4mips', 'ana4mips'):
                    facets['project'] = facets['project'][:3] + '4MIPs'
                facets.update(diagnostic=diagnostic_name, variable_group=variable_name, recipe_dataset_index=index)
                output.append({'facets': facets, 'supplementaries': supplementaries})
    return output


def automatic_supplementaries(profiles: dict) -> dict:
    return {name: [list(group) for group in dict.fromkeys(tuple(group) for step, value in profile.items()
                                                        if value is not False for group in SUPPLEMENTARIES.get(step, []))]
            for name, profile in profiles.items()}
