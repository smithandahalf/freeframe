/**
 * A realistic FreeFrame project for the review interface tests (fork):
 * the real web app, with the API's answers served from here.
 *
 * "Northern Lights", episode 104, director's cut:
 *   v1  first assembly (no AAF)
 *   v2  director's cut, AAF imported (an older cut, c2)
 *   v3  director's cut, AAF imported: the current cut (c3)
 *   v4  newest upload, no AAF yet (or still processing, by option)
 * Every version plays the 23.976 frame-numbered test clip, so the frame
 * on screen can be read back from the picture. The cut starts at
 * 01:00:00:00; the first entries of every list fall inside the clip (its
 * 240 frames), the rest later in the film, as on a real cut.
 *
 * Reusable: build a world with options, call `serveApi(page, world)`, and
 * every request to the API comes here; anything not handled answers 404
 * and is logged (`world.unhandled`), so a new screen's needs show up.
 */
import type { Page, Route } from '@playwright/test'

export const API = process.env.E2E_API_URL ?? 'http://localhost:8000'
export const APP = process.env.E2E_BASE_URL ?? 'http://localhost:3000'
export const CLIP = `${APP}${process.env.WORKSPACE_PREFIX ?? ""}/harness/frames.m3u8`

export const FPS = 24000 / 1001
export const START = 86400 // 01:00:00:00 at 24
export const P = 'p-northern-lights'
export const A = 'a-nl104-dircut'
export const ME = 'u-maya'

const iso = (d: string) => `2026-12-${d}T10:00:00Z`

export interface WorldOptions {
  /** Optional test stream for the main cut, e.g. a rendition without B-frames. */
  clip?: string
  trackerFilters?: boolean
  /** The newest upload (v4) is still processing. */
  changeRows?: number
  linkedMap?: boolean
  mapFrames?: number
  withPeer?: boolean
  v4Processing?: boolean
  /** The version set as current, if not the newest ready one. */
  pinned?: 'v3' | null
}

