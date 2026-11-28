"""Deterministic evidence extraction (SKU regex, label/column mapping, unit parsing).

Each candidate carries the exact quote and its offsets within a persisted chunk. The quote is always a
substring of the chunk text; ``verify_quote`` enforces that for every candidate, including LLM output.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable

from .normalize import (
    find_skus,
    normalize_country,
    normalize_length,
    normalize_mass,
    normalize_material,
    normalize_sku,
    normalize_text,
)

EXTRACTOR_VERSION = "dn-extract@1.0"

FIELD_PATHS = (
    "name",
    "description",
    "brand",
    "model_number",
    "materials",
    "dimensions.length",
    "dimensions.width",
    "dimensions.height",
    "dimensions.diameter",
    "mass",
    "country_of_origin",
    "manufacturing_country",
    "intended_use",
)

LABELS: list[tuple[re.Pattern, str]] = [
    (re.compile(r"^(sku|part (?:no|number)|item (?:no|number)|catalog(?:ue)? (?:no|number))\.?$", re.I), "sku"),
    (re.compile(r"^(product )?name$|^product$", re.I), "name"),
    (re.compile(r"^(description|summary|overview)$", re.I), "description"),
    (re.compile(r"^brand$", re.I), "brand"),
    (re.compile(r"^model( (no|number))?\.?$", re.I), "model_number"),
    (re.compile(r"^((body|primary|housing|casing) )?materials?( of construction)?$|^construction$", re.I), "materials"),
    (re.compile(r"^((overall|face[- ]to[- ]face) )?length$", re.I), "dimensions.length"),
    (re.compile(r"^width$", re.I), "dimensions.width"),
    (re.compile(r"^(overall )?height$", re.I), "dimensions.height"),
    (re.compile(r"^((nominal|outer|outside|port) )?(diameter|size|bore)$", re.I), "dimensions.diameter"),
    (re.compile(r"^((net|shipping|unit) )?(weight|mass)$", re.I), "mass"),
    (re.compile(r"^(country of origin|origin|coo|made in)$", re.I), "country_of_origin"),
    (re.compile(r"^(manufactured in|place of manufacture|manufacturing country)$", re.I), "manufacturing_country"),
    (re.compile(r"^(application|intended use|service|typical use)$", re.I), "intended_use"),
]

# OCR engines often drop the space between words ("Netweight"); a space-free variant of each label pattern is
# used only for OCR text (see map_label(..., ocr=True)) so typed sources keep the strict patterns.
LABELS_SQUASHED = [(re.compile(rx.pattern.replace("[- ]", "-?").replace(" ", ""), re.I), fp) for rx, fp in LABELS]

UNIT_SUFFIX = re.compile(r"[\s_(\[]+(mm|cm|m|in|inch|inches|kg|g|lb|lbs)[)\]]?\s*$", re.I)


def map_label(label: str, ocr: bool = False) -> tuple[str | None, str | None]:
    """Map a header/label to (field_path, unit hinted by the label)."""
    lab = re.sub(r"\s+", " ", label.replace("_", " ")).strip().rstrip(":").strip()
    unit = None
    m = UNIT_SUFFIX.search(lab)
    if m:
        unit = m.group(1).lower()
        lab = lab[: m.start()].strip()
    for rx, fp in LABELS:
        if rx.match(lab):
            return fp, unit
    if ocr:
        squashed = lab.replace(" ", "")
        for rx, fp in LABELS_SQUASHED:
            if rx.match(squashed):
                return fp, unit
    return None, None


NORMALIZERS: dict[str, Callable[..., dict | None]] = {
    "materials": lambda raw, u=None: normalize_material(raw),
    "dimensions.length": normalize_length,
    "dimensions.width": normalize_length,
    "dimensions.height": normalize_length,
    "dimensions.diameter": normalize_length,
    "mass": normalize_mass,
    "country_of_origin": lambda raw, u=None: normalize_country(raw),
    "manufacturing_country": lambda raw, u=None: normalize_country(raw),
}


def normalize_field(field_path: str, raw: str, unit_hint: str | None = None) -> dict | None:
    fn = NORMALIZERS.get(field_path)
    if fn is None:
        return normalize_text(raw)
    return fn(raw, unit_hint)


@dataclass
class ChunkView:
    id: str
    seq: int
    text: str
    page: int | None = None
    row: int | None = None
    column: str | None = None
    selector: str | None = None
    bbox: list | None = None


@dataclass
class RawCandidate:
    sku: str
    field_path: str
    raw: str
    normalized: Any
    chunk: ChunkView
    start: int
    end: int
    method: str
    model_version: str | None = None
    status: str = "candidate"
    extra: dict = field(default_factory=dict)

    @property
    def quote(self) -> str:
        return self.chunk.text[self.start : self.end]


def verify_quote(chunk_text: str, quote: str) -> tuple[int, int] | None:
    """Locate ``quote`` in chunk text (exact, then whitespace-normalised). None => reject the candidate."""
    if not quote or len(quote) > 2000:
        return None
    i = chunk_text.find(quote)
    if i >= 0:
        return i, i + len(quote)
    norm = re.sub(r"\s+", " ", quote).strip()
    i = chunk_text.find(norm)
    if i >= 0 and norm:
        return i, i + len(norm)
    return None


def _cand(sku, fp, raw_value, chunk: ChunkView, start, end, method, unit_hint=None) -> RawCandidate | None:
    if fp == "sku":
        return None
    norm = normalize_field(fp, raw_value, unit_hint)
    if norm is None:
        return None
    return RawCandidate(sku=sku, field_path=fp, raw=raw_value, normalized=norm, chunk=chunk, start=start, end=end, method=method)


# ------------------------------------------------------------------ HTML
SEL_SKU = re.compile(r'\[data-sku="([^"]+)"\]')


def extract_html(chunks: list[ChunkView]) -> tuple[list[RawCandidate], dict]:
    out: list[RawCandidate] = []
    names: dict[str, ChunkView] = {}
    described: set[str] = set()
    pending_label: tuple[str | None, str | None] = (None, None)
    for ch in chunks:
        m = SEL_SKU.search(ch.selector or "")
        sku = normalize_sku(m.group(1)) if m else None
        if sku is None:
            continue
        tag = (ch.column or "").lower()
        if tag == "dt" or tag == "th":
            pending_label = map_label(ch.text)
            continue
        if tag in ("dd", "td") and pending_label[0]:
            fp, unit = pending_label
            pending_label = (None, None)
            c = _cand(sku, fp, ch.text, ch, 0, len(ch.text), "rule:html-definition-list@1", unit)
            if c:
                out.append(c)
            continue
        if tag in ("h1", "h2", "h3") and sku not in names:
            # Heading like "P-100 Centrifugal Pump": name is the text after the SKU token
            text = ch.text
            skus = find_skus(text)
            if skus and skus[0] == sku:
                idx = re.search(re.escape(m.group(1)), text)
                start = idx.end() if idx else 0
                while start < len(text) and text[start] in " -–—:|":
                    start += 1
                if start < len(text):
                    names[sku] = ch
                    c = _cand(sku, "name", text[start:], ch, start, len(text), "rule:html-heading@1")
                    if c:
                        out.append(c)
            continue
        if tag == "p" and sku not in described and len(ch.text) > 20:
            described.add(sku)
            c = _cand(sku, "description", ch.text, ch, 0, len(ch.text), "rule:html-first-paragraph@1")
            if c:
                out.append(c)
    return out, {"skus": sorted({c.sku for c in out})}


# ------------------------------------------------------------------ PDF
KV_LINE = re.compile(r"^(?P<label>[A-Za-z][A-Za-z /()\-]{1,40}?)\s*:\s*(?P<value>.+)$")


def extract_pdf(chunks: list[ChunkView], default_sku: str | None = None) -> tuple[list[RawCandidate], dict]:
    """Key/value lines from a PDF text layer or from OCR line chunks (column == "ocr")."""
    out: list[RawCandidate] = []
    current: dict[int, str | None] = {}
    for ch in chunks:
        page = ch.page or 1
        m = KV_LINE.match(ch.text)
        if not m:
            continue
        is_ocr = ch.column == "ocr"
        fp, unit = map_label(m.group("label"), ocr=is_ocr)
        value = m.group("value").strip()
        if fp == "sku":
            skus = find_skus(value)
            current[page] = skus[0] if skus else None
            continue
        sku = current.get(page) or default_sku
        if not sku or not fp:
            continue
        start = m.start("value")
        c = _cand(sku, fp, value, ch, start, start + len(value), "rule:ocr-key-value@1" if is_ocr else "rule:pdf-key-value@1", unit)
        if c:
            out.append(c)
    return out, {"skus": sorted({c.sku for c in out})}


# ------------------------------------------------------------------ CSV / XLSX
def extract_table(chunks: list[ChunkView]) -> tuple[list[RawCandidate], dict]:
    out: list[RawCandidate] = []
    headers: dict[str, tuple[str | None, str | None]] = {}
    rows: dict[tuple[str, int], dict[str, ChunkView]] = {}
    for ch in chunks:
        sheet = (ch.selector or "").split("/")[0] if (ch.selector or "").startswith("sheet[") else ""
        if ch.row == 0:
            headers[f"{sheet}|{ch.column}"] = map_label(ch.column or "")
            continue
        if ch.row is None:
            continue
        rows.setdefault((sheet, ch.row), {})[ch.column or ""] = ch
    unresolved: list[dict] = []
    for (sheet, rno), cells in sorted(rows.items(), key=lambda kv: kv[0][1]):
        sku = None
        for col, ch in cells.items():
            fp, _ = headers.get(f"{sheet}|{col}", (None, None))
            if fp == "sku":
                skus = find_skus(ch.text)
                sku = skus[0] if skus else None
        if not sku:
            name_cell = next((c for col, c in cells.items() if headers.get(f"{sheet}|{col}", (None,))[0] == "name"), None)
            if name_cell:
                unresolved.append({"row": rno, "name": name_cell.text, "chunk_id": name_cell.id})
            continue
        for col, ch in cells.items():
            fp, unit = headers.get(f"{sheet}|{col}", (None, None))
            if not fp or fp == "sku":
                continue
            c = _cand(sku, fp, ch.text, ch, 0, len(ch.text), "rule:table-column-map@1", unit)
            if c:
                out.append(c)
    return out, {"skus": sorted({c.sku for c in out}), "rows_without_sku": unresolved}


# ------------------------------------------------------------------ DOCX / generic prose
def extract_generic(chunks: list[ChunkView]) -> tuple[list[RawCandidate], dict]:
    out: list[RawCandidate] = []
    for ch in chunks:
        m = KV_LINE.match(ch.text)
        if not m:
            continue
        fp, unit = map_label(m.group("label"))
        if not fp or fp == "sku":
            continue
        skus = find_skus(ch.text)
        if not skus:
            continue
        start = m.start("value")
        value = m.group("value")
        c = _cand(skus[0], fp, value, ch, start, start + len(value), "rule:generic-key-value@1", unit)
        if c:
            out.append(c)
    return out, {"skus": sorted({c.sku for c in out})}


def extract_image(chunks: list[ChunkView]) -> tuple[list[RawCandidate], dict]:
    """The image is linked to a SKU from its filename or, when OCR ran, from text printed in the image.
    OCR lines that look like "Label: value" become candidates with the OCR line as evidence (bbox in image pixels)."""
    name = [c for c in chunks if c.column == "filename"]
    ocr = [c for c in chunks if c.column == "ocr"]
    skus = find_skus(name[0].text) if name else []
    ocr_skus = [s for c in ocr for s in find_skus(c.text)]
    sku = (skus or ocr_skus or [None])[0]
    cands, _ = extract_pdf(ocr, default_sku=sku) if ocr else ([], {})
    return cands, {"skus": [sku] if sku else [], "image_for_sku": sku, "ocr_lines": len(ocr), "ocr_skus": sorted(set(ocr_skus))}


EXTRACTORS = {
    "html": extract_html,
    "pdf": extract_pdf,
    "csv": extract_table,
    "xlsx": extract_table,
    "docx": extract_generic,
    "image": extract_image,
}


def extract(kind: str, chunks: list[ChunkView]) -> tuple[list[RawCandidate], dict]:
    return EXTRACTORS.get(kind, extract_generic)(chunks)
