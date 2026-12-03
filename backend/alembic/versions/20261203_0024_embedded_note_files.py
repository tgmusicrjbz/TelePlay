"""Keep attachments embedded in notes out of the cabinet listing.

Revision ID: 20261203_0024
Revises: 20261203_0023
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect


revision = "20261203_0024"
down_revision = "20261203_0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("files")}
    if "is_embedded" not in columns:
        op.add_column("files", sa.Column("is_embedded", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("files")}
    if "is_embedded" in columns:
        op.drop_column("files", "is_embedded")
