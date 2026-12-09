"use client";

/**
 * Live Room (fork): the program feed from OBS, big, with everyone's webcams
 * beside it. Replaces a Zoom call with OBS screen-sharing: the editor sends
 * the Avid output from OBS over WHIP, the director and anyone else on the
 * project watch here and talk over their cameras.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  Mic,
  MicOff,
  Radio,
  Settings2,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { publish, watch, type LiveRoom, type LiveSession, type LiveStream } from "@/lib/live";
import type { Project } from "@/types";

/** One incoming stream, reconnecting while it is shown. */
function LiveVideo({
  path,
  token,
  iceServers,
  muted,
  className,
}: {
  path: string;
  token: string;
  iceServers: RTCIceServer[];
  muted: boolean;
  className?: string;
}) {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const [state, setState] = React.useState<"connecting" | "live" | "retrying">("connecting");

  React.useEffect(() => {
    let session: LiveSession | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const start = async () => {
      try {
        session = await watch(path, token, iceServers, (stream) => {
          if (videoRef.current && videoRef.current.srcObject !== stream) {
            videoRef.current.srcObject = stream;
            videoRef.current.play().catch(() => {});
          }
        });
        if (stopped) {
          session.close();
          return;
        }
        setState("live");
        session.pc.addEventListener("connectionstatechange", () => {
          const s = session?.pc.connectionState;
          if (!stopped && (s === "failed" || s === "disconnected" || s === "closed")) {
            session?.close();
            setState("retrying");
            timer = setTimeout(start, 2000);
          }
        });
      } catch {
        if (stopped) return;
        setState("retrying");
        timer = setTimeout(start, 3000);
      }
    };
    start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      session?.close();
    };
  }, [path, token, iceServers]);

  return (
    <div className={cn("relative overflow-hidden bg-black", className)}>
      <video ref={videoRef} autoPlay playsInline muted={muted} className="h-full w-full object-contain" />
      {state !== "live" && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-white/70">
          <Loader2 className="h-4 w-4 animate-spin" />
          {state === "connecting" ? "Connecting…" : "Reconnecting…"}
        </div>
      )}
    </div>
  );
}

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

