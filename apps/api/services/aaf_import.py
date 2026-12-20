"""Read an Avid AAF export into music uses, VFX labels and reel breaks (fork).

Only what the cue sheet and the VFX list need is read: the sequence's start
timecode and frame rate, the locators named R1, R2… that mark reel breaks,
every sound track's clips (by their source's name) and every SubCap on a
picture track. Clips switched off in Avid (disabled) and tracks muted in the
mixer are left out, as if they weren't in the cut.

`read_aaf` needs the `aaf2` package (pyaaf2). Building the cue sheet from what
it returns (`build_cues`) is plain Python, so it can be tested without a file.
"""
from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field
from typing import Optional

REEL_LOCATOR = re.compile(r"\s*R(?:eel)?\s*0*(\d{1,2})\s*", re.I)
#: A source name that isn't a piece of music but something Avid made: an
#: audio mixdown or a sub-sequence. Its cue gets flagged for a real name.
GENERATED_SOURCE = re.compile(r"(Audio Mixdown|\.Sub\.\d+|\.Copy\.\d+|\.Exported\.\d+)", re.I)


class AafError(ValueError):
    """The file isn't an AAF this can read; the message says why, plainly."""


@dataclass
class EditData:
    sequence_name: str = ""
    fps: int = 24
    start_frame: int = 0
    reels: list = field(default_factory=list)   # [{"reel": n, "frame": f}]
    tracks: list = field(default_factory=list)  # [{"name", "kind", "muted", "clips"}]
    uses: list = field(default_factory=list)    # [{"track", "source", "in", "out"}]
    shots: list = field(default_factory=list)   # [{"track", "text", "in", "out"}]
    #: Every clip on the picture tracks, with where it came from, for VFX
    #: pulls: [{"track", "in", "out", "clip", "tape", "file", "src", "src_fps",
    #: "speed", "effects"}]. `src` is the source timecode (in frames) at
    #: record `in`. Empty when the AAF was exported without picture tracks.
    picture: list = field(default_factory=list)
    #: Opticals (fork): every effect on a picture clip, every transition,
    #: and effects with no clip under them (a title, a submaster), with
    #: their settings: [{"track", "in", "out", "kind": "clip"|"transition"|
    #: "effect", "clip", "fx": [{"name", "label", "settings", "keyframed"}]}].
    opticals: list = field(default_factory=list)


# ── reading the file ────────────────────────────────────────────────────────

def _attrs(obj, key: str) -> dict:
    try:
        return {t.name: t.value for t in (obj[key].value or [])}
    except Exception:
        return {}


def _kind(obj) -> str:
    return type(obj).__name__


def _sources(comp) -> list[str]:
    """The source names under a piece of a track, through effects, nested
    sequences and selectors."""
    k = _kind(comp)
    if k == "SourceClip":
        mob = comp.mob
        return [mob.name] if mob is not None and mob.name else []
    if k == "OperationGroup":
        out: list[str] = []
        for s in comp.segments:
            out += _sources(s)
        return out
    if k == "Sequence":
        out = []
        for s in comp.components:
            out += _sources(s)
        return out
    if k == "Selector":
        try:
            selected = comp["Selected"].value
        except Exception:
            selected = None
        return _sources(selected) if selected is not None else []
    return []


#: Pieces that show nothing of their own: an empty stretch, or (inside
#: Avid's stacked video tracks) "show the layer below here".
GAPS = ("Filler", "ScopeReference")


def _layers(seg) -> list:
    """Avid can export all the video tracks as one stack (a NestedScope on a
    single track slot), bottom track first. Its layers, or [] if not."""
    if _kind(seg) != "NestedScope":
        return []
    try:
        return list(seg["Slots"].value)
    except Exception:  # noqa: BLE001
        return []


def _pieces(seq, start: int):
    """(record_in, length, component) for each non-filler piece of a track.
    A transition overlaps the pieces either side of it, so it steps back."""
    pos = start
    for comp in seq.components:
        k = _kind(comp)
        if k == "Transition":
            pos -= comp.length
            continue
        if k not in GAPS:
            yield pos, comp.length, comp
        pos += comp.length


def _fades(seq) -> dict[int, tuple[int, int]]:
    """Audio fades from dissolves (fork): a transition between a clip and an
    empty stretch fades the clip in or out; between two clips it's a
    crossfade, not a fade. {id(component): (fade_in, fade_out)} in frames."""
    comps = list(getattr(seq, "components", []) or [])
    out: dict[int, tuple[int, int]] = {}
    for i, c in enumerate(comps):
        if _kind(c) == "Transition" or _kind(c) in GAPS:
            continue
        fi = fo = 0
        if i >= 1 and _kind(comps[i - 1]) == "Transition" and (i < 2 or _kind(comps[i - 2]) in GAPS):
            fi = int(comps[i - 1].length or 0)
        if i + 1 < len(comps) and _kind(comps[i + 1]) == "Transition" and (i + 2 >= len(comps) or _kind(comps[i + 2]) in GAPS):
            fo = int(comps[i + 1].length or 0)
        if fi or fo:
            out[id(c)] = (fi, fo)
    return out


