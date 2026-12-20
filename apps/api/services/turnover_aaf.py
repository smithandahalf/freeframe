"""The turnover timeline as an AAF (fork): a new picture-only sequence built
from the AAF the cut was imported from, laid out as services/turnover's
layout() says. Each event is a copy of the original piece of track (the
clip with its effects, a title, a key over the tracks below), trimmed to
the event, so Avid relinks the same master clips and keeps the effects.
Stretches with layers keep their tracks as they were, so keys that look at
the tracks below (scope references) still see the same layers.

A dissolve is kept (a copy of the original transition, Fluid Morph and the
rest) where the clip before it on the turnover track is the one it
dissolved from: that clip is lengthened to run on under it. Where
collapsing put the two on different tracks it's a cut, counted in
"dissolves_cut". Keyframes in a trimmed effect are moved to stay where they
were in the picture.
"""
from __future__ import annotations

from typing import Optional

from . import aaf_import as ai

SPEED = ai.SPEED_EFFECT


def _len(c) -> int:
    try:
        return int(c.length or 0)
    except Exception:  # noqa: BLE001
        return 0


def _trim(c, off: int, n: int, f) -> None:
    """Trim a copied piece of track to `n` frames from `off` into it."""
    k = ai._kind(c)
    old = _len(c)
    if k == "SourceClip":
        c.start = int(c.start or 0) + off
        c.length = n
    elif k == "OperationGroup":
        for p in getattr(c, "parameters", []) or []:
            if ai._kind(p) == "VaryingValue" and old:
                for cp in p.pointlist:
                    try:
                        cp.time = (float(cp.time) * old - off) / n if n else 0
                    except Exception:  # noqa: BLE001
                        pass
        c.length = n
        name = c.operation.name if getattr(c, "operation", None) is not None else ""
        speed = ai.speed_of(ai._param(c, "SpeedRatio")) if SPEED.search(name or "") else 0.0
        for s in list(c.segments):
            sl = _len(s)
            # A speed change reads its input at its own rate (as the import
            # does); anything else, in step with its own length.
            ratio = speed if speed > 0 else ((sl / old) if old and sl else 1.0)
            _trim(s, int(round(off * ratio)), max(1, int(round(n * ratio))), f)
    elif k == "Sequence":
        keep = []
        pos = 0
        for p in list(c.components):
            pk = ai._kind(p)
            pl = _len(p)
            if pk == "Transition":
                pos -= pl
                continue
            a, b = max(pos, off), min(pos + pl, off + n)
            if b > a:
                _trim(p, a - pos, b - a, f)
                keep.append(p)
            pos += pl
        c["Components"].value = keep
        c.length = n
    elif k == "NestedScope":
        for s in list(c["Slots"].value):
            _trim(s, off, n, f)
        c.length = n
    elif k == "Selector":
        try:
            _trim(c["Selected"].value, off, n, f)
        except Exception:  # noqa: BLE001
            pass
        c.length = n
    else:  # Filler, ScopeReference and the rest
        c.length = n


def _num(track: str) -> int:
    import re

    m = re.search(r"(\d+)", track or "")
    return int(m.group(1)) if m else 1


def _shift_scope(c, by: int) -> None:
    """Scope references count tracks down from where they are: a piece moved
    `by` tracks up reaches `by` further down, to the same track."""
    k = ai._kind(c)
    if k == "ScopeReference":
        try:
            c["RelativeSlot"].value = int(c["RelativeSlot"].value) + by
        except Exception:  # noqa: BLE001
            pass
        return
    for prop in ("Segments", "Components", "InputSegments", "Selected"):
        try:
            v = c[prop].value
        except Exception:  # noqa: BLE001
            continue
        for x in (v if isinstance(v, list) else [v]):
            if x is not None and hasattr(x, "keys"):
                _shift_scope(x, by)


def _track_pieces(seg, start: int) -> list[tuple[int, int, object]]:
    seq = ai._unwrap(seg)
    if seq is None or not hasattr(seq, "components"):
        return []
    return list(ai._pieces(seq, start))


