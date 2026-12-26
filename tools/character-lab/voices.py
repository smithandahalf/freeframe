"""Offline pyannote adapter. stdin is signed 16 kHz mono little-endian PCM."""
import json
import os
import sys
import time
from pathlib import Path

os.environ.update(PYANNOTE_METRICS_ENABLED="0", HF_HUB_OFFLINE="1",
                  HF_HUB_DISABLE_TELEMETRY="1", TRANSFORMERS_OFFLINE="1",
                  DO_NOT_TRACK="1")


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('model',type=Path)
    parser.add_argument('--num-speakers',type=int)
    args = parser.parse_args()
    path = args.model.resolve(strict=True)
    if not (path / "config.yaml").is_file():
        raise ValueError("missing local Community-1 model")
    device = os.environ.get("FF_VOICE_DEVICE", "cpu")
    if device not in ("cpu", "mps"):
        raise ValueError("FF_VOICE_DEVICE must be cpu or mps")
    import torch
    # The default oneDNN LSTM fails to create its primitive on some ARM Macs.
    # Use native recurrent kernels on this platform, including CPU stages of MPS.
    if sys.platform == "darwin" and os.uname().machine == "arm64":
        torch.backends.mkldnn.enabled = False
    from pyannote.audio import Pipeline
    from contextlib import redirect_stdout

    # Consume the entire stream before reporting results. Keep the same voice
    # labels throughout the cut rather than restarting at each reel.
    with redirect_stdout(sys.stderr):
        pcm = bytearray(sys.stdin.buffer.read())
        if len(pcm) < 3200 or len(pcm) % 2:
            raise ValueError("incomplete PCM")
        wave = torch.frombuffer(pcm, dtype=torch.int16).float().div_(32768).view(1, -1)
        del pcm
        model = Pipeline.from_pretrained(str(path), token=False)
        if device == "mps" and not torch.backends.mps.is_available():
            raise RuntimeError("MPS is unavailable on this Mac")
        model.to(torch.device(device))
        timing = os.environ.get("FF_VOICE_TIMING") == "1"
        if timing:
            # Confirm both neural stages actually landed on the requested device.
            for stage in (model._segmentation.model, model._embedding.model_):
                if next(stage.parameters()).device.type != device:
                    raise RuntimeError("Unexpected inference device")
            if device == "mps":
                torch.mps.synchronize()
            start = time.perf_counter()
        result = model({"waveform": wave, "sample_rate": 16000}, num_speakers=args.num_speakers)
        if timing:
            if device == "mps":
                torch.mps.synchronize()
            print(f"FF_INFERENCE_SECONDS={time.perf_counter()-start:.6f}",file=sys.stderr)
        groups = {}
        turns = [{"start": float(t.start), "end": float(t.end),
                  "group": groups.setdefault(label, len(groups))}
                 for t, label in result.speaker_diarization if t.end > t.start]
    if not turns:
        raise ValueError("no voice turns")
    json.dump(turns, sys.stdout, allow_nan=False)


if __name__ == "__main__":
    main()
