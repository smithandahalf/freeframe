"""Screenplay PDFs read as Fountain (fork)."""
from apps.api.services.script_pdf import to_fountain

# What `pdftotext -layout` gives for a two-page screenplay PDF.
LAYOUT = "THE LONG NIGHT\n\n     Written by\n\n   Jane Doe\n\x0c                                                           2.\n\n1   INT. DINER - NIGHT\n\n\n    Rain against the glass. Maya waits, stirring cold\n    coffee.\n\n                          MAYA\n              You said you'd be here at nine.\n\n                          JOHN (CONT'D)\n                    (sitting)\n              Traffic on the bridge. It was a\n              nightmare.\n\n                                                 CUT TO:\n\n    EXT. PIER - DAY\n\n    BANG! A GUNSHOT echoes across the water.\n\n                          (MORE)\n\x0c"


def test_layout_reads_as_fountain():
    fountain, title = to_fountain(LAYOUT.split("\f"))
    assert title == "THE LONG NIGHT"
    assert "Author: Jane Doe" in fountain
    assert ".INT. DINER - NIGHT #1#" in fountain
    assert "Rain against the glass. Maya waits, stirring cold coffee." in fountain
    assert "@MAYA\nYou said you'd be here at nine." in fountain
    assert "@JOHN\n(sitting)\nTraffic on the bridge. It was a nightmare." in fountain
    assert "> CUT TO:" in fountain
    assert ".EXT. PIER - DAY" in fountain
    assert "MORE" not in fountain and "2." not in fountain
