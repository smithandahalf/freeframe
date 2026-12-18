"""A turnover timeline (fork): the cut's picture collapsed the way an editor
sends it out. Where one shot fills the frame, it goes on V1. Where layers
make the picture (a key, an AniMatte, a split screen, a superimpose, an
effect over the tracks below), that stretch keeps its tracks as they were,
V1 up to the top layer, so the layers and what they reference stay as cut.
VFX comps already cut in go on a track of their own above everything, with
the plates they were made from left underneath.

`layout()` works on the picture the import keeps (services/aaf_import:
EditData.picture and .opticals) and is shared by the multitrack EDL here
and the AAF export (services/turnover_aaf).
"""
from __future__ import annotations

import io
import re
import zipfile
from typing import Optional

#: Effects that let lower tracks show through: a stretch with one of these
#: on top keeps its layers.
LAYERING = {"Matte Key", "Matte Key (3D)", "AniMatte", "Luma Key", "Superimpose", "Picture-in-Picture", "3D Warp",
            "Mask", "Submaster", "Paint", "Blur", "Chroma Key", "SpectraMatte", "Dip to Color"}

_SCALE = re.compile(r"Scale (\d+(?:\.\d+)?)")


def _layer(track: str) -> int:
    m = re.search(r"(\d+)", track or "")
    return int(m.group(1)) if m else 1


def _layers_through(fx: list[dict]) -> bool:
    """Whether a clip's effects let the tracks under it show."""
    for f in fx or []:
        if f.get("label") in LAYERING:
            return True
        m = _SCALE.search(f.get("settings") or "")
        if m and f.get("label") in ("Resize", "Reframe") and float(m.group(1)) < 99.5:
            return True
    return False


def comp_shots(shots: list[dict], vfx_tracks: set[str]) -> list[str]:
    ids = []
    for s in shots or []:
        if s.get("track") in vfx_tracks:
            sid = ((s.get("text") or "").strip().split("\n", 1)[0] or "").upper()
            if sid:
                ids.append(sid)
    return ids


def _is_comp(p: dict, ids: list[str]) -> bool:
    name = (p.get("clip") or p.get("file") or "").upper()
    if not name:
        return False
    return any(name.startswith(i) for i in ids) or bool(re.search(r"(^|[_ .-])COMP([_ .-]|$)", name))


