import { describe, it, expect } from 'vitest'
import { matchFiles, musicKey, nameScore, titleFromFile } from '../music-match'

const f = (name: string) => new File(['x'], name)

describe('music files to the AAF’s music (fork)', () => {
  it('ignores extension, subclip timecode and punctuation', () => {
    expect(musicKey('Love is in the air 05_04_49_04.wav')).toBe(musicKey('Love is in the air.wav'))
    expect(musicKey('10 - Jerskin Fendrix - Paris _ Poor Things')).toBe(musicKey('10 - Jerskin Fendrix - Paris | Poor Things.m4a'))
  })

  it('scores a different track number as close, a different take as no match', () => {
    expect(nameScore('07 - James Horner - Rampage Through Town.mp3', ['05 - James Horner - Rampage Through Town'])).toBeGreaterThan(0.9)
    expect(nameScore('DDD theme warm.wav', ['DDD theme try1.wav'])).toBeLessThan(0.9)
  })

  it('takes each piece of music once, best fit first', () => {
    const targets = [
      { id: 'a', names: ['DDD theme try1.wav'] },
      { id: 'b', names: ['DDD theme warm.wav'] },
      { id: 'c', names: ['Randy Newman - The Sunglasses'] },
    ]
    const m = matchFiles([f('DDD theme warm.wav'), f('DDD theme try1.wav'), f('Randy Newman - The Sunglasses.mp3'), f('unknown.wav')], targets)
    expect(m.map((x) => x.target)).toEqual(['b', 'a', 'c', null])
  })

  it('titles a new file without its number or extension', () => {
    expect(titleFromFile('03 - Main Title.mp3')).toBe('Main Title')
  })
})
