#!/usr/bin/env python3
"""Run PDF.js integration checks in a disposable copy of a built Basilisk.

Uses the unmodified PDFs in the upstream v6.5.438 source tree. Nothing is
installed in the user's browser or profile. Results and a screenshot are kept
in the printed temporary directory. Requires Python 3 and Xvfb on Linux.
"""
import argparse
import functools
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--binary", type=Path, required=True)
parser.add_argument("--upstream", type=Path, required=True, help="Extracted PDF.js v6.5.438 source")
parser.add_argument("--filter", default="", help="Run tests whose names match this JS regular expression")
parser.add_argument("--timeout", type=int, default=300)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
fixtures = args.upstream.resolve() / "test/pdfs"
sample = fixtures / "tracemonkey.pdf"
assert sample.is_file(), "Missing upstream test fixtures"
work = Path(tempfile.mkdtemp(prefix="basilisk-pdfjs-test-"))
print("Test artifacts:", work, flush=True)
runtime = work / "runtime"
profile = work / "profile"
profile.mkdir()
(work / "downloads").mkdir()
binary = args.binary.resolve()
runtime.mkdir()
subprocess.run(["cp", "-as", str(binary.parent) + "/.", str(runtime)], check=True)
for name in ("basilisk", "basilisk-bin"):
    target = runtime / name
    if target.exists():
        source = target.resolve()
        target.unlink()
        shutil.copy2(source, target)

ranges = []
class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path
        if path.startswith("/fixtures/"):
            self.path = path[len("/fixtures"):]
            return super().do_GET()
        if path not in ("/sample.pdf", "/range.pdf", "/slow.pdf"):
            return self.send_error(404)
        data = sample.read_bytes()
        start, end = 0, len(data) - 1
        requested = self.headers.get("Range")
        if requested:
            match = re.fullmatch(r"bytes=(\d+)-(\d*)", requested)
            if not match:
                return self.send_error(416)
            start = int(match[1])
            end = min(int(match[2]) if match[2] else end, end)
            if start > end:
                return self.send_error(416)
            ranges.append((start, end))
        self.send_response(206 if requested else 200)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if requested:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
        self.end_headers()
        try:
            for offset in range(start, end + 1, 16384):
                self.wfile.write(data[offset:min(offset + 16384, end + 1)])
                self.wfile.flush()
                if path in ("/slow.pdf", "/range.pdf") and not requested:
                    time.sleep(0.04)
        except (BrokenPipeError, ConnectionResetError):
            pass

server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(fixtures)))
threading.Thread(target=server.serve_forever, daemon=True).start()
config = {
    "base": f"http://127.0.0.1:{server.server_port}",
    "content": (root / "content").as_uri() + "/",
    "tests": (root / "tests").as_uri() + "/",
    "local": sample.as_uri(), "length": sample.stat().st_size,
    "screenshot": str(work / "viewer.png"), "filter": args.filter,
    "downloads": str(work / "downloads"),
}
(work / "config.js").write_text("var PDFJS_TEST_CONFIG = " + json.dumps(config) + ";\n")
(runtime / "defaults/pref/pdfjs-test.js").write_text('''pref("general.config.filename", "pdfjs-test.cfg");
pref("general.config.obscure_value", 0);
pref("general.config.sandbox_enabled", false);
''')
(runtime / "pdfjs-test.cfg").write_text('''// Isolated test configuration
Components.utils.import("resource://gre/modules/Services.jsm");
Services.obs.addObserver({ observe(window) {
  Services.scriptloader.loadSubScript(%s, window);
  Services.scriptloader.loadSubScript(%s, window);
}}, "browser-delayed-startup-finished", false);
''' % (json.dumps((work / "config.js").as_uri()), json.dumps((root / "tests/browser.js").as_uri())))
(profile / "user.js").write_text('''user_pref("browser.dom.window.dump.enabled", true);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("app.update.enabled", false);
user_pref("full-screen-api.allow-trusted-requests-only", false);
user_pref("full-screen-api.warning.timeout", 0);
user_pref("browser.download.folderList", 2);
user_pref("browser.download.useDownloadDir", true);
user_pref("browser.helperApps.neverAsk.saveToDisk", "application/pdf,application/octet-stream");
''')
with (profile / "user.js").open("a") as prefs:
    prefs.write('user_pref("browser.download.dir", ' + json.dumps(str(work / "downloads")) + ');\n')
command = [str(runtime / "basilisk"), "-no-remote", "-profile", str(profile), "about:blank"]
if not os.environ.get("DISPLAY"):
    command = ["xvfb-run", "-a", "-s", "-screen 0 1280x900x24"] + command
try:
    with (work / "browser.log").open("w") as log:
        completed = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            completed.wait(timeout=args.timeout)
        except subprocess.TimeoutExpired:
            os.killpg(completed.pid, signal.SIGTERM)
            completed.wait(timeout=10)
            raise SystemExit("Browser test timed out; see " + str(work / "browser.log"))
    output = (work / "browser.log").read_text(errors="replace")
    results = [json.loads(line.split(" ", 1)[1]) for line in output.splitlines() if line.startswith("PDFJS_TEST_RESULT ")]
    script_errors = re.findall(r"JavaScript error: resource://(?:pdf.js|pdfjs-tests)/[^\n]+", output)
    results.append({"name": "no uncaught viewer errors", "pass": not script_errors, "error": "\n".join(script_errors)})
    if not args.filter:
        results.append({"name": "HTTP range requests issued", "pass": bool(ranges)})
    for result in results:
        print(("PASS " if result["pass"] else "FAIL ") + result["name"])
        if not result["pass"]:
            print(result.get("error", ""))
    passed = sum(result["pass"] for result in results)
    print(f"{passed}/{len(results)} checks passed; browser exit {completed.returncode}")
    raise SystemExit(0 if results and passed == len(results) and "PDFJS_TEST_DONE" in output and completed.returncode == 0 else 1)
finally:
    server.shutdown()
