/** Which stopped uploads resume by themselves (fork): network and storage failures only. */
import { describe, it, expect } from 'vitest'
import { __uploadQueueTesting as testing } from '../upload-store'
import { ApiError } from '@/lib/api'
import { FileUnreadableError } from '@/lib/upload-readable'

describe('stopped by the network, or refused', () => {
  const by = testing.stoppedByNetwork
  it('no answer, a stall, storage unavailable, too many requests, a proxy without the API: yes', () => {
    expect(by(new TypeError('Failed to fetch'))).toBe(true)
    expect(by(new ApiError(503, 'Could not reach storage.'))).toBe(true)
    expect(by(new ApiError(429, 'Slow down'))).toBe(true)
    const e = new Error('Part 4 failed: Service Unavailable')
    expect(by(e)).toBe(true)
  })
  it('a refusal, a refused part, a changed file: no', () => {
    expect(by(new ApiError(409, 'This upload is already failed.'))).toBe(false)
    expect(by(new ApiError(403, 'Forbidden'))).toBe(false)
    const refused = Object.assign(new Error('Part 4 failed: Forbidden'), { permanent: true })
    expect(by(refused)).toBe(false)
    expect(by(new FileUnreadableError('moved'))).toBe(false)
    expect(by(new Error('Something else'))).toBe(false)
  })
})
