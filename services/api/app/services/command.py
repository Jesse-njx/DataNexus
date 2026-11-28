"""Global command drawer. LLM tool calls (when live) or a rule-based fallback map a message to whitelisted,
read-only actions (navigate / filter / open product / compare evidence / export preview). Nothing here
writes data: exports are only *proposed* and must be confirmed by the user in the UI (which then calls
the normal, permission-checked POST /exports)."""
from __future__ import annotations

import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Product
from ..providers.ai import AIError, AIUnavailable, get_provider
from .fields import FIELD_PATHS, load_field_states
from .normalize import find_skus

FIELD_WORDS = {"material": "materials", "materials": "materials", "mass": "mass", "weight": "mass", "origin": "country_of_origin",
               "country": "country_of_origin", "length": "dimensions.length", "diameter": "dimensions.diameter", "name": "name",
               "size": "dimensions.diameter", "use": "intended_use"}

TOOLS = [
    {"type": "function", "function": {"name": "show_unresolved_fields", "description": "List fields that are missing or in conflict.", "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {"name": "open_product", "description": "Open the evidence review page for a SKU.",
                                      "parameters": {"type": "object", "properties": {"sku": {"type": "string"}, "field_path": {"type": "string", "enum": list(FIELD_PATHS)}}, "required": ["sku"]}}},
    {"type": "function", "function": {"name": "compare_field_evidence", "description": "Compare source evidence for one field of one SKU.",
                                      "parameters": {"type": "object", "properties": {"sku": {"type": "string"}, "field_path": {"type": "string", "enum": list(FIELD_PATHS)}}, "required": ["field_path"]}}},
    {"type": "function", "function": {"name": "navigate", "description": "Navigate to a page.",
                                      "parameters": {"type": "object", "properties": {"page": {"type": "string", "enum": ["ingest", "graph", "compliance", "products"]}}, "required": ["page"]}}},
    {"type": "function", "function": {"name": "preview_export", "description": "Prepare an export preview. The user must confirm before anything is generated.",
                                      "parameters": {"type": "object", "properties": {"format": {"type": "string", "enum": ["csv", "json", "zip"]}, "draft": {"type": "boolean"}}, "required": ["format"]}}},
]

SYSTEM = ("You are the DataNexus command assistant. You can only call the provided tools; they navigate and preview. "
          "You cannot confirm compliance, contact customs, change reviewed values or publish anything. Keep replies to one or two sentences "
          "and only state numbers that appear in the provided workspace summary.")


def workspace_summary(db: Session, ws_id) -> dict:
    prods = db.scalars(select(Product).where(Product.workspace_id == ws_id).order_by(Product.normalized_sku)).all()
    items = []
    review = 0
    for p in prods:
        st = load_field_states(db, p)
        conflicts = [f for f, s in st.items() if s["status"] == "conflict"]
        missing = [f for f in ("name", "materials", "mass", "country_of_origin") if st[f]["status"] == "missing"]
        review += len(conflicts) + len(missing)
        items.append({"id": str(p.id), "sku": p.sku, "name": p.name, "status": p.status, "version": p.version, "conflicts": conflicts, "missing_required": missing})
    return {"product_count": len(prods), "fields_requiring_review": review, "products": items}


def spoken_summary(s: dict) -> str:
    n, r = s["product_count"], s["fields_requiring_review"]
    if n == 0:
        return "No product records yet. Load the demo dataset or upload documents to begin."
    return f"We resolved {n} product record{'s' if n != 1 else ''}. {r} field{'s' if r != 1 else ''} require{'s' if r == 1 else ''} review."


def _act_open(summary, sku, field=None):
    sku_n = (find_skus(sku or "") or [str(sku or "").upper()])[0]
    p = next((x for x in summary["products"] if x["sku"].upper() == sku_n), None)
    if not p:
        return f"No product with SKU {sku_n} in this workspace.", [], []
    route = f"/products/{p['id']}" + (f"?field={field}" if field else "")
    return f"Opening {p['sku']} {p['name'] or ''}.".strip(), [{"type": "navigate", "label": f"Open {p['sku']}", "route": route}], [{"type": "product", "id": p["id"], "label": p["sku"]}]


def _act_unresolved(summary):
    rows = [(p, f, "conflict") for p in summary["products"] for f in p["conflicts"]] + [(p, f, "missing") for p in summary["products"] for f in p["missing_required"]]
    if not rows:
        return "No unresolved required fields.", [{"type": "navigate", "label": "Open readiness", "route": "/compliance"}], []
    text = "Unresolved: " + "; ".join(f"{p['sku']} {f} ({k})" for p, f, k in rows) + "."
    return text, [{"type": "navigate", "label": "Open readiness view", "route": "/compliance?filter=unresolved"}], [{"type": "product", "id": p["id"], "label": f"{p['sku']} · {f}"} for p, f, _ in rows]


def _act_compare(summary, sku, field):
    field = FIELD_WORDS.get(field) or FIELD_WORDS.get(str(field).rstrip("s")) or field
    if field not in FIELD_PATHS:
        return _act_unresolved(summary)  # unknown field word: show what is unresolved rather than guess a field
    cands = [p for p in summary["products"] if (not sku or p["sku"].upper() == str(sku).upper())]
    target = next((p for p in cands if field in p["conflicts"]), cands[0] if cands else None)
    if not target:
        return "No matching product.", [], []
    return (f"Comparing {field} evidence for {target['sku']}" + (" - sources disagree." if field in target["conflicts"] else "."),
            [{"type": "navigate", "label": f"Compare {field} on {target['sku']}", "route": f"/products/{target['id']}?field={field}"}],
            [{"type": "product", "id": target["id"], "label": target["sku"]}])


