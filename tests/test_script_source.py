import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from esmval_gui import app
from esmval_gui.scripts_catalogue import read_source


class HighlightedLine(HTMLParser):
    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.text = ""
        self.classes = []
        self.depth = 0
        self.feed(html)
        assert self.depth == 0, "Each line must have balanced spans"

    def handle_starttag(self, tag, attrs):
        assert tag == "span", f"Unexpected HTML tag: {tag}"
        assert len(attrs) == 1 and attrs[0][0] == "class"
        assert attrs[0][1].startswith("syntax-")
        self.classes.append(attrs[0][1])
        self.depth += 1

    def handle_endtag(self, tag):
        assert tag == "span"
        self.depth -= 1
        assert self.depth >= 0

    def handle_data(self, data):
        self.text += data


class ScriptSourceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name) / "recipes"
        self.root.mkdir()
        self.scripts = self.root.parent / "diag_scripts"
        self.scripts.mkdir()

    def read(self, source, path="plot.py"):
        (self.scripts / path).write_bytes(source.encode("utf-8"))
        return read_source(self.root, path)

    def assert_highlighted_text(self, result):
        source = result["source"]
        expected = source.removesuffix("\n").split("\n") if source else []
        lines = [HighlightedLine(line) for line in result["highlighted_lines"]]
        self.assertEqual([line.text for line in lines], expected)
        self.assertEqual(result["line_count"], len(expected))
        return [cls for line in lines for cls in line.classes]

    def test_highlights_each_supported_language(self):
        for path, language, source in (
            ("plot.py", "Python", '# Comment\ndef plot():\n    return "Température", 42\n'),
            ("plot.R", "R", '# Comment\nplot <- function(x) {\n  if (TRUE) print("Température")\n  42\n}\n'),
            ("plot.ncl", "NCL", '; Comment\nbegin\n  x = 42\n  print("Température")\nend\n'),
        ):
            with self.subTest(path=path):
                result = self.read(source, path)
                self.assertEqual(result["language"], language)
                self.assertEqual(result["source"], source)
                classes = self.assert_highlighted_text(result)
                for prefix in ("syntax-k", "syntax-c", "syntax-s", "syntax-m"):
                    self.assertTrue(any(cls.startswith(prefix) for cls in classes), prefix)

    def test_preserves_whitespace_unicode_and_multiline_tokens(self):
        for source in ("", "\n", "\n\n", "\n\n# leading\n\n", "x = 42",
                       '\n"""First\n\nlast"""\n\treturn "é"\n\n',
                       '\ufeff# BOM\ntext = "a\u2028b\u2029c"\n',
                       '"unterminated\n# comment\n'):
            with self.subTest(source=source):
                result = self.read(source)
                self.assertEqual(result["source"], source)
                self.assert_highlighted_text(result)

    def test_normalizes_newlines_before_highlighting(self):
        result = self.read('\r\n# Comment\r\nx = 1\r\n\r\n')
        self.assertEqual(result["source"], '\n# Comment\nx = 1\n\n')
        self.assert_highlighted_text(result)

    def test_source_html_is_always_escaped(self):
        payload = '</span><script>alert(1)</script><img src=x onerror="alert(1)">&amp;'
        for path, source in (("plot.py", f"# {payload}\ntext = '''{payload}'''\n"),
                             ("plot.R", f"# {payload}\n"),
                             ("plot.ncl", f"; {payload}\n")):
            with self.subTest(path=path):
                result = self.read(source, path)
                self.assertEqual(result["source"], source)
                self.assert_highlighted_text(result)
                self.assertNotIn("<script", "".join(result["highlighted_lines"]))

    def test_api_returns_highlighting_and_preserves_error_statuses(self):
        self.read("print('example')\n")
        with patch.object(app.recipes, "available_recipe_root", return_value=self.root):
            self.assertTrue(app.script_source("plot.py")["highlighted_lines"])
            for path, status in (("missing.py", 404), ("../outside.py", 400), ("data.bin", 400)):
                with self.subTest(path=path), self.assertRaises(HTTPException) as raised:
                    app.script_source(path)
                self.assertEqual(raised.exception.status_code, status)

    def test_unsaved_code_highlighting_is_safe_without_writing_or_parsing(self):
        for language, source in [('Python', 'def incomplete(\n# <img src=x>\n'),
                                 ('R', '# Comment\nx <- 42\n'),
                                 ('NCL', '; Comment\nbegin\n x = 42\nend\n')]:
            result = app.highlight_script(app.ScriptHighlight(source=source, language=language))
            self.assertEqual([HighlightedLine(line).text for line in result['highlighted_lines']],
                             source.removesuffix('\n').split('\n'))
        self.assertEqual(list(self.scripts.iterdir()), [])
        self.assertEqual(app.highlight_script(app.ScriptHighlight(source='', language='Python')),
                         {'highlighted_lines': []})

    def test_highlighting_limits_language_and_size(self):
        for source, language in [('code', 'html'), ('x' * 512_001, 'Python')]:
            with self.assertRaises(ValidationError):
                app.ScriptHighlight(source=source, language=language)
        with self.assertRaises(HTTPException) as raised:
            app.highlight_script(app.ScriptHighlight(source='é' * 256_001, language='Python'))
        self.assertEqual(raised.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
