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


TODAY_CACHE = {"at": 0, "value": None}


def git_today(directory: Path) -> dict:
    import subprocess
    since = observer.datetime.now().astimezone().strftime("%Y-%m-%d 00:00")
    def run(args):
        try:
            out = subprocess.run(["git", "-C", str(directory), *args], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20)
            return out.stdout if out.returncode == 0 else ""
        except Exception:
            return ""
    log = run(["log", f"--since={since}", "--format=@@%an", "--name-only"])
    commits = 0
    authors: dict[str, int] = {}
    files: set[str] = set()
    for line in log.splitlines():
        if line.startswith("@@"):
            commits += 1
            authors[line[2:].strip()] = authors.get(line[2:].strip(), 0) + 1
        elif line.strip():
            files.add(line.strip())
    added = run(["log", f"--since={since}", "--diff-filter=A", "--name-only", "--format="])
    new_files = len({line.strip() for line in added.splitlines() if line.strip()})
    return {"commits": commits, "authors": authors, "files": len(files), "newFiles": new_files}


def today_stats() -> dict:
    now = observer.time.time()
    if TODAY_CACHE["value"] and now - TODAY_CACHE["at"] < 60:
        return TODAY_CACHE["value"]
    registry = observer.load_registry()
    totals = {"commits": 0, "files": 0, "newFiles": 0}
    mine = 0
    for entry in registry:
        raw = (entry.get("dir") or "").strip()
        if not raw or not (Path(raw) / ".git").exists():
            continue
        data = git_today(Path(raw))
        totals["commits"] += data["commits"]
        totals["files"] += data["files"]
        totals["newFiles"] += data["newFiles"]
        for author, count in data["authors"].items():
            lowered = author.lower()
            if "михаил" in lowered or "michail" in lowered or "fedorov" in lowered:
                mine += count
    reports = sorted(observer.REPORTS.glob("observer_*.json"))
    findings = None
    noise = None
    if reports:
        try:
            data = json.loads(reports[-1].read_text(encoding="utf-8"))
            findings = data.get("counts", {}).get("total")
            noise = sum((data.get("noise") or {}).values())
        except Exception:
            pass
    rows = observer.projects_view()["projects"]
    ok = sum(1 for row in rows if row.get("product") == "green")
    value = {
        "at": observer.now_iso(),
        "commits": totals["commits"],
        "mine": mine,
        "others": totals["commits"] - mine,
        "files": totals["files"],
        "newFiles": totals["newFiles"],
        "findings": findings,
        "noise": noise,
        "projectsOk": ok,
        "projectsTotal": len(rows),
    }
    TODAY_CACHE["at"] = now
    TODAY_CACHE["value"] = value
    return value


USAGE_CACHE = {"at": 0, "value": None}


def usage_counters() -> dict:
    now = observer.time.time()
    if USAGE_CACHE["value"] and now - USAGE_CACHE["at"] < 60:
        return USAGE_CACHE["value"]
    checko = {"used": None, "limit": 100, "balance": None, "source": None}
    product = Path(r"D:\Projects\BDdeepseek\data\checko_last_meta.json")
    scout = Path(r"D:\Temp\checko_cache.json")
    try:
        if product.exists():
            data = json.loads(product.read_text(encoding="utf-8"))
            meta = data.get("meta") or data
            checko.update({"used": meta.get("today_request_count"), "balance": meta.get("balance"),
                           "source": "конвейер"})
        elif scout.exists():
            data = json.loads(scout.read_text(encoding="utf-8"))
            last = None
            for value in data.values():
                meta = value.get("meta") or {}
                if meta.get("today_request_count") is not None:
                    last = meta
            if last:
                checko.update({"used": last.get("today_request_count"), "balance": last.get("balance"),
                               "source": "данные разведки"})
    except Exception:
        pass

    dadata = {"used": None, "limit": 10000, "date": None}
    counter = Path(r"D:\Досье МИИШКА\04_DEV\data\dadata_usage.json")
    try:
        if counter.exists():
            data = json.loads(counter.read_text(encoding="utf-8"))
            today = observer.datetime.now().astimezone().date().isoformat()
            if data.get("date") == today:
                dadata.update({"used": data.get("count"), "date": data.get("date")})
    except Exception:
        pass

    value = {"at": observer.now_iso(), "checko": checko, "dadata": dadata}
    USAGE_CACHE["at"] = now
    USAGE_CACHE["value"] = value
    return value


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
            if url.path == "/usage-counters":
                self._json(200, {"ok": True, **usage_counters()})
                return
            if url.path == "/today":
                self._json(200, {"ok": True, **today_stats()})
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
