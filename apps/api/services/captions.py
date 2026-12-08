"""SRT and WebVTT from transcript segments ({"start", "end", "text"} in seconds)."""


def _clock(seconds: float, sep: str) -> str:
    ms_total = max(0, int(round(float(seconds) * 1000)))
    hours, rem = divmod(ms_total, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}{sep}{ms:03d}"


def _cue_text(text: str) -> str:
    # A blank line ends a cue in both formats, and "-->" inside text confuses
    # parsers; neither belongs in a caption line.
    lines = [ln.strip() for ln in str(text).replace("-->", "->").splitlines()]
    return "\n".join(ln for ln in lines if ln)


def to_srt(segments: list[dict]) -> str:
    blocks = []
    for i, seg in enumerate(segments, start=1):
        text = _cue_text(seg.get("text", ""))
        if not text:
            continue
        blocks.append(
            f"{len(blocks) + 1}\n{_clock(seg['start'], ',')} --> {_clock(seg['end'], ',')}\n{text}\n"
        )
    return "\n".join(blocks)


def to_vtt(segments: list[dict]) -> str:
    blocks = ["WEBVTT\n"]
    for seg in segments:
        text = _cue_text(seg.get("text", ""))
        if not text:
            continue
        blocks.append(f"{_clock(seg['start'], '.')} --> {_clock(seg['end'], '.')}\n{text}\n")
    return "\n".join(blocks)
