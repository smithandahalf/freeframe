"""Recuts and stacking keep people's work (fork)."""
from apps.api.routers.editorial import hidden_places, remap_hidden


def test_a_hidden_shot_stays_hidden_where_the_recut_moved_it():
    old = [{"in": 100, "text": "AB_010"}, {"in": 200, "text": "AB_020"}, {"in": 300, "text": "AB_020"}]
    keys = hidden_places(old, [300])          # the second place AB_020 is cut in
    new = [{"in": 50, "text": "AB_020"}, {"in": 120, "text": "AB_010"}, {"in": 400, "text": "AB_020"}]
    assert remap_hidden(new, keys) == [400]


def test_nothing_hidden_stays_nothing():
    assert remap_hidden([{"in": 1, "text": "X"}], hidden_places([], [])) == []
