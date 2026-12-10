"""Python helpers embedded in exported notebooks (no Studio runtime dependency)."""

from textwrap import dedent


SETUP = dedent('''\
    from pathlib import Path
    from math import inf, nan
    from collections import defaultdict
    import copy
    import inspect
    import tempfile
    import sys

    # Core optionally discovers installed diagnostic packages. Keep this kernel Core-only.
    if any(module is not None and (name == 'esmvaltool' or name.startswith('esmvaltool.'))
           for name, module in list(sys.modules.items())):
        raise RuntimeError('Start a fresh kernel: a diagnostic package was already loaded before this notebook.')
    sys.modules['esmvaltool'] = None  # Python treats the optional package as unavailable.

    import iris
    import yaml
    from esmvalcore.config import CFG
    from esmvalcore.dataset import Dataset
    from esmvalcore import preprocessor as pp

    config_directories = []  # e.g. [Path('/path/to/config')]
    if config_directories:
        CFG.load_from_dirs(config_directories)
    if 'notebook_directory' not in globals():
        notebook_directory = Path(tempfile.mkdtemp(prefix='core-notebook-', dir=Path.cwd()))
    CFG['output_dir'] = str(notebook_directory)
    session = CFG.start_session('notebook')
    notebook_directory
''')


PROFILE_HELPERS = dedent('''\
    def profile_order(profile):
        steps = [step for step, value in profile.items()
                 if step != 'custom_order' and value is not False]
        unknown = set(steps) - set(pp.DEFAULT_ORDER)
        if unknown:
            raise NotImplementedError(f'Unknown preprocessor steps: {sorted(unknown)}')
        return steps if profile.get('custom_order') else [step for step in pp.DEFAULT_ORDER if step in steps]


    def check_profile(profile, expected_steps):
        # Keep the explicit function below in sync when adding/removing/reordering steps.
        if profile_order(profile) != expected_steps:
            raise ValueError('Profile steps changed: update its notebook function or export again.')
        for step in expected_steps:
            parameters = profile[step] or {}
            if not isinstance(parameters, dict):
                raise ValueError(f'{step}: parameters must be a mapping')
            if 'exclude' in parameters:
                raise NotImplementedError(f'{step}: adapt per-dataset exclusions in the notebook first.')
            if step == 'multi_model_statistics':
                if parameters.get('groupby'):
                    raise NotImplementedError('Group multi-model inputs by the requested facets first.')
                continue
            function = getattr(pp, step)
            first_parameter = next(iter(inspect.signature(function).parameters), None)
            if step in pp.INITIAL_STEPS or step in pp.FINAL_STEPS or first_parameter != 'cube':
                raise NotImplementedError(f'{step}: this step needs a custom notebook implementation.')


    def combine_models(items, parameters):
        parameters = copy.deepcopy(parameters or {})
        keep_inputs = parameters.pop('keep_input_datasets', True)
        parameters.pop('groupby', None)  # Nonempty groupby is rejected by check_profile.
        result = pp.multi_model_statistics([item['cube'] for item in items], **parameters)
        combined = list(items) if keep_inputs else []
        for statistic, cube in result.items():
            # Retain only shared facets, never a particular model's identity.
            metadata = {key: value for key, value in items[0]['metadata'].items()
                        if all(item['metadata'].get(key) == value for item in items)}
            for key in ('dataset', 'alias', 'ensemble', 'filename', 'recipe_dataset_index'):
                metadata.pop(key, None)
            tag = f'MultiModel{statistic.title()}'
            metadata.update(dataset=tag, alias=tag, multi_model_statistics=tag)
            combined.append({'cube': cube, 'metadata': metadata})
        return combined
''')


