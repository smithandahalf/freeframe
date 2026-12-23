"""A made-up feature's AAF data, as an import stores it: the size and shape of
a real one (1,300 cuts on several picture tracks, titles, comps, opticals,
sound), so the editorial pages can be timed and compared without one."""
import random

FPS = 24
START = 86400
REELS = [{"reel": n + 1, "frame": START + n * 28800} for n in range(5)]
TRACKS = (
    [{"name": f"V{n}", "kind": "picture", "muted": n == 6, "clips": 0, "vfx": False, "music": False, "pull": n < 5} for n in range(1, 7)]
    + [{"name": "VFX ID", "kind": "picture", "muted": False, "clips": 29, "vfx": True, "music": False}]
    + [{"name": f"MX {n:02d}", "kind": "sound", "muted": False, "clips": 40, "vfx": False, "music": True} for n in range(1, 5)]
    + [{"name": f"DX {n:02d}", "kind": "sound", "muted": False, "clips": 900, "vfx": False, "music": False} for n in range(1, 13)]
)


def film(seed: int = 1, cuts: int = 1300, uses: int = 9000) -> dict:
    """The import's columns. Another seed is another cut of the same film:
    some shots trimmed, some gone."""
    base = random.Random(7)
    vary = random.Random(seed)
    picture, opticals, shots, sound = [], [], [], []
    at = START
    places = []
    for i in range(cuts):
        length = base.choice([18, 27, 40, 55, 77, 102, 150, 192, 260])
        src = base.randrange(3_000_000)
        tape = f"{base.randrange(1, 140):03d}{base.choice('ABCDEF')}_{base.randrange(1, 9):02d}"
        if seed != 1 and vary.random() < 0.02:
            continue
        if seed != 1 and vary.random() < 0.05:
            length = max(12, length - vary.randrange(1, 12))
        places.append((at, length))
        fx = [{"name": "Reframe", "label": "Reframe", "settings": "Zoom 109.9%", "keyframed": False}]
        if i % 9 == 0:
            fx.append({"name": "Resize", "label": "Resize", "settings": f"Scale {100 + i % 30}%", "keyframed": i % 18 == 0})
        clip = {"track": "V1", "in": at, "out": at + length, "clip": f"{tape}*", "tape": tape, "file": f"A_{i:04d}C{i % 40:03d}.mxf",
                "src": src, "src_fps": FPS, "speed": 1.0, "effects": ["SpatialAdapter"] + (["Resize"] if i % 9 == 0 else []),
                "comments": {"scene": str(i % 80), "take": "3", "camroll": tape}, "avail": [src - 200, src + length + 400],
                "fade_in": 24 if i == 0 else 0, "fade_out": 0}
        picture.append(clip)
        opticals.append({"track": "V1", "in": at, "out": at + length, "kind": "clip", "clip": clip["clip"], "fx": fx})
        if i % 17 == 5:
            picture.append({**clip, "track": "V2", "in": at + 4, "out": at + length - 2, "clip": f"split_{i}", "tape": f"S{i:03d}",
                            "src": src + 90})
            opticals.append({"track": "V2", "in": at + 4, "out": at + length - 2, "kind": "clip", "clip": f"split_{i}", "fx": fx[:1]})
        if i % 60 == 11:
            picture.append({**clip, "track": "V4", "in": at, "out": at + min(length, 60), "clip": f"title_{i}", "tape": "", "file": "",
                            "src": None, "src_fps": None, "over": True})
        if i % 90 == 30:
            picture.append({**clip, "track": "V3", "in": at - 6, "out": at + length})
            opticals.append({"track": "V3", "in": at - 6, "out": at, "kind": "transition", "clip": clip["clip"],
                             "fx": [{"name": "Transition", "label": "Dissolve", "settings": "6f", "keyframed": False}]})
        at += length
    for n in range(29):
        a, length = places[(n * 43 + 9) % len(places)]
        sid = f"FLM_{n:03d}_010"
        shots.append({"track": "VFX ID", "text": sid + ("\nclean up" if n % 3 == 0 else ""), "in": a, "out": a + length})
        if n % 2:
            picture.append({"track": "V5", "in": a, "out": a + length, "clip": f"{sid}_comp_v0{n % 4 + 1}", "tape": f"{sid}_comp_v0{n % 4 + 1}",
                            "file": f"{sid}_comp.mov", "src": 86400 + 1001, "src_fps": FPS, "speed": 1.0, "effects": [], "comments": {},
                            "avail": None, "fade_in": 0, "fade_out": 0})
    for n in range(uses):
        a, length = places[n % len(places)]
        music = n % 150 == 0
        sound.append({"track": f"MX {n % 4 + 1:02d}" if music else f"DX {n % 12 + 1:02d}", "in": a, "out": a + length * (6 if music else 1),
                      "source": f"Cue {n % 60}" if music else f"{n % 90}A-{n % 7}", "src": n * 40, "fade_in": 0, "fade_out": 12 if music else 0})
    return {"file_name": f"film_v{seed}.aaf", "sequence_name": f"FILM v{seed}", "fps": FPS, "start_frame": START, "reels": REELS,
            "tracks": TRACKS, "uses": sound, "shots": shots, "picture": picture, "opticals": opticals, "frame_offset": 0}
