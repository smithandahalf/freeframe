/**
 * What another device is told about an upload sent from this window, and how
 * it reads one sent from elsewhere (fork): only what the evidence shows.
 */
import { describe, it, expect } from 'vitest'
import { remoteUploadLine, remoteUploadStuck, senderReport, type SharedUpload } from '@/lib/shared-uploads'
import { currentTabId } from '@/stores/upload-store'
import { row } from '@/test/upload-session'

const NOW = 1_700_000_000_000

describe('what this window reports', () => {
  const mine = (p: Parameters<typeof row>[0]) => row({ versionId: 'v1', ownerTab: currentTabId(), fileSize: 1000, ...p })

  it('sending: bytes, speed and how long since a byte moved', () => {
    const r = senderReport(mine({ status: 'uploading', progress: 40, movedAt: NOW - 3000 }), 100, NOW)
    expect(r).toMatchObject({ state: 'sending', percent: 40, bytes_sent: 400, bytes_total: 1000, speed: 100, quiet_s: 3 })
    expect(r).not.toHaveProperty('asleep')
  })

  it('waiting for its turn, finalizing, and retrying after the network stopped it', () => {
    expect(senderReport(mine({ status: 'uploading', progress: 0 }), null, NOW)!.state).toBe('waiting')
    expect(senderReport(mine({ status: 'uploading', progress: 100, finalizing: true }), null, NOW)!.state).toBe('finalizing')
    expect(senderReport(mine({ status: 'interrupted', autoResume: true }), null, NOW)!.state).toBe('retrying')
  })

  it('says asleep only when the Mac said it is going to sleep', () => {
    expect(senderReport(mine({ status: 'uploading', progress: 5 }), 1, NOW, true)).toMatchObject({ asleep: true })
  })

  it('nothing for a row it is not sending: another tab\'s, a stopped one the user left, a finished one', () => {
    expect(senderReport(mine({ status: 'uploading', ownerTab: 'other-tab' }), 1, NOW)).toBeNull()
    expect(senderReport(mine({ status: 'interrupted' }), 1, NOW)).toBeNull()
    expect(senderReport(mine({ status: 'processing' }), 1, NOW)).toBeNull()
  })
})

describe('reading one sent from elsewhere', () => {
  const base: SharedUpload = {
    asset_id: 'a', version_id: 'v', name: 'NL104.mov', folder_id: null, version_number: 1, phase: 'uploading',
    by: 'u', by_name: 'Maya', percent: 40, speed: 50 * 1024 * 1024, bytes_total: 10 * 1024 ** 3, stalled: false,
    updated_at: NOW / 1000 - 2,
  }
  const left = (s: number) => `${Math.round(s)} s left`

  it('sending: bytes, speed, time left, who', () => {
    const line = remoteUploadLine({ ...base, condition: 'sending', bytes_sent: 4 * 1024 ** 3, eta_s: 120 }, left, NOW)
    expect(line).toBe('Uploading · 4.0 GB of 10.0 GB · 50 MB/s · 120 s left · Maya')
    expect(remoteUploadStuck({ ...base, condition: 'sending' })).toBe(false)
  })

  it('a sleeping sender is only called asleep when it said so', () => {
    expect(remoteUploadLine({ ...base, condition: 'sender_asleep', stalled: true, updated_at: NOW / 1000 - 600 }, left, NOW))
      .toBe('Paused: the sending computer went to sleep · Maya · last heard 10 min ago')
    expect(remoteUploadLine({ ...base, condition: 'no_reports', stalled: true, updated_at: NOW / 1000 - 3700 }, left, NOW))
      .toBe('Not reporting: the window sending it stopped reporting · Maya · last heard 1 h 2 min ago')
  })

  it('a sender that reports but sends nothing', () => {
    expect(remoteUploadLine({ ...base, condition: 'not_moving', last_progress_at: NOW / 1000 - 90 }, left, NOW))
      .toBe('Not moving: the sender is there, nothing sent · last moved 2 min ago · Maya')
    expect(remoteUploadStuck({ ...base, condition: 'not_moving' })).toBe(true)
  })

  it('waiting, finalizing and retrying', () => {
    expect(remoteUploadLine({ ...base, condition: 'waiting' }, left, NOW)).toBe('Waiting for its turn · Maya')
    expect(remoteUploadLine({ ...base, condition: 'finalizing' }, left, NOW)).toBe('Finalizing · Maya')
    expect(remoteUploadLine({ ...base, condition: 'retrying' }, left, NOW)).toMatch(/^Reconnecting: the sender will try again · Maya/)
  })

  it('an older server, with no condition: as before', () => {
    expect(remoteUploadLine({ ...base, stalled: true }, left, NOW)).toBe('Stalled: the window sending it (Maya) stopped reporting')
    expect(remoteUploadStuck({ ...base, stalled: true })).toBe(true)
  })
})