def _caption(op) -> str | None:
    """A SubCap's text. Avid keeps it in a binary 'Caption' parameter: a
    header, then a 32-bit length (counting the closing NUL), then the text."""
    for p in op.parameters:
        if p.name != "Caption":
            continue
        try:
            raw = bytes(p.value)
        except Exception:
            return None
        for i in range(0, len(raw) - 8):
            n = struct.unpack_from("<I", raw, i)[0]
            if 1 < n < 1024 and i + 4 + n <= len(raw) and raw[i + 4 + n - 1] == 0:
                txt = raw[i + 4:i + 4 + n - 1]
                if txt and all(b >= 32 or b in (9, 10, 13) for b in txt):
                    try:
                        return txt.decode("utf-8").strip()
                    except UnicodeDecodeError:
                        return txt.decode("latin-1").strip()
    return None


#: Effects that change speed; their SpeedRatio parameter (when Avid writes
#: one) gives the speed.
SPEED_EFFECT = re.compile(r"motion|timewarp|speed|fit to fill|freeze", re.I)


def speed_of(ratio) -> float:
    """The speed a clip plays at (0.5: half speed) from an effect's SpeedRatio
    (fork). AAF's SpeedRatio is the output's length over the input's, the
    inverse of the speed: a 41-frame clip slowed to fill 112 frames is
    112/41 (36.6%), a 27-frame one sped into 18 is 2/3 (150%). 0: unknown."""
    r = _rate(ratio) if ratio is not None else 0.0
    return 1.0 / r if r else 0.0


def _rate(x) -> float:
    try:
        return float(x)
    except Exception:
        return 0.0


def _param(op, name: str):
    for p in getattr(op, "parameters", []) or []:
        if p.name == name:
            try:
                return p.value
            except Exception:
                return None
    return None


def _primary(comp, offset: int, effects: list[str], speed: list[float]):
    """The SourceClip that is seen at `offset` into a piece of a track, through
    effects (their first input), nested sequences and selectors. Effects met
    on the way are noted; a speed change scales the offset."""
    k = _kind(comp)
    if k == "SourceClip":
        return comp, offset
    if k == "OperationGroup":
        name = comp.operation.name if comp.operation is not None else "Effect"
        if name != "SubCap":
            effects.append(name)
        if SPEED_EFFECT.search(name or ""):
            r = speed_of(_param(comp, "SpeedRatio"))
            if r:
                speed.append(r)
                offset = int(round(offset * r))
            else:
                speed.append(0.0)  # changes speed, by how much unknown
        segs = list(comp.segments)
        return _primary(segs[0], offset, effects, speed) if segs else (None, 0)
    if k == "Sequence":
        pos = 0
        for c in comp.components:
            ck = _kind(c)
            if ck == "Transition":
                pos -= c.length
                continue
            if pos <= offset < pos + c.length and ck not in GAPS:
                return _primary(c, offset - pos, effects, speed)
            pos += c.length
        return None, 0
    if k == "Selector":
        try:
            sel = comp["Selected"].value
        except Exception:
            sel = None
        return _primary(sel, offset, effects, speed) if sel is not None else (None, 0)
    return None, 0


def _comments(mob) -> dict:
    out = {}
    try:
        for t in mob.comments:
            out[str(t.name).lower()] = str(t.value)
    except Exception:
        pass
    return out


def _timecode_of(mob):
    """(start frame, fps) of a mob's timecode track, if it has one."""
    for slot in mob.slots:
        seg = slot.segment
        if _kind(seg) == "Timecode":
            return int(seg.start or 0), int(round(float(seg.fps or 24)))
        if _kind(seg) == "Sequence":
            for c in seg.components:
                if _kind(c) == "Timecode":
                    return int(c.start or 0), int(round(float(c.fps or 24)))
    return None


def _slot(mob, slot_id):
    for slot in mob.slots:
        if slot.slot_id == slot_id:
            return slot
    return None


