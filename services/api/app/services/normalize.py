"""Deterministic normalisation: units with Decimal, materials, ISO 3166 alpha-2 countries, SKUs.

Every normalised value keeps the raw string, the unit as found and the conversion method.
"""
from __future__ import annotations

import json
import re
import unicodedata
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

NORMALIZER_VERSION = "dn-normalize@1.0"

LENGTH_TO_MM = {
    "mm": Decimal("1"),
    "cm": Decimal("10"),
    "m": Decimal("1000"),
    "in": Decimal("25.4"),
}
MASS_TO_KG = {"kg": Decimal("1"), "g": Decimal("0.001"), "lb": Decimal("0.45359237")}
UNIT_ALIASES = {
    "millimeter": "mm", "millimeters": "mm", "millimetre": "mm", "millimetres": "mm", "mm": "mm",
    "centimeter": "cm", "centimeters": "cm", "cm": "cm",
    "meter": "m", "meters": "m", "metre": "m", "m": "m",
    "in": "in", "inch": "in", "inches": "in", '"': "in", "″": "in",
    "kg": "kg", "kgs": "kg", "kilogram": "kg", "kilograms": "kg",
    "g": "g", "gram": "g", "grams": "g",
    "lb": "lb", "lbs": "lb", "pound": "lb", "pounds": "lb",
}
QUANTITY_RE = re.compile(
    r"(?P<num>\d{1,7}(?:[.,]\d{1,6})?)\s*(?P<unit>millimet(?:er|re)s?|centimeters?|met(?:er|re)s?|inch(?:es)?|kilograms?|grams?|pounds?|kgs?|lbs?|mm|cm|in|kg|g|lb|m|\"|″)?(?![A-Za-z])",
    re.I,
)
UNIT_IN_HEADER = re.compile(r"[\s_(\[]+(mm|cm|m|in|inch|inches|kg|g|lb|lbs)[)\]]?\s*$", re.I)

COUNTRIES = {
    "canada": "CA", "united states": "US", "united states of america": "US", "usa": "US", "u.s.a.": "US",
    "mexico": "MX", "germany": "DE", "china": "CN", "people's republic of china": "CN", "japan": "JP",
    "italy": "IT", "france": "FR", "united kingdom": "GB", "uk": "GB", "india": "IN", "south korea": "KR",
    "republic of korea": "KR", "taiwan": "TW", "vietnam": "VN", "viet nam": "VN", "spain": "ES", "brazil": "BR",
}
ISO_ALPHA2 = set(COUNTRIES.values())

SKU_RE = re.compile(r"(?<![A-Za-z0-9-])([A-Z]{1,4}-\d{2,6}(?:-[A-Z0-9]{1,6})?)(?![A-Za-z0-9])")


def canonical_json(v: Any) -> str:
    return json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def normalize_sku(s: str) -> str:
    """Uppercase, unify dashes and whitespace. Meaningful suffixes (e.g. -SS, -B) are kept."""
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"[‐-―−]", "-", s)
    s = re.sub(r"\s+", "", s).upper()
    return s[:80]


def find_skus(text: str) -> list[str]:
    t = re.sub(r"[‐-―−]", "-", unicodedata.normalize("NFKC", text))
    return [normalize_sku(m) for m in SKU_RE.findall(t)]


def _dec(num: str) -> Decimal | None:
    try:
        return Decimal(num.replace(",", "."))
    except InvalidOperation:
        return None


def _fmt(d: Decimal, q: str) -> str:
    v = d.quantize(Decimal(q), rounding=ROUND_HALF_UP).normalize()
    s = format(v, "f")
    return s


def parse_quantity(text: str, default_unit: str | None = None) -> tuple[Decimal, str, str] | None:
    """Return (number, canonical unit, matched raw text) or None. Only the first quantity is used."""
    m = QUANTITY_RE.search(text)
    if not m:
        return None
    num = _dec(m.group("num"))
    if num is None:
        return None
    unit_raw = (m.group("unit") or "").lower()
    unit = UNIT_ALIASES.get(unit_raw) if unit_raw else (default_unit and UNIT_ALIASES.get(default_unit.lower()))
    if not unit:
        return None
    return num, unit, m.group(0).strip()


