"""
Database models for TelePlay streaming app.
"""
from datetime import date, datetime
from typing import Optional, List
from sqlalchemy import event, func, text, BigInteger, String, Integer, Boolean, ForeignKey, Date, DateTime, Text, Index, UniqueConstraint, LargeBinary, Float, JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .database import Base


class User(Base):
    """Telegram user who uses the bot."""
    __tablename__ = "users"
    
    id: Mapped[int] = mapped_column(primary_key=True)
    inbox_tip_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    telegram_id: Mapped[int] = mapped_column(BigInteger, unique=True, nullable=False, index=True)
    username: Mapped[Optional[str]] = mapped_column(String(255))
    first_name: Mapped[Optional[str]] = mapped_column(String(255))
    last_name: Mapped[Optional[str]] = mapped_column(String(255))
    display_name: Mapped[Optional[str]] = mapped_column(String(255))
    profile_photo: Mapped[Optional[bytes]] = mapped_column(LargeBinary)
    profile_photo_mime: Mapped[Optional[str]] = mapped_column(String(64))
    profile_photo_updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    login_username: Mapped[Optional[str]] = mapped_column(String(64), unique=True, index=True)
    password_hash: Mapped[Optional[str]] = mapped_column(Text)
    totp_secret_encrypted: Mapped[Optional[str]] = mapped_column(Text)
    vault_password_hash: Mapped[Optional[str]] = mapped_column(Text)
    failed_login_attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    login_locked_until: Mapped[Optional[datetime]] = mapped_column(DateTime)
    storage_channel_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    storage_channels_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    delete_storage_files: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    youtube_caption_template: Mapped[str] = mapped_column(Text, default="📝 [عنوان]\n📺 [سازنده]\n🔗 [لینک]", nullable=False)
    instagram_caption_template: Mapped[str] = mapped_column(Text, default="📝 [عنوان]\n📷 [سازنده]\n🔗 [لینک]", nullable=False)
    tag_settings_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    tag_exclusions_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    saved_filters_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    incoming_file_routing_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    show_file_tags: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    file_tag_limit: Mapped[int] = mapped_column(Integer, default=2, nullable=False)
    tts_settings_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    player_state_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    offline_manifest_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    gemini_api_keys_encrypted: Mapped[Optional[str]] = mapped_column(Text)
    google_drive_credentials_encrypted: Mapped[Optional[str]] = mapped_column(Text)
    google_drive_email: Mapped[Optional[str]] = mapped_column(String(255))
    can_use_monitors: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    can_create_rooms: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    auth_version: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    last_active: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    @property
    def has_profile_photo(self) -> bool:
        return bool(self.profile_photo)
    
    # Relationships
    folders: Mapped[List["Folder"]] = relationship(back_populates="user", cascade="all, delete-orphan")
    files: Mapped[List["File"]] = relationship(back_populates="user", cascade="all, delete-orphan")
    watch_progress: Mapped[List["WatchProgress"]] = relationship(back_populates="user", cascade="all, delete-orphan")
    playlists: Mapped[List["Playlist"]] = relationship(back_populates="user", cascade="all, delete-orphan")
    packs: Mapped[List["Pack"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class AuthSession(Base):
    """One revocable browser or Mini App login session."""
    __tablename__ = "auth_sessions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    device_name: Mapped[str] = mapped_column(String(255), default="دستگاه ناشناس", nullable=False)
    user_agent: Mapped[Optional[str]] = mapped_column(Text)
    ip_address: Mapped[Optional[str]] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    telegram_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime)


class LinkAutomationKey(Base):
    """One revocable, link-import-only credential per account."""
    __tablename__ = "link_automation_keys"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    last_used_at: Mapped[Optional[datetime]] = mapped_column(DateTime)


class RemoteApiGrant(Base):
    """A disabled grant retains today's usage across key and permission changes."""
    __tablename__ = "remote_api_grants"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    scope: Mapped[str] = mapped_column(String(32), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
    daily_limit: Mapped[int] = mapped_column(Integer, nullable=False)
    usage_date: Mapped[Optional[date]] = mapped_column(Date)
    used_today: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class RemoteApiKey(Base):
    """Personal library automation credential, invalidated on global logout."""
    __tablename__ = "remote_api_keys"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    auth_version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    last_used_at: Mapped[Optional[datetime]] = mapped_column(DateTime)


class WorkspaceGrant(Base):
    """Permission for one user to open another user's Komod space."""
    __tablename__ = "workspace_grants"

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    member_user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    permission: Mapped[str] = mapped_column(String(16), default="read", nullable=False)
    scope_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    __table_args__ = (UniqueConstraint("owner_user_id", "member_user_id", name="uq_workspace_grant"),)


class BotChatMessage(Base):
    """Only IDs needed for user-requested cleanup of a private bot conversation."""
    __tablename__ = "bot_chat_messages"

    bot_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    chat_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    message_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, index=True)


class BotUserState(Base):
    """Persistent Telegram bot UI state for one user."""
    __tablename__ = "bot_user_states"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    current_drawer_id: Mapped[Optional[int]] = mapped_column(Integer)
    upload_drawer_id: Mapped[Optional[int]] = mapped_column(Integer)
    library_filters_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    search_filters_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    search_query: Mapped[Optional[str]] = mapped_column(String(100))
    sort_preferences_json: Mapped[str] = mapped_column(Text, default='[["created", "desc"]]', nullable=False)
    batch_selection_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    batch_target: Mapped[Optional[str]] = mapped_column(String(255))
    show_file_actions: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    app_only_review: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    review_uploads: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    link_delivery_mode: Mapped[str] = mapped_column(String(16), default="both", nullable=False)
    stt_ask_prompt: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    link_notify_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )


