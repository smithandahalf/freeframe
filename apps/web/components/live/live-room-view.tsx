"use client";

/**
 * Live Room (fork): the room itself, shared by members (inside the app) and
 * guests (a join link, no account). The program feed from OBS is big; every
 * webcam sits beside it.
 */
import * as React from "react";
import Link from "next/link";
import { Activity, ArrowLeft, AudioLines, Loader2, Maximize2, Minimize2, Monitor, MonitorOff, Users, Mic, MicOff, Radio, Video, VideoOff, Volume2, VolumeX } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  LiveError,
  OffAirError,
  publish,
  retryDelay,
  watch,
  type LivePerson,
  type LiveRoom,
  type LiveSession,
  type LiveStream,
  type SelfState,
  isCancelled,
  SETUP_PRIORITY,
  type PollExtras,
  openSessions,
} from "@/lib/live";
import { useDucking } from "@/lib/live-ducking";
import {
  CAMERA_PROFILES,
  captureConstraints,
  DEFAULT_PROFILE,
  ProfileApplier,
  readSend,
  saveChoice,
  savedChoice,
  sendStrained,
  roomForUp,
  AUTO_LADDER,
  videoSender,
  type CameraChoice,
  type CameraProfileId,
  type SendHealth,
  type SendTotals,
} from "@/lib/live-camera";
import { CameraController, replaceMic } from "@/lib/live-camera-control";
import { autoActivated, autoExpire, autoInterrupted, autoShed, autoStep, autoWantsUp, CAMERA_AUTO, PROGRAM_AUTO, startAuto, type AutoState } from "@/lib/live-auto";
import { describePerson, explainEstimate, extraForUp, kbps, LEVEL_NAME, nextSteadySince, programHealth, roomAllowsUp, roomChecks, routeOf, sampleProgram, type Health, type ProgramSample, type RoomChecks } from "@/lib/live-health";
import { CAMERA_FLOW, flowStep, PROGRAM_FLOW, startFlow, STALL_REASON, type FlowSample } from "@/lib/live-watchdog";
import { bufferCounters, intervalBufferMs, type BufferCounters } from "@/lib/live-stats";
import { steadyNow } from "@/lib/live-steady";

interface LiveStats {
  width: number;
  height: number;
  fps: number;
  kbps: number;
  lossPct: number;
  freezes: number;
  dropped: number;
  videoBufferMs: number;
  audioBufferMs: number;
  audioChannels: number;
}

/** The numbers that say whether playback is smooth: frame rate, bitrate,
 * packet loss, freezes, and how much each track is buffered. */
interface StatsMark {
  bytes: number;
  at: number;
  received: number;
  lost: number;
  videoBuffer: BufferCounters | null;
  audioBuffer: BufferCounters | null;
}

async function readStats(
  pc: RTCPeerConnection,
  prev: StatsMark | null,
): Promise<{ stats: LiveStats; mark: StatsMark } | null> {
  let report: RTCStatsReport;
  try {
    report = await pc.getStats();
  } catch {
    return null;
  }
  // Loosely typed: these fields vary by browser.
  let video: Record<string, number> | null = null;
  let audio: Record<string, number> | null = null;
  const codecs = new Map<string, Record<string, number>>();
  report.forEach((r) => {
    const s = r as unknown as Record<string, number> & { type: string; kind?: string; id: string };
    if (s.type === "inbound-rtp" && s.kind === "video") video = s;
    if (s.type === "inbound-rtp" && s.kind === "audio") audio = s;
    if (s.type === "codec") codecs.set(s.id, s);
  });
  const v = video as Record<string, number> | null;
  const a = audio as Record<string, number> | null;
  if (!v) return null;
  const at = performance.now();
  const bytes = v.bytesReceived ?? 0;
  const kbps = prev ? ((bytes - prev.bytes) * 8) / (at - prev.at) : 0;
  const received = v.packetsReceived ?? 0;
  const lost = Math.max(0, v.packetsLost ?? 0);
  // Buffers over the last interval, not since connecting (lib/live-stats).
  const videoBuffer = bufferCounters(v);
  const audioBuffer = bufferCounters(a);
  const audioCodec = a ? codecs.get(String((a as unknown as { codecId?: string }).codecId)) : undefined;
  return {
    stats: {
      width: v.frameWidth ?? 0,
      height: v.frameHeight ?? 0,
      fps: v.framesPerSecond ?? 0,
      kbps,
      // Over the last interval, not since connecting, so it shows trouble now.
      lossPct: (() => {
        const r = received - (prev?.received ?? 0);
        const l = lost - (prev?.lost ?? 0);
        return r + l > 0 ? (Math.max(0, l) / (r + l)) * 100 : 0;
      })(),
      freezes: v.freezeCount ?? 0,
      dropped: v.framesDropped ?? 0,
      videoBufferMs: intervalBufferMs(videoBuffer, prev?.videoBuffer ?? null) ?? 0,
      audioBufferMs: intervalBufferMs(audioBuffer, prev?.audioBuffer ?? null) ?? 0,
      audioChannels: audioCodec?.channels ?? 0,
    },
    mark: { bytes, at, received, lost, videoBuffer, audioBuffer },
  };
}

type VideoWithFrames = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/** The time, from outside the component (handlers only). */
const nowMs = () => Date.now();

/** Outside the component: setting a property on an element is an effect. */
function fadeVolume(v: HTMLVideoElement, volume: number) {
  v.volume = Math.max(0, Math.min(1, volume));
}

