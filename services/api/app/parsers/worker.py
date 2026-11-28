"""Isolated parser worker.

Run as a separate process (``python -m app.parsers.worker <kind> <path>``) with a CPU-time rlimit and a
wall-clock timeout enforced by the parent. Prints a JSON document {page_count, pages, chunks} to stdout.
Never executes formulas, macros or scripts; HTML scripts/styles/hidden nodes are dropped.
"""
from __future__ import annotations

import csv
import io
import json
import re
import sys

PARSER_VERSION = "dn-parsers@1.0"
MAX_CHUNKS = 20000
MAX_CSV_ROWS = 10000
MAX_CSV_COLS = 100
MAX_CELL = 4000

WS = re.compile(r"\s+")


def norm_ws(s: str) -> str:
    return WS.sub(" ", s).strip()


def parse_pdf(path: str) -> dict:
    import pdfplumber

    chunks: list[dict] = []
    pages: list[dict] = []
    with pdfplumber.open(path) as pdf:
        for pno, page in enumerate(pdf.pages, start=1):
            pages.append({"page": pno, "width": float(page.width), "height": float(page.height)})
            try:
                lines = page.extract_text_lines(layout=False, strip=True)
            except Exception:
                lines = []
            for i, ln in enumerate(lines):
                text = norm_ws(ln.get("text", ""))
                if not text:
                    continue
                chunks.append(
                    {
                        "page": pno,
                        "row": None,
                        "column": None,
                        "selector": f"page[{pno}]/line[{i + 1}]",
                        "text": text[:MAX_CELL],
                        "bbox": [
                            round(float(ln["x0"]), 2),
                            round(float(ln["top"]), 2),
                            round(float(ln["x1"]), 2),
                            round(float(ln["bottom"]), 2),
                        ],
                    }
                )
                if len(chunks) >= MAX_CHUNKS:
                    break
    return {"page_count": len(pages), "pages": pages, "chunks": chunks, "needs_ocr": len(chunks) == 0 and len(pages) > 0}


def _decode(raw: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    raise ValueError("unsupported encoding")


def _table_chunks(rows: list[list[str]], selector_prefix: str) -> list[dict]:
    chunks: list[dict] = []
    if not rows:
        return chunks
    header = [norm_ws(h)[:200] or f"col_{i + 1}" for i, h in enumerate(rows[0][:MAX_CSV_COLS])]
    for ci, h in enumerate(header):
        chunks.append({"page": None, "row": 0, "column": h, "selector": f"{selector_prefix}header/col[{ci + 1}]", "text": h, "bbox": None})
    for ri, row in enumerate(rows[1 : MAX_CSV_ROWS + 1], start=1):
        for ci, cell in enumerate(row[: len(header)]):
            text = norm_ws(str(cell))[:MAX_CELL]
            if not text:
                continue
            chunks.append(
                {"page": None, "row": ri, "column": header[ci], "selector": f"{selector_prefix}row[{ri}]/col[{ci + 1}]", "text": text, "bbox": None}
            )
    return chunks


def parse_csv(path: str) -> dict:
    raw = open(path, "rb").read()
    text = _decode(raw)
    sample = text[:8192]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO(text), dialect)
    rows = []
    for i, r in enumerate(reader):
        if i > MAX_CSV_ROWS:
            break
        rows.append(r)
    return {"page_count": None, "pages": [], "chunks": _table_chunks(rows, ""), "row_count": max(0, len(rows) - 1)}


def parse_xlsx(path: str) -> dict:
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True, keep_links=False)
    chunks: list[dict] = []
    try:
        for ws in wb.worksheets[:5]:
            rows = []
            for i, r in enumerate(ws.iter_rows(values_only=True)):
                if i > MAX_CSV_ROWS:
                    break
                rows.append(["" if v is None else str(v) for v in r[:MAX_CSV_COLS]])
            for c in _table_chunks(rows, f"sheet[{ws.title}]/"):
                chunks.append(c)
    finally:
        wb.close()
    return {"page_count": None, "pages": [], "chunks": chunks}


