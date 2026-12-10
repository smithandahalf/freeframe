"""The sidebar's share-link pictures: the shared file, or the first of several."""
import uuid
from unittest.mock import MagicMock, patch

from apps.api.routers import share


def _q(rows):
    q = MagicMock()
    for m in ("filter", "join", "order_by"):
        getattr(q, m).return_value = q
    q.all.return_value = rows
    return q


def test_asset_link_and_multi_link_get_pictures_folders_do_not():
    single, multi, folder = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    a1, a2, a3 = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db = MagicMock()
    db.query.side_effect = [
        _q([(single, a1)]),                       # links that are one asset
        _q([(multi, a2), (multi, a3)]),           # items of a link of several
        _q([(a1, "thumbs/a1.jpg"), (a2, "thumbs/a2-v2.jpg"), (a2, "thumbs/a2-v1.jpg")]),
    ]
    with patch.object(share, "generate_presigned_get_url", side_effect=lambda k: f"https://s3/{k}"):
        out = share._link_thumbnails(db, [single, multi, folder])
    assert out == {single: "https://s3/thumbs/a1.jpg", multi: "https://s3/thumbs/a2-v2.jpg"}


def test_no_links_no_queries():
    db = MagicMock()
    assert share._link_thumbnails(db, []) == {}
    db.query.assert_not_called()