def normalize_length(raw: str, default_unit: str | None = None) -> dict | None:
    q = parse_quantity(raw, default_unit)
    if not q or q[1] not in LENGTH_TO_MM:
        return None
    num, unit, matched = q
    mm = num * LENGTH_TO_MM[unit]
    method = "identity" if unit == "mm" else f"{unit}→mm ×{LENGTH_TO_MM[unit]} (Decimal)"
    return {"value": _fmt(mm, "0.1"), "unit": "mm", "raw": matched, "raw_unit": unit, "method": method}


def normalize_mass(raw: str, default_unit: str | None = None) -> dict | None:
    q = parse_quantity(raw, default_unit)
    if not q or q[1] not in MASS_TO_KG:
        return None
    num, unit, matched = q
    kg = num * MASS_TO_KG[unit]
    method = "identity" if unit == "kg" else f"{unit}→kg ×{MASS_TO_KG[unit]} (Decimal)"
    return {"value": _fmt(kg, "0.001"), "unit": "kg", "raw": matched, "raw_unit": unit, "method": method}


def normalize_country(raw: str) -> dict | None:
    t = re.sub(r"^(made in|country of origin|origin)\s*[:\-]?\s*", "", raw.strip(), flags=re.I).strip(" .").lower()
    if t.upper() in ISO_ALPHA2 and len(t) == 2:
        return {"value": t.upper(), "raw": raw, "method": "iso3166-alpha2 exact"}
    code = COUNTRIES.get(t)
    if code:
        return {"value": code, "raw": raw, "method": "iso3166-alpha2 name lookup"}
    return None  # never guess a country


MATERIAL_PATTERNS = [
    (re.compile(r"(stainless(?: steel)?|\bss)\s*(?:aisi\s*|type\s*|grade\s*)?\(?\s*(?:aisi\s*)?(3\d\dL?)\)?", re.I), "stainless steel"),
    (re.compile(r"(?:aisi\s*)?(3\d\dL?)\s*stainless", re.I), "stainless steel"),
    (re.compile(r"ductile iron(?:\s*(?:astm\s*)?(a536[\w-]*))?", re.I), "ductile iron"),
    (re.compile(r"cast iron(?:\s*(?:astm\s*)?(a48[\w\s-]*))?", re.I), "cast iron"),
    (re.compile(r"(?:forged |lead-free )*brass(?:\s*(?:uns\s*)?(c\d{5}))?", re.I), "brass"),
    (re.compile(r"bronze(?:\s*(c\d{5}))?", re.I), "bronze"),
    (re.compile(r"carbon steel(?:\s*(a\d{3}[\w-]*))?", re.I), "carbon steel"),
    (re.compile(r"\bptfe\b", re.I), "ptfe"),
    (re.compile(r"\bepdm\b", re.I), "epdm"),
]


def normalize_material(raw: str) -> dict | None:
    for rx, name in MATERIAL_PATTERNS:
        m = rx.search(raw)
        if m:
            grade = None
            groups = [g for g in m.groups() if g]
            if name == "stainless steel":
                g = [x for x in groups if re.fullmatch(r"3\d\dL?", x, re.I)]
                grade = g[0].upper() if g else None
            elif groups:
                grade = re.sub(r"\s+", " ", groups[-1]).strip().upper() or None
            return {"value": [{"name": name, "grade": grade}], "raw": raw, "method": "material-pattern@1"}
    t = re.sub(r"\s+", " ", raw).strip()
    if 2 <= len(t) <= 80:
        return {"value": [{"name": t.lower(), "grade": None}], "raw": raw, "method": "material-verbatim"}
    return None


def normalize_text(raw: str) -> dict | None:
    t = re.sub(r"\s+", " ", raw).strip()
    if not t:
        return None
    return {"value": t, "raw": raw, "method": "whitespace-collapse"}


def comparable(field_path: str, normalized: Any) -> str:
    """Key used to decide whether two candidates agree (ignores raw text / conversion method)."""
    if normalized is None:
        return "null"
    v = normalized.get("value") if isinstance(normalized, dict) else normalized
    if field_path in ("name", "description", "intended_use", "brand", "model_number") and isinstance(v, str):
        v = re.sub(r"[^\w]+", " ", v.casefold()).strip()
    if isinstance(normalized, dict) and "unit" in normalized:
        v = {"value": v, "unit": normalized["unit"]}
    return canonical_json(v)