def layout(picture: list[dict], opticals: list[dict], tracks: list[dict], shots: list[dict], fps: int) -> dict:
    """{"tracks": [{"name": "V1", "events": [...]}, ...], "layered": n stretches,
    "comps": n}. An event: {"in", "out", "kind": "clip"|"effect"|"comp",
    "from_track", "row" (the picture or optical row it came from), "src"
    (source frame at its in, for a clip), "fx" (labels and settings),
    "dissolve" (frames, into it), "row_in"}."""
    seen = {t["name"] for t in tracks or [] if t.get("kind") == "picture" and not t.get("vfx") and not t.get("muted")}
    vfx_tracks = {t["name"] for t in tracks or [] if t.get("vfx")}
    ids = comp_shots(shots, vfx_tracks)
    rows = [p for p in picture or [] if (not seen or p.get("track") in seen) and int(p["out"]) > int(p["in"])]
    # Clips keyed or warped over the tracks below (fork: "over") are the
    # fill of an effect piece; the piece itself is what's laid out.
    fills = {(p["track"], int(p["in"])): p for p in rows if p.get("over")}
    pic = [p for p in rows if not p.get("over")]
    comps = [p for p in pic if _is_comp(p, ids)]
    plain = [p for p in pic if not _is_comp(p, ids)]
    over_comps = [p for p in fills.values() if _is_comp(p, ids)]
    fx_of: dict = {}
    effects: list[dict] = []
    # The reframe most clips share is the show's extraction, not an optical
    # (as the Opticals list): left out of the notes.
    framings: dict = {}
    for o in opticals or []:
        for f in o.get("fx") or []:
            if f.get("label") == "Reframe":
                framings[f.get("settings") or ""] = framings.get(f.get("settings") or "", 0) + 1
    standard = max(framings.items(), key=lambda kv: kv[1])[0] if framings else None
    for o in opticals or []:
        if o.get("kind") == "clip":
            fx_of[(o.get("track"), int(o["in"]))] = [
                f for f in o.get("fx") or [] if not (f.get("label") == "Reframe" and (f.get("settings") or "") == standard)]
        elif o.get("kind") == "effect" and (not seen or o.get("track") in seen):
            effects.append(o)
    pieces = [{"kind": "clip", "row": p, "track": p["track"], "in": int(p["in"]), "out": int(p["out"])} for p in plain]
    comp_keys = {(p["track"], int(p["in"])) for p in over_comps}
    pieces += [{"kind": "effect", "row": o, "track": o["track"], "in": int(o["in"]), "out": int(o["out"]),
                "fill": fills.get((o["track"], int(o["in"])))}
               for o in effects if (o["track"], int(o["in"])) not in comp_keys]
    # A comp warped over the picture below keeps that stretch's tracks as
    # they were, so what it's laid over is still there when it moves up.
    comp_spans = [(int(p["in"]), int(p["out"])) for p in over_comps]
    edges = sorted({x["in"] for x in pieces} | {x["out"] for x in pieces})

    def fx(piece: dict) -> list[dict]:
        if piece["kind"] == "effect":
            return piece["row"].get("fx") or []
        return fx_of.get((piece["track"], piece["in"])) or []

    out: dict[int, list[dict]] = {}
    layered = 0
    was_layered = False
    for a, b in zip(edges, edges[1:]):
        on = [x for x in pieces if x["in"] <= a < x["out"]]
        if not on:
            was_layered = False
            continue
        # Per track the one that started last (a dissolve's incoming clip).
        top_by_track: dict[int, dict] = {}
        for x in on:
            n = _layer(x["track"])
            if n not in top_by_track or x["in"] > top_by_track[n]["in"]:
                top_by_track[n] = x
        top_n = max(top_by_track)
        top = top_by_track[top_n]
        through = (top["kind"] == "effect" or _layers_through(fx(top))
                   or any(ca <= a < cb for ca, cb in comp_spans))
        if through:
            if not was_layered:
                layered += 1
            for n, x in top_by_track.items():
                out.setdefault(n, []).append(_event(x, a, b, fps, fx(x)))
        else:
            out.setdefault(1, []).append(_event(top, a, b, fps, fx(top)))
        was_layered = through

    top_track = max(out) if out else 1
    comp_events = [_event({"kind": "comp", "row": p, "track": p["track"], "in": int(p["in"]), "out": int(p["out"])},
                          int(p["in"]), int(p["out"]), fps,
                          fx_of.get((p["track"], int(p["in"]))) or
                          next((o.get("fx") or [] for o in effects if (o["track"], int(o["in"])) == (p["track"], int(p["in"]))), []))
                   for p in sorted(comps + over_comps, key=lambda p: int(p["in"]))]
    for e in comp_events:
        e["over"] = bool(e["row"].get("over"))
    result = []
    for n in range(1, top_track + 1):
        result.append({"name": f"V{n}", "events": _merge(out.get(n, []))})
    if comp_events:
        result.append({"name": f"V{top_track + 1}", "events": _merge(comp_events), "vfx": True})
    _dissolves(result)
    return {"tracks": result, "layered": layered, "comps": len(comps) + len(over_comps), "fps": fps}


def _event(piece: dict, a: int, b: int, fps: int, fx: list[dict]) -> dict:
    row = piece["row"]
    src = None
    if piece["kind"] != "effect" and row.get("src") is not None:
        speed = float(row.get("speed") or 1.0)
        ratio = float(row.get("src_fps") or fps) / float(fps or 24)
        src = float(row["src"]) + (a - int(row["in"])) * speed * ratio
    fill = piece.get("fill")
    if fill is not None and fill.get("src") is not None:
        speed = float(fill.get("speed") or 1.0)
        ratio = float(fill.get("src_fps") or fps) / float(fps or 24)
        src = float(fill["src"]) + (a - int(fill["in"])) * speed * ratio
    return {"in": a, "out": b, "kind": piece["kind"], "from_track": piece["track"], "row": row, "row_in": int(row["in"]),
            "src": src, "fx": fx, "fill": fill}


def _merge(events: list[dict]) -> list[dict]:
    """Stretches of the same piece, one after another, as one event."""
    merged: list[dict] = []
    for e in events:
        last = merged[-1] if merged else None
        if last and last["row"] is e["row"] and last["out"] == e["in"]:
            last["out"] = e["out"]
        else:
            merged.append(dict(e))
    return merged


