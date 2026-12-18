"""Opticals (fork): effects and transitions on the picture, with the
settings that matter for the online."""
from apps.api.services import aaf_import as aaf


class _R:
    def __init__(self, n, d):
        self.numerator, self.denominator = n, d

    def __float__(self):
        return self.numerator / self.denominator


def test_labels_drop_avid_version_suffixes():
    assert aaf.fx_label("PaintResize_v2") == "Resize"
    assert aaf.fx_label("SBlend_v2") == "3D Warp"
    assert aaf.fx_label("Some New Effect_3") == "Some New Effect"


def test_resize_settings():
    s = aaf._fx_settings("PaintResize_v2", {"AFX_SCALE_X_U": _R(110, 1), "AFX_SCALE_Y_U": _R(110, 1)}, set())
    assert s == "Scale 110%"
    s = aaf._fx_settings("SBlend_v2", {"DVE_SCALE_ENABLED_U": False, "DVE_SCALE_X_U": _R(124, 1), "DVE_ROT_Y_U": _R(-720, 1)}, set())
    assert s == "Rotation Y -720°"


def test_speed_and_timewarp():
    assert aaf._fx_settings("Motion Control", {"SpeedRatio": _R(1001, 1250)}, set()) == "80.1%"
    assert aaf._fx_settings("Motion Control", {"SpeedRatio": _R(-1, 1)}, set()) == "Reverse 100%"
    s = aaf._fx_settings("Motion Control", {"SpeedRatio": _R(1, 2), "PARAM_SPEED_OFFSET_MAP_U": 0.0}, {"PARAM_SPEED_OFFSET_MAP_U"})
    assert s == "Timewarp · 50%"


def test_a_reframe_that_changes_nothing_is_no_optical():
    same = {f"AFX_SPATIAL_{a}_{b}": v for a, (n, d) in {
        "SOURCE_WID": (5120, 3), "FRAMING_WID": (5120, 3), "SOURCE_HEI": (960, 1), "FRAMING_HEI": (960, 1),
        "SOURCE_POSX": (-2560, 3), "FRAMING_POSX": (-2560, 3), "SOURCE_POSY": (-480, 1), "FRAMING_POSY": (-480, 1),
    }.items() for b, v in (("NUM", n), ("DEN", d))}
    assert aaf._fx_settings("SpatialAdapter", same, set()) is None
    zoomed = {**same, "AFX_SPATIAL_FRAMING_WID_NUM": 23296, "AFX_SPATIAL_FRAMING_WID_DEN": 15}
    assert aaf._fx_settings("SpatialAdapter", zoomed, set()).startswith("Zoom 109.9%")
