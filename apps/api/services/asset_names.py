"""An asset's name follows its newest version's file (fork): stacking a new
cut on an old one names the asset after the new cut. Each version keeps its
own file name (media_files.original_filename) for the stack and the version
list."""
from __future__ import annotations

import re
import unicodedata

MAX = 255


def name_from_file(file_name: str) -> str:
    """"DDD_LP_WIP_v261214.mov" -> "DDD_LP_WIP_v261214" (as the upload names
    a new asset)."""
    n = unicodedata.normalize("NFC", (file_name or "").strip())
    stem = re.sub(r"\.[^/.]+$", "", n) or n
    return stem[:MAX]


def newest_file_name(db, asset_id) -> str | None:
    from ..models.asset import AssetVersion, MediaFile

    row = (
        db.query(MediaFile.original_filename)
        .join(AssetVersion, AssetVersion.id == MediaFile.version_id)
        .filter(AssetVersion.asset_id == asset_id, AssetVersion.deleted_at.is_(None))
        .order_by(AssetVersion.version_number.desc())
        .first()
    )
    return row[0] if row and isinstance(row[0], str) and row[0] else None
