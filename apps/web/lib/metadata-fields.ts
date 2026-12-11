import type { MetadataFieldType } from '@/types'

/** What each custom field type is called in the UI. */
export const FIELD_TYPE_LABELS: Record<MetadataFieldType, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  select: 'Single choice',
  multi_select: 'Multiple choice',
  url: 'Link',
  boolean: 'Yes / No',
}

/** A saved view's rules, as the API stores them (services/smart_filter.py). */
export type RuleOp = 'is' | 'is_not' | 'contains' | 'gt' | 'lt' | 'is_set' | 'is_empty'
export interface RuleCondition {
  field: string // "status" | "asset_type" | "name" | "rating" | `field:${id}`
  op: RuleOp
  value?: unknown
}
export interface ViewRules {
  match: 'all' | 'any'
  conditions: RuleCondition[]
}

export const OP_LABELS: Record<RuleOp, string> = {
  is: 'is',
  is_not: 'is not',
  contains: 'contains',
  gt: 'is more than',
  lt: 'is less than',
  is_set: 'has a value',
  is_empty: 'is empty',
}

/** The conditions that make sense for a kind of field. */
export function opsFor(kind: MetadataFieldType | 'status' | 'asset_type' | 'name' | 'rating' | 'uploaded_days' | 'duration'): RuleOp[] {
  switch (kind) {
    case 'uploaded_days':
    case 'duration':
      return ['lt', 'gt']
    case 'status':
    case 'asset_type':
      return ['is', 'is_not']
    case 'name':
      return ['contains', 'is', 'is_not']
    case 'rating':
    case 'number':
      return ['is', 'gt', 'lt', 'is_set', 'is_empty']
    case 'date':
      return ['is', 'gt', 'lt', 'is_set', 'is_empty']
    case 'select':
      return ['is', 'is_not', 'is_set', 'is_empty']
    case 'multi_select':
      return ['contains', 'is_set', 'is_empty']
    case 'boolean':
      return ['is']
    default:
      return ['contains', 'is', 'is_not', 'is_set', 'is_empty']
  }
}

/** Legacy rules ({status, asset_type, name_contains}) as conditions. */
export function toViewRules(raw: Record<string, unknown> | null | undefined): ViewRules {
  if (raw && Array.isArray((raw as { conditions?: unknown }).conditions)) {
    const r = raw as unknown as ViewRules
    return { match: r.match === 'any' ? 'any' : 'all', conditions: r.conditions }
  }
  const conditions: RuleCondition[] = []
  if (raw?.status) conditions.push({ field: 'status', op: 'is', value: raw.status })
  if (raw?.asset_type) conditions.push({ field: 'asset_type', op: 'is', value: raw.asset_type })
  if (raw?.name_contains) conditions.push({ field: 'name', op: 'contains', value: raw.name_contains })
  return { match: 'all', conditions }
}
