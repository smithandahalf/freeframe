"""Push notifications (fork): each device someone turned them on for, and the
server's own key pair for signing them (services/webpush.py)."""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base

#: What a device gets pushed, and the default for a new one.
TOPICS = {"dm": True, "mention": True, "thread": True, "comments": True, "channel": False}


class PushSubscription(Base):
    __tablename__ = "push_subscriptions"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    endpoint: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    p256dh: Mapped[str] = mapped_column(String(200), nullable=False)
    auth: Mapped[str] = mapped_column(String(100), nullable=False)
    #: {"dm": true, "mention": true, ...}: see TOPICS.
    topics: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    #: "iPhone", "Chrome on Mac"…, for the list of devices.
    device: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_sent_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class PushKey(Base):
    """One row: the server's VAPID key pair, made the first time it's needed."""
    __tablename__ = "push_keys"
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    private_pem: Mapped[str] = mapped_column(Text, nullable=False)
    public_b64: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
