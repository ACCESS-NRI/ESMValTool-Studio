import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from esmval_gui import app as api, native, recipes, remote


def entry(**facets):
    return {"facets": {"project": "native_om3", "dataset": "ACCESS-OM3", "exp": "actual-iaf-run",
                       "ensemble": "native", "mip": "Omon", "short_name": "thetao", "grid": "mom6-t",
                       "version": "section-400m", "frequency": "mon", "timerange": "1986/2005", **facets},
            "source": "moppy", "manifest": "/scratch/ab12/manifest.json", "index": 0,
            "file_count": 20, "missing_count": 0, "missing": [], "selection": {}}


def listing(*entries):
    return {"entries": list(entries or [entry()]), "errors": [], "storage": ["gdata/ol01", "scratch/ab12"],
            "adapter": "/software/access_moppy/esmval/data_source.py"}


def recipe(facets=None):
    import yaml
    return yaml.safe_dump({"documentation": {"title": "Test"}, "datasets": [facets or entry()["facets"]],
                          "diagnostics": {"front": {"variables": {"thetao": {"mip": "Omon"}}, "scripts": {}}}})


class NativeTests(unittest.TestCase):
    def test_new_recipe_preserves_selected_native_identity_and_period(self):
        facets = entry(dataset="ACCESS-CM3", project="native_cm3", exp="PD-control")["facets"]
        body = api.NewRecipe(title="Native temperature", description="Compare ocean temperature", author="Scientist",
                             filename="recipe_native.yml", diagnostic="analysis", variable="thetao", **{
                                 k: v for k, v in facets.items() if k != "short_name"})
        source = api.new_recipe(body)["yaml"]
        parsed = recipes.parse_recipe(source)
        for key in ("dataset", "project", "exp", "ensemble", "grid", "version", "frequency", "timerange"):
            self.assertEqual(parsed["datasets"][0][key], facets[key])
        self.assertEqual(parsed["diagnostics"]["analysis"]["variables"]["thetao"]["mip"], "Omon")
        self.assertFalse(any(c["level"] == "error" for c in native.check_requests(source, listing(entry(**facets)))))

    def test_add_preserves_comparison_inputs_and_overrides_inherited_years(self):
        source = """# Keep this explanation
documentation: {title: Compare}
datasets: [{dataset: ACCESS-ESM1-5, project: CMIP6, exp: historical}]
diagnostics:
  front:
    variables:
      thetao: {mip: Omon, start_year: 1960, end_year: 1980}
    scripts: {}
"""
        result, path = native.add_input(source, "front", "thetao", entry()["facets"])
        self.assertTrue(result.startswith("# Keep this explanation"))
        parsed = recipes.parse_recipe(result)
        self.assertEqual(parsed["datasets"], recipes.parse_recipe(source)["datasets"])
        self.assertEqual(path, ["diagnostics", "front", "variables", "thetao", "additional_datasets", 0])
        requested = native.requests(result)
        self.assertEqual(requested[0][1]["timerange"], "1960/1980")
        self.assertEqual(requested[1][1]["timerange"], "1986/2005")
        self.assertFalse(any(c["level"] == "error" for c in native.check_requests(result, listing())))
        with self.assertRaisesRegex(ValueError, "already attached"):
            native.add_input(result, "front", "thetao", entry()["facets"])
        with self.assertRaisesRegex(ValueError, "same climate"):
            native.add_input(source, "front", "thetao", entry(short_name="so")["facets"])

    def test_add_detaches_aliased_variable_and_diagnostic(self):
        source = """documentation: {title: Aliases}
diagnostics:
  first: &diagnostic
    variables:
      thetao: &variable {short_name: thetao}
      second_thetao: *variable
    scripts: {}
  second: *diagnostic
"""
        result, _ = native.add_input(source, "first", "thetao", entry()["facets"])
        d = recipes.parse_recipe(result)["diagnostics"]
        self.assertIn("additional_datasets", d["first"]["variables"]["thetao"])
        self.assertNotIn("additional_datasets", d["first"]["variables"]["second_thetao"])
        self.assertNotIn("additional_datasets", d["second"]["variables"]["thetao"])

    def test_checks_require_exact_identity_and_full_coverage(self):
        good = recipe()
        self.assertFalse(any(c["level"] == "error" for c in native.check_requests(good, listing())))
        for change in ({"exp": "historical"}, {"grid": "gn"}, {"version": "wrong"}, {"timerange": "1985/2005"}, {"timerange": "1986/2006"}):
            with self.subTest(change=change):
                checks = native.check_requests(recipe({**entry()["facets"], **change}), listing())
                self.assertTrue(any(c["level"] == "error" for c in checks))
        ambiguous = listing(entry(), entry())
        self.assertTrue(any("2 matching" in c["detail"] for c in native.check_requests(good, ambiguous)))

    def test_missing_files_and_manifest_subsets_are_reported(self):
        missing = entry(); missing.update(missing_count=1, missing=["/missing.nc"])
        self.assertTrue(any(c["level"] == "error" and "/missing.nc" in c["detail"] for c in native.check_requests(recipe(), listing(missing))))
        subset = entry(); subset["selection"] = {"depth_selection": {"nearest_shallower": 400}}
        self.assertTrue(any(c["label"] == "Native subset" for c in native.check_requests(recipe(), listing(subset))))

    def test_cm3_control_identity_and_fixed_fields(self):
        cm3 = entry(dataset="ACCESS-CM3", project="native_cm3", exp="PD-control")
        self.assertTrue(native.has_native(recipe(cm3["facets"])))
        self.assertTrue(any("PD-control" in c["detail"] for c in native.check_requests(recipe(cm3["facets"]), listing(cm3))))
        fixed = entry(short_name="areacello", mip="Ofx", frequency="fx"); fixed["facets"].pop("timerange")
        self.assertFalse(any(c["level"] == "error" for c in native.check_requests(recipe(fixed["facets"]), listing(fixed))))
        self.assertFalse(native.has_native(recipe({"project": "CMIP6", "dataset": "ACCESS-CM3"})))

    def test_all_recipe_scopes_are_checked_not_only_first_dataset_group(self):
        data = recipes.parse_recipe(recipe())
        data["diagnostics"]["front"]["additional_datasets"] = [{**entry()["facets"], "version": "wrong"}]
        import yaml
        checks = native.check_requests(yaml.safe_dump(recipes.plain(data)), listing())
        self.assertEqual(sum(c["level"] == "error" for c in checks), 1)

    def test_add_rejects_existing_global_native_input(self):
        with self.assertRaisesRegex(ValueError, "already attached"):
            native.add_input(recipe(), "front", "thetao", entry()["facets"])

    def test_cm3_companion_audit_is_not_a_standalone_diagnostic(self):
        source = recipe().replace("scripts: {}", "scripts: {audit: {script: /project/scripts/audit_russell_cm3_preproc.py}}")
        checks = native.check_requests(source, listing())
        self.assertTrue(any(c["level"] == "error" and "audited launcher" in c["detail"] for c in checks))

    def test_inventory_uses_selected_runtime_and_resolved_input_storage(self):
        cfg = {"projects": {"native_om3": {"data": {"moppy": {"type": native.SOURCE_TYPE, "manifest": "/scratch/ab12/manifest.json"}}}}}
        payload = listing(); payload["entries"][0]["paths"] = ["/g/data/ol01/raw.nc", "/g/data/vk83/grid.nc"]
        settings = remote.RemoteSettings(config_dir="/scratch/ab12/config", analysis3_module="conda/analysis3-26.10", moppy_source="/g/data/ab12/moppy/src")
        with patch.object(remote, "execute", return_value=json.dumps(payload)) as execute:
            result = native.inventory(settings, effective=cfg, executable="/software/bin/esmvaltool")
        self.assertEqual(result["storage"], ["gdata/ab12", "gdata/ol01", "gdata/vk83", "scratch/ab12"])
        self.assertNotIn("paths", result["entries"][0])
        command = execute.call_args.args[1]
        self.assertIn("/software/bin/python", command)
        self.assertIn(remote.runtime_setup(settings), command)
        self.assertIn("ACCESS_MOPPY_DISABLE_UPDATE_CHECK=1", command)
        with self.assertRaisesRegex(ValueError, "absolute manifest"):
            native.source_specs({"projects": {"native_om3": {"data": {"moppy": {"type": native.SOURCE_TYPE, "manifest": "relative.json"}}}}})
        with self.assertRaisesRegex(ValueError, "configuration directory"):
            native.inventory(remote.RemoteSettings())

    def test_pbs_keeps_native_runtime_after_module_setup(self):
        s = remote.RemoteSettings(project="ab12", work_dir="/scratch/ab12/jobs", analysis3_module="conda/analysis3-26.10", moppy_source="/g/data/ab12/moppy/src")
        script = remote.script_for(s, "/scratch/ab12/jobs/id/recipe.yml", "/scratch/ab12/jobs/id")
        self.assertLess(script.index("module load"), script.index("export PYTHONPATH="))
        self.assertIn("${PYTHONPATH:+:$PYTHONPATH}", script)
        self.assertIn("gdata/ab12", script)

    def test_submit_rechecks_native_input_before_any_upload_or_qsub(self):
        s = remote.RemoteSettings(project="ab12", config_dir="/config", work_dir="/scratch/ab12/jobs")
        host = {"pbs": True, "staging": True, "groups": {"ab12", "ol01"}, "executable": ""}
        with tempfile.TemporaryDirectory() as tmp, patch.object(remote, "submission_host", return_value=host), \
                patch.object(api.configuration, "load_remote_files", return_value=[{"name": "config.yml", "content": "{}"}]), \
                patch.object(native, "manifest_review") as inspect, patch.object(remote, "execute") as execute:
            inspect.return_value = ([{"level": "error", "label": "Native input", "detail": "0 matching manifest entries"}], set(), set())
            with self.assertRaisesRegex(ValueError, "0 matching"):
                remote.submit(s, recipe(), Path(tmp))
            inspect.return_value = ([], {"gdata/ol01"}, set())
            with self.assertRaisesRegex(ValueError, "storage"):
                remote.submit(s, recipe(), Path(tmp))
            execute.assert_not_called()

    def test_remote_prepared_recipe_resolves_custom_scripts_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); custom = root / "diagnostics" / "front.py"; custom.parent.mkdir(); custom.write_text("pass\n")
            source = recipe().replace("scripts: {}", "scripts: {custom: {script: diagnostics/front.py}, installed: {script: examples/diagnostic.py}}")
            path = root / "recipe.yml"; path.write_text(source)
            payload = subprocess.run([sys.executable, "-c", native._READ_RECIPE], input=json.dumps([str(path), str(root)]), text=True, capture_output=True, check=True).stdout
            with patch.object(remote, "execute", return_value=payload) as execute:
                result = native.read_prepared(remote.RemoteSettings(), "/scratch/ab12/recipe.yml", "/scratch/ab12")
            self.assertEqual(json.loads(execute.call_args.args[2]), ["/scratch/ab12/recipe.yml", "/scratch/ab12"])
            scripts = recipes.parse_recipe(result["yaml"])["diagnostics"]["front"]["scripts"]
            self.assertEqual(scripts["custom"]["script"], str(custom.resolve()))
            self.assertEqual(scripts["installed"]["script"], "examples/diagnostic.py")

    @unittest.skipIf(sys.platform == "win32", "ARE uses the POSIX shell")
    def test_are_recipe_import_uses_studio_python_when_system_python_lacks_yaml(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            binary = root / "bin"
            binary.mkdir()
            system_python = binary / "python3"
            system_python.write_text("#!/bin/sh\necho 'No module named yaml' >&2\nexit 1\n")
            system_python.chmod(0o700)
            custom = root / "diagnostic.py"
            custom.write_text("pass\n")
            path = root / "recipe.yml"
            path.write_text(recipe().replace("scripts: {}", "scripts: {custom: {script: diagnostic.py}}"))
            with patch.dict(os.environ, {"ESMVAL_GUI_EXECUTION": "local", "PATH": str(binary) + os.pathsep + os.defpath}), \
                    patch.object(remote, "ssh", side_effect=AssertionError("ARE must read files directly")):
                result = native.read_prepared(remote.RemoteSettings(), str(path), str(root))
            scripts = recipes.parse_recipe(result["yaml"])["diagnostics"]["front"]["scripts"]
            self.assertEqual(scripts["custom"]["script"], str(custom.resolve()))


class NativeApiTests(unittest.TestCase):
    def test_attach_rejects_changed_manifest(self):
        body = {"settings": {}, "yaml": recipe(), "diagnostic": "front", "variable": "thetao", "manifest": entry()["manifest"], "source": "moppy", "index": 0, "facets": {**entry()["facets"], "version": "old"}}
        with patch.object(native, "inventory", return_value=listing()):
            with self.assertRaises(HTTPException) as caught:
                api.attach_native(api.NativeAttach(**body))
        self.assertEqual(caught.exception.status_code, 400)
        self.assertIn("manifest changed", caught.exception.detail)

    @unittest.skipIf(sys.platform == "win32", "Direct ARE preflight reads configuration through the POSIX shell")
    def test_native_preflight_adds_matched_storage_without_scanning_data_files(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"ESMVAL_GUI_EXECUTION": "local"}):
            root = Path(tmp)
            manifest = root / "manifest.json"
            row = {"facets": entry()["facets"], "files": ["/g/data/ol01/invisible/raw.nc"], "grid_file": "/g/data/vk83/invisible/grid.nc"}
            other = {**row, "facets": entry(short_name="other")["facets"], "files": ["/g/data/unrelated/file.nc"]}
            manifest.write_text(json.dumps({"schema_version": 1, "entries": [row, other]}))
            config = {"projects": {"native_om3": {"data": {"moppy": {"type": native.SOURCE_TYPE, "manifest": str(manifest)}}}}}
            (root / "config.yml").write_text(json.dumps(config))
            settings = remote.RemoteSettings(project="ab12", work_dir=tmp, config_dir=tmp)
            work_mount = remote.path_mount(tmp)
            groups = {"ab12", "ol01", "vk83", work_mount.partition("/")[2]}
            host = {"pbs": True, "staging": True, "groups": groups, "executable": ""}
            with patch.object(remote, "submission_host", return_value=host), patch.object(native, "inventory", side_effect=AssertionError("expensive scan")):
                result = api.preflight(api.RunInput(yaml=recipe(), settings=settings))
                self.assertTrue(result["ready"], result["checks"])
                expected = {"gdata/ol01", "gdata/vk83", work_mount} - {""}
                self.assertEqual(set(result["settings"]["storage"].split("+")), expected)
                mismatch = api.preflight(api.RunInput(yaml=recipe({**entry()["facets"], "version": "wrong"}), settings=settings))
                self.assertFalse(mismatch["ready"])
                manifest.unlink()
                result = api.preflight(api.RunInput(yaml=recipe(), settings=settings))
                self.assertTrue(result["ready"], result["checks"])
                self.assertTrue(any(c["label"] == "Native storage" and c["level"] == "warning" for c in result["checks"]))


if __name__ == "__main__":
    unittest.main()
