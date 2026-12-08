"""Persist playlist collage choices independently of track order.

Revision ID: 20261208_0025
Revises: 20261203_0024
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect


revision = "20261208_0025"
down_revision = "20261203_0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("playlists")}
    if "cover_media_ids" not in columns:
        op.add_column("playlists", sa.Column("cover_media_ids", sa.JSON(), nullable=True))
    if "cover_is_manual" not in columns:
        op.add_column("playlists", sa.Column("cover_is_manual", sa.Boolean(), nullable=False, server_default=sa.false()))

    bind = op.get_bind()
    playlists = sa.table("playlists", sa.column("id", sa.Integer()), sa.column("cover_media_ids", sa.JSON()))
    rows = bind.execute(sa.text("""
        SELECT playlist_items.playlist_id, playlist_items.file_id
        FROM playlist_items JOIN files ON files.id = playlist_items.file_id
        WHERE files.thumbnail_file_id IS NOT NULL AND files.is_hidden = false
        ORDER BY playlist_items.playlist_id, playlist_items.position, playlist_items.id
    """)).fetchall()
    covers: dict[int, list[int]] = {}
    for playlist_id, file_id in rows:
        selected = covers.setdefault(playlist_id, [])
        if file_id not in selected and len(selected) < 4:
            selected.append(file_id)
    for playlist_id, file_ids in covers.items():
        bind.execute(sa.update(playlists).where(playlists.c.id == playlist_id).values(cover_media_ids=file_ids))


def downgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("playlists")}
    if "cover_is_manual" in columns:
        op.drop_column("playlists", "cover_is_manual")
    if "cover_media_ids" in columns:
        op.drop_column("playlists", "cover_media_ids")
