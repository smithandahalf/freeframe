"""Watermarked scripts (fork): a light grey name across the page is
whitened before OCR; type stays."""
import pytest

from apps.api.services import script_pdf


def test_light_grey_goes_and_black_type_stays(tmp_path):
    Image = pytest.importorskip("PIL.Image")
    p = tmp_path / "page.png"
    im = Image.new("L", (3, 1))
    im.putpixel((0, 0), 0)     # type
    im.putpixel((1, 0), 200)   # watermark grey
    im.putpixel((2, 0), 255)   # paper
    im.save(p)
    script_pdf.clear_watermark(str(p))
    out = Image.open(p)
    assert [out.getpixel((x, 0)) for x in range(3)] == [0, 255, 255]


def test_reading_with_claude_needs_the_key(monkeypatch):
    from fastapi import HTTPException

    from apps.api.routers import screenplays
    from apps.api.services import ai

    monkeypatch.setattr(ai, "enabled", lambda: False)
    with pytest.raises(HTTPException) as e:
        screenplays._pdf_to_fountain(b"%PDF-1.4 x", None, None, reader="claude")
    assert e.value.status_code == 409


def test_the_revision_line_at_the_top_of_a_page_goes():
    page = "\n".join([
        "Blue Rev. (3/12/26)                                         45.",
        "",
        "INT. DINER - NIGHT",
        "",
        "Maya waits.",
    ])
    fountain, _ = script_pdf.to_fountain([page])
    assert "Blue" not in fountain and "45." not in fountain
    assert "INT. DINER - NIGHT" in fountain and "Maya waits." in fountain