class AppSetting(Base):
    """Small server-wide settings editable by administrators."""
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(120), primary_key=True)
    value: Mapped[str] = mapped_column(Text, default="", nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )


class TelegramDestination(Base):
    """A reusable Telegram person, group, or channel destination."""
    __tablename__ = "telegram_destinations"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    chat_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    chat_type: Mapped[str] = mapped_column(String(24), default="unknown", nullable=False)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )

    __table_args__ = (
        UniqueConstraint("user_id", "chat_id", name="uq_telegram_destination_user_chat"),
    )


class TelegramGroupSettings(Base):
    """Feature switches and daily quotas for one Telegram group."""
    __tablename__ = "telegram_group_settings"

    chat_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    title: Mapped[str] = mapped_column(String(255), default="گروه تلگرام", nullable=False)
    approved: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    tts_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    stt_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    link_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    stt_ask_prompt: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    link_notify_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    tts_daily_limit: Mapped[int] = mapped_column(Integer, default=20, nullable=False)
    stt_daily_limit: Mapped[int] = mapped_column(Integer, default=20, nullable=False)
    link_daily_limit: Mapped[int] = mapped_column(Integer, default=100, nullable=False)
    member_tts_daily_limit: Mapped[int] = mapped_column(Integer, default=5, nullable=False)
    member_stt_daily_limit: Mapped[int] = mapped_column(Integer, default=5, nullable=False)
    member_link_daily_limit: Mapped[int] = mapped_column(Integer, default=20, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )


class GroupCabinet(Base):
    """A shared media index owned by one connected Telegram group."""
    __tablename__ = "group_cabinets"

    id: Mapped[int] = mapped_column(primary_key=True)
    chat_id: Mapped[int] = mapped_column(BigInteger, unique=True, nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(255), default="کمد گروه", nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    storage_channel_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    max_storage_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    member_daily_add_limit: Mapped[int] = mapped_column(Integer, default=50, nullable=False)
    created_by_user_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)

    items: Mapped[List["GroupCabinetItem"]] = relationship(
        back_populates="cabinet", cascade="all, delete-orphan"
    )
    members: Mapped[List["GroupCabinetMember"]] = relationship(
        back_populates="cabinet", cascade="all, delete-orphan"
    )


