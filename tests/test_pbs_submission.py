import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from esmval_gui import app, remote


RECIPE = """documentation: {title: Temperature}
datasets: [{dataset: Model, project: CMIP6}]
diagnostics: {map: {variables: {tas: {}}, scripts: {plot: {script: /g/data/code1/plot.py}}}}
"""


@unittest.skipIf(os.name != "posix", "Local PBS uses a POSIX shell")
class SubmissionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.groups = self.root / "groups"
        self.work_mount = remote.path_mount(str(self.root))
        work_group = self.work_mount.partition("/")[2]
        self.groups.write_text(f"acct data1 code1 xp65 config1 adapter1 {work_group}")
        self.command("id", f'test "$1" = "-Gn" && cat "{self.groups}"')
        self.command("qsub", 'test -f "$1" && echo 17.gadi-pbs')
        self.enterContext(patch.dict(os.environ, {"ESMVAL_GUI_EXECUTION": "local",
                                                  "PATH": str(self.bin) + os.pathsep + os.environ["PATH"]}))
        self.enterContext(patch.object(app, "STATE", self.root / "state"))
        self.settings = remote.RemoteSettings(project="acct", work_dir=str(self.root / "runs"),
            storage="gdata/data1", config_dir="/g/data/config1/unmounted/config",
            analysis3_module="conda/analysis3-test", moppy_source="/g/data/adapter1/src",
            username="different_browser_user")

    def command(self, name, source):
        path = self.bin / name
        path.write_text("#!/bin/sh\n" + source + "\n")
        path.chmod(0o700)

    def review(self, **changes):
        return app.preflight(app.RunInput(yaml=RECIPE, settings=self.settings.model_copy(update=changes)))

    def test_unmounted_job_paths_queue_and_preview_matches_staged_script(self):
        with patch.object(remote, "probe", side_effect=AssertionError("should not load a module")), \
                patch.object(remote, "inspect_scripts", side_effect=AssertionError("should not load a runtime")):
            result = self.review()
            self.assertTrue(result["ready"], result["checks"])
            self.assertTrue(any(c["label"] == "Configuration" and c["level"] == "warning" for c in result["checks"]))
            body = app.RunInput(yaml=RECIPE, settings=result["settings"])
            preview = app.preview(body)["script"]
            job = app.submit(body)
        script = (Path(job["remote_dir"]) / "job.pbs").read_text()
        self.assertEqual(script, preview.replace(self.settings.work_dir + "/preview", job["remote_dir"]))
        mounts = {"gdata/adapter1", "gdata/code1", "gdata/config1", "gdata/data1", "gdata/xp65", self.work_mount} - {""}
        self.assertIn("#PBS -l storage=" + "+".join(sorted(mounts)), script.splitlines())
        self.assertIn("module load conda/analysis3-test", script)
        self.assertEqual(job["job_id"], "17.gadi-pbs")

    def test_membership_checked_again_before_staging_and_matches_whole_group_names(self):
        result = self.review()
        self.assertTrue(result["ready"])
        self.groups.write_text("acct2 data11 code11 xp651 config11 adapter11")
        result = self.review()
        errors = [c for c in result["checks"] if c["level"] == "error"]
        self.assertEqual([c["label"] for c in errors], ["Project membership"])
        for name in ("acct (compute project", "gdata/data1", "gdata/xp65", "gdata/adapter1", "gdata/config1", "gdata/code1"):
            self.assertIn(name, errors[0]["detail"])
        with self.assertRaises(HTTPException) as caught:
            app.submit(app.RunInput(yaml=RECIPE, settings=self.settings))
        self.assertIn("Unix groups", caught.exception.detail)
        self.assertFalse(Path(self.settings.work_dir).exists())

    def test_automatic_account_discovery_skips_runtime_setup(self):
        marker = self.root / "module-loaded"
        found = remote.probe("gadi", setup=f"touch {marker}; false", defaults_only=True)
        self.assertFalse(marker.exists())
        self.assertEqual(found["pbs"], "yes")
        found = remote.probe("gadi", setup=f"touch {marker}; false")
        self.assertTrue(marker.exists())
        self.assertEqual(found["pbs"], "yes")
        self.assertNotIn("esmvaltool_path", found)

    def test_lookup_failure_qsub_and_staging_block_independently(self):
        self.command("id", "echo acct; exit 1")
        (self.bin / "qsub").unlink()
        bad_work = self.root / "file"
        bad_work.touch()
        # Gadi itself has qsub on the inherited PATH. Isolate this failure fixture.
        with patch.dict(os.environ, {"PATH": str(self.bin)}):
            result = self.review(work_dir=str(bad_work / "child"))
        self.assertFalse(result["ready"])
        errors = {c["label"]: c["detail"] for c in result["checks"] if c["level"] == "error"}
        self.assertEqual(set(errors), {"PBS", "Working directory", "Project membership"})
        self.assertIn("verify", errors["Project membership"])

    def test_history_and_alternative_roots_outside_groups_are_omitted(self):
        config = self.root / "config"
        config.mkdir()
        path = config / "roots.yml"
        path.write_text("rootpath: {CMIP6: [/g/data/data1/archive, /g/data/noaccess/alternate], OBS: /g/data/unused/obs}")
        result = self.review(config_dir=str(config), suggested_storage="gdata/history", memory_gb=48,
                             queue="express", walltime="03:00:00")
        self.assertTrue(result["ready"], result["checks"])
        warnings = {c["label"]: c["detail"] for c in result["checks"] if c["level"] == "warning"}
        self.assertIn("gdata/history", warnings["Suggested storage"])
        self.assertIn("gdata/noaccess", warnings["Suggested storage"])
        self.assertNotIn("unused", warnings["Suggested storage"])
        self.assertIn("Express walltime", warnings)
        self.assertIn("Memory request", warnings)
        mounts = {"gdata/adapter1", "gdata/code1", "gdata/data1", "gdata/xp65", self.work_mount} - {""}
        self.assertEqual(set(result["settings"]["storage"].split("+")), mounts)
        path.write_text("rootpath: {")
        self.assertFalse(self.review(config_dir=str(config))["ready"])


if __name__ == "__main__":
    unittest.main()
