import { describe, expect, it } from 'vitest'
import { previewDrag, previewTime } from '../quick-look-seek'

function setup() {
  const video = Object.assign(new EventTarget(), { seeking: false })
  const times: number[] = []
  const drag = previewDrag(video as HTMLVideoElement, (t) => {
    video.seeking = true
    times.push(t)
  })
  const settle = () => {
    video.seeking = false
    video.dispatchEvent(new Event('seeked'))
  }
  return { drag, times, settle }
}

describe('Quick Look scrubbing', () => {
  it('discards intermediate requests and drains the last one while held', () => {
    const { drag, times, settle } = setup()
    drag.move(1)
    drag.move(8)
    drag.move(3)
    expect(times).toEqual([1])
    settle()
    drag.move(3)
    settle()
    drag.finish(true)
    expect(times).toEqual([1, 3])
  })

  it('commits on release even if the first seek is still busy', () => {
    const { drag, times, settle } = setup()
    drag.move(2)
    drag.move(5)
    drag.finish(true)
    expect(times).toEqual([2, 5])
    settle()
    expect(times).toEqual([2, 5])
  })

  it('drops the old request on a shot change', () => {
    const { drag, times, settle } = setup()
    drag.move(5)
    drag.move(9)
    drag.finish(false)
    settle()
    expect(times).toEqual([5])
  })

  it('lands inside the final frame at the exclusive Out point', () => {
    const f = 1001 / 24000
    expect(previewTime(100 * f, 100 * f, f)).toBeCloseTo(99.5 * f, 8)
    expect(previewTime(5 * f, 100 * f, f)).toBeCloseTo(5.5 * f, 8)
  })
})