class GroupCabinetMember(Base):
    """Cached group-cabinet membership and editor role."""
    __tablename__ = "group_cabinet_members"

    id: Mapped[int] = mapped_column(primary_key=True)
    cabinet_id: Mapped[int] = mapped_column(ForeignKey("group_cabinets.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(16), default="viewer", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    cabinet: Mapped["GroupCabinet"] = relationship(back_populates="members")

    __table_args__ = (
        UniqueConstraint("cabinet_id", "user_id", name="uq_group_cabinet_member"),
    )


class GroupCabinetItem(Base):
    """A reference to a stored file visible inside a group cabinet."""
    __tablename__ = "group_cabinet_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    cabinet_id: Mapped[int] = mapped_column(ForeignKey("group_cabinets.id", ondelete="CASCADE"), nullable=False, index=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), nullable=False, index=True)
    added_by_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    cabinet: Mapped["GroupCabinet"] = relationship(back_populates="items")
    file: Mapped["File"] = relationship()

    __table_args__ = (
        UniqueConstraint("cabinet_id", "file_id", name="uq_group_cabinet_file"),
        Index("idx_group_cabinet_items_order", cabinet_id, created_at, id),
    )


class TelegramGroupUsage(Base):
    """Daily group and per-member counters for Telegram group tools."""
    __tablename__ = "telegram_group_usage"

    id: Mapped[int] = mapped_column(primary_key=True)
    chat_id: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    telegram_user_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    usage_date: Mapped[date] = mapped_column(Date, nullable=False)
    tts_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    stt_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    link_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )

    __table_args__ = (
        UniqueConstraint("chat_id", "telegram_user_id", "usage_date", name="uq_group_usage_member_day"),
        Index("idx_group_usage_chat_day", chat_id, usage_date),
    )


class TelegramFileLinkUsage(Base):
    """One play/download-link request, used for rolling user quotas."""
    __tablename__ = "telegram_file_link_usage"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    telegram_user_id: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    chat_id: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False, index=True)

    __table_args__ = (
        Index("idx_file_link_usage_user_created", user_id, created_at),
    )


class SourceMonitor(Base):
    """A scheduled source check that can route new entries to Telegram."""
    __tablename__ = "source_monitors"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    source_type: Mapped[str] = mapped_column(String(24), nullable=False)
    source_url: Mapped[str] = mapped_column(Text, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    interval_minutes: Mapped[int] = mapped_column(Integer, default=60, nullable=False)
    run_at: Mapped[Optional[str]] = mapped_column(String(5))
    filters_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    actions_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    last_cursor: Mapped[Optional[str]] = mapped_column(Text)
    last_checked_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    last_error: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )


class InstagramInboxSender(Base):
    """An Instagram sender that may be linked to one Komod account."""
    __tablename__ = "instagram_inbox_senders"

    id: Mapped[int] = mapped_column(primary_key=True)
    instagram_user_id: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    username: Mapped[Optional[str]] = mapped_column(String(255))
    display_name: Mapped[Optional[str]] = mapped_column(String(120))
    telegram_user_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    pairing_code: Mapped[str] = mapped_column(String(12), unique=True, nullable=False, index=True)
    approved: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    blocked: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    save_to_library: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    selected_destination_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("telegram_destinations.id", ondelete="SET NULL"), index=True
    )
    hourly_limit: Mapped[int] = mapped_column(Integer, default=2, nullable=False)
    daily_limit: Mapped[int] = mapped_column(Integer, default=5, nullable=False)
    monthly_limit: Mapped[int] = mapped_column(Integer, default=50, nullable=False)
    daily_quota_reset_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    pairing_message_sent: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    received_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    forwarded_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_message_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False
    )


class InstagramInboxEvent(Base):
    """Minimal, deduplicated record of a shared Instagram post."""
    __tablename__ = "instagram_inbox_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    sender_id: Mapped[int] = mapped_column(
        ForeignKey("instagram_inbox_senders.id", ondelete="CASCADE"), nullable=False, index=True
    )
    event_id: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    shared_url: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="pending", nullable=False, index=True)
    import_job_id: Mapped[Optional[str]] = mapped_column(String(64), index=True)
    cached_files_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    error: Mapped[Optional[str]] = mapped_column(Text)
    received_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    queued_at: Mapped[Optional[datetime]] = mapped_column(DateTime)

    __table_args__ = (Index("idx_instagram_event_sender_status", sender_id, status),)