def parse_docx(path: str) -> dict:
    import docx

    d = docx.Document(path)
    chunks: list[dict] = []
    for i, p in enumerate(d.paragraphs):
        t = norm_ws(p.text)
        if t:
            chunks.append({"page": None, "row": None, "column": None, "selector": f"p[{i + 1}]", "text": t[:MAX_CELL], "bbox": None})
    for ti, table in enumerate(d.tables):
        for ri, row in enumerate(table.rows):
            for ci, cell in enumerate(row.cells):
                t = norm_ws(cell.text)
                if t:
                    chunks.append(
                        {"page": None, "row": ri, "column": str(ci + 1), "selector": f"table[{ti + 1}]/row[{ri + 1}]/col[{ci + 1}]", "text": t[:MAX_CELL], "bbox": None}
                    )
    return {"page_count": None, "pages": [], "chunks": chunks}


HIDDEN_STYLE = re.compile(r"display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0|opacity\s*:\s*0(?![.\d])", re.I)
TEXT_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "dt", "dd", "td", "th", "span", "figcaption", "caption", "a", "strong", "em", "label", "div", "small", "b"}
KEEP_ATTRS = ("data-sku", "data-field")


def _segment(el) -> str:
    seg = el.name
    if el.get("id") and re.fullmatch(r"[A-Za-z][\w-]{0,60}", el["id"]):
        return f"{seg}#{el['id']}"
    for a in KEEP_ATTRS:
        v = el.get(a)
        if v and re.fullmatch(r"[\w .-]{1,60}", v):
            seg += f'[{a}="{v}"]'
    if el.parent is not None:
        sibs = [s for s in el.parent.find_all(el.name, recursive=False)]
        if len(sibs) > 1:
            seg += f":nth-of-type({sibs.index(el) + 1})"
    return seg


def _selector(el) -> str:
    parts = []
    cur = el
    while cur is not None and getattr(cur, "name", None) and cur.name not in ("[document]", "html"):
        parts.append(_segment(cur))
        cur = cur.parent
    return " > ".join(reversed(parts))[:500]


def parse_html(path: str) -> dict:
    from bs4 import BeautifulSoup, NavigableString

    text = _decode(open(path, "rb").read())
    soup = BeautifulSoup(text, "html.parser")
    for t in soup(["script", "style", "noscript", "template", "iframe", "object", "embed", "svg", "canvas", "form", "input", "button", "head"]):
        t.decompose()
    removed_hidden = 0
    for el in list(soup.find_all(True)):
        if getattr(el, "decomposed", False):
            continue
        try:
            hidden = el.has_attr("hidden") or el.get("aria-hidden") == "true" or bool(HIDDEN_STYLE.search(el.get("style", "") or ""))
        except Exception:
            hidden = False
        if hidden:
            el.decompose()
            removed_hidden += 1
    title = None
    chunks: list[dict] = []
    for el in soup.find_all(True):
        if el.name not in TEXT_TAGS:
            continue
        own = "".join(str(c) for c in el.children if isinstance(c, NavigableString))
        if not norm_ws(own):
            continue
        has_block_child = any(getattr(c, "name", None) in TEXT_TAGS - {"strong", "em", "b", "small", "a", "span"} for c in el.children)
        t = norm_ws(own) if has_block_child else norm_ws(el.get_text(" "))
        if not t:
            continue
        chunks.append({"page": None, "row": None, "column": el.name, "selector": _selector(el), "text": t[:MAX_CELL], "bbox": None})
        if len(chunks) >= MAX_CHUNKS:
            break
    return {"page_count": None, "pages": [], "chunks": chunks, "removed_hidden_nodes": removed_hidden, "title": title}


def parse_image(path: str, filename: str) -> dict:
    from PIL import Image

    with Image.open(path) as im:
        w, h = im.size
    return {
        "page_count": 1,
        "pages": [{"page": 1, "width": w, "height": h}],
        "chunks": [{"page": 1, "row": None, "column": "filename", "selector": "file:name", "text": filename, "bbox": None}],
        "needs_ocr": True,
    }


OCR_ENGINE = "rapidocr-onnxruntime@1.4.4"
OCR_MIN_CONFIDENCE = 0.6
OCR_PDF_SCALE = 2.0  # render scanned PDF pages at 144 dpi; boxes are mapped back to PDF points


