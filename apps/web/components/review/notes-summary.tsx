"use client";

import { withBasePath } from "@/lib/base-path";

/**
 * The editor's notes summary for one version (fork): every note as a checklist
 * in timecode order or by person, ticked off as it is done, with a plain-text
 * copy to paste anywhere and the notes left open on the version before, so
 * nothing from the last round slips through. Opened from the comment panel.
 */
import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, ClipboardCopy, Printer, Send, X } from "lucide-react";
import { api } from "@/lib/api";
import { cn, copyToClipboard } from "@/lib/utils";
import { useDisplayTime } from "@/lib/use-display-time";
import {
  counts,
  groupByPerson,
  notesAsText,
  toSummaryNotes,
  type SummaryNote,
} from "@/lib/notes-summary";
import type { AssetVersion, Comment } from "@/types";

interface NotesSummaryProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  comments: Comment[];
  assetId: string | undefined;
  assetName: string | undefined;
  versionId: string | undefined;
  versionNumber: number | undefined;
  /** Signed-in viewers: also look at the version before, and offer the report. */
  canLookBack: boolean;
  onResolve: (commentId: string) => Promise<void>;
  onSeek: (time: number) => void;
  /** Editors: mark notes as handed to the editor (or not). */
  canMarkSent?: boolean;
}

