import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, expect, it, vi } from 'vitest'
import type { TranscriptSegment } from '@/lib/transcripts'
import { SmartCleanup } from '../smart-cleanup'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get, post }, ApiError: class extends Error {} }))

const key = '/assets/film/versions/cut/transcript'
const lines = (count: number) => Array.from({ length: count }, (_, i) => ({ start: i, end: i + 1, text: 'Line ' + i }))
const transcript = (segments: TranscriptSegment[]) => ({ status: 'ready', segments })
const saved = vi.fn()
function Panel({ initial }: { initial: TranscriptSegment[] }) {
  const [segments, update] = useState(initial)
  return <SmartCleanup transcriptKey={key} segments={segments} scriptAssetIds={[]} onSeek={vi.fn()}
    onApplied={result => { saved(result); update(result.segments) }} />
}

function open(original: TranscriptSegment[], speakerCount: number, current = original, id = 'first') {
  const suggestions = original.map((line, i) => ({
    ...line, i, confidence: 1, reason: 'Test', speaker: i < speakerCount ? 'Actor' : null, remove: i >= speakerCount,
  }))
  const fallback = {
    '/ai/status': { enabled: true, model: 'test', month: { usd: 0, calls: 0 } },
    [key + '/smart-cleanup']: { status: 'ready', job: id, suggestions, segment_count: original.length },
  }
  return render(<SWRConfig value={{ provider: () => new Map(), fallback, revalidateOnMount: false }}>
    <Panel initial={current} />
  </SWRConfig>)
}

function applyAll(count: number) {
  for (const label of ['Review', 'All', 'Apply ' + count]) fireEvent.click(screen.getByText(label))
}

beforeEach(() => {
  sessionStorage.clear()
  saved.mockReset()
  get.mockReset()
  post.mockReset()
})

it('confirms only saved edits and retires this run across reloads', async () => {
  const original = lines(572)
  const assigned = original.map((line, i) => i < 490 ? { ...line, speaker: 'Actor', speaker_manual: true } : line)
  const remaining = assigned.slice(0, 490)
  get.mockResolvedValueOnce(transcript(original))
  post.mockResolvedValueOnce(transcript(assigned)).mockResolvedValueOnce(transcript(remaining))
  const panel = open(original, 490)
  applyAll(572)
  const message = 'Saved 490 speaker assignments and removed 82 lines.'
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(post).toHaveBeenCalledTimes(2)
  expect(saved).toHaveBeenCalledWith(transcript(remaining))
  expect(screen.queryByText(/transcript changed/)).toBeNull()
  panel.unmount()
  const reloaded = open(original, 490, remaining)
  expect(screen.getByText(message)).toBeInTheDocument()
  expect(screen.queryByText('Review')).toBeNull()
  reloaded.unmount()
  open(remaining, 0, remaining, 'second')
  expect(screen.getByText('Review')).toBeInTheDocument()
  expect(screen.queryByText(message)).toBeNull()
}, 15000)

it.each([[lines(2)], [lines(3).reverse()]])('clears suggestions for a different transcript without posting', (rows) => {
  open(lines(3), 2, rows)
  expect(screen.getByText(/Earlier suggestions cleared/)).toBeInTheDocument()
  expect(screen.getByText('Run again')).toBeInTheDocument()
  expect(screen.queryByText('Review')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('checks for a same-length replacement just before writing', async () => {
  const original = lines(2)
  get.mockResolvedValueOnce(transcript([original[0], { ...original[1], text: 'New' }]))
  open(original, 1)
  applyAll(2)
  expect(await screen.findByRole('alert')).toHaveTextContent('No changes saved')
  expect(post).not.toHaveBeenCalled()
})

it('reconciles a partial save without offering confirmed speaker changes twice', async () => {
  const original = lines(3)
  const partial = transcript([{ ...original[0], speaker: 'Actor', speaker_manual: true }, ...original.slice(1)])
  get.mockResolvedValueOnce(transcript(original)).mockResolvedValueOnce(partial)
  post.mockResolvedValueOnce(partial).mockRejectedValueOnce(new Error('timeout'))
  open(original, 1)
  applyAll(3)
  expect(await screen.findByRole('alert')).toHaveTextContent('Confirmed 1 speaker assignment')
  expect(saved).toHaveBeenCalledWith(partial)
  expect(screen.getByText('Apply 2')).toBeInTheDocument()
  expect(screen.queryByText(/^Saved/)).toBeNull()
})

it('counts only checked lines and accepts the server’s 300-character preview', async () => {
  const original = lines(2)
  original[0].text = '🟠'.repeat(300)
  const current = [{ ...original[0], text: original[0].text + ' ending' }, original[1]]
  get.mockResolvedValueOnce(transcript(current))
  post.mockResolvedValueOnce(transcript([{ ...current[0], speaker: 'Actor' }, current[1]]))
  open(original, 1, current)
  fireEvent.click(screen.getByText('Review'))
  fireEvent.click(screen.getAllByRole('checkbox')[0])
  fireEvent.click(screen.getByText('Apply 1'))
  expect(await screen.findByText('Saved 1 speaker assignment.')).toBeInTheDocument()
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith(key + '/segments/speaker', { indexes: [0], speaker: 'Actor', expect_count: 2 })
})

it('confirms a removal even when the last line disappears', async () => {
  const original = lines(1)
  get.mockResolvedValueOnce(transcript(original))
  post.mockResolvedValueOnce(transcript([]))
  open(original, 0)
  applyAll(1)
  expect(await screen.findByText('Removed 1 line.')).toBeInTheDocument()
  expect(screen.getByText('Run again')).toBeDisabled()
})

it('floats over the transcript and keeps checked suggestions when closed', () => {
  const panel = open(lines(2),1)
  fireEvent.click(screen.getByText('Review'))
  const floating = screen.getByRole('dialog', {name:'Smart cleanup suggestions'})
  expect(panel.container.contains(floating)).toBe(false)
  fireEvent.click(screen.getByText('All'))
  fireEvent.click(screen.getByLabelText('Close suggestions'))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByText('Review'))
  expect(screen.getByText('Apply 2')).toBeEnabled()
})