def _dissolves(result: list[dict]) -> None:
    """A dissolve into an event: the clip before it on the same original
    track overlapped it (the AAF steps the second clip back over the first),
    and on the turnover track it follows straight on from that clip."""
    for t in result:
        evs = t["events"]
        for prev, e in zip(evs, evs[1:]):
            if prev["out"] != e["in"] or prev["kind"] == "effect" or e["kind"] == "effect":
                continue
            if prev["from_track"] != e["from_track"]:
                continue
            overlap = int(prev["row"]["out"]) - int(e["row"]["in"])
            if overlap > 0 and e["in"] == e["row_in"]:
                e["dissolve"] = overlap


# ── the multitrack EDL (CMX3600, one file per video track) ──────────────────

def timecode(frames: float, fps: int) -> str:
    f = int(round(frames))
    fps = max(1, int(round(fps)))
    return f"{f // (3600 * fps) % 24:02d}:{f // (60 * fps) % 60:02d}:{f // fps % 60:02d}:{f % fps:02d}"


def _reel(row: dict, how: str, short: bool = False) -> str:
    name = {"tape": row.get("tape") or row.get("clip") or row.get("file"),
            "clip": row.get("clip") or row.get("tape") or row.get("file"),
            "file": (row.get("file") or "").rsplit("/", 1)[-1] or row.get("clip") or row.get("tape")}.get(how) or "AX"
    name = re.sub(r"\.[A-Za-z0-9]{2,4}$", "", str(name)) if how == "file" else str(name)
    name = re.sub(r"[^A-Za-z0-9_.-]+", "_", name).strip("_") or "AX"
    return name[:8] if short else name[:32]


def edl_text(track: dict, title: str, fps: int, reel: str = "tape", short: bool = False) -> str:
    lines = [f"TITLE: {title} {track['name']}"[:70], "FCM: NON-DROP FRAME", ""]
    n = 0
    prev_name, prev_src_out = None, None
    for e in track["events"]:
        row = e["row"]
        dur = e["out"] - e["in"]
        rec_in, rec_out = timecode(e["in"], fps), timecode(e["out"], fps)
        if e["kind"] == "effect" and e.get("fill") is not None:
            # A title or crawl keyed over the tracks below: its own clip.
            row = e["fill"]
        elif e["kind"] == "effect":
            n += 1
            lines.append(f"{n:03d}  BL       V     C        00:00:00:00 {timecode(dur, fps)} {rec_in} {rec_out}")
            for f in e["fx"]:
                lines.append(f"* EFFECT: {f.get('label')}{(' ' + f['settings']) if f.get('settings') else ''}")
            lines.append(f"* EFFECT OVER THE TRACKS BELOW, FROM {e['from_track']}")
            lines.append("")
            prev_name, prev_src_out = None, None
            continue
        src_fps = int(round(float(row.get("src_fps") or fps)))
        speed = float(row.get("speed") or 1.0)
        src_in = e["src"] if e["src"] is not None else 0.0
        src_len = dur * (speed if speed > 0 else 1.0) * (src_fps / float(fps or 24))
        name = _reel(row, reel, short)
        n += 1
        if e.get("dissolve"):
            # The outgoing clip held at the cut, then the dissolve into this.
            held = prev_src_out or timecode(src_in, src_fps)
            lines.append(f"{n:03d}  {(prev_name or name):<8} V     C        {held} {held} {rec_in} {rec_in}")
            lines.append(f"{n:03d}  {name:<8} V     D    {min(e['dissolve'], 999):03d} {timecode(src_in, src_fps)} "
                         f"{timecode(src_in + src_len, src_fps)} {rec_in} {rec_out}")
        elif e["in"] == e["row_in"] and int(row.get("fade_in") or 0) > 0:
            # A fade up from black.
            fade = int(row["fade_in"])
            lines.append(f"{n:03d}  BL       V     C        00:00:00:00 00:00:00:00 {rec_in} {rec_in}")
            lines.append(f"{n:03d}  {name:<8} V     D    {min(fade, 999):03d} {timecode(src_in, src_fps)} "
                         f"{timecode(src_in + src_len, src_fps)} {rec_in} {rec_out}")
        else:
            fade = int(row.get("fade_out") or 0) if e["out"] == int(row["out"]) else 0
            if 0 < fade < dur:
                # A fade down to black: the clip, then the dissolve to black.
                cut = e["out"] - fade
                at = src_in + (cut - e["in"]) * (speed if speed > 0 else 1.0) * (src_fps / float(fps or 24))
                lines.append(f"{n:03d}  {name:<8} V     C        {timecode(src_in, src_fps)} {timecode(at, src_fps)} "
                             f"{rec_in} {timecode(cut, fps)}")
                _comments(lines, e, row, track, name, speed, src_in, src_fps)
                lines.append("")
                n += 1
                lines.append(f"{n:03d}  {name:<8} V     C        {timecode(at, src_fps)} {timecode(at, src_fps)} "
                             f"{timecode(cut, fps)} {timecode(cut, fps)}")
                lines.append(f"{n:03d}  BL       V     D    {min(fade, 999):03d} 00:00:00:00 {timecode(fade, fps)} "
                             f"{timecode(cut, fps)} {rec_out}")
                lines.append("")
                prev_name, prev_src_out = None, None
                continue
            lines.append(f"{n:03d}  {name:<8} V     C        {timecode(src_in, src_fps)} {timecode(src_in + src_len, src_fps)} "
                         f"{rec_in} {rec_out}")
        _comments(lines, e, row, track, name, speed, src_in, src_fps)
        lines.append("")
        prev_name, prev_src_out = name, timecode(src_in + src_len, src_fps)
    return "\n".join(lines).rstrip() + "\n"


