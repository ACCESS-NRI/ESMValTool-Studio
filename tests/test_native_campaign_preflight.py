import contextlib,io,json,sys,tempfile,types,unittest
from pathlib import Path
from unittest.mock import patch
from esmval_gui import native
from tests.test_native import entry,listing,recipe

class CampaignNativeChecks(unittest.TestCase):
 def test_explicit_derivation_is_deferred_but_missing_raw_input_is_error(self):
  import yaml
  r=yaml.safe_load(recipe());v=r['diagnostics']['front']['variables']['thetao'];v['derive']=True
  empty={'entries':[],'errors':[]}
  checks=native.check_requests(yaml.safe_dump(r),empty)
  self.assertFalse(any(c['level']=='error' for c in checks))
  self.assertTrue(any(c['label']=='Derived native input' for c in checks))
  del v['derive']
  self.assertTrue(any(c['level']=='error' for c in native.check_requests(yaml.safe_dump(r),empty)))
  # A direct entry still gets its file access checked even when fallback derivation is allowed.
  v['derive']=True;e=entry();e.update(missing_count=1,missing=['/missing.nc'])
  self.assertTrue(any(c['level']=='error' for c in native.check_requests(yaml.safe_dump(r),listing(e))))

 def test_repeated_files_across_many_variables_do_not_exhaust_unique_file_budget(self):
  with tempfile.TemporaryDirectory() as tmp:
   p=Path(tmp);f=p/'input.nc';f.write_bytes(b'only path metadata is inspected');m=p/'manifest.json';m.write_text('{}')
   rows=[{'files':[str(f)]*240,'grid_file':str(f),'facets':{'short_name':str(i)},'component':'atmosphere'} for i in range(100)]
   module=types.ModuleType('access_moppy.esmval.data_source');module.__file__=str(p/'adapter.py')
   module.MoppyDataSource=lambda **kwargs:types.SimpleNamespace(entries=rows)
   protocol=types.ModuleType('esmvalcore.io.protocol');protocol.DataSource=object
   modules={'access_moppy':types.ModuleType('access_moppy'),'access_moppy.esmval':types.ModuleType('access_moppy.esmval'),'access_moppy.esmval.data_source':module,'esmvalcore':types.ModuleType('esmvalcore'),'esmvalcore.io':types.ModuleType('esmvalcore.io'),'esmvalcore.io.protocol':protocol}
   modules['access_moppy'].esmval=modules['access_moppy.esmval'];modules['access_moppy.esmval'].data_source=module
   out=io.StringIO()
   with patch.dict(sys.modules,modules), patch('sys.stdin',io.StringIO(json.dumps([{'manifest':str(m),'name':'test','project':'native_cm3'}]))),contextlib.redirect_stdout(out):
    exec(native._INSPECT,{})
   result=json.loads(out.getvalue());self.assertEqual(result['errors'],[]);self.assertEqual(len(result['entries']),100)
   self.assertTrue(all(e['missing_count']==0 for e in result['entries']))
if __name__=='__main__':unittest.main()