/** One incoming stream, reconnecting while it is shown. */
export function LiveVideo({
  path,
  token,
  iceServers,
  muted,
  className,
  tokenInQuery = false,
  onStream,
  program = false,
  bufferMs = 0,
  showStats = false,
  onStats,
  onState,
  relay = false,
  onSteady,
  fadingOut = false,
  audioOnly = false,
  cover,
  onAuthError,
}: {
  /** The room's credentials were refused: the page fetches fresh ones,
   *  which the next attempt uses without restarting anything else. */
  onAuthError?: () => void;
  /** Sound only: no picture is asked for (lib/live WatchOptions). */
  audioOnly?: boolean;
  /** Shown over the picture (a camera that's off, or sound only). */
  cover?: React.ReactNode;
  /** Connect only through the TURN relay (set by a project member). */
  relay?: boolean;
  /** The picture has played smoothly for a moment after starting (about
   * 1.5 s with frames still arriving), so it can take over from another. */
  onSteady?: () => void;
  /** Being replaced: its sound fades out quickly. */
  fadingOut?: boolean;
  path: string;
  token: string;
  iceServers: RTCIceServer[];
  muted: boolean;
  className?: string;
  tokenInQuery?: boolean;
  /** The incoming stream once it arrives (null when this tile goes away). */
  onStream?: (path: string, stream: MediaStream | null) => void;
  /** The program feed: marked for the ducking loop (lib/live-ducking), and
   * asked for in stereo. */
  program?: boolean;
  /** Playout buffer in ms (lib/live WatchOptions). */
  bufferMs?: number;
  showStats?: boolean;
  /** Stats every second, shown or not (the quality chooser watches them). */
  onStats?: (stats: LiveStats) => void;
  /** live, connecting, or failed (three failed attempts in a row). */
  onState?: (state: "live" | "connecting" | "failed") => void;
}) {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  // The token and relay servers are read at each attempt, not watched:
  // renewed ones (a long session) are used by the next reconnect, and a
  // connection that's playing isn't torn down for them.
  const creds = React.useRef({ token, iceServers });
  const kick = React.useRef<() => void>(() => {});
  const onAuthErrorRef = React.useRef(onAuthError);
  React.useEffect(() => {
    creds.current = { token, iceServers };
    onAuthErrorRef.current = onAuthError;
  });
  // New credentials while waiting to retry: try now.
  React.useEffect(() => {
    kick.current();
  }, [token]);
  const onStreamRef = React.useRef(onStream);
  const onStatsRef = React.useRef(onStats);
  const onStateRef = React.useRef(onState);
  const onSteadyRef = React.useRef(onSteady);
  React.useEffect(() => {
    onSteadyRef.current = onSteady;
    onStreamRef.current = onStream;
    onStatsRef.current = onStats;
    onStateRef.current = onState;
  });
  const wantStats = showStats || Boolean(onStats);
  const [state, setState] = React.useState<"connecting" | "live" | "retrying" | "offair">("connecting");
  // Failed attempts in a row. Signalling works over the normal web
  // connection, so a network that blocks the media port shows up as the
  // connection failing again and again; past a few, say so.
  const [failures, setFailures] = React.useState(0);
  // Why the last attempt failed, shown under the message so a report says
  // where it broke: the request (blocked, refused) or the media connection.
  const [lastError, setLastError] = React.useState<string | null>(null);
  const sessionRef = React.useRef<LiveSession | null>(null);
  const bufferRef = React.useRef(bufferMs);
  const [stats, setStats] = React.useState<LiveStats | null>(null);

  // Steady (lib/live-steady): settled after its first frames, or slow but
  // still playing after 6 s. Only on recent frames: a feed that started and
  // then froze never takes over from a working one. Frames come from
  // requestVideoFrameCallback, or where there's none, from the clock moving.
  React.useEffect(() => {
    const v = videoRef.current as VideoWithFrames | null;
    if (!v) return;
    let firstAt = 0;
    let done = false;
    let handle = 0;
    let check: ReturnType<typeof setInterval> | undefined;
    let clock: ReturnType<typeof setInterval> | undefined;
    let frames: number[] = [];
    let lastTime = -1;
    const judge = () => {
      if (done) return;
      const now = performance.now();
      frames = frames.filter((t) => now - t < 1000);
      if (steadyNow(firstAt, now, frames)) {
        done = true;
        clearInterval(check);
        clearInterval(clock);
        onSteadyRef.current?.();
      }
    };
    const frame = () => {
      frames.push(performance.now());
      judge();
      if (!done && v.requestVideoFrameCallback) handle = v.requestVideoFrameCallback(frame);
    };
    const playing = () => {
      if (firstAt) return;
      firstAt = performance.now();
      if (v.requestVideoFrameCallback) handle = v.requestVideoFrameCallback(frame);
      else {
        clock = setInterval(() => {
          if (v.currentTime !== lastTime && !v.paused) frames.push(performance.now());
          lastTime = v.currentTime;
        }, 100);
      }
      // A feed whose frames slowed or stopped is judged again as time passes.
      check = setInterval(judge, 500);
    };
    v.addEventListener("playing", playing);
    return () => {
      v.removeEventListener("playing", playing);
      clearInterval(check);
      clearInterval(clock);
      if (handle) v.cancelVideoFrameCallback?.(handle);
    };
  }, []);

  // Replaced by the next feed: fade its sound out over a fifth of a second,
  // under the new one coming in.
  React.useEffect(() => {
    if (!fadingOut) return;
    const v = videoRef.current;
    if (!v) return;
    const from = v.volume;
    const start = performance.now();
    let raf = 0;
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / 200);
      fadeVolume(v, from * (1 - t));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [fadingOut]);

  // A new buffer applies to the running session, no reconnect.
  React.useEffect(() => {
    bufferRef.current = bufferMs;
    sessionRef.current?.setBuffer?.(bufferMs);
  }, [bufferMs]);

  React.useEffect(() => {
    let session: LiveSession | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let flowTimer: ReturnType<typeof setInterval> | undefined;
    let fails = 0;
    // Retries back off (quick for a hiccup, up to 30 s), and try again at
    // once when the browser says it's back online or the tab comes back.
    let attempt = 0;
    let waiting = false;
    const ctl = new AbortController();
    const again = (delay: number) => {
      clearTimeout(timer);
      waiting = true;
      timer = setTimeout(() => {
        waiting = false;
        start();
      }, delay);
    };
    const now = () => {
      if (!waiting || stopped) return;
      clearTimeout(timer);
      waiting = false;
      attempt = 0;
      start();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") now();
    };
    kick.current = now;
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", onVisible);
    const failed = (reason: string) => {
      fails += 1;
      setFailures(fails);
      setLastError(reason);
      onStateRef.current?.(fails >= 3 ? "failed" : "connecting");
    };

    const restart = (delay: number) => {
      failed("Video connection failed after it was set up (the network may block the media port)");
      clearTimeout(grace);
      session?.close();
      sessionRef.current = null;
      setState("retrying");
      again(Math.max(delay, retryDelay(attempt++)));
    };

    const start = async () => {
      try {
        const { token, iceServers } = creds.current;
        session = await watch(path, token, iceServers, (stream) => {
          onStreamRef.current?.(path, stream);
          if (videoRef.current && videoRef.current.srcObject !== stream) {
            videoRef.current.srcObject = stream;
            videoRef.current.play().catch(() => {});
          }
        }, tokenInQuery, {
          bufferMs: bufferRef.current,
          stereo: program,
          relay,
          audioOnly,
          signal: ctl.signal,
          priority: program ? SETUP_PRIORITY.program : audioOnly ? SETUP_PRIORITY.voice : SETUP_PRIORITY.picture,
        });
        if (stopped) {
          session.close();
          return;
        }
        sessionRef.current = session;
        // watch() comes back once the media is connected.
        setState("live");
        attempt = 0;
        fails = 0;
        setFailures(0);
        onStateRef.current?.("live");
        // Frozen-stream watchdog (lib/live-watchdog): "connected" with
        // nothing arriving is a stall; set up again.
        const watched = session;
        let flow = startFlow(performance.now());
        clearInterval(flowTimer);
        // Whether the server agreed to send a picture on this connection.
        const expectVideo = () =>
          watched.pc
            .getTransceivers()
            .some((t) => t.receiver.track?.kind === "video" && (t.currentDirection === "recvonly" || t.currentDirection === "sendrecv"));
        flowTimer = setInterval(async () => {
          if (stopped || sessionRef.current !== watched) return clearInterval(flowTimer);
          // getStats that fails or never answers counts as no statistics.
          const report = await Promise.race([
            watched.pc.getStats().catch(() => null),
            new Promise<null>((r) => setTimeout(() => r(null), 3000)),
          ]);
          if (stopped || sessionRef.current !== watched) return;
          const sample: FlowSample = { ok: report !== null, expectVideo: expectVideo(), hidden: document.visibilityState === "hidden" };
          report?.forEach((r) => {
            if (r.type !== "inbound-rtp" || (r.kind !== "video" && r.kind !== "audio")) return;
            const k = r.kind as "video" | "audio";
            if (typeof r.bytesReceived === "number") sample[k] = (sample[k] ?? 0) + r.bytesReceived;
            if (k === "video" && typeof r.framesDecoded === "number") sample.framesDecoded = (sample.framesDecoded ?? 0) + r.framesDecoded;
          });
          const step = flowStep(flow, sample, performance.now(), program ? PROGRAM_FLOW : CAMERA_FLOW);
          flow = step.state;
          if (step.stalled && !stopped && sessionRef.current === watched) {
            clearInterval(flowTimer);
            failed(STALL_REASON[step.stalled]);
            clearTimeout(grace);
            watched.close();
            sessionRef.current = null;
            setState("retrying");
            again(retryDelay(attempt++));
          }
        }, 2000);
        session.pc.addEventListener("connectionstatechange", () => {
          const s = session?.pc.connectionState;
          if (stopped) return;
          if (s === "failed" || s === "closed") restart(1000);
          else if (s === "disconnected") {
            // Often a hiccup that ICE recovers from by itself in a second or
            // two; tearing down at once turned every wobble into a black gap.
            clearTimeout(grace);
            grace = setTimeout(() => {
              const now = session?.pc.connectionState;
              if (!stopped && (now === "disconnected" || now === "failed")) restart(500);
            }, 4000);
          } else if (s === "connected") {
            clearTimeout(grace);
            attempt = 0;
            fails = 0;
            setFailures(0);
            onStateRef.current?.("live");
          }
        });
      } catch (err) {
        if (stopped) return;
        if (err instanceof OffAirError) {
          // Reached the server fine; there is just no feed yet (OBS off).
          // Not a failure, and not the network's fault: keep waiting.
          fails = 0;
          setFailures(0);
          onStateRef.current?.("connecting");
          setState("offair");
          again(3000);
          return;
        }
        // Called off (this player is going): nothing to retry. Anything else,
        // timeouts included, retries, so the loop can't stop on its own.
        if (isCancelled(err) && ctl.signal.aborted) return;
        failed(
          err instanceof LiveError
            ? err.kind === "auth"
              ? "Not allowed in this room any more (sign in again, or ask for a new link)"
              : err.kind === "timeout"
                ? "The live server took too long to answer (a lighter copy may still be starting)"
                : err.kind === "server"
                  ? `The live server isn't answering properly (${err.status ?? "error"}); it may be restarting`
                  : err.message
            : err instanceof TypeError
              ? "Couldn't reach the server for video (request blocked or no connection)"
              : err instanceof Error
                ? err.message
                : "Unknown error",
        );
        setState("retrying");
        // Refused: ask for fresh credentials, and try again slowly (or at
        // once when they arrive).
        if (err instanceof LiveError && err.kind === "auth") onAuthErrorRef.current?.();
        again(err instanceof LiveError && err.kind === "auth" ? 30_000 : retryDelay(attempt++));
      }
    };
    start();
    return () => {
      stopped = true;
      ctl.abort();
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(timer);
      clearTimeout(grace);
      clearInterval(flowTimer);
      kick.current = () => {};
      session?.close();
      sessionRef.current = null;
      onStreamRef.current?.(path, null);
    };
  }, [path, tokenInQuery, program, relay, audioOnly]);

  // Connection stats, once a second, while shown or watched.
  React.useEffect(() => {
    if (!wantStats) return;
    let prev: StatsMark | null = null;
    let pcSeen: RTCPeerConnection | null = null;
    const timer = setInterval(async () => {
      const pc = sessionRef.current?.pc;
      if (!pc) return;
      if (pc !== pcSeen) {
        pcSeen = pc; // a reconnect: start the deltas over
        prev = null;
      }
      const next = await readStats(pc, prev);
      if (next) {
        const first = prev === null;
        prev = next.mark;
        setStats(next.stats);
        if (!first) onStatsRef.current?.(next.stats);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [wantStats]);

  return (
    <div className={cn("relative overflow-hidden bg-black", className)}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        data-live-program={program ? "" : undefined}
        className={cn("h-full w-full object-contain", cover && "invisible")}
      />
      {cover && <div className="absolute inset-0">{cover}</div>}
      {showStats && state === "live" && stats && (
        <div className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 font-mono text-[10px] leading-relaxed text-white/90">
          <div>
            {stats.width}×{stats.height} · {stats.fps.toFixed(1)} fps · {(stats.kbps / 1000).toFixed(1)} Mbps
          </div>
          <div className={cn(stats.lossPct > 1 && "text-amber-300")}>
            loss {stats.lossPct.toFixed(2)}% · freezes {stats.freezes} · dropped {stats.dropped}
          </div>
          <div>
            buffer {Math.round(stats.videoBufferMs)} ms video / {Math.round(stats.audioBufferMs)} ms audio
            {stats.audioChannels ? ` · ${stats.audioChannels === 2 ? "stereo" : "mono"}` : ""}
          </div>
        </div>
      )}
      {state !== "live" && failures >= 3 ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-4 text-center text-xs text-white/80">
          <Loader2 className="h-4 w-4 animate-spin" />
          <p>Can&apos;t get the video through on this network.</p>
          <p className="text-white/50">
            Some Wi-Fi and mobile networks block video calls. Try switching between Wi-Fi and mobile data; this keeps
            retrying.
          </p>
          {lastError && <p className="font-mono text-[10px] text-white/40">{lastError}</p>}
        </div>
      ) : state !== "live" && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-white/70">
          <Loader2 className="h-4 w-4 animate-spin" />
          {state === "connecting" ? "Connecting…" : state === "offair" ? "Waiting for the feed…" : "Reconnecting…"}
        </div>
      )}
    </div>
  );
}

type ProgramLayer = { key: string; path: string; relay: boolean; ready: boolean; leaving?: boolean };

/**
 * The program, switched without a gap (fork): a new quality or route
 * connects underneath while the current picture keeps playing, and takes
 * over once it has played smoothly for a moment (its sound and picture
 * settled). The old one's sound fades out under it, then it closes.
 *
 * HD is OBS's own stream and the lighter ones are the server's copies, a
 * little behind it, so a switch still jumps slightly in time.
 */
function SeamlessProgram({
  path,
  relay = false,
  muted,
  onStats,
  onState,
  onShowing,
  ...rest
}: Omit<React.ComponentProps<typeof LiveVideo>, "program" | "onSteady" | "fadingOut" | "className"> & {
  /** A feed is the one showing now (its key, "path|route"): Auto's change
   *  takes effect from here. */
  onShowing?: (key: string) => void;
}) {
  const want = `${path}|${relay ? "r" : "d"}`;
  const [layers, setLayers] = React.useState<ProgramLayer[]>(() => [{ key: want, path, relay, ready: false }]);
  // A new feed asked for: connect it alongside whatever is showing, dropping
  // any other one still connecting (adjusting state on a prop change).
  const last = layers.filter((l) => !l.leaving).slice(-1)[0];
  if (!last || last.key !== want) {
    const shown = layers.filter((l) => l.ready && !l.leaving).slice(-1);
    const next = shown[0]?.key === want ? shown : [...shown, { key: want, path, relay, ready: false }];
    setLayers([...layers.filter((l) => l.leaving && l.key !== want), ...next]);
  }
  // A short note in the corner, so a hiccup during a switch isn't a surprise.
  const [switched, setSwitched] = React.useState<string | null>(null);
  const switchedTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(switchedTimer.current), []);
  const ready = (key: string) => {
    onShowing?.(key);
    const had = layers.some((l) => l.ready && l.key !== key);
    if (had) {
      setSwitched(feedLabel(key));
      clearTimeout(switchedTimer.current);
      switchedTimer.current = setTimeout(() => setSwitched(null), 2500);
    }
    setLayers((cur) => {
      const i = cur.findIndex((l) => l.key === key && !l.leaving);
      if (i < 0 || cur[i].ready) return cur;
      // This one is the picture now; those before it fade out, then go.
      return cur.map((l, j) => (j < i ? { ...l, leaving: true } : j === i ? { ...l, ready: true } : l));
    });
    setTimeout(() => setLayers((cur) => cur.filter((l) => !l.leaving)), 260);
  };
  const shownKey = layers.filter((l) => l.ready && !l.leaving).slice(-1)[0]?.key ?? layers.find((l) => !l.leaving)?.key;
  const pending = layers.find((l) => !l.ready && !l.leaving && layers.some((o) => o.ready && !o.leaving));
  return (
    <>
      {layers.map((l) => {
        const active = l.key === shownKey && !l.leaving;
        return (
          <div
            key={l.key}
            className={cn(
              "absolute inset-0",
              active || l.leaving ? "opacity-100" : "pointer-events-none opacity-0",
              l.leaving && "pointer-events-none",
            )}
            aria-hidden={!active}
          >
            <LiveVideo
              {...rest}
              path={l.path}
              relay={l.relay}
              program
              muted={muted || (!active && !l.leaving)}
              fadingOut={l.leaving}
              onSteady={() => ready(l.key)}
              onStats={active ? onStats : undefined}
              onState={active ? onState : undefined}
              className="absolute inset-0"
            />
          </div>
        );
      })}
      {(pending || switched) && (
        <div
          role="status"
          className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] text-white"
        >
          {pending ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin" />
              Switching to {feedLabel(pending.key)}…
            </>
          ) : (
            <>Now {switched}</>
          )}
        </div>
      )}
    </>
  );
}

