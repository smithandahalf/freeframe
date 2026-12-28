"use client";

import * as React from "react";
import useSWR, { mutate } from "swr";
import { ChevronDown } from "lucide-react";
import { api } from "@/lib/api";
import { SavedMark, useSavedFlash } from "@/components/settings/saved-flash";

/**
 * Settings → Instance → Live Room (fork): what makes the lighter copies of the
 * program (Data saver, Cellular), and what is making them now. The running
 * encoder is the one that published the copy, not the one that was asked for.
 */
type Mode = "automatic" | "hardware" | "software";
type Encoder = "full" | "encode" | "software";
type How = { encoder: Encoder | null; why: "ok" | "chosen" | "no-device" | "no-encoder" | "failed" | null };
export type LiveEncoder = {
  enabled: boolean;
  mode: Mode;
  /** False: MediaMTX didn't answer, so `running` may be out of date. */
  checked: boolean;
  running: (How & { copy: "lite" | "cell" })[];
  last: (How & { at: number }) | null;
};

const KEY = "/instance/live-encoder";
const MODES: Record<Mode, string> = { automatic: "Automatic", hardware: "Hardware", software: "Software" };
const COPIES = { lite: "Data saver", cell: "Cellular" } as const;
const ENCODERS: Record<Encoder, string> = {
  full: "Intel hardware",
  encode: "Intel hardware (decoded in software)",
  software: "software",
};

/** "software (no Intel graphics found)": what's encoding, and why not hardware. */
export function encoderText({ encoder, why }: How): string {
  if (!encoder) return "unknown";
  if (encoder !== "software") return ENCODERS[encoder];
  if (why === "no-device" || why === "no-encoder") return "software (no Intel hardware encoder found)";
  if (why === "failed") return "software (hardware didn't start)";
  return ENCODERS.software;
}

export function LiveEncoderSection() {
  const { data } = useSWR<LiveEncoder>(KEY, () => api.get<LiveEncoder>(KEY), { refreshInterval: 10_000 });
  const [pending, setPending] = React.useState<Mode | null>(null);
  const [error, setError] = React.useState("");
  const [saved, flashSaved] = useSavedFlash();
  if (!data?.enabled) return null;

  const change = async (mode: Mode) => {
    if (mode === data.mode) return;
    setPending(mode);
    setError("");
    try {
      const updated = await api.put<LiveEncoder>(KEY, { mode });
      mutate(KEY, updated, { revalidate: false });
      flashSaved();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setPending(null);
    }
  };

  const status = !data.checked
    ? "Couldn't check what's running just now."
    : data.running.length
      ? `Running now: ${data.running.map((r) => `${COPIES[r.copy]}, ${encoderText(r)}`).join("; ")}.`
      : data.last
        ? `Nothing running. Last used: ${encoderText(data.last)}.`
        : "Nothing running yet. This shows which encoder is used once someone picks Data saver or Cellular.";

  return (
    <section className="space-y-4">
      <h3 className="text-sm font-semibold text-text-primary">Live Room</h3>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor="live-encoder" className="text-sm font-medium text-text-secondary">
            Encoding for Data saver and Cellular
          </label>
          {saved && <SavedMark />}
        </div>
        <div className="relative">
          <select
            id="live-encoder"
            value={pending ?? data.mode}
            onChange={(e) => change(e.target.value as Mode)}
            disabled={pending !== null}
            className="w-full appearance-none cursor-pointer rounded-md border border-border bg-bg-secondary py-1.5 pl-3 pr-8 text-sm text-text-primary transition-colors hover:border-border-focus focus:outline-none focus:border-border-focus focus:ring-1 focus:ring-border-focus disabled:cursor-not-allowed disabled:opacity-50"
          >
            {(Object.keys(MODES) as Mode[]).map((m) => (
              <option key={m} value={m}>
                {MODES[m]}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
        </div>
        <p className="text-xs text-text-secondary" role="status">
          {status}
        </p>
        {error ? (
          <p className="text-xs text-status-error">{error}</p>
        ) : (
          <p className="text-xs text-text-tertiary">
            Automatic uses this server&apos;s Intel graphics when they work, and software when they
            don&apos;t. Hardware tries them every time. Either way software takes over if hardware
            can&apos;t start. HD is never re-encoded. A change applies the next time a copy starts.
          </p>
        )}
      </div>
    </section>
  );
}