export function makeWorld(opts: WorldOptions = {}) {
  const user = {
    id: ME, email: 'maya@northernlights.film', name: 'Maya Lindqvist', avatar_url: null, avatar_color: '#5b8def',
    status: 'active', is_superadmin: false, email_verified: true, preferences: {}, created_at: iso('01'), deleted_at: null,
  }
  const people = [
    { id: ME, name: 'Maya Lindqvist' },
    { id: 'u-jon', name: 'Jon Ferreira' },
    { id: 'u-ana', name: 'Ana Okafor' },
  ]
  const project = {
    id: P, name: 'Northern Lights', description: 'Season 1', created_by: ME, project_type: 'team', created_at: iso('01'),
    deleted_at: null, asset_count: 14, member_count: 3, role: 'owner',
  }
  const version = (n: number, status: string, day: string) => ({
    id: `v${n}`, asset_id: A, version_number: n, processing_status: status, created_by: ME, created_at: iso(day), deleted_at: null,
    files: [], is_current: false,
  })
  const versions = [
    version(1, 'ready', '02'),
    version(2, 'ready', '06'),
    version(3, 'ready', '11'),
    version(4, opts.v4Processing ? 'processing' : 'ready', '18'),
  ]
  const currentId = opts.pinned ?? (opts.v4Processing ? 'v3' : 'v4')
  for (const v of versions) v.is_current = v.id === currentId
  const asset = {
    id: A, project_id: P, name: 'NL_104_Directors_Cut.mov', description: null, asset_type: 'video', status: 'in_review',
    rating: null, assignee_id: null, folder_id: null, due_date: null, keywords: [], created_by: ME, created_at: iso('02'),
    updated_at: iso('18'), deleted_at: null, comment_count: 6, thumbnail_url: null,
    latest_version: versions[3],
  }

  // ── The cut (c3, v3) ─────────────────────────────────────────────────
  const tcFrames = (f: number) => START + f
  const imp = (version_id: string, version_number: number, file: string) => ({
    file_name: file, sequence_name: 'NL_104_DC', fps: FPS, start_frame: START, reels: [{ reel: 1, frame: START }],
    tracks: [
      { name: 'V1', kind: 'picture', muted: false, clips: 412, music: false, vfx: true },
      { name: 'A5', kind: 'sound', muted: false, clips: 38, music: true, vfx: false },
    ],
    cut_points: Array.from({length:24},(_,i)=>tcFrames(i*9)),
    cut_clips: Array.from({length:24},(_,i)=>`A012C${100+i}_230611_R2KD`),
    frame_offset: 0, shot_count: 412, updated_at: iso('11'), version_id, version_number,
    newest_version_id: 'v4', newest_version_number: 4, newer_video_without_aaf: version_id === 'v3',
    opticals: {
      rows: [
        { track: 'V1', in: tcFrames(30), out: tcFrames(54), kind: 'effect', clip: 'A012C004_230611_R2KD', src: 1203440, src_fps: 23.976, fx: [{ name: 'Timewarp', label: 'Speed 50%', settings: 'Frame blend', keyframed: false }] },
        { track: 'V1', in: tcFrames(96), out: tcFrames(120), kind: 'effect', clip: 'B004C011_230612_R1PN', src: 1810220, src_fps: 23.976, fx: [{ name: 'Resize', label: 'Resize 112%', settings: 'Position −84, +12', keyframed: false }] },
        { track: 'V1', in: tcFrames(140), out: tcFrames(141), kind: 'transition', clip: 'Dissolve', fx: [{ name: 'Dissolve', label: 'Dissolve', settings: '12 frames', keyframed: false }] },
        { track: 'V2', in: tcFrames(160), out: tcFrames(196), kind: 'effect', clip: 'A019C002_230614_R2KD', src: 2204410, src_fps: 23.976, fx: [{ name: 'Flop', label: 'Flop', settings: '', keyframed: false }] },
        { track: 'V1', in: tcFrames(1200), out: tcFrames(1296), kind: 'vfx', clip: 'NL104_030_010_comp_v007', fx: [{ name: 'VFX', label: 'VFX shot', settings: 'Ice crack FX sim', keyframed: false }] },
      ],
      standard_framing: 'Centre cut 2.39:1', standard_count: 388,
    },
  })
  const cueNames: [string, string, number, number, string, string][] = [
    ['1M1', 'Aurora Main Title', 12, 70, 'Main title', 'Hildur Sørensen'],
    ['1M2', 'Ice Road', 84, 140, 'BI', 'Hildur Sørensen'],
    ['1M3', 'Lantern (Source)', 96, 120, 'Source', 'The Fjord Lights'],
    ['1M4', 'Snowblind', 150, 236, 'BU', 'Hildur Sørensen'],
    ['1M5', 'Kitchen Radio', 180, 190, 'Source', 'Mette & the Tides'],
    ['2M1', 'Below Zero', 900, 1610, 'BI', 'Hildur Sørensen'],
    ['2M2', 'Northbound', 2100, 2880, 'BU', 'Hildur Sørensen'],
    ['2M3', 'Ferry Horn (Source)', 3300, 3390, 'Source', 'Library: Arctic Ambience'],
    ['3M1', 'What the Ice Keeps', 4400, 5620, 'BI', 'Hildur Sørensen'],
    ['3M2', 'Dance Hall', 6100, 6840, 'Visual vocal', 'Mette & the Tides'],
    ['3M3', 'Static', 7200, 7330, 'BI', 'Hildur Sørensen'],
    ['4M1', 'Midnight Sun', 8800, 10120, 'BU', 'Hildur Sørensen'],
    ['4M2', 'Long Way Home', 11500, 12980, 'BI', 'Hildur Sørensen'],
    ['5M1', 'Aurora (End Credits)', 14200, 16880, 'End credits', 'Hildur Sørensen'],
  ]
  const cues = cueNames.map(([n, title, a, b, usage, composer], i) => ({
    id: `cue-${n}`, cue_number: n, reel: 1, source_name: `${n}_${title.replace(/\W+/g, '_')}_v3.wav`, record_in: tcFrames(a),
    record_out: tcFrames(b), usage, scene: i < 5 ? 'Sc 4 — Ice road at dawn' : '', notes: '', needs_review: false, hidden: false,
    title, composer, publisher: 'Polar Night Music', pro: 'STIM', license_status: i % 3 === 0 ? 'Cleared' : 'Pending',
  }))
  const shotNames: [string, number, number, string, string, string][] = [
    ['NL104_010_010', 18, 60, 'Sky replacement, aurora build', 'In progress', 'Frostbite VFX'],
    ['NL104_010_020', 72, 110, 'Breath fog enhance', 'Approved', 'In-house'],
    ['NL104_020_010', 96, 132, 'Truck window reflection cleanup', 'Pending', 'Frostbite VFX'],
    ['NL104_020_020', 140, 200, 'Snow drift extension, set ext.', 'In progress', 'Nordlys Digital'],
    ['NL104_020_030', 160, 176, 'Boom removal', 'Final', 'In-house'],
    ['NL104_030_010', 1200, 1296, 'Ice crack FX sim', 'In progress', 'Nordlys Digital'],
    ['NL104_030_020', 1400, 1480, 'Lantern flare comp', 'Pending', 'Frostbite VFX'],
    ['NL104_040_010', 3100, 3260, 'Ferry wake, CG water', 'Bid', 'Nordlys Digital'],
    ['NL104_040_020', 3500, 3540, 'Screen insert, radar', 'Approved', 'In-house'],
    ['NL104_050_010', 5200, 5400, 'Aurora, hero wide', 'In progress', 'Frostbite VFX'],
    ['NL104_050_020', 5600, 5660, 'Paint out crew reflection', 'Final', 'In-house'],
    ['NL104_060_010', 9000, 9240, 'Blizzard atmos, full CG', 'Bid', 'Nordlys Digital'],
  ]
  const shots = shotNames.map(([id, a, b, description, status, vendor]) => ({
    key: id, shot_id: id, label: id, reel: 1, record_in: tcFrames(a), record_out: tcFrames(b), description, status, vendor,
    due_date: '2027-01-15', notes: '', hidden: false, handles: 8,
  }))
  const cutInfo = (id: string, version_id: string, version_number: number, current: boolean, file: string, day: string) => ({
    id, asset_id: A, asset_name: 'NL_104_Directors_Cut', version_id, file_name: file, sequence_name: 'NL_104_DC',
    created_at: iso(day), shot_count: 412, music_count: 14, version_name: 'NL_104_Directors_Cut', version_number, current,
  })
  const cuts = [
    cutInfo('c3', 'v3', 3, true, 'NL_104_DC_v3.aaf', '11'),
    cutInfo('c2', 'v2', 2, false, 'NL_104_DC_v2.aaf', '06'),
  ]
  const comparison = (name: string) => opts.trackerFilters ? {
    compare: { snapshot_id: 'c3', mode: 'chosen', to: 'c2' },
    changes: { since: cuts[1], items: { [name]: { kind: 'new', delta: 0 } },
      unchanged: 11, removed: [{name: 'Previous entry', frames: 36}] },
  } : {}
  const sheet = (cut: (typeof cuts)[number] | null, vid: string, vn: number, file: string) => ({
    ...comparison(cues[0].source_name),
    import: imp(vid, vn, file), cues: opts.trackerFilters ? cues.map((row,i) => ({...row,reel:i<5?1:2})) : cues, hidden: [], ...(cut ? { cut } : {}),
  })
  const vfx = (cut: (typeof cuts)[number] | null, vid: string, vn: number, file: string) => ({
    ...comparison(shots[0].shot_id),
    import: imp(vid, vn, file), shots: opts.trackerFilters ? shots.map((row,i) => ({...row,reel:i<5?1:2})) : shots, columns: [], handles: 8, has_picture: true, ...(cut ? { cut } : {}),
  })

  // ── Transcript (any version: it's the version's own) ────────────────
  const lines: [number, number, string, string][] = [
    [0.4, 2.1, 'ASTRID', 'You said the road would hold until March.'],
    [2.3, 3.6, 'NILS', "It held last year. Didn't it?"],
    [3.8, 5.2, 'ASTRID', 'Last year we weren’t carrying the generator.'],
    [5.4, 6.9, 'NILS', 'Then we go slow. We keep to the markers.'],
    [7.1, 8.3, 'ASTRID', 'And if the markers are gone?'],
    [8.5, 9.8, 'NILS', 'Then you tell me where the ice sings.'],
    [41.2, 44.0, 'RADIO (V.O.)', '…ferry suspended until further notice, repeat, suspended…'],
    [46.5, 48.9, 'ASTRID', 'There’s the lantern. Someone’s at the station.'],
    [52.0, 54.6, 'NILS', 'Nobody’s been at the station since Ingrid left.'],
    [61.3, 64.0, 'INGRID', 'You’re late. I kept the stove going for you.'],
    [66.8, 69.5, 'ASTRID', 'We came the long way. The short way cracked.'],
    [72.0, 75.4, 'INGRID', 'Then you heard it too. The singing under the ice.'],
    [79.9, 82.2, 'NILS', 'It’s just the cold. It’s always just the cold.'],
    [86.0, 89.7, 'INGRID', 'My father said that. Right up until the night it took the truck.'],
  ]
  const transcript = (vid: string) => ({
    enabled: true, status: 'ready', language: 'en', model: 'large-v3', error: null, updated_at: iso('12'),
    segments: lines.map(([start, end, speaker, text]) => ({ start, end, speaker, text })),
    speakers: ['ASTRID', 'NILS', 'INGRID', 'RADIO (V.O.)'], script_asset_ids: [], edited: false, version: vid,
  })

  // ── Comments ─────────────────────────────────────────────────────────
  const comment = (id: string, t: number, who: (typeof people)[number], body: string, vid = 'v3') => ({
    id, asset_id: A, version_id: vid, parent_id: null, author_id: who.id, guest_author_id: null, timecode_start: t,
    timecode_end: null, body, resolved: false, visibility: 'team', created_at: iso('12'), updated_at: iso('12'), deleted_at: null,
    author: { id: who.id, name: who.name, avatar_url: null, avatar_color: null }, reactions: [], replies: [], attachments: [],
    annotation: null,
  })
  const comments = [
    comment('k1', 1.2, people[1], 'Sky replacement reads too green here, can we warm it toward magenta at the top?'),
    comment('k2', 4.6, people[2], 'Lose two frames off the head of this cut, the turn reads late.'),
    comment('k3', 7.5, people[0], 'Music hits early. 1M4 should land on the cut to the wide.'),
    comment('k4', 8.9, people[1], 'Boom in frame top right, NL104_020_030.'),
  ]

  // ── Continuity: current build of v3, an older build of v2 ─────────────
  const crow = (key: string, number: string, heading: string, dn: string, start: number, end: number, status = 'in_cut') => ({
    key, script: 'NL_104_Shooting_Script', script_index: 0, seq: Number(number), number, heading, dn, page: Number(number) * 2,
    eighths: 12, characters: ['ASTRID', 'NILS'], action: '', status, replaces: null, start, end, edit: {}, was: null,
  })
  const continuityDoc = (vid: string, vn: number) => ({
    rows: [
      crow('s4', '4', 'EXT. ICE ROAD - DAWN', 'D', 0, 9.9),
      crow('s5', '5', 'INT. TRUCK CAB - DAWN', 'D', 10, 40),
      crow('s7', '7', 'EXT. FERRY STATION - DAY', 'D', 41, 60),
      crow('s8', '8', 'INT. STATION KITCHEN - DAY', 'D', 61, 95),
      crow('s9', '9', 'EXT. FROZEN LAKE - NIGHT', 'N', 96, 140, vn === 2 ? 'reshoot' : 'in_cut'),
    ],
    built_at: iso(vn === 3 ? '12' : '07'), scripts: [{ id: 'sc1', name: 'NL_104_Shooting_Script.pdf' }], version_id: vid,
    version_number: vn, can_build: true, missing: null, import: { fps: FPS, start_frame: START, reels: [{ reel: 1, frame: START }] },
    ai: false, compared_to: null, groups: [],
  })

  const adr = {
    lines: [
      { id: 'adr1', number: '104-001', t_in: 0.4, t_out: 2.1, character: 'ASTRID', actor: 'Liv Haugen', line: 'You said the road would hold until March.', reason: 'Wind noise', scene: '4', status: 'To record', priority: 'High', notes: '', thumb_t: 1 },
      { id: 'adr2', number: '104-002', t_in: 8.5, t_out: 9.8, character: 'NILS', actor: 'Erik Dahl', line: 'Then you tell me where the ice sings.', reason: 'Performance', scene: '4', status: 'Recorded', priority: 'Medium', notes: '', thumb_t: 9 },
    ],
    characters: ['ASTRID', 'NILS', 'INGRID'], actors: ['Liv Haugen', 'Erik Dahl', 'Sigrid Berg'], cast: { ASTRID: 'Liv Haugen', NILS: 'Erik Dahl', INGRID: 'Sigrid Berg' },
    reasons: ['Wind noise', 'Performance', 'Line change'], statuses: ['To record', 'Recorded', 'Approved'], priorities: ['High', 'Medium', 'Low'],
  }

  return {
    opts, user, people, project, versions, asset, cuts, comments, transcript, continuityDoc, adr,
    sheet, vfx,
    /** Every request seen, and the API paths nothing here answered. */
    requests: [] as string[],
    unhandled: [] as string[],
    /** Writes: none expected (the project's current cut must not change). */
    writes: [] as string[],
  }
}

