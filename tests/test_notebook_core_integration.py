"""Optional real Core/IPython test; uses ESMValCore's tiny NetCDF test fixtures.

Set STUDIO_CORE_PYTHON and STUDIO_CORE_TEST_DATA (tests/integration/dataset).
No ESGF access or ESMValTool installation is needed.
"""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

from esmval_gui.notebooks import export_notebook


@unittest.skipUnless(os.environ.get('STUDIO_CORE_PYTHON') and os.environ.get('STUDIO_CORE_TEST_DATA'),
                     'Set STUDIO_CORE_PYTHON and STUDIO_CORE_TEST_DATA for real Core notebook execution')
class CoreNotebookIntegrationTests(unittest.TestCase):
    def test_load_preprocess_and_inline_diagnostic_without_tool(self):
        with tempfile.TemporaryDirectory(prefix='core notebook ') as tmp:
            root = Path(tmp)
            (root / 'recipes').mkdir()
            (root / 'diag_scripts').mkdir()
            (root / 'diag_scripts/inspect.py').write_text('''from pathlib import Path
import iris
from esmvaltool.diag_scripts.shared import (
    group_metadata, select_metadata, sorted_metadata, save_data, save_figure, run_diagnostic,
)
from esmvaltool.diag_scripts.shared.plot import quickplot

def main(cfg):
    global diagnostic_values
    records = sorted_metadata(select_metadata(cfg['input_data'].values(), dataset='*'), 'dataset')
    assert len(group_metadata(records, 'dataset')) == 2
    diagnostic_values = {meta['dataset']: iris.load_cube(path).data.tolist()
                         for path, meta in cfg['input_data'].items()}
    for path, metadata in cfg['input_data'].items():
        cube = iris.load_cube(path)
        provenance = {'caption': 'Notebook test', 'ancestors': [path]}
        basename = Path(path).stem
        save_data(basename, provenance, cfg, cube)
        figure = quickplot(cube, 'plot')
        save_figure(basename, provenance, cfg, figure=figure)

if __name__ == '__main__':
    with run_diagnostic() as cfg:
        main(cfg)
''')
            recipe = {
                'documentation': {'title': 'Core notebook integration'},
                'datasets': [{'project': 'CMIP5', 'dataset': 'CanESM2', 'mip': 'Amon',
                              'exp': 'historical', 'ensemble': 'r1i1p1', 'timerange': '1850/185002'}],
                'preprocessors': {'annual': {'area_statistics': {'operator': 'mean'},
                    'annual_statistics': {'operator': 'mean'}, 'convert_units': {'units': 'degrees_C'},
                    'multi_model_statistics': {'span': 'overlap', 'statistics': ['mean']}}},
                'diagnostics': {'temperature': {'variables': {'tas': {'preprocessor': 'annual'}},
                                                'scripts': {'plot': {'script': 'inspect.py'}}}},
            }
            result = export_notebook(yaml.safe_dump(recipe, sort_keys=False), 'core.yml', root / 'recipes')
            self.assertEqual(result['warnings'], [])
            (root / 'core.ipynb').write_text(json.dumps(result['notebook']))
            fixture = Path(os.environ['STUDIO_CORE_TEST_DATA'])
            for filename, relative in (
                ('tas.nc', 'cmip5/output1/CCCma/CanESM2/historical/mon/atmos/Amon/r1i1p1/v20120718/tas_Amon_CanESM2_historical_r1i1p1_185001-200512.nc'),
                ('areacella.nc', 'cmip5/output1/CCCma/CanESM2/historical/fx/atmos/fx/r0i0p0/v20120410/areacella_fx_CanESM2_historical_r0i0p0.nc'),
            ):
                target = root / 'data' / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.symlink_to(fixture / filename)
            config = root / 'config'
            config.mkdir()
            (config / 'data.yml').write_text(yaml.safe_dump({'projects': {'CMIP5': {'data': {'fixture': {
                'type': 'esmvalcore.io.local.LocalDataSource', 'rootpath': str(root / 'data'),
                'dirname_template': '{project.lower}/{product}/{institute}/{dataset}/{exp}/{frequency}/{modeling_realm}/{mip}/{ensemble}/{version}',
                'filename_template': '{short_name}_{mip}_{dataset}_{exp}_{ensemble}*.nc',
            }}}}}))
            check = '''import sys
import importlib.abc
from pathlib import Path
import nbformat
import numpy as np
import yaml
from IPython.core.interactiveshell import InteractiveShell
class NoToolImports(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == 'esmvaltool' or fullname.startswith('esmvaltool.'):
            raise AssertionError(f'Unexpected dependency: {fullname}')
sys.meta_path.insert(0, NoToolImports())
notebook = nbformat.read('core.ipynb', as_version=4)
nbformat.validate(notebook)
shell = InteractiveShell()
for index, cell in enumerate(notebook.cells):
    if cell.cell_type == 'code':
        result = shell.run_cell(cell.source)
        if result.error_before_exec or result.error_in_exec:
            raise RuntimeError(f'Cell {index + 1} failed')
assert not any(module is not None and (name == 'esmvaltool' or name.startswith('esmvaltool.'))
               for name, module in sys.modules.items())
assert shell.user_ns['loaded'][0]['cube'].shape == (2, 2, 2)
assert len(shell.user_ns['processed']) == 2
assert str(shell.user_ns['processed'][0]['cube'].units) == 'degrees_C'
values = shell.user_ns['diagnostic_values']
np.testing.assert_allclose(values['CanESM2'], [-36.03276824951172], atol=1e-5)
np.testing.assert_allclose(values['MultiModelMean'], values['CanESM2'])
assert all(Path(filename).is_file() for filename in shell.user_ns['input_data'])
cfg = shell.user_ns['cfg']
assert len(list(Path(cfg['work_dir']).glob('*.nc'))) == 2
assert len(list(Path(cfg['plot_dir']).glob('png/*.png'))) == 2
provenance = yaml.safe_load((Path(cfg['run_dir']) / 'diagnostic_provenance.yml').read_text())
assert len(provenance) == 4
assert all(Path(filename).is_file() for filename in provenance)
'''
            executed = subprocess.run([os.environ['STUDIO_CORE_PYTHON'], '-c', check], cwd=root,
                env={**os.environ, 'ESMVALTOOL_CONFIG_DIR': str(config), 'IPYTHONDIR': str(root / 'ipython'),
                     'MPLBACKEND': 'Agg', 'MPLCONFIGDIR': str(root / 'matplotlib')},
                capture_output=True, text=True, timeout=90)
            self.assertEqual(executed.returncode, 0, executed.stdout + executed.stderr)


if __name__ == '__main__':
    unittest.main()
