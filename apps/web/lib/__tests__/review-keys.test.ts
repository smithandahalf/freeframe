// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { keepsArrows, reviewArrow, type ReviewTab } from '../review-keys'

const key = (k: string, mods: Partial<{ altKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}, target: EventTarget | null = document.body) => ({
  key: k,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  target,
  ...mods,
})
const on = (tab: ReviewTab, compare = false) => ({ tab, compare })

describe('what up and down mean on the review page', () => {
  it('Comments and Fields: previous and next file, as before', () => {
    expect(reviewArrow(key('ArrowDown'), on('comments'))).toEqual({ kind: 'file', dir: 1 })
    expect(reviewArrow(key('ArrowUp'), on('fields'))).toEqual({ kind: 'file', dir: -1 })
  })

  it('Transcript, Cues and VFX: the panel, never another file', () => {
    for (const tab of ['transcript', 'cues', 'vfx'] as const) {
      expect(reviewArrow(key('ArrowDown'), on(tab))).toEqual({ kind: 'panel', dir: 1 })
      expect(reviewArrow(key('ArrowUp'), on(tab))).toEqual({ kind: 'panel', dir: -1 })
    }
  })

  it('Option/Alt + arrows: the file, whatever panel', () => {
    for (const tab of ['comments', 'transcript', 'cues', 'vfx'] as const) {
      expect(reviewArrow(key('ArrowDown', { altKey: true }), on(tab))).toEqual({ kind: 'file', dir: 1 })
    }
  })

  it('other keys and comparison mode are left alone', () => {
    expect(reviewArrow(key('ArrowLeft'), on('cues'))).toBeNull()
    expect(reviewArrow(key(' '), on('cues'))).toBeNull()
    expect(reviewArrow(key('ArrowDown'), on('cues', true))).toBeNull()
    expect(reviewArrow(key('ArrowDown', { metaKey: true }), on('vfx'))).toBeNull()
  })

  it('typing, lists, menus and dialogs keep their arrows', () => {
    const make = (html: string) => {
      const d = document.createElement('div')
      d.innerHTML = html
      document.body.appendChild(d)
      return d.querySelector('[data-t]')!
    }
    const targets = [
      make('<input data-t />'),
      make('<textarea data-t></textarea>'),
      make('<select data-t><option>a</option></select>'),
      make('<div contenteditable="true"><span data-t>x</span></div>'),
      make('<div role="menu"><button data-t>x</button></div>'),
      make('<div role="dialog"><button data-t>x</button></div>'),
      make('<div role="listbox"><div data-t>x</div></div>'),
      make('<input type="range" data-t />'),
    ]
    for (const t of targets) {
      expect(keepsArrows(t)).toBe(true)
      expect(reviewArrow(key('ArrowDown', {}, t), on('cues'))).toBeNull()
      expect(reviewArrow(key('ArrowDown', { altKey: true }, t), on('comments'))).toBeNull()
    }
    // A plain button (a row, the video) doesn't.
    expect(keepsArrows(make('<button data-t>row</button>'))).toBe(false)
  })
})