def resolve_source(clip, offset: int) -> dict:
    """Follow a SourceClip down Avid's chain (master clip, file, tape or
    imported file) to the source timecode of the frame `offset` into it."""
    info = {"clip": "", "tape": "", "file": "", "src": None, "src_fps": None, "comments": {}, "avail": None,
            # Seconds into the source's media, and how long it is (fork): to
            # play a piece of music from its file where the cut plays it.
            "src_sec": None, "len_sec": None}
    sc, pos = clip, offset
    for _depth in range(8):
        mob = sc.mob
        if mob is None:
            break
        rate_from = _rate(getattr(sc, "edit_rate", None) or 0)
        slot = _slot(mob, sc.slot_id)
        rate_to = _rate(getattr(slot, "edit_rate", None) or 0) if slot is not None else 0
        pos = int(sc.start or 0) + (int(round(pos * rate_to / rate_from)) if rate_from and rate_to else pos)
        kind = _kind(mob)
        if kind == "CompositionMob" and not info["clip"] and mob.name:
            # A title or a nested sequence cut in as a clip (fork): it's
            # its own clip, named as in the bin ("Three Months Later"),
            # not the first thing inside it.
            info["clip"] = mob.name or ""
        if kind == "MasterMob" and not info["clip"]:
            info["clip"] = mob.name or ""
            info["comments"] = _comments(mob)
        if kind == "SourceMob":
            d = _kind(getattr(mob, "descriptor", None))
            if d in ("TapeDescriptor", "ImportDescriptor") and mob.name:
                info["tape"] = mob.name
            if d == "ImportDescriptor" and mob.name:
                info["file"] = mob.name
            tc = _timecode_of(mob)
            if tc is not None:
                info["src"], info["src_fps"] = tc[0] + pos, tc[1]
                # How much media there is: the handles a pull can have.
                try:
                    n = int(slot.segment.length) if slot is not None and slot.segment is not None else 0
                except Exception:
                    n = 0
                info["avail"] = [tc[0], tc[0] + n] if n > 0 else None
            # Seconds into the media (fork): from the first source down the
            # chain, the media file itself; an import or tape record under
            # it can run on for hours.
            if info["src_sec"] is None and rate_to and slot is not None:
                try:
                    n = int(slot.segment.length) if slot.segment is not None else 0
                except Exception:
                    n = 0
                info["src_sec"] = round(pos / rate_to, 4)
                info["len_sec"] = round(n / rate_to, 3) if 0 < n / rate_to < 6 * 3600 else None
        if slot is None:
            break
        seg = slot.segment
        nxt, inner = _primary(seg, pos, [], []) if _kind(seg) != "SourceClip" else (seg, 0)
        if nxt is None or nxt.mob is None:
            break
        sc = nxt
        pos = inner if _kind(seg) != "SourceClip" else pos
    c = info["comments"]
    # Camera roll or tape as Avid's bin columns name them, before the mob names.
    info["tape"] = c.get("camroll") or c.get("tape") or info["tape"] or info["clip"]
    return info


def _fill_clip(comp, depth: int = 0):
    """The clip an effect lays over the tracks below (fork): a title or a
    crawl in an input after the first, which is the picture under it.
    Keys nest: a Superimpose over an AniMatte over the plate has the plate
    two effects in. (SourceClip, offset) or None."""
    if comp is None or depth > 12:
        return None
    kind = _kind(comp)
    if kind == "Sequence":
        parts = [c for c in comp.components if _kind(c) not in GAPS and _kind(c) != "Transition"]
        return _fill_clip(parts[0], depth + 1) if len(parts) == 1 else None
    if kind != "OperationGroup":
        return None
    segs = list(comp.segments)
    for s in segs[1:]:
        if _kind(s) in ("ScopeReference",) or _kind(s) in GAPS:
            continue
        sc, off = _primary(s, 0, [], [])
        if sc is not None and sc.mob is not None:
            return sc, off
        found = _fill_clip(s, depth + 1)
        if found is not None:
            return found
    return _fill_clip(segs[0], depth + 1) if segs else None


def _unwrap(seg):
    """A track's sequence, inside the track-wide effects Avid wraps it in."""
    while seg is not None and _kind(seg) == "OperationGroup":
        segs = list(seg.segments)
        seg = segs[0] if segs else None
    return seg


def read_aaf(path: str) -> EditData:
    try:
        import aaf2
    except ImportError as err:  # pragma: no cover - installed in the image
        raise AafError("AAF reading isn't installed on this server") from err

    try:
        f = aaf2.open(path, "r")
    except Exception as err:
        raise AafError("This doesn't look like an AAF file. Export it from Avid with File > Export > AAF.") from err

    with f:
        mobs = list(f.content.toplevel())
        if not mobs:
            raise AafError("The AAF has no sequence in it.")
        mob = mobs[0]
        data = EditData(sequence_name=mob.name or "")

        for slot in mob.slots:
            seg = slot.segment
            if str(getattr(slot, "media_kind", "")) == "Timecode" and _kind(seg) == "Timecode":
                data.start_frame = int(seg.start or 0)
                data.fps = int(round(float(seg.fps or 24)))
                break

        start = data.start_frame
        reels: dict[int, int] = {}
        count: dict[str, int] = {}
        for slot in mob.slots:
            if _kind(slot) == "EventMobSlot":
                comps = list(slot.segment.components) if hasattr(slot.segment, "components") else [slot.segment]
                for c in comps:
                    comment = c["Comment"].value if "Comment" in c.keys() else ""
                    m = REEL_LOCATOR.fullmatch(comment or "")
                    if m and "Position" in c.keys():
                        reels.setdefault(int(m.group(1)), start + int(c["Position"].value))
                continue

            kind = str(getattr(slot, "media_kind", ""))
            if kind not in ("Sound", "Picture"):
                continue
            # Unnamed tracks: Avid's own number for the track (V1, A2) when
            # the slot carries it, else counted in order (fork); the slot's
            # id is a file-internal number (A10 for the first sound track).
            count[kind] = count.get(kind, 0) + 1
            try:
                num = int(slot["PhysicalTrackNumber"].value) if "PhysicalTrackNumber" in slot.keys() else 0
            except Exception:  # noqa: BLE001
                num = 0
            name = slot.name or f"{'A' if kind == 'Sound' else 'V'}{num or count[kind]}"
            muted = _attrs(slot, "TimelineMobAttributeList").get("AudioMixerCompMute") == 1
            seq = _unwrap(slot.segment)
            layers = _layers(seq) if kind == "Picture" else []
            if layers:
                # Every video track in one stack: each layer is a track,
                # V1 at the bottom (the stack carries no track names).
                for i, layer in enumerate(layers):
                    _read_track(data, f"V{i + 1}", kind, muted, _unwrap(layer), start)
                continue
            _read_track(data, name, kind, muted, seq, start)

        data.reels = [{"reel": r, "frame": fr} for r, fr in sorted(reels.items(), key=lambda kv: kv[1])]
        return data


