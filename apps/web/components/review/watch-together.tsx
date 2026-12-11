"use client";

/**
 * Watch together (fork): everyone who joins plays, pauses and seeks as one,
 * sees each other's pointers on the picture, and can draw on it like a
 * telestrator (strokes fade after a few seconds). Rendered inside the video
 * player while the session is on.
 *
 * Sync rules, kept simple on purpose:
 * - Whoever plays, pauses or seeks sends the new state; everyone applies it.
 * - The last person to act is the "driver" and repeats the state every 3 s
 *   while playing, so a drifting viewer is pulled back (more than 0.35 s off).
 * - Joining does not move anyone: the newcomer says hello and the others
 *   answer with where they are.
 * - Changes made by applying someone else's state are not sent back out.
 * - Someone on another version is shown but not followed.
 */
import * as React from "react";
import { LogOut, PenLine } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth-store";
import {
  colorFor,
  openWatchStream,
  pictureRect,
  sendWatchSignal,
  type WatchShare,
  type WatchSignal,
} from "@/lib/watch-stream";
import { readGuestIdentity } from "@/lib/share-request";

const GUEST_NAME_KEY = "ff:watch-name";

interface Peer {
  session: string;
  name: string;
  color: string;
  versionId: string | null;
  versionNumber: number | null;
  seenAt: number;
  cursor: { x: number; y: number; at: number } | null;
}

interface Stroke {
  id: string;
  color: string;
  pts: [number, number][];
  at: number;
}

const DRIFT = 0.35;
const LATENCY = 0.15;
const HEARTBEAT_MS = 3000;
const PRESENCE_MS = 8000;
const PEER_TIMEOUT_MS = 20000;
const CURSOR_MS = 70;
const STROKE_HOLD_MS = 4000;
const STROKE_FADE_MS = 1500;

