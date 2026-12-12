"""Titles import from scrappy documents (fork)."""
import io
import zipfile

import pytest

from apps.api.routers.titles import plain_sections
from apps.api.services import doc_text


def _zip(files: dict) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


def test_word_paragraphs_and_tables():
    W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    xml = f"""<w:document {W}><w:body>
      <w:p><w:r><w:t>OPENING TITLES</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Directed by</w:t></w:r></w:p></w:tc>
                   <w:tc><w:p><w:r><w:t>Ana López</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>"""
    text = doc_text.file_text("credits.docx", _zip({"word/document.xml": xml}))
    assert text == "OPENING TITLES\nDirected by | Ana López"


def test_spreadsheet_rows():
    S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    shared = f'<sst {S}><si><t>Role</t></si><si><t>Name</t></si><si><t>Gaffer</t></si><si><t>Sam Ng</t></si></sst>'
    sheet = f"""<worksheet {S}><sheetData>
      <row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row>
      <row><c t="s"><v>2</v></c><c t="s"><v>3</v></c></row>
    </sheetData></worksheet>"""
    text = doc_text.file_text("c.xlsx", _zip({"xl/sharedStrings.xml": shared, "xl/worksheets/sheet1.xml": sheet}))
    assert text == "Role | Name\nGaffer | Sam Ng"


def test_csv_and_old_formats():
    assert doc_text.file_text("c.csv", b"Role,Name\nEditor,Kim Park\n") == "Role | Name\nEditor | Kim Park"
    with pytest.raises(doc_text.DocTextError):
        doc_text.file_text("c.xls", b"\xd0\xcf")


def test_google_links_become_exports():
    assert doc_text.google_export_url("https://docs.google.com/document/d/abc_1/edit") == \
        "https://docs.google.com/document/d/abc_1/export?format=txt"
    assert doc_text.google_export_url("https://docs.google.com/spreadsheets/d/XY/edit#gid=42") == \
        "https://docs.google.com/spreadsheets/d/XY/export?format=csv&gid=42"
    with pytest.raises(doc_text.DocTextError):
        doc_text.google_export_url("https://example.com/x")


def test_without_ai_role_lines_are_read_as_they_are():
    out = plain_sections("END CREDITS\nGaffer: Sam Ng\nGrips | Al, Bo\nnotes to self")
    assert [(s["name"], [(i["role"], i["names"]) for i in s["items"]]) for s in out] == [
        ("END CREDITS", [("Gaffer", ["Sam Ng"]), ("Grips", ["Al", "Bo"])]),
    ]
