"""Per-account remote API permissions and daily counters."""
from alembic import op
import sqlalchemy as sa

revision = "20270101_0036"
down_revision = "20261229_0035"
branch_labels = None
depends_on = None


def upgrade():
    if sa.inspect(op.get_bind()).has_table("remote_api_grants"):
        return
    op.create_table(
        "remote_api_grants",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("scope", sa.String(32), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("daily_limit", sa.Integer(), nullable=False),
        sa.Column("usage_date", sa.Date()),
        sa.Column("used_today", sa.Integer(), nullable=False),
    )


def downgrade():
    op.drop_table("remote_api_grants")