export type World = ReturnType<typeof makeWorld>

function b64url(s: string) {
  return Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}
/** A token the app can read the account from (it never checks the signature). */
export const TOKEN = `${b64url('{"alg":"HS256","typ":"JWT"}')}.${b64url(JSON.stringify({ sub: ME, exp: 4102444800, type: 'access' }))}.sig`

/** Answers for the API, by path. */
function answer(w: World, method: string, path: string, q: URLSearchParams): unknown | undefined {
  const versionOf = (id: string | null) => w.versions.find((v) => v.id === id)
  if (method !== 'GET') {
    if (path === '/auth/refresh') return { access_token: TOKEN, token_type: 'bearer' }
    w.writes.push(`${method} ${path}`)
    if (path.endsWith('/presence') || path.includes('/views') || path.includes('/seen')) return {}
    return undefined
  }
  const alternate = {...w.versions[0], id:'peer-v1', asset_id:'alternate'}
  const peer = {...w.asset, name:'Alternate cut.mov', id:'alternate', latest_version:alternate}
  switch (path) {
    case '/setup/status': return { needs_setup: false }
    case '/auth/me': return w.user
    case '/projects': return [w.project]
    case `/projects/${P}`: return w.project
    case `/projects/${P}/members`:
      return w.people.map((p, i) => ({ id: `m${i}`, project_id: P, user_id: p.id, role: i === 0 ? 'owner' : 'editor', invited_by: null, invited_at: null, deleted_at: null, user: { id: p.id, name: p.name, email: `${p.name.split(' ')[0].toLowerCase()}@northernlights.film`, avatar_url: null, avatar_color: null } }))
    case `/projects/${P}/folder-tree`: return []
    case `/projects/${P}/assets`: return w.opts.withPeer ? [w.asset,peer] : [w.asset]
    case '/assets/alternate': return peer
    case '/assets/alternate/versions': return [alternate]
    case '/assets/alternate/comments': return []
    case '/assets/alternate/stream': return {url:CLIP, version_id:alternate.id}
    case `/assets/${A}/cut-diff`: return {
      from:{...w.cuts[1],fps:FPS,start_frame:START,frame_offset:0},
      to:{...w.cuts[0],fps:FPS,start_frame:START,frame_offset:0},
      counts:{unchanged:1,added:w.opts.changeRows ?? 0},missing:[],
      changes:Array.from({length:w.opts.changeRows ?? 0}, (_,i) => ({
        kind:'added', at:START+i*3, old:null, head:0, tail:0, length:3, shift:0,
        vfx:[], music:[], new:{rec_in:START+i*3, rec_out:START+i*3+3, clip:'Shot '+i, tape:'R1', file:'',
          src_in:i*3, src_out:i*3+3, src_fps:FPS, track:'V1', speed:1, effects:[], layered:false},
      })),sync:[[START,START+(w.opts.mapFrames ?? 240),START]],
      map:w.opts.linkedMap ? {
        old:{span:[START,START+(w.opts.mapFrames ?? 220)],cuts:[START,START+80],shots:[]},
        new:{span:[START,START+(w.opts.mapFrames ?? 240)],cuts:[START,START+100],shots:[]},
      } : undefined
    }
    case `/projects/${P}/edit-history`: return w.cuts
    case `/projects/${P}/screenplays`: return []
    case `/assets/${A}`: return w.asset
    case `/assets/${A}/versions`: return w.versions
    case `/assets/${A}/deleted-versions`: return []
    case `/assets/${A}/comments`: return w.comments
    case `/assets/${A}/stream`: {
      const v = versionOf(q.get('version_id')) ?? w.asset.latest_version
      if (v && v.processing_status !== 'ready') return undefined
      return { url: w.opts.clip ?? CLIP, thumbnail_url: null, version_id: v?.id }
    }
    case `/assets/${A}/picture-sync`: return {state:'done',frames:0,agreed:20,checked:20}
    case `/assets/${A}/verdicts`: return []
    case `/assets/${A}/cue-sheet`: return w.sheet(null, 'v3', 3, 'NL_104_DC_v3.aaf')
    case `/assets/${A}/vfx`: return w.vfx(null, 'v3', 3, 'NL_104_DC_v3.aaf')
    case `/assets/${A}/adr`: return q.get('cut') === 'c2' ? { ...w.adr, cut: w.cuts[1], read_only: true } : w.adr
    case `/assets/${A}/continuity/sheet`: return { rows: Array.from({length:12},(_,i)=>({
      id:'row'+i, start:i*0.8,end:(i+1)*0.8, number:String(i+1),int_ext:'INT',location:'Station',dn:'NIGHT',
      characters:['Astrid'],description:'Astrid waits for the train.',notes:'',script_key:null,by:{},
    })), shots: [], shots_from: 'aaf', cast: [], proposed_at: null, version_id: 'v3', duration: 10, timeline: {fps: 24, start_frame: 86400, offset:0}, has:{aaf:true,transcript:true,scripts:true},job:{},ai:false }
    case `/assets/${A}/conform`: return { checks: [], import: null }
    case `/assets/${A}/continuity/versions`: return { current: 'v3', history: [{ id: 'h2', version_number: 2 }] }
    case `/assets/${A}/continuity`: return w.continuityDoc('v3', 3)
    case `/assets/${A}/continuity/history`: return [{ id: 'h2', version_number: 2, built_at: '2026-12-07T10:00:00Z', scenes: 5 }]
    case '/continuity-history/h2': return w.continuityDoc('v2', 2)
    case '/edit-history/c2/vfx': return w.vfx(w.cuts[1], 'v2', 2, 'NL_104_DC_v2.aaf')
    case '/edit-history/c2/cues':
    case '/edit-history/c2/cue-sheet': return w.sheet(w.cuts[1], 'v2', 2, 'NL_104_DC_v2.aaf')
    case '/notifications': case '/notifications/unread-count': return path.endsWith('count') ? { count: 0 } : []
    case '/chat/channels': return []
    case `/projects/${P}/chat`: return { id: 'ch-nl', name: 'Northern Lights' }
  }
  // Each version's source timecode, as the server reads it from the file.
  if (/^\/assets\/[^/]+\/versions\/v\d\/timecode$/.test(path)) return { start_tc: '01:00:00:00', fps: FPS, drop_frame: false, sync_offset: 0 }
  const tr = /^\/assets\/[^/]+\/versions\/(v\d)\/transcript$/.exec(path)
  if (tr) return w.transcript(tr[1])
  return undefined
}

