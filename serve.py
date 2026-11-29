"""Static server for the siege page. Standard library only.

    python serve.py        then open http://127.0.0.1:8770/siege/?round=fixture

It serves three folders of this repo and nothing else:

    /siege/...        the page and its modules
    /scenarios/...    scenario files
    /recordings/...   recorded rounds

Everything else is a 404: the repo root, .env, the recorder, the docs. A path
is taken apart into its segments after decoding, and every segment has to be a
plain name (letters, digits, ".", "_", "-", not starting with a dot), so "..",
dot files, backslashes and empty segments are refused and no way of writing
the path climbs out. Links are resolved and must still end up inside the
folder they were asked from. Folders are not listed. The server listens on
127.0.0.1 only and answers only requests addressed to this machine.

`python -m recorder live` (recorder/live.py) serves the same folders with this
same handler: it subclasses `SiegeHandler`, adds `/live/...` and binds it with
`make_server(..., handler=...)`.
"""

from __future__ import annotations

import re
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

HOST = "127.0.0.1"
PORT = 8770
ROOT = Path(__file__).resolve().parent
SERVED = ("siege", "scenarios", "recordings")
LOCAL_NAMES = ("127.0.0.1", "localhost")
# One path segment: a plain file or folder name that does not start with a dot.
# siege/src/load.js builds its URLs by the same rule.
SAFE_SEGMENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    # JSONL as plain text, so a browser shows it instead of downloading it.
    ".jsonl": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}


def split_request_path(target: str) -> tuple[list[str], bool] | None:
    """The path's segments and whether it ended in a slash, or None if refused."""
    raw = target.split("?", 1)[0].split("#", 1)[0]
    try:
        path = unquote(raw, errors="strict")
    except UnicodeDecodeError:
        return None
    if not path.startswith("/"):
        return None
    segments = path[1:].split("/")
    is_folder = segments[-1] == ""
    if is_folder:
        segments.pop()
    if not all(SAFE_SEGMENT.fullmatch(segment) for segment in segments):
        return None
    return segments, is_folder


def find_file(root: Path, target: str) -> Path | None:
    """The file a request path stands for, or None when it is not to be served."""
    parts = split_request_path(target)
    if parts is None:
        return None
    segments, is_folder = parts
    if not segments or segments[0] not in SERVED:
        return None
    if is_folder:
        segments = [*segments, "index.html"]

    try:
        folder = (root / segments[0]).resolve(strict=True)
        found = root.joinpath(*segments).resolve(strict=True)
    except (OSError, RuntimeError, ValueError):
        return None
    # A link may not lead out of the folder, nor to a dot file inside it.
    if not found.is_relative_to(folder) or not found.is_file():
        return None
    if any(part.startswith(".") for part in found.relative_to(folder).parts):
        return None
    return found


def is_folder_without_slash(root: Path, target: str) -> bool:
    parts = split_request_path(target)
    if parts is None or parts[1] or not parts[0] or parts[0][0] not in SERVED:
        return False
    return find_file(root, "/" + "/".join(parts[0]) + "/") is not None


class SiegeHandler(BaseHTTPRequestHandler):
    server_version = "SiegeStatic/1"
    root: Path = ROOT

    def do_GET(self) -> None:
        self.answer(send_body=True)

    def do_HEAD(self) -> None:
        self.answer(send_body=False)

    def refuse_method(self) -> None:
        self.plain(HTTPStatus.METHOD_NOT_ALLOWED, "Only GET and HEAD.", {"Allow": "GET, HEAD"})

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = refuse_method

    def answer(self, send_body: bool) -> None:
        if not self.addressed_to_this_machine():
            self.plain(HTTPStatus.FORBIDDEN, "This server only answers on 127.0.0.1.", send_body=send_body)
            return

        query = "?" + self.path.split("?", 1)[1].split("#", 1)[0] if "?" in self.path else ""
        if self.path.split("?", 1)[0] == "/":
            self.redirect("/siege/" + query)
            return
        if is_folder_without_slash(self.root, self.path):
            self.redirect(self.path.split("?", 1)[0] + "/" + query)
            return

        found = find_file(self.root, self.path)
        if found is None:
            self.plain(HTTPStatus.NOT_FOUND, "Not found.", send_body=send_body)
            return
        try:
            body = found.read_bytes()
        except OSError:
            self.plain(HTTPStatus.NOT_FOUND, "Not found.", send_body=send_body)
            return
        content_type = CONTENT_TYPES.get(found.suffix.lower(), "application/octet-stream")
        self.reply(HTTPStatus.OK, content_type, body, send_body=send_body)

    def addressed_to_this_machine(self) -> bool:
        # A page on another site cannot reach these files by pointing a name
        # of its own at 127.0.0.1: the Host header gives it away.
        host = self.headers.get("Host", "")
        name = host.rsplit(":", 1)[0] if ":" in host else host
        return name in LOCAL_NAMES

    def redirect(self, location: str) -> None:
        self.send_response(HTTPStatus.FOUND)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def plain(self, status: HTTPStatus, text: str, headers: dict | None = None, send_body: bool = True) -> None:
        self.reply(status, "text/plain; charset=utf-8", (text + "\n").encode(), headers, send_body)

    def reply(
        self,
        status: HTTPStatus,
        content_type: str,
        body: bytes,
        headers: dict | None = None,
        send_body: bool = True,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        # A new recording must show up on reload.
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if send_body:
            self.wfile.write(body)


def make_server(
    root: Path | str = ROOT, port: int = PORT, handler: type[SiegeHandler] = SiegeHandler, **bound
) -> ThreadingHTTPServer:
    """A server for the three folders under root, on 127.0.0.1 only.

    `handler` is SiegeHandler or a subclass of it; `bound` sets further class attributes on it."""
    bound_handler = type(f"Bound{handler.__name__}", (handler,), {"root": Path(root).resolve(), **bound})
    server = ThreadingHTTPServer((HOST, port), bound_handler)
    server.daemon_threads = True
    return server


def main() -> int:
    try:
        server = make_server()
    except OSError as error:
        print(f"Could not listen on {HOST}:{PORT}: {error}. Is serve.py already running?", file=sys.stderr)
        return 1
    print(f"The Siege: http://{HOST}:{PORT}/siege/?round=fixture  (Ctrl-C stops it)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
