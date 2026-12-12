"""Allow users to choose whether Telegram uploads open a review panel.

Revision ID: 20261212_0026
Revises: 20261208_0025
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

revision = "20261212_0026"
down_revision = "20261208_0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("bot_user_states")}
    if "review_uploads" not in columns:
        op.add_column("bot_user_states", sa.Column("review_uploads", sa.Boolean(), nullable=False, server_default=sa.true()))


def downgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("bot_user_states")}
    if "review_uploads" in columns:
        op.drop_column("bot_user_states", "review_uploads")