def _fade_fields(fades: dict, comp) -> dict:
    """A picture clip's fade from or to black, in frames, when it has one (fork)."""
    fi, fo = fades.get(id(comp), (0, 0))
    return {k: v for k, v in (("fade_in", fi), ("fade_out", fo)) if v}


def _read_track(data: "EditData", name: str, kind: str, muted: bool, seq, start: int) -> None:
    """One track's clips, labels and music uses, into `data`."""
    clips = 0
    if seq is not None and hasattr(seq, "components") and kind == "Picture" and not muted:
        try:
            _transitions(data, name, seq, start)
        except Exception:  # noqa: BLE001 - the clips still come in
            pass
    if seq is not None and hasattr(seq, "components"):
        # Fades from dissolves into or out of an empty stretch: a music cue's
        # fades, or a picture fade from or to black (fork).
        fades = _fades(seq)
        for pos, length, comp in _pieces(seq, start):
            if _attrs(comp, "ComponentAttributeList").get("_DISABLE_CLIP_FLAG") == 1:
                continue
            if _kind(comp) == "OperationGroup" and comp.operation is not None and comp.operation.name == "SubCap":
                text = _caption(comp) or _attrs(comp, "ComponentAttributeList").get("_COMMENT") or ""
                if not muted:
                    data.shots.append({"track": name, "text": str(text), "in": pos, "out": pos + length})
                    # A SubCap laid on a clip (not on an empty
                    # track): the label isn't picture, but the clip
                    # under it is.
                    if kind == "Picture":
                        fx: list[str] = []
                        sp: list[float] = []
                        sc, off = _primary(comp, 0, fx, sp)
                        chain = _fx_chain(comp) if not muted else []
                        if chain and sc is not None and sc.mob is not None:
                            data.opticals.append({"track": name, "in": pos, "out": pos + length, "kind": "clip",
                                                  "clip": str(getattr(sc.mob, "name", "") or ""), "fx": chain[:8]})
                        if sc is not None and sc.mob is not None:
                            src = resolve_source(sc, off)
                            data.picture.append({
                                "track": name, "in": pos, "out": pos + length,
                                "clip": src["clip"], "tape": src["tape"], "file": src["file"],
                                "src": src["src"], "src_fps": src["src_fps"],
                                "speed": sp[0] if sp else 1.0, "effects": fx[:6], "avail": src["avail"],
                                **_fade_fields(fades, comp),
                            })
                clips += 1
                continue
            if kind != "Sound":
                effects: list[str] = []
                speed: list[float] = []
                sc, off = _primary(comp, 0, effects, speed)
                # An effect over the tracks below (a key, a scroll) whose
                # first input is the picture under it (fork): its own clip
                # (the title, the crawl) is in another input.
                fill = _fill_clip(comp) if (sc is None or sc.mob is None) and effects and not muted else None
                if not muted and effects:
                    chain = _fx_chain(comp)
                    if chain:
                        has_clip = sc is not None and sc.mob is not None
                        data.opticals.append({
                            "track": name, "in": pos, "out": pos + length,
                            "kind": "clip" if has_clip else "effect",
                            "clip": str(getattr(sc.mob, "name", "") or "") if has_clip
                            else (resolve_source(*fill)["clip"] if fill else ""),
                            "fx": chain[:8],
                        })
                if fill is not None:
                    src = resolve_source(*fill)
                    if src["clip"] or src["file"]:
                        data.picture.append({
                            "track": name, "in": pos, "out": pos + length,
                            "clip": src["clip"], "tape": src["tape"], "file": src["file"],
                            "src": src["src"], "src_fps": src["src_fps"], "speed": 1.0, "effects": effects[:6],
                            "avail": src["avail"], "over": True, **_fade_fields(fades, comp),
                        })
                if sc is not None and sc.mob is not None and not muted:
                    src = resolve_source(sc, off)
                    data.picture.append({
                        "track": name, "in": pos, "out": pos + length,
                        "clip": src["clip"], "tape": src["tape"], "file": src["file"],
                        "src": src["src"], "src_fps": src["src_fps"],
                        "speed": speed[0] if speed else 1.0, "effects": effects[:6],
                        "avail": src["avail"], **_fade_fields(fades, comp),
                    })
                    clips += 1
                continue
            names = sorted(set(_sources(comp)))
            if not names:
                continue
            clips += 1
            if not muted:
                fi, fo = fades.get(id(comp), (0, 0))
                data.uses.append({"track": name, "source": names[0], "in": pos, "out": pos + length,
                                  "fade_in": fi, "fade_out": fo, "src_in": _music_src(comp, names[0], data.fps),
                                  **_music_play(comp)})
    data.tracks.append({"name": name, "kind": kind.lower(), "muted": muted, "clips": clips})