class TTSVoicePreview(Base):
    """A server-wide cached voice sample shared by every user."""
    __tablename__ = "tts_voice_previews"

    id: Mapped[int] = mapped_column(primary_key=True)
    model: Mapped[str] = mapped_column(String(120), nullable=False)
    voice: Mapped[str] = mapped_column(String(80), nullable=False)
    audio: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    __table_args__ = (UniqueConstraint("model", "voice", name="uq_tts_preview_model_voice"),)


class TTSUsage(Base):
    """Per-user speech limits and durable TTS/STT usage counters."""
    __tablename__ = "tts_usage"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    daily_limit: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    max_chars: Mapped[int] = mapped_column(Integer, default=200_000, nullable=False)
    used_today: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    usage_date: Mapped[Optional[date]] = mapped_column(Date)
    total_jobs: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_chars: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    stt_daily_limit: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    stt_max_seconds: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    stt_used_today: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    stt_total_jobs: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    stt_total_seconds: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    link_hourly_limit: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    link_daily_limit: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    link_monthly_limit: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )


class ProcessingJob(Base):
    """Durable state for background TTS/STT work across app restarts."""
    __tablename__ = "processing_jobs"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    state: Mapped[str] = mapped_column(String(32), default="queued", nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    progress: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    message: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    result_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow
    )
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime)

    __table_args__ = (
        Index("idx_processing_job_user_kind_created", user_id, kind, created_at),
    )


