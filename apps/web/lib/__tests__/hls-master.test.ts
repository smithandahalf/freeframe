import { describe, expect, it } from 'vitest'
import { openingMaster, parseMaster, qualityLabel, variantForPicture } from '@/lib/hls-master'

// As the API's HLS proxy serves our ladder: relative rendition playlists with the token.
const MASTER = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-STREAM-INF:BANDWIDTH=15000000,AVERAGE-BANDWIDTH=9000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
1080p/playlist.m3u8?token=abc

#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"
720p/playlist.m3u8?token=abc
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=640x360
https://cdn.example/360p/playlist.m3u8
`

describe('parseMaster', () => {
  it('lists each rendition with its playlist resolved against the master', () => {
    const v = parseMaster(MASTER, 'https://review.example/stream/hls/master.m3u8?token=abc')
    expect(v).toEqual([
      { url: 'https://review.example/stream/hls/1080p/playlist.m3u8?token=abc', bandwidth: 15000000, width: 1920, height: 1080 },
      { url: 'https://review.example/stream/hls/720p/playlist.m3u8?token=abc', bandwidth: 6000000, width: 1280, height: 720 },
      { url: 'https://cdn.example/360p/playlist.m3u8', bandwidth: 1500000, width: 640, height: 360 },
    ])
  })

  it('reads attributes inside quoted lists without confusing them', () => {
    const v = parseMaster('#EXTM3U\n#EXT-X-STREAM-INF:CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=1280x720,BANDWIDTH=6000000\nv.m3u8\n', 'https://a.example/m.m3u8')
    expect(v[0]).toMatchObject({ width: 1280, height: 720, bandwidth: 6000000 })
  })

  it('has no renditions for a media playlist, an empty body or something else', () => {
    expect(parseMaster('#EXTM3U\n#EXTINF:2.0,\nseg0.m4s\n#EXT-X-ENDLIST\n', 'https://a.example/p.m3u8')).toEqual([])
    expect(parseMaster('', 'https://a.example/p.m3u8')).toEqual([])
    expect(parseMaster('<html>', 'https://a.example/p.m3u8')).toEqual([])
  })

  it('keeps a rendition with no RESOLUTION, sized 0', () => {
    expect(parseMaster('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=128000\naudio.m3u8\n', 'https://a.example/m.m3u8')).toEqual([
      { url: 'https://a.example/audio.m3u8', bandwidth: 128000, width: 0, height: 0 },
    ])
  })
})

describe('qualityLabel', () => {
  it('names a rung by its short side', () => {
    expect(qualityLabel(1920, 1080, 0)).toBe('1080p')
    expect(qualityLabel(1080, 1920, 0)).toBe('1080p')
    expect(qualityLabel(0, 0, 128000)).toBe('128kbps')
  })
})

describe('variantForPicture', () => {
  const v = parseMaster(MASTER, 'https://review.example/stream/hls/master.m3u8')
  it('names the rendition whose size the picture has', () => {
    expect(variantForPicture(v, 1280, 720)).toBe(1)
  })
  it('says nothing when it cannot be told for certain', () => {
    expect(variantForPicture(v, 0, 0)).toBe(-1)
    expect(variantForPicture(v, 1440, 1080)).toBe(-1)
    const twins = [...v, { ...v[1], url: 'x' }]
    expect(variantForPicture(twins, 1280, 720)).toBe(-1)
  })
})

describe('openingMaster', () => {
  const URL_ = 'https://nas.test/api/stream/hls/master.m3u8?token=t'
  const M = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
0/playlist.m3u8?token=t

#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720
1/playlist.m3u8?token=t
`
  it('opens at the place, with every address absolute', () => {
    expect(openingMaster(M, URL_, 983.8958333333, null)).toBe(`#EXTM3U
#EXT-X-VERSION:7
#EXT-X-START:TIME-OFFSET=983.895833,PRECISE=YES
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
https://nas.test/api/stream/hls/0/playlist.m3u8?token=t
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720
https://nas.test/api/stream/hls/1/playlist.m3u8?token=t
`)
  })
  it('puts the rendition last shown first, and opens at the start without a place', () => {
    const out = openingMaster(M, URL_, null, 720)!
    expect(out).not.toContain('EXT-X-START')
    expect(out.indexOf('1280x720')).toBeLessThan(out.indexOf('1920x1080'))
    expect(parseMaster(out, URL_).map((v) => v.height)).toEqual([720, 1080])
  })
  it('leaves a playlist it cannot rewrite for certain alone', () => {
    expect(openingMaster('#EXTM3U\n#EXTINF:2,\nseg.m4s\n', URL_, 5, null)).toBeNull()
    expect(openingMaster(M.replace('#EXT-X-VERSION:7', '#EXT-X-MEDIA:TYPE=AUDIO,URI="a.m3u8"'), URL_, 5, null)).toBeNull()
  })
})
