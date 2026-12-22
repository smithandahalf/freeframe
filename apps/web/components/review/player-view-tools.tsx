"use client";

/**
 * Viewing aids for the review player, as Frame.io's player settings: framing
 * guides (aspect masks and safe areas), zoom, and saving the frame on screen
 * as a still.
 */
import { displayedTime } from "@/lib/displayed-frame";
import * as React from "react";
import { Check, Download, Frame } from "lucide-react";
import { cn, formatTimecode } from "@/lib/utils";

export const GUIDES = [
  { id: "none", label: "None", ratio: 0 },
  { id: "2.39", label: "2.39 : 1", ratio: 2.39 },
  { id: "1.85", label: "1.85 : 1", ratio: 1.85 },
  { id: "1.66", label: "1.66 : 1", ratio: 1.66 },
  { id: "16:9", label: "16 : 9", ratio: 16 / 9 },
  { id: "4:5", label: "4 : 5", ratio: 4 / 5 },
  { id: "1:1", label: "1 : 1", ratio: 1 },
  { id: "9:16", label: "9 : 16", ratio: 9 / 16 },
] as const;
export type GuideId = (typeof GUIDES)[number]["id"];

export const ZOOMS = [1, 2, 4] as const;
export type Zoom = (typeof ZOOMS)[number];

/**
 * Masks and safe-area boxes, drawn inside the picture's own box (place it in
 * VideoFrameConstraint). Masks dim what falls outside the chosen ratio;
 * safe areas are the broadcast 93% (action) and 90% (title) boxes.
 */
export function GuidesOverlay({
  guide,
  safe,
  pictureAspect,
}: {
  guide: GuideId;
  safe: boolean;
  pictureAspect: number;
}) {
  const ratio = GUIDES.find((g) => g.id === guide)?.ratio ?? 0;
  let bars: React.ReactNode = null;
  if (ratio > 0 && pictureAspect > 0 && Math.abs(ratio - pictureAspect) > 0.01) {
    if (ratio > pictureAspect) {
      // Wider than the picture: bars top and bottom.
      const h = ((1 - pictureAspect / ratio) / 2) * 100;
      bars = (
        <>
          <div className="absolute inset-x-0 top-0 bg-black/70 border-b border-white/40" style={{ height: `${h}%` }} />
          <div className="absolute inset-x-0 bottom-0 bg-black/70 border-t border-white/40" style={{ height: `${h}%` }} />
        </>
      );
    } else {
      // Narrower: bars left and right.
      const w = ((1 - ratio / pictureAspect) / 2) * 100;
      bars = (
        <>
          <div className="absolute inset-y-0 left-0 bg-black/70 border-r border-white/40" style={{ width: `${w}%` }} />
          <div className="absolute inset-y-0 right-0 bg-black/70 border-l border-white/40" style={{ width: `${w}%` }} />
        </>
      );
    }
  }
  if (!bars && !safe) return null;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden data-testid="player-guides">
      {bars}
      {safe && (
        <>
          <div className="absolute border border-dashed border-white/50" style={{ inset: "3.5%" }} />
          <div className="absolute border border-dashed border-white/30" style={{ inset: "5%" }} />
        </>
      )}
    </div>
  );
}

/** Save the frame on screen as a full-resolution PNG. */
export async function downloadStill(video: HTMLVideoElement, name: string, fps = 24): Promise<boolean> {
  if (!video.videoWidth) return false;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return false;
  // Named after the frame in the picture saved (lib/displayed-frame).
  const tc = formatTimecode(displayedTime(video, fps), fps).replace(/[:;]/g, "-");
  const safeName = (name || "frame").replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || "frame";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safeName}_${tc}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** The desktop transport's "View" menu: guides, safe areas, zoom, still. */
export function ViewMenu({
  guide,
  onGuide,
  safe,
  onSafe,
  zoom,
  onZoom,
  onStill,
}: {
  guide: GuideId;
  onGuide: (g: GuideId) => void;
  safe: boolean;
  onSafe: (v: boolean) => void;
  zoom: Zoom;
  onZoom: (z: Zoom) => void;
  onStill: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  const active = guide !== "none" || safe || zoom !== 1;
  const row = "flex h-8 w-full items-center justify-between px-3 text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary";
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="View options"
        aria-expanded={open}
        title="Guides, zoom and still"
        className={cn(
          "flex h-7 w-7 items-center justify-center rounded hover:bg-bg-hover transition-colors",
          active ? "text-accent" : "text-text-tertiary hover:text-text-primary",
        )}
      >
        <Frame className="h-4 w-4" />
      </button>
      {open && (
        <div className="absolute bottom-full right-0 z-50 mb-2 w-48 rounded-xl border border-border bg-bg-elevated py-1.5 shadow-2xl">
          <p className="px-3 pb-1 pt-0.5 text-[10px] uppercase tracking-wide text-text-tertiary">Guides</p>
          {GUIDES.map((g) => (
            <button key={g.id} type="button" className={row} onClick={() => onGuide(g.id)}>
              {g.label}
              {guide === g.id && <Check className="h-3.5 w-3.5 text-accent" />}
            </button>
          ))}
          <button type="button" className={row} onClick={() => onSafe(!safe)}>
            Safe areas
            {safe && <Check className="h-3.5 w-3.5 text-accent" />}
          </button>
          <div className="my-1 border-t border-border" />
          <p className="px-3 pb-1 pt-0.5 text-[10px] uppercase tracking-wide text-text-tertiary">Zoom</p>
          <div className="flex gap-1 px-3 pb-1">
            {ZOOMS.map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => onZoom(z)}
                className={cn(
                  "h-7 flex-1 rounded text-xs",
                  zoom === z ? "bg-accent text-white" : "bg-bg-tertiary text-text-secondary hover:text-text-primary",
                )}
              >
                {z === 1 ? "Fit" : `${z * 100}%`}
              </button>
            ))}
          </div>
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            className={row}
            onClick={() => {
              onStill();
              setOpen(false);
            }}
          >
            Download still
            <Download className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
