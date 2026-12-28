var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../mock.ts
var import_node_http = __toESM(require("node:http"));
var import_node_fs = __toESM(require("node:fs"));
var import_node_path = __toESM(require("node:path"));

// e2e/players/workspace-world.ts
var API = process.env.E2E_API_URL ?? "http://localhost:8000";
var APP = process.env.E2E_BASE_URL ?? "http://localhost:3000";
var CLIP = `${APP}${process.env.WORKSPACE_PREFIX ?? ""}/harness/frames.m3u8`;
var FPS = 24e3 / 1001;
var START = 86400;
var P = "p-northern-lights";
var A = "a-nl104-dircut";
var ME = "u-maya";
var iso = (d) => `2026-12-${d}T10:00:00Z`;
function makeWorld(opts = {}) {
  const user = {
    id: ME,
    email: "maya@northernlights.film",
    name: "Maya Lindqvist",
    avatar_url: null,
    avatar_color: "#5b8def",
    status: "active",
    is_superadmin: false,
    email_verified: true,
    preferences: {},
    created_at: iso("01"),
    deleted_at: null
  };
  const people = [
    { id: ME, name: "Maya Lindqvist" },
    { id: "u-jon", name: "Jon Ferreira" },
    { id: "u-ana", name: "Ana Okafor" }
  ];
  const project = {
    id: P,
    name: "Northern Lights",
    description: "Season 1",
    created_by: ME,
    project_type: "team",
    created_at: iso("01"),
    deleted_at: null,
    asset_count: 14,
    member_count: 3,
    role: "owner"
  };
  const version = (n, status, day) => ({
    id: `v${n}`,
    asset_id: A,
    version_number: n,
    processing_status: status,
    created_by: ME,
    created_at: iso(day),
    deleted_at: null,
    files: [],
    is_current: false
  });
  const versions = [
    version(1, "ready", "02"),
    version(2, "ready", "06"),
    version(3, "ready", "11"),
    version(4, opts.v4Processing ? "processing" : "ready", "18")
  ];
  const currentId = opts.pinned ?? (opts.v4Processing ? "v3" : "v4");
  for (const v of versions) v.is_current = v.id === currentId;
  const asset = {
    id: A,
    project_id: P,
    name: "NL_104_Directors_Cut.mov",
    description: null,
    asset_type: "video",
    status: "in_review",
    rating: null,
    assignee_id: null,
    folder_id: null,
    due_date: null,
    keywords: [],
    created_by: ME,
    created_at: iso("02"),
    updated_at: iso("18"),
    deleted_at: null,
    comment_count: 6,
    thumbnail_url: null,
    latest_version: versions[3]
  };
  const tcFrames = (f) => START + f;
  const imp = (version_id, version_number, file) => ({
    file_name: file,
    sequence_name: "NL_104_DC",
    fps: FPS,
    start_frame: START,
    reels: [{ reel: 1, frame: START }],
    tracks: [
      { name: "V1", kind: "picture", muted: false, clips: 412, music: false, vfx: true },
      { name: "A5", kind: "sound", muted: false, clips: 38, music: true, vfx: false }
    ],
    cut_points: Array.from({ length: 24 }, (_, i) => tcFrames(i * 9)),
    cut_clips: Array.from({ length: 24 }, (_, i) => `A012C${100 + i}_230611_R2KD`),
    frame_offset: 0,
    shot_count: 412,
    updated_at: iso("11"),
    version_id,
    version_number,
    newest_version_id: "v4",
    newest_version_number: 4,
    newer_video_without_aaf: version_id === "v3",
    opticals: {
      rows: [
        { track: "V1", in: tcFrames(30), out: tcFrames(54), kind: "effect", clip: "A012C004_230611_R2KD", src: 1203440, src_fps: 23.976, fx: [{ name: "Timewarp", label: "Speed 50%", settings: "Frame blend", keyframed: false }] },
        { track: "V1", in: tcFrames(96), out: tcFrames(120), kind: "effect", clip: "B004C011_230612_R1PN", src: 1810220, src_fps: 23.976, fx: [{ name: "Resize", label: "Resize 112%", settings: "Position \u221284, +12", keyframed: false }] },
        { track: "V1", in: tcFrames(140), out: tcFrames(141), kind: "transition", clip: "Dissolve", fx: [{ name: "Dissolve", label: "Dissolve", settings: "12 frames", keyframed: false }] },
        { track: "V2", in: tcFrames(160), out: tcFrames(196), kind: "effect", clip: "A019C002_230614_R2KD", src: 2204410, src_fps: 23.976, fx: [{ name: "Flop", label: "Flop", settings: "", keyframed: false }] },
        { track: "V1", in: tcFrames(1200), out: tcFrames(1296), kind: "vfx", clip: "NL104_030_010_comp_v007", fx: [{ name: "VFX", label: "VFX shot", settings: "Ice crack FX sim", keyframed: false }] }
      ],
      standard_framing: "Centre cut 2.39:1",
      standard_count: 388
    }
  });
  const cueNames = [
    ["1M1", "Aurora Main Title", 12, 70, "Main title", "Hildur S\xF8rensen"],
    ["1M2", "Ice Road", 84, 140, "BI", "Hildur S\xF8rensen"],
    ["1M3", "Lantern (Source)", 96, 120, "Source", "The Fjord Lights"],
    ["1M4", "Snowblind", 150, 236, "BU", "Hildur S\xF8rensen"],
    ["1M5", "Kitchen Radio", 180, 190, "Source", "Mette & the Tides"],
    ["2M1", "Below Zero", 900, 1610, "BI", "Hildur S\xF8rensen"],
    ["2M2", "Northbound", 2100, 2880, "BU", "Hildur S\xF8rensen"],
    ["2M3", "Ferry Horn (Source)", 3300, 3390, "Source", "Library: Arctic Ambience"],
    ["3M1", "What the Ice Keeps", 4400, 5620, "BI", "Hildur S\xF8rensen"],
    ["3M2", "Dance Hall", 6100, 6840, "Visual vocal", "Mette & the Tides"],
    ["3M3", "Static", 7200, 7330, "BI", "Hildur S\xF8rensen"],
    ["4M1", "Midnight Sun", 8800, 10120, "BU", "Hildur S\xF8rensen"],
    ["4M2", "Long Way Home", 11500, 12980, "BI", "Hildur S\xF8rensen"],
    ["5M1", "Aurora (End Credits)", 14200, 16880, "End credits", "Hildur S\xF8rensen"]
  ];
  const cues = cueNames.map(([n, title, a, b, usage, composer], i) => ({
    id: `cue-${n}`,
    cue_number: n,
    reel: 1,
    source_name: `${n}_${title.replace(/\W+/g, "_")}_v3.wav`,
    record_in: tcFrames(a),
    record_out: tcFrames(b),
    usage,
    scene: i < 5 ? "Sc 4 \u2014 Ice road at dawn" : "",
    notes: "",
    needs_review: false,
    hidden: false,
    title,
    composer,
    publisher: "Polar Night Music",
    pro: "STIM",
    license_status: i % 3 === 0 ? "Cleared" : "Pending"
  }));
  const shotNames = [
    ["NL104_010_010", 18, 60, "Sky replacement, aurora build", "In progress", "Frostbite VFX"],
    ["NL104_010_020", 72, 110, "Breath fog enhance", "Approved", "In-house"],
    ["NL104_020_010", 96, 132, "Truck window reflection cleanup", "Pending", "Frostbite VFX"],
    ["NL104_020_020", 140, 200, "Snow drift extension, set ext.", "In progress", "Nordlys Digital"],
    ["NL104_020_030", 160, 176, "Boom removal", "Final", "In-house"],
    ["NL104_030_010", 1200, 1296, "Ice crack FX sim", "In progress", "Nordlys Digital"],
    ["NL104_030_020", 1400, 1480, "Lantern flare comp", "Pending", "Frostbite VFX"],
    ["NL104_040_010", 3100, 3260, "Ferry wake, CG water", "Bid", "Nordlys Digital"],
    ["NL104_040_020", 3500, 3540, "Screen insert, radar", "Approved", "In-house"],
    ["NL104_050_010", 5200, 5400, "Aurora, hero wide", "In progress", "Frostbite VFX"],
    ["NL104_050_020", 5600, 5660, "Paint out crew reflection", "Final", "In-house"],
    ["NL104_060_010", 9e3, 9240, "Blizzard atmos, full CG", "Bid", "Nordlys Digital"]
  ];
  const shots = shotNames.map(([id, a, b, description, status, vendor]) => ({
    key: id,
    shot_id: id,
    label: id,
    reel: 1,
    record_in: tcFrames(a),
    record_out: tcFrames(b),
    description,
    status,
    vendor,
    due_date: "2027-01-15",
    notes: "",
    hidden: false,
    handles: 8
  }));
  const cutInfo = (id, version_id, version_number, current, file, day) => ({
    id,
    asset_id: A,
    asset_name: "NL_104_Directors_Cut",
    version_id,
    file_name: file,
    sequence_name: "NL_104_DC",
    created_at: iso(day),
    shot_count: 412,
    music_count: 14,
    version_name: "NL_104_Directors_Cut",
    version_number,
    current
  });
  const cuts = [
    cutInfo("c3", "v3", 3, true, "NL_104_DC_v3.aaf", "11"),
    cutInfo("c2", "v2", 2, false, "NL_104_DC_v2.aaf", "06")
  ];
  const comparison = (name) => opts.trackerFilters ? {
    compare: { snapshot_id: "c3", mode: "chosen", to: "c2" },
    changes: {
      since: cuts[1],
      items: { [name]: { kind: "new", delta: 0 } },
      unchanged: 11,
      removed: [{ name: "Previous entry", frames: 36 }]
    }
  } : {};
  const sheet = (cut, vid, vn, file) => ({
    ...comparison(cues[0].source_name),
    import: imp(vid, vn, file),
    cues: opts.trackerFilters ? cues.map((row, i) => ({ ...row, reel: i < 5 ? 1 : 2 })) : cues,
    hidden: [],
    ...cut ? { cut } : {}
  });
  const vfx = (cut, vid, vn, file) => ({
    ...comparison(shots[0].shot_id),
    import: imp(vid, vn, file),
    shots: opts.trackerFilters ? shots.map((row, i) => ({ ...row, reel: i < 5 ? 1 : 2 })) : shots,
    columns: [],
    handles: 8,
    has_picture: true,
    ...cut ? { cut } : {}
  });
  const lines = [
    [0.4, 2.1, "ASTRID", "You said the road would hold until March."],
    [2.3, 3.6, "NILS", "It held last year. Didn't it?"],
    [3.8, 5.2, "ASTRID", "Last year we weren\u2019t carrying the generator."],
    [5.4, 6.9, "NILS", "Then we go slow. We keep to the markers."],
    [7.1, 8.3, "ASTRID", "And if the markers are gone?"],
    [8.5, 9.8, "NILS", "Then you tell me where the ice sings."],
    [41.2, 44, "RADIO (V.O.)", "\u2026ferry suspended until further notice, repeat, suspended\u2026"],
    [46.5, 48.9, "ASTRID", "There\u2019s the lantern. Someone\u2019s at the station."],
    [52, 54.6, "NILS", "Nobody\u2019s been at the station since Ingrid left."],
    [61.3, 64, "INGRID", "You\u2019re late. I kept the stove going for you."],
    [66.8, 69.5, "ASTRID", "We came the long way. The short way cracked."],
    [72, 75.4, "INGRID", "Then you heard it too. The singing under the ice."],
    [79.9, 82.2, "NILS", "It\u2019s just the cold. It\u2019s always just the cold."],
    [86, 89.7, "INGRID", "My father said that. Right up until the night it took the truck."]
  ];
  const transcript = (vid) => ({
    enabled: true,
    status: "ready",
    language: "en",
    model: "large-v3",
    error: null,
    updated_at: iso("12"),
    segments: lines.map(([start, end, speaker, text]) => ({ start, end, speaker, text })),
    speakers: ["ASTRID", "NILS", "INGRID", "RADIO (V.O.)"],
    script_asset_ids: [],
    edited: false,
    version: vid
  });
  const comment = (id, t, who, body, vid = "v3") => ({
    id,
    asset_id: A,
    version_id: vid,
    parent_id: null,
    author_id: who.id,
    guest_author_id: null,
    timecode_start: t,
    timecode_end: null,
    body,
    resolved: false,
    visibility: "team",
    created_at: iso("12"),
    updated_at: iso("12"),
    deleted_at: null,
    author: { id: who.id, name: who.name, avatar_url: null, avatar_color: null },
    reactions: [],
    replies: [],
    attachments: [],
    annotation: null
  });
  const comments = [
    comment("k1", 1.2, people[1], "Sky replacement reads too green here, can we warm it toward magenta at the top?"),
    comment("k2", 4.6, people[2], "Lose two frames off the head of this cut, the turn reads late."),
    comment("k3", 7.5, people[0], "Music hits early. 1M4 should land on the cut to the wide."),
    comment("k4", 8.9, people[1], "Boom in frame top right, NL104_020_030.")
  ];
  const crow = (key, number, heading, dn, start, end, status = "in_cut") => ({
    key,
    script: "NL_104_Shooting_Script",
    script_index: 0,
    seq: Number(number),
    number,
    heading,
    dn,
    page: Number(number) * 2,
    eighths: 12,
    characters: ["ASTRID", "NILS"],
    action: "",
    status,
    replaces: null,
    start,
    end,
    edit: {},
    was: null
  });
  const continuityDoc = (vid, vn) => ({
    rows: [
      crow("s4", "4", "EXT. ICE ROAD - DAWN", "D", 0, 9.9),
      crow("s5", "5", "INT. TRUCK CAB - DAWN", "D", 10, 40),
      crow("s7", "7", "EXT. FERRY STATION - DAY", "D", 41, 60),
      crow("s8", "8", "INT. STATION KITCHEN - DAY", "D", 61, 95),
      crow("s9", "9", "EXT. FROZEN LAKE - NIGHT", "N", 96, 140, vn === 2 ? "reshoot" : "in_cut")
    ],
    built_at: iso(vn === 3 ? "12" : "07"),
    scripts: [{ id: "sc1", name: "NL_104_Shooting_Script.pdf" }],
    version_id: vid,
    version_number: vn,
    can_build: true,
    missing: null,
    import: { fps: FPS, start_frame: START, reels: [{ reel: 1, frame: START }] },
    ai: false,
    compared_to: null,
    groups: []
  });
  const adr = {
    lines: [
      { id: "adr1", number: "104-001", t_in: 0.4, t_out: 2.1, character: "ASTRID", actor: "Liv Haugen", line: "You said the road would hold until March.", reason: "Wind noise", scene: "4", status: "To record", priority: "High", notes: "", thumb_t: 1 },
      { id: "adr2", number: "104-002", t_in: 8.5, t_out: 9.8, character: "NILS", actor: "Erik Dahl", line: "Then you tell me where the ice sings.", reason: "Performance", scene: "4", status: "Recorded", priority: "Medium", notes: "", thumb_t: 9 }
    ],
    characters: ["ASTRID", "NILS", "INGRID"],
    actors: ["Liv Haugen", "Erik Dahl", "Sigrid Berg"],
    cast: { ASTRID: "Liv Haugen", NILS: "Erik Dahl", INGRID: "Sigrid Berg" },
    reasons: ["Wind noise", "Performance", "Line change"],
    statuses: ["To record", "Recorded", "Approved"],
    priorities: ["High", "Medium", "Low"]
  };
  return {
    opts,
    user,
    people,
    project,
    versions,
    asset,
    cuts,
    comments,
    transcript,
    continuityDoc,
    adr,
    sheet,
    vfx,
    /** Every request seen, and the API paths nothing here answered. */
    requests: [],
    unhandled: [],
    /** Writes: none expected (the project's current cut must not change). */
    writes: []
  };
}
function b64url(s) {
  return Buffer.from(s).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
var TOKEN = `${b64url('{"alg":"HS256","typ":"JWT"}')}.${b64url(JSON.stringify({ sub: ME, exp: 4102444800, type: "access" }))}.sig`;
function answer(w2, method, path2, q) {
  const versionOf = (id) => w2.versions.find((v) => v.id === id);
  if (method !== "GET") {
    if (path2 === "/auth/refresh") return { access_token: TOKEN, token_type: "bearer" };
    w2.writes.push(`${method} ${path2}`);
    if (path2.endsWith("/presence") || path2.includes("/views") || path2.includes("/seen")) return {};
    return void 0;
  }
  const alternate = { ...w2.versions[0], id: "peer-v1", asset_id: "alternate" };
  const peer = { ...w2.asset, name: "Alternate cut.mov", id: "alternate", latest_version: alternate };
  switch (path2) {
    case "/setup/status":
      return { needs_setup: false };
    case "/auth/me":
      return w2.user;
    case "/projects":
      return [w2.project];
    case `/projects/${P}`:
      return w2.project;
    case `/projects/${P}/members`:
      return w2.people.map((p, i) => ({ id: `m${i}`, project_id: P, user_id: p.id, role: i === 0 ? "owner" : "editor", invited_by: null, invited_at: null, deleted_at: null, user: { id: p.id, name: p.name, email: `${p.name.split(" ")[0].toLowerCase()}@northernlights.film`, avatar_url: null, avatar_color: null } }));
    case `/projects/${P}/folder-tree`:
      return [];
    case `/projects/${P}/assets`:
      return w2.opts.withPeer ? [w2.asset, peer] : [w2.asset];
    case "/assets/alternate":
      return peer;
    case "/assets/alternate/versions":
      return [alternate];
    case "/assets/alternate/comments":
      return [];
    case "/assets/alternate/stream":
      return { url: CLIP, version_id: alternate.id };
    case `/assets/${A}/cut-diff`:
      return {
        from: { ...w2.cuts[1], fps: FPS, start_frame: START, frame_offset: 0 },
        to: { ...w2.cuts[0], fps: FPS, start_frame: START, frame_offset: 0 },
        counts: { unchanged: 1, added: w2.opts.changeRows ?? 0 },
        missing: [],
        changes: Array.from({ length: w2.opts.changeRows ?? 0 }, (_, i) => ({
          kind: "added",
          at: START + i * 3,
          old: null,
          head: 0,
          tail: 0,
          length: 3,
          shift: 0,
          vfx: [],
          music: [],
          new: {
            rec_in: START + i * 3,
            rec_out: START + i * 3 + 3,
            clip: "Shot " + i,
            tape: "R1",
            file: "",
            src_in: i * 3,
            src_out: i * 3 + 3,
            src_fps: FPS,
            track: "V1",
            speed: 1,
            effects: [],
            layered: false
          }
        })),
        sync: [[START, START + (w2.opts.mapFrames ?? 240), START]],
        map: w2.opts.linkedMap ? {
          old: { span: [START, START + (w2.opts.mapFrames ?? 220)], cuts: [START, START + 80], shots: [] },
          new: { span: [START, START + (w2.opts.mapFrames ?? 240)], cuts: [START, START + 100], shots: [] }
        } : void 0
      };
    case `/projects/${P}/edit-history`:
      return w2.cuts;
    case `/projects/${P}/screenplays`:
      return [];
    case `/assets/${A}`:
      return w2.asset;
    case `/assets/${A}/versions`:
      return w2.versions;
    case `/assets/${A}/deleted-versions`:
      return [];
    case `/assets/${A}/comments`:
      return w2.comments;
    case `/assets/${A}/stream`: {
      const v = versionOf(q.get("version_id")) ?? w2.asset.latest_version;
      if (v && v.processing_status !== "ready") return void 0;
      return { url: CLIP, thumbnail_url: null, version_id: v?.id };
    }
    case `/assets/${A}/picture-sync`:
      return { state: "done", frames: 0, agreed: 20, checked: 20 };
    case `/assets/${A}/verdicts`:
      return [];
    case `/assets/${A}/cue-sheet`:
      return w2.sheet(null, "v3", 3, "NL_104_DC_v3.aaf");
    case `/assets/${A}/vfx`:
      return w2.vfx(null, "v3", 3, "NL_104_DC_v3.aaf");
    case `/assets/${A}/adr`:
      return q.get("cut") === "c2" ? { ...w2.adr, cut: w2.cuts[1], read_only: true } : w2.adr;
    case `/assets/${A}/continuity/sheet`:
      return { rows: Array.from({ length: 12 }, (_, i) => ({
        id: "row" + i,
        start: i * 0.8,
        end: (i + 1) * 0.8,
        number: String(i + 1),
        int_ext: "INT",
        location: "Station",
        dn: "NIGHT",
        characters: ["Astrid"],
        description: "Astrid waits for the train.",
        notes: "",
        script_key: null,
        by: {}
      })), shots: [], shots_from: "aaf", cast: [], proposed_at: null, version_id: "v3", duration: 10, timeline: { fps: 24, start_frame: 86400, offset: 0 }, has: { aaf: true, transcript: true, scripts: true }, job: {}, ai: false };
    case `/assets/${A}/conform`:
      return { checks: [], import: null };
    case `/assets/${A}/continuity/versions`:
      return { current: "v3", history: [{ id: "h2", version_number: 2 }] };
    case `/assets/${A}/continuity`:
      return w2.continuityDoc("v3", 3);
    case `/assets/${A}/continuity/history`:
      return [{ id: "h2", version_number: 2, built_at: "2026-12-07T10:00:00Z", scenes: 5 }];
    case "/continuity-history/h2":
      return w2.continuityDoc("v2", 2);
    case "/edit-history/c2/vfx":
      return w2.vfx(w2.cuts[1], "v2", 2, "NL_104_DC_v2.aaf");
    case "/edit-history/c2/cues":
    case "/edit-history/c2/cue-sheet":
      return w2.sheet(w2.cuts[1], "v2", 2, "NL_104_DC_v2.aaf");
    case "/notifications":
    case "/notifications/unread-count":
      return path2.endsWith("count") ? { count: 0 } : [];
    case "/chat/channels":
      return [];
    case `/projects/${P}/chat`:
      return { id: "ch-nl", name: "Northern Lights" };
  }
  if (/^\/assets\/[^/]+\/versions\/v\d\/timecode$/.test(path2)) return { start_tc: "01:00:00:00", fps: FPS, drop_frame: false, sync_offset: 0 };
  const tr = /^\/assets\/[^/]+\/versions\/(v\d)\/transcript$/.exec(path2);
  if (tr) return w2.transcript(tr[1]);
  return void 0;
}
async function serveApi(page, w2) {
  await page.context().addCookies([
    { name: "ff_setup_done", value: "1", url: APP },
    { name: "ff_refresh_token", value: "e2e", url: APP }
  ]);
  await page.addInitScript((token2) => {
    try {
      window.localStorage.setItem("ff_access_token", token2);
      window.localStorage.setItem("ff_refresh_token", "e2e");
      window.localStorage.setItem("ff_signed_in", "1");
    } catch {
    }
  }, TOKEN);
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path2 = url.pathname;
    w2.requests.push(`${req.method()} ${path2}${url.search}`);
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors(req.headers()["origin"]) });
    const body = answer(w2, req.method(), path2, url.searchParams);
    if (body === void 0) {
      w2.unhandled.push(`${req.method()} ${path2}`);
      return route.fulfill({ status: 404, headers: { ...cors(req.headers()["origin"]), "content-type": "application/json" }, body: '{"detail":"Not found"}' });
    }
    return route.fulfill({ status: 200, headers: { ...cors(req.headers()["origin"]), "content-type": "application/json" }, body: JSON.stringify(body) });
  });
}
function cors(origin) {
  return {
    "access-control-allow-origin": origin ?? APP,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS"
  };
}

