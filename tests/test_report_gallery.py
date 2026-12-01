import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from esmval_gui import app, outputs, report_gallery


@patch.dict(os.environ, {"ESMVAL_GUI_EXECUTION": "local"})
class ReportGalleryTests(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(temporary)
        self.output = self.root / "run/output/recipe"
        (self.output / "plots").mkdir(parents=True)
        self.record = {"id": "aabbccddeeff", "remote_dir": str(self.root / "run"), "transport": "local", "title": "Saved run"}
        (self.root / "aabbccddeeff.json").write_text(json.dumps(self.record))
        self.source = Path("tests/fixtures/gallery-report.html").read_text()
        (self.output / "index.html").write_text(self.source)
        for name in ["a plot.png", "b.svg", "two-pages.pdf", "a_citation.bibtex", "a_provenance.xml"]:
            (self.output / "plots" / name).write_bytes(b"fixture")

    def test_report_metadata_captions_groups_and_downloads_are_structured(self):
        data = report_gallery.gallery(self.record, "recipe/index.html")
        self.assertEqual(data["title"], "Climate & annual cycles")
        self.assertEqual(data["description"], ["Compare temperature and rainfall across models."])
        self.assertEqual([section["title"] for section in data["sections"]], ["Authors", "References"])
        self.assertEqual(data["sections"][1]["items"][0]["links"][0]["url"], "https://doi.org/10.0000/example")
        self.assertEqual(len(data["figures"]), 4)
        first, second, pdf, missing = data["figures"]
        self.assertEqual(first["path"], "recipe/plots/a plot.png")
        self.assertEqual(first["caption"], "Annual temperature cycle & reference.")
        self.assertEqual(first["diagnostic"], "Annual cycles")
        self.assertEqual(first["script"], "Annual cycle: plot")
        self.assertIn("long names Air Temperature", first["tags"])
        self.assertEqual([link["label"] for link in first["links"]], ["references", "provenance"])
        self.assertEqual(second["diagnostic"], "Maps")
        self.assertEqual(pdf["kind"], "pdf")
        self.assertFalse(missing["available"])
        self.assertNotIn("reportScriptExecuted", json.dumps(data))
        self.assertEqual((self.output / "index.html").read_text(), self.source)

    def test_untrusted_paths_and_external_images_are_not_loaded(self):
        (self.root / "secret.png").write_bytes(b"secret")
        if os.name != "nt":
            (self.output / "plots/link.png").symlink_to(self.root / "secret.png")
        source = '<h1>Paths</h1>' + ''.join(f'<img src="{path}">' for path in [
            "../../../secret.png", "%2fetc/secret.png", "//example.invalid/a.png", "https://example.invalid/b.png",
            "javascript:alert(1)", "data:image/png;base64,c2VjcmV0", "plots/link.png", "plots/a%20plot.png",
            "../recipe/plots/a%20plot.png#same-figure",
        ])
        (self.output / "index.html").write_text(source)
        data = report_gallery.gallery(self.record, "recipe/index.html")
        self.assertEqual([figure["path"] for figure in data["figures"]], ["recipe/plots/link.png", "recipe/plots/a plot.png"])
        self.assertFalse(data["figures"][0]["available"])
        self.assertTrue(data["figures"][1]["available"])
        self.assertEqual(len(data["figures"]), 2, "Duplicate image links are one figure")
        for path in ["../secret.png", "/etc/passwd", "recipe/plots/a plot.png"]:
            with self.subTest(path=path), self.assertRaises((ValueError, FileNotFoundError)):
                report_gallery.gallery(self.record, path)

    def test_figures_without_report_and_empty_run(self):
        data = report_gallery.gallery(self.record)
        self.assertEqual(data["title"], "Saved run")
        self.assertEqual(len(data["figures"]), 3)
        self.assertEqual(data["path"], "")
        for figure in data["figures"]:
            self.assertTrue(figure["available"])
            self.assertEqual(figure["caption"], "")
        with patch.object(outputs, "MAX_FILES", 1):
            self.assertTrue(report_gallery.gallery(self.record)["warnings"])
        record = {**self.record, "remote_dir": str(self.root / "empty")}
        self.assertEqual(report_gallery.gallery(record)["figures"], [])

    def test_report_and_figure_limits_are_bounded(self):
        with patch.object(outputs, "MAX_PREVIEW_BYTES", 20), self.assertRaisesRegex(ValueError, "25 MB"):
            report_gallery.gallery(self.record, "recipe/index.html")
        with patch.object(outputs, "MAX_FILES", 1):
            data = report_gallery.gallery(self.record, "recipe/index.html")
            self.assertEqual(len(data["figures"]), 1)
            self.assertTrue(data["warnings"])
        (self.output / "index.html").write_text("<div>" * 140)
        with self.assertRaisesRegex(ValueError, "too large"):
            report_gallery.gallery(self.record, "recipe/index.html")

    def test_endpoint_requires_a_registered_job_and_valid_report(self):
        with patch.object(app, "STATE", self.root), patch.object(app, "monitor_user"):
            self.assertEqual(len(app.job_gallery(self.record["id"], "recipe/index.html")["figures"]), 4)
            self.assertEqual(len(app.job_gallery(self.record["id"])["figures"]), 3)
            with self.assertRaises(HTTPException) as error:
                app.job_gallery("000000000000", "recipe/index.html")
            self.assertEqual(error.exception.status_code, 404)
            with self.assertRaises(HTTPException) as error:
                app.job_gallery(self.record["id"], "../secret.png")
            self.assertEqual(error.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
