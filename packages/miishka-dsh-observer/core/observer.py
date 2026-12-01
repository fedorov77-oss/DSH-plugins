#!/usr/bin/env python
"""Observer core: deterministic checks over the project workspace.

Runs without DSH, without a model and without UI:

    observer.py --check            # run checks, print a summary
    observer.py --check --json     # machine-readable findings
    observer.py --report           # write md + json into library/personal_reports

Sources of truth:
    D:\\Tools\\Observer\\projects.yaml   project registry (paths, status and spec files)
    <project>/STATUS.yaml                project status, written by humans and sessions
    library/personal_reports/observer_YYYY-MM-DD.md  human report (source of findings)

Rules are code. Severity is decided here, never by a model.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

HOME = Path(os.environ.get("USERPROFILE") or Path.home())
REGISTRY = Path(os.environ.get("OBSERVER_REGISTRY") or r"D:\Tools\Observer\projects.yaml")
REPORTS = Path(os.environ.get("OBSERVER_REPORTS") or r"D:\Projects\miishka-redesign\library\personal_reports")
STALE_COMMIT_DAYS = 3
MAX_SCAN_FILES_PER_PROJECT = 400
SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "dist", "build", "__pycache__", ".next", ".cache",
             "tmp", "rt_shot", "_backup", "output", "data", "shots", "pulse_schema.jpg", ".edge-profile",
             "personal_reports", "node_modules"}
TEXT_EXT = {".md", ".txt", ".yaml", ".yml", ".json", ".py", ".ts", ".tsx", ".js", ".ps1"}


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def run_git(directory: Path, *args: str) -> str:
    try:
        result = subprocess.run(["git", "-C", str(directory), *args], capture_output=True, text=True, timeout=20)
        return result.stdout.strip() if result.returncode == 0 else ""
    except Exception:
        return ""


def load_registry() -> list[dict]:
    try:
        import yaml

        data = yaml.safe_load(REGISTRY.read_text(encoding="utf-8")) or {}
        return data.get("projects") or []
    except FileNotFoundError:
        return []
    except Exception as exc:
        print(f"registry error: {exc}", file=sys.stderr)
        return []


def load_status(path: Path) -> tuple[dict | None, list[str]]:
    try:
        import yaml

        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        return (data if isinstance(data, dict) else None), []
    except FileNotFoundError:
        return None, ["STATUS.yaml отсутствует"]
    except Exception as exc:
        return None, [f"STATUS.yaml не читается: {exc}"]


def validate_status(status: dict) -> list[str]:
    problems = []
    required = ["project", "product", "spec", "owner", "ready", "left", "updated"]
    for field in required:
        if field not in status:
            problems.append(f"нет поля {field}")
    if status.get("product") not in {"green", "yellow", "grey", "paused"}:
        problems.append("product должен быть green/yellow/grey/paused")
    if status.get("spec") not in {"ready", "partial", "none", "not_needed"}:
        problems.append("spec должен быть ready/partial/none/not_needed")
    if status.get("product") == "paused" and not status.get("left"):
        problems.append("product=paused требует непустого left")
    updated = status.get("updated")
    if updated:
        try:
            stamp = updated if isinstance(updated, datetime) else datetime.fromisoformat(str(updated))
            if stamp.tzinfo is None:
                stamp = stamp.astimezone()
            if stamp.timestamp() > time.time() + 60:
                problems.append("updated в будущем")
        except Exception:
            problems.append("updated не дата-время")
    if status.get("spec") == "ready":
        spec_file = status.get("spec_file")
        if not spec_file:
            problems.append("spec=ready без spec_file")
    return problems


def finding(rule: str, kind: str, severity: str, title: str, detail: str, source: str, action: str, project: str) -> dict:
    return {
        "rule": rule,
        "kind": kind,
        "severity": severity,
        "title": title,
        "detail": detail,
        "source": source,
        "action": action,
        "project": project,
    }


def iter_text_files(directory: Path, limit: int = 400):
    count = 0
    for root, dirs, files in os.walk(directory):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        for name in files:
            path = Path(root) / name
            if path.suffix.lower() not in TEXT_EXT or name.startswith("observer_"):
                continue
            try:
                if path.stat().st_size > 1_000_000:
                    continue
            except OSError:
                continue
            count += 1
            if count > limit:
                return
            yield path


def check_project(entry: dict) -> tuple[list[dict], dict]:
    project = entry.get("project") or entry.get("name") or "?"
    raw_dir = (entry.get("dir") or "").strip()
    if not raw_dir:
        return [finding("Д8", "Д", "medium", "Каталог проекта не указан",
                        "В реестре пустой dir", "projects.yaml:1",
                        "Указать путь к проекту", project)], {"project": project, "dir": "", "exists": False}
    directory = Path(raw_dir)
    findings: list[dict] = []
    info = {"project": project, "dir": str(directory), "exists": directory.exists()}

    if not directory.exists():
        findings.append(finding("Д8", "Д", "critical", "Каталог проекта не найден",
                                f"В реестре указан путь {directory}", "projects.yaml:1",
                                "Исправить путь в реестре", project))
        return findings, info

    status_path = Path(entry.get("status_file") or (directory / "STATUS.yaml"))
    status, status_errors = load_status(status_path)
    info["status"] = status or {}
    info["statusProblems"] = status_errors
    for problem in status_errors:
        findings.append(finding("Д2", "Д", "medium", "Статус проекта не читается", problem,
                                f"{status_path}:1", "Создать или исправить STATUS.yaml", project))
    if status:
        for problem in validate_status(status):
            findings.append(finding("Д3", "Д", "medium", "STATUS.yaml нарушает схему", problem,
                                    f"{status_path}:1", "Исправить поле в STATUS.yaml", project))

    last_commit = run_git(directory, "log", "-1", "--format=%cI")
    info["lastCommit"] = last_commit or None
    if last_commit and status and status.get("updated"):
        try:
            committed = datetime.fromisoformat(last_commit)
            updated = status["updated"]
            updated_dt = updated if isinstance(updated, datetime) else datetime.fromisoformat(str(updated))
            if updated_dt.tzinfo is None:
                updated_dt = updated_dt.astimezone()
            if committed.timestamp() > updated_dt.timestamp() + 86400:
                findings.append(finding("Д4", "Д", "medium", "Статус противоречит активности",
                                        f"STATUS.yaml обновлён {updated_dt.date()}, коммит {committed.date()}",
                                        f"{status_path}:1", "Обновить статус или объяснить изменения", project))
        except Exception:
            pass

    dirty = run_git(directory, "status", "--porcelain")
    if dirty:
        lines = [line for line in dirty.splitlines() if line.strip()]
        oldest = None
        for line in lines[:200]:
            name = line[3:].strip().strip('"')
            candidate = directory / name
            try:
                stamp = candidate.stat().st_mtime
                oldest = stamp if oldest is None else min(oldest, stamp)
            except OSError:
                continue
        if oldest and (time.time() - oldest) > STALE_COMMIT_DAYS * 86400:
            findings.append(finding("Д5", "Д", "critical", "Незакоммиченные изменения старше 3 суток",
                                    f"{len(lines)} файлов ждут коммита", f"{directory} · git status",
                                    "Закоммитить или осознанно отложить", project))

    spec_file = entry.get("spec_file") or (status or {}).get("spec_file")
    if (status or {}).get("spec") == "ready" and spec_file:
        spec_path = Path(spec_file) if Path(spec_file).is_absolute() else directory / spec_file
        if not spec_path.exists():
            findings.append(finding("Д6", "Д", "critical", "Спека помечена готовой, но файла нет",
                                    f"spec=ready, spec_file={spec_file}", f"{status_path}:1",
                                    "Найти спеку или вернуть spec=partial", project))

    seen_headings: dict[str, list[str]] = {}
    total_files = 0
    for _root, _dirs, _files in os.walk(directory):
        _dirs[:] = [d for d in _dirs if d not in SKIP_DIRS and not d.startswith(".")]
        total_files += sum(1 for name in _files if Path(name).suffix.lower() in TEXT_EXT and not name.startswith("observer_"))
    scanned = 0
    for path in iter_text_files(directory):
        scanned += 1
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        lines = text.splitlines()
        for number, line in enumerate(lines, start=1):
            if line.startswith("#"):
                key = line.strip()
                seen_headings.setdefault(str(path), {}).setdefault(key, []).append(number)
            if path.suffix.lower() not in {".md", ".html", ".htm"}:
                continue
            for match in re.finditer(r"\[[^\]]+\]\(([^)]+)\)", line):
                target = match.group(1).split(" ")[0]
                if target.startswith(("http://", "https://", "#", "mailto:")):
                    continue
                candidates = [(path.parent / target).resolve(), (directory / target).resolve(), (REGISTRY.parent / target).resolve()]
                if not any(candidate.exists() for candidate in candidates):
                    findings.append(finding("Д7", "Д", "medium", "Ссылка на несуществующий путь",
                                            target, f"{path}:{number}", "Исправить путь или удалить ссылку", project))
            if re.search(r"\(1\)\.|копия|copy\b", path.name, re.IGNORECASE) and "архив" not in str(path.parent).lower():
                findings.append(finding("Д9", "Д", "small", "Копия файла вне архива",
                                        path.name, str(path), "Перенести в архив версий", project))
                break
            if re.match(r"^\s*[-*]\s*(\[ \])?\s*уточнить", line, re.IGNORECASE) and "@" not in line and not re.search(r"\d{2}\.\d{2}", line):
                findings.append(finding("Э1", "Э", "small", "Открытый вопрос без владельца и даты",
                                        line.strip()[:120], f"{path}:{number}", "Назначить владельца или закрыть", project))
        if scanned >= MAX_SCAN_FILES_PER_PROJECT:
            break

    for file_path, headings in seen_headings.items():
        for heading, numbers in headings.items():
            if len(numbers) > 1:
                findings.append(finding("Д8", "Д", "small", "Дубль заголовка внутри файла",
                                        f"{heading} встречается {len(numbers)} раз",
                                        f"{file_path}:{numbers[0]}",
                                        "Переименовать или объединить разделы", project))

    status_docs = [doc for doc in directory.glob("STATUS*.md") if doc.is_file()]
    if status and status_docs:
        doc = status_docs[0]
        try:
            doc_text = doc.read_text(encoding="utf-8", errors="replace").lower()
            product = str(status.get("product") or "")
            conflict = (
                (product == "paused" and ("актив" in doc_text or "в работе" in doc_text))
                or (product == "green" and ("припаркован" in doc_text or "не начат" in doc_text))
                or (product == "yellow" and "припаркован" in doc_text)
            )
            if conflict:
                findings.append(finding("Э2", "Э", "medium", "Два статус-файла описывают проект по-разному",
                                        f"STATUS.yaml: {product}; {doc.name}: другое состояние",
                                        f"{status_path}:1 · {doc}:1", "Свести к одной формулировке", project))
        except OSError:
            pass

    glossary_raw = entry.get("glossary")
    glossary = Path(glossary_raw) if glossary_raw else None
    if glossary and glossary.is_file():
        glossary_text = glossary.read_text(encoding="utf-8", errors="replace")
        if project not in glossary_text:
            findings.append(finding("Д10", "Д", "small", "Имя проекта вне глоссария",
                                    project, f"{glossary}:1", "Добавить термин в глоссарий", project))

    unique = {}
    for item in findings:
        if not item.get("source") or not item.get("action"):
            continue
        unique.setdefault((item["rule"], item["kind"], item["title"], item["source"]), item)
    findings = list(unique.values())
    info["scannedFiles"] = scanned
    info["totalFiles"] = total_files
    info["limitHit"] = total_files > MAX_SCAN_FILES_PER_PROJECT
    return findings, info


def projects_view() -> dict:
    rows = []
    for entry in load_registry():
        project = entry.get("project") or "?"
        raw = (entry.get("dir") or "").strip()
        directory = Path(raw) if raw else None
        status_path = Path(entry.get("status_file") or ((directory / "STATUS.yaml") if directory else Path("")))
        status, problems = (load_status(status_path) if directory else (None, ["каталог не указан"]))
        last_commit = run_git(directory, "log", "-1", "--format=%cI") if directory and directory.exists() else ""
        rows.append({
            "project": project,
            "dir": raw,
            "owner": entry.get("owner") or (status or {}).get("owner") or "",
            "product": (status or {}).get("product") or "grey",
            "spec": (status or {}).get("spec") or "none",
            "ready": (status or {}).get("ready") or [],
            "left": (status or {}).get("left") or [],
            "next_step": (status or {}).get("next_step") or "",
            "updated": str((status or {}).get("updated") or ""),
            "lastCommit": last_commit or None,
            "statusFile": str(status_path) if directory else "",
            "problems": problems,
        })
    return {"at": now_iso(), "projects": rows}


def collect() -> dict:
    started = time.monotonic()
    registry = load_registry()
    projects: list[dict] = []
    findings: list[dict] = []
    for entry in registry:
        project_findings, info = check_project(entry)
        projects.append({**info, "findings": len(project_findings)})
        findings.extend(project_findings)
    order = {"critical": 0, "medium": 1, "small": 2}
    findings.sort(key=lambda item: (order.get(item["severity"], 3), item["project"], item["title"]))
    scanned_total = sum(item.get("scannedFiles", 0) for item in projects)
    files_total = sum(item.get("totalFiles", 0) for item in projects)
    counts = {
        "total": len(findings),
        "deterministic": sum(1 for f in findings if f["kind"] == "Д"),
        "expert": sum(1 for f in findings if f["kind"] == "Э"),
        "critical": sum(1 for f in findings if f["severity"] == "critical"),
        "medium": sum(1 for f in findings if f["severity"] == "medium"),
        "small": sum(1 for f in findings if f["severity"] == "small"),
    }
    return {
        "at": now_iso(),
        "seconds": round(time.monotonic() - started, 2),
        "tokens": 0,
        "projects": projects,
        "findings": findings,
        "counts": counts,
        "rules": len(RULES),
        "scannedFiles": scanned_total,
        "totalFiles": files_total,
        "coverage": round(100 * scanned_total / files_total) if files_total else 100,
    }


RULES = [
    "каталог проекта существует",
    "STATUS.yaml читается",
    "STATUS.yaml соответствует схеме",
    "статус не противоречит коммитам",
    "нет незакоммиченных изменений старше 3 суток",
    "спека при spec=ready существует",
    "ссылки в документах ведут на существующие пути",
    "нет копий файлов вне архива",
    "нет дублей заголовков",
    "имя проекта есть в глоссарии",
    "открытые вопросы имеют владельца и дату",
]


def to_markdown(data: dict) -> str:
    lines = [
        f"# Наблюдатель · {data['at'][:10]}",
        "",
        f"Прогон: {data['at']} · проверок {data['rules']} · файлов {sum(p.get('findings', 0) for p in data['projects'])} · "
        f"проектов {len(data['projects'])} · {data['seconds']} с · токенов {data['tokens']}",
        "",
        f"Находок: {data['counts']['total']} · детерминированных {data['counts']['deterministic']} · "
        f"на проверку человеком {data['counts']['expert']} · критичных {data['counts']['critical']} · "
        f"средних {data['counts']['medium']} · мелких {data['counts']['small']}",
        "",
        "| Тип | Находка | Источник | Что сделать |",
        "|---|---|---|---|",
    ]
    for item in data["findings"]:
        lines.append(f"| {item['kind']} | **{item['title']}** — {item['detail']} | `{item['source']}` | {item['action']} |")
    if not data["findings"]:
        lines.append("| — | находок нет | — | — |")
    lines += ["", "## Проекты", "", "| Проект | Статус | Последний коммит | Находок |", "|---|---|---|---|"]
    for project in data["projects"]:
        status = project.get("status") or {}
        lines.append(f"| {project['project']} | {status.get('product', '—')} / {status.get('spec', '—')} | "
                     f"{project.get('lastCommit') or '—'} | {project.get('findings', 0)} |")
    lines += ["", "## Метрики", "", f"- покрытие проверок: {data['coverage']}%",
              f"- длительность: {data['seconds']} с", "- точность: нет данных", "- шум: нет данных"]
    return "\n".join(lines) + "\n"


def write_report(data: dict) -> tuple[Path, Path]:
    REPORTS.mkdir(parents=True, exist_ok=True)
    stamp = data["at"][:10]
    md = REPORTS / f"observer_{stamp}.md"
    js = REPORTS / f"observer_{stamp}.json"
    md.write_text(to_markdown(data), encoding="utf-8")
    js.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return md, js


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--projects", action="store_true")
    parser.add_argument("--report", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    if args.projects:
        print(json.dumps(projects_view(), ensure_ascii=False))
        return 0
    data = collect()
    if args.report:
        md, js = write_report(data)
        data["reportMd"] = str(md)
        data["reportJson"] = str(js)
    if args.json:
        print(json.dumps(data, ensure_ascii=False))
    else:
        print(f"находок {data['counts']['total']} · проектов {len(data['projects'])} · {data['seconds']} с")
        for item in data["findings"][:10]:
            print(f"  [{item['kind']}] {item['severity']:8} {item['title']} — {item['source']}")
        if data.get("reportMd"):
            print("отчёт:", data["reportMd"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