// ../mock.ts
var w = makeWorld();
var handler;
var token = "";
var delay = 0;
var trickle = 0;
var FILM = import_node_path.default.resolve(process.argv[2] ?? ".");
void serveApi({ context: () => ({ addCookies: async () => {
} }), addInitScript: async (_f, t) => {
  token = t;
}, route: async (_p, h) => {
  handler = h;
} }, w).then(() => {
  import_node_http.default.createServer((q, s) => {
    if (q.url === "/__token") return void s.end(token);
    const u = new URL(q.url ?? "/", "http://x");
    if (u.pathname === "/__set") {
      delay = +(u.searchParams.get("delay") ?? 0);
      trickle = +(u.searchParams.get("trickle") ?? 0);
      return void s.end("ok");
    }
    if (u.pathname.startsWith("/__clip/")) {
      const f = import_node_path.default.join(FILM, u.pathname.slice(8).replace(/\.\./g, ""));
      const all = { "access-control-allow-origin": "*", "cache-control": "no-store", "content-type": f.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp4" };
      if (q.method === "OPTIONS") {
        s.writeHead(204, { ...all, "access-control-allow-headers": "range" });
        return void s.end();
      }
      if (!import_node_fs.default.existsSync(f)) {
        s.writeHead(404, all);
        return void s.end();
      }
      const body = import_node_fs.default.readFileSync(f);
      const slow = f.endsWith(".m4s");
      return void setTimeout(async () => {
        s.writeHead(200, { ...all, "content-length": body.length });
        if (!slow || !trickle) return void s.end(body);
        const n = 12;
        for (let i = 0; i < n; i++) {
          s.write(body.subarray(Math.floor(i * body.length / n), Math.floor((i + 1) * body.length / n)));
          await new Promise((r) => setTimeout(r, trickle / n));
        }
        s.end();
      }, slow ? delay : 0);
    }
    void handler({
      request: () => ({ url: () => `http://localhost:8000${q.url}`, method: () => q.method, headers: () => q.headers }),
      fulfill: async (r) => {
        const h = { ...r.headers };
        if (q.headers["access-control-request-headers"]) h["access-control-allow-headers"] = String(q.headers["access-control-request-headers"]);
        s.writeHead(r.status, h);
        s.end(r.body?.replaceAll("http://localhost:3000/harness/", "http://localhost:8000/__clip/"));
      }
    });
  }).listen(8e3);
});
