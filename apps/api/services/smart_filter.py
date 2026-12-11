"""Saved views (smart collections) and custom-field values (fork).

A collection's `filter_rules` is

    {"match": "all" | "any",
     "conditions": [{"field": <field>, "op": <op>, "value": <value>}, ...]}

where <field> is a built-in ("status", "asset_type", "name", "rating") or
"field:<metadata field id>", and <op> one of is, is_not, contains, gt, lt,
is_set, is_empty (which ones make sense depends on the field). Rules saved by
the original upstream format ({"status": ..., "asset_type": ...,
"name_contains": ...}) still work.

Custom-field values are stored as plain JSON: a string (text, url, date as
YYYY-MM-DD, select), a number, a boolean, or a list of strings (multi_select).
`clean_value` is what every write goes through, so filters can rely on it.
"""
import json
import math
import re
import uuid
from datetime import date
from typing import Any

from sqlalchemy import Numeric, and_, cast, exists, literal, literal_column, not_, or_, select
from sqlalchemy.dialects.postgresql import JSONB

from ..models.asset import Asset
from ..models.metadata import AssetMetadata, FieldType, MetadataField

OPS = {"is", "is_not", "contains", "gt", "lt", "is_set", "is_empty"}
BUILTINS = {"status", "asset_type", "name", "rating"}
# Fork: when it was uploaded (in days ago: lt 7 = in the last week, gt 30 =
# more than a month ago) and how long it runs (seconds, any live version).
TIME_BUILTINS = {"uploaded_days", "duration"}
MAX_CONDITIONS = 20
MAX_TEXT = 2000


class RuleError(ValueError):
    """A filter rule or field value that cannot be used; the message says why."""


def clean_value(field: MetadataField, value: Any) -> Any:
    """The stored form of `value` for this field, or None to clear it."""
    if value is None or value == "" or value == []:
        return None
    t = field.field_type
    options = field.options or []
    if t in (FieldType.text, FieldType.url):
        if not isinstance(value, str):
            raise RuleError(f"{field.name} takes text")
        value = value.strip()
        if len(value) > MAX_TEXT:
            raise RuleError(f"{field.name} is limited to {MAX_TEXT} characters")
        if t == FieldType.url and value and not re.match(r"^https?://\S+$", value):
            raise RuleError(f"{field.name} must be a web address starting with http:// or https://")
        return value or None
    if t == FieldType.number:
        if isinstance(value, bool):
            raise RuleError(f"{field.name} takes a number")
        try:
            n = float(value)
        except (TypeError, ValueError):
            raise RuleError(f"{field.name} takes a number")
        if not math.isfinite(n):
            raise RuleError(f"{field.name} takes a number")
        return int(n) if n.is_integer() else n
    if t == FieldType.date:
        try:
            return date.fromisoformat(str(value)[:10]).isoformat()
        except ValueError:
            raise RuleError(f"{field.name} takes a date (YYYY-MM-DD)")
    if t == FieldType.boolean:
        if not isinstance(value, bool):
            raise RuleError(f"{field.name} is yes or no")
        return value
    if t == FieldType.select:
        if value not in options:
            raise RuleError(f"{value!r} is not one of {field.name}'s options")
        return value
    if t == FieldType.multi_select:
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            raise RuleError(f"{field.name} takes a list of options")
        bad = [v for v in value if v not in options]
        if bad:
            raise RuleError(f"{bad[0]!r} is not one of {field.name}'s options")
        return list(dict.fromkeys(value)) or None
    raise RuleError(f"{field.name} has an unknown type")


def _jsonb(v: Any):
    """`v` as a JSONB value in SQL. The JSONB type serialises the Python value
    itself (passing json.dumps output would encode it twice); JSON null is
    written out, since a None bind would mean SQL NULL."""
    if v is None:
        return literal_column("'null'::jsonb")
    return literal(v, type_=JSONB)


def _text_of(col):
    # The JSON value as text: 'abc' for "abc", '12.5' for 12.5.
    return col.op("#>>")(literal_column("'{}'::text[]"))


def _field_predicate(field: MetadataField, op: str, value: Any):
    """A condition on AssetMetadata.value for one custom field."""
    col = AssetMetadata.value
    t = field.field_type
    if op == "is":
        if t == FieldType.multi_select:
            return col.op("@>")(_jsonb([value]))
        if t == FieldType.boolean:
            return col == _jsonb(value in (True, 1, "true", "yes"))
        return col == _jsonb(clean_value(field, value))
    if op == "contains":
        if t == FieldType.multi_select:
            return col.op("@>")(_jsonb([value]))
        return _text_of(col).ilike(f"%{str(value)}%")
    if op in ("gt", "lt"):
        if t == FieldType.number:
            n = clean_value(field, value)
            num = cast(_text_of(col), Numeric)
            return num > n if op == "gt" else num < n
        if t == FieldType.date:
            d = clean_value(field, value)
            return _text_of(col) > d if op == "gt" else _text_of(col) < d
        raise RuleError(f"{field.name} cannot be compared with greater/less than")
    raise RuleError(f"Unknown condition {op!r}")


