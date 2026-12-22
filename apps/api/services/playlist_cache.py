"""Playlists already rewritten with signed segment URLs (fork).

What's kept is only ever handed to someone whose own token has been checked
first (routers/hls_proxy.py), and each entry records when its URLs stop
working, so:

- it is never given to a viewer whose access ends before that;
- nor to one whose access goes on noticeably longer (1 % of what's left, at
  most 15 minutes), who would find the film stopping early.

The key holds the manifest's own content, read from storage on each request,
so a re-made or deleted stream is noticed at once; and the storage address and
credentials the URLs were signed with, so a Tailscale page never gets the local
network's URLs or the other way round.

Held in each API process's memory, never in Redis or on disk, since the URLs
are themselves the access to the segments. Bounded by size, oldest use first.
"""
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Hashable

MAX_BYTES = 32 * 1024 * 1024
MAX_SHORTER_SECONDS = 15 * 60


class PlaylistCache:
    def __init__(self, max_bytes: int = MAX_BYTES, now: Callable[[], float] = time.time):
        self._max = max_bytes
        self._now = now
        self._lock = threading.Lock()
        # (key, expiry) -> body
        self._entries: OrderedDict[tuple[Hashable, int], bytes] = OrderedDict()
        self._bytes = 0
        # One maker at a time per key; the rest wait for what it makes.
        self._making: dict[Hashable, list] = {}
        self.hits = 0
        self.misses = 0

    def _drop(self, at) -> None:
        self._bytes -= len(self._entries.pop(at))

    def _find(self, key: Hashable, expires: int) -> bytes | None:
        now = self._now()
        for at in [a for a in self._entries if a[1] <= now]:
            self._drop(at)
        shorter = min(MAX_SHORTER_SECONDS, max(0, expires - now) * 0.01)
        best = max((a for a in self._entries if a[0] == key and expires - shorter <= a[1] <= expires),
                   key=lambda a: a[1], default=None)
        if best is None:
            return None
        self._entries.move_to_end(best)
        return self._entries[best]

    def _put(self, key: Hashable, expires: int, body: bytes) -> None:
        if len(body) > self._max or expires <= self._now():
            return
        at = (key, expires)
        if at in self._entries:
            self._drop(at)
        self._entries[at] = body
        self._bytes += len(body)
        while self._bytes > self._max:
            self._drop(next(iter(self._entries)))

    def get(self, key: Hashable, expires: int, make: Callable[[], tuple[bytes, int | None]]) -> bytes:
        """The playlist for `key`, for a viewer whose access ends at `expires` (epoch seconds).

        `make` gives the body and when its URLs end, or None for that when it
        mustn't be kept; those waiting then each make their own, at once.
        """
        with self._lock:
            body = self._find(key, expires)
            if body is not None:
                self.hits += 1
                return body
            gate = self._making.setdefault(key, [threading.Lock(), 0, False])
            gate[1] += 1
        try:
            with gate[0]:
                alone = gate[2]
                with self._lock:
                    body = self._find(key, expires)
                    if body is not None:
                        self.hits += 1
                        return body
                    self.misses += 1
                if not alone:
                    body, ends = make()
                    if ends is None:
                        gate[2] = True
                    else:
                        with self._lock:
                            self._put(key, ends, body)
                    return body
            return make()[0]
        finally:
            with self._lock:
                gate[1] -= 1
                if gate[1] == 0:
                    self._making.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
            self._bytes = 0

    @property
    def size_bytes(self) -> int:
        return self._bytes


playlists = PlaylistCache()