def _track_transitions(seg, start: int) -> dict[int, object]:
    """The transitions on a track, by where the clip after them starts (the
    start of the overlap): {record frame: Transition}."""
    seq = ai._unwrap(seg)
    out: dict[int, object] = {}
    if seq is None or not hasattr(seq, "components"):
        return out
    pos = start
    for c in seq.components:
        if ai._kind(c) == "Transition":
            pos -= int(c.length or 0)
            out[pos] = c
            continue
        pos += int(c.length or 0)
    return out


def export(src_path: str, out_path: str, lay: dict, name: Optional[str] = None) -> dict:
    """Write the turnover AAF. {sequence, tracks, events, missing}."""
    import aaf2

    with aaf2.open(src_path, "r") as a, aaf2.open(out_path, "w") as b:
        b.dictionary.update(a.dictionary)
        mobs = list(a.content.toplevel())
        if not mobs:
            raise ai.AafError("The AAF has no sequence in it.")
        mob = mobs[0]
        start = 0
        for slot in mob.slots:
            if str(getattr(slot, "media_kind", "")) == "Timecode" and ai._kind(slot.segment) == "Timecode":
                start = int(slot.segment.start or 0)
                break
        pic_slot = next((s for s in mob.slots if str(getattr(s, "media_kind", "")) == "Picture"), None)
        if pic_slot is None:
            raise ai.AafError("The AAF has no picture tracks.")

        # The original tracks' pieces, by the names the import gave them.
        src_seg = ai._unwrap(pic_slot.segment)
        layers = ai._layers(src_seg)
        by_track: dict[str, list] = {}
        transitions: dict[str, dict] = {}
        if layers:
            for i, layer in enumerate(layers):
                by_track[f"V{i + 1}"] = _track_pieces(layer, start)
                transitions[f"V{i + 1}"] = _track_transitions(layer, start)
        else:
            by_track["V1"] = _track_pieces(pic_slot.segment, start)
            transitions["V1"] = _track_transitions(pic_slot.segment, start)

        new = b.create.CompositionMob()
        new.name = name or f"{mob.name or 'Sequence'} TURNOVER"
        try:
            new.usage = mob.usage
        except Exception:  # noqa: BLE001
            pass
        b.content.mobs.append(new)
        for slot in mob.slots:
            if str(getattr(slot, "media_kind", "")) == "Timecode":
                new.slots.append(slot.copy(root=b))
                break
        rate = pic_slot.edit_rate
        total = max([e["out"] for t in lay["tracks"] for e in t["events"]] + [start + 1]) - start
        seqs = []
        events = 0
        missing = 0
        dissolves = 0
        lost = 0
        for t in lay["tracks"]:
            seq = b.create.Sequence(media_kind="picture")
            comps: list = []
            pos = start
            # The piece and offset the last event was copied from, so a
            # dissolve into the next can lengthen it under the dissolve.
            last: Optional[tuple] = None
            # A fade to black after the last clip, waiting for the empty
            # stretch it fades into: (transition, frames).
            fade_out: Optional[tuple] = None

            def gap(n_frames: int) -> None:
                nonlocal fade_out, dissolves
                if fade_out is not None:
                    tr_o, fl = fade_out
                    comps.append(tr_o.copy(root=b))
                    n_frames += fl
                    dissolves += 1
                    fade_out = None
                comps.append(b.create.Filler("picture", n_frames))

            for e in t["events"]:
                if e["in"] > pos:
                    gap(e["in"] - pos)
                    pos = e["in"]
                    last = None
                # The piece the event came from: the one starting where its row
                # does; else the last to start before it (in a dissolve both
                # clips cover the overlap, and the incoming one is seen).
                cands = by_track.get(e["from_track"], [])
                piece = next(((p_in, p_len, comp) for p_in, p_len, comp in cands if p_in == e["row_in"]), None)
                if piece is None:
                    live = [(p_in, p_len, comp) for p_in, p_len, comp in cands if p_in <= e["in"] < p_in + p_len]
                    piece = max(live, key=lambda x: x[0]) if live else None
                n = e["out"] - e["in"]
                shift = _num(t["name"]) - _num(e["from_track"])
                if fade_out is not None:
                    fade_out = None  # straight on into another clip: a cut
                    lost += 1
                if piece is None:
                    comps.append(b.create.Filler("picture", n))
                    missing += 1
                    last = None
                else:
                    # A dissolve into this clip (fork): kept when the clip
                    # before it here is the one it dissolved from, cut so it
                    # runs on under the dissolve; else it's a cut.
                    d = int(e.get("dissolve") or 0)
                    tr = transitions.get(e["from_track"], {}).get(e["row_in"]) if d else None
                    if d:
                        p_prev = last
                        if (tr is not None and p_prev is not None and p_prev[3] == e["from_track"]
                                and p_prev[1] + p_prev[2] + d <= p_prev[0][1] and comps):
                            (pp_in, pp_len, pp_comp), p_off, p_n, _tr, p_shift = p_prev
                            longer = pp_comp.copy(root=b)
                            _trim(longer, p_off, p_n + d, b)
                            if p_shift:
                                _shift_scope(longer, p_shift)
                            comps[-1] = longer
                            comps.append(tr.copy(root=b))
                            dissolves += 1
                        else:
                            lost += 1
                    trs = transitions.get(e["from_track"], {})
                    t_in = trs.get(piece[0]) if e["in"] == piece[0] and not d else None
                    fi = int(t_in.length or 0) if t_in is not None else 0
                    if fi and (not comps or ai._kind(comps[-1]) == "Filler"):
                        # A fade up from black: the empty stretch before runs
                        # on under it.
                        if comps and ai._kind(comps[-1]) == "Filler":
                            comps[-1].length = int(comps[-1].length or 0) + fi
                        else:
                            comps.append(b.create.Filler("picture", fi))
                        comps.append(t_in.copy(root=b))
                        dissolves += 1
                    c = piece[2].copy(root=b)
                    off = e["in"] - piece[0]
                    if off or n != piece[1]:
                        _trim(c, off, n, b)
                    # Moved up a track (a comp to the VFX track): what it
                    # looks at below is the same track as before.
                    if shift:
                        _shift_scope(c, shift)
                    comps.append(c)
                    if e["out"] == piece[0] + piece[1]:
                        # A transition ending where this clip does: a fade
                        # out, if what follows here is empty.
                        t_out = next((x for k, x in trs.items() if k + int(x.length or 0) == e["out"] and k > piece[0]), None)
                        if t_out is not None:
                            fade_out = (t_out, int(t_out.length or 0))
                    events += 1
                    last = ((piece[0], piece[1], piece[2]), off, n, e["from_track"], shift)
                pos = e["out"]
            if pos < start + total or fade_out is not None:
                gap(max(0, start + total - pos))
            seq["Components"].value = comps
            seq.length = total
            seqs.append(seq)
        if len(seqs) == 1:
            segment = seqs[0]
        else:
            ns = b.create.NestedScope()
            ns["Slots"].value = seqs
            ns.media_kind = "picture"
            ns.length = total
            segment = ns
        tslot = new.create_timeline_slot(rate)
        tslot.segment = segment
        try:
            tslot.name = "V1"
        except Exception:  # noqa: BLE001
            pass

        # The clips' own mobs (master clips, sources), so Avid can relink.
        want = set()

        def walk(c):
            k = ai._kind(c)
            if k == "SourceClip":
                try:
                    if c.mob_id:
                        want.add(c.mob_id)
                except Exception:  # noqa: BLE001
                    pass
            for prop in ("Segments", "Components", "Slots", "InputSegments", "Selected", "Alternates"):
                try:
                    v = c[prop].value
                except Exception:  # noqa: BLE001
                    continue
                for x in (v if isinstance(v, list) else [v]):
                    if x is not None and hasattr(x, "keys"):
                        walk(x)

        walk(segment)
        done = set()
        queue = list(want)
        while queue:
            mid = queue.pop()
            if mid in done:
                continue
            done.add(mid)
            m = a.content.mobs.get(mid, None)
            if m is None:
                continue
            for dep in [m] + list(m.dependant_mobs()):
                if dep.mob_id not in b.content.mobs:
                    b.content.mobs.append(dep.copy(root=b))
        return {"sequence": new.name, "tracks": len(seqs), "events": events, "missing": missing,
                "dissolves": dissolves, "dissolves_cut": lost}