/** "Cellular", "HD · via Cloudflare", … for a program layer's key. */
function feedLabel(key: string): string {
  const [path, route] = key.split("|");
  const quality = path.endsWith("-cell") ? "Cellular" : path.endsWith("-lite") ? "Data saver" : "HD";
  return route === "r" ? `${quality} · via Cloudflare` : quality;
}

/**
 * Where the program's Auto starts (fork). Nobody starts at HD without
 * asking the room: members join at Data saver and come up to HD as soon as
 * the room has upload to spare (at once on the home network), so a crowd
 * joining together can't swamp the upload; guests join at Data saver and
 * may graduate to HD after a calm spell, with the room's yes. On mobile
 * data, Cellular, and it stays there. A quality picked by hand (or set by
 * a host) is used as it is.
 */
function programAutoStart(guest: boolean, now: number): AutoState {
  if (onMobileData()) return startAuto(2, LEVELS.length - 1, now, PROGRAM_AUTO)
  const s = startAuto(1, LEVELS.length - 1, now, PROGRAM_AUTO, Math.random, 0)
  return guest ? { ...s, admitting: false } : s
}

type Quality = "auto" | "hd" | "lite" | "cell";
/** Program levels, best first: OBS's own stream, then the server's copies. */
const LEVELS = ["hd", "lite", "cell"] as const;
const SUFFIX = ["", "-lite", "-cell"];
const LABEL = ["HD", "Data saver", "Cellular"];

type NavigatorWithConnection = Navigator & {
  connection?: EventTarget & { type?: string; saveData?: boolean };
};

/** On mobile data, or asked to save data. Chrome on Android says so; Safari
 * doesn't, and there Auto finds out from the stats instead. */
function onMobileData(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as NavigatorWithConnection).connection;
  return conn?.type === "cellular" || conn?.saveData === true;
}

