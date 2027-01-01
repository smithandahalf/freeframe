import { expect, it } from 'vitest'
import { nearestSpan } from '../tracker-navigation'

it('finds the closest visible span without assuming the list is sorted', () => {
  const spans: [number,number][] = [[20,22],[1,12],[5,8],[5,8],[28,28],[Infinity,Infinity]]
  const row = (at: number | null) => nearestSpan(spans, at, r => r)
  expect(row(null)).toBe(-1)
  expect(row(0)).toBe(1)
  expect(row(5)).toBe(2)
  expect(row(8)).toBe(1)
  expect(row(12.1)).toBe(1)
  expect(row(16)).toBe(0)
  expect(row(28)).toBe(4)
  expect(row(1000)).toBe(4)
  expect(nearestSpan([[0,1],[1,2]],1,r=>[r[0],r[1]])).toBe(1)
})
