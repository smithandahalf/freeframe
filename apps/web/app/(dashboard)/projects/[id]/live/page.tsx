"use client";

/**
 * Live Room (fork): the program feed from OBS, big, with everyone's webcams
 * beside it. Replaces a Zoom call with OBS screen-sharing: the editor sends
 * the Avid output from OBS over WHIP, the director and anyone else on the
 * project watch here and talk over their cameras.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { useTrackerCrumbs } from "@/components/editorial/use-tracker-crumbs";
import useSWR from "swr";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Copy, Loader2, Settings2, UserPlus, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { LiveRoomView } from "@/components/live/live-room-view";
import { getAccessToken } from "@/lib/auth";
import { DEVICE_ID, nextStreams, pollQuery, renewAfterMs, type PollExtras, type LivePerson, type LiveRoom, type LiveStream, type SelfState, type StreamsState } from "@/lib/live";
import { FeedControl } from "@/components/live/feed-control";
import type { Project } from "@/types";

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-text-secondary">{label}</div>
      <div className="flex gap-2">
        <input
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 rounded-md border border-border bg-bg-secondary px-2.5 h-9 font-mono text-xs text-text-primary"
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          aria-label={`Copy ${label}`}
        >
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  );
}

interface ObsKey {
  server: string;
  bearer_token: string;
  expires_in_days: number;
}

function ObsDialog({ projectId }: { projectId: string }) {
  const [open, setOpen] = React.useState(false);
  const [key, setKey] = React.useState<ObsKey | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      setKey(await api.post<ObsKey>(`/projects/${projectId}/live/obs-key`, {}));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not make a key");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="secondary" size="sm">
          <Settings2 className="h-4 w-4" />
          <span className="hidden sm:inline">OBS setup</span>
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(520px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-bg-elevated p-5 shadow-2xl space-y-4">
          <div className="flex items-start justify-between">
            <Dialog.Title className="text-sm font-semibold text-text-primary">Send the program feed from OBS</Dialog.Title>
            <Dialog.Close className="text-text-tertiary hover:text-text-primary" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <ol className="list-decimal space-y-1.5 pl-4 text-xs text-text-secondary">
            <li>In OBS, open <b>Settings → Stream</b> and set <b>Service</b> to <b>WHIP</b>.</li>
            <li>Paste the <b>Server</b> and <b>Bearer Token</b> below.</li>
            <li>
              In <b>Settings → Output</b> (Advanced), pick an H.264 encoder (Apple VT H264 on a Mac), CBR, 4000–8000
              Kbps, keyframe interval 1s. Audio is sent as Opus.
            </li>
            <li>Press <b>Start Streaming</b>. The feed shows up here within a few seconds.</li>
          </ol>
          {key ? (
            <div className="space-y-3">
              <CopyField label="Server" value={key.server} />
              <CopyField label="Bearer Token" value={key.bearer_token} />
              <p className="text-[11px] text-text-tertiary">
                Valid for {key.expires_in_days} days. Making a new key stops the old one working.
              </p>
            </div>
          ) : null}
          {error && <p className="text-xs text-status-error">{error}</p>}
          <Button size="sm" onClick={generate} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {key ? "Make a new key" : "Show my OBS key"}
          </Button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function GuestLinkDialog({ projectId }: { projectId: string }) {
  const [open, setOpen] = React.useState(false);
  const [link, setLink] = React.useState<{ url: string; expires_in_days: number } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);

  const make = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setLink(await api.post<{ url: string; expires_in_days: number }>(`/projects/${projectId}/live/guest-link`, {}));
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Could not make a link");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/projects/${projectId}/live/guest-link/revoke`, {});
      setLink(null);
      setMessage("Every guest link is off, and guests in the room were dropped.");
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Could not turn the links off");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="secondary" size="sm">
          <UserPlus className="h-4 w-4" />
          <span className="hidden sm:inline">Invite guest</span>
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(520px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-bg-elevated p-5 shadow-2xl space-y-4">
          <div className="flex items-start justify-between">
            <Dialog.Title className="text-sm font-semibold text-text-primary">Invite someone without an account</Dialog.Title>
            <Dialog.Close className="text-text-tertiary hover:text-text-primary" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <p className="text-xs text-text-secondary">
            Anyone with the link can join this room with their name and camera, as many people as you send it to. They see the
            program feed and the cameras, nothing else in the project.
          </p>
          {link && (
            <div className="space-y-2">
              <CopyField label="Join link" value={link.url} />
              <p className="text-[11px] text-text-tertiary">Works for {link.expires_in_days} days, or until you turn guest links off.</p>
            </div>
          )}
          {message && <p className="text-xs text-text-secondary">{message}</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={make} disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {link ? "Make another link" : "Make a join link"}
            </Button>
            <Button size="sm" variant="secondary" onClick={revoke} disabled={busy}>
              Turn off all guest links
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export default function LiveRoomPage() {
  const { id: projectId } = useParams<{ id: string }>();
  useTrackerCrumbs(projectId); // Projects › {project} › Live (fork)
  const { data: project } = useSWR<Project>(`/projects/${projectId}`, (k: string) => api.get<Project>(k));
  // The token lasts 12 hours (less when the relay credentials run out
  // sooner). Fetched again at 80% of that, or when a connection is refused;
  // the room swaps the new one in without restarting anything. No refetch
  // on focus or reconnect: nothing needs it.
  const { data: room, error, mutate: renewRoom } = useSWR<LiveRoom>(
    `/projects/${projectId}/live`,
    (k: string) => api.get<LiveRoom>(k),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      refreshInterval: (latest) => renewAfterMs(latest?.expires_in),
      dedupingInterval: 30_000,
    },
  );
  // Each poll also tells the room I'm here, and how my camera and watching
  // are doing (presence; see the API's live router).
  const self = React.useRef<SelfState>({ cam: "off", watch: "waiting" });
  // What's on air, kept steady (fork): a poll the server couldn't check
  // (streams_ok false) changes nothing, and a stream is dropped only when
  // two polls in a row don't have it (lib/live nextStreams).
  const [shown, setShown] = React.useState<StreamsState | null>(null);
  type Poll = { streams: LiveStream[]; streams_ok?: boolean; people?: LivePerson[] } & PollExtras;
  const { data: polled, mutate: refreshPoll } = useSWR<Poll>(
    room ? `/projects/${projectId}/live/streams` : null,
    (k: string) => api.get<Poll>(`${k}?${pollQuery(self.current)}`),
    {
      refreshInterval: 4000,
      // One at a time: a slow answer isn't overtaken by the next poll.
      dedupingInterval: 2000,
      onSuccess: (d) =>
        setShown((cur) => nextStreams(cur ?? { streams: room?.streams ?? [], misses: {} }, d.streams, d.streams_ok !== false)),
    },
  );

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-text-secondary">
        {error instanceof ApiError && error.status === 404
          ? "The Live Room isn't switched on for this server (LIVE_ENABLED)."
          : "Could not open the Live Room."}
      </div>
    );
  }

  return (
    <LiveRoomView
      room={room}
      streams={shown?.streams ?? room?.streams ?? []}
      people={polled?.people ?? []}
      onSelfState={(s) => {
        self.current = s;
      }}
      onRenew={() => void renewRoom()}
      poll={polled}
      setUpload={
        room?.can_manage
          ? async (kbps) => {
              await api.post(`/projects/${projectId}/live/upload`, { kbps });
              await refreshPoll();
            }
          : undefined
      }
      claimCamera={async (take) => {
        try {
          const r = await api.post<{ publisher: string; since?: number }>(`/projects/${projectId}/live/publisher`, { device: DEVICE_ID, take });
          return { held: "mine" as const, since: r?.since };
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) return { held: "elsewhere" as const };
          throw err;
        }
      }}
      releaseCamera={() => {
        // Kept alive so it still goes when the page is closing.
        const token = getAccessToken();
        void fetch(`${API_URL}/projects/${projectId}/live/publisher`, {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ device: DEVICE_ID, release: true }),
        }).catch(() => {});
      }}
      title={project?.name ?? "Project"}
      backHref={`/projects/${projectId}`}
      actions={
        room?.can_manage && (
          <>
            <FeedControl
              projectId={projectId}
              people={polled?.people ?? []}
              selfId={room.my_cam.split("/").pop()?.replace(/^cam-/, "")}
              onChanged={() => void refreshPoll()}
            />
            <GuestLinkDialog projectId={projectId} />
            <ObsDialog projectId={projectId} />
          </>
        )
      }
    />
  );
}