export default function LiveRoomPage() {
  const { id: projectId } = useParams<{ id: string }>();
  const { data: project } = useSWR<Project>(`/projects/${projectId}`, (k: string) => api.get<Project>(k));
  // The token lasts 12 hours; no refetch on focus so a tab switch doesn't
  // tear down every connection for a fresh one.
  const { data: room, error } = useSWR<LiveRoom>(
    `/projects/${projectId}/live`,
    (k: string) => api.get<LiveRoom>(k),
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  const { data: polled } = useSWR<{ streams: LiveStream[] }>(
    room ? `/projects/${projectId}/live/streams` : null,
    (k: string) => api.get<{ streams: LiveStream[] }>(k),
    { refreshInterval: 4000 },
  );
  const streams = polled?.streams ?? room?.streams ?? [];
  const program = streams.find((s) => s.kind === "program");
  const cams = streams.filter((s) => s.kind === "cam" && s.path !== room?.my_cam.slice(1));

  const [soundOn, setSoundOn] = React.useState(false);
  const [camera, setCamera] = React.useState<MediaStream | null>(null);
  const [micOn, setMicOn] = React.useState(true);
  const [camOn, setCamOn] = React.useState(true);
  const [joinError, setJoinError] = React.useState<string | null>(null);
  const [joining, setJoining] = React.useState(false);
  const sessionRef = React.useRef<LiveSession | null>(null);
  const previewRef = React.useRef<HTMLVideoElement>(null);
  const iceServers = React.useMemo(() => room?.ice_servers ?? [], [room]);

  const leave = React.useCallback(() => {
    sessionRef.current?.close();
    sessionRef.current = null;
    setCamera((cur) => {
      cur?.getTracks().forEach((t) => t.stop());
      return null;
    });
  }, []);

  React.useEffect(() => leave, [leave]);

  const join = async () => {
    if (!room) return;
    setJoining(true);
    setJoinError(null);
    setSoundOn(true); // the click is the gesture browsers want before sound
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      try {
        sessionRef.current = await publish(room.my_cam, room.token, iceServers, media);
      } catch (err) {
        media.getTracks().forEach((t) => t.stop());
        throw err;
      }
      setCamera(media);
      setMicOn(true);
      setCamOn(true);
      if (previewRef.current) previewRef.current.srcObject = media;
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : "Could not start the camera");
    } finally {
      setJoining(false);
    }
  };

  React.useEffect(() => {
    if (previewRef.current && previewRef.current.srcObject !== camera) previewRef.current.srcObject = camera;
  }, [camera]);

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
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 h-12 shrink-0">
        <Link
          href={`/projects/${projectId}`}
          aria-label="Back to project"
          className="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <Radio className={cn("h-4 w-4", program ? "text-status-error" : "text-text-tertiary")} />
        <span className="truncate text-sm font-medium text-text-primary">{project?.name ?? "Project"} · Live</span>
        <div className="flex-1" />
        <Button variant="secondary" size="sm" onClick={() => setSoundOn((v) => !v)} aria-label={soundOn ? "Mute room" : "Unmute room"}>
          {soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          <span className="hidden sm:inline">{soundOn ? "Sound on" : "Sound off"}</span>
        </Button>
        {room?.can_manage && <ObsDialog projectId={projectId} />}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        {/* Program */}
        <div className="relative flex min-h-[200px] flex-1 items-center justify-center overflow-hidden rounded-lg border border-border bg-black">
          {!room ? (
            <Loader2 className="h-5 w-5 animate-spin text-white/60" />
          ) : program ? (
            <LiveVideo
              key={program.path}
              path={`/${program.path}`}
              token={room.token}
              iceServers={iceServers}
              muted={!soundOn}
              className="absolute inset-0"
            />
          ) : (
            <div className="space-y-1 p-6 text-center">
              <p className="text-sm text-white/80">Waiting for the program feed</p>
              <p className="text-xs text-white/50">
                {room.can_manage ? "Start streaming from OBS (OBS setup, above)." : "It starts when the editor goes live from OBS."}
              </p>
            </div>
          )}
          {program && (
            <span className="absolute left-3 top-3 rounded bg-status-error px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
              LIVE
            </span>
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

        {/* People */}
        <div className="flex shrink-0 gap-3 overflow-x-auto lg:w-72 lg:flex-col lg:overflow-y-auto lg:overflow-x-visible">
          <div className="relative aspect-video w-48 shrink-0 overflow-hidden rounded-lg border border-border bg-bg-secondary lg:w-full">
            {camera ? (
              <>
                <video ref={previewRef} autoPlay playsInline muted className={cn("h-full w-full object-cover -scale-x-100", !camOn && "invisible")} />
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">You</span>
                <div className="absolute bottom-1.5 right-1.5 flex gap-1">
                  <button
                    type="button"
                    aria-label={micOn ? "Mute microphone" : "Unmute microphone"}
                    onClick={() => {
                      camera.getAudioTracks().forEach((t) => (t.enabled = !micOn));
                      setMicOn(!micOn);
                    }}
                    className={cn("flex h-7 w-7 items-center justify-center rounded-full", micOn ? "bg-black/60 text-white" : "bg-status-error text-white")}
                  >
                    {micOn ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={camOn ? "Turn camera off" : "Turn camera on"}
                    onClick={() => {
                      camera.getVideoTracks().forEach((t) => (t.enabled = !camOn));
                      setCamOn(!camOn);
                    }}
                    className={cn("flex h-7 w-7 items-center justify-center rounded-full", camOn ? "bg-black/60 text-white" : "bg-status-error text-white")}
                  >
                    {camOn ? <Video className="h-3.5 w-3.5" /> : <VideoOff className="h-3.5 w-3.5" />}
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
                <Button size="sm" onClick={join} disabled={!room || joining}>
                  {joining ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />}
                  Join with camera
                </Button>
                {joinError && <p className="text-[11px] text-status-error">{joinError}</p>}
              </div>
            )}
          </div>

          {room &&
            cams.map((cam) => (
              <div key={cam.path} className="relative aspect-video w-48 shrink-0 overflow-hidden rounded-lg border border-border lg:w-full">
                <LiveVideo path={`/${cam.path}`} token={room.token} iceServers={iceServers} muted={!soundOn} className="h-full w-full" />
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">{cam.name}</span>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
