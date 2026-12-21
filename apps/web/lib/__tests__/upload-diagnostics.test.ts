/** Upload diagnostics (fork): a readable timeline, never an address or a credential. */
import { describe, it, expect, beforeEach } from 'vitest'
import { __diagnosticsState, __resetDiagnostics, diag, diagTab, diagnosticsText } from '@/lib/upload-diagnostics'

beforeEach(() => __resetDiagnostics())

describe('upload diagnostics', () => {
  it('records each upload and the window, readable as text', () => {
    diag('r1', 'queued', undefined, { name: 'NL104_longplay.mov', size: 123, versionId: 'v-1' })
    diag('r1', 'started')
    diag('r1', 'speed', { bytes: 10, bps: 5, hidden: true, native_awake: true })
    diagTab('sleep')
    diagTab('wake')
    const text = diagnosticsText()
    expect(text).toContain('NL104_longplay.mov (123 bytes, version v-1)')
    expect(text).toMatch(/queued[\s\S]*started[\s\S]*speed {2}bytes=10 bps=5 hidden=true native_awake=true/)
    expect(text).toMatch(/sleep[\s\S]*wake/)
  })

  it('drops anything that looks like an address, a signature or a token', () => {
    diag('r1', 'retry', {
      url: 'https://storage.example/raw/x?X-Amz-Signature=abc',
      sig: 'X-Amz-Credential=…',
      why: 'Bearer eyJ…',
      attempt: 3,
      note: 'Part 4 failed: no progress for 90 s',
    })
    const d = __diagnosticsState().uploads[0].events[0].d!
    expect(d).toEqual({ attempt: 3, note: 'Part 4 failed: no progress for 90 s' })
    expect(diagnosticsText()).not.toMatch(/https?:|Amz|Bearer/)
  })

  it('keeps the last 20 uploads and 300 events each', () => {
    for (let i = 0; i < 25; i++) diag(`r${i}`, 'queued')
    for (let i = 0; i < 320; i++) diag('r24', 'speed', { bytes: i })
    const s = __diagnosticsState()
    expect(s.uploads).toHaveLength(20)
    expect(s.uploads.at(-1)!.events).toHaveLength(300)
    expect(s.uploads.at(-1)!.events.at(-1)!.d).toEqual({ bytes: 319 })
  })
})
