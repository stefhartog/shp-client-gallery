"""Local dev server for the SHP client gallery. Standard library only.

    python dev/devserver.py            -> http://localhost:8080/gallery/<shareHash>
    python dev/devserver.py --website  -> http://localhost:8080/  (the website as it is on Cloudflare)

It does what Nginx Proxy Manager does in production:
  * /gallery/*      -> files from public/, falling back to index.html
  * everything else -> forwarded to the real FileBrowser (UPSTREAM), so the API is same-origin

With --website it stands in for deploy/website-worker.js instead: index.html marked as the website,
and /site.json from SITE_JSON.

Not deployed; only public/ goes to the server.
"""

import http.client
import mimetypes
import os
import re
import sys
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

UPSTREAM = os.environ.get("SHP_UPSTREAM", "https://files.stefhartog.com")
SITE_JSON = os.environ.get("SHP_SITE_JSON", "https://dl.stefhartog.com/website/site.json")
WEBSITE = "--website" in sys.argv
PORT = int(os.environ.get("PORT", "8080"))
PUBLIC = (Path(__file__).resolve().parent.parent / "public").resolve()
GALLERY_PREFIX = "/gallery/"

# Request headers not to pass on to FileBrowser: hop-by-hop ones, and the ones that name
# localhost (FileBrowser must see its own host). Everything else goes through, so FileBrowser's own
# pages (login sends the password in a header) work through the proxy too.
SKIP_REQUEST_HEADERS = {"host", "connection", "keep-alive", "transfer-encoding", "upgrade",
                        "origin", "referer", "content-length"}
# Response headers not to copy back (hop-by-hop, or set by us).
SKIP_RESPONSE_HEADERS = {"connection", "keep-alive", "transfer-encoding", "server", "date"}

mimetypes.add_type("text/javascript", ".js")  # Windows registry sometimes says text/plain


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        self.route()

    def do_HEAD(self):
        self.route()

    def do_POST(self):
        self.proxy()

    do_PUT = do_PATCH = do_DELETE = do_POST

    def route(self):
        path = urlsplit(self.path).path
        if WEBSITE:
            if path == "/site.json":
                # Cloudflare refuses Python's own client name.
                request = urllib.request.Request(SITE_JSON, headers={"User-Agent": "shp-devserver"})
                with urllib.request.urlopen(request) as res:
                    self.send_body(res.read(), "application/json; charset=utf-8")
            else:
                self.serve_static(path[1:])
        elif path == "/" or path == "/gallery":
            self.send_response(302)
            self.send_header("Location", GALLERY_PREFIX)
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif path.startswith(GALLERY_PREFIX):
            self.serve_static(path[len(GALLERY_PREFIX):])
        else:
            self.proxy()

    def serve_static(self, rel):
        file = (PUBLIC / unquote(rel)).resolve()
        # Unknown paths (share hashes, folders) get index.html, like the production fallback.
        if not file.is_relative_to(PUBLIC) or not file.is_file():
            file = PUBLIC / "index.html"
        body = file.read_bytes()
        if WEBSITE and file.name == "index.html":
            body = body.replace(b'<html lang="en">', b'<html lang="en" data-website>').replace(b'<base href="/gallery/">', b'<base href="/">')
        self.send_body(body, mimetypes.guess_type(file.name)[0] or "application/octet-stream")

    def send_body(self, body, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def proxy(self):
        up = urlsplit(UPSTREAM)
        conn_cls = http.client.HTTPSConnection if up.scheme == "https" else http.client.HTTPConnection
        conn = conn_cls(up.netloc, timeout=120)
        headers = {k: v for k, v in self.headers.items() if k.lower() not in SKIP_REQUEST_HEADERS}
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        try:
            conn.request(self.command, self.path, body=body, headers=headers)
            res = conn.getresponse()
        except OSError as e:
            self.send_error(502, f"Upstream error: {e}")
            return

        self.send_response(res.status, res.reason)
        for key, value in res.getheaders():
            lower = key.lower()
            if lower in SKIP_RESPONSE_HEADERS:
                continue
            if lower == "set-cookie":
                # The cookie is for files.stefhartog.com; make the browser keep it for localhost.
                value = re.sub(r";\s*(Domain=[^;]*|Secure)", "", value, flags=re.I)
            self.send_header(key, value)
        # 304 / 204 / HEAD responses have no body at all; sending one breaks the connection.
        no_body = self.command == "HEAD" or res.status in (204, 304) or 100 <= res.status < 200
        chunked = not no_body and res.getheader("Content-Length") is None
        if chunked:
            self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()

        if no_body:
            conn.close()
            return
        try:
            while chunk := res.read(64 * 1024):
                if chunked:
                    self.wfile.write(f"{len(chunk):X}\r\n".encode() + chunk + b"\r\n")
                else:
                    self.wfile.write(chunk)
            if chunked:
                self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass  # browser cancelled (e.g. a preview scrolled away)
        finally:
            conn.close()

    def log_message(self, fmt, *args):
        sys.stderr.write(f"{self.command} {self.path[:120]} -> {args[1] if len(args) > 1 else ''}\n")


if __name__ == "__main__":
    if WEBSITE:
        print(f"Website: http://localhost:{PORT}/   (pages from {SITE_JSON})", flush=True)
    else:
        print(f"Gallery: http://localhost:{PORT}/gallery/<shareHash>   (API -> {UPSTREAM})", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
