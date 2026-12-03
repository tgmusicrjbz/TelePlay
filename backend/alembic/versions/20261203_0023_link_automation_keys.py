"""Add account-bound keys for link import automation."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

revision = "20261203_0023"
down_revision = "20261128_0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "link_automation_keys" not in inspect(op.get_bind()).get_table_names():
        op.create_table(
            "link_automation_keys",
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("token_hash", sa.String(length=64), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("last_used_at", sa.DateTime(), nullable=True),
        )
    indexes = {index["name"] for index in inspect(op.get_bind()).get_indexes("link_automation_keys")}
    if "ix_link_automation_keys_token_hash" not in indexes:
        op.create_index("ix_link_automation_keys_token_hash", "link_automation_keys", ["token_hash"], unique=True)


def downgrade() -> None:
    if "link_automation_keys" in inspect(op.get_bind()).get_table_names():
        indexes = {index["name"] for index in inspect(op.get_bind()).get_indexes("link_automation_keys")}
        if "ix_link_automation_keys_token_hash" in indexes:
            op.drop_index("ix_link_automation_keys_token_hash", table_name="link_automation_keys")
        op.drop_table("link_automation_keys")
