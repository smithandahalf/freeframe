"use client";

/**
 * Feeds (fork): a project member sets what each person in the Live Room gets
 * of the program: a fixed quality (HD, Data saver, Cellular) or their own
 * choice, and whether it goes through Cloudflare's relay. Changes reach that
 * person within a few seconds, with no rejoin, and can be switched back and
 * forth as often as needed.
 */
import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import * as RadixSwitch from "@radix-ui/react-switch";
import { SlidersHorizontal } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { FeedQuality, LivePerson } from "@/lib/live";

const QUALITY: [FeedQuality | "", string][] = [
  ["", "Their choice"],
  ["hd", "HD"],
  ["lite", "Data saver"],
  ["cell", "Cellular"],
];

export function FeedControl({
  projectId,
  people,
  selfId,
  onChanged,
}: {
  projectId: string;
  people: LivePerson[];
  selfId?: string;
  /** Refresh the room's poll so the change shows at once. */
  onChanged?: () => void;
}) {
  const [busy, setBusy] = React.useState<string | null>(null);
  // Shown at once, before the next poll brings it back from the server.
  const [pending, setPending] = React.useState<Record<string, LivePerson["set"]>>({});

  async function setFeed(p: LivePerson, patch: { quality?: FeedQuality | null; relay?: boolean }) {
    const cur = pending[p.id] ?? p.set ?? {};
    const next = { quality: cur?.quality ?? null, relay: !!cur?.relay, ...patch };
    setPending((m) => ({ ...m, [p.id]: next }));
    setBusy(p.id);
    try {
      await api.post(`/projects/${projectId}/live/people/${encodeURIComponent(p.id)}/feed`, next);
      onChanged?.();
    } catch {
      setPending((m) => {
        const copy = { ...m };
        delete copy[p.id];
        return copy;
      });
    } finally {
      setBusy(null);
    }
  }

  const others = people.filter((p) => p.id !== selfId);

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          title="Choose what each person gets of the program feed"
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Feeds
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 w-[22rem] rounded-xl border border-white/10 bg-[#1a1a1f] p-4 shadow-2xl"
        >
          <p className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">Program feed per person</p>
          <p className="mt-1 text-xs text-text-tertiary">
            Takes effect in a few seconds. &ldquo;Via Cloudflare&rdquo; helps someone who keeps freezing or can&apos;t connect.
          </p>
          {others.length === 0 ? (
            <p className="mt-4 text-sm text-text-tertiary">Nobody else is in the room yet.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {others.map((p) => {
                const set = pending[p.id] ?? p.set ?? null;
                return (
                  <li key={p.id} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-text-primary" title={p.name}>
                      {p.name}
                      {p.watch === "off" && <span className="ml-1 text-xs text-text-tertiary">(feed off)</span>}
                    </span>
                    <select
                      aria-label={`Quality for ${p.name}`}
                      value={set?.quality ?? ""}
                      disabled={busy === p.id}
                      onChange={(e) => setFeed(p, { quality: (e.target.value || null) as FeedQuality | null })}
                      className="h-7 rounded-md border border-white/10 bg-white/5 px-1.5 text-xs text-text-primary"
                    >
                      {QUALITY.map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <label className="flex items-center gap-1.5 text-[11px] text-text-tertiary" title="Send everything they see and send (program, cameras) through Cloudflare's relay">
                      <RadixSwitch.Root
                        checked={!!set?.relay}
                        disabled={busy === p.id}
                        onCheckedChange={(v) => setFeed(p, { relay: v })}
                        aria-label={`Via Cloudflare for ${p.name}`}
                        className={cn(
                          "relative h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent",
                          set?.relay ? "bg-accent" : "bg-white/15",
                        )}
                      >
                        <RadixSwitch.Thumb
                          className={cn(
                            "block h-4 w-4 rounded-full bg-white transition-transform",
                            set?.relay ? "translate-x-[18px]" : "translate-x-[2px]",
                          )}
                        />
                      </RadixSwitch.Root>
                      CF
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
