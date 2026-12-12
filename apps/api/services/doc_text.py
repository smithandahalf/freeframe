"""Plain text out of a scrappy document (fork), for the AI to sort: Word
(.docx), Excel (.xlsx), CSV/TSV, text, PDF, or a Google Doc / Sheet link
shared as "anyone with the link". Tables come out one row per line with
cells joined by " | ", which keeps a credits spreadsheet's columns
readable. No extra libraries: .docx and .xlsx are zipped XML.
"""
from __future__ import annotations

import csv
import io
import re
import shutil
import subprocess
import tempfile
import zipfile
from xml.etree import ElementTree as ET

import httpx

MAX_CHARS = 60_000
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


class DocTextError(ValueError):
    pass


def _docx(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        root = ET.fromstring(z.read("word/document.xml"))
    body = root.find(f"{W}body")
    out: list[str] = []

    def para_text(p) -> str:
        return "".join(t.text or "" for t in p.iter(f"{W}t")).strip()

    for child in list(body) if body is not None else []:
        if child.tag == f"{W}p":
            out.append(para_text(child))
        elif child.tag == f"{W}tbl":
            for row in child.iter(f"{W}tr"):
                cells = [" ".join(para_text(p) for p in c.iter(f"{W}p")).strip() for c in row.iter(f"{W}tc")]
                if any(cells):
                    out.append(" | ".join(cells))
    return "\n".join(out)


def _xlsx(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            for si in ET.fromstring(z.read("xl/sharedStrings.xml")).iter(f"{S}si"):
                shared.append("".join(t.text or "" for t in si.iter(f"{S}t")))
        sheets = sorted(n for n in z.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", n))
        out: list[str] = []
        for name in sheets:
            if len(sheets) > 1:
                out.append(f"## {name.rsplit('/', 1)[-1].removesuffix('.xml')}")
            for row in ET.fromstring(z.read(name)).iter(f"{S}row"):
                cells = []
                for c in row.iter(f"{S}c"):
                    v = c.find(f"{S}v")
                    if c.get("t") == "s" and v is not None:
                        cells.append(shared[int(v.text)] if v.text and v.text.isdigit() and int(v.text) < len(shared) else "")
                    elif c.get("t") == "inlineStr":
                        cells.append("".join(t.text or "" for t in c.iter(f"{S}t")))
                    else:
                        cells.append(v.text if v is not None and v.text else "")
                cells = [x.strip() for x in cells]
                if any(cells):
                    out.append(" | ".join(cells))
    return "\n".join(out)


def _csv(text: str) -> str:
    dialect = "excel-tab" if text.count("\t") > text.count(",") else "excel"
    rows = csv.reader(io.StringIO(text), dialect=dialect)
    return "\n".join(" | ".join(c.strip() for c in r) for r in rows if any(c.strip() for c in r))


def _pdf(data: bytes) -> str:
    if not shutil.which("pdftotext"):
        raise DocTextError("This server can't read PDFs here. Copy the text and paste it instead.")
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(data)
        f.flush()
        res = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", f.name, "-"], capture_output=True, timeout=60)
    if res.returncode != 0:
        raise DocTextError("Couldn't read that PDF.")
    return res.stdout.decode("utf-8", "replace")


def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", "replace")


def file_text(name: str, data: bytes) -> str:
    n = (name or "").lower()
    try:
        if n.endswith(".docx"):
            text = _docx(data)
        elif n.endswith((".xlsx", ".xlsm")):
            text = _xlsx(data)
        elif n.endswith((".csv", ".tsv")):
            text = _csv(_decode(data))
        elif n.endswith(".pdf"):
            text = _pdf(data)
        elif n.endswith((".doc", ".xls", ".pages", ".numbers")):
            raise DocTextError("Save it as .docx, .xlsx or .csv (or paste the text) and try again.")
        else:
            text = _decode(data)
    except (zipfile.BadZipFile, KeyError, ET.ParseError):
        raise DocTextError("Couldn't read that file.")
    return text.strip()[:MAX_CHARS]


GDOC = re.compile(r"docs\.google\.com/document/d/([A-Za-z0-9_-]+)")
GSHEET = re.compile(r"docs\.google\.com/spreadsheets/d/([A-Za-z0-9_-]+)")


def google_export_url(url: str) -> str:
    m = GDOC.search(url)
    if m:
        return f"https://docs.google.com/document/d/{m.group(1)}/export?format=txt"
    m = GSHEET.search(url)
    if m:
        gid = re.search(r"[#&?]gid=(\d+)", url)
        return f"https://docs.google.com/spreadsheets/d/{m.group(1)}/export?format=csv" + (f"&gid={gid.group(1)}" if gid else "")
    raise DocTextError("Paste a Google Docs or Google Sheets link.")


def url_text(url: str) -> str:
    export = google_export_url(url)
    try:
        res = httpx.get(export, follow_redirects=True, timeout=30)
    except httpx.HTTPError:
        raise DocTextError("Couldn't reach Google. Try again, or download the file and upload it.")
    kind = res.headers.get("content-type", "")
    if res.status_code != 200 or "text/html" in kind:
        raise DocTextError(
            "Google wouldn't hand it over. Set sharing to “Anyone with the link can view”, "
            "or download it (File › Download) and upload the file."
        )
    text = res.content.decode("utf-8-sig", "replace")
    return (_csv(text) if "/spreadsheets/" in export else text).strip()[:MAX_CHARS]