class Folder(Base):
    """User-created folder for organizing files."""
    __tablename__ = "folders"
    
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    parent_id: Mapped[Optional[int]] = mapped_column(ForeignKey("folders.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text)
    color: Mapped[Optional[str]] = mapped_column(String(7))
    icon: Mapped[Optional[str]] = mapped_column(String(16))
    cover_file_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("files.id", ondelete="SET NULL", use_alter=True, name="fk_folder_cover_file"), nullable=True
    )
    is_favorite: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_hidden: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_blurred: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    # Relationships
    user: Mapped["User"] = relationship(back_populates="folders")
    parent: Mapped[Optional["Folder"]] = relationship(back_populates="children", remote_side=[id])
    children: Mapped[List["Folder"]] = relationship(back_populates="parent", cascade="all, delete-orphan")
    files: Mapped[List["File"]] = relationship(back_populates="folder", foreign_keys="File.folder_id")
    
    # Indexes
    __table_args__ = (
        Index("idx_folder_user_parent", user_id, parent_id),
        Index("idx_folder_user_parent_hidden_name", user_id, parent_id, is_hidden, name),
        Index("idx_folder_user_cover", user_id, cover_file_id),
    )


class File(Base):
    """File stored in Telegram, metadata in database."""
    __tablename__ = "files"
    # Transient provenance used only when creating the activity row.
    activity_source = "unknown"
    activity_actor_id = None
    activity_kind = "add"
    
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    folder_id: Mapped[Optional[int]] = mapped_column(ForeignKey("folders.id", ondelete="SET NULL"))
    
    # Telegram-specific identifiers
    file_id: Mapped[str] = mapped_column(String(255), nullable=False)
    file_unique_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    channel_message_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    storage_channel_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    
    # File metadata
    file_name: Mapped[str] = mapped_column(String(500), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text)
    artist: Mapped[Optional[str]] = mapped_column(String(512))
    custom_lyrics: Mapped[Optional[str]] = mapped_column(Text, deferred=True)
    lyrics_source_url: Mapped[Optional[str]] = mapped_column(Text, deferred=True)
    lyrics_lookup_after: Mapped[Optional[datetime]] = mapped_column(DateTime, deferred=True)
    # When enabled, opening this attachment shows its caption as the primary
    # document while the original media remains available from that document.
    prefer_text_view: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Private normalized source used by library search. It is intentionally
    # absent from FileResponse so note contents never leak in list endpoints.
    search_text: Mapped[Optional[str]] = mapped_column(Text)
    content_hash: Mapped[Optional[str]] = mapped_column(String(64), index=True)
    is_shortcut: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    tags_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    is_favorite: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_hidden: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    pending_review: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0", nullable=False)
    is_embedded: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_blurred: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    file_size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    mime_type: Mapped[Optional[str]] = mapped_column(String(100))
    file_type: Mapped[str] = mapped_column(String(50), nullable=False)  # video, audio, document, image, text
    
    # Media-specific metadata
    duration: Mapped[Optional[int]] = mapped_column(Integer)  # seconds
    width: Mapped[Optional[int]] = mapped_column(Integer)
    height: Mapped[Optional[int]] = mapped_column(Integer)
    thumbnail_file_id: Mapped[Optional[str]] = mapped_column(String(255))
    audio_variant_file_id: Mapped[Optional[str]] = mapped_column(String(255))
    audio_variant_unique_id: Mapped[Optional[str]] = mapped_column(String(255))
    audio_variant_message_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    audio_variant_storage_channel_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    audio_variant_size: Mapped[Optional[int]] = mapped_column(BigInteger)
    compatible_video_file_id: Mapped[Optional[str]] = mapped_column(String(255))
    compatible_video_unique_id: Mapped[Optional[str]] = mapped_column(String(255))
    compatible_video_message_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    compatible_video_storage_channel_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    compatible_video_size: Mapped[Optional[int]] = mapped_column(BigInteger)
    
    # Sharing
    public_hash: Mapped[Optional[str]] = mapped_column(String(64), unique=True, index=True)
    public_expires_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    public_password_hash: Mapped[Optional[str]] = mapped_column(Text)
    public_allow_download: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    public_view_limit: Mapped[Optional[int]] = mapped_column(Integer)
    public_view_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    
    # Timestamps
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    # Relationships
    user: Mapped["User"] = relationship(back_populates="files")
    folder: Mapped[Optional["Folder"]] = relationship(back_populates="files", foreign_keys=[folder_id])
    watch_progress: Mapped[List["WatchProgress"]] = relationship(back_populates="file", cascade="all, delete-orphan")
    playlist_items: Mapped[List["PlaylistItem"]] = relationship(back_populates="file", cascade="all, delete-orphan")
    
    # Indexes
    __table_args__ = (
        Index("ix_files_lyrics_lookup", lyrics_lookup_after, id,
              postgresql_where=text("file_type = 'audio' AND is_hidden IS false AND custom_lyrics IS NULL AND duration > 0"),
              sqlite_where=text("file_type = 'audio' AND is_hidden IS false AND custom_lyrics IS NULL AND duration > 0")),
        Index("idx_files_name_page", user_id, is_hidden, is_embedded, is_pinned.desc(), func.lower(file_name), id, file_type),
        Index("idx_files_folder_page", user_id, folder_id, is_hidden, is_embedded, is_pinned.desc(), created_at.desc(), id),
        Index("idx_files_library_page", user_id, is_hidden, is_embedded, is_pinned.desc(), created_at.desc(), id),
        Index("idx_file_user_folder", user_id, folder_id),
        Index("idx_file_type", file_type),
        Index("idx_file_user_hidden_created", user_id, is_hidden, created_at),
        Index("idx_file_user_folder_hidden_created", user_id, folder_id, is_hidden, created_at),
        Index("idx_file_user_favorite_created", user_id, is_favorite, created_at),
        Index("idx_file_user_type_created", user_id, file_type, created_at),
    )


class FileActivity(Base):
    """One row per saved file or completed transfer, without private URLs or titles."""
    __tablename__ = "file_activity"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    file_id: Mapped[Optional[int]] = mapped_column(ForeignKey("files.id", ondelete="SET NULL"), index=True)
    kind: Mapped[str] = mapped_column(String(16))
    source: Mapped[str] = mapped_column(String(64))
    file_type: Mapped[str] = mapped_column(String(50))
    file_size: Mapped[int] = mapped_column(BigInteger)
    storage_channel_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index("idx_activity_user_date", user_id, created_at, id),
        Index("idx_activity_date", created_at),
    )

    @classmethod
    def for_file(cls, file, actor_id, kind, source):
        return cls(user_id=actor_id, file_id=file.id, kind=kind, source=source,
                   file_type=file.file_type, file_size=file.file_size,
                   storage_channel_id=file.storage_channel_id)


