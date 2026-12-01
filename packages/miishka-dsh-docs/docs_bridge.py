#!/usr/bin/env python
"""Localhost bridge for the DSH documents plugin.

The desktop app cannot spawn python per request, so this service keeps the
worker loaded and answers /read, /meta, /convert, /ocr over HTTP.

    python docs_bridge.py --port 8096
"""
from __future__ import annotations

import argparse
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import worker  # noqa: E402


class Handler(BaseHTTPRequestHandler):
    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._json(200, {"ok": True})
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        try:
            length = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except Exception as exc:
            self._json(400, {"ok": False, "error": f"bad request: {exc}"})
            return
        target = str(payload.get("target") or "")
        try:
            path = worker.resolve(target)
            info = worker.check(path)
            if self.path == "/read":
                result = worker.read_document(path, info)
            elif self.path == "/meta":
                result = worker.meta_document(path, info)
            elif self.path == "/convert":
                result = worker.convert(path, info, str(payload.get("to") or ""))
            elif self.path == "/ocr":
                result = worker.ocr(path, info, str(payload.get("lang") or "rus+eng"))
            else:
                self._json(404, {"ok": False, "error": "not found"})
                return
            self._json(200 if result.get("ok") else 400, result)
        except Exception as exc:
            self._json(400, {"ok": False, "error": f"{type(exc).__name__}: {exc}"})

    def log_message(self, fmt: str, *args) -> None:
        print("%s - %s" % (self.address_string(), fmt % args))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8096)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"docs bridge http://{args.host}:{args.port}", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
