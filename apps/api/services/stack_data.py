"""Stacking keeps each cut's editorial work with it (fork).

A cut's AAF import, its history of imports, its music cue sheet, its
continuity, its ADR lines and the tracker links pinned to it are filed under
the asset. Stacking moves versions onto another asset; without this they'd
be left behind on the asset that was stacked away.

- Stacking source cuts on top of a target: the newest cut's work becomes
  the stack's current work; the older cut's import stays in the history (its
  snapshots), and its continuity is kept as an earlier continuity.
- Unstacking a version: its own import history goes with it, and if it was
  the newest cut, its current work too.

What's shared across cuts (VFX shot details by shot ID, music sources by
name, transcript fixes, continuity notes by scene) lives on the project or
is carried over when a new cut is imported, so it needs no moving.
"""
from __future__ import annotations

import uuid

from sqlalchemy.orm import Session


def _models():
    from ..models.adr import AdrLine
    from ..models.continuity import ContinuityDoc, ContinuityVersion
    from ..models.editorial import EditImport, EditImportSnapshot, MusicCue
    from ..models.tracker_link import TrackerLink

    return AdrLine, ContinuityDoc, ContinuityVersion, EditImport, EditImportSnapshot, MusicCue, TrackerLink


def _archive_continuity(db: Session, doc, asset_id: uuid.UUID) -> None:
    _a, _d, ContinuityVersion, *_ = _models()
    if doc is None or not doc.rows:
        return
    db.add(ContinuityVersion(
        asset_id=asset_id, project_id=doc.project_id, version_id=doc.version_id, version_number=None,
        rows=doc.rows, edits=doc.edits or {}, scripts=doc.scripts or [], built_at=doc.built_at,
    ))


def stack_onto(db: Session, source_id: uuid.UUID, target_id: uuid.UUID) -> None:
    """The source's cut work moves to the target; the source's is newer (its
    versions go on top), so it becomes the target's current work."""
    AdrLine, ContinuityDoc, ContinuityVersion, EditImport, EditImportSnapshot, MusicCue, TrackerLink = _models()
    db.query(EditImportSnapshot).filter(EditImportSnapshot.asset_id == source_id).update(
        {EditImportSnapshot.asset_id: target_id}, synchronize_session=False)
    src_imp = db.query(EditImport).filter(EditImport.asset_id == source_id).first()
    if isinstance(src_imp, EditImport):
        # The target's ADR lines remember their picture in its cut, to be
        # found again in the newer one.
        from . import adr_follow

        old_imp = db.query(EditImport).filter(EditImport.asset_id == target_id).first()
        if isinstance(old_imp, EditImport):
            adr_follow.anchor_missing(db, target_id, old_imp)
        # The target's own import is already in its history; the newer one
        # takes its place, with its cue sheet.
        db.query(MusicCue).filter(MusicCue.asset_id == target_id).delete(synchronize_session=False)
        db.query(EditImport).filter(EditImport.asset_id == target_id).delete(synchronize_session=False)
        db.flush()
        src_imp.asset_id = target_id
        db.query(MusicCue).filter(MusicCue.asset_id == source_id).update(
            {MusicCue.asset_id: target_id}, synchronize_session=False)
    src_doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == source_id).first()
    if isinstance(src_doc, ContinuityDoc):
        old = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == target_id).first()
        if isinstance(old, ContinuityDoc):
            _archive_continuity(db, old, target_id)
            db.delete(old)
            db.flush()
        # A primary key can't be updated in place everywhere: copy it over.
        db.add(ContinuityDoc(asset_id=target_id, project_id=src_doc.project_id, version_id=src_doc.version_id,
                             rows=src_doc.rows, edits=src_doc.edits or {}, scripts=src_doc.scripts or [],
                             built_at=src_doc.built_at))
        db.delete(src_doc)
    db.query(ContinuityVersion).filter(ContinuityVersion.asset_id == source_id).update(
        {ContinuityVersion.asset_id: target_id}, synchronize_session=False)
    db.query(AdrLine).filter(AdrLine.asset_id == source_id).update(
        {AdrLine.asset_id: target_id}, synchronize_session=False)
    db.query(TrackerLink).filter(TrackerLink.asset_id == source_id).update(
        {TrackerLink.asset_id: target_id}, synchronize_session=False)
    db.flush()
    if isinstance(src_imp, EditImport):
        from . import adr_follow

        adr_follow.follow(db, target_id, src_imp)
        db.flush()


def unstack_from(db: Session, version_id: uuid.UUID, from_id: uuid.UUID, to_id: uuid.UUID, was_newest: bool) -> None:
    """The version split off takes its own imports; if it was the newest cut,
    its current work (import, cue sheet, continuity) too."""
    AdrLine, ContinuityDoc, ContinuityVersion, EditImport, EditImportSnapshot, MusicCue, TrackerLink = _models()
    db.query(EditImportSnapshot).filter(
        EditImportSnapshot.asset_id == from_id, EditImportSnapshot.version_id == version_id,
    ).update({EditImportSnapshot.asset_id: to_id}, synchronize_session=False)
    if not was_newest:
        db.flush()
        _current_from_history(db, to_id)
        return
    imp = db.query(EditImport).filter(EditImport.asset_id == from_id).first()
    if isinstance(imp, EditImport):
        imp.asset_id = to_id
        db.query(MusicCue).filter(MusicCue.asset_id == from_id).update(
            {MusicCue.asset_id: to_id}, synchronize_session=False)
    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == from_id).first()
    if isinstance(doc, ContinuityDoc) and doc.version_id == version_id:
        db.add(ContinuityDoc(asset_id=to_id, project_id=doc.project_id, version_id=doc.version_id,
                             rows=doc.rows, edits=doc.edits or {}, scripts=doc.scripts or [], built_at=doc.built_at))
        db.delete(doc)
    db.query(AdrLine).filter(AdrLine.asset_id == from_id).update(
        {AdrLine.asset_id: to_id}, synchronize_session=False)
    db.flush()
    # The stack it left takes the AAF of its newest video that has one.
    _current_from_history(db, from_id)
    _current_from_history(db, to_id)


def _current_from_history(db: Session, asset_id: uuid.UUID) -> None:
    """A cut left without a current import gets one from its own history
    (fork), so its trackers and viewer don't ask for an AAF again."""
    from ..models.asset import Asset
    from ..routers.editorial import current_from_history

    asset = db.get(Asset, asset_id)
    if isinstance(asset, Asset):
        current_from_history(db, asset)
        db.flush()