MAX_DROPPED_LINES = 200


def _ocr_lines(engine, image, page: int, scale: float = 1.0, dropped: list | None = None) -> list[dict]:
    """Run OCR on one page image -> line chunks with an axis-aligned bbox (in page units) and the engine's confidence.

    Lines under OCR_MIN_CONFIDENCE (or shorter than 2 characters) are never used as evidence. When `dropped` is
    given they are appended to it with their reason, so the UI can show what was discarded instead of hiding it."""
    result, _ = engine(image)
    lines = []
    for i, (box, text, conf) in enumerate(result or []):
        text = norm_ws(str(text))
        xs, ys = [float(p[0]) / scale for p in box], [float(p[1]) / scale for p in box]
        bbox = [round(min(xs), 2), round(min(ys), 2), round(max(xs), 2), round(max(ys), 2)]
        if len(text) < 2 or float(conf) < OCR_MIN_CONFIDENCE:
            if dropped is not None and len(dropped) < MAX_DROPPED_LINES:
                dropped.append({"page": page, "text": text[:MAX_CELL], "bbox": bbox, "confidence": round(float(conf), 3),
                                "reason": "too short" if len(text) < 2 else f"confidence below {OCR_MIN_CONFIDENCE}"})
            continue
        lines.append({"page": page, "row": None, "column": "ocr", "selector": f"ocr:page[{page}]/line[{i + 1}]", "text": text[:MAX_CELL],
                      "bbox": bbox, "confidence": round(float(conf), 3)})
    # reading order: top-to-bottom, then left-to-right (stable)
    lines.sort(key=lambda c: (round(c["bbox"][1] / 8), c["bbox"][0]))
    return lines


def ocr_image(path: str) -> dict:
    import numpy as np
    from PIL import Image
    from rapidocr_onnxruntime import RapidOCR

    with Image.open(path) as im:
        rgb = np.array(im.convert("RGB"))
        w, h = im.size
    dropped: list = []
    chunks = _ocr_lines(RapidOCR(), rgb, 1, dropped=dropped)
    return {"page_count": 1, "pages": [{"page": 1, "width": w, "height": h}], "chunks": chunks, "dropped": dropped, "engine": OCR_ENGINE}


def ocr_pdf(path: str) -> dict:
    import numpy as np
    import pypdfium2 as pdfium
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    pdf = pdfium.PdfDocument(path)
    chunks, pages, dropped = [], [], []
    try:
        for pno in range(len(pdf)):
            if pno >= 10:  # bounded work per document
                break
            page = pdf[pno]
            w, h = page.get_size()
            pages.append({"page": pno + 1, "width": float(w), "height": float(h)})
            img = page.render(scale=OCR_PDF_SCALE).to_pil().convert("RGB")
            chunks += _ocr_lines(engine, np.array(img), pno + 1, OCR_PDF_SCALE, dropped=dropped)
    finally:
        pdf.close()
    return {"page_count": len(pages), "pages": pages, "chunks": chunks, "dropped": dropped, "engine": OCR_ENGINE}


def main(argv: list[str]) -> int:
    kind, path = argv[0], argv[1]
    filename = argv[2] if len(argv) > 2 else ""
    try:
        if kind == "pdf":
            out = parse_pdf(path)
        elif kind == "csv":
            out = parse_csv(path)
        elif kind == "xlsx":
            out = parse_xlsx(path)
        elif kind == "docx":
            out = parse_docx(path)
        elif kind == "html":
            out = parse_html(path)
        elif kind == "image":
            out = parse_image(path, filename)
        elif kind == "ocr-image":
            out = ocr_image(path)
        elif kind == "ocr-pdf":
            out = ocr_pdf(path)
        else:
            raise ValueError("unknown kind")
    except Exception as e:  # report a short, path-free message
        sys.stdout.write(json.dumps({"error": f"{type(e).__name__}: parser could not read the file"}))
        return 2
    for i, c in enumerate(out["chunks"]):
        c["seq"] = i
    out["parser_version"] = PARSER_VERSION
    sys.stdout.write(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