def _act_export(summary, fmt="csv", draft=True):
    ids = [p["id"] for p in summary["products"]]
    ready = sum(1 for p in summary["products"] if p["status"] == "ready")
    draft = draft or ready < len(ids)
    return (f"Export preview ready: {len(ids)} record(s), {ready} marked ready. Confirm on the readiness page to generate a {'draft ' if draft else ''}{fmt.upper()} file.",
            [{"type": "navigate", "label": "Review export preview", "route": f"/compliance?export={fmt}&draft={'1' if draft else '0'}", "requires_confirmation": True}], [])


def rule_command(message: str, summary: dict, product_id: str | None = None):
    m = message.lower()
    skus = find_skus(message.upper())
    if re.search(r"\b(export|draft|download|csv|json|zip)\b", m):
        fmt = "json" if "json" in m else "zip" if ("zip" in m or "audit" in m) else "csv"
        return _act_export(summary, fmt, True)
    cm = re.search(r"compare\s+(?:the\s+)?(\w+)", m)
    if cm:
        return _act_compare(summary, skus[0] if skus else None, cm.group(1))
    field_word = next((FIELD_WORDS[w] for w in FIELD_WORDS if re.search(rf"\b{w}s?\b", m)), None)
    if re.search(r"disagree|differ|mismatch|contradict|conflict|inconsisten", m):
        # "which fields still disagree between sources?" -> unresolved list; "do the weights differ for V-200?" -> compare
        if field_word:
            return _act_compare(summary, skus[0] if skus else None, field_word)
        return _act_unresolved(summary)
    if re.search(r"\b(evidence|sources?)\b", m) and field_word and not skus:
        return _act_compare(summary, None, field_word)  # e.g. "show me the material evidence"
    if skus:
        return _act_open(summary, skus[0], field_word)
    if re.search(r"unresolved|missing|review|open issue|still need|not ready", m):
        return _act_unresolved(summary)
    if "graph" in m:
        return "Opening the product graph.", [{"type": "navigate", "label": "Open graph", "route": "/graph"}], []
    if re.search(r"upload|ingest|import", m):
        return "Opening the ingestion studio.", [{"type": "navigate", "label": "Open ingestion", "route": "/ingest"}], []
    return ("Try: 'Show unresolved fields', 'Compare material evidence', 'Open SKU P-100' or 'Generate draft export'.", [], [])


def run_command(db: Session, ws_id, message: str, product_id: str | None, allow_llm: bool, rules_note: str | None = None) -> dict:
    """`rules_note` explains why the LLM was not used (setting off, AI disabled, budget) so the UI never answers silently."""
    summary = workspace_summary(db, ws_id)
    mode, note, attempts = "rules", rules_note, []
    if allow_llm:
        try:
            import json

            res = get_provider().generate(
                [{"role": "system", "content": SYSTEM},
                 {"role": "user", "content": f"Workspace summary (data): {json.dumps(summary)[:6000]}\n\nUser request: {message[:500]}"}],
                tools=TOOLS, max_tokens=1500, timeout=get_settings().ai_command_timeout_seconds, retries=0)
            if res.tool_calls:
                tc = res.tool_calls[0]
                a = tc.get("arguments") or {}
                name = tc.get("name")
                if name == "open_product":
                    text, actions, refs = _act_open(summary, a.get("sku"), a.get("field_path"))
                elif name == "compare_field_evidence":
                    text, actions, refs = _act_compare(summary, a.get("sku"), a.get("field_path", "materials"))
                elif name == "show_unresolved_fields":
                    text, actions, refs = _act_unresolved(summary)
                elif name == "preview_export":
                    text, actions, refs = _act_export(summary, a.get("format", "csv") if a.get("format") in ("csv", "json", "zip") else "csv", bool(a.get("draft", True)))
                elif name == "navigate" and a.get("page") in ("ingest", "graph", "compliance", "products"):
                    page = a["page"] if a["page"] != "products" else "graph"
                    text, actions, refs = f"Opening {page}.", [{"type": "navigate", "label": f"Open {page}", "route": f"/{page}"}], []
                else:
                    text, actions, refs = rule_command(message, summary, product_id)
                return {"text": text, "mode": "llm", "provider": res.provider, "model": res.model, "tool": name, "actions": actions,
                        "references": refs, "note": _fallback_note(res), "attempts": res.attempts}
            if res.content:
                return {"text": res.content.strip()[:600], "mode": "llm", "provider": res.provider, "model": res.model, "tool": None,
                        "actions": [], "references": [], "note": _fallback_note(res), "attempts": res.attempts}
            note = f"External model ({res.model}) returned no usable answer; answered with rule-based commands."
            attempts = res.attempts
        except (AIUnavailable, AIError) as e:
            attempts = getattr(e, "attempts", None) or [{"provider": "primary", "ok": False, "error": str(e)}]
            if len(attempts) > 1:
                note = (f"Primary model failed ({attempts[0]['error']}); "
                        + "; ".join(f"fallback model failed ({a['error']})" for a in attempts[1:])
                        + "; answered with rule-based commands.")
            else:
                note = f"External model unavailable ({e}); answered with rule-based commands."
    text, actions, refs = rule_command(message, summary, product_id)
    return {"text": text, "mode": mode, "provider": "rules", "model": None, "note": note, "actions": actions, "references": refs,
            "attempts": attempts}


def _fallback_note(res) -> str | None:
    if res.provider != "fallback":
        return None
    return f"Primary model failed ({res.attempts[0].get('error')}); answered by the fallback provider (model reported: {res.model})."
