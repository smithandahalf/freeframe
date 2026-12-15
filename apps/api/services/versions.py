"""Numbering for asset versions, and which version stands for an asset.

Lives here rather than in a router because there are two handlers that create
versions, `upload.initiate_upload` and `assets.initiate_new_version`, and they
are near-verbatim copies of one another. Numbering that drifts between them
hands out different answers for the same asset depending on which route the
client happened to take. The same goes for "the latest version", which the
grid, the player, share links, comments and downloads all ask for:
`current_version` answers it for all of them.
"""
import uuid

from sqlalchemy import case, func, select, text, update
from sqlalchemy.orm import Session

from ..models.asset import Asset, AssetVersion, ProcessingStatus

#: A version in one of these is not something a viewer can open: it is an upload
#: in flight or one that died. It is still the newest version by number, which
#: is why "latest" and "the one to show" are not the same question. It lives
#: here because the asset listings and the admin storage panel both have to
#: answer that question the same way: the panel refuses to let the newest
#: version be deleted on its own, and it has to mean the one people see.
UNVIEWABLE_STATUSES = (ProcessingStatus.uploading, ProcessingStatus.failed)


def next_version_number(db: Session, asset_id: uuid.UUID) -> int:
    """Take the next version number for an asset, and burn it.

    Numbers come from `Asset.last_version_number`, a counter that only goes up,
    not from the version rows. Counting the rows freed a number as soon as the
    retention purge hard-deleted its version, whenever that version was the
    highest one, because the next number was max plus one. With versions
    deletable one at a time that would make "v2" in an exported marker list or a
    share URL name a different cut a month later. Both the comment export and
    share URLs label by the number, so a number meaning one thing for the life of
    an asset is the property worth having, and the counter keeps it after the
    row is gone.

    Numbers are therefore monotonic and never reused, so they can skip: after a
    deleted or reclaimed v2, the next upload is v3.

    The counter is raised to at least the highest number any version row of the
    asset holds, soft-deleted ones included, before it is incremented.
    `uq_asset_versions_asset_version` spans `(asset_id, version_number)` with no
    view of `deleted_at`, so a number below a row that bypassed the counter
    would fail the insert with an `IntegrityError` on every retry, permanently.
    Both handlers go through here, so in practice the counter is already ahead.

    One atomic `UPDATE ... RETURNING`: it row-locks the asset until the caller
    commits, so two uploads racing on one asset are handed different numbers
    instead of the second dying on the unique constraint. Must be called inside
    the transaction that inserts the version.

    It leaves `Asset.updated_at` where it was. The column's `onupdate` would
    otherwise stamp it the moment an upload starts, one that later fails or is
    discarded included, and move the asset to the top of the default sort.
    """
    highest_row = (
        select(func.coalesce(func.max(AssetVersion.version_number), 0))
        .where(AssetVersion.asset_id == asset_id)
        .scalar_subquery()
    )
    return db.execute(
        update(Asset)
        .where(Asset.id == asset_id)
        .values(
            last_version_number=func.greatest(Asset.last_version_number, highest_row) + 1,
            updated_at=Asset.updated_at,
        )
        .returning(Asset.last_version_number)
    ).scalar_one()


def current_version(
    db: Session, asset_id: uuid.UUID, *where, follow_pin: bool = True,
) -> AssetVersion | None:
    """The live version that stands for the asset, among those matching `where`.

    That is the version an editor set as current (`Asset.current_version_id`)
    when it is live and matches, and otherwise the highest-numbered one. Callers
    pass the statuses they can use: a share link or a stream wants `ready`, a
    listing also shows `processing`. `follow_pin=False` answers the default
    alone, which is what setting a version as current compares against.

    One query: the pinned row, if it qualifies, sorts first.
    """
    order = [AssetVersion.version_number.desc()]
    if follow_pin:
        pinned = select(Asset.current_version_id).where(Asset.id == asset_id).scalar_subquery()
        order.insert(0, case((AssetVersion.id == pinned, 0), else_=1))
    return db.query(AssetVersion).filter(
        AssetVersion.asset_id == asset_id, AssetVersion.deleted_at.is_(None), *where,
    ).order_by(*order).first()


