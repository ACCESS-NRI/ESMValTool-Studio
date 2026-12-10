"""Standalone helpers embedded in notebooks, using Iris, Matplotlib and PyYAML.

Studio reads this file as source; it does not import it on the web server.
The prefixed names keep diagnostic globals from changing helper behaviour.
"""

from pathlib import Path as _nb_Path

import iris as _nb_iris
import iris.quickplot as _nb_quickplot_module
import matplotlib.pyplot as _nb_plt
import yaml as _nb_yaml


def _nb_select_metadata(metadata, **attributes):
    """Select records with matching facets; '*' means the facet must exist."""
    return [record for record in metadata
            if all(key in record and (value == '*' or record[key] == value)
                   for key, value in attributes.items())]


def _nb_sorted_metadata(metadata, sort):
    """Sort records by one or more facets, comparing strings without case."""
    keys = [sort] if isinstance(sort, str) else sort
    return sorted(metadata, key=lambda record: tuple(str(record.get(key, '')).lower() for key in keys))


def _nb_sorted_group_metadata(metadata_groups, sort):
    """Sort group names and, unless sort is True, the records in each group."""
    keys = [] if sort is True else sort
    return {group: _nb_sorted_metadata(metadata_groups[group], keys)
            for group in sorted(metadata_groups, key=lambda value: '' if value is None else str(value).lower())}


def _nb_group_metadata(metadata, attribute, sort=None):
    """Group records by a facet, retaining records whose facet is missing."""
    groups = {}
    for record in metadata:
        groups.setdefault(record.get(attribute), []).append(record)
    return _nb_sorted_group_metadata(groups, sort) if sort else groups


def _nb_extract_variables(cfg, as_iris=False):
    """Read variable names and units from the diagnostic's input metadata."""
    variables = {}
    for short_name, records in _nb_group_metadata(cfg['input_data'].values(), 'short_name').items():
        variables[short_name] = info = {
            key: records[0][key] for key in ('short_name', 'standard_name', 'long_name', 'units')
            if key in records[0]
        }
        if as_iris:
            info['var_name'] = info.pop('short_name')
            if info.get('standard_name') == '':
                info['standard_name'] = None
    return variables


def _nb_variables_available(cfg, short_names):
    available = {record.get('short_name') for record in cfg['input_data'].values()}
    return all(name in available for name in short_names)


def _nb_get_plot_filename(basename, cfg):
    return str(_nb_Path(cfg['plot_dir']) / f"{basename}.{cfg['output_file_type']}")


def _nb_get_diagnostic_filename(basename, cfg, extension='nc'):
    return str(_nb_Path(cfg['work_dir']) / f'{basename}.{extension}')


class _nb_ProvenanceLogger:
    """Write the diagnostic's provenance records as a local YAML file."""

    def __init__(self, cfg):
        self.path = _nb_Path(cfg['run_dir']) / 'diagnostic_provenance.yml'
        self.table = {}
        if self.path.exists():
            self.table = _nb_yaml.safe_load(self.path.read_text(encoding='utf-8')) or {}

    def log(self, filename, record):
        key = str(filename)
        if key in self.table:
            raise KeyError(f'Provenance record for {key} already exists.')
        self.table[key] = record

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(_nb_yaml.safe_dump(self.table), encoding='utf-8')


def _nb_save_data(basename, provenance, cfg, cube, **kwargs):
    """Save the diagnostic cube with Iris and record its provenance."""
    if 'target' in kwargs:
        raise ValueError('Specify the output using basename, not target.')
    filename = _nb_get_diagnostic_filename(basename, cfg)
    _nb_Path(filename).parent.mkdir(parents=True, exist_ok=True)
    _nb_iris.save(cube, target=filename, **kwargs)
    with _nb_ProvenanceLogger(cfg) as records:
        records.log(filename, provenance)


def _nb_save_figure(basename, provenance, cfg, figure=None, close=True, **kwargs):
    """Save Matplotlib figures and record provenance for each format."""
    formats = cfg.get('output_file_type')
    if formats is None:
        formats = ['png', 'pdf']
    elif isinstance(formats, str):
        formats = [formats]
    for extension in formats:
        filename = _nb_Path(cfg['plot_dir']) / extension / f'{basename}.{extension}'
        filename.parent.mkdir(parents=True, exist_ok=True)
        (_nb_plt if figure is None else figure).savefig(filename, **kwargs)
        with _nb_ProvenanceLogger(cfg) as records:
            records.log(filename, provenance)
    if close:
        _nb_plt.close(figure)


def _nb_quickplot(cube, plot_type, filename=None, **kwargs):
    """Plot an Iris cube on a new Matplotlib figure."""
    figure = _nb_plt.figure()
    getattr(_nb_quickplot_module, plot_type)(cube, **kwargs)
    if filename:
        figure.savefig(filename)
    return figure
