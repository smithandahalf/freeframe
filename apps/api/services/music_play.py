"""How a cue plays in the cut (fork): its pieces of music, each where it
plays, where in the music file it starts, its fades and its level, for the
music strip in the quick look and the cue sheet."""
from __future__ import annotations

from typing import Optional


def pieces(uses: list[dict], music_tracks: set[str], source: str, rec_in: int, rec_out: int, fps: int) -> list[dict]:
    """The cue's pieces in record order. A piece on two tracks at once (a
    stereo pair laid on two mono tracks, a reverb send) plays once."""
    fps = max(1, int(fps or 24))
    out: list[dict] = []
    seen: set = set()
    for u in sorted(uses or [], key=lambda u: (int(u["in"]), str(u.get("track")))):
        if u.get("track") not in music_tracks or u.get("source") != source:
            continue
        a, b = max(int(u["in"]), rec_in), min(int(u["out"]), rec_out)
        if b <= a:
            continue
        sec = u.get("src_sec")
        key = (a, b, round(float(sec), 2) if sec is not None else None)
        if key in seen:
            continue
        seen.add(key)
        lead = a - int(u["in"])
        curve = [[round(float(t) - lead, 2), float(v)] for t, v in (u.get("curve") or [])]
        out.append({
            "in": a,
            "out": b,
            # Seconds into the music file at this piece's first frame.
            "sec": round(float(sec) + lead / fps, 4) if sec is not None else None,
            # Fades only where the use itself starts or ends inside the cue.
            "fade_in": int(u.get("fade_in") or 0) if int(u["in"]) >= rec_in else 0,
            "fade_out": int(u.get("fade_out") or 0) if int(u["out"]) <= rec_out else 0,
            "gain": float(u.get("gain") or 1.0),
            "curve": curve,
            "track": u.get("track"),
        })
    return out


def source_info(uses: list[dict], source: str) -> dict:
    """What the AAF says about the music itself, to check an uploaded file
    against: its length in seconds and its start timecode."""
    for u in uses or []:
        if u.get("source") == source and (u.get("src_len") or u.get("src_tc")):
            return {"length": u.get("src_len"), "tc": u.get("src_tc")}
    return {"length": None, "tc": None}


def placed(ps: list[dict]) -> bool:
    """Whether the import knew where in the music each piece starts (an AAF
    imported before this was read doesn't)."""
    return bool(ps) and all(p.get("sec") is not None for p in ps)
