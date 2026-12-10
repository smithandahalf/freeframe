"use client";

/**
 * Audio meters over the player (fork): a bar per channel (sample-accurate
 * true peak, 4x oversampled) with peak hold, and loudness to EBU R128 /
 * BS.1770: momentary, short-term and integrated LUFS plus the highest true
 * peak, so a mix can be checked against -24 LKFS broadcast or -14 LUFS
 * streaming targets during review.
 *
 * The meters tap the <video> through Web Audio. That reroutes the element's
 * sound through an AudioContext for the rest of the page's life (an element
 * can only ever be connected once), so the graph is made on the first click
 * of the meter button, which is also the gesture the browser needs to let
 * the context play. The player's own volume is undone in the readings, so
 * turning it down does not lower the meters; muting does silence them.
 */
import * as React from "react";
import { RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  blockLoudness,
  channelLabels,
  channelWeights,
  integratedLoudness,
  meanLoudness,
  toDb,
  truePeak,
} from "@/lib/loudness";

const MAX_CH = 6;

interface Graph {
  ctx: AudioContext;
  raw: AnalyserNode[];
  k: AnalyserNode[];
}

const graphs = new WeakMap<HTMLMediaElement, Graph>();

/** Whether Web Audio may read this element: hls.js (MSE, blob: URLs) and
 *  same-origin files can; Safari's native HLS from another origin would
 *  play silence through the graph, so it is never connected. */
