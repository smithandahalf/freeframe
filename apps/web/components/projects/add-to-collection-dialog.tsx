"use client";

/**
 * Add files to a hand-picked collection (fork): pick one of the project's
 * hand-picked collections, or name a new one. Opened from an asset's menu or
 * a selection's.
 */
import * as React from "react";
import useSWR from "swr";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, FolderHeart, Loader2, Plus, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Collection } from "@/types";

export function AddToCollectionDialog({
  projectId,
  assetIds,
  onOpenChange,
}: {
  projectId: string;
  /** Null: closed. */
  assetIds: string[] | null;
  onOpenChange: (open: boolean) => void;
}) {
  const open = !!assetIds && assetIds.length > 0;
  const { data, mutate } = useSWR<Collection[]>(
    open ? `/projects/${projectId}/collections` : null,
    (k: string) => api.get<Collection[]>(k),
  );
  const manual = (data ?? []).filter((c) => c.is_manual);
  const [newName, setNewName] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const close = () => {
    setNewName("");
    setDone(null);
    setError(null);
    onOpenChange(false);
  };

  async function addTo(collectionId: string, name: string) {
    if (!assetIds) return;
    setBusy(collectionId);
    setError(null);
    try {
      await api.post(`/projects/${projectId}/collections/${collectionId}/items`, { asset_ids: assetIds });
      await mutate();
      setDone(name);
      window.setTimeout(close, 900);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not add to the collection");
    } finally {
      setBusy(null);
    }
  }

  async function createAndAdd(e: React.FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setBusy("new");
    setError(null);
    try {
      const made = await api.post<Collection>(`/projects/${projectId}/collections`, { name, is_manual: true });
      await addTo(made.id, made.name);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not create the collection");
      setBusy(null);
    }
  }

  const count = assetIds?.length ?? 0;

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-bg-secondary p-5 shadow-xl">
          <Dialog.Close className="absolute right-4 top-4 text-text-tertiary hover:text-text-primary" aria-label="Close">
            <X className="h-4 w-4" />
          </Dialog.Close>
          <Dialog.Title className="text-sm font-semibold text-text-primary">Add to collection</Dialog.Title>
          <Dialog.Description className="mt-0.5 text-xs text-text-tertiary">
            {count} {count === 1 ? "file" : "files"}. They stay in their folders.
          </Dialog.Description>

          <ul className="mt-4 max-h-64 space-y-1 overflow-y-auto">
            {!data && <Loader2 className="h-4 w-4 animate-spin text-text-tertiary" />}
            {data && manual.length === 0 && (
              <li className="px-1 text-xs text-text-tertiary">No hand-picked collections yet. Name one below.</li>
            )}
            {manual.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  disabled={!!busy || !!done}
                  onClick={() => addTo(c.id, c.name)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] transition-colors",
                    done === c.name ? "bg-accent/15 text-text-primary" : "text-text-secondary hover:bg-bg-tertiary hover:text-text-primary",
                  )}
                >
                  <FolderHeart className="h-4 w-4 shrink-0 text-text-tertiary" />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <span className="text-[11px] tabular-nums text-text-tertiary">{c.asset_count ?? 0}</span>
                  {busy === c.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {done === c.name && <Check className="h-3.5 w-3.5 text-accent" />}
                </button>
              </li>
            ))}
          </ul>

          <form onSubmit={createAndAdd} className="mt-3 flex items-center gap-2 border-t border-border pt-3">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New collection, e.g. Selects for Friday"
              maxLength={255}
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-primary px-2.5 text-[13px] text-text-primary outline-none placeholder:text-text-tertiary focus:border-border-focus"
            />
            <button
              type="submit"
              disabled={!newName.trim() || !!busy || !!done}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent/90 disabled:opacity-50"
            >
              {busy === "new" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Create
            </button>
          </form>
          {error && <p className="mt-2 text-xs text-status-error">{error}</p>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
