import type { SheetRow } from '@/components/editorial/continuity-sheet'

export interface SceneRow {
  id: string
  script: string
  script_index: number
  n: number
  page: number
  heading: string
  characters: string[]
  status: 'in_cut' | 'partial' | 'not_in_cut' | 'unknown'
  start: number | null
  end: number | null
  relation: 'original' | 'replaces' | 'adds_to' | 'new' | null
  other: string | null
  confidence: number
  note: string
}

export interface MapState {
  status: 'none' | 'running' | 'ready' | 'failed'
  scenes: SceneRow[]
  completed?: number
  total?: number
  roles?: string[]
  script_ids?: string[]
  scripts?: string[]
  error?: string | null
  /** What a running map is asking about now. */
  step?: { first: string; last: string; count: number; again: boolean; waiting: boolean } | null
}

/** What a script's name says it is, for the user to confirm or change. */
export function roleFromName(name: string): 'pickups' | 'reshoots' | null {
  const n = name.replace(/[_\-.]+/g, ' ')
  if (/\bpick ?ups\b|\bpick ?up (scenes?|pages?|shots?|\d)/i.test(n)) return 'pickups'
  if (/\bre ?shoots?\b|\badditional (scenes|photography)\b|\badd'?l\b|\badded scenes\b/i.test(n)) return 'reshoots'
  return null
}

/** "A41 to A80", and why it's taking a while if it is. */
export function stepText(step: MapState['step']): string {
  if (!step) return ''
  if (step.waiting) return 'Claude is busy, trying again shortly'
  const which = step.count === 1 ? step.first : `${step.first} to ${step.last}`
  return step.again ? `asking again for ${step.count === 1 ? step.first : `${step.count} scenes`}` : `reading ${which}`
}

// Only use placed scenes. Script cast lists are not evidence of appearances in this edit.
export function mappedScenes(map?: MapState): SheetRow[] {
  if (map?.status !== 'ready') return []
  return map.scenes.flatMap((row): SheetRow[] => {
    if (row.status !== 'in_cut' && row.status !== 'partial') return []
    if (row.start == null || row.end == null || row.end <= row.start) return []
    return [{
      id: 'map-' + row.id, number: row.id, start: row.start, end: row.end,
      location: row.heading, characters: [], script_key: null, by: {},
      int_ext: '', dn: '', description: '', notes: '',
    }]
  }).sort((a, b) => a.start - b.start)
}

export function scriptSelection(ids: string[], original: string, roles: Record<string, string>) {
  const ordered = [original, ...ids.filter(id => id !== original)]
  return { script_asset_ids: ordered, roles: ordered.map((id, i) => i ? roles[id] || 'additional' : 'original') }
}