def _has_value(field_id: uuid.UUID, extra=None):
    conds = [
        AssetMetadata.asset_id == Asset.id,
        AssetMetadata.field_id == field_id,
        AssetMetadata.value.isnot(None),
        AssetMetadata.value != _jsonb(None),
    ]
    if extra is not None:
        conds.append(extra)
    return exists(select(AssetMetadata.id).where(and_(*conds)))


def _condition(cond: dict, fields: dict):
    if not isinstance(cond, dict):
        raise RuleError("Each condition must be an object")
    name, op, value = cond.get("field"), cond.get("op"), cond.get("value")
    if op not in OPS:
        raise RuleError(f"Unknown condition {op!r}")
    if name in TIME_BUILTINS:
        if op not in ("gt", "lt"):
            raise RuleError(f"{name} takes more than / less than")
        try:
            n = float(value)
        except (TypeError, ValueError):
            raise RuleError(f"{name} takes a number")
        if n < 0:
            raise RuleError(f"{name} takes a positive number")
        if name == "uploaded_days":
            from datetime import datetime, timedelta, timezone
            cutoff = datetime.now(timezone.utc) - timedelta(days=n)
            # Fewer days ago means newer.
            return Asset.created_at > cutoff if op == "lt" else Asset.created_at < cutoff
        from ..models.asset import AssetVersion, MediaFile
        dur = (
            select(MediaFile.id)
            .join(AssetVersion, AssetVersion.id == MediaFile.version_id)
            .where(AssetVersion.asset_id == Asset.id, AssetVersion.deleted_at.is_(None))
            .where(MediaFile.duration_seconds > n if op == "gt" else MediaFile.duration_seconds < n)
        )
        return exists(dur)
    if name in BUILTINS:
        col = {"status": Asset.status, "asset_type": Asset.asset_type,
               "name": Asset.name, "rating": Asset.rating}[name]
        if op == "is_set":
            return col.isnot(None)
        if op == "is_empty":
            return col.is_(None)
        if op == "is":
            return col == value
        if op == "is_not":
            return or_(col != value, col.is_(None))
        if op == "contains" and name == "name":
            from .search import escape_like
            return Asset.name.ilike(f"%{escape_like(str(value))}%")
        if op in ("gt", "lt") and name == "rating":
            try:
                n = float(value)
            except (TypeError, ValueError):
                raise RuleError("Rating takes a number")
            return col > n if op == "gt" else col < n
        raise RuleError(f"{name} does not support {op!r}")
    if isinstance(name, str) and name.startswith("field:"):
        try:
            fid = uuid.UUID(name[6:])
        except ValueError:
            raise RuleError("Unknown field")
        field = fields.get(fid)
        if field is None:
            raise RuleError("A condition uses a field that no longer exists")
        if op == "is_set":
            return _has_value(fid)
        if op == "is_empty":
            return not_(_has_value(fid))
        if op == "is_not":
            return not_(_has_value(fid, _field_predicate(field, "is", value)))
        return _has_value(fid, _field_predicate(field, op, value))
    raise RuleError(f"Unknown field {name!r}")


def validate_rules(rules: dict | None, fields: dict) -> dict:
    """The rules as stored, after checking every condition can be applied."""
    rules = rules or {}
    if "conditions" not in rules:
        return rules  # legacy or empty
    if rules.get("match", "all") not in ("all", "any"):
        raise RuleError("match must be 'all' or 'any'")
    conds = rules.get("conditions") or []
    if not isinstance(conds, list) or len(conds) > MAX_CONDITIONS:
        raise RuleError(f"Up to {MAX_CONDITIONS} conditions")
    for c in conds:
        _condition(c, fields)
    return {"match": rules.get("match", "all"), "conditions": conds}


def apply_rules(query, rules: dict | None, fields: dict):
    """`query` (over Asset) narrowed by the rules."""
    rules = rules or {}
    if "conditions" in rules:
        parts = [_condition(c, fields) for c in rules.get("conditions") or []]
        if parts:
            query = query.filter(or_(*parts) if rules.get("match") == "any" else and_(*parts))
        return query
    # Upstream's original format.
    if "status" in rules:
        query = query.filter(Asset.status == rules["status"])
    if "asset_type" in rules:
        query = query.filter(Asset.asset_type == rules["asset_type"])
    if "name_contains" in rules:
        from .search import escape_like
        query = query.filter(Asset.name.ilike(f"%{escape_like(str(rules['name_contains']))}%"))
    return query