export function LiveRoomView({
  room,
  streams,
  title,
  backHref,
  actions,
  guest = false,
  people = [],
  onSelfState,
  onRenew,
  claimCamera,
  releaseCamera,
  poll,
  setUpload,
}: {
  /** Fix the home upload the room plans with, or null for the learned
   *  estimate (hosts only). */
  setUpload?: (kbps: number | null) => Promise<unknown>;
  /** Ask to send my camera from this window (fork): "mine", or
   *  "elsewhere" when another of mine already does (take: move it here). */
  claimCamera?: (take: boolean) => Promise<{ held: "mine" | "elsewhere"; since?: number }>;
  /** Let go of my camera (leaving, or the page closing). */
  releaseCamera?: () => void;
  /** What the last poll said besides the streams (lib/live PollExtras). */
  poll?: PollExtras;
  /** Fetch fresh room credentials (a refused token, or before they run
   *  out). The page swaps them in; nothing that's playing restarts. */
  onRenew?: () => void;
  room: LiveRoom | undefined;
  streams: LiveStream[];
  /** Everyone in the room, camera or not (lib/live LivePerson). */
  people?: LivePerson[];
  /** This browser's own camera and watching state, for the presence poll. */
  onSelfState?: (state: SelfState) => void;
  title: string;
  backHref?: string;
  actions?: React.ReactNode;
  /** Guest sessions carry their token in the URL too (see lib/live). */
  guest?: boolean;
}) {
  const program = streams.find((s) => s.kind === "program");
  const cams = streams.filter((s) => s.kind === "cam" && s.path !== room?.my_cam.slice(1));
  // My presence id: the last part of my camera path after "cam-".
  const selfId = room?.my_cam.split("/").pop()?.replace(/^cam-/, "");
  const camPaths = new Set(cams.map((c) => c.path.split("/").pop()));
  const waiting = people.filter((p) => p.id !== selfId && !camPaths.has(`cam-${p.id}`));

  // What this browser tells the room about itself (camera, watching).
  const selfRef = React.useRef<SelfState>({ cam: "off", watch: "waiting" });
  const reportSelf = (patch: Partial<SelfState>) => {
    selfRef.current = { ...selfRef.current, ...patch };
    onSelfState?.(selfRef.current);
  };

  const [soundOn, setSoundOn] = React.useState(false);
  // Ducking: the program dips while anyone else is talking (lib/live-ducking).
  const [duckOn, setDuckOn] = React.useState(true);
  const [duckLevel, setDuckLevel] = React.useState(0.25);
  // The program alone, muted for me: for whoever runs OBS, who already hears
  // the Avid in their headphones and would otherwise hear it twice.
  const [programMuted, setProgramMuted] = React.useState(false);
  // Program playout buffer: Smooth rides out network hiccups at the cost of
  // a third of a second; Live stays as close as the network allows.
  const [smooth, setSmooth] = React.useState(true);
  const [showStats, setShowStats] = React.useState(false);
  // ── Room Health (fork) ─────────────────────────────────────────────────
  // What the last poll said, and the room's go-ahead for stepping up (a
  // 30 s turn on the server; used for 25 s here).
  const pollRef = React.useRef(poll);
  // A go-ahead for one ask only: its kind and level, for 25 s, used once.
  const grant = React.useRef<{ kind: "program" | "camera"; level: number; until: number } | null>(null);
  // The program's latest playback numbers (lib/live-health sampleProgram).
  const lastSample = React.useRef<ProgramSample | null>(null);
  const shedDone = React.useRef<number | null>(null);
  const steadySince = React.useRef<number | null>(null);
  const upgradeNow = poll?.upgrade;
  // Whether the server answers upgrades: unknown until a poll has answered
  // (a late or failed first poll is not an older server).
  const checksRef = React.useRef<RoomChecks>("unknown");
  React.useEffect(() => {
    pollRef.current = poll;
    checksRef.current = roomChecks(checksRef.current, poll);
  });
  React.useEffect(() => {
    if (!upgradeNow) return;
    const want = selfRef.current.want;
    const g = grant.current;
    // "Wait" for what I hold a go-ahead for: it's gone, at once.
    if (upgradeNow.status === "wait") {
      if (g && g.kind === upgradeNow.kind && g.level === upgradeNow.level) grant.current = null;
      return;
    }
    if (want && want.kind === upgradeNow.kind && want.level === upgradeNow.level) {
      // As long as the server holds it, less a second for the trip.
      const left = (upgradeNow.expires_in ?? 25) * 1000 - 1000;
      grant.current = left > 0 ? { kind: want.kind, level: want.level, until: Date.now() + left } : null;
    }
  }, [upgradeNow, poll]);
  const camLocalRoom = React.useRef(false);
  const granted = (kind: "program" | "camera", level: number, at: number) => {
    const g = grant.current;
    return !!g && g.kind === kind && g.level === level && g.until > at;
  };
  // Program quality. HD is OBS's own stream; Data saver (720p, 1.5 Mbps) and
  // Cellular (480p, about 0.7 Mbps with sound) are lighter copies the server
  // makes on demand. Auto starts at the level that suits the connection and
  // steps down one level each time it can't keep up: sustained loss, a
  // buffer that keeps growing, or repeated freezes.
  // Where it starts: phones on mobile data at Cellular (prepaid plans
  // commonly hold video to about 1.5 Mbps and drop the rest, which stalls
  // the picture and the page with it); guests at Data saver (usually outside
  // the house, and each viewer is a separate copy over the home upload, about
  // 20 Mbps on cable); everyone else at HD.
  // Feed off: no program pulled for this viewer (they're watching in Avid,
  // say). They stay in the room; others see them as "feed off".
  const [programOff, setProgramOff] = React.useState(false);
  const toggleProgramOff = () => {
    const next = !programOff;
    setProgramOff(next);
    reportSelf({ watch: next ? "off" : "connecting" });
  };
  const [quality, setQuality] = React.useState<Quality>("auto");
  // Auto, both ways (lib/live-auto): down when it can't keep up, back up
  // after a long calm spell (a random length per viewer, so a room doesn't
  // move as one), never above where it started.
  const [auto, setAuto] = React.useState<AutoState>(() =>
    // Time 0: it starts at its ceiling, so only stepping down can happen.
    programAutoStart(guest, 0),
  );
  const autoLevel = auto.level;
  // A pending new feed's deadline runs on its own timer, not only when the
  // working feed reports (it may have stopped).
  const pendingSince = auto.pending?.since ?? null;
  React.useEffect(() => {
    if (pendingSince === null) return;
    const t = setTimeout(
      () => setAuto((cur) => autoExpire(cur, Date.now(), PROGRAM_AUTO)),
      Math.max(0, pendingSince + PROGRAM_AUTO.pendingMs - Date.now()) + 50,
    );
    return () => clearTimeout(t);
  }, [pendingSince]);
  const freezesRef = React.useRef<number | null>(null);
  // A project member may set my feed (people list, "Feeds"): a fixed quality
  // and/or going through Cloudflare's relay. Their setting wins while it lasts.
  const mySet = people.find((p) => p.id === selfId)?.set ?? null;
  const hostQuality = mySet?.quality ?? null;
  const relayed = !!mySet?.relay;
  const effectiveQuality: Quality = hostQuality ?? quality;
  const level = effectiveQuality === "auto" ? autoLevel : LEVELS.indexOf(effectiveQuality);
  // A new feed (Auto's step or one picked by hand): its numbers start over.
  React.useEffect(() => {
    freezesRef.current = null;
    lastSample.current = null;
    steadySince.current = null;
  }, [level]);
  const programSuffix = SUFFIX[level];
  const onProgramStats = React.useCallback(
    (st: LiveStats) => {
      // Measured whatever the quality (Room Health learns the home upload
      // from everyone); only Auto acts on it below.
      const at = Date.now();
      const sample = sampleProgram(st, freezesRef.current, at);
      freezesRef.current = sample.freezes;
      // How long the program has played steadily without a break (Room
      // Health: the server trusts an HD bitrate only from a steady viewer).
      steadySince.current = nextSteadySince(lastSample.current, steadySince.current, sample);
      lastSample.current = sample;
      if (effectiveQuality !== "auto") return;
      const strained = sample.strained;
      // Over the home upload (Room Health): the program sheds too, after the
      // webcams; only for viewers whose program crosses the home upload.
      const room = pollRef.current?.room;
      const squeezed = (room?.squeeze ?? 0) >= 2 && selfRef.current.health?.lan !== true;
      // Up only on the room's say-so (Room Health): one person at a time,
      // and only with room under the home upload. A server known to be
      // older leaves it to Auto alone; until the server has answered, the
      // starting quality holds.
      const checks = checksRef.current;
      // Picked to shed one step (after the webcams): once per ask.
      const shed = pollRef.current?.shed;
      if (shed?.kind === "program" && shed.id !== shedDone.current && selfRef.current.health?.lan !== true) {
        shedDone.current = shed.id;
        setAuto((cur) => autoShed(cur, at, PROGRAM_AUTO));
        return;
      }
      setAuto((cur) =>
        autoStep(cur, { strained: strained || squeezed, roomForUp: roomAllowsUp(checks, granted("program", cur.level - 1, at)) }, at, PROGRAM_AUTO),
      );
    },
    [effectiveQuality],
  );
  // A phone that moves between Wi-Fi and mobile data: start over at the
  // level that suits the new connection.
  React.useEffect(() => {
    const conn = (navigator as NavigatorWithConnection).connection;
    if (!conn?.addEventListener) return;
    const onChange = () => {
      freezesRef.current = null;
      setAuto(programAutoStart(guest, Date.now()));
    };
    conn.addEventListener("change", onChange);
    // (Coming back online and waking are handled below.)
    return () => conn.removeEventListener?.("change", onChange);
  }, [guest]);
  // Fullscreen: the program fills the screen; People floats the cameras
  // over it. Real fullscreen where the browser allows it on an element; on
  // a phone it fills the window instead.
  const stageRef = React.useRef<HTMLDivElement>(null);
  const [immersive, setImmersive] = React.useState(false);
  const [showPeople, setShowPeople] = React.useState(true);
  const enterFullscreen = () => {
    setImmersive(true);
    stageRef.current?.requestFullscreen?.().catch(() => {});
  };
  const exitFullscreen = () => {
    setImmersive(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  React.useEffect(() => {
    if (!immersive) return;
    const onChange = () => {
      // Esc (or the browser's own exit) left real fullscreen.
      if (!document.fullscreenElement) setImmersive(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setImmersive(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, [immersive]);
  const [voices, setVoices] = React.useState<Map<string, MediaStream>>(() => new Map());
  const onVoice = React.useCallback((path: string, stream: MediaStream | null) => {
    setVoices((cur) => {
      if (stream ? cur.get(path) === stream : !cur.has(path)) return cur;
      const next = new Map(cur);
      if (stream) next.set(path, stream);
      else next.delete(path);
      return next;
    });
  }, []);
  const ducking = useDucking({ enabled: duckOn && soundOn && !programMuted, level: duckLevel, voices });
  // My camera and microphone, as one stream whose tracks come and go: the
  // picture is removed when the camera is off or audio only, and added
  // back when it's on (lib/live-camera).
  const [camera, setCamera] = React.useState<MediaStream | null>(null);
  const cameraRef = React.useRef<MediaStream | null>(null);
  const [micOn, setMicOn] = React.useState(true);
  const micOnRef = React.useRef(true);
  const [camOn, setCamOn] = React.useState(true);
  const [hasVideo, setHasVideo] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  // What my camera sends (fork): a profile, or Auto, which starts at
  // Standard and steps down when my upload can't keep up.
  const [cameraChoice, setCameraChoice] = React.useState<CameraChoice>(() => savedChoice());
  // My camera's Auto: Standard down to Economy and back (lib/live-auto).
  // Started at time 0: at the start it's at its ceiling, so only stepping
  // down can happen, and that needs no clock.
  const [camAuto, setCamAuto] = React.useState<AutoState>(() => startAuto(0, AUTO_LADDER.length - 1, 0, CAMERA_AUTO));
  const autoProfile: CameraProfileId = AUTO_LADDER[camAuto.level] ?? DEFAULT_PROFILE;
  // Back online, or the page visible again after being hidden (a laptop
  // waking): what came before wasn't watched, so the calm starts over.
  React.useEffect(() => {
    const interrupted = () => {
      setAuto(autoInterrupted);
      setCamAuto(autoInterrupted);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") interrupted();
    };
    window.addEventListener("online", interrupted);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", interrupted);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const cameraChoiceRef = React.useRef(cameraChoice);
  React.useEffect(() => {
    cameraChoiceRef.current = cameraChoice;
  });
  const profileId: CameraProfileId = cameraChoice === "auto" ? autoProfile : cameraChoice;
  const profile = CAMERA_PROFILES[profileId];
  const profileRef = React.useRef(profile);
  React.useEffect(() => {
    profileRef.current = profile;
    micOnRef.current = micOn;
  });
  // camOn is only ever changed by the camera button and by joining:
  // choosing a quality never turns the camera on.
  const videoWanted = camOn;
  // What my camera is asked for versus what goes out, for Room Health.
  const applier = React.useRef(new ProfileApplier());
  const [sendHealth, setSendHealth] = React.useState<SendHealth | null>(null);
  // Others' cameras off for me (fork): their sound only, no pictures
  // pulled, to save data. Remembered on this device.
  const [othersOff, setOthersOff] = React.useState<boolean>(() => {
    try {
      return localStorage.getItem("ff:live-cameras-off") === "1";
    } catch {
      return false;
    }
  });
  const toggleOthersOff = () => {
    const next = !othersOff;
    setOthersOff(next);
    try {
      localStorage.setItem("ff:live-cameras-off", next ? "1" : "0");
    } catch {
      // Not remembered; still applied.
    }
  };
  const [joinError, setJoinError] = React.useState<string | null>(null);
  const [joining, setJoining] = React.useState(false);
  const sessionRef = React.useRef<LiveSession | null>(null);
  const previewRef = React.useRef<HTMLVideoElement>(null);
  // Kept the same while the servers are: renewed credentials bring a new
  // room object with the same relay servers, and nothing should restart.
  const iceKey = JSON.stringify(room?.ice_servers ?? []);
  const iceServers = React.useMemo<RTCIceServer[]>(() => JSON.parse(iceKey), [iceKey]);
  const roomCreds = React.useRef({ token: room?.token ?? "", iceServers });
  const onRenewRef = React.useRef(onRenew);
  const publishKick = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    roomCreds.current = { token: room?.token ?? "", iceServers };
    onRenewRef.current = onRenew;
  });
  // Fresh credentials while my camera waits to retry: try now.
  const roomToken = room?.token;
  React.useEffect(() => {
    publishKick.current();
  }, [roomToken]);

  // Sending my camera keeps itself going (fork): a dropped connection is
  // sent again, same camera and microphone (no permission asked again),
  // after a short grace for a blip, with growing pauses, and at once when
  // the network or the tab comes back. Leaving stops it dead: anything
  // still on its way finds its generation gone and closes itself.
  const releaseRef = React.useRef(releaseCamera);
  React.useEffect(() => {
    releaseRef.current = releaseCamera;
  });
  // Tracks stopped by me, not by a camera being unplugged.
  const stoppedOnPurpose = React.useRef(new WeakSet<MediaStreamTrack>());
  const camCtl = React.useRef<CameraController | null>(null);
  const onSelfStateRef = React.useRef(onSelfState);
  React.useEffect(() => {
    onSelfStateRef.current = onSelfState;
  });
  const pubGen = React.useRef(0);
  const stopSending = React.useRef<() => void>(() => {});
  const leave = React.useCallback(() => {
    if (cameraRef.current) releaseRef.current?.();
    camCtl.current?.cancel();
    pubGen.current += 1;
    stopSending.current();
    stopSending.current = () => {};
    sessionRef.current?.close();
    sessionRef.current = null;
    selfRef.current = { ...selfRef.current, cam: "off", video: "on" };
    onSelfStateRef.current?.(selfRef.current);
    const cur = cameraRef.current;
    cameraRef.current = null;
    cur?.getTracks().forEach((t) => {
      stoppedOnPurpose.current.add(t);
      t.stop();
    });
    setCamera(null);
    setHasVideo(false);
    setNotice(null);
    setSendHealth(null);
  }, []);
  React.useEffect(() => leave, [leave]);

  // Send my camera, directly or (set by a project member) only through
  // Cloudflare's relay. Used on joining, and again when that setting changes.
  // Resolves once the first try has an answer; it keeps trying after that.
  const sendCamera = (media: MediaStream, relay: boolean): Promise<void> => {
    if (!room) return Promise.resolve();
    pubGen.current += 1;
    const gen = pubGen.current;
    stopSending.current();
    sentRelayRef.current = relay;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let waiting = false;
    // Leaving, a relay change or unmounting bumps the generation and aborts
    // this: a setup still under way stops where it is.
    const ctl = new AbortController();
    const live = () => gen === pubGen.current && !ctl.signal.aborted;
    const dropSession = () => {
      clearTimeout(grace);
      sessionRef.current?.close();
      sessionRef.current = null;
    };
    const later = (delay = retryDelay(attempt++)) => {
      if (!live()) return;
      dropSession();
      reportSelf({ cam: attempt > 3 ? "failed" : "connecting" });
      clearTimeout(timer);
      waiting = true;
      timer = setTimeout(() => {
        waiting = false;
        void run();
      }, delay);
    };
    const run = async (): Promise<void> => {
      if (!live()) return;
      try {
        // The latest credentials (renewed in a long session), not this
        // render's.
        const { token, iceServers: ice } = roomCreds.current;
        const session = await publish(room.my_cam, token, ice, media, guest, relay, {
          signal: ctl.signal,
        });
        if (!live()) {
          session.close();
          return;
        }
        dropSession();
        sessionRef.current = session;
        // publish() comes back once the media is connected.
        attempt = 0;
        reportSelf({ cam: "live" });
        const pc = session.pc;
        // The profile's limits, now that the sender has its encodings.
        void applier.current.run(videoSender(pc), media.getVideoTracks()[0], profileRef.current);
        pc.addEventListener("connectionstatechange", () => {
          if (!live() || sessionRef.current !== session) return;
          const st = pc.connectionState;
          if (st === "connected") {
            clearTimeout(grace);
            attempt = 0;
            reportSelf({ cam: "live" });
          } else if (st === "failed") later();
          else if (st === "disconnected") {
            // Often back by itself within a few seconds.
            clearTimeout(grace);
            grace = setTimeout(() => {
              if (live() && sessionRef.current === session && pc.connectionState !== "connected") later(500);
            }, 5000);
          }
        });
      } catch (err) {
        if (!live() || (isCancelled(err) && ctl.signal.aborted)) return;
        // Refused: no point pressing (access ended or a new token is coming).
        if (err instanceof LiveError && err.kind === "auth") onRenewRef.current?.();
        later(err instanceof LiveError && err.kind === "auth" ? 30_000 : undefined);
      }
    };
    const now = () => {
      if (!live() || !waiting) return;
      clearTimeout(timer);
      waiting = false;
      attempt = 0;
      void run();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") now();
    };
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", onVisible);
    publishKick.current = now;
    stopSending.current = () => {
      publishKick.current = () => {};
      ctl.abort();
      clearTimeout(timer);
      clearTimeout(grace);
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", onVisible);
    };
    return run();
  };
  const sentRelayRef = React.useRef(false);

  // The host switched my feed to or from Cloudflare while my camera is on:
  // send it again the new way, same camera, no rejoin.
  React.useEffect(() => {
    if (!camera || sentRelayRef.current === relayed) return;
    reportSelf({ cam: "connecting" });
    void sendCamera(camera, relayed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relayed, camera]);

  // One camera per person (fork): another window or device of mine already
  // sending it, I'm asked whether to watch only here or move it here.
  const [elsewhere, setElsewhere] = React.useState<null | { audioOnly: boolean }>(null);
  const [watchOnly, setWatchOnly] = React.useState(false);
  const [movedAway, setMovedAway] = React.useState(false);
  const claimedAt = React.useRef(0);
  // When the server says my hold began (its clock): a poll naming a newer
  // holder means I've been superseded; an older one is a stale answer.
  const mySince = React.useRef<number | null>(null);
  const joiningRef = React.useRef(false);
  const join = async (audioOnly = false, take = false) => {
    joiningRef.current = true;
    try {
      await joinNow(audioOnly, take);
    } finally {
      joiningRef.current = false;
    }
  };
  const joinNow = async (audioOnly: boolean, take: boolean) => {
    if (!room) return;
    setElsewhere(null);
    setMovedAway(false);
    // Leaving (or this view going) while the camera is being claimed, asked
    // for or first sent bumps the generation: whatever arrives late is
    // stopped, never sent and never left with its light on, and the hold on
    // my camera is let go (a join that didn't happen doesn't keep it).
    const asked = pubGen.current;
    let claimed = false;
    const letGo = () => {
      if (claimed) releaseRef.current?.();
    };
    if (claimCamera) {
      setJoining(true);
      let held: "mine" | "elsewhere" = "mine";
      try {
        const answer = await claimCamera(take);
        held = answer.held;
        claimed = held === "mine";
        mySince.current = answer.since ?? null;
      } catch {
        // Couldn't ask: go on; the server still lets only one window send.
        mySince.current = null;
      }
      claimedAt.current = nowMs();
      if (pubGen.current !== asked) {
        letGo();
        setJoining(false);
        return;
      }
      if (held === "elsewhere") {
        setJoining(false);
        setElsewhere({ audioOnly });
        return;
      }
      setWatchOnly(false);
    }
    // With the microphone only, the camera starts off; the quality chosen
    // stays as it was for when it's turned on.
    setJoining(true);
    setJoinError(null);
    setSoundOn(true); // the click is the gesture browsers want before sound
    reportSelf({ cam: "connecting" });
    const abandon = (media: MediaStream) => {
      media.getTracks().forEach((t) => t.stop());
      letGo();
    };
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: audioOnly ? false : captureConstraints(profile),
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (pubGen.current !== asked) {
        abandon(media);
        return;
      }
      // A first try that doesn't get through keeps trying (above); the camera
      // shows straight away either way.
      const first = sendCamera(media, relayed);
      const sending = pubGen.current;
      await first;
      if (pubGen.current !== sending) {
        abandon(media);
        return;
      }
      media.getTracks().forEach(watchEnded);
      cameraRef.current = media;
      setCamera(media);
      setMicOn(true);
      setCamOn(!audioOnly);
      setHasVideo(media.getVideoTracks().length > 0);
      reportSelf({ video: media.getVideoTracks().length > 0 ? "on" : "off" });
      if (previewRef.current) previewRef.current.srcObject = media;
    } catch (err) {
      // Camera or microphone refused, or not there: no join, so no hold.
      letGo();
      reportSelf({ cam: "off" });
      setJoinError(err instanceof Error ? err.message : "Could not start the camera");
    } finally {
      setJoining(false);
    }
  };

  React.useEffect(() => {
    if (previewRef.current && previewRef.current.srcObject !== camera) previewRef.current.srcObject = camera;
  }, [camera]);

  // My camera moved to another window or device of mine: stop sending it
  // here (watching carries on), and say so. A poll sent before I took it
  // can still say "elsewhere" for a moment; those are ignored.
  const publisherNow = poll?.publisher;
  const holderSince = poll?.publisher_since ?? null;
  React.useEffect(() => {
    if (publisherNow !== "elsewhere") return;
    const sending = !!cameraRef.current;
    if (!sending && !joiningRef.current) return;
    const supersede = () => {
      // Whether still joining (asking for the camera, or sending it the
      // first time) or already sending: stop, and stop anything that
      // arrives late. My hold isn't mine to let go of any more.
      if (cameraRef.current) leave();
      else {
        camCtl.current?.cancel();
        pubGen.current += 1;
        stopSending.current();
        stopSending.current = () => {};
        sessionRef.current?.close();
        sessionRef.current = null;
        reportSelf({ cam: "off" });
      }
      setMovedAway(true);
    };
    // Told apart by the server's clock: a newer holder, at once; an older
    // one is a poll answered before my claim, ignored.
    if (holderSince !== null && mySince.current !== null) {
      if (holderSince <= mySince.current) return;
      const t = setTimeout(supersede, 0);
      return () => clearTimeout(t);
    }
    // No clock to go by (an older server): look again 8 s after my claim.
    const wait = Math.max(0, 8000 - (nowMs() - claimedAt.current));
    const t = setTimeout(() => {
      if (pollRef.current?.publisher !== "elsewhere") return;
      if (!cameraRef.current && !joiningRef.current) return;
      supersede();
    }, wait);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publisherNow, holderSince, leave]);
  // Closing or reloading the page lets go of the camera at once.
  React.useEffect(() => {
    const bye = () => {
      if (cameraRef.current) releaseRef.current?.();
    };
    window.addEventListener("pagehide", bye);
    return () => window.removeEventListener("pagehide", bye);
  }, []);

  // The latest of what the camera controller needs from this render.
  const latest = React.useRef({ sendCamera, relayed, reportSelf });
  React.useEffect(() => {
    latest.current = { sendCamera, relayed, reportSelf };
  });

  // A camera or microphone that goes away (unplugged, taken by another
  // app, a Bluetooth headset switching off). The camera is turned off and
  // said so; the microphone is replaced by the default one on the same
  // connection, still muted if it was (lib/live-camera-control).
  const watchEnded = React.useCallback((track: MediaStreamTrack) => {
    track.addEventListener("ended", () => {
      if (stoppedOnPurpose.current.has(track)) return;
      const s = cameraRef.current;
      if (!s || !s.getTracks().includes(track)) return;
      s.removeTrack(track);
      if (track.kind === "video") {
        void videoSender(sessionRef.current?.pc)?.replaceTrack(null).catch(() => {});
        setHasVideo(false);
        setCamOn(false);
        latest.current.reportSelf({ video: "off" });
        setNotice("Your camera stopped (unplugged, or another app took it). Turn it back on when it's free.");
        return;
      }
      void replaceMic(
        s,
        () => cameraRef.current,
        async () =>
          (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })).getAudioTracks()[0],
        () => sessionRef.current?.pc.getTransceivers().find((t) => t.receiver.track?.kind === "audio")?.sender,
        () => micOnRef.current,
        stoppedOnPurpose.current,
      ).then((mic) => {
        if (mic) {
          watchEndedRef.current(mic);
          setNotice("Your microphone changed; now using the default one.");
        } else if (cameraRef.current === s) {
          setNotice("Your microphone stopped and couldn't be found again. Check it, then leave and join.");
        }
      });
    });
  }, []);
  const watchEndedRef = React.useRef(watchEnded);

  // Camera on and off (lib/live-camera-control): the latest instruction
  // wins, a camera that arrives late is stopped, the microphone's
  // connection isn't touched, and a connection that started without a
  // picture is sent again, once, with one.
  React.useEffect(() => {
    const ctl = new CameraController({
      stream: () => cameraRef.current,
      acquire: async (c) => (await navigator.mediaDevices.getUserMedia({ video: c })).getVideoTracks()[0],
      sender: () => videoSender(sessionRef.current?.pc),
      republish: (s) => {
        latest.current.reportSelf({ cam: "connecting" });
        void latest.current.sendCamera(s, latest.current.relayed);
      },
      apply: (sender, track) => applier.current.run(sender, track, profileRef.current),
      watch: (t) => watchEndedRef.current(t),
      onVideo: (on) => {
        setHasVideo(on);
        if (on) setNotice(null);
        latest.current.reportSelf({ video: on ? "on" : "off" });
        const s = cameraRef.current;
        if (on && previewRef.current && s) {
          previewRef.current.srcObject = null;
          previewRef.current.srcObject = s;
        }
      },
      onError: (message) => {
        setCamOn(false);
        setNotice(message);
      },
      stopped: stoppedOnPurpose.current,
    });
    camCtl.current = ctl;
    return () => {
      ctl.cancel();
      camCtl.current = null;
    };
  }, []);
  React.useEffect(() => {
    if (!camera) return;
    camCtl.current?.set(videoWanted, captureConstraints(profile));
  }, [videoWanted, camera, profile]);
  // A new quality for a camera that's on: new limits, same connection.
  React.useEffect(() => {
    const track = camera?.getVideoTracks()[0];
    if (!track) return;
    void applier.current.run(videoSender(sessionRef.current?.pc), track, profile);
  }, [profile, camera, hasVideo]);

  // Once a second while my camera is on: what's actually going out (for
  // Room Health), and for Auto, whether to step down because my upload
  // can't keep up, or back up after a calm spell with room to spare
  // (lib/live-auto, lib/live-camera sendStrained).
  React.useEffect(() => {
    if (!camera || !hasVideo) return;
    let prev: SendTotals = {};
    let pcSeen: RTCPeerConnection | null = null;
    const timer = setInterval(async () => {
      const pc = sessionRef.current?.pc;
      if (!pc) return;
      if (pc !== pcSeen) {
        // Sent again (a reconnect): nothing was observed meanwhile.
        if (pcSeen) setCamAuto(autoInterrupted);
        pcSeen = pc;
        prev = {};
      }
      const { totals, sample } = readSend(await pc.getStats(), prev);
      prev = totals;
      const p = profileRef.current;
      const sender = videoSender(pc);
      setSendHealth({
        profile: p.id,
        requested: p.video ? { bitrate: p.video.maxBitrate, height: p.video.height, fps: p.video.fps } : null,
        actual: { bitrate: sample.sentBitrate, width: sample.frameWidth, height: sample.frameHeight, fps: sample.framesPerSecond },
        limits: sender ? (applier.current.last.get(sender)?.result ?? "pending") : "pending",
        limited: sample.limited,
        lossPct: sample.lossPct,
      });
      if (cameraChoiceRef.current !== "auto") return;
      const at = Date.now();
      // Severe congestion on the home upload: everything sheds (Room Health).
      const strained = sendStrained(sample, p) || (pollRef.current?.room?.squeeze ?? 0) >= 2;
      // Picked to shed one step (webcams first): once per ask.
      const shed = pollRef.current?.shed;
      if (shed?.kind === "camera" && shed.id !== shedDone.current) {
        shedDone.current = shed.id;
        setCamAuto((cur) => autoShed(cur, at, CAMERA_AUTO));
        return;
      }
      // The camera only asks the room once its own connection has shown room.
      camLocalRoom.current = roomForUp(sample, CAMERA_PROFILES.standard.video!.maxBitrate);
      setCamAuto((cur) => {
        // Up only on positive evidence of room for the level above.
        const above = CAMERA_PROFILES[AUTO_LADDER[Math.max(0, cur.level - 1)]].video;
        const roomSays = roomAllowsUp(checksRef.current, granted("camera", cur.level - 1, at));
        return autoStep(cur, { strained, roomForUp: roomSays && !!above && roomForUp(sample, above.maxBitrate) }, at, CAMERA_AUTO);
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [camera, hasVideo]);

  // Every 4 s: what this page receives and sends, its route, and whether
  // Auto would step up (asking the room), for the next poll.
  const healthCtx = React.useRef({
    level: 0 as number | null,
    camProfile: null as Health["cam_profile"] | null,
    want: undefined as SelfState["want"],
    camsOff: false,
  });
  React.useEffect(() => {
    const now = Date.now();
    // One ask at a time, the program first. A camera asks only once its own
    // connection has shown room (lib/live-camera roomForUp), so it doesn't
    // hold a turn it couldn't use.
    let want: SelfState["want"];
    if (effectiveQuality === "auto" && program && !programOff && autoWantsUp(auto, now, PROGRAM_AUTO)) {
      want = { kind: "program", level: auto.level - 1, kbps: extraForUp(auto.level) };
    } else if (cameraChoice === "auto" && hasVideo && camLocalRoom.current && autoWantsUp(camAuto, now, CAMERA_AUTO)) {
      const up = CAMERA_PROFILES[AUTO_LADDER[camAuto.level - 1]].video!.maxBitrate;
      const from = CAMERA_PROFILES[AUTO_LADDER[camAuto.level]].video!.maxBitrate;
      want = { kind: "camera", level: camAuto.level - 1, kbps: Math.round((up - from) / 1000) };
    }
    healthCtx.current = {
      level: program && !programOff ? level : null,
      camProfile: hasVideo && profile.video ? (profile.id as Health["cam_profile"]) : null,
      want,
      camsOff: othersOff,
    };
  });
  // A go-ahead is used once: the step it was for has happened.
  React.useEffect(() => {
    if (grant.current?.kind === "program" && grant.current.level === autoLevel) grant.current = null;
  }, [autoLevel]);
  const camLevel = camAuto.level;
  React.useEffect(() => {
    if (grant.current?.kind === "camera" && grant.current.level === camLevel) grant.current = null;
  }, [camLevel]);
  React.useEffect(() => {
    const prev = new Map<RTCPeerConnection, { in: number; out: number; at: number }>();
    const timer = setInterval(async () => {
      let down = 0;
      let up = 0;
      let programKbps: number | null = null;
      let haveDown = false;
      let haveUp = false;
      let route: ReturnType<typeof routeOf> | null = null;
      const seen = new Set<RTCPeerConnection>();
      for (const s of Array.from(openSessions)) {
        const rep = await s.pc.getStats().catch(() => null);
        if (!rep) continue;
        seen.add(s.pc);
        let inB = 0;
        let outB = 0;
        rep.forEach((r) => {
          if (r.type === "inbound-rtp") inB += r.bytesReceived ?? 0;
          if (r.type === "outbound-rtp") outB += r.bytesSent ?? 0;
        });
        const at = performance.now();
        const before = prev.get(s.pc);
        if (before) {
          const sec = (at - before.at) / 1000;
          const d = kbps(inB, before.in, sec);
          const u = kbps(outB, before.out, sec);
          if (d !== null && s.kind === "watch") {
            down += d;
            haveDown = true;
            if (/\/program/.test(s.path)) programKbps = (programKbps ?? 0) + d;
          }
          if (u !== null && s.kind === "publish") {
            up += u;
            haveUp = true;
          }
        }
        prev.set(s.pc, { in: inB, out: outB, at });
        // The program's route says most about this viewer; any will do.
        if (s.kind === "watch" && (!route || /\/program/.test(s.path))) route = routeOf(rep);
      }
      for (const pc of Array.from(prev.keys())) if (!seen.has(pc)) prev.delete(pc);
      const ctx = healthCtx.current;
      const health: Health = {};
      if (haveDown) health.down = down;
      if (haveUp) health.up = up;
      if (ctx.level !== null) health.level = ctx.level;
      if (ctx.level !== null) Object.assign(health, programHealth(lastSample.current, steadySince.current, Date.now()));
      const r = route as ReturnType<typeof routeOf> | null;
      if (r?.lan !== null && r?.lan !== undefined) health.lan = r.lan;
      if (r?.relay !== null && r?.relay !== undefined) health.relay = r.relay;
      if (r?.rtt !== null && r?.rtt !== undefined) health.rtt = r.rtt;
      if (ctx.camProfile) health.cam_profile = ctx.camProfile;
      if (programKbps !== null && ctx.level !== null) health.program_kbps = programKbps;
      health.cams_off = ctx.camsOff;
      if (ctx.want) health.wants = ctx.want.kind;
      selfRef.current = { ...selfRef.current, health, want: ctx.want };
      onSelfStateRef.current?.(selfRef.current);
    }, 4000);
    return () => clearInterval(timer);
  }, []);
  const [healthOpen, setHealthOpen] = React.useState(false);

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 h-12 shrink-0">
        {backHref && (
          <Link
            href={backHref}
            aria-label="Back to project"
            className="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
        )}
        <Radio className={cn("h-4 w-4", program ? "text-status-error" : "text-text-tertiary")} />
        <span className="truncate text-sm font-medium text-text-primary">{title} · Live</span>
        <div className="flex-1" />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setHealthOpen((v) => !v)}
          aria-pressed={healthOpen}
          aria-label="Room health"
          title="How everyone's connection is doing, and the home upload"
        >
          <Activity className="h-4 w-4" />
          <span className="hidden sm:inline">Health</span>
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setSoundOn((v) => !v)} aria-label={soundOn ? "Mute room" : "Unmute room"}>
          {soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          <span className="hidden sm:inline">{soundOn ? "Sound on" : "Sound off"}</span>
        </Button>
        <div
          className={cn(
            "flex items-center gap-1.5 rounded-md border border-border h-8 px-2 text-xs",
            duckOn ? "text-text-primary" : "text-text-tertiary",
          )}
          title="Turn the program down while someone is talking"
        >
          <button
            type="button"
            onClick={() => setDuckOn((v) => !v)}
            aria-pressed={duckOn}
            className="flex items-center gap-1.5 font-medium"
          >
            <AudioLines className={cn("h-4 w-4", ducking && "text-accent")} />
            <span className="hidden sm:inline">Duck</span>
          </button>
          {duckOn && (
            <select
              value={duckLevel}
              onChange={(e) => setDuckLevel(Number(e.target.value))}
              aria-label="How far to turn the program down"
              className="bg-transparent text-xs text-text-secondary focus:outline-none"
            >
              <option value={0.5}>−6 dB</option>
              <option value={0.25}>−12 dB</option>
              <option value={0.125}>−18 dB</option>
              <option value={0.05}>−26 dB</option>
            </select>
          )}
        </div>
        {actions}
      </div>
      {healthOpen && (
        <div
          role="dialog"
          aria-label="Room health"
          className="absolute right-3 top-14 z-30 w-[min(22rem,calc(100%-1.5rem))] space-y-3 rounded-lg border border-border bg-bg-secondary p-3 text-xs text-text-secondary shadow-2xl"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium text-text-primary">Room health</span>
            <button type="button" onClick={() => setHealthOpen(false)} className="text-text-tertiary hover:text-text-primary">
              Close
            </button>
          </div>
          {poll?.room ? (
            <div className="space-y-1">
              <div className="flex justify-between">
                <span>Home upload in use (estimate)</span>
                <span className="font-mono text-text-primary">
                  {(poll.room.upload_kbps / 1000).toFixed(1)} / {(poll.room.budget_kbps / 1000).toFixed(0)} Mbps
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
                <div
                  className={cn("h-full", poll.room.upload_kbps > poll.room.budget_kbps * 0.85 ? "bg-status-error" : "bg-accent")}
                  style={{ width: `${Math.min(100, (100 * poll.room.upload_kbps) / Math.max(1, poll.room.budget_kbps))}%` }}
                />
              </div>
              <p className="text-[11px] text-text-tertiary">
                From what {poll.room.remote} {poll.room.remote === 1 ? "person" : "people"} outside the home network receive
                {poll.room.reporting < people.length ? ` (${people.length - poll.room.reporting} not reporting yet)` : ""}.
              </p>
              <p className="text-[11px] text-text-tertiary" data-testid="upload-why">{explainEstimate(poll.room)}</p>
              {setUpload && poll.room.estimate && (
                <label className="flex items-center justify-between gap-2">
                  <span>Home upload (all live rooms)</span>
                  <select
                    className="rounded border border-border bg-bg-tertiary px-1.5 py-0.5 text-text-primary"
                    value={poll.room.estimate.manual ? String(poll.room.budget_kbps) : "auto"}
                    onChange={(e) => void setUpload(e.target.value === "auto" ? null : Number(e.target.value))}
                  >
                    <option value="auto">Learn it (Auto)</option>
                    {[10_000, 15_000, 20_000, 25_000, 30_000, 35_000, 50_000]
                      .concat(poll.room.estimate.manual && ![10_000, 15_000, 20_000, 25_000, 30_000, 35_000, 50_000].includes(poll.room.budget_kbps) ? [poll.room.budget_kbps] : [])
                      .map((k) => (
                        <option key={k} value={k}>
                          Fixed at {k / 1000} Mbps
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-text-tertiary">The home upload estimate appears after the first few seconds.</p>
          )}
          <ul className="space-y-1.5">
            {people.map((p) => (
              <li key={p.id} className="flex flex-col">
                <span className="text-text-primary">
                  {p.id === selfId ? `${p.name} (you)` : p.name}
                  {p.health?.cam_profile && p.cam === "live" ? (
                    <span className="text-text-tertiary"> · camera {p.health.cam_profile}{p.health.up !== undefined ? `, ${(p.health.up / 1000).toFixed(2)} Mbps out` : ""}</span>
                  ) : null}
                </span>
                <span className="text-[11px] text-text-tertiary">{describePerson(p)}</span>
              </li>
            ))}
          </ul>
          {sendHealth && hasVideo && (
            <div className="space-y-0.5 border-t border-border pt-2 font-mono text-[10px]">
              <div>
                my camera asked{" "}
                {sendHealth.requested
                  ? `${sendHealth.requested.height}p${sendHealth.requested.fps} ${(sendHealth.requested.bitrate / 1e6).toFixed(2)} Mbps`
                  : "—"}
              </div>
              <div>
                sent {sendHealth.actual.height ?? "?"}p{sendHealth.actual.fps !== null ? Math.round(sendHealth.actual.fps) : "?"}{" "}
                {sendHealth.actual.bitrate !== null ? `${(sendHealth.actual.bitrate / 1e6).toFixed(2)} Mbps` : "?"} · limits{" "}
                {sendHealth.limits === "applied" ? "applied" : sendHealth.limits === "refused" ? "refused by the browser" : "not yet applied"}
              </div>
            </div>
          )}
          {effectiveQuality === "auto" && program && !programOff && (
            <p className="text-[11px] text-text-tertiary">
              Your picture: Auto · {LEVEL_NAME[autoLevel]}
              {auto.level > auto.ceiling ? " (goes back up after a calm spell, when the room has upload to spare)" : ""}
            </p>
          )}
        </div>
      )}

      <div
        ref={stageRef}
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row",
          immersive ? "fixed inset-0 z-[60] block bg-black p-0" : "max-lg:gap-2 max-lg:p-2",
        )}
      >
        {/* Program */}
        <div
          className={cn(
            "relative flex min-h-[200px] flex-1 items-center justify-center overflow-hidden rounded-lg border border-border bg-black",
            immersive
              ? "absolute inset-0 rounded-none border-0"
              : // Phone upright: the picture keeps its 16:9 at the top and the
                // people get the rest of the screen below it.
                "max-lg:portrait:flex-none max-lg:portrait:aspect-video max-lg:portrait:min-h-0",
          )}
        >
          {!room ? (
            <Loader2 className="h-5 w-5 animate-spin text-white/60" />
          ) : program && programOff ? (
            // Program off: watching in Avid, say. No feed is pulled at all, but
            // you stay in the room: cameras, voices and presence carry on.
            <div className="space-y-2 p-6 text-center">
              <MonitorOff className="mx-auto h-6 w-6 text-white/50" />
              <p className="text-sm text-white/80">Program feed off for you</p>
              <p className="text-xs text-white/50">You&apos;re still in the room; people still see and hear you.</p>
              <button
                type="button"
                onClick={toggleProgramOff}
                className="mt-1 rounded-full bg-white/10 px-3 py-1 text-xs text-white hover:bg-white/20"
              >
                Turn the feed back on
              </button>
            </div>
          ) : program ? (
            <SeamlessProgram
              key={program.path}
              path={`/${program.path}${programSuffix}`}
              token={room.token}
              onAuthError={onRenew}
              iceServers={iceServers}
              muted={!soundOn || programMuted}
              tokenInQuery={guest}
              relay={relayed}
              bufferMs={smooth ? 350 : 0}
              showStats={showStats}
              onStats={onProgramStats}
              onShowing={(key) => {
                const shownLevel = key.split("|")[0].endsWith("-cell") ? 2 : key.split("|")[0].endsWith("-lite") ? 1 : 0;
                setAuto((cur) => autoActivated(cur, shownLevel, Date.now(), PROGRAM_AUTO));
              }}
              onState={(st) => {
                // Reconnecting (even at the same quality): the numbers start over.
                if (st !== "live") {
                  freezesRef.current = null;
                  lastSample.current = null;
                  steadySince.current = null;
                }
                reportSelf({ watch: st });
                // Reconnecting: nothing is being watched meanwhile.
                if (st !== "live") setAuto(autoInterrupted);
              }}
            />
          ) : (
            <div className="space-y-1 p-6 text-center">
              <p className="text-sm text-white/80">Waiting for the program feed</p>
              <p className="text-xs text-white/50">
                {room.can_manage ? "Start streaming from OBS (OBS setup, above)." : "It starts when the editor goes live from OBS."}
              </p>
            </div>
          )}
          {program && !programOff && (
            <span className="absolute left-3 top-3 rounded bg-status-error px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
              LIVE
            </span>
          )}
          {/* What you get of the program, together: its sound, and whether
              the picture comes at all. */}
          {program && (
            <div className="absolute right-3 top-3 flex items-center rounded-full bg-black/60 text-[11px] text-white">
              {soundOn && !programOff && (
                <>
                  <button
                    type="button"
                    onClick={() => setProgramMuted((v) => !v)}
                    aria-pressed={programMuted}
                    title={programMuted ? "Hear the program feed again" : "Mute just the program feed for me (keep hearing people)"}
                    className="flex items-center gap-1.5 rounded-l-full py-1 pl-2.5 pr-2 hover:bg-white/10"
                  >
                    {programMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    {programMuted ? "Program muted" : "Program"}
                  </button>
                  <span className="h-4 w-px bg-white/20" aria-hidden />
                </>
              )}
              <button
                type="button"
                onClick={toggleProgramOff}
                aria-pressed={programOff}
                title={programOff ? "Turn the program feed back on" : "Stop the program feed for me (watching in Avid, say). You stay in the room."}
                className={cn(
                  "flex items-center gap-1 py-1 pr-2.5 hover:bg-white/10",
                  soundOn && !programOff ? "rounded-r-full pl-2" : "rounded-full pl-2.5",
                )}
              >
                {programOff ? <Monitor className="h-3.5 w-3.5" /> : <MonitorOff className="h-3.5 w-3.5" />}
                {programOff ? "Feed on" : "Feed off"}
              </button>
            </div>
          )}
          {program && (
            <div className="absolute right-3 bottom-3 flex gap-1.5">
              {!programOff && (
              <>
              {hostQuality || relayed ? (
                <span
                  className="rounded-full bg-black/60 px-2 py-1 text-[11px] text-white"
                  title="A project member set your feed for you; they can change it back at any time"
                >
                  {hostQuality ? LABEL[LEVELS.indexOf(hostQuality)] : `Auto · ${LABEL[autoLevel]}`}
                  {relayed ? " · via Cloudflare" : ""} · set by host
                </span>
              ) : (
              <select
                value={quality}
                onChange={(e) => {
                  setQuality(e.target.value as Quality);
                  setAuto(programAutoStart(guest, Date.now()));
                  freezesRef.current = null;
                }}
                aria-label="Picture quality"
                title="Auto picks a lighter picture on mobile data, steps down when the connection can't keep up, and back up once it has been calm for a while"
                className="rounded-full bg-black/60 px-2 py-1 text-[11px] text-white hover:bg-black/80 focus:outline-none"
              >
                <option value="auto">{quality === "auto" ? `Auto · ${LABEL[autoLevel]}` : "Auto"}</option>
                <option value="hd">{LABEL[0]}</option>
                <option value="lite">{LABEL[1]}</option>
                <option value="cell">{LABEL[2]}</option>
              </select>
              )}
              <button
                type="button"
                onClick={() => setSmooth((v) => !v)}
                title={
                  smooth
                    ? "Smooth: a short buffer rides out network hiccups. Click for the lowest delay."
                    : "Live: lowest delay, more sensitive to network hiccups. Click for smooth playback."
                }
                className="rounded-full bg-black/60 px-2.5 py-1 text-[11px] text-white hover:bg-black/80"
              >
                {smooth ? "Smooth" : "Low delay"}
              </button>
              </>
              )}
              {immersive && (
                <button
                  type="button"
                  onClick={() => setShowPeople((v) => !v)}
                  aria-pressed={showPeople}
                  title={showPeople ? "Hide the cameras" : "Show the cameras over the picture"}
                  className={cn(
                    "flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-white hover:bg-black/80",
                    showPeople ? "bg-accent/80" : "bg-black/60",
                  )}
                >
                  <Users className="h-3.5 w-3.5" />
                  People
                </button>
              )}
              <button
                type="button"
                onClick={immersive ? exitFullscreen : enterFullscreen}
                aria-label={immersive ? "Exit fullscreen" : "Fullscreen"}
                title={immersive ? "Exit fullscreen (Esc)" : "Fullscreen"}
                className="flex items-center rounded-full bg-black/60 px-2 py-1 text-white hover:bg-black/80"
              >
                {immersive ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => setShowStats((v) => !v)}
                aria-pressed={showStats}
                title="Connection stats"
                className={cn("rounded-full px-2.5 py-1 text-[11px] text-white hover:bg-black/80", showStats ? "bg-accent/80" : "bg-black/60")}
              >
                Stats
              </button>
            </div>
          )}
          {program && !soundOn && (
            <button
              type="button"
              onClick={() => setSoundOn(true)}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white hover:bg-black/90"
            >
              Tap for sound
            </button>
          )}
        </div>

        {/* People. In fullscreen they float over the picture, or are hidden
            (still mounted, so voices keep playing). */}
        <div
          className={cn(
            "flex shrink-0 gap-3 overflow-x-auto lg:w-72 lg:flex-col lg:overflow-y-auto lg:overflow-x-visible",
            !immersive && [
              // Phone upright: a two-column grid under the picture that
              // scrolls up and down, however many people join.
              "max-lg:portrait:grid max-lg:portrait:grid-cols-2 max-lg:portrait:content-start max-lg:portrait:gap-2",
              "max-lg:portrait:min-h-0 max-lg:portrait:flex-1 max-lg:portrait:overflow-y-auto max-lg:portrait:overflow-x-hidden",
              "max-lg:portrait:[&>div]:w-full",
              // Phone sideways: one row under the picture that swipes left
              // and right, tile by tile.
              "max-lg:landscape:snap-x max-lg:landscape:snap-mandatory max-lg:landscape:overscroll-x-contain max-lg:landscape:gap-2",
              "max-lg:landscape:[&>div]:w-40 max-lg:landscape:[&>div]:snap-start",
            ],
            immersive &&
              "absolute right-4 top-12 z-10 w-44 flex-col overflow-y-auto overflow-x-visible max-h-[calc(100%-5rem)] sm:w-56 lg:w-56 [&>div]:w-full [&>div]:shadow-2xl",
            immersive && !showPeople && "hidden",
          )}
        >
          <div className="relative aspect-video w-48 shrink-0 overflow-hidden rounded-lg border border-border bg-bg-secondary lg:w-full">
            <button
              type="button"
              onClick={toggleOthersOff}
              aria-pressed={othersOff}
              title={
                othersOff
                  ? "Others' cameras are off for you (sound only, to save data). Click to see them."
                  : "Turn others' cameras off for you: sound only, to save data"
              }
              className={cn(
                "absolute left-1.5 top-1.5 z-10 flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-white hover:bg-black/80",
                othersOff ? "bg-accent" : "bg-black/60",
              )}
            >
              {othersOff ? <VideoOff className="h-3 w-3" /> : <Users className="h-3 w-3" />}
              {othersOff ? "Cameras off" : "Cameras"}
            </button>
            {camera ? (
              <>
                <video ref={previewRef} autoPlay playsInline muted className={cn("h-full w-full object-cover -scale-x-100", !hasVideo && "invisible")} />
                {!hasVideo && (
                  <div className="absolute inset-0 flex items-center justify-center text-[11px] text-text-tertiary">
                    {camOn ? "Starting camera…" : "Camera off"}
                  </div>
                )}
                <select
                  value={cameraChoice}
                  onChange={(e) => {
                    // Only the quality: a camera that's off stays off.
                    const c = e.target.value as CameraChoice;
                    setCameraChoice(c);
                    saveChoice(c);
                    setCamAuto(startAuto(0, AUTO_LADDER.length - 1, Date.now(), CAMERA_AUTO));
                  }}
                  aria-label="What my camera sends"
                  title={profile.hint}
                  className="absolute right-1.5 top-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white hover:bg-black/80 focus:outline-none"
                >
                  <option value="auto">{cameraChoice === "auto" ? `Auto · ${CAMERA_PROFILES[autoProfile].label}` : "Auto"}</option>
                  <option value="high">{CAMERA_PROFILES.high.label}</option>
                  <option value="standard">{CAMERA_PROFILES.standard.label}</option>
                  <option value="economy">{CAMERA_PROFILES.economy.label}</option>
                </select>
                {notice && (
                  <button
                    type="button"
                    onClick={() => setNotice(null)}
                    title="Dismiss"
                    className="absolute inset-x-1.5 top-8 rounded bg-black/75 px-1.5 py-1 text-left text-[10px] leading-snug text-amber-300"
                  >
                    {notice}
                  </button>
                )}
                {showStats && sendHealth && hasVideo && (
                  <div className="absolute inset-x-1.5 bottom-8 rounded bg-black/70 px-1.5 py-1 font-mono text-[10px] leading-snug text-white">
                    <div>
                      asked {sendHealth.requested ? `${sendHealth.requested.height}p${sendHealth.requested.fps} ${(sendHealth.requested.bitrate / 1e6).toFixed(2)} Mbps` : "—"}
                    </div>
                    <div>
                      sent {sendHealth.actual.height ?? "?"}p{sendHealth.actual.fps !== null ? Math.round(sendHealth.actual.fps) : "?"}{" "}
                      {sendHealth.actual.bitrate !== null ? `${(sendHealth.actual.bitrate / 1e6).toFixed(2)} Mbps` : "?"}
                    </div>
                    <div className={sendHealth.limits === "refused" ? "text-amber-300" : undefined}>
                      limits {sendHealth.limits === "applied" ? "applied" : sendHealth.limits === "refused" ? "refused by the browser (capture size only)" : "not yet applied"}
                      {sendHealth.limited && sendHealth.limited !== "none" ? ` · held back by ${sendHealth.limited}` : ""}
                      {sendHealth.lossPct !== null ? ` · ${sendHealth.lossPct.toFixed(1)}% lost` : ""}
                    </div>
                  </div>
                )}
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">You</span>
                <div className="absolute bottom-1.5 right-1.5 flex gap-1">
                  <button
                    type="button"
                    aria-label={micOn ? "Mute microphone" : "Unmute microphone"}
                    onClick={() => {
                      cameraRef.current?.getAudioTracks().forEach((t) => (t.enabled = !micOn));
                      setMicOn(!micOn);
                    }}
                    className={cn("flex h-7 w-7 items-center justify-center rounded-full", micOn ? "bg-black/60 text-white" : "bg-status-error text-white")}
                  >
                    {micOn ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={videoWanted ? "Turn camera off" : "Turn camera on"}
                    onClick={() => {
                      setCamOn(!videoWanted);
                    }}
                    className={cn("flex h-7 w-7 items-center justify-center rounded-full", videoWanted ? "bg-black/60 text-white" : "bg-status-error text-white")}
                  >
                    {videoWanted ? <Video className="h-3.5 w-3.5" /> : <VideoOff className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={leave}
                    className="rounded-full bg-black/60 px-2 text-[11px] text-white hover:bg-status-error"
                  >
                    Leave
                  </button>
                </div>
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center">
                {elsewhere ? (
                  <>
                    <p className="text-[11px] leading-snug text-text-secondary">
                      {guest
                        ? "Your camera and microphone are on in another window of this visit."
                        : "Your camera and microphone are on in another window or device."}
                    </p>
                    <div className="flex flex-wrap justify-center gap-1.5">
                      <Button size="sm" variant="secondary" onClick={() => { setElsewhere(null); setWatchOnly(true); }}>
                        Watch only
                      </Button>
                      <Button size="sm" onClick={() => join(elsewhere.audioOnly, true)} disabled={joining}>
                        Move camera and microphone here
                      </Button>
                    </div>
                  </>
                ) : movedAway || watchOnly ? (
                  <>
                    <p className="text-[11px] leading-snug text-text-secondary">
                      {movedAway
                        ? "Your camera and microphone moved to another window or device. You're still watching here."
                        : "Watching here; your camera and microphone are in another window or device."}
                    </p>
                    <Button size="sm" variant="secondary" onClick={() => join(false, true)} disabled={!room || joining}>
                      {joining ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />}
                      Move camera and microphone here
                    </Button>
                  </>
                ) : (
                <>
                <Button size="sm" onClick={() => join()} disabled={!room || joining}>
                  {joining ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />}
                  Join with camera
                </Button>
                <button
                  type="button"
                  onClick={() => join(true)}
                  disabled={!room || joining}
                  className="text-[11px] text-text-secondary hover:text-text-primary disabled:opacity-50"
                >
                  Join with microphone only
                </button>
                </>
                )}
                {joinError && <p className="text-[11px] text-status-error">{joinError}</p>}
              </div>
            )}
          </div>

          {room &&
            cams.map((cam) => (
              <div key={cam.path} className="relative aspect-video w-48 shrink-0 overflow-hidden rounded-lg border border-border lg:w-full">
                {(() => {
                  const who = people.find((p) => `cam-${p.id}` === cam.path.split("/").pop());
                  const off = who?.video === "off";
                  return (
                    <LiveVideo
                      path={`/${cam.path}`}
                      token={room.token}
                      onAuthError={onRenew}
                      iceServers={iceServers}
                      muted={!soundOn}
                      tokenInQuery={guest}
                      relay={relayed}
                      onStream={onVoice}
                      audioOnly={othersOff}
                      cover={
                        othersOff || off ? (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-bg-secondary">
                            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-bg-tertiary text-sm font-medium text-text-primary">
                              {cam.name.replace(/\(guest\)$/, "").trim().slice(0, 1).toUpperCase() || "?"}
                            </span>
                            <span className="text-[11px] text-text-tertiary">{off ? "Camera off" : "Sound only"}</span>
                          </div>
                        ) : undefined
                      }
                      className="h-full w-full"
                    />
                  );
                })()}
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">{cam.name}</span>
              </div>
            ))}

          {/* In the room but no camera on air: say who, and why. */}
          {waiting.map((p) => {
            const trouble = p.cam === "failed" || p.watch === "failed";
            const status =
              p.cam === "failed"
                ? "Camera can't connect from their network"
                : p.watch === "failed"
                  ? "Can't get video on their network"
                  : p.cam === "connecting"
                    ? "Turning camera on…"
                    : p.watch === "off"
                      ? "Feed off (in the room)"
                      : "Watching";
            return (
              <div
                key={p.id}
                className="relative flex aspect-video w-48 shrink-0 flex-col items-center justify-center gap-1.5 overflow-hidden rounded-lg border border-border bg-bg-secondary p-2 text-center lg:w-full"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-bg-tertiary text-sm font-medium text-text-primary">
                  {p.name.replace(/\(guest\)$/, "").trim().slice(0, 1).toUpperCase() || "?"}
                </span>
                <span className="max-w-full truncate text-xs text-text-primary">{p.name}</span>
                <span className={cn("text-[11px]", trouble ? "text-amber-400" : "text-text-tertiary")}>{status}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
