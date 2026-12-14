# FreeFrame for Mac (fork)

Your FreeFrame server in its own Mac window. It shows the server's pages, so
whatever you deploy appears here straight away; the app only adds what a
browser can't do:

- **Drag sound effects into Avid** (or Pro Tools, Premiere, Finder) as real
  files. With the sound library share mounted and its place set (Sounds ›
  Copy Mac path asks once), the original is handed over in place; otherwise
  it's fetched first. Dragging a selected part gives a WAV of just that part.
- Downloads go to Downloads; uploads, calls and voice notes work as in Safari.
- Go › Sound Effects (⇧⌘E) jumps to the library.

## Getting it

GitHub › Actions › **Mac app** › the latest run › **FreeFrame-mac** (a zip
holding FreeFrame.dmg). Open the dmg and drag FreeFrame to Applications.

It isn't signed with an Apple developer account, so the first time: right-click
FreeFrame › **Open** › Open. (If macOS still refuses: System Settings › Privacy
& Security › Open Anyway.)

On first launch it asks for your FreeFrame address; change it later with
FreeFrame › FreeFrame Address… (⌘,).

## Building it yourself

On a Mac with the command line tools (`xcode-select --install`):

    apps/mac/build.sh

makes `apps/mac/build/FreeFrame.app` and `FreeFrame.dmg`.
