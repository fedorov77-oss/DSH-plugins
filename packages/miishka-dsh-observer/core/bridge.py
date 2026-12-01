#!/usr/bin/env python
"""Localhost bridge for the DSH observer plugin.

The desktop app cannot spawn child processes reliably, so the plugin talks to
this long-lived service instead of starting observer.py per request.

    python bridge.py --port 8097
"""
from __future__ import annotations

import argparse
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import observer  # noqa: E402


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
        url = urlparse(self.path)
        query = parse_qs(url.query)
        try:
            if url.path == "/health":
                self._json(200, {"ok": True})
                return
            if url.path == "/projects":
                self._json(200, observer.projects_view())
                return
            if url.path == "/history":
                reports = sorted(observer.REPORTS.glob("observer_*.json"))
                dates = [path.stem.replace("observer_", "") for path in reports][-30:][::-1]
                self._json(200, {"ok": True, "dates": dates})
                return
            if url.path == "/report":
                date = (query.get("date") or [""])[0]
                if not date:
                    reports = sorted(observer.REPORTS.glob("observer_*.json"))
                    date = reports[-1].stem.replace("observer_", "") if reports else ""
                path = observer.REPORTS / f"observer_{date}.json"
                if not path.exists():
                    self._json(404, {"ok": False, "error": "отчёт не найден", "date": date})
                    return
                self._json(200, {"ok": True, "date": date, "report": json.loads(path.read_text(encoding="utf-8"))})
                return
            if url.path == "/status":
                project = (query.get("project") or [""])[0]
                for row in observer.projects_view()["projects"]:
                    if row["project"] == project and row["statusFile"]:
                        path = Path(row["statusFile"])
                        if path.exists():
                            self._json(200, {"ok": True, "path": str(path), "content": path.read_text(encoding="utf-8")})
                            return
                self._json(404, {"ok": False, "error": "STATUS.yaml не найден"})
                return
            if url.path == "/run":
                data = observer.collect()
                md, js = observer.write_report(data)
                try:
                    observer.write_packages_snapshot()
                except Exception:
                    pass
                self._json(200, {"ok": True, "report": data, "reportMd": str(md), "reportJson": str(js)})
                return
            self._json(404, {"ok": False, "error": "not found"})
        except Exception as exc:
            self._json(500, {"ok": False, "error": f"{type(exc).__name__}: {exc}"})

    def log_message(self, fmt: str, *args) -> None:
        print("%s - %s" % (self.address_string(), fmt % args))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8097)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"observer bridge http://{args.host}:{args.port}", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
