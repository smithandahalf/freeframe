"use client";

/**
 * Review copy with burn-ins (fork): render this version as an MP4 with the
 * timecode, name, a watermark and the notes burned into the picture, then
 * download it. Server: POST .../review-copy, GET /review-copies/{job}.
 */
import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, Film, Loader2, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";

interface JobState {
  status: "queued" | "rendering" | "ready" | "failed";
  url?: string;
  filename?: string;
  error?: string | null;
}

export function ReviewCopyDialog({
  open,
  onOpenChange,
  assetId,
  versionId,
  canSeeInternal,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetId: string | undefined;
  versionId: string | undefined;
  /** Project members may include internal notes. */
  canSeeInternal: boolean;
}) {
  const [timecode, setTimecode] = React.useState(true);
  const [name, setName] = React.useState(true);
  const [notes, setNotes] = React.useState(true);
  const [resolved, setResolved] = React.useState(false);
  const [internal, setInternal] = React.useState(false);
  const [watermark, setWatermark] = React.useState("");
  const [job, setJob] = React.useState<string | null>(null);
  const [state, setState] = React.useState<JobState | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // Poll the job until it is ready or failed.
  React.useEffect(() => {
    if (!job) return;
    let live = true;
    let timer = 0;
    const tick = async () => {
      try {
        const s = await api.get<JobState>(`/review-copies/${job}`);
        if (!live) return;
        setState(s);
        if (s.status === "ready" || s.status === "failed") return;
      } catch (err) {
        if (!live) return;
        setState({ status: "failed", error: err instanceof ApiError ? err.detail : "Lost track of the render" });
        return;
      }
      timer = window.setTimeout(tick, 3000);
    };
    timer = window.setTimeout(tick, 1500);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [job]);

  async function start() {
    if (!assetId || !versionId) return;
    setError(null);
    setState({ status: "queued" });
    try {
      const res = await api.post<{ job_id: string }>(`/assets/${assetId}/versions/${versionId}/review-copy`, {
        timecode,
        name,
        notes,
        include_resolved: resolved,
        include_internal: internal,
        watermark: watermark.trim() || null,
      });
      setJob(res.job_id);
    } catch (err) {
      setState(null);
      setError(err instanceof ApiError ? err.detail : "Could not start the render");
    }
  }

  function close(next: boolean) {
    if (!next) {
      setJob(null);
      setState(null);
      setError(null);
    }
    onOpenChange(next);
  }

  const working = state?.status === "queued" || state?.status === "rendering";
  const check = (label: string, value: boolean, set: (v: boolean) => void, hint?: string, disabled?: boolean) => (
    <label className={`flex items-start gap-2.5 text-[13px] ${disabled ? "opacity-50" : ""}`}>
      <input
        type="checkbox"
        checked={value}
        disabled={disabled || working}
        onChange={(e) => set(e.target.checked)}
        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
      />
      <span>
        <span className="text-text-primary">{label}</span>
        {hint && <span className="block text-[11px] text-text-tertiary">{hint}</span>}
      </span>
    </label>
  );

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(440px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-bg-secondary p-5 shadow-xl">
          <Dialog.Close className="absolute right-4 top-4 text-text-tertiary hover:text-text-primary" aria-label="Close">
            <X className="h-4 w-4" />
          </Dialog.Close>
          <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-text-primary">
            <Film className="h-4 w-4" /> Review copy with burn-ins
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-text-tertiary">
            An MP4 of this version (up to 1080p) with what you pick burned into the picture.
          </Dialog.Description>

          <div className="mt-4 space-y-2.5">
            {check("Timecode", timecode, setTimecode, "Top right, from the master's own start")}
            {check("File name and version", name, setName, "Top left")}
            {check("Notes", notes, setNotes, "Along the bottom, each at its timecode")}
            <div className="ml-6 space-y-2">
              {check("Include resolved notes", resolved, setResolved, undefined, !notes)}
              {canSeeInternal && check("Include internal notes", internal, setInternal, undefined, !notes)}
            </div>
            <label className="block pt-1">
              <span className="text-[13px] text-text-primary">Watermark</span>
              <input
                value={watermark}
                onChange={(e) => setWatermark(e.target.value)}
                disabled={working}
                maxLength={80}
                placeholder="e.g. CONFIDENTIAL or the client's name (optional)"
                className="mt-1 h-8 w-full rounded-md border border-border bg-bg-primary px-2.5 text-[13px] text-text-primary outline-none placeholder:text-text-tertiary focus:border-border-focus"
              />
            </label>
          </div>

          {error && <p className="mt-3 text-xs text-status-error">{error}</p>}
          {state?.status === "failed" && (
            <p className="mt-3 text-xs text-status-error">{state.error || "The render failed."}</p>
          )}

          <div className="mt-5 flex items-center justify-end gap-2">
            {working && (
              <span className="mr-auto flex items-center gap-2 text-xs text-text-secondary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {state?.status === "queued" ? "Waiting for the worker…" : "Rendering… this takes about as long as the cut runs."}
              </span>
            )}
            {state?.status === "ready" && state.url ? (
              <a
                href={state.url}
                download={state.filename}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent/90"
              >
                <Download className="h-3.5 w-3.5" /> Download {state.filename ? "" : "review copy"}
              </a>
            ) : (
              <button
                type="button"
                onClick={start}
                disabled={working || (!timecode && !name && !notes && !watermark.trim())}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent/90 disabled:opacity-50"
              >
                {state?.status === "failed" ? "Try again" : "Render"}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