def _music_play(comp) -> dict:
    """What it takes to play a piece of music as the cut does (fork): where
    in its file it starts (seconds), how long the source is and its start
    timecode (to check an uploaded file against), and its level: the clip
    gain and Avid's keyframed volume on top ([[frames into the piece,
    ratio]], straight lines between, held before the first and after the
    last). Avid keeps a clip's keyframes when it's split, so some fall
    outside the piece."""
    out: dict = {}
    try:
        sc, off = _primary(comp, 0, [], [])
        if sc is not None and sc.mob is not None:
            src = resolve_source(sc, off)
            if src.get("src_sec") is not None:
                out["src_sec"] = src["src_sec"]
            if src.get("len_sec"):
                out["src_len"] = src["len_sec"]
            if src.get("avail") and src.get("src_fps"):
                out["src_tc"] = [int(src["avail"][0]), float(src["src_fps"])]
    except Exception:  # noqa: BLE001 - placed by position alone
        pass
    amp, curve = 1.0, None
    c = comp
    for _depth in range(6):
        if _kind(c) != "OperationGroup":
            break
        if c.operation is not None and c.operation.name == "Audio Gain":
            n = int(c.length or 0)
            for p in c.parameters:
                pname = getattr(p.parameterdef, "name", "")
                try:
                    if pname == "Amplitude" and type(p).__name__ == "ConstantValue":
                        amp *= float(p.value)
                    elif pname in ("AvidControlClipRatio", "Amplitude") and type(p).__name__ == "VaryingValue":
                        pts = [[round(float(cp.time) * n, 2), round(float(cp.value), 5)] for cp in p["PointList"].value]
                        if pts and curve is None:
                            curve = sorted(pts)
                except Exception:  # noqa: BLE001 - a level it couldn't read is left at 1
                    continue
        segs = list(c.segments)
        if not segs:
            break
        c = segs[0]
    if abs(amp - 1.0) > 1e-4:
        out["gain"] = round(amp, 5)
    if curve:
        out["curve"] = curve
    return out


def _music_src(comp, source: str, fps: int) -> Optional[int]:
    """Where in its music a piece starts (fork), in frames of the cut: which
    part of the song it plays, so two uses of one song can be told apart."""
    try:
        sc, off = _primary(comp, 0, [], [])
        if sc is None or sc.mob is None:
            return None
        src = resolve_source(sc, off)
        if src.get("src") is None:
            return None
        rate = float(src.get("src_fps") or 0) or float(fps or 24)
        return int(round(int(src["src"]) * float(fps or 24) / rate))
    except Exception:  # noqa: BLE001 - matched on position alone
        return None


# ── opticals ──

#: Avid's effect names, as an editor knows them (fork). Version suffixes
#: (_2, _v2) are dropped first.
FX_LABELS = {
    "PaintResize": "Resize", "Resize": "Resize", "SBlend": "3D Warp", "3D Warp": "3D Warp",
    "2DMatteKey": "Matte Key", "MatteKey": "Matte Key", "3DMatte": "Matte Key (3D)",
    "Motion Control": "Speed", "Motion Effect": "Speed", "Timewarp": "Timewarp", "FitToFill": "Fit to Fill",
    "Paint": "Paint", "PaintBlur": "Blur", "FluidMorph": "Fluid Morph", "Stabilize": "Stabilize",
    "Region Stabilize": "Region Stabilize", "Animatte": "AniMatte", "LumaKey": "Luma Key",
    "ColorCorrect": "Color Correction", "RGBColorCorrect": "RGB Color Correction",
    "Superimpose": "Superimpose", "FlipHoriz": "Flop", "FlipVert": "Flip", "FlipFlop": "Flip-Flop",
    "Film Grain": "Film Grain", "Submaster": "Submaster", "VideoDissolve": "Dissolve",
    "Dip to Color": "Dip to Color", "Mask": "Mask", "PIP": "Picture-in-Picture", "Blur": "Blur",
    "SpatialAdapter": "Reframe", "Freeze": "Freeze Frame", "Title": "Title", "Matte": "Color Matte",
}

#: Avid's bookkeeping, not settings anyone set.
_FX_NOISE = re.compile(r"^(Avid|MC AVX|AFX_TRANS_LEN|AFX_GRID|AFX_FG_KEY2|AFX_FG_KEY_SS|AFX_FG_ALPHA)", re.I)


def fx_label(name: str) -> str:
    base = re.sub(r"_v?\d+$", "", name or "").strip()
    return FX_LABELS.get(base, base or "Effect")


def _num(v) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        return float(v)
    except Exception:  # noqa: BLE001 - AAFRational and the like
        try:
            return float(v.numerator) / float(v.denominator)
        except Exception:  # noqa: BLE001
            return None


