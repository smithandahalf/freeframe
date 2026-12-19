"""Tracker exports (fork): Excel with thumbnails, and FileMaker packages."""
import io
import zipfile
import xml.etree.ElementTree as ET

import pytest

from apps.api.services import tracker_export as tx

VFX = {
    "import": {"fps": 24, "start_frame": 86400},
    "handles": 8,
    "columns": [{"key": "lens", "label": "Lens"}],
    "shots": [
        {"shot_id": "DDD_010", "reel": "R1", "record_in": 86400 + 48, "record_out": 86400 + 96, "handles": None,
         "description": "Sky replace", "status": "In progress", "vendor": "Pixel", "due_date": "2027-01-10",
         "notes": "", "extra": {"lens": "35mm"}, "still_t": 2.5, "hidden": False},
        {"shot_id": "DDD_020", "reel": "R1", "record_in": 86400 + 200, "record_out": 86400 + 210, "handles": 12,
         "description": "", "status": "", "vendor": "", "due_date": "", "notes": "", "extra": {}, "still_t": 8.8,
         "hidden": True},
    ],
}


def test_vfx_table_counts_frames_with_handles_and_skips_hidden():
    t = tx.vfx_table(VFX, "Cut - VFX list")
    assert len(t.rows) == 1
    row = dict(zip(t.columns, t.rows[0]))
    assert row["Shot"] == "DDD_010" and row["Record in"] == "01:00:02:00"
    assert row["Frames"] == 48 and row["Handles"] == 8 and row["Frames with handles"] == 64
    assert row["Lens"] == "35mm"
    assert t.thumb_times == [2.5]


def test_continuity_order_puts_omitted_back_where_the_script_had_them():
    rows = [
        {"key": "a", "script_index": 0, "seq": 1, "start": 0.0, "end": 10.0},
        {"key": "b", "script_index": 0, "seq": 2, "start": None, "end": None, "status": "omitted"},
        {"key": "c", "script_index": 0, "seq": 3, "start": 30.0, "end": 40.0},
        {"key": "d", "script_index": 0, "seq": 4, "start": 10.0, "end": 30.0},
        {"key": "r", "script_index": 1, "seq": 1, "start": None, "end": None},
    ]
    out = tx.order_continuity(rows)
    assert [r["key"] for r in out] == ["a", "b", "d", "c", "r"]
    assert out[3].get("_status") == "moved"


def test_filemaker_xml_has_fields_and_thumbnail_names():
    t = tx.vfx_table(VFX, "Cut - VFX list")
    root = ET.fromstring(tx.to_fmpxml(t, ["0001.jpg"]))
    ns = {"f": "http://www.filemaker.com/fmpxmlresult"}
    names = [f.get("NAME") for f in root.findall(".//f:METADATA/f:FIELD", ns)]
    assert names[0] == "Shot" and names[-1] == "Thumbnail file"
    cols = [c.find("f:DATA", ns).text for c in root.findall(".//f:ROW/f:COL", ns)]
    assert cols[0] == "DDD_010" and cols[-1] == "0001.jpg"


def _jpeg():
    Image = pytest.importorskip("PIL.Image")
    buf = io.BytesIO()
    Image.new("RGB", (480, 270), (40, 80, 120)).save(buf, "JPEG")
    return buf.getvalue()


def test_xlsx_has_a_picture_per_row():
    openpyxl = pytest.importorskip("openpyxl")
    t = tx.vfx_table(VFX, "Cut - VFX list")
    t.thumbs = [_jpeg()]
    wb = openpyxl.load_workbook(io.BytesIO(tx.to_xlsx(t, "1 row")))
    ws = wb.active
    assert ws.cell(row=3, column=1).value == "Thumbnail" and ws.cell(row=4, column=2).value == "DDD_010"
    with zipfile.ZipFile(io.BytesIO(tx.to_xlsx(t))) as z:
        assert any(n.startswith("xl/media/") for n in z.namelist())


def test_filemaker_zip_carries_xml_stills_workbook_and_steps():
    pytest.importorskip("openpyxl")
    t = tx.vfx_table(VFX, "Cut - VFX list")
    t.thumbs = [_jpeg()]
    with zipfile.ZipFile(io.BytesIO(tx.to_filemaker_zip(t))) as z:
        names = z.namelist()
    assert "Cut - VFX list/thumbnails/0001.jpg" in names
    assert "Cut - VFX list/Cut - VFX list.xml" in names
    assert "Cut - VFX list/Cut - VFX list.xlsx" in names
    assert "Cut - VFX list/Import into FileMaker.txt" in names


def test_export_and_link_continuity_routes_exist():
    from apps.api.routers import continuity, exports, tracker_links
    paths = {r.path for m in (continuity, exports, tracker_links) for r in m.router.routes}
    assert "/assets/{asset_id}/export/{kind}" in paths
    assert "/tl/{token}/export/{kind}" in paths
    assert "/tl/{token}/continuity" in paths
    assert "/assets/{asset_id}/continuity/history" in paths


def test_reel_timecode_is_each_reels_own_hour():
    from apps.api.services.aaf_import import reel_timecode

    vfx = {**VFX, "import": {"fps": 24, "start_frame": 86400, "reels": [{"reel": 2, "frame": 86400 + 24}]}}
    row = dict(zip(*[tx.vfx_table(vfx, "x").columns, tx.vfx_table(vfx, "x").rows[0]]))
    # Reel 2 starts a second in, so the shot's in (2 s in) is a second into reel 2.
    assert row["Reel TC in"] == "02:00:01:00" and row["Reel TC out"] == "02:00:03:00"
    assert reel_timecode(86400 + 10, [], 86400, 24) == "01:00:00:10"
    cue = tx.cue_table({"import": {"fps": 24, "start_frame": 86400, "reels": []},
                        "cues": [{"cue_number": "1M1", "record_in": 86400 + 48, "record_out": 86400 + 96}]}, "x")
    assert dict(zip(cue.columns, cue.rows[0]))["Reel TC in"] == "01:00:02:00"
