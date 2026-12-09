"""Custom fields and saved views (fork).

Value cleaning is plain Python; the filters are SQL over JSONB, so they run
against the real Postgres (`real_db`, rolled back afterwards).
"""
import uuid
from types import SimpleNamespace

import pytest

from apps.api.models.asset import Asset, AssetStatus, AssetType
from apps.api.models.metadata import AssetMetadata, FieldType, MetadataField
from apps.api.services.smart_filter import RuleError, apply_rules, clean_value, validate_rules


def _field(t, options=None, name="F"):
    return SimpleNamespace(field_type=t, options=options, name=name)


@pytest.mark.parametrize("t,options,raw,stored", [
    (FieldType.text, None, "  Scene 4 ", "Scene 4"),
    (FieldType.number, None, "12", 12),
    (FieldType.number, None, 2.5, 2.5),
    (FieldType.date, None, "2026-12-08T10:00:00Z", "2026-12-08"),
    (FieldType.boolean, None, False, False),
    (FieldType.select, ["A", "B"], "B", "B"),
    (FieldType.multi_select, ["A", "B"], ["B", "A", "B"], ["B", "A"]),
    (FieldType.url, None, "https://example.com/x", "https://example.com/x"),
    (FieldType.text, None, "", None),
    (FieldType.multi_select, ["A"], [], None),
])
def test_clean_value(t, options, raw, stored):
    assert clean_value(_field(t, options), raw) == stored


@pytest.mark.parametrize("t,options,raw", [
    (FieldType.number, None, "twelve"),
    (FieldType.number, None, True),
    (FieldType.date, None, "next week"),
    (FieldType.boolean, None, "yes"),
    (FieldType.select, ["A"], "C"),
    (FieldType.multi_select, ["A"], ["A", "C"]),
    (FieldType.url, None, "javascript:alert(1)"),
    (FieldType.text, None, 5),
])
def test_clean_value_refuses(t, options, raw):
    with pytest.raises(RuleError):
        clean_value(_field(t, options), raw)


def test_validate_rules_checks_fields_and_ops():
    with pytest.raises(RuleError):
        validate_rules({"conditions": [{"field": "status", "op": "explode", "value": 1}]}, {})
    with pytest.raises(RuleError):
        validate_rules({"conditions": [{"field": f"field:{uuid.uuid4()}", "op": "is", "value": 1}]}, {})
    with pytest.raises(RuleError):
        validate_rules({"match": "some", "conditions": []}, {})
    assert validate_rules({"status": "approved"}, {}) == {"status": "approved"}  # legacy kept


# ---------------------------------------------------------------- SQL (real Postgres)

def _setup(db):
    from apps.api.models.project import Project, ProjectType
    from apps.api.models.user import User
    u = User(email=f"sv-{uuid.uuid4()}@t.local", name="t")
    db.add(u); db.flush()
    p = Project(name="sv", project_type=ProjectType.personal, created_by=u.id)
    db.add(p); db.flush()
    fields = {
        "scene": MetadataField(project_id=p.id, name="Scene", field_type=FieldType.number),
        "shot": MetadataField(project_id=p.id, name="Shot type", field_type=FieldType.select, options=["Wide", "Close"]),
        "tags": MetadataField(project_id=p.id, name="Tags", field_type=FieldType.multi_select, options=["VFX", "Music"]),
        "due": MetadataField(project_id=p.id, name="Due", field_type=FieldType.date),
        "ok": MetadataField(project_id=p.id, name="Client OK", field_type=FieldType.boolean),
        "note": MetadataField(project_id=p.id, name="Note", field_type=FieldType.text),
    }
    for f in fields.values():
        db.add(f)
    db.flush()

    def asset(name, status=AssetStatus.draft, **values):
        a = Asset(project_id=p.id, name=name, asset_type=AssetType.video, created_by=u.id, status=status)
        db.add(a); db.flush()
        for key, v in values.items():
            db.add(AssetMetadata(asset_id=a.id, field_id=fields[key].id, value=v))
        db.flush()
        return a

    asset("A wide", scene=4, shot="Wide", tags=["VFX"], due="2026-12-01", ok=True, note="needs grade")
    asset("B close", status=AssetStatus.approved, scene=12, shot="Close", tags=["VFX", "Music"], due="2026-12-20", ok=False)
    asset("C bare")
    return p, {f.id: f for f in fields.values()}, fields


def _names(db, project, by_id, rules):
    q = db.query(Asset).filter(Asset.project_id == project.id)
    return sorted(a.name for a in apply_rules(q, validate_rules(rules, by_id), by_id).all())


def test_filters_on_custom_fields(real_db):
    p, by_id, f = _setup(real_db)
    fid = lambda k: f"field:{f[k].id}"
    cases = [
        ({"conditions": [{"field": fid("shot"), "op": "is", "value": "Wide"}]}, ["A wide"]),
        ({"conditions": [{"field": fid("shot"), "op": "is_not", "value": "Wide"}]}, ["B close", "C bare"]),
        ({"conditions": [{"field": fid("scene"), "op": "gt", "value": 5}]}, ["B close"]),
        ({"conditions": [{"field": fid("scene"), "op": "lt", "value": 5}]}, ["A wide"]),
        ({"conditions": [{"field": fid("tags"), "op": "contains", "value": "Music"}]}, ["B close"]),
        ({"conditions": [{"field": fid("due"), "op": "lt", "value": "2026-12-10"}]}, ["A wide"]),
        ({"conditions": [{"field": fid("ok"), "op": "is", "value": True}]}, ["A wide"]),
        ({"conditions": [{"field": fid("note"), "op": "contains", "value": "GRADE"}]}, ["A wide"]),
        ({"conditions": [{"field": fid("note"), "op": "is_empty"}]}, ["B close", "C bare"]),
        ({"conditions": [{"field": fid("scene"), "op": "is_set"}]}, ["A wide", "B close"]),
        ({"conditions": [{"field": "status", "op": "is", "value": "approved"}]}, ["B close"]),
        ({"conditions": [{"field": "name", "op": "contains", "value": "bare"}]}, ["C bare"]),
        ({"match": "any", "conditions": [
            {"field": fid("shot"), "op": "is", "value": "Wide"},
            {"field": "name", "op": "contains", "value": "bare"},
        ]}, ["A wide", "C bare"]),
        ({"match": "all", "conditions": [
            {"field": fid("tags"), "op": "contains", "value": "VFX"},
            {"field": fid("scene"), "op": "gt", "value": 10},
        ]}, ["B close"]),
        ({"status": "approved"}, ["B close"]),  # upstream's legacy format
    ]
    for rules, expected in cases:
        assert _names(real_db, p, by_id, rules) == expected, rules
