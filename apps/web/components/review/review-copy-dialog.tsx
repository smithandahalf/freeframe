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

type Corner = "top_left" | "top_right" | "bottom_left" | "bottom_right";
type WatermarkPosition = "center" | "lower_third" | "tiled" | Corner;

interface Settings {
  timecode: boolean;
  timecode_corner: Corner;
  name: boolean;
  show_version: boolean;
  show_project: boolean;
  show_date: boolean;
  title_corner: Corner;
  notes: boolean;
  note_authors: boolean;
  include_resolved: boolean;
  include_internal: boolean;
  watermark_name: string;
  watermark_company: string;
  watermark: string;
  watermark_date: boolean;
  watermark_position: WatermarkPosition;
  watermark_opacity: number;
  watermark_size: "small" | "medium" | "large";
}

const DEFAULTS: Settings = {
  timecode: true,
  timecode_corner: "top_right",
  name: true,
  show_version: true,
  show_project: false,
  show_date: false,
  title_corner: "top_left",
  notes: true,
  note_authors: true,
  include_resolved: false,
  include_internal: false,
  watermark_name: "",
  watermark_company: "",
  watermark: "",
  watermark_date: false,
  watermark_position: "center",
  watermark_opacity: 0.22,
  watermark_size: "medium",
};

// The layout is remembered in this browser; who it is for is asked each time.
const SAVED_KEY = "ff:review-copy";
const PER_COPY: (keyof Settings)[] = ["watermark_name", "watermark_company"];

function loadSettings(): Settings {
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Settings>), watermark_name: "", watermark_company: "" } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

function saveSettings(s: Settings) {
  try {
    const keep: Partial<Settings> = { ...s };
    for (const k of PER_COPY) delete keep[k];
    window.localStorage.setItem(SAVED_KEY, JSON.stringify(keep));
  } catch {
    /* not remembered */
  }
}

