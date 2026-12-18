"use client";

/**
 * Notes back from the edit (fork): drop the markers exported from Media
 * Composer or Resolve, and the notes the editor turned green (or started
 * with "done") are ticked off here. Shows what it found before changing
 * anything. Server side: POST /assets/{id}/comments/import-markers.
 */
import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, FileUp, Loader2, X } from "lucide-react";
import { api } from "@/lib/api";
import { useDisplayTime } from "@/lib/use-display-time";
import { cn } from "@/lib/utils";

interface ImportResult {
  markers: number;
  done_markers: number;
  applied: boolean;
  matched: { comment_id: string; body: string; timecode_start: number | null }[];
  /** The editor's own markers, not notes here yet (fork). */
  new?: { timecode_start: number; body: string }[];
  added?: number;
}

export function ImportDoneMarkers({
  open,
  onOpenChange,
  assetId,
  versionId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetId: string | undefined;
  versionId: string | undefined;
}) {
  const fmt = useDisplayTime();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [content, setContent] = React.useState<string | null>(null);
  const [fileName, setFileName] = React.useState("");
  const [result, setResult] = React.useState<ImportResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [dragging, setDragging] = React.useState(false);
  // Bring the editor's own markers in as comments too (fork).
  const [addNew, setAddNew] = React.useState(true);

  const close = (next: boolean) => {
    if (busy) return;
    if (!next) {
      setContent(null);
      setResult(null);
      setError(null);
      setFileName("");
    }
    onOpenChange(next);
  };

  async function run(text: string, apply: boolean) {
    if (!assetId || !versionId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<ImportResult>(`/assets/${assetId}/comments/import-markers`, {
        version_id: versionId,
        content: text,
        apply,
        add_new: apply && addNew,
      });
      setResult(res);
    } catch (err) {
      setError((err instanceof Error && err.message) || "Couldn't read that file");
      setResult(null);
    } finally {
      setBusy(false);
    }
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    if (file.size > 2_000_000) {
      setError("That file is too large to be a marker list.");
      return;
    }
    const text = await file.text();
    setFileName(file.name);
    setContent(text);
    await run(text, false);
  }

  const found = result?.matched ?? [];
  const fresh = result?.new ?? [];
  const toAdd = addNew ? fresh.length : 0;

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary shadow-xl">
          <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div>
              <Dialog.Title className="text-sm font-semibold text-text-primary">Notes back from the edit</Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-relaxed text-text-tertiary">
                Turn finished markers green (or start their text with &ldquo;done&rdquo;), export them, and drop the
                file here. Markers the editor added come in as new comments. Media Composer: Markers window,
                Export Markers. Resolve: Timeline, Export, Timeline Markers to EDL.
              </Dialog.Description>
            </div>
            <Dialog.Close className="rounded-md p-1 text-text-tertiary hover:bg-bg-tertiary" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {!result?.applied && (
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  void pick(e.dataTransfer.files?.[0]);
                }}
                className={cn(
                  "flex w-full flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-[13px] transition-colors",
                  dragging ? "border-accent bg-accent/5 text-text-primary" : "border-border text-text-secondary hover:border-border-focus",
                )}
              >
                {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <FileUp className="h-5 w-5" />}
                {fileName || "Choose or drop a marker file (.txt or .edl)"}
              </button>
            )}
            <input
              ref={inputRef}
              type="file"
              accept=".txt,.edl,text/plain"
              className="hidden"
              onChange={(e) => {
                void pick(e.target.files?.[0]);
                e.target.value = "";
              }}
            />

            {error && <p role="alert" className="mt-3 text-xs text-status-error">{error}</p>}

            {result && (
              <div className="mt-4">
                {result.applied ? (
                  <p className="flex items-center gap-2 text-sm text-text-primary">
                    <CheckCircle2 className="h-4 w-4 text-status-success" />
                    {found.length} {found.length === 1 ? "note" : "notes"} marked done
                    {result.added ? `, ${result.added} new ${result.added === 1 ? "comment" : "comments"} from the edit` : ""}.
                  </p>
                ) : (
                  <p className="text-[13px] text-text-secondary">
                    {result.markers} markers, {result.done_markers} done.{" "}
                    {found.length
                      ? `${found.length} open ${found.length === 1 ? "note matches" : "notes match"}:`
                      : "None of them match an open note on this version."}
                  </p>
                )}
                {!result.applied && fresh.length > 0 && (
                  <div className="mt-3 rounded-md border border-border p-2.5">
                    <label className="flex cursor-pointer items-start gap-2 text-[13px] text-text-primary">
                      <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={addNew} onChange={(e) => setAddNew(e.target.checked)} />
                      <span>
                        Add {fresh.length} {fresh.length === 1 ? "marker" : "markers"} from the edit as new comments
                        <span className="block text-[11px] text-text-tertiary">Markers the editor added that aren&apos;t notes here yet, at their timecode.</span>
                      </span>
                    </label>
                    <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                      {fresh.map((m, i) => (
                        <li key={i} className="flex gap-3 rounded bg-bg-tertiary px-2.5 py-1 text-[12px]">
                          <span className="shrink-0 font-mono tabular-nums text-text-tertiary">{fmt(m.timecode_start)}</span>
                          <span className="min-w-0 text-text-secondary">{m.body}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {found.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {found.map((m) => (
                      <li key={m.comment_id} className="flex gap-3 rounded-md bg-bg-tertiary px-3 py-1.5 text-[12px]">
                        <span className="shrink-0 font-mono tabular-nums text-text-tertiary">
                          {m.timecode_start != null ? fmt(m.timecode_start) : "General"}
                        </span>
                        <span className="min-w-0 text-text-secondary">{m.body}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
            <button
              type="button"
              onClick={() => close(false)}
              className="h-8 rounded-md px-3 text-[13px] text-text-secondary hover:bg-bg-tertiary"
            >
              {result?.applied ? "Close" : "Cancel"}
            </button>
            {!result?.applied && (
              <button
                type="button"
                disabled={busy || !content || (found.length === 0 && toAdd === 0)}
                onClick={() => content && run(content, true)}
                className="h-8 rounded-md bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent/90 disabled:opacity-50"
              >
                {found.length && toAdd ? `Mark ${found.length} done, add ${toAdd}` : toAdd ? `Add ${toAdd} comments` : `Mark ${found.length || ""} done`}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