LOAD_DATA = dedent('''\
    # Resolve the explicit Dataset objects against your configured data sources.
    loaded, processed, input_data = [], [], {}
    core_datasets = []
    for template, explicit_supplementaries, excluded_supplementaries in dataset_definitions:
        if template.facets.get('derive') or template.facets.get('force_derivation'):
            raise NotImplementedError('Derived variables need explicit input loading and pp.derive in this notebook.')
        template.session = session
        for member in template.copy().from_ranges():
            for facets in explicit_supplementaries:
                member.add_supplementary(**facets)
            for dataset in member.from_files():
                dataset.augment_facets()
                realms = dataset.facets.get('modeling_realm', [])
                realms = [realms] if isinstance(realms, str) else realms
                ocean = bool(set(realms) & {'ocean', 'seaIce', 'ocnBgchem'})
                existing = {facets['short_name'] for facets in explicit_supplementaries}
                existing.update(extra.facets['short_name'] for extra in dataset.supplementaries)
                for alternatives in supplementary_variables.get(dataset.facets.get('preprocessor', 'default'), []):
                    short_name = alternatives[-1] if ocean else alternatives[0]
                    if short_name not in existing and short_name not in excluded_supplementaries:
                        search_facets = {key: '*' for key in ('activity', 'branding_suffix', 'institute', 'product')
                                         if key in dataset.facets}
                        dataset.add_supplementary(short_name=short_name, mip='*', ensemble='*',
                                                  exp='*', frequency='*', version='*', **search_facets)
                        existing.add(short_name)
                for extra in dataset.supplementaries:
                    extra.facets.pop('preprocessor', None)
                core_datasets.extend(dataset.from_files())
    dataset_indices = defaultdict(int)
    for dataset in core_datasets:
        group = (dataset.facets['diagnostic'], dataset.facets['variable_group'])
        dataset.facets['recipe_dataset_index'] = dataset_indices[group]
        dataset_indices[group] += 1
        dataset.facets.setdefault('alias', '_'.join(str(dataset.facets[key]) for key in
            ('project', 'dataset', 'exp', 'ensemble', 'grid', 'version') if key in dataset.facets))
    loaded = [
        {'cube': dataset.load(), 'metadata': copy.deepcopy(dataset.facets)}
        for dataset in core_datasets
    ]
    [(item['metadata'].get('dataset'), item['cube'].summary(shorten=True)) for item in loaded]
''')


PROCESS_DATA = dedent('''\
    # Rebuild from copies so rerunning this cell never preprocesses a result twice.
    groups = defaultdict(list)
    for item in loaded:
        metadata = item['metadata']
        key = (metadata['diagnostic'], metadata['variable_group'], metadata.get('preprocessor', 'default'))
        groups[key].append({'cube': item['cube'].copy(), 'metadata': copy.deepcopy(metadata)})
    processed = []
    for (diagnostic, variable, profile), items in groups.items():
        if profile not in profile_functions:
            raise ValueError(f'Unknown preprocessor profile: {profile}')
        processed.extend(profile_functions[profile](items))
    [(item['metadata'].get('dataset'), item['cube'].summary(shorten=True)) for item in processed]
''')


SAVE_DATA = dedent('''\
    # Many existing diagnostics consume filenames; cubes remain available in processed.
    data_directory = notebook_directory / 'preprocessed'
    data_directory.mkdir(parents=True, exist_ok=True)
    input_data = {}
    for index, item in enumerate(processed):
        cube = pp.remove_supplementary_variables(item['cube'].copy())
        filename = data_directory / f'dataset_{index:04d}.nc'
        iris.save(cube, str(filename))
        metadata = copy.deepcopy(item['metadata'])
        metadata.update(filename=str(filename), short_name=cube.var_name or metadata.get('short_name'),
                        long_name=cube.long_name or cube.name(), standard_name=cube.standard_name,
                        units=str(cube.units))
        if cube.coords('time'):
            times = cube.coord('time')
            dates = times.units.num2date(times.points)
            metadata.update(start_year=min(date.year for date in dates), end_year=max(date.year for date in dates))
        input_data[str(filename)] = metadata
    len(input_data)
''')


PLOTS = dedent('''\
    from IPython.display import Image, SVG, display

    plot_files = sorted(path for path in (notebook_directory / 'diagnostics').rglob('*')
                        if path.suffix.lower() in {'.png', '.svg'} and 'plot_dir' in path.parts)
    for filename in plot_files:
        print(filename.relative_to(notebook_directory))
        display(SVG(filename=str(filename)) if filename.suffix.lower() == '.svg'
                else Image(filename=str(filename)))
    if not plot_files:
        print('No saved PNG or SVG figures yet. Add plotting cells here to explore processed cubes.')
''')
