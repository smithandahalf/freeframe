import type { Task } from './workspace-tools'

export type Entry = {
  id: string
  title: string
  group: string
  status: string
  detail: string
  start?: string
  end?: string
  flags: string[]
  locate?: () => void
}

export function flagsForMusic(status: string, master: boolean | undefined) {
  const flags = []
  if (!['Cleared', 'Original score'].includes(status)) flags.push('Check rights')
  if (master === false) flags.push('No master attached')
  return flags
}

export function flagsForVfx(status: string, vendor: string) {
  if (['Omitted', 'Final', 'Approved'].includes(status)) return []
  return [status === 'Changes' ? 'Changes requested' : status === 'Review' ? 'Awaiting review' : 'Not approved',
    ...(!vendor.trim() ? ['No vendor'] : [])]
}

export function flagsForAdr(status: string, actor: string, check?: string) {
  if (status === 'omit') return []
  const flags = check ? ['Verify placement'] : []
  if (status !== 'approved') {
    flags.push(status === 'recorded' ? 'Review recording' : 'Awaiting recording')
    if (!actor.trim()) flags.push('No actor')
  }
  return flags
}

export function flagRepeats(rows: Entry[]) {
  const key = (r: Entry) => JSON.stringify([r.group, r.title.trim().replace(/\s+/g,' ').toLowerCase()])
  const seen = new Set<string>()
  const repeats = new Set<string>()
  for (const r of rows) {
    if (seen.has(key(r))) repeats.add(key(r))
    seen.add(key(r))
  }
  return rows.map(r => repeats.has(key(r)) ? {...r, flags: [...r.flags,'Repeated credit']} : r)
}

export function reviewRows(rows: Entry[], query: string, group: string, reason: string) {
  const terms = query.toLowerCase().trim().split(/\s+/)
  return rows.filter(r => {
    if (group && r.group !== group) return false
    if (reason === '*' ? !r.flags.length : reason && !r.flags.includes(reason)) return false
    const text = [r.title,r.group,r.start,r.end,r.detail,r.status,...r.flags].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
}

export function handoff(area: string, cut: string, column: string, rows: Entry[]) {
  const tasks: Task[] = rows.map(r => ({
    title: r.title, source: area,
    detail: [cut,[r.start,r.end].filter(Boolean).join(' – '),r.group,r.status,...r.flags,r.detail].filter(Boolean).join(' · '),
  }))
  const sheet = [['Tool','Source','Item',column,'In','Out','Status','Check','Details'],
    ...rows.map(r => [area,cut,r.title,r.group,r.start ?? '',r.end ?? '',r.status,r.flags.join(', '),r.detail])]
  const counts = new Map<string,number>()
  for (const row of rows) for (const flag of row.flags) counts.set(flag,(counts.get(flag) ?? 0)+1)
  const summary = [area+' · '+cut, rows.length+' items · '+rows.filter(r => r.flags.length).length+' to check',
    ...Array.from(counts, ([flag,n]) => flag+' ('+n+')')].join('\n')
  return { tasks, sheet, summary }
}
