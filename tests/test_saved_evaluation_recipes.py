import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from pydantic import ValidationError
from esmval_gui import evaluations as ev, recipes, remote, app

SOURCE = '''documentation: {title: Custom native recipe}
datasets: [{dataset: ACCESS-CM3, project: native_cm3, exp: control}]
preprocessors: {}
diagnostics:
  example:
    variables: {tas: {mip: Amon}}
    scripts: {plot: {script: examples/diagnostic.py}}
'''
class SavedRecipeTests(unittest.TestCase):
    def test_saved_recipe_and_settings_survive_save_preview_check_and_rerun(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(recipes, 'available_recipe_root', return_value=None), patch.object(remote, 'submit') as submit:
            state=Path(tmp); path='cm3/custom.yml'
            settings=remote.RemoteSettings(project='iq82', ncpus=4, memory_gb=64, config_dir='/scratch/iq82/config', moppy_source='/scratch/iq82/moppy/src', analysis3_module='conda/analysis3-26.10')
            spec=ev.BlockInput(name='CM3 control', recipe_paths=[path], recipe_sources={path:SOURCE}, recipe_settings={path:settings}, output_dir='/scratch/iq82/output')
            block=ev.save_block(state,spec)
            block=ev.save_block(state,ev.BlockInput(**block),block['id'])
            preview=app.evaluation_preview(app.EvaluationPreview(recipe_path=path,recipe_source=SOURCE))
            self.assertEqual(preview['yaml'],SOURCE)
            base=remote.RemoteSettings(project='wrong', memory_gb=4)
            for _ in range(2):
                run=ev.create_run(state,block['id'],base)
                self.assertEqual(ev.read_source(state,run['id'],0),SOURCE)
                item=run['items'][0]
                self.assertEqual(item['settings']['project'],'iq82')
                self.assertEqual(item['settings']['memory_gb'],64)
                self.assertEqual(item['settings']['config_dir'],settings.config_dir)
                self.assertEqual(item['settings']['work_dir'],spec.output_dir)
                checked=ev.check_item(state,run['id'],0,lambda source, settings: {'ready':True,'checks':[]})
                self.assertEqual(checked['phase'],'ready')
            self.assertNotEqual(ev.list_runs(state,block['id'])[0]['id'],ev.list_runs(state,block['id'])[1]['id'])
            submit.assert_not_called()
            removed=ev.remove_block_recipe(state,block['id'],path)
            self.assertFalse(removed['recipe_sources'])
            ev.BlockInput(**removed)

    def test_invalid_source_mapping_and_empty_source_rejected(self):
        for sources in ({'other.yml':SOURCE},{'a.yml':''}):
            with self.assertRaises(ValidationError):
                ev.BlockInput(name='x',recipe_paths=['a.yml'],recipe_sources=sources,output_dir='/tmp/out')

    def test_library_recipe_still_uses_library_and_explicit_overrides_win(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/'a.yml').write_text(SOURCE)
            defaults=remote.RemoteSettings(project='iq82',ncpus=4,memory_gb=64)
            spec=ev.BlockInput(name='library',recipe_paths=['a.yml'],recipe_settings={'a.yml':defaults},output_dir='/scratch/iq82/out')
            state=root/'state';b=ev.save_block(state,spec)
            with patch.object(recipes,'available_recipe_root',return_value=root):
                run=ev.create_run(state,b['id'],defaults,{'a.yml':defaults.model_copy(update={'memory_gb':80})})
            self.assertEqual(run['items'][0]['settings']['memory_gb'],80)
            self.assertEqual(ev.read_source(state,run['id'],0),SOURCE)

if __name__=='__main__': unittest.main()