export function canMeter(el: HTMLMediaElement | null): boolean {
  if (!el || typeof window === "undefined" || !("AudioContext" in window)) return false;
  const src = el.currentSrc || el.src;
  if (!src) return false;
  if (src.startsWith("blob:")) return true;
  try {
    return new URL(src, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

function graphFor(el: HTMLMediaElement): Graph | null {
  const existing = graphs.get(el);
  if (existing) return existing;
  try {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(el);
    src.connect(ctx.destination);

    // Analysers only run when something pulls them, so they feed a silent
    // gain into the destination.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);

    const split = ctx.createChannelSplitter(MAX_CH);
    src.connect(split);
    // K-weighting: the BS.1770 pre-filter (high shelf) and RLB high-pass.
    const shelf = ctx.createBiquadFilter();
    shelf.type = "highshelf";
    shelf.frequency.value = 1681;
    shelf.gain.value = 4;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 38;
    hp.Q.value = 0.5;
    src.connect(shelf);
    shelf.connect(hp);
    const ksplit = ctx.createChannelSplitter(MAX_CH);
    hp.connect(ksplit);

    const raw: AnalyserNode[] = [];
    const k: AnalyserNode[] = [];
    for (let i = 0; i < MAX_CH; i++) {
      const a = ctx.createAnalyser();
      a.fftSize = 2048;
      split.connect(a, i);
      a.connect(sink);
      raw.push(a);
      const b = ctx.createAnalyser();
      b.fftSize = 32768;
      ksplit.connect(b, i);
      b.connect(sink);
      k.push(b);
    }
    const g = { ctx, raw, k };
    graphs.set(el, g);
    return g;
  } catch {
    return null;
  }
}

interface Reading {
  channels: number;
  peaks: number[]; // dBFS, decaying display value
  holds: number[]; // dBFS, peak hold
  momentary: number;
  shortTerm: number;
  integrated: number;
  maxTruePeak: number;
  muted: boolean;
}

const EMPTY: Reading = {
  channels: 2,
  peaks: [-Infinity, -Infinity],
  holds: [-Infinity, -Infinity],
  momentary: -Infinity,
  shortTerm: -Infinity,
  integrated: -Infinity,
  maxTruePeak: -Infinity,
  muted: false,
};

function useMeters(videoRef: React.RefObject<HTMLVideoElement | null>, resetKey: unknown) {
  const [reading, setReading] = React.useState<Reading>(EMPTY);
  const [problem, setProblem] = React.useState<string | null>(null);
  const resetRef = React.useRef(0);
  const reset = React.useCallback(() => {
    resetRef.current++;
  }, []);

  React.useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    // State is only ever set from animation frames, never during the effect.
    const fail = (msg: string) => {
      const id = requestAnimationFrame(() => setProblem(msg));
      return () => cancelAnimationFrame(id);
    };
    if (!canMeter(el)) return fail("Meters aren't available in this browser's player.");
    const g = graphFor(el);
    if (!g) return fail("Couldn't start the audio meters.");
    void g.ctx.resume().catch(() => {});

    const rawBuf = new Float32Array(g.raw[0].fftSize);
    const kBuf = new Float32Array(g.k[0].fftSize);
    const blockLen = Math.min(kBuf.length, Math.round(g.ctx.sampleRate * 0.4));
    let channels = 0;
    let blocks: number[] = []; // every 100 ms while playing, for integrated
    let recent: number[] = []; // last 3 s, for short-term
    let peaks = new Array(MAX_CH).fill(-Infinity);
    let holds = new Array(MAX_CH).fill(-Infinity);
    let holdAt = new Array(MAX_CH).fill(0);
    let maxTp = -Infinity;
    let lastBlock = 0;
    let lastPaint = 0;
    let lastTick = performance.now();
    let seenReset = resetRef.current;
    let momentary = -Infinity;
    let raf = 0;

    let first = true;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (first) {
        first = false;
        setProblem(null);
      }
      if (seenReset !== resetRef.current) {
        seenReset = resetRef.current;
        blocks = [];
        recent = [];
        maxTp = -Infinity;
        holds = holds.map(() => -Infinity);
      }
      const dt = (now - lastTick) / 1000;
      lastTick = now;
      // Undo the player's volume slider; a muted element reads silence.
      const vol = el.muted ? 0 : el.volume;
      const comp = vol > 0 ? -toDb(vol) : 0;

      for (let i = 0; i < MAX_CH; i++) {
        g.raw[i].getFloatTimeDomainData(rawBuf);
        // Oversampling only matters near the top; skip it for quiet audio.
        let sp = 0;
        for (let j = 0; j < rawBuf.length; j++) {
          const a = Math.abs(rawBuf[j]);
          if (a > sp) sp = a;
        }
        const tp = toDb(sp > 0.25 ? truePeak(rawBuf) : sp) + comp;
        if (tp > -90 && i + 1 > channels) channels = i + 1;
        peaks[i] = Math.max(tp, peaks[i] - 24 * dt); // 24 dB/s fall
        if (tp >= holds[i] || now - holdAt[i] > 2000) {
          holds[i] = tp;
          holdAt[i] = now;
        }
        if (i < channels && tp > maxTp && !el.paused) maxTp = tp;
      }

      if (now - lastBlock >= 100) {
        lastBlock = now;
        const n = Math.max(channels, 1);
        const ms: number[] = [];
        const scale = Math.pow(10, comp / 10);
        for (let i = 0; i < n; i++) {
          g.k[i].getFloatTimeDomainData(kBuf);
          let sum = 0;
          for (let j = kBuf.length - blockLen; j < kBuf.length; j++) sum += kBuf[j] * kBuf[j];
          ms.push((sum / blockLen) * scale);
        }
        momentary = vol > 0 ? blockLoudness(ms, channelWeights(n)) : -Infinity;
        if (!el.paused && vol > 0) {
          blocks.push(momentary);
          recent.push(momentary);
          if (recent.length > 30) recent.shift();
          if (blocks.length > 36000) blocks.shift(); // an hour
        }
      }

      if (now - lastPaint >= 33) {
        lastPaint = now;
        const n = channels === 1 ? 1 : Math.max(channels, 2);
        setReading({
          channels: n,
          peaks: peaks.slice(0, n),
          holds: holds.slice(0, n),
          momentary,
          shortTerm: el.paused ? -Infinity : meanLoudness(recent),
          integrated: integratedLoudness(blocks),
          maxTruePeak: maxTp,
          muted: vol === 0,
        });
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [videoRef, resetKey]);

  return { reading, problem, reset };
}

const SCALE = [0, -6, -12, -18, -24, -36, -48, -60];
const FLOOR = -60;
const pct = (db: number) => Math.max(0, Math.min(1, (db - FLOOR) / -FLOOR)) * 100;
const num = (v: number, digits = 1) => (Number.isFinite(v) && v > -70 ? v.toFixed(digits) : "—");

export function AudioMeters({
  videoRef,
  versionKey,
  className,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Integrated loudness starts over when this changes (a new version). */
  versionKey?: string;
  className?: string;
}) {
  const { reading, problem, reset } = useMeters(videoRef, versionKey);
  const labels = channelLabels(reading.channels);
  const muted = reading.muted;

  return (
    <div
      className={cn(
        "pointer-events-auto flex select-none gap-3 rounded-lg bg-black/70 px-3 py-2.5 text-white backdrop-blur-sm",
        className,
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {problem ? (
        <p className="w-40 text-[11px] text-white/70">{problem}</p>
      ) : (
        <>
          <div className="flex gap-1.5">
            <div className="relative h-40 w-5 text-[9px] text-white/50 tabular-nums">
              {SCALE.map((s) => (
                <span key={s} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - pct(s)}%` }}>
                  {s}
                </span>
              ))}
            </div>
            {labels.map((label, i) => (
              <div key={label + i} className="flex flex-col items-center gap-1">
                <div className="relative h-40 w-2.5 overflow-hidden rounded-sm bg-white/10">
                  <div
                    className="absolute inset-x-0 bottom-0"
                    style={{
                      height: `${pct(reading.peaks[i] ?? -Infinity)}%`,
                      background:
                        "linear-gradient(to top, #22c55e 0%, #22c55e 75%, #eab308 75%, #eab308 92%, #ef4444 92%)",
                      backgroundSize: "100% 10rem",
                      backgroundPosition: "bottom",
                    }}
                  />
                  {Number.isFinite(reading.holds[i]) && (
                    <div
                      className={cn("absolute inset-x-0 h-px", (reading.holds[i] ?? -99) > -1 ? "bg-red-400" : "bg-white")}
                      style={{ bottom: `${pct(reading.holds[i])}%` }}
                    />
                  )}
                </div>
                <span className="text-[9px] text-white/60">{label}</span>
              </div>
            ))}
          </div>
          <dl className="grid grid-cols-[auto_auto] content-start gap-x-2 gap-y-1 text-[11px] tabular-nums">
            <dt className="text-white/50" title="Momentary loudness (400 ms)">M</dt>
            <dd className="text-right font-mono">{num(reading.momentary)}</dd>
            <dt className="text-white/50" title="Short-term loudness (3 s)">S</dt>
            <dd className="text-right font-mono">{num(reading.shortTerm)}</dd>
            <dt className="text-white/50" title="Integrated loudness while playing">I</dt>
            <dd className="text-right font-mono font-semibold">{num(reading.integrated)}</dd>
            <dt className="col-span-2 -mb-0.5 mt-1 text-[9px] uppercase tracking-wider text-white/40">LUFS</dt>
            <dt className="text-white/50" title="Highest true peak while playing">TP</dt>
            <dd
              className={cn(
                "text-right font-mono",
                reading.maxTruePeak > -1 ? "text-red-400" : reading.maxTruePeak > -2 ? "text-yellow-300" : "",
              )}
            >
              {num(reading.maxTruePeak)}
            </dd>
            <dt className="col-span-2 -mb-0.5 mt-1 text-[9px] uppercase tracking-wider text-white/40">dBTP max</dt>
            <dd className="col-span-2 mt-1.5 flex items-center justify-between gap-2">
              {muted ? <span className="text-[10px] text-yellow-300">Muted</span> : <span />}
              <button
                type="button"
                onClick={reset}
                title="Start integrated loudness and max peak over"
                aria-label="Reset loudness"
                className="rounded p-0.5 text-white/60 hover:bg-white/10 hover:text-white"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </dd>
          </dl>
        </>
      )}
    </div>
  );
}