def _fx_params(op) -> tuple[dict, set]:
    """{name: value} of an effect's settings (the first keyframe's, for a
    keyframed one), and the names that change over the effect."""
    vals: dict = {}
    moving: set = set()
    for p in getattr(op, "parameters", []) or []:
        name = getattr(p, "name", "") or ""
        if _FX_NOISE.match(name):
            continue
        try:
            if _kind(p) == "VaryingValue":
                pts = [cp.value for cp in p.pointlist]
                if not pts:
                    continue
                vals[name] = pts[0]
                if len({repr(x) for x in pts}) > 1:
                    moving.add(name)
            else:
                vals[name] = p.value
        except Exception:  # noqa: BLE001 - a setting it can't read
            continue
    return vals, moving


def _fmt(x: float) -> str:
    return f"{x:.0f}" if abs(x - round(x)) < 0.05 else f"{x:.1f}"


def _fx_settings(name: str, vals: dict, moving: set) -> Optional[str]:
    """The settings that matter for an online, in a few words: scale,
    position, rotation, crop, corner pin, speed, framing. None: an effect
    that changes nothing (a reframe that leaves the picture as it is)."""
    def get(suffix: str) -> Optional[float]:
        for k, v in vals.items():
            if k.upper().endswith(suffix):
                n = _num(v)
                if n is not None:
                    return n
        return None

    def on(prefix: str) -> bool:
        for k, v in vals.items():
            if k.upper().endswith(prefix + "_ENABLED_U") and v is False:
                return False
        return True

    parts: list[str] = []
    label = fx_label(name)
    if label == "Reframe":
        sw = _ratio(vals, "AFX_SPATIAL_SOURCE_WID")
        fw = _ratio(vals, "AFX_SPATIAL_FRAMING_WID")
        sx, fx_ = _ratio(vals, "AFX_SPATIAL_SOURCE_POSX"), _ratio(vals, "AFX_SPATIAL_FRAMING_POSX")
        sy, fy = _ratio(vals, "AFX_SPATIAL_SOURCE_POSY"), _ratio(vals, "AFX_SPATIAL_FRAMING_POSY")
        sh, fh = _ratio(vals, "AFX_SPATIAL_SOURCE_HEI"), _ratio(vals, "AFX_SPATIAL_FRAMING_HEI")
        if sw and fw and abs(sw / fw - 1) > 0.005:
            parts.append(f"Zoom {_fmt(sw / fw * 100)}%")
        if None not in (sx, fx_, sy, fy, sw, fw, sh, fh):
            dx, dy = (fx_ + fw / 2) - (sx + sw / 2), (fy + fh / 2) - (sy + sh / 2)
            if abs(dx) >= 1 or abs(dy) >= 1:
                parts.append(f"Moved {_fmt(dx)}, {_fmt(dy)} px")
        sc = get("SCALE_X_U")
        if sc is not None and abs(sc - 100) > 0.05:
            parts.append(f"Scale {_fmt(sc)}%")
        return " · ".join(parts) or None
    if label in ("Speed", "Timewarp", "Fit to Fill", "Freeze Frame"):
        r = get("SPEEDRATIO")
        if r:
            r = 1.0 / r  # the output over the input: the inverse of the speed
        if any("SPEED" in k.upper() for k in moving):
            parts.append("Timewarp")
            moving = {k for k in moving if "SPEED" not in k.upper()}
        if r is not None:
            parts.append("Freeze" if r == 0 else f"Reverse {_fmt(-r * 100)}%" if r < 0 else f"{_fmt(r * 100)}%")
    sx, sy = get("SCALE_X_U"), get("SCALE_Y_U")
    if (sx is not None or sy is not None) and on("SCALE"):
        sx = 100.0 if sx is None else sx
        sy = sx if sy is None else sy
        if abs(sx - 100) > 0.05 or abs(sy - 100) > 0.05:
            parts.append(f"Scale {_fmt(sx)}%" if abs(sx - sy) < 0.05 else f"Scale {_fmt(sx)} × {_fmt(sy)}%")
    px, py = get("POS_X_U"), get("POS_Y_U")
    if (px or py) and on("POS"):
        parts.append(f"Position {_fmt(px or 0)}, {_fmt(py or 0)}")
    rot = [(a, get(f"ROT_{a}_U")) for a in "XYZ"]
    rot = [(a, r) for a, r in rot if r]
    if rot and on("ROT"):
        parts.append("Rotation " + ", ".join(f"{a} {_fmt(r)}°" for a, r in rot))
    if any(get(f"CROP_{s}_U") for s in ("LEFT", "RIGHT", "TOP", "BOTTOM")):
        parts.append("Crop")
    if any(k.upper().endswith("CORNER_PIN_ENABLED_U") and v is True for k, v in vals.items()):
        parts.append("Corner pin")
    if moving:
        parts.append("Keyframed")
    return " · ".join(parts)


def _ratio(vals: dict, stem: str) -> Optional[float]:
    n, d = _num(vals.get(stem + "_NUM")), _num(vals.get(stem + "_DEN"))
    if n is None or not d:
        return None
    return n / d


