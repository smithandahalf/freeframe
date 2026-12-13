/**
 * Live co-writing (fork): a writer's changes as element operations, and
 * applying operations — the same rules as services/screenplay_merge.py — to
 * fold one's own unsaved work into a script others have changed.
 */
import type { ScreenplayDoc, ScriptElement } from '@/lib/screenplay'

export type ScriptOp =
  | { op: 'upsert'; el: ScriptElement; after?: string | null; move?: boolean }
  | { op: 'delete'; id: string }
  | { op: 'meta'; title_page?: ScreenplayDoc['title_page']; revision?: ScreenplayDoc['revision']; locked?: boolean }

export interface ScriptMeta {
  title_page: ScreenplayDoc['title_page'] | null
  revision: ScreenplayDoc['revision']
  locked: boolean
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Longest run of ids in the same order in both lists. */
function keptOrder(a: string[], b: string[]): Set<string> {
  const n = a.length
  const m = b.length
  if (n * m > 4_000_000) return new Set(b.filter((x) => a.includes(x)))
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out = new Set<string>()
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.add(a[i])
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return out
}

/** What changed from `base` to `local`. */
export function diffOps(base: ScriptElement[], local: ScriptElement[], baseMeta?: ScriptMeta, localMeta?: ScriptMeta): ScriptOp[] {
  const ops: ScriptOp[] = []
  const was = new Map(base.map((e) => [e.id, e]))
  const now = new Set(local.map((e) => e.id))
  const order = keptOrder(base.map((e) => e.id).filter((id) => now.has(id)), local.map((e) => e.id).filter((id) => was.has(id)))
  local.forEach((e, i) => {
    const after = i > 0 ? local[i - 1].id : null
    const old = was.get(e.id)
    if (!old) ops.push({ op: 'upsert', el: e, after })
    else if (!order.has(e.id)) ops.push({ op: 'upsert', el: e, after, move: true })
    else if (!same(old, e)) ops.push({ op: 'upsert', el: e })
  })
  for (const e of base) if (!now.has(e.id)) ops.push({ op: 'delete', id: e.id })
  if (baseMeta && localMeta) {
    const meta: ScriptOp = { op: 'meta' }
    if (!same(baseMeta.title_page, localMeta.title_page) && localMeta.title_page) meta.title_page = localMeta.title_page
    if (!same(baseMeta.revision, localMeta.revision)) meta.revision = localMeta.revision
    if (baseMeta.locked !== localMeta.locked) meta.locked = localMeta.locked
    if (Object.keys(meta).length > 1) ops.push(meta)
  }
  return ops
}

export function applyOps(elements: ScriptElement[], ops: ScriptOp[]): ScriptElement[] {
  const els = elements.slice()
  const at = (id: string | null | undefined) => (id == null ? -1 : els.findIndex((e) => e.id === id))
  for (const op of ops) {
    if (op.op === 'delete') {
      const i = at(op.id)
      if (i >= 0) els.splice(i, 1)
    } else if (op.op === 'upsert') {
      const i = at(op.el.id)
      if (i >= 0 && !op.move) {
        els[i] = op.el
        continue
      }
      if (i >= 0) els.splice(i, 1)
      if (op.after == null) els.unshift(op.el)
      else {
        const j = at(op.after)
        els.splice(j >= 0 ? j + 1 : els.length, 0, op.el)
      }
    }
  }
  return els
}

export function applyMeta(meta: ScriptMeta, ops: ScriptOp[]): ScriptMeta {
  const out = { ...meta }
  for (const op of ops) {
    if (op.op !== 'meta') continue
    if ('title_page' in op && op.title_page) out.title_page = op.title_page
    if ('revision' in op) out.revision = op.revision ?? null
    if ('locked' in op) out.locked = !!op.locked
  }
  return out
}
