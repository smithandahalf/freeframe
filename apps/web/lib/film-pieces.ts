/**
 * A film's segments as they were fetched, for the players of one pane that play
 * the same film (fork): what one of them has loaded, the next is given, and two
 * that want the same one at once wait for one fetch.
 *
 * Not left to the browser: Safari's engine doesn't keep segments the size of a
 * real film's (2.5 MB: fetched again a minute later, disk cache or not), and
 * each of the API's processes signs its own addresses for them. So they go by
 * the address without its signature.
 *
 * Bounded: those furthest from where the players last were go first.
 */
const LIMIT = 80_000_000

export class FilmPieces {
  private kept = new Map<string, { data: ArrayBuffer; start: number }>()
  private asked = new Map<string, Set<() => void>>()
  private at = 0
  bytes = 0

  constructor(private limit = LIMIT) {}

  /** A copy, the caller's own: players hand theirs on to a worker. */
  take(name: string, start: number): ArrayBuffer | null {
    this.at = start
    return this.kept.get(name)?.data.slice(0) ?? null
  }

  /** True if the caller is to fetch it; it says how that went with `done`. */
  claim(name: string, start: number): boolean {
    this.at = start
    if (this.asked.has(name)) return false
    this.asked.set(name, new Set())
    return true
  }

  /** `then`, once whoever is fetching it is done, whether it has it or not. */
  wait(name: string, then: () => void): () => void {
    const all = this.asked.get(name)
    all?.add(then)
    return () => all?.delete(then)
  }

  done(name: string, start: number, data: ArrayBuffer | null) {
    const waiting = this.asked.get(name)
    this.asked.delete(name)
    if (data) this.keep(name, start, data)
    waiting?.forEach((then) => then())
  }

  private keep(name: string, start: number, data: ArrayBuffer) {
    if (this.kept.has(name) || data.byteLength > this.limit) return
    this.kept.set(name, { data: data.slice(0), start })
    this.bytes += data.byteLength
    while (this.bytes > this.limit) {
      let far: string | null = null
      let by = -1
      for (const [n, k] of this.kept) {
        const d = Math.abs(k.start - this.at)
        if (n !== name && d > by) [far, by] = [n, d]
      }
      if (far === null) return
      this.bytes -= this.kept.get(far)!.data.byteLength
      this.kept.delete(far)
    }
  }

  clear() {
    this.kept.clear()
    this.bytes = 0
  }
}
