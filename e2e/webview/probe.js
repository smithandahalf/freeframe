// Runs in the page before anything of its own.
(() => {
  const post = (x) => { try { webkit.messageHandlers.log.postMessage(x) } catch {} }
  const o = window.__probe
  try { localStorage.setItem('ff_access_token', o.token); localStorage.setItem('ff_refresh_token', 'e2e'); localStorage.setItem('ff_signed_in', '1') } catch {}
  document.cookie = 'ff_setup_done=1; path=/'; document.cookie = 'ff_refresh_token=e2e; path=/'
  const t0 = performance.now(), log = []
  const now = () => Math.round(performance.now() - t0)
  const P = HTMLMediaElement.prototype, d = Object.getOwnPropertyDescriptor(P, 'currentTime')
  const has = (v) => { const b = v.buffered, x = []; for (let i = 0; i < b.length; i++) x.push(b.start(i).toFixed(2) + '-' + b.end(i).toFixed(2)); return x.join(',') }
  Object.defineProperty(P, 'currentTime', { ...d, set(t) { log.push(`${now()} SET ${(+t).toFixed(4)} from ${d.get.call(this).toFixed(4)} ready ${this.readyState}${this.seeking ? ' seeking' : ''}${this.paused ? '' : ' playing'} [${has(this)}]`); d.set.call(this, t) } })
  for (const m of ['play', 'pause', 'load']) { const f = P[m]; P[m] = function () { log.push(`${now()} ${m}()`); return f.apply(this, arguments) } }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const read = (v) => { const c = document.createElement('canvas'); c.width = 384; c.height = 64; const g = c.getContext('2d'); g.drawImage(v, 0, 0, 384, 64); const px = g.getImageData(0, 32, 384, 1).data; let n = 0; for (let b = 0; b < 12; b++) if (px[(b * 32 + 16) * 4] > 128) n |= 1 << b; return n }
  const snap = async (v) => { const r = v.getBoundingClientRect(); return webkit.messageHandlers.snap.postMessage({ x: r.x, y: r.y, w: r.width, h: r.height, vw: v.videoWidth, vh: v.videoHeight }) }
  const run = async () => {
    let v = null
    for (let i = 0; i < 6000; i++) { v = document.querySelector('[data-workspace-slot] [data-stage] video'); if (v && v.readyState >= 2) break; await sleep(5) }
    if (!v || v.readyState < 2) return post(`TRIAL ${o.name} no video at ${location.href} ${document.body?.innerText.slice(0, 200)}`)
    for (const e of ['seeking', 'seeked', 'waiting', 'emptied', 'loadeddata', 'playing', 'pause', 'resize']) v.addEventListener(e, () => log.push(`${now()} ${e}@${d.get.call(v).toFixed(4)}`))
    const cb = (_n, m) => { log.push(`${now()} drew ${m.mediaTime.toFixed(4)}`); v.requestVideoFrameCallback(cb) }
    v.requestVideoFrameCallback(cb)
    log.push(`${now()} found, paused ${v.paused}, at ${v.currentTime.toFixed(4)}, shows ${read(v)}, ${v.dataset.engine}`)
    if (o.play) { v.muted = true; await v.play() }
    await sleep(o.wait)
    if (o.play) v.pause()
    log.push(`${now()} ASK shows ${read(v)} [${has(v)}] seekable own ${Object.getOwnPropertyNames(v).join('/')}`)
    v.currentTime = o.t
    await sleep(500)
    const a = read(v), s1 = await snap(v), at = v.currentTime
    await sleep(o.long || 1500)
    const b = read(v), s2 = await snap(v)
    const ok = a === o.want && b === o.want && s2 === o.want
    let after = ''
    if (b !== o.want) { v.currentTime = at + 0.0015; await sleep(400); after = `; asked 1.5 ms on: ${read(v)}/${await snap(v)}` }
    post(`TRIAL ${o.name} ${ok ? 'right' : b === o.want ? 'LATE' : 'STALE'} want ${o.want}: ${a}/${s1} then ${b}/${s2} at ${at.toFixed(6)} ${v.dataset.engine} ${document.visibilityState}${after} | ${ok && o.k > 0 ? '' : log.join(' ; ') + ' | checks ' + JSON.stringify(window.__ffFrameChecks || [])}`)
  }
  window.addEventListener('DOMContentLoaded', () => run().catch((e) => post(`TRIAL ${o.name} error ${e}`)))
})()
