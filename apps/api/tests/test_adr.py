"""ADR list (fork)."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from apps.api.routers import adr


def test_numbers_follow_the_highest_on_the_cut():
    assert adr.next_number([]) == "ADR 001"
    assert adr.next_number(["ADR 004", "ADR 012", "pickup"]) == "ADR 013"


def _line(**kw):
    base = dict(number="", t_in=0.0, t_out=0.0, character="", actor="", line="", reason="", scene="",
                status="to_record", priority="normal", notes="", thumb_t=None)
    return SimpleNamespace(**{**base, **kw})


def test_marks_given_backwards_are_put_right_and_bad_values_refused():
    x = _line()
    adr.apply(x, adr.LineIn(t_in=12.5, t_out=10.0, character=" MAYA ", reason="performance"))
    assert (x.t_in, x.t_out, x.character, x.reason) == (10.0, 12.5, "MAYA", "performance")
    with pytest.raises(HTTPException):
        adr.apply(x, adr.LineIn(status="lost"))


def test_a_link_without_notes_hides_them():
    x = _line(id="1", notes="needs to be angrier")
    assert adr.row(x, private=False)["notes"] == ""
    assert adr.row(x)["notes"] == "needs to be angrier"


def test_csv_has_timecode():
    rows = [adr.row(_line(id="1", number="ADR 001", t_in=1.0, t_out=3.5, character="MAYA", line="Where were you?"))]
    text = adr.csv_text(rows, lambda t: f"T{t}")
    assert "ADR 001,T1.0,T3.5,2.5s,MAYA" in text
