# Unattended uploads: reliability (phase 1)

## What was going wrong

Uploads run inside the Review page, in the browser or in the Review Mac app's
web view. The page's JavaScript drives every step:
- asking for each part's address;
- starting the next part and the next file;
- waiting out retries;
- reporting progress to other devices.

Several things could stop that page while nobody was watching:

- **App Nap and WebKit's inactive-page handling.** When the Review window is
  minimized, hidden, covered or on another desktop, macOS and WebKit throttle
  or suspend the page. The part already being sent may finish, but nothing
  starts the next one.
- **Idle system sleep.** When the Mac sleeps, every transfer stops.
- **The browser's screen wake lock doesn't help.** The page did hold one, but
  it keeps the displays on (not wanted) and WebKit drops it as soon as the
  page is hidden.
- **Nothing checked on waking.** No transfer health check ran after a wake,
  the network coming back or the window coming back to the front.
  - A part waiting out a retry could sleep for up to two minutes more.
  - A file whose retries ran out during an outage stayed stopped until
    someone pressed Resume.

## What phase 1 changes

**Review for Mac (build 4 and later)**
- **While the page has uploads to send** (sending, waiting their turn,
  finalizing, retrying, or due to be taken up again), the app holds a macOS
  activity assertion (`.userInitiated`).
  - It prevents idle system sleep and App Nap.
  - **The displays still sleep** as set in System Settings.
- **On macOS 14 and later,** the page is also kept scheduled while its window
  is minimized, hidden, covered or on another desktop
  (`WKPreferences.inactiveSchedulingPolicy = .none`).
- **When both are let go:**
  - 30 seconds after the last upload ends, so moving from one file to the next
    never leaves a gap;
  - when the page reloads or closes;
  - after five minutes without a word from the page, as a safety net.

  Energy saving is untouched at all other times.
- **The browser's screen wake lock isn't used in the app** any more, so the
  monitors turn off normally.
- **Sleep and wake:** the app tells the page when the Mac is going to sleep and
  when it wakes.
- **Help › Copy Upload Diagnostics** copies the upload timeline to the
  clipboard.

**The page (browser and app alike)**
- **A recovery pass** runs on wake, network restoration, the window coming
  back and page show.
  - These events often arrive together, so they are folded into one pass,
    never two at once.
  - Parts waiting out a retry go now. A queue held by an outage tries again
    now.
- **Uploads the network stopped are taken up again by themselves,** through the
  existing resume. The server says which parts it already holds, and only the
  rest is sent.
  - This happens only for the tab that was sending, as the account that added
    the file, while that tab still has the file.
  - It is never done for an upload the user cancelled, discarded or stopped.
  - Without an event to prompt it, it is tried again after 15 s, 30 s, 1 min,
    2 min, then every 5 minutes.
  - A transfer that is moving is never restarted.
- **Queue order and concurrency are unchanged.** Up to three files, five parts
  in flight shared in queue order. The next file's parts start as soon as the
  previous file has sent everything, while that file finalizes.

**Remote progress** (other devices, the uploads panel and the asset badges)
- **The sender now reports its state:** sending, waiting its turn, finalizing
  or reconnecting. It also reports bytes sent and how long since a byte moved.
- **Other devices show:**
  - bytes, speed, time left and the last time a byte moved;
  - **"Paused: the sending computer went to sleep"** only when the sender
    said so before sleeping;
  - **"Not reporting"** when it has simply gone quiet (cause unknown);
  - **"Not moving"** when it reports but nothing is being sent.
- **Opening Review on another device** only reads. It never takes over or
  changes the uploader's queue.
- **No extra load on the server.**
  - The reports are the same small requests as before, at the same rate, kept
    in Redis (now for six hours rather than ten minutes, so "last heard" stays
    known).
  - There are no database writes and no new polling.

**Diagnostics** (in each browser, the last 20 uploads)
- **What is recorded:**
  - when each upload was queued, started, resumed and acknowledged by the
    server;
  - when processing began and finished;
  - its speed every 30 s, and when it stopped and started moving;
  - whether the window was hidden, and whether the Mac app was keeping the
    computer awake;
  - sleep, wake, network loss and restoration, and recovery passes.
- **No addresses, presigned URLs or tokens** are recorded.
- **To read it:**
  - in the Mac app: Help › Copy Upload Diagnostics;
  - in a browser: run `__ffUploadDiagnostics()` in the console.

## Updating

- **Server:** the web app and API changes deploy as usual. Browser uploads get
  the recovery, reporting and diagnostics as soon as the server is updated.
- **Mac app: yes, it needs updating** for the keep-awake and sleep/wake
  handling. Older builds keep working as before, with the browser's wake lock.
  - When the server is updated, the Mac app's account menu shows the newer
    build. You can also get it from GitHub › Actions › **Mac app** › the
    latest run › **Review-mac**.
  - Quit Review, drag the new Review into Applications to replace the old one,
    and open it. Right-click › Open the first time if macOS asks.
  - Your server address and sign-in are kept.
- **Order doesn't matter.** A new app with an old server, or an old app with a
  new server, works. The new parts simply aren't used until both are updated.

## Manual checks on the Mac Studio

Automated tests can't sleep a Mac or measure App Nap. Please run these with
the new app and server, two feature-length files, and Review open on the
MacBook or phone to watch. After each check, Help › Copy Upload Diagnostics
shows what happened.

1. **Window minimized:** start both uploads, minimize Review, and leave it for
   20 minutes.
   - Expected: both keep moving. The diagnostics show `hidden` and
     `native_awake=true` on the speed lines.
2. **Hidden or another desktop:** the same, using Review › Hide Review, then
   switching to another desktop.
3. **Display sleep:** set the displays to turn off after 2 minutes and walk
   away.
   - Expected: the monitors go off and the uploads keep moving.
   - Check that `pmset -g assertions` lists *Uploading files to FreeFrame*
     while uploading, and doesn't list it about 30 s after the last file
     finishes.
4. **System sleep while uploading:** use Apple menu › Sleep, wait a minute,
   then wake the Mac.
   - Expected: the other device shows **Paused: the sending computer went to
     sleep** while it sleeps.
   - After waking, uploads continue from where they were without resending
     finished parts. The diagnostics show `sleep`, `wake` and `recovery`.
5. **Network interruption:** switch Wi-Fi or Ethernet off for 3 minutes, or
   stop Tailscale, then turn it back on.
   - Expected: "Reconnecting" or "Not moving" on the other device, then the
     uploads resume by themselves within seconds of the network returning.
6. **Long unattended run:** start both and leave the Mac for over an hour,
   with the displays set to sleep.
   - Expected: both complete, with no gaps in the diagnostics between the
     first file finishing and the second starting.
7. **Cancel:** cancel one upload during a network outage, then restore the
   network.
   - Expected: it stays cancelled.
8. **While the NAS transcodes another file:** start an upload while a long
   file is processing.
   - Expected: the upload keeps its normal speed and the processing percent
     still updates elsewhere.
9. **Energy settings afterwards:** with no uploads running, the Mac sleeps on
   its usual schedule.
   - `pmset -g assertions` shows nothing from Review.

Also useful: run `pmset -g` once and send its output, so we know the Mac
Studio's sleep settings.

## Later: native background uploads

A native background `URLSession` in the Mac app would survive App Nap and a
hidden window without any of the above. It would still stop when the Mac
sleeps, though.

It would also mean reimplementing part addresses, resume, the queue, progress
and the cross-window coordination in Swift, and it would help only the Mac
app. Phase 1's assertions and recovery address the same failures with none of
that. The diagnostics will show whether anything is left that only a native
transfer would fix.
