import { describe, expect, it } from 'vitest'
import { groupPeople, type CollabPerson } from '@/lib/collab'

const p = (client: string, who: string, extra: Partial<CollabPerson> = {}): CollabPerson => ({
  client, who, name: who, color: '#fff', focus: null, guest: true, can_edit: false, active: true, ...extra,
})

describe('groupPeople', () => {
  it('shows a person once however many tabs they have, and never you', () => {
    const out = groupPeople(
      [p('a1', 'g:mia', { active: false }), p('a2', 'g:mia', { focus: 'r1:shot' }), p('me1', 'u:me'), p('me2', 'u:me')],
      { client: 'me1', you: 'u:me' },
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ who: 'g:mia', active: true, focus: 'r1:shot', tabs: 2 })
  })

  it('is away only when every tab is', () => {
    const out = groupPeople([p('a1', 'g:mia', { active: false }), p('a2', 'g:mia', { active: false })], { client: 'x', you: null })
    expect(out[0].active).toBe(false)
  })

  it('always shows the owner, greyed when not here, first', () => {
    const owner = { who: 'u:own', name: 'Olive Owner', color: '#f00' }
    const away = groupPeople([p('a1', 'g:mia')], { client: 'x', you: 'g:me' }, owner)
    expect(away.map((x) => x.who)).toEqual(['u:own', 'g:mia'])
    expect(away[0]).toMatchObject({ away: true, owner: true })
    const here = groupPeople([p('a1', 'g:mia'), p('o1', 'u:own')], { client: 'x', you: 'g:me' }, owner)
    expect(here[0]).toMatchObject({ who: 'u:own', owner: true, active: true })
    expect(here[0].away).toBeUndefined()
    expect(groupPeople([], { client: 'x', you: 'u:own' }, owner)).toEqual([])
  })
})