export function WatchTogether({
  assetId,
  versionId,
  versionNumber,
  videoRef,
  onLeave,
  share,
}: {
  /** On a share link: join through it (guests give a name first). */
  share?: WatchShare | null;
  assetId: string;
  versionId: string | undefined;
  versionNumber: number | undefined;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onLeave: () => void;
}) {
  const me = useAuthStore((s) => s.user);
  // A guest on a share link joins under a name: the one they comment with,
  // or the one they gave last time.
  const [guestName, setGuestName] = React.useState<string | null>(() => {
    if (!share) return null;
    try {
      return readGuestIdentity()?.name || window.localStorage.getItem(GUEST_NAME_KEY) || null;
    } catch {
      return null;
    }
  });
  const [nameDraft, setNameDraft] = React.useState("");
  const needsName = !!share && !me && !guestName;
  const [session] = React.useState(() => `t${Math.random().toString(36).slice(2, 12)}`);
  const myColor = colorFor(me?.id ?? session, (me as { avatar_color?: string | null } | null)?.avatar_color);
  const [peers, setPeers] = React.useState<Record<string, Peer>>({});
  const [connected, setConnected] = React.useState(false);
  const [drawing, setDrawing] = React.useState(false);

  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const strokesRef = React.useRef<Map<string, Stroke>>(new Map());
  const suppressUntil = React.useRef(0);
  const driver = React.useRef<string | null>(null);
  const versionRef = React.useRef({ id: versionId ?? null, n: versionNumber ?? null });
  React.useEffect(() => {
    versionRef.current = { id: versionId ?? null, n: versionNumber ?? null };
  }, [versionId, versionNumber]);

  const send = React.useCallback(
    (kind: Parameters<typeof sendWatchSignal>[2], data: Record<string, unknown> = {}) =>
      sendWatchSignal(assetId, session, kind, data, share, guestName),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assetId, session, share?.token, share?.session, guestName],
  );

  const stateOf = React.useCallback(() => {
    const v = videoRef.current;
    return {
      t: v?.currentTime ?? 0,
      playing: !!v && !v.paused,
      rate: v?.playbackRate ?? 1,
      version: versionRef.current.id,
      n: versionRef.current.n,
    };
  }, [videoRef]);

  // ── Strokes: draw everyone's, fading out ──
  const paint = React.useCallback(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return false;
    const parent = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(parent.width * dpr)) canvas.width = Math.round(parent.width * dpr);
    if (canvas.height !== Math.round(parent.height * dpr)) canvas.height = Math.round(parent.height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, parent.width, parent.height);
    const pic = pictureRect(video);
    const now = performance.now();
    let alive = false;
    for (const [id, s] of strokesRef.current) {
      const age = now - s.at;
      if (age > STROKE_HOLD_MS + STROKE_FADE_MS) {
        strokesRef.current.delete(id);
        continue;
      }
      alive = true;
      ctx.globalAlpha = age < STROKE_HOLD_MS ? 1 : 1 - (age - STROKE_HOLD_MS) / STROKE_FADE_MS;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.shadowColor = "rgba(0,0,0,0.5)";
      ctx.shadowBlur = 3;
      ctx.beginPath();
      s.pts.forEach(([x, y], i) => {
        const px = pic.left - parent.left + x * pic.width;
        const py = pic.top - parent.top + y * pic.height;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    return alive;
  }, [videoRef]);

  const rafRef = React.useRef(0);
  const animate = React.useCallback(() => {
    if (rafRef.current) return;
    const loop = () => {
      rafRef.current = 0;
      if (paint()) rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, [paint]);

  // ── Applying someone else's state ──
  const apply = React.useCallback(
    (d: Record<string, unknown>) => {
      const v = videoRef.current;
      if (!v || d.version !== versionRef.current.id) return;
      const playing = !!d.playing;
      const t = Number(d.t) + (playing ? LATENCY : 0);
      if (!Number.isFinite(t)) return;
      suppressUntil.current = performance.now() + 600;
      if (typeof d.rate === "number" && d.rate > 0 && v.playbackRate !== d.rate) v.playbackRate = d.rate;
      if (playing) {
        if (Math.abs(v.currentTime - t) > DRIFT) v.currentTime = t;
        if (v.paused) void v.play().catch(() => {});
      } else {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - t) > 0.02) v.currentTime = Number(d.t);
      }
    },
    [videoRef],
  );

  // ── The channel ──
  React.useEffect(() => {
    if (needsName) return;
    const onSignal = (s: WatchSignal) => {
      if (s.session === session) return;
      const now = performance.now();
      const d = s.data ?? {};
      if (s.kind === "bye") {
        setPeers((p) => {
          const next = { ...p };
          delete next[s.session];
          return next;
        });
        return;
      }
      setPeers((p) => {
        const prev = p[s.session];
        const peer: Peer = {
          session: s.session,
          name: s.name,
          color: colorFor(s.user_id, s.color),
          versionId: (d.version as string) ?? prev?.versionId ?? null,
          versionNumber: (d.n as number) ?? prev?.versionNumber ?? null,
          seenAt: now,
          cursor: prev?.cursor ?? null,
        };
        if (s.kind === "cursor") {
          peer.cursor = typeof d.x === "number" && typeof d.y === "number" ? { x: d.x, y: d.y, at: now } : null;
        }
        return { ...p, [s.session]: peer };
      });
      if (s.kind === "hello" && d.join) {
        // A newcomer: tell them where we are (they apply it; we don't move).
        send("state", { ...stateOf(), reply: true });
      } else if (s.kind === "state") {
        if (!d.reply) driver.current = s.session;
        apply(d);
      } else if (s.kind === "draw" && typeof d.id === "string" && Array.isArray(d.pts)) {
        const pts = (d.pts as unknown[]).filter(
          (p): p is [number, number] => Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number",
        );
        const key = `${s.session}:${d.id}`;
        const existing = strokesRef.current.get(key);
        strokesRef.current.set(key, {
          id: key,
          color: colorFor(s.user_id, s.color),
          pts: existing ? existing.pts.concat(pts) : pts,
          at: now,
        });
        animate();
      }
    };
    const close = openWatchStream(
      assetId,
      onSignal,
      (c) => {
        setConnected(c);
        if (c) send("hello", { join: true, version: versionRef.current.id, n: versionRef.current.n });
      },
      share,
    );
    const presence = window.setInterval(() => {
      send("hello", { version: versionRef.current.id, n: versionRef.current.n });
      const cutoff = performance.now() - PEER_TIMEOUT_MS;
      setPeers((p) => {
        const live = Object.values(p).filter((x) => x.seenAt >= cutoff);
        return live.length === Object.keys(p).length ? p : Object.fromEntries(live.map((x) => [x.session, x]));
      });
    }, PRESENCE_MS);
    const bye = () => send("bye");
    window.addEventListener("pagehide", bye);
    return () => {
      window.clearInterval(presence);
      window.removeEventListener("pagehide", bye);
      bye();
      close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetId, session, send, stateOf, apply, animate, needsName, share?.token, share?.session]);

  // ── My own play / pause / seek ──
  React.useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const mine = () => {
      if (performance.now() < suppressUntil.current) return;
      driver.current = session;
      send("state", stateOf());
    };
    v.addEventListener("play", mine);
    v.addEventListener("pause", mine);
    v.addEventListener("seeked", mine);
    v.addEventListener("ratechange", mine);
    const beat = window.setInterval(() => {
      if (driver.current === session && !v.paused) send("state", stateOf());
    }, HEARTBEAT_MS);
    return () => {
      v.removeEventListener("play", mine);
      v.removeEventListener("pause", mine);
      v.removeEventListener("seeked", mine);
      v.removeEventListener("ratechange", mine);
      window.clearInterval(beat);
    };
  }, [videoRef, session, send, stateOf]);

  // ── My pointer, and my drawing ──
  const lastCursor = React.useRef(0);
  const stroke = React.useRef<{ id: string; pending: [number, number][]; sentAt: number } | null>(null);
  const norm = (e: React.PointerEvent): [number, number] | null => {
    const v = videoRef.current;
    if (!v) return null;
    const r = pictureRect(v);
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
  };
  const flush = (done = false) => {
    const s = stroke.current;
    if (!s || (!s.pending.length && !done)) return;
    send("draw", { id: s.id, pts: s.pending, done });
    s.pending = [];
    s.sentAt = performance.now();
  };
  const onMove = (e: React.PointerEvent) => {
    const p = norm(e);
    const now = performance.now();
    if (now - lastCursor.current >= CURSOR_MS) {
      lastCursor.current = now;
      send("cursor", p ? { x: p[0], y: p[1] } : {});
    }
    const s = stroke.current;
    if (s && p) {
      s.pending.push(p);
      const key = `me:${s.id}`;
      const local = strokesRef.current.get(key);
      if (local) {
        local.pts.push(p);
        local.at = now;
      }
      animate();
      if (now - s.sentAt > 60) flush();
    }
  };
  const onDown = (e: React.PointerEvent) => {
    if (!drawing) return;
    const p = norm(e);
    if (!p) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const id = Math.random().toString(36).slice(2, 9);
    stroke.current = { id, pending: [p], sentAt: performance.now() };
    strokesRef.current.set(`me:${id}`, { id: `me:${id}`, color: myColor, pts: [p], at: performance.now() });
    animate();
  };
  const onUp = () => {
    if (!stroke.current) return;
    flush(true);
    stroke.current = null;
  };

  // Where the picture sits, re-measured on resize and once a second (which
  // also lets idle pointers go stale), so pointers land on the same spot of
  // the frame for everyone.
  const [geom, setGeom] = React.useState<{ pic: DOMRect; host: DOMRect; now: number } | null>(null);
  React.useEffect(() => {
    const measure = () => {
      const v = videoRef.current;
      const host = v?.parentElement?.getBoundingClientRect();
      setGeom(v && host ? { pic: pictureRect(v), host, now: performance.now() } : null);
    };
    const first = requestAnimationFrame(measure);
    const id = window.setInterval(measure, 1000);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(first);
      window.clearInterval(id);
      window.removeEventListener("resize", measure);
    };
  }, [videoRef]);

  const list = Object.values(peers);
  const pic = geom?.pic ?? null;
  const host = geom?.host ?? null;
  const now = geom?.now ?? 0;

  if (needsName) {
    return (
      <form
        className="absolute left-3 top-3 z-20 flex items-center gap-2 rounded-full bg-black/75 py-1 pl-3 pr-1 text-[12px] text-white backdrop-blur-sm"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          const n = nameDraft.trim().slice(0, 60);
          if (!n) return;
          try {
            window.localStorage.setItem(GUEST_NAME_KEY, n);
          } catch {
            /* remembered for this visit only */
          }
          setGuestName(n);
        }}
      >
        <span>Watch together as</span>
        <input
          autoFocus
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          placeholder="your name"
          maxLength={60}
          className="h-6 w-32 rounded-full bg-white/15 px-2.5 text-white outline-none placeholder:text-white/50"
        />
        <button type="submit" className="rounded-full bg-white px-2.5 py-0.5 font-medium text-black disabled:opacity-50" disabled={!nameDraft.trim()}>
          Join
        </button>
        <button type="button" onClick={onLeave} aria-label="Cancel" className="rounded-full p-1 hover:bg-white/15">
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </form>
    );
  }

  return (
    <>
      {/* Pointer layer: passes clicks through unless drawing. */}
      <div
        className={cn("absolute inset-0 z-10", drawing ? "cursor-crosshair" : "pointer-events-none")}
        onPointerDown={onDown}
        onPointerMove={drawing ? onMove : undefined}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
        {pic &&
          host &&
          list.map((p) =>
            p.cursor && now - p.cursor.at < 4000 && p.versionId === (versionId ?? null) ? (
              <div
                key={p.session}
                className="pointer-events-none absolute transition-[left,top] duration-75 ease-linear"
                style={{
                  left: pic.left - host.left + p.cursor.x * pic.width,
                  top: pic.top - host.top + p.cursor.y * pic.height,
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" className="drop-shadow">
                  <path d="M1 1 L1 13 L4.5 9.5 L7 15 L9 14 L6.5 8.5 L11.5 8.5 Z" fill={p.color} stroke="white" strokeWidth="1" />
                </svg>
                <span
                  className="ml-3 -mt-1 inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
                  style={{ background: p.color }}
                >
                  {p.name}
                </span>
              </div>
            ) : null,
          )}
      </div>

      {/* Hover tracking for my pointer (not while drawing, which tracks above). */}
      {!drawing && <PointerTracker videoRef={videoRef} onMove={onMove} />}

      {/* Session pill */}
      <div
        className="absolute left-3 top-3 z-20 flex items-center gap-2 rounded-full bg-black/70 py-1 pl-2.5 pr-1 text-[12px] text-white backdrop-blur-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <span className={cn("h-2 w-2 rounded-full", connected ? "bg-green-400" : "bg-yellow-400 animate-pulse")} />
        <span className="font-medium">Watching together</span>
        <div className="flex -space-x-1.5">
          <Dot name={me?.name ?? guestName ?? "You"} color={myColor} title="You" />
          {list.map((p) => (
            <Dot
              key={p.session}
              name={p.name}
              color={p.color}
              dim={p.versionId !== (versionId ?? null)}
              title={
                p.versionId !== (versionId ?? null)
                  ? `${p.name} is on ${p.versionNumber ? `v${p.versionNumber}` : "another version"}`
                  : p.name
              }
            />
          ))}
        </div>
        {list.length === 0 && <span className="text-white/60">Waiting for others…</span>}
        <button
          type="button"
          onClick={() => setDrawing((d) => !d)}
          aria-pressed={drawing}
          title={drawing ? "Stop drawing" : "Draw for everyone (fades after a few seconds)"}
          className={cn("rounded-full p-1.5 transition-colors", drawing ? "bg-white text-black" : "hover:bg-white/15")}
        >
          <PenLine className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onLeave}
          title="Leave"
          aria-label="Leave watch together"
          className="rounded-full p-1.5 hover:bg-white/15"
        >
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </div>
    </>
  );
}

function Dot({ name, color, title, dim }: { name: string; color: string; title: string; dim?: boolean }) {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      title={title}
      className={cn(
        "flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-semibold text-white ring-2 ring-black/70",
        dim && "opacity-40",
      )}
      style={{ background: color }}
    >
      {initials}
    </span>
  );
}

/** Follows the pointer over the player without catching its clicks. */
function PointerTracker({
  videoRef,
  onMove,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onMove: (e: React.PointerEvent) => void;
}) {
  const cb = React.useRef(onMove);
  React.useEffect(() => {
    cb.current = onMove;
  });
  React.useEffect(() => {
    const host = videoRef.current?.parentElement;
    if (!host) return;
    const move = (e: PointerEvent) => cb.current(e as unknown as React.PointerEvent);
    const leave = () => cb.current({ clientX: -1e6, clientY: -1e6 } as unknown as React.PointerEvent);
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", leave);
    return () => {
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
    };
  }, [videoRef]);
  return null;
}
