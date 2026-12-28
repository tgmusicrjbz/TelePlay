"""Add revocable personal library API keys."""
from alembic import op
import sqlalchemy as sa

revision = "20261228_0032"
down_revision = "20261227_0031"
branch_labels = None
depends_on = None


def upgrade():
    if sa.inspect(op.get_bind()).has_table("remote_api_keys"):
        return
    op.create_table(
        "remote_api_keys",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("token_hash", sa.String(64), unique=True, nullable=False),
        sa.Column("auth_version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("last_used_at", sa.DateTime()),
    )


def downgrade():
    op.drop_table("remote_api_keys")
