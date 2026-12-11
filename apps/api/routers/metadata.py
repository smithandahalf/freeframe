import secrets
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset
from ..models.metadata import AssetMetadata, Collection, CollectionShare, MetadataField
from ..models.project import ProjectRole
from ..models.user import User
from ..schemas.asset import AssetResponse
from ..schemas.metadata import (
    AssetMetadataResponse,
    AssetMetadataSet,
    CollectionCreate,
    CollectionResponse,
    CollectionItemsAdd,
    CollectionUpdate,
    MetadataFieldUpdate,
    CollectionShareCreate,
    CollectionShareResponse,
    MetadataFieldCreate,
    MetadataFieldResponse,
)
from ..services.permissions import require_project_role
from ..services.search import escape_like
from ..services.smart_filter import RuleError, apply_rules, clean_value, validate_rules

router = APIRouter(tags=["metadata"])


# ── Helpers ────────────────────────────────────────────────────────────────────

def _get_project_for_asset(db: Session, asset_id: uuid.UUID) -> uuid.UUID:
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if not asset:
        raise HTTPException(status_code=404, detail="Asset not found")
    return asset.project_id


def _project_fields(db: Session, project_id: uuid.UUID) -> dict:
    return {
        f.id: f for f in db.query(MetadataField).filter(
            MetadataField.project_id == project_id,
            MetadataField.deleted_at.is_(None),
        ).all()
    }


def _apply_smart_filter(db: Session, project_id: uuid.UUID, rules: dict):
    q = db.query(Asset).filter(
        Asset.project_id == project_id,
        Asset.deleted_at.is_(None),
    )
    try:
        return apply_rules(q, rules, _project_fields(db, project_id))
    except RuleError:
        # A rule that no longer applies (its field was deleted) matches nothing
        # rather than everything.
        return q.filter(Asset.id.is_(None))


def _checked_rules(db: Session, project_id: uuid.UUID, rules: Optional[dict]) -> dict:
    try:
        return validate_rules(rules, _project_fields(db, project_id))
    except RuleError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


def _is_smart(collection: Collection) -> bool:
    return not getattr(collection, "is_manual", False) and bool(collection.filter_rules)


def _manual_assets(db: Session, collection: Collection):
    """A hand-picked collection's live assets, most recently added first."""
    from ..models.metadata import CollectionItem

    return (
        db.query(Asset)
        .join(CollectionItem, CollectionItem.asset_id == Asset.id)
        .filter(
            CollectionItem.collection_id == collection.id,
            Asset.project_id == collection.project_id,
            Asset.deleted_at.is_(None),
        )
        .order_by(CollectionItem.created_at.desc())
    )


def _collection_asset_count(db: Session, collection: Collection) -> int:
    if getattr(collection, "is_manual", False):
        return _manual_assets(db, collection).count()
    if not _is_smart(collection):
        return 0
    return _apply_smart_filter(db, collection.project_id, collection.filter_rules or {}).count()


def _collection_to_response(db: Session, collection: Collection) -> CollectionResponse:
    asset_count = _collection_asset_count(db, collection)
    return CollectionResponse(
        id=collection.id,
        project_id=collection.project_id,
        name=collection.name,
        filter_rules=collection.filter_rules or None,
        is_smart=_is_smart(collection),
        is_manual=bool(getattr(collection, "is_manual", False)),
        asset_count=asset_count,
    )


# ── Metadata Fields ────────────────────────────────────────────────────────────

