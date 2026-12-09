"use client";

/**
 * Saved views (fork): smart collections built from conditions on an asset's
 * status, type, name, rating and the project's custom fields. Pick a view to
 * see the assets it matches right now; editors create, edit and delete views.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import useSWR from "swr";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronRight, Filter, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/empty-state";
import {
  OP_LABELS,
  opsFor,
  toViewRules,
  type RuleCondition,
  type RuleOp,
  type ViewRules,
} from "@/lib/metadata-fields";
import type { AssetResponse, Collection, MetadataField, MetadataFieldType, Project, ProjectRole } from "@/types";

const STATUSES = ["draft", "in_review", "approved", "rejected", "archived"];
const TYPES = ["video", "audio", "image", "image_carousel", "document"];
const BUILTINS: { id: string; label: string }[] = [
  { id: "status", label: "Status" },
  { id: "asset_type", label: "Type" },
  { id: "name", label: "Name" },
  { id: "rating", label: "Rating" },
];
const pretty = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

type Kind = MetadataFieldType | "status" | "asset_type" | "name" | "rating";

function kindOf(fieldKey: string, fields: MetadataField[]): { kind: Kind; options: string[] } {
  if (fieldKey === "status") return { kind: "status", options: STATUSES };
  if (fieldKey === "asset_type") return { kind: "asset_type", options: TYPES };
  if (fieldKey === "name" || fieldKey === "rating") return { kind: fieldKey, options: [] };
  const f = fields.find((x) => `field:${x.id}` === fieldKey);
  return { kind: (f?.field_type ?? "text") as Kind, options: ((f?.options ?? []) as string[]) };
}

function describe(rules: ViewRules, fields: MetadataField[]): string {
  if (rules.conditions.length === 0) return "Every asset in the project";
  const parts = rules.conditions.map((c) => {
    const label =
      BUILTINS.find((b) => b.id === c.field)?.label ??
      fields.find((f) => `field:${f.id}` === c.field)?.name ??
      "Deleted field";
    const v = c.op === "is_set" || c.op === "is_empty" ? "" : ` ${Array.isArray(c.value) ? c.value.join(", ") : String(c.value ?? "")}`;
    return `${label} ${OP_LABELS[c.op]}${v}`;
  });
  return parts.join(rules.match === "any" ? " or " : " and ");
}

function ConditionRow({
  cond, fields, onChange, onRemove,
}: {
  cond: RuleCondition;
  fields: MetadataField[];
  onChange: (c: RuleCondition) => void;
  onRemove: () => void;
}) {
  const { kind, options } = kindOf(cond.field, fields);
  const ops = opsFor(kind);
  const needsValue = cond.op !== "is_set" && cond.op !== "is_empty";
  const cls = "h-8 rounded-md border border-border bg-bg-secondary px-2 text-sm text-text-primary focus:outline-none focus:border-border-focus";

  let valueInput: React.ReactNode = null;
  if (needsValue) {
    if (kind === "boolean") {
      valueInput = (
        <select className={cn(cls, "flex-1")} value={String(cond.value ?? true)} onChange={(e) => onChange({ ...cond, value: e.target.value === "true" })}>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      );
    } else if (options.length > 0) {
      valueInput = (
        <select className={cn(cls, "flex-1 min-w-0")} value={String(cond.value ?? "")} onChange={(e) => onChange({ ...cond, value: e.target.value })}>
          <option value="" disabled>Choose…</option>
          {options.map((o) => <option key={o} value={o}>{pretty(o)}</option>)}
        </select>
      );
    } else {
      const type = kind === "number" || kind === "rating" ? "number" : kind === "date" ? "date" : "text";
      valueInput = (
        <input
          type={type}
          className={cn(cls, "flex-1 min-w-0")}
          value={String(cond.value ?? "")}
          onChange={(e) => onChange({ ...cond, value: type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value })}
          placeholder="value"
        />
      );
    }
  }

  return (
    <div className="flex items-center gap-2">
      <select
        className={cn(cls, "w-36 shrink-0")}
        value={cond.field}
        onChange={(e) => {
          const next = kindOf(e.target.value, fields);
          onChange({ field: e.target.value, op: opsFor(next.kind)[0], value: undefined });
        }}
      >
        {BUILTINS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        {fields.length > 0 && (
          <optgroup label="Custom fields">
            {fields.map((f) => <option key={f.id} value={`field:${f.id}`}>{f.name}</option>)}
          </optgroup>
        )}
      </select>
      <select className={cn(cls, "w-32 shrink-0")} value={cond.op} onChange={(e) => onChange({ ...cond, op: e.target.value as RuleOp })}>
        {ops.map((o) => <option key={o} value={o}>{OP_LABELS[o]}</option>)}
      </select>
      {valueInput ?? <span className="flex-1" />}
      <button type="button" onClick={onRemove} aria-label="Remove condition" className="text-text-tertiary hover:text-text-primary">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function ViewEditor({
  projectId, fields, view, open, onOpenChange, onSaved,
}: {
  projectId: string;
  fields: MetadataField[];
  view: Collection | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSaved: (c: Collection) => void;
}) {
  const initial = toViewRules(view?.filter_rules);
  const [name, setName] = React.useState(view?.name ?? "");
  const [match, setMatch] = React.useState<"all" | "any">(initial.match);
  const [conditions, setConditions] = React.useState<RuleCondition[]>(initial.conditions);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError("Give the view a name."); return; }
    setSaving(true);
    setError(null);
    const body = { name: name.trim(), filter_rules: { match, conditions } };
    try {
      const saved = view
        ? await api.patch<Collection>(`/projects/${projectId}/collections/${view.id}`, body)
        : await api.post<Collection>(`/projects/${projectId}/collections`, body);
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not save the view");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-xl -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-bg-secondary p-6 shadow-xl">
          <Dialog.Close className="absolute right-4 top-4 text-text-tertiary hover:text-text-primary"><X className="h-4 w-4" /></Dialog.Close>
          <Dialog.Title className="text-sm font-semibold text-text-primary">{view ? "Edit view" : "New saved view"}</Dialog.Title>
          <Dialog.Description className="mt-0.5 text-xs text-text-tertiary">
            Shows every asset in the project that matches, kept up to date automatically.
          </Dialog.Description>
          <form onSubmit={save} className="mt-4 space-y-4">
            <Input placeholder="Name, e.g. Approved VFX shots" value={name} onChange={(e) => setName(e.target.value)} maxLength={255} />
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-text-secondary">
                Show assets that match
                <select className="h-7 rounded-md border border-border bg-bg-tertiary px-1.5 text-xs text-text-primary" value={match} onChange={(e) => setMatch(e.target.value as "all" | "any")}>
                  <option value="all">all</option>
                  <option value="any">any</option>
                </select>
                of these conditions
              </div>
              {conditions.map((c, i) => (
                <ConditionRow
                  key={i}
                  cond={c}
                  fields={fields}
                  onChange={(next) => setConditions((prev) => prev.map((x, j) => (j === i ? next : x)))}
                  onRemove={() => setConditions((prev) => prev.filter((_, j) => j !== i))}
                />
              ))}
              <button
                type="button"
                onClick={() => setConditions((prev) => [...prev, { field: "status", op: "is", value: "approved" }])}
                className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
              >
                <Plus className="h-3.5 w-3.5" /> Add condition
              </button>
              {conditions.length === 0 && <p className="text-xs text-text-tertiary">No conditions: the view shows every asset.</p>}
            </div>
            {error && <p className="text-xs text-status-error">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={saving}>{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : view ? "Save" : "Create view"}</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function SavedViewsPage() {
  const params = useParams<{ id: string }>();
  const projectId = params.id;
  const { data: project } = useSWR<Project & { current_role?: ProjectRole }>(`/projects/${projectId}`, (k: string) => api.get(k));
  const { data: views, isLoading, mutate } = useSWR<Collection[]>(`/projects/${projectId}/collections`, (k: string) => api.get<Collection[]>(k));
  const { data: fields } = useSWR<MetadataField[]>(`/projects/${projectId}/metadata-fields`, (k: string) => api.get<MetadataField[]>(k));
  const [selected, setSelected] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<Collection | null>(null);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editorKey, setEditorKey] = React.useState(0);
  const activeId = selected ?? views?.[0]?.id ?? null;
  const active = views?.find((v) => v.id === activeId) ?? null;
  const { data: assets, isLoading: assetsLoading, mutate: mutateAssets } = useSWR<AssetResponse[]>(
    activeId ? `/projects/${projectId}/collections/${activeId}/assets` : null,
    (k: string) => api.get<AssetResponse[]>(k),
  );

  function openEditor(view: Collection | null) {
    setEditing(view);
    setEditorKey((k) => k + 1); // a fresh form each time
    setEditorOpen(true);
  }

  async function remove(view: Collection) {
    if (!window.confirm(`Delete the view "${view.name}"? The assets themselves are not affected.`)) return;
    await api.delete(`/projects/${projectId}/collections/${view.id}`);
    if (selected === view.id) setSelected(null);
    await mutate();
  }

  return (
    <div className="p-6 space-y-6">
      <nav className="flex items-center gap-1.5 text-xs text-text-tertiary">
        <Link href="/projects" className="hover:text-text-primary transition-colors">Projects</Link>
        <ChevronRight className="h-3 w-3" />
        <Link href={`/projects/${projectId}`} className="hover:text-text-primary transition-colors">{project?.name ?? "..."}</Link>
        <ChevronRight className="h-3 w-3" />
        <span className="text-text-secondary">Saved views</span>
      </nav>

      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-text-primary">Saved views</h1>
          <p className="text-xs text-text-tertiary">Assets grouped by status, type, rating and your custom fields. Always up to date.</p>
        </div>
        <Button size="sm" onClick={() => openEditor(null)}><Plus className="h-3.5 w-3.5" /> New view</Button>
      </div>

      {isLoading ? (
        <Loader2 className="h-5 w-5 animate-spin text-text-tertiary" />
      ) : !views || views.length === 0 ? (
        <EmptyState
          icon={Filter}
          title="No saved views yet"
          description="Create a view like “Approved VFX shots” or “Due this week” to find assets across every folder."
          action={{ label: "New view", onClick: () => openEditor(null) }}
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
          <ul className="space-y-1.5">
            {views.map((v) => {
              const rules = toViewRules(v.filter_rules);
              return (
                <li key={v.id}>
                  <div
                    className={cn(
                      "group rounded-lg border px-3 py-2.5 cursor-pointer transition-colors",
                      v.id === activeId ? "border-accent/60 bg-accent/10" : "border-border bg-bg-secondary hover:bg-bg-tertiary",
                    )}
                    onClick={() => setSelected(v.id)}
                  >
                    <div className="flex items-center gap-2">
                      <span className="flex-1 truncate text-sm font-medium text-text-primary">{v.name}</span>
                      <span className="text-xs text-text-tertiary tabular-nums">{v.asset_count ?? ""}</span>
                      <button type="button" aria-label={`Edit ${v.name}`} onClick={(e) => { e.stopPropagation(); openEditor(v); }} className="opacity-0 group-hover:opacity-100 text-text-tertiary hover:text-text-primary"><Pencil className="h-3.5 w-3.5" /></button>
                      <button type="button" aria-label={`Delete ${v.name}`} onClick={(e) => { e.stopPropagation(); remove(v); }} className="opacity-0 group-hover:opacity-100 text-text-tertiary hover:text-red-400"><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-text-tertiary">{describe(rules, fields ?? [])}</p>
                  </div>
                </li>
              );
            })}
          </ul>

          <section className="min-w-0">
            {active && <h2 className="mb-3 text-sm font-medium text-text-primary">{active.name}</h2>}
            {assetsLoading ? (
              <Loader2 className="h-5 w-5 animate-spin text-text-tertiary" />
            ) : !assets || assets.length === 0 ? (
              <p className="text-sm text-text-tertiary">No assets match this view right now.</p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {assets.map((a) => (
                  <Link key={a.id} href={`/projects/${projectId}/assets/${a.id}`} className="group overflow-hidden rounded-lg border border-border bg-bg-secondary hover:border-border-focus">
                    <div className="aspect-video bg-bg-tertiary">
                      {a.thumbnail_url && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={a.thumbnail_url} alt="" className="h-full w-full object-cover" />
                      )}
                    </div>
                    <div className="px-2.5 py-2">
                      <p className="truncate text-xs font-medium text-text-primary">{a.name}</p>
                      <p className="text-[11px] text-text-tertiary">{pretty(a.status)} · {pretty(a.asset_type)}</p>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      <ViewEditor
        key={editorKey}
        projectId={projectId}
        fields={fields ?? []}
        view={editing}
        open={editorOpen}
        onOpenChange={setEditorOpen}
        onSaved={async (saved) => {
          await mutate();
          setSelected(saved.id);
          await mutateAssets();
        }}
      />
    </div>
  );
}
