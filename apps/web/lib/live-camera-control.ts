/**
 * Turning my Live Room camera on and off (fork), so that the most recent
 * instruction always wins.
 *
 * Asking for the camera takes time (a permission prompt, a slow device),
 * and in that time the person may turn it off again, on again, leave, or
 * the connection may be sent again. Every instruction bumps a generation;
 * an activation checks after each wait that it's still the latest and
 * that a picture is still wanted, and a camera that arrives for an
 * instruction that's no longer current is stopped straight away (its
 * light goes off) and never sent. Work runs one step at a time; an
 * instruction that arrives mid-step is picked up when the step ends.
 *
 * This is separate from the publishing generation (which connection is
 * current): the camera can change without the connection changing.
 */

export interface CameraDeps {
  /** My current local stream; null once I've left. */
  stream(): MediaStream | null
  /** Asks for a camera track (no prompt once permission was given). */
  acquire(constraints: MediaTrackConstraints): Promise<MediaStreamTrack>
  /** The current connection's video sender, or null: none yet, or the
   *  connection started without a picture. */
  sender(): RTCRtpSender | null
  /** Sends my stream again, now with a picture (the connection had none). */
  republish(stream: MediaStream): void
  /** Applies the current profile to a sender and track. */
  apply(sender: RTCRtpSender, track: MediaStreamTrack): Promise<unknown>
  /** A track starts or stops being part of my stream. */
  watch(track: MediaStreamTrack): void
  /** The picture went on or off. */
  onVideo(on: boolean): void
  onError(message: string): void
  /** Tracks stopped on purpose (not unplugged). */
  stopped: WeakSet<MediaStreamTrack>
}

export class CameraController {
  private want = false
  private constraints: MediaTrackConstraints | false = false
  private gen = 0
  private busy = false
  private again = false
  /** Resolves when the current run of steps ends (for tests). */
  idle: Promise<void> = Promise.resolve()

  constructor(private deps: CameraDeps) {}

  /** The latest instruction: a picture or not, and what to ask for. */
  set(want: boolean, constraints: MediaTrackConstraints | false) {
    this.want = want && constraints !== false
    this.constraints = constraints
    this.gen++
    this.kick()
  }

  /** Leaving: whatever is under way is abandoned. */
  cancel() {
    this.want = false
    this.gen++
  }

  private kick() {
    if (this.busy) {
      this.again = true
      return
    }
    this.busy = true
    this.idle = (async () => {
      try {
        do {
          this.again = false
          await this.step()
        } while (this.again)
      } finally {
        this.busy = false
      }
    })()
  }

  private stopTrack(t: MediaStreamTrack) {
    this.deps.stopped.add(t)
    t.stop()
  }

  private async step() {
    const s = this.deps.stream()
    if (!s) return
    const has = s.getVideoTracks().length > 0
    if (this.want && !has) await this.start(s)
    else if (!this.want && has) await this.stop(s)
  }

  private current(gen: number, s: MediaStream) {
    return gen === this.gen && this.want && this.deps.stream() === s
  }

  private async start(s: MediaStream) {
    const gen = this.gen
    const c = this.constraints
    if (!c) return
    let track: MediaStreamTrack
    try {
      track = await this.deps.acquire(c)
    } catch {
      if (gen === this.gen) this.deps.onError("Couldn't turn the camera on. Is another app using it?")
      return
    }
    if (!this.current(gen, s)) {
      // Turned off again, left, or asked again while the camera was coming.
      this.stopTrack(track)
      // Asked again for this stream: go round again. Never clear a step
      // already queued (a newer instruction, perhaps for a new stream).
      if (this.deps.stream() === s) this.again = true
      return
    }
    this.deps.watch(track)
    s.addTrack(track)
    this.deps.onVideo(true)
    const sender = this.deps.sender()
    if (!sender) {
      this.deps.republish(s)
      return
    }
    try {
      await sender.replaceTrack(track)
    } catch {
      // The connection went; sending again picks the track up.
    }
    if (!this.current(gen, s)) {
      // Off again while it was being attached: the next step takes it out.
      this.again = true
      return
    }
    await this.deps.apply(sender, track)
  }

  private async stop(s: MediaStream) {
    const tracks = s.getVideoTracks()
    try {
      await this.deps.sender()?.replaceTrack(null)
    } catch {
      // The connection went; the track is stopped either way.
    }
    for (const t of tracks) {
      this.stopTrack(t)
      s.removeTrack(t)
    }
    this.deps.onVideo(false)
    // Turned on again while it was going: the next step brings it back.
    if (this.want) this.again = true
  }
}

/**
 * A microphone that went away, replaced by the default one on the same
 * connection, keeping it muted if it was muted. Resolves the new track, or
 * null if none could be had or the stream is no longer mine.
 */
export async function replaceMic(
  stream: MediaStream,
  current: () => MediaStream | null,
  acquire: () => Promise<MediaStreamTrack>,
  audioSender: () => RTCRtpSender | null | undefined,
  micOn: () => boolean,
  stopped: WeakSet<MediaStreamTrack>,
): Promise<MediaStreamTrack | null> {
  let mic: MediaStreamTrack
  try {
    mic = await acquire()
  } catch {
    return null
  }
  if (current() !== stream) {
    stopped.add(mic)
    mic.stop()
    return null
  }
  // Read now, not before the wait: the person may have muted meanwhile.
  mic.enabled = micOn()
  stream.addTrack(mic)
  try {
    await audioSender()?.replaceTrack(mic)
  } catch {
    // The connection went; sending again picks it up.
  }
  return mic
}
