// Only on this branch: the lab's Leaving test in the Mac's own Safari, with
// what its page process holds, by kind.
import { execSync, spawn } from 'child_process'
const sh = (c) => { try { return execSync(c, { maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'pipe'] }).toString() } catch (e) { return String(e.stdout ?? '') + String(e.stderr ?? e) } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
console.log(sh('sw_vers; csrutil status; safaridriver --version; sysctl -n machdep.cpu.brand_string'))
sh('sudo safaridriver --enable')
spawn('safaridriver', ['-p', '4444'], { stdio: 'inherit' })
await wait(2000)
const call = async (method, path, body) => {
  const r = await fetch(`http://localhost:4444${path}`, { method, body: body ? JSON.stringify(body) : undefined })
  const j = await r.json()
  if (j.value?.error) throw new Error(JSON.stringify(j.value))
  return j.value
}
const s = (await call('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })).sessionId
const js = (script, ...args) => call('POST', `/session/${s}/execute/sync`, { script, args })
await call('POST', `/session/${s}/timeouts`, { script: 60000 })
const procs = () => sh("ps -axo pid=,rss=,command= | grep -E 'com.apple.WebKit.(WebContent|GPU)' | grep -v grep").trim().split('\n').map((l) => { const [, pid, rss, k] = /^\s*(\d+)\s+(\d+).*WebKit\.(\w+)/.exec(l) ?? []; return { pid, rss, k } }).filter((x) => x.pid)
const foot = (pid) => sh(`sudo footprint ${pid} 2>&1`)
const mb = (pid) => { const m = /Footprint: ([\d.]+) (\w+)/.exec(foot(pid)); return m ? Number(m[1]) * (m[2] === 'GB' ? 1024 : m[2] === 'KB' ? 1 / 1024 : 1) : 0 }
const now = () => procs().map((p) => `${p.k}#${p.pid} ${mb(p.pid).toFixed(0)}`).join(', ')
await call('POST', `/session/${s}/url`, { url: 'http://localhost:3000/lab/twin' })
await wait(4000)
console.log('UA', await js('return navigator.userAgent'))
const press = async (name) => {
  const e = await call('POST', `/session/${s}/element`, { using: 'xpath', value: `//button[normalize-space()='${name}']` })
  await call('POST', `/session/${s}/element/${Object.values(e)[0]}/click`, {})
}
const state = () => js("return document.querySelector('main > p').textContent")
const page = () => procs().filter((p) => p.k === 'WebContent').map((p) => [p.pid, mb(p.pid)]).sort((a, b) => b[1] - a[1])[0][0]
const pid = page()
console.log('BEFORE', now()); console.log(foot(pid).slice(0, 3500))
await press('Leaving')
let last = ''
for (let k = 0; k < 500; k++) {
  const x = await state()
  const step = x.replace(/\d of 30/, 'x of 30')
  if (step !== last) { last = step; console.log('MEMORY |', x, '|', now()) }
  if (/every one done/.test(x)) break
  await wait(1500)
}
console.log(await js("return [...document.querySelectorAll('main > div')].pop().innerText"))
console.log(foot(pid).slice(0, 4000))
console.log(sh(`sudo vmmap -summary ${pid} 2>&1`).slice(0, 6000))
console.log(sh(`sudo heap ${pid} -sortBySize 2>&1 | head -60`))
await call('DELETE', `/session/${s}`)
process.exit(0)