def newer_version_ready(db: Session, version: AssetVersion) -> None:
    """End a current-version setting that `version`, now ready, supersedes.

    A new upload takes over from a version set as current, once it can be
    watched: until then the set version stays, so a share link keeps showing it
    rather than falling back to whichever version is newest while the upload
    is still on its way. Only a version numbered above the set one ends it;
    versions become ready once, at the end of their first transcode.

    A version deleted while it transcoded ends nothing: the transcode still
    runs to the end and marks it ready, but it is in the trash, and the set
    version is still the one to show. Restoring it later does not end the
    setting either, as no restore does.

    Whether it is still live is asked in the UPDATE itself, not of `version`:
    the transcode holds that row from before the encode, and a delete the API
    commits while ffmpeg runs is not in it. The check on the object only
    saves the statement when the deletion is already known.

    The asset's row is taken first, before anything flushes, as every door
    that deletes, restores or sets a version takes it (`_lock_live_asset`,
    the Storage page). A session that flushed `version` before the UPDATE
    held the version's row while waiting for the asset's, the reverse order,
    and deadlocked with a delete of that version. Without the wait, the
    UPDATE also worked from what was committed when it started: it missed a
    `PUT` not yet committed, so the setting stayed with a newer version
    ready, and after waiting on a delete of `version` it still read it as
    live. `key_share` (FOR NO KEY UPDATE) is the lock the UPDATE takes
    anyway: it waits for those doors and leaves inserts naming the asset (a
    comment, a new version's row) alone, as their foreign key check takes
    only FOR KEY SHARE. Starting an upload of a new version to the asset
    does wait, until this transaction commits: `next_version_number` updates
    `assets.last_version_number`, which needs the same lock.
    """
    with db.no_autoflush:
        db.execute(
            select(Asset.id).where(Asset.id == version.asset_id).with_for_update(key_share=True)
        )
    if version.deleted_at is not None:
        return
    older = select(AssetVersion.id).where(
        AssetVersion.asset_id == version.asset_id,
        AssetVersion.version_number < version.version_number,
    )
    still_live = select(AssetVersion.id).where(
        AssetVersion.id == version.id, AssetVersion.deleted_at.is_(None),
    ).exists()
    db.execute(
        update(Asset)
        .where(Asset.id == version.asset_id, Asset.current_version_id.in_(older), still_live)
        .values(current_version_id=None)
    )


def end_current_version(db: Session, asset_ids, version_ids) -> None:
    """End the current-version setting of these assets where it is one of these versions.

    Every door that deletes a version on its own calls this, in the same
    transaction as the delete: an editor's `DELETE /assets/{id}/versions/{id}`
    and the Storage page's delete. A restore never sets it again, through
    either door, because it is gone rather than merely ignored while the
    version is in the trash. Deleting a whole asset or project leaves it, so
    the asset comes back as it was.

    The assets are named so the UPDATE goes by primary key rather than
    scanning every asset for the column. Both callers hold those assets' row
    locks already, taken before the versions' rows, as `newer_version_ready`
    does.
    """
    asset_ids, version_ids = list(asset_ids), list(version_ids)
    if not version_ids:
        return
    db.execute(
        update(Asset)
        .where(Asset.id.in_(asset_ids), Asset.current_version_id.in_(version_ids))
        .values(current_version_id=None)
    )


def renumber(db: Session, asset_id) -> None:
    """Number an asset's versions by their place in the stack, as Frame.io
    does (fork): the live ones v1…vN in stack order, oldest first, then any in
    the trash after them, so a stack never shows gaps (v1, v4). The asset's
    counter is left alone (its row isn't locked here): `next_version_number`
    may hand an upload a higher number, and it's renumbered when it lands. The order is
    kept apart from the numbers (`stack_position`), so a version restored from
    the trash goes back to its place, not on top. Ids don't
    change, so comments, approvals, share links and tracker data, which all
    point at a version by id, follow it.

    In two steps, through numbers no version can hold, because
    `uq_asset_versions_asset_version` is checked row by row."""
    params = {"a": str(asset_id)}
    db.flush()
    # The rows in id order first, as every other door takes versions, so this
    # can't close a lock cycle with one of them.
    db.execute(text("SELECT id FROM asset_versions WHERE asset_id = :a ORDER BY id FOR UPDATE"), params)
    db.execute(text("UPDATE asset_versions SET version_number = -1000000 - version_number WHERE asset_id = :a"), params)
    # Place: as kept, new arrivals (no place yet) on top in the order they came.
    # Number: the live ones by place, then the ones in the trash.
    db.execute(text("""
        WITH o AS (
            SELECT id, deleted_at,
                   ROW_NUMBER() OVER (ORDER BY stack_position NULLS LAST, version_number DESC) AS place
            FROM asset_versions WHERE asset_id = :a
        ), r AS (
            SELECT id, place,
                   ROW_NUMBER() OVER (ORDER BY (deleted_at IS NOT NULL), place) AS n
            FROM o
        )
        UPDATE asset_versions v SET version_number = r.n, stack_position = r.place FROM r WHERE v.id = r.id
    """), params)
    # The continuity archive keeps a copy of the number for its labels.
    db.execute(text("""
        UPDATE continuity_versions cv SET version_number = av.version_number
        FROM asset_versions av WHERE cv.version_id = av.id AND av.asset_id = :a
    """), params)
    db.expire_all()