export function NotesSummary({
  open,
  onOpenChange,
  comments,
  assetId,
  assetName,
  versionId,
  versionNumber,
  canLookBack,
  onResolve,
  onSeek,
  canMarkSent = false,
}: NotesSummaryProps) {
  const fmt = useDisplayTime();
  const [show, setShow] = React.useState<"open" | "unsent" | "all">("open");
  // Sent marks made here, shown at once (the panel's list catches up).
  const [sentNow, setSentNow] = React.useState<Record<string, string | null>>({});
  const [marking, setMarking] = React.useState(false);
  const [byPerson, setByPerson] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState<{ key: string; number: number; notes: SummaryNote[] } | null>(null);
  const lookKey = `${assetId}:${versionNumber}`;
  const previous = open && canLookBack && loaded?.key === lookKey ? loaded : null;

  const notes = React.useMemo(
    () => toSummaryNotes(comments).map((n) => (n.id in sentNow ? { ...n, sentAt: sentNow[n.id] } : n)),
    [comments, sentNow],
  );
  const tally = counts(notes);
  const shown =
    show === "open"
      ? notes.filter((n) => !n.resolved)
      : show === "unsent"
        ? notes.filter((n) => !n.resolved && !n.sentAt)
        : notes;
  const toSend = shown.filter((n) => !n.resolved && !n.sentAt);

  async function markSent(ids: string[], sent = true) {
    if (!assetId || !versionId || ids.length === 0) return;
    setMarking(true);
    try {
      const res = await api.post<{ sent_at: string | null }>(`/assets/${assetId}/comments/mark-sent`, {
        version_id: versionId,
        comment_ids: ids,
        sent,
      });
      setSentNow((m) => ({ ...m, ...Object.fromEntries(ids.map((id) => [id, res.sent_at])) }));
    } catch {
      /* left as it was */
    } finally {
      setMarking(false);
    }
  }
  const title = `${assetName ?? "Notes"}${versionNumber ? ` v${versionNumber}` : ""}`;

  // The previous version's open notes: what the editor was asked to fix last
  // round and nobody has ticked off.
  React.useEffect(() => {
    if (!open || !canLookBack || !assetId || !versionNumber || versionNumber < 2) return;
    let live = true;
    (async () => {
      try {
        const versions = await api.get<AssetVersion[]>(`/assets/${assetId}/versions`);
        const prev = versions
          .filter((v) => v.version_number < versionNumber)
          .sort((a, b) => b.version_number - a.version_number)[0];
        if (!prev) return;
        const cs = await api.get<Comment[]>(`/assets/${assetId}/comments?version_id=${prev.id}`);
        if (live) {
          setLoaded({
            key: `${assetId}:${versionNumber}`,
            number: prev.version_number,
            notes: toSummaryNotes(cs).filter((n) => !n.resolved),
          });
        }
      } catch {
        /* the look-back is a bonus */
      }
    })();
    return () => {
      live = false;
    };
  }, [open, canLookBack, assetId, versionNumber]);

  async function copy() {
    const ok = await copyToClipboard(
      notesAsText({ title: `${title} notes (${tally.open} open)`, notes: shown, fmt, byPerson }),
    );
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  }

  async function toggle(n: SummaryNote) {
    setBusy(n.id);
    try {
      await onResolve(n.id);
    } finally {
      setBusy(null);
    }
  }

  const row = (n: SummaryNote, withWho: boolean) => (
    <li key={n.id} className="group flex items-start gap-3 px-3 py-2 rounded-md hover:bg-bg-tertiary">
      <button
        type="button"
        aria-label={n.resolved ? "Mark as not done" : "Mark as done"}
        disabled={busy === n.id}
        onClick={() => toggle(n)}
        className={cn(
          "mt-0.5 h-4 w-4 shrink-0 rounded border flex items-center justify-center transition-colors",
          n.resolved ? "bg-accent border-accent text-white" : "border-border-focus hover:border-accent",
          busy === n.id && "opacity-50",
        )}
      >
        {n.resolved && <Check className="h-3 w-3" strokeWidth={3} />}
      </button>
      {n.time != null ? (
        <button
          type="button"
          onClick={() => {
            onSeek(n.time as number);
            onOpenChange(false);
          }}
          className="shrink-0 font-mono text-[12px] text-accent hover:underline tabular-nums pt-px"
          title="Go to this frame"
        >
          {fmt(n.time)}
        </button>
      ) : (
        <span className="shrink-0 text-[12px] text-text-tertiary pt-px">General</span>
      )}
      <div className={cn("min-w-0 flex-1 text-[13px] leading-snug", n.resolved && "text-text-tertiary line-through")}>
        {withWho && <span className="font-medium text-text-primary mr-1.5">{n.who}</span>}
        <span className="whitespace-pre-wrap break-words">{n.body}</span>
        {n.sentAt && !n.resolved && (
          <button
            type="button"
            disabled={!canMarkSent || marking}
            onClick={() => markSent([n.id], false)}
            title={`Sent to the edit ${new Date(n.sentAt).toLocaleString()}${canMarkSent ? ". Click to unmark." : ""}`}
            className="ml-2 inline-flex items-center rounded-full bg-accent/15 px-1.5 py-px text-[10px] font-medium text-accent no-underline align-middle"
          >
            Sent
          </button>
        )}
        {(n.replies > 0 || n.internal) && (
          <span className="ml-2 text-[11px] text-text-tertiary no-underline">
            {n.replies > 0 && `${n.replies} ${n.replies === 1 ? "reply" : "replies"}`}
            {n.replies > 0 && n.internal && " · "}
            {n.internal && "internal"}
          </span>
        )}
      </div>
    </li>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[min(720px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary shadow-xl">
          <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="truncate text-sm font-semibold text-text-primary">
                Notes for {title}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-text-tertiary">
                {tally.open} open · {tally.done} done · {tally.people}{" "}
                {tally.people === 1 ? "person" : "people"}
              </Dialog.Description>
            </div>
            <Dialog.Close className="rounded-md p-1 text-text-tertiary hover:bg-bg-tertiary hover:text-text-secondary" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="flex flex-wrap items-center gap-2 px-5 pt-3 text-[12px]">
            <Segmented
              value={show}
              onChange={(v) => setShow(v as typeof show)}
              options={[
                ["open", `Open (${tally.open})`],
                ["unsent", `Not sent yet (${tally.unsent})`],
                ["all", `All (${notes.length})`],
              ]}
            />
            <Segmented
              value={byPerson ? "person" : "time"}
              onChange={(v) => setByPerson(v === "person")}
              options={[
                ["time", "By timecode"],
                ["person", "By person"],
              ]}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {shown.length === 0 ? (
              <p className="px-3 py-8 text-center text-sm text-text-tertiary">
                {notes.length === 0 ? "No notes on this version yet." : "Everything is done."}
              </p>
            ) : byPerson ? (
              groupByPerson(shown).map(([who, list]) => (
                <section key={who} className="mb-2">
                  <h3 className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                    {who} · {list.length}
                  </h3>
                  <ul>{list.map((n) => row(n, false))}</ul>
                </section>
              ))
            ) : (
              <ul>{shown.map((n) => row(n, true))}</ul>
            )}

            {previous && previous.notes.length > 0 && (
              <details className="mx-3 mt-3 rounded-md border border-border">
                <summary className="cursor-pointer select-none px-3 py-2 text-[12px] text-text-secondary">
                  Still open on v{previous.number} ({previous.notes.length})
                </summary>
                <ul className="pb-2">
                  {previous.notes.map((n) => (
                    <li key={n.id} className="flex gap-3 px-3 py-1.5 text-[12px] text-text-tertiary">
                      <span className="shrink-0 font-mono tabular-nums">
                        {n.time != null ? fmt(n.time) : "General"}
                      </span>
                      <span className="min-w-0">
                        <span className="text-text-secondary">{n.who}</span> {n.body}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            {canMarkSent && toSend.length > 0 && (
              <button
                type="button"
                disabled={marking}
                onClick={() => markSent(toSend.map((n) => n.id))}
                title="Mark these as handed to the editor, so the next round shows only what is new"
                className="mr-auto inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] text-text-secondary hover:bg-bg-tertiary disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                Mark {toSend.length} as sent to edit
              </button>
            )}
            {canLookBack && assetId && versionId && (
              <a
                href={withBasePath(`/report/${assetId}?version=${versionId}`)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] text-text-secondary hover:bg-bg-tertiary"
              >
                <Printer className="h-3.5 w-3.5" />
                Report with frames
              </a>
            )}
            <button
              type="button"
              onClick={copy}
              disabled={shown.length === 0}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent/90 disabled:opacity-50"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy as text"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Segmented({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <div className="inline-flex rounded-md bg-bg-tertiary p-0.5">
      {options.map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(id)}
          className={cn(
            "rounded px-2.5 py-1 transition-colors",
            value === id ? "bg-bg-secondary text-text-primary shadow-sm" : "text-text-tertiary hover:text-text-secondary",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
