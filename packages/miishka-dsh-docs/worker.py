#!/usr/bin/env python
"""Worker for the DSH documents plugin.

Commands: read, meta, convert, ocr.
Every command prints one JSON object on stdout; failures never look like success.

Rules from the brief:
  - read-only on sources, outputs only into the plugin temp directory;
  - whitelisted extensions, 50 MB file limit, 200 PDF pages, 100k XLSX rows;
  - no silent fallback: a missing OCR engine is an explicit error.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

HOME = Path(os.environ.get("USERPROFILE") or Path.home())
OBJECTS = HOME / ".dsh" / "attachments" / "v1" / "objects"
TEMP_DIR = HOME / ".dsh" / "tmp" / "dsh-docs"
LOG = HOME / ".dsh" / "logs" / "docs-plugin.log"

MAX_BYTES = 50 * 1024 * 1024
MAX_PDF_PAGES = 200
MAX_XLSX_ROWS = 100_000
MAX_OUTPUT_ROWS = 200

ALLOWED = {".docx", ".xlsx", ".pptx", ".pdf", ".csv", ".md", ".txt", ".html", ".htm", ".png", ".jpg", ".jpeg", ".webp"}
IMAGES = {".png", ".jpg", ".jpeg", ".webp"}


def log(entry: dict) -> None:
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except Exception:
        pass


def fail(message: str, **extra) -> dict:
    return {"ok": False, "error": message, **extra}


def resolve(target: str) -> Path:
    """Absolute path or attachmentId (sha256:<hex>) from the DSH attachment store."""
    if target.startswith("sha256:"):
        digest = target.split(":", 1)[1]
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("attachmentId должен быть sha256:<64 hex>")
        path = OBJECTS / digest[:2] / digest
        if not path.exists():
            raise ValueError(f"вложение не найдено: {target}")
        return path
    path = Path(target)
    if not path.is_absolute():
        raise ValueError("нужен абсолютный путь или attachmentId")
    if not path.exists():
        raise ValueError(f"файл не найден: {target}")
    return path


def detect_ext(path: Path) -> str:
    """Stored attachments have no extension: read the magic bytes instead."""
    try:
        with path.open("rb") as handle:
            head = handle.read(16)
        if head.startswith(b"\x89PNG"):
            return ".png"
        if head.startswith(b"\xff\xd8\xff"):
            return ".jpg"
        if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
            return ".webp"
        if head.startswith(b"%PDF"):
            return ".pdf"
        if head.startswith(b"PK\x03\x04"):
            with zipfile.ZipFile(path) as archive:
                names = archive.namelist()
            if any(name.startswith("word/") for name in names):
                return ".docx"
            if any(name.startswith("xl/") for name in names):
                return ".xlsx"
            if any(name.startswith("ppt/") for name in names):
                return ".pptx"
    except Exception:
        pass
    return ""


def check(path: Path) -> dict:
    suffix = path.suffix.lower()
    if suffix not in ALLOWED:
        suffix = detect_ext(path)
    if suffix not in ALLOWED:
        raise ValueError(f"тип файла не поддерживается: {', '.join(sorted(ALLOWED))}")
    size = path.stat().st_size
    if size > MAX_BYTES:
        raise ValueError(f"файл {size / 1048576:.1f} МБ больше лимита 50 МБ")
    return {"path": str(path), "size": size, "ext": suffix, "sha256": sha256(path)}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def temp_out(name: str) -> Path:
    TEMP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    safe = re.sub(r"[^\w.\-]+", "_", name)
    return TEMP_DIR / f"{stamp}-{safe}"


def docx_markdown(path: Path) -> tuple[str, list[str]]:
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = Document(str(path))
    warnings: list[str] = []
    lines: list[str] = []
    body = doc.element.body
    for child in body.iterchildren():
        if child.tag.endswith("}p"):
            paragraph = Paragraph(child, doc)
            text = paragraph.text.strip()
            if not text:
                continue
            style = (paragraph.style.name or "").lower()
            if style.startswith("heading"):
                level = "".join(ch for ch in style if ch.isdigit()) or "1"
                lines.append("#" * min(int(level), 6) + " " + text)
            else:
                lines.append(text)
        elif child.tag.endswith("}tbl"):
            table = Table(child, doc)
            rows = []
            for row in table.rows:
                rows.append([cell.text.strip().replace("\n", " ") for cell in row.cells])
            if rows:
                header = rows[0]
                lines.append("| " + " | ".join(header) + " |")
                lines.append("| " + " | ".join("---" for _ in header) + " |")
                for row in rows[1:]:
                    lines.append("| " + " | ".join(row) + " |")
    if not lines:
        warnings.append("документ пуст или содержит только изображения")
    return "\n\n".join(lines), warnings


def xlsx_markdown(path: Path) -> tuple[str, list[str]]:
    from openpyxl import load_workbook

    warnings: list[str] = []
    workbook = load_workbook(str(path), read_only=True, data_only=True)
    chunks: list[str] = []
    for sheet in workbook.worksheets:
        chunks.append(f"## {sheet.title}")
        total = 0
        printed = 0
        for row in sheet.iter_rows(values_only=True):
            total += 1
            if total > MAX_XLSX_ROWS:
                warnings.append(f"лист {sheet.title}: строк больше {MAX_XLSX_ROWS}, чтение остановлено")
                break
            if printed >= MAX_OUTPUT_ROWS:
                continue
            cells = ["" if value is None else str(value) for value in row]
            if not any(cells):
                continue
            if printed == 0:
                chunks.append("| " + " | ".join(cells) + " |")
                chunks.append("| " + " | ".join("---" for _ in cells) + " |")
            else:
                chunks.append("| " + " | ".join(cells) + " |")
            printed += 1
        if total > printed:
            warnings.append(f"лист {sheet.title}: показано {printed} строк из {total}")
    workbook.close()
    return "\n\n".join(chunks), warnings


def pptx_text(path: Path) -> tuple[str, list[str]]:
    from pptx import Presentation

    presentation = Presentation(str(path))
    chunks: list[str] = []
    for index, slide in enumerate(presentation.slides, start=1):
        texts = []
        for shape in slide.shapes:
            if shape.has_text_frame and shape.text_frame.text.strip():
                texts.append(shape.text_frame.text.strip())
        if texts:
            chunks.append(f"## Слайд {index}\n\n" + "\n\n".join(texts))
    return "\n\n".join(chunks), [] if chunks else ["в презентации нет текста"]


def pdf_text(path: Path) -> tuple[str, list[str]]:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    total = len(reader.pages)
    warnings: list[str] = []
    if total > MAX_PDF_PAGES:
        warnings.append(f"страниц {total}, прочитаны первые {MAX_PDF_PAGES}")
    chunks: list[str] = []
    empty = 0
    for number, page in enumerate(reader.pages[:MAX_PDF_PAGES], start=1):
        try:
            text = page.extract_text() or ""
        except Exception:
            text = ""
        if text.strip():
            chunks.append(f"## Страница {number}\n\n{text.strip()}")
        else:
            empty += 1
    if empty:
        warnings.append(f"страниц без текстового слоя: {empty} (нужен OCR)")
    return "\n\n".join(chunks), warnings


def html_text(path: Path) -> tuple[str, list[str]]:
    from html.parser import HTMLParser

    class Collector(HTMLParser):
        def __init__(self) -> None:
            super().__init__()
            self.parts: list[str] = []
            self.skip = False

        def handle_starttag(self, tag, attrs):
            if tag in ("script", "style"):
                self.skip = True
            if tag in ("p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4"):
                self.parts.append("\n")

        def handle_endtag(self, tag):
            if tag in ("script", "style"):
                self.skip = False

        def handle_data(self, data):
            if not self.skip:
                self.parts.append(data)

    collector = Collector()
    collector.feed(path.read_text(encoding="utf-8", errors="replace"))
    text = re.sub(r"\n{3,}", "\n\n", "".join(collector.parts)).strip()
    return text, []


def csv_markdown(path: Path) -> tuple[str, list[str]]:
    warnings: list[str] = []
    rows: list[list[str]] = []
    with path.open("r", encoding="utf-8", errors="replace", newline="") as handle:
        reader = csv.reader(handle)
        for index, row in enumerate(reader):
            if index >= MAX_OUTPUT_ROWS:
                warnings.append(f"показаны первые {MAX_OUTPUT_ROWS} строк")
                break
            rows.append(row)
    if not rows:
        return "", ["файл пуст"]
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    lines = ["| " + " | ".join(rows[0]) + " |", "| " + " | ".join("---" for _ in range(width)) + " |"]
    lines += ["| " + " | ".join(row) + " |" for row in rows[1:]]
    return "\n".join(lines), warnings


def read_document(path: Path, info: dict) -> dict:
    ext = info["ext"]
    if ext == ".docx":
        content, warnings = docx_markdown(path)
    elif ext == ".xlsx":
        content, warnings = xlsx_markdown(path)
    elif ext == ".pptx":
        content, warnings = pptx_text(path)
    elif ext == ".pdf":
        content, warnings = pdf_text(path)
    elif ext == ".csv":
        content, warnings = csv_markdown(path)
    elif ext in (".html", ".htm"):
        content, warnings = html_text(path)
    elif ext in IMAGES:
        return fail("изображение: текста нет, используйте img_ocr", meta=info)
    else:
        content, warnings = path.read_text(encoding="utf-8", errors="replace"), []
    if not content.strip():
        return fail("документ не дал текста", meta=info, warnings=warnings)
    return {"ok": True, "content": content, "meta": info, "warnings": warnings}


def meta_document(path: Path, info: dict) -> dict:
    ext = info["ext"]
    details: dict = {}
    try:
        if ext == ".docx":
            from docx import Document

            props = Document(str(path)).core_properties
            details = {"author": props.author, "title": props.title, "created": str(props.created)}
        elif ext == ".xlsx":
            from openpyxl import load_workbook

            workbook = load_workbook(str(path), read_only=True)
            details = {"sheets": workbook.sheetnames, "sheetCount": len(workbook.sheetnames)}
            workbook.close()
        elif ext == ".pptx":
            from pptx import Presentation

            details = {"slides": len(Presentation(str(path)).slides)}
        elif ext == ".pdf":
            from pypdf import PdfReader

            reader = PdfReader(str(path))
            details = {"pages": len(reader.pages)}
    except Exception as exc:
        details = {"metaError": str(exc)}
    return {"ok": True, "meta": {**info, **details}}


def md_to_docx(md_path: Path, out: Path) -> None:
    from docx import Document

    doc = Document()
    for raw in md_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.rstrip()
        if not line.strip():
            continue
        heading = re.match(r"^(#{1,6})\s+(.*)$", line)
        if heading:
            doc.add_heading(heading.group(2), level=min(4, len(heading.group(1))))
        elif re.match(r"^[-*]\s+", line):
            doc.add_paragraph(re.sub(r"^[-*]\s+", "", line), style="List Bullet")
        elif line.startswith("|"):
            continue
        else:
            doc.add_paragraph(line)
    doc.save(str(out))


def md_to_pdf(md_path: Path, out: Path) -> None:
    import html as html_mod

    edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    if not Path(edge).exists():
        raise RuntimeError("Edge не найден: md→pdf без него недоступен")
    body = []
    for line in md_path.read_text(encoding="utf-8", errors="replace").splitlines():
        if not line.strip():
            continue
        heading = re.match(r"^(#{1,6})\s+(.*)$", line)
        if heading:
            body.append(f"<h{len(heading.group(1))}>{html_mod.escape(heading.group(2))}</h{len(heading.group(1))}>")
        else:
            body.append(f"<p>{html_mod.escape(line)}</p>")
    html_path = out.with_suffix(".html")
    html_path.write_text(
        "<!doctype html><meta charset='utf-8'><style>body{font-family:Segoe UI,Arial;max-width:820px;margin:40px auto;line-height:1.5}</style>"
        + "\n".join(body),
        encoding="utf-8",
    )
    subprocess.run([edge, "--headless=new", "--disable-gpu", "--no-sandbox", "--no-pdf-header-footer",
                    f"--print-to-pdf={out}", html_path.as_uri()], check=True, capture_output=True, timeout=120)
    html_path.unlink(missing_ok=True)


def docx_to_pdf(src: Path, out: Path) -> None:
    if os.name != "nt":
        raise RuntimeError("docx→pdf через Word доступен только на Windows")
    script = (
        "$ErrorActionPreference='Stop';"
        "$w=New-Object -ComObject Word.Application;$w.Visible=$false;"
        f"$d=$w.Documents.Open('{src}', $false, $true);"
        f"$d.SaveAs([ref]'{out}', [ref]17);$d.Close($false);$w.Quit()"
    )
    result = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
                            capture_output=True, text=True, timeout=180)
    if result.returncode != 0 or not out.exists():
        raise RuntimeError("Word не смог сохранить PDF: " + (result.stderr or result.stdout or "")[:200])


def convert(path: Path, info: dict, to: str) -> dict:
    to = to.lower().lstrip(".")
    ext = info["ext"]
    source = path
    if ext == ".md" and to == "docx":
        out = temp_out(path.stem + ".docx")
        md_to_docx(source, out)
    elif ext == ".md" and to == "pdf":
        out = temp_out(path.stem + ".pdf")
        md_to_pdf(source, out)
    elif ext == ".docx" and to == "pdf":
        out = temp_out(path.stem + ".pdf")
        docx_to_pdf(source, out)
    elif ext == ".xlsx" and to == "csv":
        from openpyxl import load_workbook

        out = temp_out(path.stem + ".csv")
        workbook = load_workbook(str(path), read_only=True, data_only=True)
        with out.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle)
            for row in workbook.worksheets[0].iter_rows(values_only=True):
                writer.writerow(["" if value is None else value for value in row])
        workbook.close()
    else:
        return fail(f"конвертация {ext} → {to} не поддерживается")
    if not out.exists() or out.stat().st_size == 0:
        return fail("конвертация не дала файла")
    return {"ok": True, "path": str(out), "bytes": out.stat().st_size, "meta": info}


def tesseract_binary() -> str:
    found = shutil.which("tesseract")
    if found:
        return found
    for candidate in (
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    ):
        if Path(candidate).exists():
            return candidate
    return ""


def ocr(path: Path, info: dict, lang: str) -> dict:
    binary = tesseract_binary()
    if not binary:
        return fail("tesseract не найден: установите Tesseract OCR и добавьте в PATH, затем повторите")
    if info["ext"] not in IMAGES and info["ext"] != ".pdf":
        return fail(f"OCR поддерживает изображения и PDF, не {info['ext']}")
    started = time.monotonic()
    env = dict(os.environ)
    tessdata = Path(os.environ.get("TESSDATA_PREFIX") or r"D:\Tools\Tesseract\tessdata")
    if (tessdata / "rus.traineddata").exists() or (tessdata / "eng.traineddata").exists():
        env["TESSDATA_PREFIX"] = str(tessdata)
    out_base = temp_out(path.stem)
    result = subprocess.run([binary, str(path), str(out_base), "-l", lang or "rus+eng", "tsv"],
                            capture_output=True, text=True, timeout=300, env=env)
    if result.returncode != 0:
        return fail("tesseract: " + (result.stderr or result.stdout or "")[:200])
    tsv = Path(str(out_base) + ".tsv")
    text = ""
    words: list[str] = []
    confidences: list[float] = []
    if tsv.exists():
        rows = tsv.read_text(encoding="utf-8", errors="replace").splitlines()
        for row in rows[1:]:
            cols = row.split("\t")
            if len(cols) >= 12 and cols[11].strip():
                words.append(cols[11])
                try:
                    confidences.append(float(cols[10]))
                except ValueError:
                    pass
        text = " ".join(words)
    else:
        return fail("tesseract не создал TSV: " + (result.stderr or result.stdout or "")[:200])
    return {"ok": True, "content": text, "confidence": (sum(confidences) / len(confidences) / 100) if confidences else None,
            "seconds": round(time.monotonic() - started, 2), "meta": info}


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    if len(sys.argv) < 3:
        print(json.dumps(fail("usage: worker.py <read|meta|convert|ocr> <target> [--to X] [--lang X]")))
        return 2
    command = sys.argv[1]
    target = sys.argv[2]
    options = {}
    for index in range(3, len(sys.argv) - 1):
        if sys.argv[index].startswith("--"):
            options[sys.argv[index][2:]] = sys.argv[index + 1]
    started = time.monotonic()
    try:
        path = resolve(target)
        info = check(path)
        if command == "read":
            result = read_document(path, info)
        elif command == "meta":
            result = meta_document(path, info)
        elif command == "convert":
            result = convert(path, info, options.get("to", ""))
        elif command == "ocr":
            result = ocr(path, info, options.get("lang", "rus+eng"))
        else:
            result = fail(f"неизвестная команда {command}")
    except Exception as exc:
        result = fail(f"{type(exc).__name__}: {exc}")
    result["seconds"] = round(time.monotonic() - started, 2)
    log({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "command": command, "target": target,
         "ok": result.get("ok"), "seconds": result["seconds"],
         "error": result.get("error"), "bytes": (result.get("meta") or {}).get("size")})
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
