'use client'

/**
 * Custom fields on the asset page's Fields tab (fork).
 *
 * Every field the project defines, with this asset's value. Editors change a
 * value in place and it saves on its own (text and numbers when the box loses
 * focus); viewers see the values. Editors can also add fields to the project
 * and remove them, under "Manage fields".
 */
import * as React from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { Check, Loader2, Plus, Settings2, Trash2, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FIELD_TYPE_LABELS } from '@/lib/metadata-fields'
import type { MetadataField, MetadataFieldType } from '@/types'

interface StoredValue {
  field_id: string
  value: unknown
}

const inputCls =
  'w-full h-8 rounded-md bg-bg-tertiary border border-border px-2 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent disabled:opacity-60'

function ValueInput({
  field, value, disabled, onSave,
}: {
  field: MetadataField
  value: unknown
  disabled: boolean
  onSave: (v: unknown) => void
}) {
  const options = (field.options ?? []) as string[]
  // Keyed on the stored value by the caller, so a saved or reloaded value
  // starts a fresh draft without syncing state in an effect.
  const [draft, setDraft] = React.useState<string>(value == null ? '' : String(value))
  const commit = () => {
    const before = value == null ? '' : String(value)
    if (draft === before) return
    onSave(draft === '' ? null : field.field_type === 'number' ? Number(draft) : draft)
  }

  switch (field.field_type as MetadataFieldType) {
    case 'boolean':
      return (
        <div className="flex gap-1">
          {[true, false].map((b) => (
            <button
              key={String(b)}
              type="button"
              disabled={disabled}
              onClick={() => onSave(value === b ? null : b)}
              className={cn(
                'h-7 px-3 rounded-md border text-xs',
                value === b ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary hover:bg-bg-hover',
              )}
            >
              {b ? 'Yes' : 'No'}
            </button>
          ))}
        </div>
      )
    case 'select':
      return (
        <select className={inputCls} disabled={disabled} value={(value as string) ?? ''} onChange={(e) => onSave(e.target.value || null)}>
          <option value="">—</option>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    case 'multi_select': {
      const chosen = new Set(Array.isArray(value) ? (value as string[]) : [])
      return (
        <div className="flex flex-wrap gap-1">
          {options.map((o) => (
            <button
              key={o}
              type="button"
              disabled={disabled}
              onClick={() => {
                const next = new Set(chosen)
                if (next.has(o)) next.delete(o)
                else next.add(o)
                onSave(next.size ? options.filter((x) => next.has(x)) : null)
              }}
              className={cn(
                'h-6 px-2 rounded-full border text-[11px]',
                chosen.has(o) ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary hover:bg-bg-hover',
              )}
            >
              {o}
            </button>
          ))}
        </div>
      )
    }
    case 'date':
      return <input type="date" className={inputCls} disabled={disabled} value={draft} onChange={(e) => { setDraft(e.target.value); onSave(e.target.value || null) }} />
    case 'number':
      return <input type="number" className={inputCls} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    case 'url':
      return (
        <div className="flex items-center gap-1.5">
          <input type="url" placeholder="https://" className={inputCls} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
          {typeof value === 'string' && value && (
            <a href={value} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[11px] text-accent hover:underline">Open</a>
          )}
        </div>
      )
    default:
      return <input type="text" className={inputCls} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
  }
}

export function AssetFieldsEditor({ assetId, projectId, canEdit }: { assetId: string; projectId: string; canEdit: boolean }) {
  const fieldsKey = `/projects/${projectId}/metadata-fields`
  const valuesKey = `/assets/${assetId}/metadata`
  const { mutate: mutateGlobal } = useSWRConfig()
  const { data: fields } = useSWR<MetadataField[]>(fieldsKey, (k: string) => api.get<MetadataField[]>(k))
  const { data: values, mutate } = useSWR<StoredValue[]>(valuesKey, (k: string) => api.get<StoredValue[]>(k))
  const [saving, setSaving] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [managing, setManaging] = React.useState(false)
  const [newName, setNewName] = React.useState('')
  const [newType, setNewType] = React.useState<MetadataFieldType>('text')
  const [newOptions, setNewOptions] = React.useState('')

  const valueOf = (id: string) => values?.find((v) => v.field_id === id)?.value ?? null

  async function save(field: MetadataField, value: unknown) {
    setSaving(field.id)
    setError(null)
    try {
      await mutate(await api.put<StoredValue[]>(valuesKey, [{ field_id: field.id, value }]), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not save that value')
    } finally {
      setSaving(null)
    }
  }

  async function addField() {
    const name = newName.trim()
    if (!name) return
    setError(null)
    try {
      await api.post(fieldsKey, {
        name,
        field_type: newType,
        options: newType === 'select' || newType === 'multi_select'
          ? newOptions.split(',').map((o) => o.trim()).filter(Boolean)
          : null,
      })
      setNewName('')
      setNewOptions('')
      await mutateGlobal(fieldsKey)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not add the field')
    }
  }

  async function removeField(field: MetadataField) {
    if (!window.confirm(`Remove the "${field.name}" field from this project? Its values on every asset are hidden.`)) return
    try {
      await api.delete(`${fieldsKey}/${field.id}`)
      await mutateGlobal(fieldsKey)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not remove the field')
    }
  }

  if (!fields) {
    return <div className="py-2 text-text-tertiary"><Loader2 className="h-4 w-4 animate-spin" /></div>
  }

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-text-tertiary uppercase tracking-wide">Custom fields</p>
        {canEdit && (
          <button type="button" onClick={() => setManaging((m) => !m)} className="inline-flex items-center gap-1 text-[11px] text-text-secondary hover:text-text-primary">
            <Settings2 className="h-3.5 w-3.5" /> {managing ? 'Done' : 'Manage fields'}
          </button>
        )}
      </div>

      {fields.length === 0 && !managing && (
        <p className="text-xs text-text-tertiary">
          {canEdit ? 'No custom fields yet. Use Manage fields to add some, like Scene, Shot type or Due date.' : 'No custom fields in this project.'}
        </p>
      )}

      {fields.map((field) => (
        <div key={field.id} className="space-y-1">
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-text-secondary">{field.name}</span>
            {field.required && <span className="text-[10px] text-text-tertiary">required</span>}
            {saving === field.id && <Loader2 className="h-3 w-3 animate-spin text-text-tertiary" />}
            {managing && (
              <button type="button" onClick={() => removeField(field)} aria-label={`Remove ${field.name}`} className="ml-auto text-text-tertiary hover:text-red-400">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <ValueInput
            key={`${field.id}:${JSON.stringify(valueOf(field.id))}`}
            field={field}
            value={valueOf(field.id)}
            disabled={!canEdit}
            onSave={(v) => save(field, v)}
          />
        </div>
      ))}

      {managing && canEdit && (
        <div className="space-y-2 rounded-md border border-dashed border-border p-2.5">
          <p className="text-[11px] font-medium text-text-secondary">Add a field to this project</p>
          <input className={inputCls} placeholder="Name, e.g. Scene" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={255} />
          <select className={inputCls} value={newType} onChange={(e) => setNewType(e.target.value as MetadataFieldType)}>
            {(Object.keys(FIELD_TYPE_LABELS) as MetadataFieldType[]).map((t) => (
              <option key={t} value={t}>{FIELD_TYPE_LABELS[t]}</option>
            ))}
          </select>
          {(newType === 'select' || newType === 'multi_select') && (
            <input className={inputCls} placeholder="Options, separated by commas" value={newOptions} onChange={(e) => setNewOptions(e.target.value)} />
          )}
          <div className="flex gap-1.5">
            <button type="button" onClick={addField} disabled={!newName.trim()} className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-accent text-text-inverse text-xs font-medium hover:bg-accent-hover disabled:opacity-50">
              <Plus className="h-3.5 w-3.5" /> Add field
            </button>
            <button type="button" onClick={() => setManaging(false)} className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs text-text-secondary hover:bg-bg-hover">
              <Check className="h-3.5 w-3.5" /> Done
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="flex items-start gap-1 text-xs text-red-400">
          <X className="h-3.5 w-3.5 shrink-0 mt-px" /> {error}
        </p>
      )}
    </div>
  )
}