def _fx_chain(comp) -> list[dict]:
    """The effects on a piece of a picture track, outermost first, down
    their first input (as _primary goes): [{"name", "label", "settings",
    "keyframed"}]. Labels and reframes that leave the picture as it is are
    left out."""
    out: list[dict] = []
    seen = 0
    while comp is not None and seen < 12:
        seen += 1
        k = _kind(comp)
        if k == "OperationGroup":
            name = comp.operation.name if comp.operation is not None else "Effect"
            if name != "SubCap":
                vals, moving = _fx_params(comp)
                settings = _fx_settings(name, vals, moving)
                if not (fx_label(name) == "Reframe" and not settings):
                    out.append({"name": name, "label": fx_label(name), "settings": settings or "",
                                "keyframed": bool(moving)})
            segs = list(comp.segments)
            comp = segs[0] if segs else None
        elif k == "Selector":
            try:
                comp = comp["Selected"].value
            except Exception:  # noqa: BLE001
                comp = None
        elif k == "Sequence":
            parts = [c for c in comp.components if _kind(c) not in GAPS and _kind(c) != "Transition"]
            comp = parts[0] if len(parts) == 1 else None
        else:
            comp = None
    return out


def _shows_nothing(comp) -> bool:
    """A gap, or a muted clip (fork): a Selector whose chosen piece is "show
    the layer below" (Avid's muted title or clip)."""
    k = _kind(comp)
    if k in GAPS:
        return True
    if k == "Selector":
        try:
            sel = comp["Selected"].value
        except Exception:  # noqa: BLE001
            return True
        return sel is None or _shows_nothing(sel)
    return False


def _transitions(data: "EditData", name: str, seq, start: int) -> None:
    """The transitions on a picture track, as opticals (fork): a dissolve,
    a Fluid Morph, a fade from or to black where one side is empty."""
    comps = list(getattr(seq, "components", []) or [])
    pos = start
    for i, c in enumerate(comps):
        k = _kind(c)
        if k == "Transition":
            length = int(c.length or 0)
            try:
                op = c["OperationGroup"].value
                opname = op.operation.name if op.operation is not None else "Dissolve"
            except Exception:  # noqa: BLE001
                op, opname = None, "Dissolve"
            before_gap = i == 0 or _shows_nothing(comps[i - 1])
            after_gap = i + 1 >= len(comps) or _shows_nothing(comps[i + 1])
            if before_gap and after_gap:
                # A muted title's fade (fork): nothing is seen either side.
                pos -= length
                continue
            label = fx_label(opname)
            if label == "Dissolve" and before_gap:
                label = "Fade in"
            elif label == "Dissolve" and after_gap:
                label = "Fade out"
            clip = ""
            for nb in (comps[i + 1] if i + 1 < len(comps) else None, comps[i - 1] if i > 0 else None):
                if nb is not None and not _shows_nothing(nb):
                    sc, _off = _primary(nb, 0, [], [])
                    if sc is not None and sc.mob is not None:
                        clip = str(getattr(sc.mob, "name", "") or "")
                        break
            data.opticals.append({"track": name, "in": pos - length, "out": pos, "kind": "transition", "clip": clip,
                                  "fx": [{"name": opname, "label": label, "settings": f"{length}f",
                                          "keyframed": False}]})
            pos -= length
            continue
        pos += int(c.length or 0)


# ── building the cue sheet ──────────────────────────────────────────────────

def default_music_tracks(tracks: list[dict]) -> list[str]:
    """Which tracks to treat as music before anyone chooses: those named like
    music (MX, Music, Score…), or else every sound track with clips."""
    sound = [t for t in tracks if t["kind"] == "sound" and t["clips"] and not t["muted"]]
    named = [t["name"] for t in sound if re.search(r"\b(mx|music|score|song)", t["name"], re.I)]
    return named or [t["name"] for t in sound]


#: A VFX shot ID as editors write them: DDD_001_010, AB-012-020A, SH0420…
VFX_ID = re.compile(r"^[A-Za-z]{0,6}[_-]?\d{2,5}(?:[_-]\d{2,5}){0,3}[A-Za-z]?$")


def default_vfx_tracks(tracks: list[dict], shots: list[dict]) -> list[str]:
    """The tracks whose labels are VFX shots (fork): mostly shot IDs. Captions
    laid on picture (dialogue, scene notes) don't make a label track. With no
    ID-like labels anywhere, every track with labels counts, as before."""
    by_track: dict[str, list[str]] = {}
    for s in shots:
        by_track.setdefault(s["track"], []).append(str(s.get("text") or "").strip())
    ids = [n for n, texts in by_track.items() if texts and sum(bool(VFX_ID.match(t)) for t in texts) * 2 >= len(texts)]
    if ids:
        return [t["name"] for t in tracks if t["name"] in ids]
    return [t["name"] for t in tracks if t["name"] in by_track]


def reel_of(frame: int, reels: list[dict]) -> int:
    """The reel a frame falls in. Before the first break (or with none) it's 1."""
    reel = 1
    for r in sorted(reels, key=lambda r: r["frame"]):
        if frame >= r["frame"]:
            reel = r["reel"]
    return reel


