/**
 * Taking stopped uploads up again by themselves (fork): after a wake, the
 * network coming back or the window coming back, a row the network stopped
 * is resumed through the usual resume, once, by the tab that was sending it,
 * as its own account, and never one its user stopped.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  api: { post: vi.fn(), get: vi.fn() },
}))
vi.mock('swr', () => ({ mutate: vi.fn() }))

import { api } from '@/lib/api'
import { currentTabId, recoverUploads, useUploadStore, wantsAwake, __uploadQueueTesting as testing, type UploadFile } from '../upload-store'
import { row, signInAs } from '@/test/upload-session'

beforeEach(() => {
  testing.reset()
  signInAs('u1')
  vi.mocked(api.get).mockReset()
  // `/parts` never answers: the resume stays where it started.
  vi.mocked(api.get).mockImplementation(() => new Promise(() => {}))
})

const file = () => new File([new Uint8Array(16)], 'longplay.mov', { type: 'video/quicktime' })

function stopped(partial: Partial<UploadFile> = {}) {
  return row({ id: 'r1', versionId: 'v1', assetId: 'a1', status: 'interrupted', autoResume: true, ownerTab: currentTabId(), ...partial })
}

function seed(...rows: UploadFile[]) {
  useUploadStore.setState({ files: rows })
  for (const r of rows) testing.holdFile(r.id, file())
}

const r1 = () => useUploadStore.getState().files.find((f) => f.id === 'r1')!
const resumed = () => r1().queuedResume === true || r1().status === 'starting'

describe('stopped by the network: taken up again', () => {
  it('on recovery it resumes through the usual path, from the server\'s parts', () => {
    seed(stopped())
    recoverUploads(new Set(['online']))
    expect(resumed()).toBe(true)
    expect(vi.mocked(api.get).mock.calls.some(([p]) => String(p).includes('/upload/v1/parts'))).toBe(true)
  })

  it('once, however many events: a second pass leaves a resume already under way alone', () => {
    seed(stopped())
    recoverUploads(new Set(['wake', 'online', 'visible', 'focus']))
    const calls = vi.mocked(api.get).mock.calls.length
    recoverUploads(new Set(['focus']))
    recoverUploads(new Set(['visible']))
    expect(vi.mocked(api.get).mock.calls.length).toBe(calls)
  })

  it('a transfer that is moving is never touched', () => {
    seed(stopped({ status: 'uploading', autoResume: undefined, progress: 40 }))
    recoverUploads(new Set(['wake']))
    expect(r1().status).toBe('uploading')
    expect(api.get).not.toHaveBeenCalled()
  })
})

describe('never taken up', () => {
  it('when its user stopped it', () => {
    seed(stopped({ autoResume: undefined }))
    recoverUploads(new Set(['online']))
    expect(resumed()).toBe(false)
  })

  it('by another tab, or as another account', () => {
    seed(stopped({ ownerTab: 'another-tab' }))
    recoverUploads(new Set(['online']))
    expect(resumed()).toBe(false)
    testing.reset()
    seed(stopped({ ownerId: 'someone-else' }))
    recoverUploads(new Set(['online']))
    expect(resumed()).toBe(false)
  })

  it('without the file (after a reload): the user picks it again, as before', () => {
    useUploadStore.setState({ files: [stopped()] })
    recoverUploads(new Set(['online']))
    expect(resumed()).toBe(false)
  })

  it('cancelling a queued automatic resume stops it for good', () => {
    seed(stopped({ queuedResume: true }))
    useUploadStore.getState().cancelUpload('r1')
    expect(r1().autoResume).toBeUndefined()
    recoverUploads(new Set(['online']))
    expect(resumed()).toBe(false)
  })
})

describe('keeping the computer awake (wantsAwake)', () => {
  const state = (files: UploadFile[]) => ({ files, subject: 'u1' as string | null })

  it('while anything is sending, waiting for its turn, or due to be taken up again', () => {
    expect(wantsAwake(state([row({ status: 'uploading', ownerTab: currentTabId() })]))).toBe(true)
    expect(wantsAwake(state([row({ status: 'queued' })]))).toBe(true)
    expect(wantsAwake(state([row({ status: 'starting' })]))).toBe(true)
    expect(wantsAwake(state([row({ status: 'interrupted', queuedResume: true })]))).toBe(true)
    seed(stopped())
    expect(wantsAwake(state([stopped()]))).toBe(true)
  })

  it('not for a finished, processing, user-stopped or another account\'s upload, or one this tab can\'t send', () => {
    expect(wantsAwake(state([row({ status: 'processing' }), row({ status: 'complete' })]))).toBe(false)
    expect(wantsAwake(state([row({ status: 'interrupted' })]))).toBe(false)
    expect(wantsAwake(state([row({ status: 'uploading', ownerId: 'someone-else' })]))).toBe(false)
    expect(wantsAwake(state([row({ status: 'uploading', ownerTab: 'another-tab' })]))).toBe(false)
    // Stopped by the network but no File held here (a reload): nothing to send.
    expect(wantsAwake(state([stopped({ id: 'no-file' })]))).toBe(false)
  })
})
