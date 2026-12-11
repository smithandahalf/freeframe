/**
 * The editor's to-do list for one version: every note, who left it and where,
 * in timecode order or grouped by person, plus a plain-text copy to paste into
 * an email, a script or the edit's notes bin. Used by NotesSummary.
 */
export interface SummaryNote {
  id: string
  time: number | null
  who: string
  body: string
  replies: number
  resolved: boolean
  internal: boolean
  /** When it was handed to the editor, if it has been. */
  sentAt: string | null
}

interface NoteLike {
  id: string
  parent_id: string | null
  timecode_start: number | null
  body: string
  resolved: boolean
  sent_at?: string | null
  visibility: string
  deleted_at?: string | null
  author?: { name: string } | null
  guest_author?: { name: string } | null
  replies?: unknown[]
}

export function toSummaryNotes(comments: NoteLike[]): SummaryNote[] {
  return comments
    .filter((c) => c.parent_id === null && !c.deleted_at)
    .map((c) => ({
      id: c.id,
      time: c.timecode_start,
      who: c.author?.name ?? c.guest_author?.name ?? 'Unknown',
      body: c.body.trim(),
      replies: c.replies?.length ?? 0,
      resolved: c.resolved,
      internal: c.visibility === 'internal',
      sentAt: c.sent_at ?? null,
    }))
    .sort(byTime)
}

/** Timecoded notes first, earliest to latest; general notes after. */
export function byTime(a: SummaryNote, b: SummaryNote): number {
  if (a.time == null && b.time == null) return 0
  if (a.time == null) return 1
  if (b.time == null) return -1
  return a.time - b.time
}

export function groupByPerson(notes: SummaryNote[]): [string, SummaryNote[]][] {
  const groups = new Map<string, SummaryNote[]>()
  for (const n of notes) {
    const list = groups.get(n.who) ?? []
    list.push(n)
    groups.set(n.who, list)
  }
  return [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
}

export function counts(notes: SummaryNote[]) {
  return {
    open: notes.filter((n) => !n.resolved).length,
    done: notes.filter((n) => n.resolved).length,
    people: new Set(notes.map((n) => n.who)).size,
    unsent: notes.filter((n) => !n.resolved && !n.sentAt).length,
  }
}

/** A plain-text list: "[ ] 01:00:12:04  Dana: Trim the head". */
export function notesAsText(opts: {
  title: string
  notes: SummaryNote[]
  fmt: (seconds: number) => string
  byPerson?: boolean
}): string {
  const { title, notes, fmt, byPerson } = opts
  const stamps = notes.map((n) => (n.time == null ? 'General' : fmt(n.time)))
  const width = Math.max(0, ...stamps.map((s) => s.length))
  const line = (n: SummaryNote, withWho: boolean) => {
    const stamp = (n.time == null ? 'General' : fmt(n.time)).padEnd(width)
    const body = n.body.replace(/\s*\n\s*/g, ' / ')
    return `${n.resolved ? '[x]' : '[ ]'} ${stamp}  ${withWho ? `${n.who}: ` : ''}${body}`
  }
  const out = [title, '']
  if (byPerson) {
    for (const [who, list] of groupByPerson(notes)) {
      out.push(`${who} (${list.length})`, ...list.map((n) => line(n, false)), '')
    }
  } else {
    out.push(...notes.map((n) => line(n, true)), '')
  }
  return out.join('\n').trimEnd() + '\n'
}
