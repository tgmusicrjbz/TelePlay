"""Limit Telegram inbox reminders per account."""
from alembic import op
import sqlalchemy as sa

revision = "20261229_0035"
down_revision = "20261228_0034"
branch_labels = None
depends_on = None


def upgrade():
    if "inbox_tip_count" not in {col["name"] for col in sa.inspect(op.get_bind()).get_columns("users")}:
        op.add_column("users", sa.Column("inbox_tip_count", sa.Integer(), nullable=False, server_default="0"))


def downgrade():
    op.drop_column("users", "inbox_tip_count")