@event.listens_for(File, "after_insert")
def record_addition(_mapper, connection, file):
    # Temporary inputs used for speech recognition never enter the library.
    if file.activity_kind is None:
        return
    # Runs in the insert transaction, including bot uploads and multi-file imports.
    connection.execute(FileActivity.__table__.insert().values(
        user_id=file.activity_actor_id or file.user_id, file_id=file.id,
        kind=file.activity_kind, source=file.activity_source, file_type=file.file_type,
        file_size=file.file_size, storage_channel_id=file.storage_channel_id, created_at=file.created_at,
    ))


class WatchProgress(Base):
    """Track video watch progress for continue watching feature."""
    __tablename__ = "watch_progress"
    
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, default=0)  # seconds
    duration: Mapped[Optional[int]] = mapped_column(Integer)
    completed: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    # Relationships
    user: Mapped["User"] = relationship(back_populates="watch_progress")
    file: Mapped["File"] = relationship(back_populates="watch_progress")
    
    # Unique constraint
    __table_args__ = (
        Index("idx_watch_file", file_id),
        Index("idx_watch_user_file", user_id, file_id, unique=True),
    )


class Playlist(Base):
    """An ordered collection of the user's audio and video files."""
    __tablename__ = "playlists"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # A non-null chat id makes this a shared Telegram group playlist. Personal
    # playlists keep this field null and retain their existing ownership.
    group_chat_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text)
    cover_file_id: Mapped[Optional[int]] = mapped_column(ForeignKey("files.id", ondelete="SET NULL"), nullable=True)
    cover_media_ids: Mapped[Optional[List[int]]] = mapped_column(JSON, nullable=True)
    cover_is_manual: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    user: Mapped["User"] = relationship(back_populates="playlists")
    items: Mapped[List["PlaylistItem"]] = relationship(
        back_populates="playlist", cascade="all, delete-orphan", order_by="PlaylistItem.position"
    )
    cover_file: Mapped[Optional["File"]] = relationship(foreign_keys="Playlist.cover_file_id")

    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_playlist_user_name"),
        UniqueConstraint("group_chat_id", "name", name="uq_playlist_group_name"),
        Index("idx_playlist_user_cover", user_id, cover_file_id),
    )


class PlaylistItem(Base):
    """A file and its manual position inside a playlist."""
    __tablename__ = "playlist_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    playlist_id: Mapped[int] = mapped_column(ForeignKey("playlists.id", ondelete="CASCADE"), nullable=False)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), nullable=False)
    # Optional playlist-local label. Renaming an entry must not rename the
    # original file in its owner's cabinet or in other shared playlists.
    display_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    added_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    playlist: Mapped["Playlist"] = relationship(back_populates="items")
    file: Mapped["File"] = relationship(back_populates="playlist_items")

    __table_args__ = (
        Index("idx_playlist_position", playlist_id, position),
    )


class WatchRoom(Base):
    """A temporary synchronized listening or watch room."""
    __tablename__ = "watch_rooms"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    theme: Mapped[str] = mapped_column(String(24), default="violet", nullable=False)
    password_hash: Mapped[Optional[str]] = mapped_column(Text)
    max_members: Mapped[int] = mapped_column(Integer, default=8, nullable=False)
    chat_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    voice_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    queue_visible_to_viewers: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    current_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    playback_position: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    playback_rate: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)
    is_playing: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    state_updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)


