"""Local server for DalykuPicker.

- Serves the app at http://localhost:8765/
- Accepts POST /api/save/<name> (JSON body) and writes data/<name>.json.
  scraper.js (run in a browser tab on tvarkarasciai.vu.lt) uses this to hand
  timetable data back, since that site blocks non-browser clients.
"""
import json
import sys
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
PORT = 8765
ALLOWED_ORIGINS = {"https://tvarkarasciai.vu.lt", f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}"}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=HERE, **kw)

    def cors(self):
        origin = self.headers.get("Origin")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def end_headers(self):
        self.cors()
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        m = re.fullmatch(r"/api/program/(autumn|spring)/(\d+)", self.path)
        if not m:
            return super().do_GET()
        sem, pid = m.group(1), int(m.group(2))
        cache = os.path.join(DATA, f"prog_{sem}_{pid}.json")
        try:
            if not os.path.exists(cache):
                import scrape_ind
                with open(os.path.join(DATA, f"ind_{sem}.json"), encoding="utf8") as f:
                    ind = json.load(f)
                ids, unmatched = scrape_ind.program_subject_ids(ind["srautas"], pid, ind["subjects"])
                with open(cache, "w", encoding="utf8") as f:
                    json.dump({"program": pid, "ids": ids, "unmatched": unmatched}, f)
            with open(cache, "rb") as f:
                body = f.read()
        except Exception as e:  # network trouble etc.
            self.send_error(502, str(e))
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        m = re.fullmatch(r"/api/save/([a-z0-9_\-]+)", self.path)
        if not m or self.headers.get("Origin") not in ALLOWED_ORIGINS:
            self.send_error(403)
            return
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try:
            obj = json.loads(body)
        except ValueError:
            self.send_error(400, "bad json")
            return
        os.makedirs(DATA, exist_ok=True)
        with open(os.path.join(DATA, m.group(1) + ".json"), "w", encoding="utf8") as f:
            json.dump(obj, f, ensure_ascii=False)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, fmt, *args):
        if self.command == "POST":
            super().log_message(fmt, *args)


if __name__ == "__main__":
    if not os.path.exists(os.path.join(DATA, "ind_spring.json")) or "--refresh" in sys.argv:
        print("Fetching individual studies list from vu.lt/ind ...")
        import scrape_ind
        scrape_ind.main()
    ThreadingHTTPServer.allow_reuse_address = False  # on Windows this would let two servers share the port
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        print(f"Port {PORT} is busy - DalykuPicker is probably already running: http://localhost:{PORT}/")
        sys.exit(1)
    print(f"DalykuPicker: http://localhost:{PORT}/")
    httpd.serve_forever()
