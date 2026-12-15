"""Stacked cuts take the new cut's name (fork)."""
from apps.api.services.asset_names import name_from_file


def test_the_name_is_the_file_without_its_extension():
    assert name_from_file("DDD_LP_WIP_v261214.mov") == "DDD_LP_WIP_v261214"
    assert name_from_file("reel 2.final.mxf") == "reel 2.final"
    assert name_from_file("no_extension") == "no_extension"
    assert len(name_from_file("x" * 400 + ".mov")) == 255