class RoomMember(Base):
    __tablename__ = "room_members"

    id: Mapped[int] = mapped_column(primary_key=True)
    room_id: Mapped[str] = mapped_column(ForeignKey("watch_rooms.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(16), default="viewer", nullable=False)
    joined_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    __table_args__ = (UniqueConstraint("room_id", "user_id", name="uq_room_member"),)


class RoomItem(Base):
    __tablename__ = "room_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    room_id: Mapped[str] = mapped_column(ForeignKey("watch_rooms.id", ondelete="CASCADE"), nullable=False, index=True)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    __table_args__ = (Index("idx_room_item_position", room_id, position),)


class RoomMessage(Base):
    __tablename__ = "room_messages"

    id: Mapped[int] = mapped_column(primary_key=True)
    room_id: Mapped[str] = mapped_column(ForeignKey("watch_rooms.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    content: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False, index=True)


class RoomMessageReaction(Base):
    __tablename__ = "room_message_reactions"

    id: Mapped[int] = mapped_column(primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey("room_messages.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    emoji: Mapped[str] = mapped_column(String(12), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    __table_args__ = (UniqueConstraint("message_id", "user_id", "emoji", name="uq_room_message_reaction"),)


class Pack(Base):
    """A named, ordered collection of mixed files shown beside folders."""
    __tablename__ = "packs"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    parent_folder_id: Mapped[Optional[int]] = mapped_column(ForeignKey("folders.id", ondelete="SET NULL"), index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text)
    cover_file_id: Mapped[Optional[int]] = mapped_column(ForeignKey("files.id", ondelete="SET NULL"))
    cover_position_x: Mapped[int] = mapped_column(Integer, nullable=False, default=50)
    cover_position_y: Mapped[int] = mapped_column(Integer, nullable=False, default=50)
    cover_zoom: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    hide_member_files: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_blurred: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    user: Mapped["User"] = relationship(back_populates="packs")
    parent_folder: Mapped[Optional["Folder"]] = relationship(foreign_keys=[parent_folder_id])
    cover_file: Mapped[Optional["File"]] = relationship(foreign_keys=[cover_file_id])
    items: Mapped[List["PackItem"]] = relationship(
        back_populates="pack", cascade="all, delete-orphan", order_by="PackItem.position"
    )

    __table_args__ = (
        Index("idx_pack_user_parent_position", user_id, parent_folder_id, position),
        Index("idx_pack_user_hidden", user_id, hide_member_files, id),
    )


class PackItem(Base):
    """One file and its visual order inside a pack."""
    __tablename__ = "pack_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    pack_id: Mapped[int] = mapped_column(ForeignKey("packs.id", ondelete="CASCADE"), nullable=False)
    file_id: Mapped[int] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    caption: Mapped[Optional[str]] = mapped_column(Text)
    added_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    pack: Mapped["Pack"] = relationship(back_populates="items")
    file: Mapped["File"] = relationship()

    __table_args__ = (
        UniqueConstraint("pack_id", "file_id", name="uq_pack_file"),
        Index("idx_pack_item_position", pack_id, position),
        Index("idx_pack_item_file_pack", file_id, pack_id),
    )


class PublicCollectionShare(Base):
    """Revocable public access to a folder, pack, or playlist."""
    __tablename__ = "public_collection_shares"

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    resource_type: Mapped[str] = mapped_column(String(16), nullable=False)
    resource_id: Mapped[int] = mapped_column(Integer, nullable=False)
    public_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    expires_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    password_hash: Mapped[Optional[str]] = mapped_column(Text)
    allow_download: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    view_limit: Mapped[Optional[int]] = mapped_column(Integer)
    view_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("owner_user_id", "resource_type", "resource_id", name="uq_public_collection_resource"),
        Index("idx_public_collection_resource", resource_type, resource_id),
    )


class LoginCode(Base):
    """Temporary login code for TV/Web auth."""
    __tablename__ = "login_codes"
    
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(6), unique=True, index=True, nullable=False)
    telegram_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class ErrorLog(Base):
    """A short, administrator-visible record for unexpected API failures."""
    __tablename__ = "error_logs"

    id: Mapped[int] = mapped_column(primary_key=True)
    error_id: Mapped[str] = mapped_column(String(16), unique=True, nullable=False, index=True)
    method: Mapped[str] = mapped_column(String(12), nullable=False)
    path: Mapped[str] = mapped_column(String(512), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    traceback: Mapped[Optional[str]] = mapped_column(Text)
    resolved: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False, index=True)


class SecurityEvent(Base):
    """Audit trail for authentication, sharing and sensitive account changes."""
    __tablename__ = "security_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    success: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    suspicious: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    target_type: Mapped[Optional[str]] = mapped_column(String(32))
    target_id: Mapped[Optional[str]] = mapped_column(String(128))
    ip_address: Mapped[Optional[str]] = mapped_column(String(64))
    user_agent: Mapped[Optional[str]] = mapped_column(Text)
    details_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False, index=True)