def build_cues(uses: list[dict], reels: list[dict], music_tracks: list[str]) -> list[dict]:
    """The cue sheet: one cue per continuous use of a piece of music.

    Uses of the same source that touch or overlap (crossfades, a cut in the
    middle, the same music on two tracks at once) join into one. A use that
    runs over a reel break is split there, as cue sheets list them. Cues are
    numbered per reel: 1M1, 1M2… 2M1…, or M1, M2… without reel breaks.
    """
    chosen = set(music_tracks)
    picked = sorted(
        ((u["source"], int(u["in"]), int(u["out"]), int(u.get("fade_in") or 0), int(u.get("fade_out") or 0),
          u.get("src_in"))
         for u in uses if u["track"] in chosen and u["out"] > u["in"]),
        key=lambda u: (u[0], u[1]),
    )
    # [source, in, out, fade in, fade out, pieces]: the cue's fades are those
    # of the use it starts with and the one it ends with (fork). Pieces are
    # [record in, record out, music in] of each use in it, when the import
    # knew which part of the music each plays.
    merged: list[list] = []
    for source, a, b, fi, fo, si in picked:
        if merged and merged[-1][0] == source and a <= merged[-1][2] + 1:
            if b > merged[-1][2]:
                merged[-1][2], merged[-1][4] = b, fo
            elif b == merged[-1][2]:
                merged[-1][4] = max(merged[-1][4], fo)
        else:
            merged.append([source, a, b, fi, fo, []])
        merged[-1][5].append((a, b, si))

    breaks = sorted(r["frame"] for r in reels)
    pieces: list[tuple[int, int, str, int, int, list]] = []
    for source, a, b, fi, fo, parts in merged:
        edges = [a] + [x for x in breaks if a < x < b] + [b]
        for i in range(len(edges) - 1):
            ea, eb = edges[i], edges[i + 1]
            segs = None
            if all(si is not None for _a, _b, si in parts):
                segs = [[max(pa, ea), min(pb, eb), int(si) + max(pa, ea) - pa]
                        for pa, pb, si in parts if min(pb, eb) > max(pa, ea)]
            pieces.append((ea, eb, source, fi if i == 0 else 0, fo if i == len(edges) - 2 else 0, segs))
    pieces.sort(key=lambda p: (p[0], p[1], p[2]))

    numbered = bool(reels)
    counts: dict[int, int] = {}
    cues = []
    for i, (a, b, source, fi, fo, segs) in enumerate(pieces):
        reel = reel_of(a, reels)
        counts[reel] = counts.get(reel, 0) + 1
        cues.append({
            "cue_number": f"{reel}M{counts[reel]}" if numbered else f"M{counts[reel]}",
            "reel": reel,
            "position": i,
            "source_name": source,
            "record_in": a,
            "record_out": b,
            "needs_review": bool(GENERATED_SOURCE.search(source)),
            "fade_in": fi,
            "fade_out": fo,
            # The pieces it's cut from (fork): for matching it with itself in
            # the cut before. Not shown.
            **({"segs": segs} if segs else {}),
        })
    return cues


def clean_title(source: str) -> str:
    """A first guess at a cue's title from its source name: no extension, no
    leading track number, no trailing Avid timecode."""
    t = re.sub(r"\.(wav|aif|aiff|mp3|m4a|flac|mxf)$", "", source, flags=re.I)
    t = re.sub(r"\s\d{2}_\d{2}_\d{2}_\d{2}$", "", t)
    t = re.sub(r"^\d{1,3}\s*[-.]\s*", "", t)
    return t.strip()


def timecode(frame: int, fps: int) -> str:
    f = frame % fps
    s = frame // fps
    return f"{s // 3600:02d}:{s // 60 % 60:02d}:{s % 60:02d}:{f:02d}"


def reel_timecode(frame: int, reels: list[dict], start_frame: int, fps: int) -> str:
    """Reel-hour timecode (fork): each reel numbered from its own hour, reel
    2's first frame 02:00:00:00, from the reel locators; before the first,
    reel 1 starts with the sequence. As the web's reelTimecode."""
    fps = max(1, int(round(fps or 24)))
    reel, base = 1, int(start_frame or 0)
    for r in sorted(reels or [], key=lambda r: int(r["frame"])):
        if int(frame) >= int(r["frame"]):
            reel, base = int(r["reel"]), int(r["frame"])
    return timecode(reel * 3600 * fps + max(0, int(frame) - base), fps)


def build_shots(shots: list[dict], reels: list[dict], vfx_tracks: list[str]) -> list[dict]:
    """The VFX list: every label on the chosen tracks, in timeline order, with
    its reel. The same shot ID can appear more than once (a shot recut in two
    places); each appearance is its own row, sharing the shot's details."""
    chosen = set(vfx_tracks)
    out = []
    for s in sorted((s for s in shots if s["track"] in chosen and s["out"] > s["in"]), key=lambda s: s["in"]):
        text = (s.get("text") or "").strip()
        shot_id = text.split("\n", 1)[0]
        shot_id = shot_id.strip() or "(no label)"
        out.append({
            "shot_id": shot_id[:200],
            "label": text,
            "reel": reel_of(s["in"], reels),
            "record_in": int(s["in"]),
            "record_out": int(s["out"]),
        })
    return out