/** Route every API request to the world. */
export async function serveApi(page: Page, w: World): Promise<void> {
  await page.context().addCookies([
    { name: 'ff_setup_done', value: '1', url: APP },
    { name: 'ff_refresh_token', value: 'e2e', url: APP },
  ])
  await page.addInitScript((token) => {
    try {
      window.localStorage.setItem('ff_access_token', token)
      window.localStorage.setItem('ff_refresh_token', 'e2e')
      window.localStorage.setItem('ff_signed_in', '1')
    } catch {}
  }, TOKEN)
  await page.route(`${API}/**`, async (route: Route) => {
    const req = route.request()
    const url = new URL(req.url())
    // The root Workspace build uses a same-origin /api mount.
    const mount = new URL(API, APP).pathname.replace(/\/$/, '')
    const path = url.pathname.slice(mount.length)
    w.requests.push(`${req.method()} ${path}${url.search}`)
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(req.headers()['origin']) })
    const body = answer(w, req.method(), path, url.searchParams)
    if (body === undefined) {
      w.unhandled.push(`${req.method()} ${path}`)
      return route.fulfill({ status: 404, headers: { ...cors(req.headers()['origin']), 'content-type': 'application/json' }, body: '{"detail":"Not found"}' })
    }
    return route.fulfill({ status: 200, headers: { ...cors(req.headers()['origin']), 'content-type': 'application/json' }, body: JSON.stringify(body) })
  })
}

function cors(origin: string | undefined) {
  return {
    'access-control-allow-origin': origin ?? APP,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  }
}

/** The Review address for the asset. */
export const review = (q = '') => `/projects/${P}/assets/${A}${q}`
