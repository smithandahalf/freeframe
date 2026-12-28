(() => {
  // ../wrd/apps/web/lib/hls-bandwidth.ts
  var MAX_AGE_MS = 24 * 60 * 60 * 1e3;
  var FUTURE_SKEW_MS = 60 * 1e3;
  function isWebKitOnly() {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent;
    return /AppleWebKit/.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Android/.test(ua);
  }

  // ../wrd/apps/web/lib/video-frames.ts
  var buses = /* @__PURE__ */ new WeakMap();
  var QUIET_MS = 250;
  function canFollowFrames(video) {
    return typeof video.requestVideoFrameCallback === "function";
  }
  function drop(v, bus) {
    if (bus.raw !== null) v.cancelVideoFrameCallback?.(bus.raw);
    bus.raw = null;
  }
  function ask(v, bus) {
    if (bus.raw !== null || bus.waiting.size === 0) return;
    bus.since = performance.now();
    const turn = ++bus.turn;
    bus.raw = v.requestVideoFrameCallback((now, meta) => {
      if (turn !== bus.turn || bus.raw === null) return;
      bus.raw = null;
      bus.since = performance.now();
      bus.reported++;
      const due = bus.waiting;
      bus.waiting = /* @__PURE__ */ new Map();
      bus.serving = due;
      for (const [id, cb] of due) {
        due.delete(id);
        cb(now, meta);
      }
      bus.serving = null;
    });
  }
  function busOf(video) {
    let bus = buses.get(video);
    if (bus) return bus;
    const b = { waiting: /* @__PURE__ */ new Map(), serving: null, raw: null, turn: 0, nextId: 1, since: 0, reported: 0, revived: 0 };
    bus = b;
    buses.set(video, b);
    if (isWebKitOnly()) {
      const v = video;
      const afresh = () => {
        drop(v, b);
        ask(v, b);
      };
      v.addEventListener("loadeddata", afresh);
      v.addEventListener("seeked", afresh);
      v.addEventListener("playing", afresh);
      v.addEventListener("timeupdate", () => {
        if (v.paused || v.seeking || b.waiting.size === 0 || performance.now() - b.since < QUIET_MS) return;
        b.revived++;
        afresh();
      });
    }
    return b;
  }
  function requestFrame(video, cb) {
    const bus = busOf(video);
    const id = bus.nextId++;
    bus.waiting.set(id, cb);
    ask(video, bus);
    return id;
  }
  function cancelFrame(video, id) {
    const bus = buses.get(video);
    if (!bus || bus.serving?.delete(id) || !bus.waiting.delete(id)) return;
    if (bus.waiting.size === 0) drop(video, bus);
  }

  // ../wrd/apps/web/lib/redraw-seeks.ts
  var WITHIN = 15e-4;
  var LEAST = 4;
  var MOST = [12, 30];
  var TIMES = 2;
  function redrawSeeks(video) {
    if (!isWebKitOnly()) return () => {
    };
    let played = !video.paused || video.played.length > 0;
    let raf = 0;
    let frame = null;
    let own = null;
    let times = 0;
    let before = null;
    let following = null;
    const follow = (_now, { mediaTime }) => {
      before = mediaTime;
      following = video.paused ? null : requestFrame(video, follow);
    };
    const cancel = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      if (frame !== null) cancelFrame(video, frame);
      frame = null;
    };
    const look = (t, last) => {
      cancel();
      let n = 0;
      let stale = null;
      const heard = (_now, { mediaTime }) => {
        stale = mediaTime > t + 1e-3 || mediaTime < t - 0.045 || mediaTime === before;
        frame = requestFrame(video, heard);
      };
      if (canFollowFrames(video)) frame = requestFrame(video, heard);
      const tick = () => {
        raf = 0;
        if (!video.paused || video.seeking) return cancel();
        n++;
        if (stale === false) {
          played = false;
          return cancel();
        }
        if (n < LEAST || stale === null && n < (MOST[times] ?? 0)) {
          raf = requestAnimationFrame(tick);
          return;
        }
        cancel();
        if (last) {
          played = false;
          return;
        }
        times++;
        own = times % 2 ? t + WITHIN : t - WITHIN;
        video.currentTime = own;
      };
      raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      played = true;
      cancel();
      if (following === null && canFollowFrames(video)) following = requestFrame(video, follow);
    };
    const onSeeking = () => {
      cancel();
      if (own === null || Math.abs(video.currentTime - own) > 1e-4) times = 0;
      own = null;
    };
    const onSeeked = () => {
      if (!played || !video.paused || video.seeking) return;
      look(video.currentTime, times >= TIMES);
    };
    const onEmptied = () => {
      played = false;
      cancel();
    };
    video.addEventListener("play", onPlay);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("emptied", onEmptied);
    return () => {
      cancel();
      if (following !== null) cancelFrame(video, following);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("emptied", onEmptied);
    };
  }

  // ../ent.ts
  window.redrawSeeks = redrawSeeks;
})();
