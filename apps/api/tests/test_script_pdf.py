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


def test_dual_dialogue_reads_as_two_speeches():
    page = (
        "\n    INT. CAR - NIGHT\n\n"
        "            MAYA                            JOHN\n"
        "     Where were you last night?      I was at my brother's,\n"
        "                                     I swear.\n\n"
        "    They stare.\n"
    )
    fountain, _ = to_fountain(["Title", page, ""])
    assert "@MAYA\nWhere were you last night?" in fountain
    assert "@JOHN ^\nI was at my brother's, I swear." in fountain
    assert "They stare." in fountain


def test_ocr_word_boxes_lay_out_like_the_page():
    from apps.api.services.script_pdf import tsv_to_layout

    head = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext"

    def w(block, line, left, top, text):
        return f"5\t1\t{block}\t1\t{line}\t1\t{left}\t{top}\t50\t30\t90\t{text}"

    tsv = "\n".join([
        head,
        w(1, 1, 300, 200, "INT."), w(1, 1, 400, 200, "DINER"),
        # Two lines down (a blank line between), a character cue 2.2 in further in.
        w(2, 1, 740, 267, "MAYA"),
        w(3, 1, 500, 300, "Hello."),
    ])
    lines = tsv_to_layout(tsv, dpi=200).split("\n")
    assert lines[0] == " " * 15 + "INT. DINER"
    assert lines[1] == ""
    assert lines[2] == " " * 37 + "MAYA"
    assert lines[3] == " " * 25 + "Hello."
