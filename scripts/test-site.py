"""Run the browser reviews against the actual built artifact on a free port."""
import http.server
import os
import subprocess
import sys
import threading
from functools import partial
from pathlib import Path


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".webmanifest": "application/manifest+json",
    }

    def log_message(self, *unused):
        pass


root = Path(__file__).resolve().parents[1]
handler = partial(Handler, directory=str(root / "_site"))
with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = dict(os.environ, TRUECAST_URL=f"http://127.0.0.1:{server.server_port}/")
    try:
        result = subprocess.run(["npm", "run", sys.argv[1]], cwd=root, env=env)
    finally:
        server.shutdown()
    sys.exit(result.returncode)
