"use client";

/**
 * Live Room for a guest (fork): someone with a join link and no account,
 * such as a director. They give a name, then see the room: the program feed
 * and everyone's cameras, and can send their own.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { Loader2, Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LiveRoomView } from "@/components/live/live-room-view";
import { Renewer } from "@/lib/live-renew";
import { DEVICE_ID, nextStreams, renewAfterMs, type PollExtras, type LivePerson, type LiveRoom, type LiveStream, type SelfState, type StreamsState } from "@/lib/live";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
export default function GuestLivePage() {
  const { invite } = useParams<{ invite: string }>();
  const [name, setName] = React.useState("");
  const [room, setRoom] = React.useState<LiveRoom | null>(null);
  const [streams, setStreams] = React.useState<StreamsState>({ streams: [], misses: {} });
  const [people, setPeople] = React.useState<LivePerson[]>([]);
  const self = React.useRef<SelfState>({ cam: "off", watch: "waiting" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [ended, setEnded] = React.useState(false);
  const [extras, setExtras] = React.useState<PollExtras | undefined>(undefined);
  const roomRef = React.useRef(room);
  React.useEffect(() => {
    roomRef.current = room;
  });
  // My camera from this window only (fork): ask before sending, let go on
  // leaving or closing (kept alive so it goes out as the page closes).
  const publisher = React.useCallback(
    async (opts: { take?: boolean; release?: boolean }): Promise<Response | null> => {
      const token = roomRef.current?.token;
      if (!token) return null;
      return fetch(`${API_URL}/live/guest-publisher`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive: !!opts.release,
        body: JSON.stringify({ token, device: DEVICE_ID, take: !!opts.take, release: !!opts.release }),
      });
    },
    [],
  );

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/live/guest/${encodeURIComponent(invite)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (res.status === 403) throw new Error("This link has expired or was turned off.");
      if (res.status === 404) throw new Error("Live rooms aren't switched on for this server.");
      if (!res.ok) throw new Error("Could not join. Try again in a moment.");
      const data = (await res.json()) as LiveRoom;
      setStreams({ streams: data.streams, misses: {} });
      setRoom(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join.");
    } finally {
      setBusy(false);
    }
  };

  // What is on air, every few seconds. A 403 means the links were turned off
  // (that always counts, at once). One poll at a time, each given up after a
  // few seconds, an older answer never overwriting a newer one, and a poll
  // the server couldn't check changing nothing (lib/live nextStreams).
  React.useEffect(() => {
    if (!room) return;
    let stopped = false;
    let busy = false;
    let seq = 0;
    let applied = 0;
    const poll = async () => {
      if (busy || stopped) return;
      busy = true;
      const mine = ++seq;
      const ctl = new AbortController();
      const giveUp = setTimeout(() => ctl.abort(), 8000);
      try {
        const res = await fetch(`${API_URL}/live/guest-streams`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: room.token,
            cam: self.current.cam,
            watch: self.current.watch,
            video: self.current.video,
            device: DEVICE_ID,
            health: self.current.health,
            want: self.current.want,
          }),
          signal: ctl.signal,
        });
        if (stopped) return;
        if (res.status === 403) {
          setEnded(true);
          return;
        }
        if (res.ok && mine > applied) {
          applied = mine;
          const data = (await res.json()) as { streams: LiveStream[]; streams_ok?: boolean; people?: LivePerson[] } & PollExtras;
          if (stopped) return;
          setStreams((cur) => nextStreams(cur, data.streams, data.streams_ok !== false));
          setPeople(data.people ?? []);
          setExtras({ publisher: data.publisher, room: data.room, upgrade: data.upgrade, publisher_since: data.publisher_since });
        }
      } catch {
        // Offline or slow: the next poll tries again; what's showing stays.
      } finally {
        clearTimeout(giveUp);
        busy = false;
      }
    };
    poll(); // show up in the room straight away, not after the first interval
    const timer = setInterval(poll, 4000);
    const back = () => void poll();
    window.addEventListener("online", back);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("online", back);
    };
  }, [room]);

  // Fresh credentials before these run out (a long session), or when a
  // connection was refused: same guest, same camera, nothing restarts.
  // Failures are retried with growing waits, and at once on waking or
  // coming back online; links turned off end the visit (lib/live-renew).
  const renewer = React.useRef<Renewer | null>(null);
  React.useEffect(() => {
    const r = new Renewer({
      request: async (token) => {
        const ctl = new AbortController();
        const giveUp = setTimeout(() => ctl.abort(), 10_000);
        try {
          const res = await fetch(`${API_URL}/live/guest-renew`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
            signal: ctl.signal,
          });
          return { status: res.status, fresh: res.ok ? await res.json() : undefined };
        } finally {
          clearTimeout(giveUp);
        }
      },
      token: () => roomRef.current?.token ?? null,
      apply: (fresh) => {
        const f = fresh as Pick<LiveRoom, "token" | "ice_servers" | "expires_in">;
        setRoom((cur) => (cur ? { ...cur, ...f } : cur));
      },
      revoked: () => setEnded(true),
      schedule: (fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
      now: () => Date.now(),
    });
    renewer.current = r;
    const wake = () => r.renew("wake");
    const onVisible = () => {
      if (document.visibilityState === "visible") wake();
    };
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      r.stop();
      renewer.current = null;
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const after = renewAfterMs(room?.expires_in);
  const roomToken = room?.token;
  React.useEffect(() => {
    if (!roomToken || !after) return;
    const t = setTimeout(() => renewer.current?.renew("scheduled"), after);
    return () => clearTimeout(t);
  }, [roomToken, after]);

  if (ended) {
    return (
      <div className="flex h-dvh items-center justify-center bg-bg-primary p-6 text-center text-sm text-text-secondary">
        The room was closed to guests. Thanks for joining.
      </div>
    );
  }

  if (room) {
    return (
      <div className="h-dvh bg-bg-primary">
        <LiveRoomView
          room={room}
          streams={streams.streams}
          people={people}
          onSelfState={(s) => {
            self.current = s;
          }}
          title={room.project_name ?? "Live Room"}
          guest
          onRenew={() => renewer.current?.renew("refused")}
          poll={extras}
          claimCamera={async (take) => {
            const res = await publisher({ take });
            if (res?.status === 409) return { held: "elsewhere" as const };
            if (res?.status === 403) setEnded(true);
            const body = res?.ok ? ((await res.json().catch(() => null)) as { since?: number } | null) : null;
            return { held: "mine" as const, since: body?.since };
          }}
          releaseCamera={() => void publisher({ release: true }).catch(() => null)}
        />
      </div>
    );
  }

  return (
    <div className="flex h-dvh items-center justify-center bg-bg-primary p-6">
      <form onSubmit={join} className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-bg-secondary p-6">
        <div className="flex items-center gap-2 text-text-primary">
          <Radio className="h-5 w-5 text-status-error" />
          <h1 className="text-base font-semibold">Join the live room</h1>
        </div>
        <p className="text-xs text-text-secondary">
          You&apos;ll see the live picture and everyone&apos;s cameras, and can turn on your own once you&apos;re in.
        </p>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-text-secondary">Your name</span>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder="e.g. Dana (Director)"
            className="w-full h-10 rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
          />
        </label>
        {error && <p className="text-xs text-status-error">{error}</p>}
        <Button type="submit" className="w-full" disabled={busy || !name.trim()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Join
        </Button>
      </form>
    </div>
  );
}
