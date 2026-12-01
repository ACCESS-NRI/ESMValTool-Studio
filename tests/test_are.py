"""Exercise an actual password login, proxy, and Studio subprocess locally."""

import http.cookiejar
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin
from urllib.request import HTTPCookieProcessor, Request, build_opener


AVAILABLE = all(importlib.util.find_spec(name) for name in ("jupyter_server", "jupyter_server_proxy", "pypdfium2", "PIL"))
ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(AVAILABLE, "Install deploy/are/requirements.txt to test the ARE pilot")
class ARETests(unittest.TestCase):
    def test_authenticated_direct_launch(self):
        import pwd
        from jupyter_server.auth.security import passwd
        from esmval_gui.are import server_config

        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            base = f"http://127.0.0.1:{port}/node/test/{port}/"
            config = directory / "config.py"
            config.write_text(
                "c.NotebookApp.ip = '127.0.0.1'\n"
                f"c.NotebookApp.port = {port}\n"
                f"c.NotebookApp.base_url = '/node/test/{port}/'\n"
                f"c.NotebookApp.password = {passwd('pilot-test-password', algorithm='sha1')!r}\n"
                "c.NotebookApp.allow_origin = '*'\n"
                "c.NotebookApp.disable_check_xsrf = True\n", encoding="utf-8")
            recipes = directory / "library/esmvaltool/recipes"
            recipes.mkdir(parents=True)
            (recipes / "recipe_test.yml").write_text("documentation: {title: Pilot test}\ndiagnostics: {}\n")
            figures = directory / "docs/recipes/figures"
            figures.mkdir(parents=True)
            (figures / "test.png").write_bytes(b"pilot-test-image")
            state = directory / "state"
            state.mkdir()
            output = directory / "run/output/recipe/plots"
            output.mkdir(parents=True)
            (output / "result.png").write_bytes(b"pilot-result-image")
            pdf = (ROOT / "tests/fixtures/two-pages.pdf").read_bytes()
            (output / "result.pdf").write_bytes(pdf)
            (output / "provenance.yml").write_text("caption: A diagnostic result\n")
            record = {"id": "aabbccddeeff", "remote_dir": str(directory / "run"), "transport": "local"}
            (state / "aabbccddeeff.json").write_text(json.dumps(record))
            env = {**os.environ, "ESMVAL_GUI_STATE_DIR": str(directory / "state"),
                   "ESMVAL_GUI_RECIPE_MONITOR_USERS": pwd.getpwuid(os.geteuid()).pw_name,
                   "ESMVAL_GUI_RECIPE_ROOT": str(recipes), "ESMVAL_GUI_DOCS_ROOT": str(directory / "docs")}
            with (directory / "server.log").open("w+") as log:
                process = subprocess.Popen([sys.executable, "-m", "esmval_gui.are", "lab",
                                            "--config=" + str(config),
                                            "--FileContentsManager.root_dir=" + str(directory)],
                                           cwd=ROOT, env=env, stdout=log, stderr=log)
                try:
                    jar = http.cookiejar.CookieJar()
                    browser = build_opener(HTTPCookieProcessor(jar))
                    deadline = time.monotonic() + 30
                    while time.monotonic() < deadline:
                        try:
                            with browser.open(base + "login", timeout=1) as response:
                                self.assertEqual(response.status, 200)
                            break
                        except (URLError, TimeoutError):
                            if process.poll() is not None:
                                log.seek(0)
                                self.fail(log.read())
                            time.sleep(0.1)
                    else:
                        self.fail("Pilot server did not become ready")

                    with browser.open(base + "studio/api/health") as response:
                        self.assertIn("/login?", response.url)

                    # Mimic ARE's first password POST, before any XSRF cookie.
                    jar.clear()
                    with self.assertRaises(HTTPError) as error:
                        browser.open(Request(base + "login", data=urlencode({"password": "wrong"}).encode()))
                    self.assertEqual(error.exception.code, 401)
                    error.exception.close()
                    jar.clear()
                    login = Request(base + "login?next=" + urljoin("/", f"node/test/{port}/lab"),
                                    data=urlencode({"password": "pilot-test-password"}).encode(),
                                    headers={"Origin": "https://are.nci.org.au"})
                    with browser.open(login) as response:
                        self.assertEqual(response.url, base + "studio/")
                        html = response.read().decode()
                        self.assertIn('href="style.css', html)
                        self.assertIn('src="app.js', html)
                    for resource in ("style.css", "app.js", "report-gallery.js", "evaluations.js", "esmvaltool-logo.png", "api/health",
                                     "api/recipes", "api/preprocessors", "api/docs",
                                     "api/docs-figure/recipes/figures/test.png"):
                        with browser.open(base + "studio/" + resource) as response:
                            self.assertEqual(response.status, 200, resource)
                            if resource == "api/health":
                                health = json.load(response)
                                self.assertTrue(health["library_available"])
                                self.assertEqual(health["execution_mode"], "local")
                                self.assertTrue(health["are_session"])
                                self.assertTrue(health["run_access"]["allowed"])
                                self.assertEqual(health["run_access"]["user"], pwd.getpwuid(os.geteuid()).pw_name)
                            if resource == "api/docs":
                                self.assertIn(f"/node/test/{port}/studio/api/openapi.json", response.read().decode())

                    payload = json.dumps({"yaml": "documentation: {title: Pilot}\ndiagnostics: {}\n"}).encode()
                    with self.assertRaises(HTTPError) as error:
                        browser.open(Request(base + "studio/api/parse", data=payload,
                                             headers={"Content-Type": "application/json"}))
                    self.assertEqual(error.exception.code, 403)
                    error.exception.close()
                    xsrf = next(cookie.value for cookie in jar if cookie.name == "_xsrf")
                    headers = {"Content-Type": "application/json", "X-XSRFToken": xsrf,
                               "X-ESMVal-Token": "untrusted-client-value",
                               "Origin": "https://are.nci.org.au"}
                    with browser.open(Request(base + "studio/api/parse", data=payload, headers=headers)) as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(response.headers["Cache-Control"], "no-store")
                    with browser.open(base + "studio/api/jobs/aabbccddeeff/outputs") as response:
                        listing = json.load(response)
                        self.assertEqual(len(listing["files"]), 3)
                    for name, expected in (("result.png", b"pilot-result-image"), ("result.pdf", pdf)):
                        url = base + "studio/api/jobs/aabbccddeeff/output?" + urlencode({"path": "recipe/plots/" + name})
                        with browser.open(url) as response:
                            data = response.read()
                            if name.endswith(".pdf"):
                                self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
                                self.assertEqual(response.headers["X-Studio-Pages"], "2")
                            else:
                                self.assertEqual(data, expected)
                            self.assertEqual(response.headers["Cache-Control"], "no-store")
                        with browser.open(url + "&download=true") as response:
                            self.assertIn("attachment", response.headers["Content-Disposition"])
                            self.assertEqual(response.read(), expected)
                    with self.assertRaises(HTTPError) as error:
                        browser.open(base + "studio/api/jobs/aabbccddeeff/output?" + urlencode({"path": "../../config.py"}))
                    self.assertEqual(error.exception.code, 400)
                    error.exception.close()
                    # Unrelated Jupyter APIs still enforce XSRF protection.
                    with self.assertRaises(HTTPError) as error:
                        browser.open(Request(base + "api/contents/test", data=b'{}', method="PUT",
                                             headers={"Content-Type": "application/json"}))
                    self.assertEqual(error.exception.code, 403)
                    error.exception.close()
                finally:
                    process.terminate()
                    try:
                        process.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)

            config.write_text("c.NotebookApp.port = 12345\n")
            with self.assertRaisesRegex(ValueError, "hashed session password"):
                server_config(config)


if __name__ == "__main__":
    unittest.main()