@router.post(
    "/projects/{project_id}/metadata-fields",
    response_model=MetadataFieldResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_metadata_field(
    project_id: uuid.UUID,
    body: MetadataFieldCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)

    # Check for duplicate name (active fields only)
    existing = db.query(MetadataField).filter(
        MetadataField.project_id == project_id,
        MetadataField.name == body.name,
        MetadataField.deleted_at.is_(None),
    ).first()
    if existing:
        raise HTTPException(status_code=409, detail="A metadata field with this name already exists")

    options = _clean_options(body.field_type, body.options)
    field = MetadataField(
        project_id=project_id,
        name=body.name.strip(),
        field_type=body.field_type,
        options=options,
        required=body.required,
    )
    db.add(field)
    db.commit()
    db.refresh(field)
    return field


def _clean_options(field_type: str, options: Optional[list[str]]) -> Optional[list[str]]:
    if field_type not in ("select", "multi_select"):
        return None
    cleaned = list(dict.fromkeys(o.strip() for o in (options or []) if o and o.strip()))
    if not cleaned:
        raise HTTPException(status_code=422, detail="A choice field needs at least one option")
    if len(cleaned) > 200 or any(len(o) > 100 for o in cleaned):
        raise HTTPException(status_code=422, detail="Up to 200 options of up to 100 characters")
    return cleaned


@router.patch(
    "/projects/{project_id}/metadata-fields/{field_id}",
    response_model=MetadataFieldResponse,
)
def update_metadata_field(
    project_id: uuid.UUID,
    field_id: uuid.UUID,
    body: MetadataFieldUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Rename a field, change its options or whether it is required."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    field = db.query(MetadataField).filter(
        MetadataField.id == field_id,
        MetadataField.project_id == project_id,
        MetadataField.deleted_at.is_(None),
    ).first()
    if not field:
        raise HTTPException(status_code=404, detail="Metadata field not found")
    sent = body.model_fields_set
    if "name" in sent and body.name:
        name = body.name.strip()
        clash = db.query(MetadataField).filter(
            MetadataField.project_id == project_id,
            MetadataField.name == name,
            MetadataField.id != field_id,
            MetadataField.deleted_at.is_(None),
        ).first()
        if clash:
            raise HTTPException(status_code=409, detail="A metadata field with this name already exists")
        field.name = name
    if "options" in sent:
        field.options = _clean_options(field.field_type.value, body.options)
    if "required" in sent and body.required is not None:
        field.required = body.required
    db.commit()
    db.refresh(field)
    return field


@router.get(
    "/projects/{project_id}/metadata-fields",
    response_model=list[MetadataFieldResponse],
)
def list_metadata_fields(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    fields = db.query(MetadataField).filter(
        MetadataField.project_id == project_id,
        MetadataField.deleted_at.is_(None),
    ).all()
    return fields


@router.delete(
    "/projects/{project_id}/metadata-fields/{field_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_metadata_field(
    project_id: uuid.UUID,
    field_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    field = db.query(MetadataField).filter(
        MetadataField.id == field_id,
        MetadataField.project_id == project_id,
        MetadataField.deleted_at.is_(None),
    ).first()
    if not field:
        raise HTTPException(status_code=404, detail="Metadata field not found")
    field.deleted_at = datetime.now(timezone.utc)
    db.commit()


# ── Asset Metadata ─────────────────────────────────────────────────────────────

@router.put(
    "/assets/{asset_id}/metadata",
    response_model=list[AssetMetadataResponse],
)
def set_asset_metadata(
    asset_id: uuid.UUID,
    body: list[AssetMetadataSet],
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    project_id = _get_project_for_asset(db, asset_id)
    require_project_role(db, project_id, current_user, ProjectRole.editor)

    for item in body:
        # Validate field exists and belongs to this project
        field = db.query(MetadataField).filter(
            MetadataField.id == item.field_id,
            MetadataField.project_id == project_id,
            MetadataField.deleted_at.is_(None),
        ).first()
        if not field:
            raise HTTPException(
                status_code=404,
                detail=f"Metadata field {item.field_id} not found in this project",
            )

        try:
            value = clean_value(field, item.value)
        except RuleError as exc:
            raise HTTPException(status_code=422, detail=str(exc))

        existing = db.query(AssetMetadata).filter(
            AssetMetadata.asset_id == asset_id,
            AssetMetadata.field_id == item.field_id,
        ).first()
        if value is None:
            # Cleared: no row, so "is empty" filters and listings agree.
            if existing:
                db.delete(existing)
        elif existing:
            existing.value = value
        else:
            db.add(AssetMetadata(
                asset_id=asset_id,
                field_id=item.field_id,
                value=value,
            ))

    db.commit()

    # Return current metadata with field names
    return _get_asset_metadata_responses(db, asset_id)


@router.get(
    "/assets/{asset_id}/metadata",
    response_model=list[AssetMetadataResponse],
)
def get_asset_metadata(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    project_id = _get_project_for_asset(db, asset_id)
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    return _get_asset_metadata_responses(db, asset_id)


def _get_asset_metadata_responses(db: Session, asset_id: uuid.UUID) -> list[AssetMetadataResponse]:
    rows = (
        db.query(AssetMetadata, MetadataField)
        .join(MetadataField, AssetMetadata.field_id == MetadataField.id)
        .filter(
            AssetMetadata.asset_id == asset_id,
            MetadataField.deleted_at.is_(None),
        )
        .all()
    )
    return [
        AssetMetadataResponse(
            field_id=meta.field_id,
            field_name=field.name,
            field_type=field.field_type,
            value=meta.value,
        )
        for meta, field in rows
    ]


# ── Collections ────────────────────────────────────────────────────────────────

@router.post(
    "/projects/{project_id}/collections",
    response_model=CollectionResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_collection(
    project_id: uuid.UUID,
    body: CollectionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    collection = Collection(
        project_id=project_id,
        name=body.name.strip(),
        filter_rules={} if body.is_manual else _checked_rules(db, project_id, body.filter_rules),
        is_manual=body.is_manual,
        created_by=current_user.id,
    )
    db.add(collection)
    db.commit()
    db.refresh(collection)
    return _collection_to_response(db, collection)


@router.get(
    "/projects/{project_id}/collections",
    response_model=list[CollectionResponse],
)
def list_collections(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    collections = db.query(Collection).filter(
        Collection.project_id == project_id,
        Collection.deleted_at.is_(None),
    ).all()

    return [_collection_to_response(db, col) for col in collections]


@router.get(
    "/projects/{project_id}/collections/{collection_id}",
    response_model=CollectionResponse,
)
def get_collection(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    collection = db.query(Collection).filter(
        Collection.id == collection_id,
        Collection.project_id == project_id,
        Collection.deleted_at.is_(None),
    ).first()
    if not collection:
        raise HTTPException(status_code=404, detail="Collection not found")

    return _collection_to_response(db, collection)


def _live_collection(db: Session, project_id: uuid.UUID, collection_id: uuid.UUID) -> Collection:
    collection = db.query(Collection).filter(
        Collection.id == collection_id,
        Collection.project_id == project_id,
        Collection.deleted_at.is_(None),
    ).first()
    if not collection:
        raise HTTPException(status_code=404, detail="Collection not found")
    return collection


@router.patch(
    "/projects/{project_id}/collections/{collection_id}",
    response_model=CollectionResponse,
)
def update_collection(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    body: CollectionUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    collection = _live_collection(db, project_id, collection_id)
    sent = body.model_fields_set
    if "name" in sent and body.name:
        collection.name = body.name.strip()
    if "filter_rules" in sent and not getattr(collection, "is_manual", False):
        collection.filter_rules = _checked_rules(db, project_id, body.filter_rules)
    db.commit()
    db.refresh(collection)
    return _collection_to_response(db, collection)


@router.get(
    "/projects/{project_id}/collections/{collection_id}/assets",
    response_model=list[AssetResponse],
)
def list_collection_assets(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The assets a saved view matches right now, newest first (max 500)."""
    from .assets import _build_asset_responses_bulk

    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    collection = _live_collection(db, project_id, collection_id)
    if getattr(collection, "is_manual", False):
        return _build_asset_responses_bulk(_manual_assets(db, collection).limit(500).all(), db)
    assets = (
        _apply_smart_filter(db, project_id, collection.filter_rules or {})
        .order_by(Asset.created_at.desc())
        .limit(500)
        .all()
    )
    return _build_asset_responses_bulk(assets, db)


@router.delete(
    "/projects/{project_id}/collections/{collection_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_collection(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    collection = db.query(Collection).filter(
        Collection.id == collection_id,
        Collection.project_id == project_id,
        Collection.deleted_at.is_(None),
    ).first()
    if not collection:
        raise HTTPException(status_code=404, detail="Collection not found")
    collection.deleted_at = datetime.now(timezone.utc)
    db.commit()


# ── Hand-picked collections (fork) ────────────────────────────────────────────

@router.post(
    "/projects/{project_id}/collections/{collection_id}/items",
    response_model=CollectionResponse,
)
def add_collection_items(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    body: CollectionItemsAdd,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Add assets of this project to a hand-picked collection. Ones already
    in it, or from elsewhere, are skipped."""
    from ..models.metadata import CollectionItem

    require_project_role(db, project_id, current_user, ProjectRole.editor)
    collection = _live_collection(db, project_id, collection_id)
    if not getattr(collection, "is_manual", False):
        raise HTTPException(status_code=409, detail="This collection picks its assets by rules")
    wanted = set(body.asset_ids)
    ours = {
        a.id for a in db.query(Asset.id).filter(
            Asset.id.in_(wanted), Asset.project_id == project_id, Asset.deleted_at.is_(None),
        ).all()
    }
    have = {
        i.asset_id for i in db.query(CollectionItem.asset_id).filter(
            CollectionItem.collection_id == collection.id, CollectionItem.asset_id.in_(ours),
        ).all()
    }
    for asset_id in body.asset_ids:
        if asset_id in ours and asset_id not in have:
            db.add(CollectionItem(collection_id=collection.id, asset_id=asset_id, added_by=current_user.id))
            have.add(asset_id)
    db.commit()
    return _collection_to_response(db, collection)


@router.delete(
    "/projects/{project_id}/collections/{collection_id}/items/{asset_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def remove_collection_item(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from ..models.metadata import CollectionItem

    require_project_role(db, project_id, current_user, ProjectRole.editor)
    collection = _live_collection(db, project_id, collection_id)
    db.query(CollectionItem).filter(
        CollectionItem.collection_id == collection.id, CollectionItem.asset_id == asset_id,
    ).delete(synchronize_session=False)
    db.commit()


# ── Collection Sharing ─────────────────────────────────────────────────────────

@router.post(
    "/projects/{project_id}/collections/{collection_id}/share",
    status_code=status.HTTP_201_CREATED,
)
def share_collection(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    body: CollectionShareCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    collection = db.query(Collection).filter(
        Collection.id == collection_id,
        Collection.project_id == project_id,
        Collection.deleted_at.is_(None),
    ).first()
    if not collection:
        raise HTTPException(status_code=404, detail="Collection not found")

    token = secrets.token_urlsafe(32)
    share = CollectionShare(
        collection_id=collection_id,
        token=token,
        permission=body.permission,
        expires_at=body.expires_at,
        created_by=current_user.id,
    )
    db.add(share)
    db.commit()
    db.refresh(share)
    return {"id": str(share.id), "token": share.token, "permission": share.permission}


@router.get(
    "/projects/{project_id}/collections/{collection_id}/shares",
    response_model=list[CollectionShareResponse],
)
def list_collection_shares(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    collection = db.query(Collection).filter(
        Collection.id == collection_id,
        Collection.project_id == project_id,
        Collection.deleted_at.is_(None),
    ).first()
    if not collection:
        raise HTTPException(status_code=404, detail="Collection not found")

    shares = db.query(CollectionShare).filter(
        CollectionShare.collection_id == collection_id,
        CollectionShare.deleted_at.is_(None),
    ).all()
    return shares


@router.delete(
    "/projects/{project_id}/collections/{collection_id}/share/{share_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def remove_collection_share(
    project_id: uuid.UUID,
    collection_id: uuid.UUID,
    share_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    collection = db.query(Collection).filter(
        Collection.id == collection_id,
        Collection.project_id == project_id,
        Collection.deleted_at.is_(None),
    ).first()
    if not collection:
        raise HTTPException(status_code=404, detail="Collection not found")

    share = db.query(CollectionShare).filter(
        CollectionShare.id == share_id,
        CollectionShare.collection_id == collection_id,
        CollectionShare.deleted_at.is_(None),
    ).first()
    if not share:
        raise HTTPException(status_code=404, detail="Share not found")
    share.deleted_at = datetime.now(timezone.utc)
    db.commit()
