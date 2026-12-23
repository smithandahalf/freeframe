"""What's worked out from a cut's AAF, kept between requests (fork).

An AAF's picture, opticals and sound uses are large and only change when it's
imported again or its tracks are chosen; working the trackers' lists out of
them on every request is what made those pages slow. What people edit
(statuses, notes, handles, hidden shots, names) is never kept here: it's read
from the database each time.

A result is kept under the version of the row it came from, as Postgres itself
numbers it (`xmin` and `ctid`: any write to the row, by any process, gives it
new ones). So there is nothing to clear: a changed row is simply asked for
under a new key. The row's columns are read in the same statement as its
version, so a result can't be kept under a version it doesn't belong to.

Results are shared between requests: treat them as read-only, copy to change.
Each server process keeps its own, the most recently used first.
"""
import threading
from collections import OrderedDict
from types import SimpleNamespace
from typing import Any, Callable, Hashable, Optional

from sqlalchemy import inspect as sa_inspect, literal_column, select
from sqlalchemy.orm import object_session

#: A feature's lists come to a few hundred KB each.
KEEP = 200

_kept: "OrderedDict[Hashable, Any]" = OrderedDict()
_lock = threading.Lock()
_MISSING = object()


def clear() -> None:
    with _lock:
        _kept.clear()


def recall(key: Hashable) -> Any:
    with _lock:
        if key in _kept:
            _kept.move_to_end(key)
            return _kept[key]
    return _MISSING


def keep(key: Hashable, value: Any) -> Any:
    with _lock:
        _kept[key] = value
        _kept.move_to_end(key)
        while len(_kept) > KEEP:
            _kept.popitem(last=False)
    return value


def _stored(row) -> bool:
    """Whether the row is as the database has it: one made in memory, or with
    changes not written yet, is worked out from as it is and not kept."""
    try:
        state = sa_inspect(row, raiseerr=False)
        return bool(state is not None and getattr(state, "persistent", False) is True
                    and not object_session(row).is_modified(row))
    except Exception:  # noqa: BLE001 - not kept
        return False


def _version_columns(table) -> list:
    return [literal_column(f"{table.name}.xmin::text"), literal_column(f"{table.name}.ctid::text")]


def version(row) -> Optional[tuple]:
    """The row's version now, or None when it can't be told."""
    if not _stored(row):
        return None
    table = row.__table__
    got = object_session(row).execute(select(*_version_columns(table)).select_from(table).where(table.c.id == row.id)).first()
    return (table.name, str(row.id), got[0], got[1]) if got else None


def derived(row, name: str, columns: tuple, make: Callable[[Any], Any], extra: Hashable = None) -> Any:
    """`make(columns of the row)`, kept until the row changes. `extra` is
    whatever else the result depends on."""
    return derived_with_version(row, name, columns, make, extra)[1]


def derived_with_version(row, name: str, columns: tuple, make: Callable[[Any], Any], extra: Hashable = None) -> tuple:
    now = version(row)
    if now is None:
        return None, make(row)
    found = recall((now, name, extra))
    if found is not _MISSING:
        return now, found
    table = row.__table__
    got = object_session(row).execute(
        select(*_version_columns(table), *(table.c[c] for c in columns)).where(table.c.id == row.id)
    ).first()
    if got is None:  # deleted meanwhile
        return None, make(row)
    now = (table.name, str(row.id), got[0], got[1])
    return now, keep((now, name, extra), make(SimpleNamespace(**dict(zip(columns, got[2:])))))


def together(name: str, versions: tuple, make: Callable[[], Any], extra: Hashable = None) -> Any:
    """`make()`, kept until any of these rows changes; worked out afresh when
    one of the versions isn't known. Take the versions before reading what
    `make` uses."""
    if any(v is None for v in versions):
        return make()
    key = (versions, name, extra)
    found = recall(key)
    return found if found is not _MISSING else keep(key, make())
