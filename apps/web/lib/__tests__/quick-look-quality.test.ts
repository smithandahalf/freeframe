import { describe, it, expect } from 'vitest'
import { openingMaster } from '../hls-master'
import { parseMaster, pickVariant, rungMaster } from '../quick-look-quality'

const MASTER = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"
processed/abc/hls/360p/playlist.m3u8?token=t
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
processed/abc/hls/1080p/playlist.m3u8?token=t
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720
processed/abc/hls/720p/playlist.m3u8?token=t
`
const BASE = 'https://api.example/stream/hls/master.m3u8?token=t'

describe('quick look quality (fork)', () => {
  const v = parseMaster(MASTER, BASE)
  it('lists the rungs best first, with their own playlists', () => {
    expect(v.map((x) => x.height)).toEqual([1080, 720, 360])
    expect(v[0].url).toBe('https://api.example/stream/hls/processed/abc/hls/1080p/playlist.m3u8?token=t')
  })
  it('picks the best, a height or the nearest below, or none for Auto', () => {
    expect(pickVariant(v, 'best')?.height).toBe(1080)
    expect(pickVariant(v, '720')?.height).toBe(720)
    expect(pickVariant(v, '900')?.height).toBe(720)
    expect(pickVariant(v, '240')?.height).toBe(360)
    expect(pickVariant(v, 'auto')).toBeNull()
  })
  it('finds them when the master is at a path on this server (/api), as in production', () => {
    const at = parseMaster(MASTER, '/api/stream/hls/master.m3u8?token=t')
    expect(at.map((x) => x.height)).toEqual([1080, 720, 360])
    expect(at[0].url).toBe(`${window.location.origin}/api/stream/hls/processed/abc/hls/1080p/playlist.m3u8?token=t`)
    expect(pickVariant(at, 'best')?.height).toBe(1080)
  })
  it("gives Safari's own player a master of that rung alone, opened at the shot", () => {
    const top = pickVariant(v, 'best')!
    const m = openingMaster(rungMaster(top), BASE, 12.5, null)!
    expect(m).toContain('#EXT-X-START:TIME-OFFSET=12.500000,PRECISE=YES')
    expect(parseMaster(m, BASE).map((x) => x.url)).toEqual([top.url])
  })
  it('names a portrait rung by its short side', () => {
    const p = parseMaster('#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1080x1920\na.m3u8\n', BASE)
    expect(p[0].height).toBe(1080)
  })
})
