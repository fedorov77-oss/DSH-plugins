#!/usr/bin/env python
"""Observer core: deterministic checks over the project workspace.

Runs without DSH, without a model and without UI:

    observer.py --check            # run checks, print a summary
    observer.py --check --json     # machine-readable findings
    observer.py --check --report   # write md + json into library/personal_reports
    observer.py --projects         # project registry with status and last commit

Sources of truth:
    D:\\Tools\\Observer\\projects.yaml               project registry
    <project>/STATUS.yaml                          project status
    library/personal_reports/observer_YYYY-MM-DD.md human report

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
from datetime import datetime
from pathlib import Path

HOME = Path(os.environ.get("USERPROFILE") or Path.home())
REGISTRY = Path(os.environ.get("OBSERVER_REGISTRY") or r"D:\Tools\Observer\projects.yaml")
REPORTS = Path(os.environ.get("OBSERVER_REPORTS") or r"D:\Projects\miishka-redesign\library\personal_reports")
LIBRARY = Path(r"D:\Projects\miishka-redesign\library")
STALE_COMMIT_DAYS = 3
MAX_SCAN_FILES_PER_PROJECT = 400
SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "dist", "build", "__pycache__", ".next", ".cache",
             "tmp", "rt_shot", "_backup", "output", "data", "shots", ".edge-profile", "personal_reports"}
TEXT_EXT = {".md", ".txt", ".yaml", ".yml", ".json", ".py", ".ts", ".tsx", ".js", ".ps1"}
DOC_EXT = {".md", ".markdown"}
LINK_EXT = {".md", ".json", ".yaml", ".yml", ".py", ".txt", ".pdf", ".docx", ".png", ".jpg", ".jpeg",
            ".webp", ".html", ".xlsx", ".csv", ".ps1", ".ts", ".js"}
CANONICAL = {"PROJECT_MAP.md", "STATUS.yaml"}
PLACEHOLDERS = {"YYYY", "*", "...", "…"}

RULES = [
    {"id": "project_missing", "kind": "Д", "title": "каталог проекта существует", "enabled": True},
    {"id": "status_missing", "kind": "Д", "title": "STATUS.yaml читается", "enabled": True},
    {"id": "status_schema", "kind": "Д", "title": "STATUS.yaml соответствует схеме", "enabled": True},
    {"id": "status_conflict", "kind": "Д", "title": "статус не противоречит коммитам", "enabled": True},
    {"id": "uncommitted", "kind": "Д", "title": "нет незакоммиченных изменений старше 3 суток", "enabled": True},
    {"id": "spec_missing", "kind": "Д", "title": "спека при spec=ready существует", "enabled": True},
    {"id": "dead_link", "kind": "Д", "title": "ссылки ведут на существующие пути", "enabled": True},
    {"id": "dup_heading", "kind": "Д", "title": "нет дублей нумерованных заголовков", "enabled": True},
    {"id": "moved_copy", "kind": "Д", "title": "нет копий файлов вне архива", "enabled": True},
    {"id": "glossary", "kind": "Д", "title": "имя проекта есть в глоссарии", "enabled": True},
    {"id": "open_question", "kind": "Э", "title": "открытые вопросы имеют владельца и дату", "enabled": True},
    {"id": "dual_status", "kind": "Э", "title": "статус-файлы не противоречат друг другу", "enabled": True},
]
RULES_BY_ID = {rule["id"]: rule for rule in RULES}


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
    for field in ["project", "product", "spec", "owner", "ready", "left", "updated"]:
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
    if status.get("spec") == "ready" and not status.get("spec_file"):
        problems.append("spec=ready без spec_file")
    return problems


def finding(rule: str, severity: str, title: str, detail: str, source: str, action: str, project: str,
            target: str = "") -> dict:
    return {
        "rule": rule,
        "kind": RULES_BY_ID.get(rule, {}).get("kind", "Д"),
        "severity": severity,
        "title": title,
        "detail": detail,
        "source": source,
        "target": target or detail,
        "action": action,
        "project": project,
    }


def walk_files(directory: Path):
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
            yield path


def is_numbered(heading: str) -> bool:
    return bool(re.match(r"^\d+(\.\d+)*\.?\s", heading.strip()))


def normalize_heading(heading: str) -> str:
    return re.sub(r"\s+", " ", heading.strip().rstrip(".")).lower()


def link_candidate(text: str) -> bool:
    if not text or " " in text.strip() and not text.strip().startswith(("D:\\", "./", "../")):
        if "." not in text:
            return False
    if text in PLACEHOLDERS or text.startswith("<") or text.endswith(">"):
        return False
    if any(marker in text for marker in ("YYYY", "MM", "DD", "NN", "<", ">", "*", "?", "{{", "}}", "${", "__", "...")):
        return False
    if re.fullmatch(r"[\d\-]+", Path(text).stem) and Path(text).suffix.lower() not in LINK_EXT:
        return False
    if text.startswith(("http://", "https://", "#", "mailto:")):
        return False
    if any(char in text for char in " ={}();<>|"):
        return False
    if text.startswith("/") and Path(text).suffix.lower() not in LINK_EXT:
        return False
    return text.startswith(("D:\\", "./", "../", "library/", "04_build/"))


def repo_roots(doc: Path) -> list[Path]:
    roots = []
    for parent in [doc.parent, *doc.parent.parents]:
        if (parent / ".git").exists():
            roots.append(parent)
    return roots


def resolve_link(target: str, doc: Path, directory: Path, tree_index: dict[str, list[str]]) -> tuple[str, str]:
    candidates = []
    if target.startswith("D:\\"):
        candidates.append(Path(target))
    else:
        candidates += [(doc.parent / target), (LIBRARY / target), (directory / target)]
        candidates += [root / target for root in repo_roots(doc)]
        candidates += [Path("D:\\Projects") / target, Path("D:\\") / target]
    for candidate in candidates:
        try:
            if candidate.resolve().exists():
                return "OK", str(candidate.resolve())
        except OSError:
            continue
    name = Path(target.replace("\\", "/")).name
    if name in tree_index and tree_index[name]:
        return "MOVED", tree_index[name][0]
    return "MISSING", ""


def scan_documents(directory: Path, project: str, status_path: Path, global_index: dict[str, list[str]] | None = None) -> tuple[list[dict], dict, dict]:
    findings: list[dict] = []
    noise = {rule["id"]: 0 for rule in RULES}
    files = list(walk_files(directory))
    total_files = len(files)
    scanned = files[:MAX_SCAN_FILES_PER_PROJECT]
    tree_index: dict[str, list[str]] = dict(global_index or {})
    for root, dirs, names in os.walk(directory):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        for name in names:
            tree_index.setdefault(name, []).append(str(Path(root) / name))

    headings: dict[str, dict[str, list[int]]] = {}
    for path in scanned:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        in_fence = False
        for number, line in enumerate(text.splitlines(), start=1):
            stripped = line.strip()
            if stripped.startswith("```"):
                in_fence = not in_fence
                continue
            if in_fence:
                continue
            if path.suffix.lower() in DOC_EXT:
                match = re.match(r"^(#{1,4})\s+(.+)$", line)
                if match:
                    heading = match.group(2).strip()
                    if is_numbered(heading):
                        headings.setdefault(str(path), {}).setdefault(normalize_heading(heading), []).append(number)
                    else:
                        noise["dup_heading"] += 1
            if path.suffix.lower() not in DOC_EXT:
                continue
            for code in re.findall(r"`([^`]+)`", line):
                candidate = code.strip()
                if not link_candidate(candidate):
                    noise["dead_link"] += 1
                    continue
                state, where = resolve_link(candidate, path, directory, tree_index)
                if state == "OK":
                    continue
                roots = [directory, *repo_roots(path)]
                probe = Path(where) if where else (Path(candidate) if candidate.startswith("D:\\") else path.parent / candidate)
                probe = Path(os.path.normpath(str(probe)))
                inside = any(str(probe).lower().startswith(str(Path(os.path.normpath(str(root)))).lower()) for root in roots)
                if not inside:
                    findings.append(finding("external", "small", "Внешняя ссылка",
                                            f"{candidate} → {where or 'вне проекта'}", f"{path}:{number}",
                                            "Проверить вручную: путь вне проекта", project, target=candidate))
                    continue
                name = Path(candidate.replace("\\", "/")).name
                severity = "critical" if name in CANONICAL else "medium"
                title = "Ссылка ведёт на перемещённый файл" if state == "MOVED" else "Ссылка на несуществующий путь"
                detail = candidate if state == "MISSING" else f"{candidate} → {where}"
                findings.append(finding("dead_link", severity, title, detail, f"{path}:{number}",
                                        "Исправить путь" if state == "MISSING" else "Обновить путь на новый",
                                        project, target=candidate))
            if re.match(r"^\s*[-*]\s*(\[ \])?\s*уточнить", line, re.IGNORECASE) and "@" not in line and not re.search(r"\d{2}\.\d{2}", line):
                findings.append(finding("open_question", "small", "Открытый вопрос без владельца и даты",
                                        stripped[:120], f"{path}:{number}", "Назначить владельца или закрыть",
                                        project, target=stripped[:80]))
        snapshots = {"site-versions", "an-01", "артефакты", "handoff", ".wiki-versions", "backup", "snapshots", "archive"}
        in_snapshot = any(part.lower() in snapshots for part in path.parts)
        if re.search(r"\(1\)\.|копия|copy\b", path.name, re.IGNORECASE) and not in_snapshot and "архив" not in str(path.parent).lower():
            findings.append(finding("moved_copy", "small", "Копия файла вне архива", path.name, str(path),
                                    "Перенести в архив версий", project, target=path.name))

    for file_path, groups in headings.items():
        if Path(file_path).stem.upper().endswith("ALL"):
            noise["dup_heading"] += sum(len(numbers) for numbers in groups.values())
            continue
        for heading, numbers in groups.items():
            if len(numbers) > 1:
                findings.append(finding("dup_heading", "small", "Дубль нумерованного заголовка",
                                        f"{heading} встречается {len(numbers)} раз", f"{file_path}:{numbers[0]}",
                                        "Переименовать или объединить разделы", project, target=heading))
    meta = {"scannedFiles": len(scanned), "totalFiles": total_files, "limitHit": total_files > MAX_SCAN_FILES_PER_PROJECT}
    return findings, noise, meta


def check_project(entry: dict, global_index: dict[str, list[str]] | None = None) -> tuple[list[dict], dict]:
    project = entry.get("project") or entry.get("name") or "?"
    raw_dir = (entry.get("dir") or "").strip()
    if not raw_dir:
        return [finding("project_missing", "medium", "Каталог проекта не указан", "В реестре пустой dir",
                        "projects.yaml:1", "Указать путь к проекту", project)], {"project": project, "dir": "", "exists": False}
    directory = Path(raw_dir)
    findings: list[dict] = []
    noise = {rule["id"]: 0 for rule in RULES}
    info = {"project": project, "dir": str(directory), "exists": directory.exists()}
    if not directory.exists():
        findings.append(finding("project_missing", "critical", "Каталог проекта не найден",
                                f"В реестре указан путь {directory}", "projects.yaml:1",
                                "Исправить путь в реестре", project, target=str(directory)))
        return findings, info

    status_path = Path(entry.get("status_file") or (directory / "STATUS.yaml"))
    status, status_errors = load_status(status_path)
    info["status"] = status or {}
    for problem in status_errors:
        findings.append(finding("status_missing", "medium", "Статус проекта не читается", problem,
                                f"{status_path}:1", "Создать или исправить STATUS.yaml", project, target=str(status_path)))
    if status:
        for problem in validate_status(status):
            findings.append(finding("status_schema", "medium", "STATUS.yaml нарушает схему", problem,
                                    f"{status_path}:1", "Исправить поле в STATUS.yaml", project, target=problem))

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
                findings.append(finding("status_conflict", "medium", "Статус противоречит активности",
                                        f"STATUS.yaml обновлён {updated_dt.date()}, коммит {committed.date()}",
                                        f"{status_path}:1", "Обновить статус или объяснить изменения", project,
                                        target=str(status_path)))
        except Exception:
            pass

    dirty = run_git(directory, "status", "--porcelain")
    if dirty:
        lines = [line for line in dirty.splitlines() if line.strip()]
        oldest = None
        for line in lines[:200]:
            candidate = directory / line[3:].strip().strip('"')
            try:
                stamp = candidate.stat().st_mtime
                oldest = stamp if oldest is None else min(oldest, stamp)
            except OSError:
                continue
        if oldest and (time.time() - oldest) > STALE_COMMIT_DAYS * 86400:
            findings.append(finding("uncommitted", "critical", "Незакоммиченные изменения старше 3 суток",
                                    f"{len(lines)} файлов ждут коммита", f"{directory} · git status",
                                    "Закоммитить или осознанно отложить", project, target=str(directory)))

    spec_file = entry.get("spec_file") or (status or {}).get("spec_file")
    if (status or {}).get("spec") == "ready" and spec_file:
        spec_path = Path(spec_file) if Path(spec_file).is_absolute() else directory / spec_file
        if not spec_path.exists():
            findings.append(finding("spec_missing", "critical", "Спека помечена готовой, но файла нет",
                                    f"spec=ready, spec_file={spec_file}", f"{status_path}:1",
                                    "Найти спеку или вернуть spec=partial", project, target=str(spec_path)))

    status_docs = [doc for doc in directory.glob("STATUS*.md") if doc.is_file()]
    if status and status_docs:
        doc = status_docs[0]
        try:
            doc_text = doc.read_text(encoding="utf-8", errors="replace")
            lowered = doc_text.lower()
            product = str(status.get("product") or "")
            history = any(marker in lowered for marker in ("архив", "история", "был припаркован"))
            match = re.search(r"^\s*product:\s*(green|yellow|grey|paused)\s*$", doc_text, re.IGNORECASE | re.MULTILINE)
            if not match:
                match = re.search(r"^\s*Статус:\s*(активный|припаркован|не начат|в работе)\s*$", doc_text, re.IGNORECASE | re.MULTILINE)
            doc_product = ""
            if match:
                raw = match.group(1).lower()
                doc_product = {"активный": "yellow", "в работе": "yellow", "припаркован": "paused",
                               "не начат": "grey"}.get(raw, raw)
            if not doc_product:
                noise["dual_status"] += 1
                conflict = False
            else:
                conflict = (not history) and doc_product != product
            if conflict:
                findings.append(finding("dual_status", "medium", "Два статус-файла описывают проект по-разному",
                                        f"STATUS.yaml: {product}; {doc.name}: другое состояние",
                                        f"{status_path}:1 · {doc}:1", "Свести к одной формулировке", project,
                                        target=doc.name))
        except OSError:
            pass

    glossary_raw = entry.get("glossary")
    glossary = Path(glossary_raw) if glossary_raw else None
    if glossary and glossary.is_file() and project not in glossary.read_text(encoding="utf-8", errors="replace"):
        findings.append(finding("glossary", "small", "Имя проекта вне глоссария", project, f"{glossary}:1",
                                "Добавить термин в глоссарий", project, target=project))

    doc_findings, doc_noise, meta = scan_documents(directory, project, status_path, global_index)
    findings.extend(doc_findings)
    for key, value in doc_noise.items():
        noise[key] = noise.get(key, 0) + value
    info.update(meta)
    info["noise"] = noise

    unique = {}
    for item in findings:
        if not item.get("source") or not item.get("action"):
            continue
        unique.setdefault((item["rule"], item["title"], item["source"], item["target"]), item)
    return list(unique.values()), info


def reclassify_external(findings: list[dict], projects: list[dict]) -> tuple[list[dict], list[dict]]:
    dirs = [str(Path(item["dir"])).lower() for item in projects if item.get("dir")]
    defects, external = [], []
    for item in findings:
        if item["rule"] != "dead_link":
            defects.append(item)
            continue
        target = item["target"]
        probe = ""
        if target.startswith("D:\\"):
            probe = os.path.normpath(target)
        elif target.startswith(("./", "../")):
            source = item["source"].rsplit(":", 1)[0]
            probe = os.path.normpath(os.path.join(os.path.dirname(source), target))
        if probe and not any(probe.lower().startswith(root) for root in dirs):
            item = {**item, "rule": "external", "severity": "small", "title": "Внешняя ссылка",
                    "action": "Проверить вручную: путь вне проекта"}
            external.append(item)
        else:
            defects.append(item)
    return defects, external


def collect() -> dict:
    started = time.monotonic()
    registry = load_registry()
    projects: list[dict] = []
    findings: list[dict] = []
    noise = {rule["id"]: 0 for rule in RULES}
    global_index: dict[str, list[str]] = {}
    index_roots = [Path(r"D:\\Projects")] + [Path((entry.get("dir") or "").strip()) for entry in registry if (entry.get("dir") or "").strip()]
    for root_dir in index_roots:
        if not root_dir.exists():
            continue
        for root, dirs, names in os.walk(root_dir):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
            for name in names:
                if Path(name).suffix.lower() in LINK_EXT:
                    global_index.setdefault(name, []).append(str(Path(root) / name))
    for entry in registry:
        project_findings, info = check_project(entry, global_index)
        projects.append({**info, "findings": len(project_findings)})
        findings.extend(project_findings)
        for key, value in (info.get("noise") or {}).items():
            noise[key] = noise.get(key, 0) + value
    order = {"critical": 0, "medium": 1, "small": 2}
    findings.sort(key=lambda item: (order.get(item["severity"], 3), item["project"], item["rule"]))
    findings, moved = reclassify_external(findings, projects)
    seen: set[tuple[str, str]] = set()
    deduped = []
    for item in findings:
        key = (item["rule"], item["target"])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
    findings = deduped
    external = [item for item in findings if item["rule"] == "external"] + moved
    findings = [item for item in findings if item["rule"] != "external"]
    counts = {
        "total": len(findings),
        "external": len(external),
        "deterministic": sum(1 for f in findings if f["kind"] == "Д"),
        "expert": sum(1 for f in findings if f["kind"] == "Э"),
        "critical": sum(1 for f in findings if f["severity"] == "critical"),
        "medium": sum(1 for f in findings if f["severity"] == "medium"),
        "small": sum(1 for f in findings if f["severity"] == "small"),
    }
    by_rule: dict[str, int] = {}
    for item in findings:
        by_rule[item["rule"]] = by_rule.get(item["rule"], 0) + 1
    scanned_total = sum(item.get("scannedFiles", 0) for item in projects)
    files_total = sum(item.get("totalFiles", 0) for item in projects)
    return {
        "at": now_iso(),
        "seconds": round(time.monotonic() - started, 2),
        "tokens": 0,
        "projects": projects,
        "findings": findings,
        "externalLinks": external,
        "counts": counts,
        "byRule": by_rule,
        "noise": noise,
        "rules": RULES,
        "disabledRules": [rule for rule in RULES if not rule["enabled"]],
        "scannedFiles": scanned_total,
        "totalFiles": files_total,
        "coverage": round(100 * scanned_total / files_total) if files_total else 100,
    }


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


def to_markdown(data: dict) -> str:
    lines = [
        f"# Наблюдатель · {data['at'][:10]}",
        "",
        f"Прогон: {data['at']} · правил {len(data['rules'])} · файлов {data['scannedFiles']} из {data['totalFiles']} · "
        f"проектов {len(data['projects'])} · {data['seconds']} с · токенов {data['tokens']}",
        "",
        f"Находок: {data['counts']['total']} · детерминированных {data['counts']['deterministic']} · "
        f"на проверку человеком {data['counts']['expert']} · критичных {data['counts']['critical']} · "
        f"средних {data['counts']['medium']} · мелких {data['counts']['small']}",
        "",
        "| Тип | Правило | Находка | Источник | Что сделать |",
        "|---|---|---|---|---|",
    ]
    for item in data["findings"]:
        lines.append(f"| {item['kind']} | {item['rule']} | **{item['title']}** — {item['detail']} | `{item['source']}` | {item['action']} |")
    if not data["findings"]:
        lines.append("| — | — | находок нет | — | — |")
    lines += ["", "## Внешние ссылки", "", "| Ссылка | Источник |", "|---|---|"]
    if data.get("externalLinks"):
        for item in data["externalLinks"]:
            lines.append(f"| `{item['target']}` | `{item['source']}` |")
    else:
        lines.append("| — | нет |")
    lines += ["", "## Отфильтровано как шум", "", "| Правило | Отброшено |", "|---|---|"]
    for rule in data["rules"]:
        count = data["noise"].get(rule["id"], 0)
        if count:
            lines.append(f"| {rule['id']} | {count} |")
    if not any(data["noise"].values()):
        lines.append("| — | 0 |")
    lines += ["", "## Отключённые правила", ""]
    if data["disabledRules"]:
        for rule in data["disabledRules"]:
            lines.append(f"- {rule['id']} отключено: {rule.get('reason', 'причина не указана')}")
    else:
        lines.append("- нет")
    lines += ["", "## Проекты", "", "| Проект | Статус | Последний коммит | Находок | Файлов |", "|---|---|---|---|---|"]
    for project in data["projects"]:
        status = project.get("status") or {}
        lines.append(f"| {project['project']} | {status.get('product', '—')} / {status.get('spec', '—')} | "
                     f"{project.get('lastCommit') or '—'} | {project.get('findings', 0)} | "
                     f"{project.get('scannedFiles', 0)} из {project.get('totalFiles', 0)} |")
    lines += ["", "## Метрики", "", f"- покрытие проверок: {data['coverage']}%",
              f"- длительность: {data['seconds']} с", "- точность: нет данных", "- шум: нет данных"]
    return "\n".join(lines) + "\n"


PACKAGE_NAMES = [
    "miishka-dsh-voice", "miishka-dsh-usage-meter", "miishka-dsh-searxng-search",
    "miishka-dsh-theme", "miishka-dsh-image-standardizer", "miishka-dsh-tts-host",
    "miishka-dsh-knowledge",
]


def write_packages_snapshot() -> str:
    """Daily npm snapshot for the «Пакеты» block; failures stay silent."""
    import urllib.request

    analytics = Path(r"D:\Projects\miishka-redesign\library\analytics")
    analytics.mkdir(parents=True, exist_ok=True)
    today = datetime.now().astimezone().date().isoformat()
    rows = []
    for name in PACKAGE_NAMES:
        try:
            url = f"https://api.npmjs.org/downloads/point/last-week/{name}"
            with urllib.request.urlopen(url, timeout=10) as response:
                data = json.loads(response.read().decode())
            rows.append({"name": name, "week": data.get("downloads", 0)})
        except Exception:
            rows.append({"name": name, "week": None})
    snapshot = {"date": today, "at": now_iso(), "totals": {"week": sum(row["week"] or 0 for row in rows)}, "packages": rows}
    path = analytics / f"packages_metrics_{today}.json"
    path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(path)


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
    parser.add_argument("--report", action="store_true")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--projects", action="store_true")
    args = parser.parse_args()
    if args.projects:
        print(json.dumps(projects_view(), ensure_ascii=False))
        return 0
    data = collect()
    if args.report:
        md, js = write_report(data)
        try:
            write_packages_snapshot()
        except Exception:
            pass
        data["reportMd"] = str(md)
        data["reportJson"] = str(js)
    if args.json:
        print(json.dumps(data, ensure_ascii=False))
    else:
        print(f"находок {data['counts']['total']} · проектов {len(data['projects'])} · {data['seconds']} с")
        for item in data["findings"][:12]:
            print(f"  [{item['kind']}] {item['rule']:15} {item['severity']:8} {item['title']} — {item['source']}")
        if data.get("reportMd"):
            print("отчёт:", data["reportMd"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