def _comments(lines: list[str], e: dict, row: dict, track: dict, name: str, speed: float, src_in: float,
              src_fps: int) -> None:
    if speed != 1.0:
        lines.append(f"M2   {name:<8}       {speed * src_fps:05.1f}                {timecode(src_in, src_fps)}")
    if row.get("clip"):
        lines.append(f"* FROM CLIP NAME:  {row['clip']}")
    if row.get("file"):
        lines.append(f"* SOURCE FILE: {row['file']}")
    if e["from_track"] != track["name"]:
        lines.append(f"* FROM TRACK: {e['from_track']}")
    for f in e["fx"]:
        if f.get("label") == "Reframe" and not f.get("settings"):
            continue
        lines.append(f"* EFFECT: {f.get('label')}{(' ' + f['settings']) if f.get('settings') else ''}"
                     f"{' (keyframed)' if f.get('keyframed') else ''}")
    if e["kind"] == "comp":
        lines.append("* VFX COMP")
    if e.get("fill") is not None or e.get("over"):
        lines.append("* KEYED OVER THE TRACKS BELOW")


def edl_zip(lay: dict, title: str, reel: str = "tape", short: bool = False) -> bytes:
    """One CMX3600 EDL per video track (a CMX EDL holds one), zipped, with a
    short read-me of how the tracks were made."""
    buf = io.BytesIO()
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", title).strip("_") or "Turnover"
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for t in lay["tracks"]:
            if t["events"]:
                z.writestr(f"{safe}_{t['name']}{'_VFX' if t.get('vfx') else ''}.edl",
                           edl_text(t, title, lay["fps"], reel, short))
        z.writestr("README.txt", readme(lay, title, reel))
    return buf.getvalue()


def readme(lay: dict, title: str, reel: Optional[str] = None) -> str:
    vfx = next((t["name"] for t in lay["tracks"] if t.get("vfx")), None)
    return (
        f"{title}: turnover timeline\n\n"
        "V1 is the picture wherever one shot fills the frame, collapsed from every track.\n"
        f"Stretches where layers make the picture ({lay['layered']} of them: keys, AniMattes, split screens,\n"
        "superimposes, effects over the tracks below) keep their tracks as cut, V1 up.\n"
        + (f"{vfx} has the VFX comps already cut in ({lay['comps']}), above the plates they were made from.\n" if vfx else "")
        + "Picture only. Dissolves, Fluid Morphs and fades are kept, except where collapsing put the two clips on\n"
          "different tracks: those become cuts. A timewarp cut into is worth a look.\n"
        + (f"\nOne CMX3600 EDL per track. Reel names: {reel} names.\n"
           "Effects, clip names and source files are in the comments (* lines); speed changes are M2 lines.\n" if reel else "")
    )


# ── the AAF, made in the background ─────────────────────────────────────────

_KEY = "turnover:aaf:{}"


def aaf_status(asset_id) -> dict:
    import json

    from .redis_service import get_redis

    try:
        raw = get_redis().get(_KEY.format(asset_id))
        return json.loads(raw) if raw else {}
    except Exception:  # noqa: BLE001
        return {}


def set_aaf_status(asset_id, **fields) -> None:
    import json
    import time

    from .redis_service import get_redis

    try:
        get_redis().set(_KEY.format(asset_id), json.dumps({**fields, "at": time.time()}), ex=7 * 86400)
    except Exception:  # noqa: BLE001
        pass