const CORNERS: [Corner, string][] = [
  ["top_left", "Top left"],
  ["top_right", "Top right"],
  ["bottom_left", "Bottom left"],
  ["bottom_right", "Bottom right"],
];
const POSITIONS: [WatermarkPosition, string][] = [
  ["center", "Center"],
  ["lower_third", "Lower third"],
  ["tiled", "Tiled across the frame"],
  ...CORNERS,
];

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
  const [o, setO] = React.useState<Settings>(loadSettings);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setO((p) => ({ ...p, [k]: v }));
  const [job, setJob] = React.useState<string | null>(null);
  const [state, setState] = React.useState<(JobState & { worker?: string | null }) | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // Poll the job until it is ready or failed.
  React.useEffect(() => {
    if (!job) return;
    let live = true;
    let timer = 0;
    const tick = async () => {
      try {
        const s = await api.get<JobState & { worker?: string | null }>(`/review-copies/${job}`);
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
    saveSettings(o);
    try {
      const res = await api.post<{ job_id: string; worker?: string }>(
        `/assets/${assetId}/versions/${versionId}/review-copy`,
        {
          ...o,
          include_internal: canSeeInternal && o.include_internal,
          watermark_name: o.watermark_name.trim() || null,
          watermark_company: o.watermark_company.trim() || null,
          watermark: o.watermark.trim() || null,
        },
      );
      setState({ status: "queued", worker: res.worker ?? null });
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
  const hasWatermark = !!(o.watermark_name.trim() || o.watermark_company.trim() || o.watermark.trim());
  const anything = o.timecode || o.name || o.show_version || o.notes || hasWatermark;
  const input =
    "h-8 w-full rounded-md border border-border bg-bg-primary px-2.5 text-[13px] text-text-primary outline-none placeholder:text-text-tertiary focus:border-border-focus disabled:opacity-60";
  const select =
    "h-7 rounded-md border border-border bg-bg-tertiary px-1.5 text-xs text-text-primary disabled:opacity-50";
  const check = (k: keyof Settings, label: string, disabled = false) => (
    <label className={`flex items-center gap-2 text-[13px] text-text-primary ${disabled ? "opacity-50" : ""}`}>
      <input
        type="checkbox"
        checked={o[k] as boolean}
        disabled={disabled || working}
        onChange={(e) => set(k, e.target.checked as never)}
        className="h-3.5 w-3.5 accent-[var(--accent)]"
      />
      {label}
    </label>
  );
  const corner = (k: "timecode_corner" | "title_corner", disabled: boolean) => (
    <select className={select} value={o[k]} disabled={disabled || working} onChange={(e) => set(k, e.target.value as Corner)}>
      {CORNERS.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[min(520px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary shadow-xl">
          <div className="border-b border-border px-5 py-4">
            <Dialog.Close className="absolute right-4 top-4 text-text-tertiary hover:text-text-primary" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
            <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <Film className="h-4 w-4" /> Review copy with burn-ins
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-xs text-text-tertiary">
              An MP4 of this version (up to 1080p) with what you pick burned into the picture. The layout is remembered;
              who it&apos;s for is asked each time.
            </Dialog.Description>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            {/* Watermark */}
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-text-tertiary">Watermark</h3>
              <div className="grid grid-cols-2 gap-2">
                <input className={input} disabled={working} maxLength={60} placeholder="For (name)" value={o.watermark_name} onChange={(e) => set("watermark_name", e.target.value)} />
                <input className={input} disabled={working} maxLength={60} placeholder="Company / vendor" value={o.watermark_company} onChange={(e) => set("watermark_company", e.target.value)} />
              </div>
              <input className={input} disabled={working} maxLength={60} placeholder="Other text, e.g. CONFIDENTIAL (optional)" value={o.watermark} onChange={(e) => set("watermark", e.target.value)} />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {check("watermark_date", "Add today's date", !hasWatermark)}
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  Where
                  <select className={select} value={o.watermark_position} disabled={!hasWatermark || working} onChange={(e) => set("watermark_position", e.target.value as WatermarkPosition)}>
                    {POSITIONS.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  Size
                  <select className={select} value={o.watermark_size} disabled={!hasWatermark || working} onChange={(e) => set("watermark_size", e.target.value as Settings["watermark_size"])}>
                    <option value="small">Small</option>
                    <option value="medium">Medium</option>
                    <option value="large">Large</option>
                  </select>
                </label>
              </div>
              <label className={`flex items-center gap-3 text-xs text-text-secondary ${hasWatermark ? "" : "opacity-50"}`}>
                Strength
                <input
                  type="range"
                  min={0.05}
                  max={0.8}
                  step={0.01}
                  value={o.watermark_opacity}
                  disabled={!hasWatermark || working}
                  onChange={(e) => set("watermark_opacity", Number(e.target.value))}
                  className="flex-1 accent-[var(--accent)]"
                />
                <span className="w-9 text-right tabular-nums">{Math.round(o.watermark_opacity * 100)}%</span>
              </label>
            </section>

            {/* Info */}
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-text-tertiary">On the picture</h3>
              <div className="flex items-center justify-between gap-3">
                {check("timecode", "Timecode (the master's own)")}
                {corner("timecode_corner", !o.timecode)}
              </div>
              <div className="flex items-start justify-between gap-3">
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {check("name", "File name")}
                  {check("show_version", "Version")}
                  {check("show_project", "Project")}
                  {check("show_date", "Date")}
                </div>
                {corner("title_corner", !(o.name || o.show_version || o.show_project || o.show_date))}
              </div>
            </section>

            {/* Notes */}
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-text-tertiary">Notes</h3>
              {check("notes", "Show notes along the bottom, each at its timecode")}
              <div className="ml-6 flex flex-wrap gap-x-4 gap-y-2">
                {check("note_authors", "Who wrote them", !o.notes)}
                {check("include_resolved", "Resolved ones too", !o.notes)}
                {canSeeInternal && check("include_internal", "Internal ones too", !o.notes)}
              </div>
            </section>

            {error && <p className="text-xs text-status-error">{error}</p>}
            {state?.status === "failed" && (
              <p className="text-xs text-status-error">{state.error || "The render failed."}</p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            {working && (
              <span className="mr-auto flex items-center gap-2 text-xs text-text-secondary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {state?.status === "queued"
                  ? `Waiting for the ${state.worker ?? "worker"}…`
                  : `Rendering on the ${state?.worker ?? "worker"}…`}
              </span>
            )}
            {state?.status === "ready" && state.url ? (
              <a
                href={state.url}
                download={state.filename}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent/90"
              >
                <Download className="h-3.5 w-3.5" /> Download
              </a>
            ) : (
              <button
                type="button"
                onClick={start}
                disabled={working || !anything}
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
