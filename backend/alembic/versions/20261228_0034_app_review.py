"""Allow private uploads to be reviewed exclusively in the app."""
from alembic import op
import sqlalchemy as sa

revision = "20261228_0034"
down_revision = "20261228_0033"
branch_labels = None
depends_on = None


def upgrade():
    if "app_only_review" not in {col["name"] for col in sa.inspect(op.get_bind()).get_columns("bot_user_states")}:
        op.add_column("bot_user_states", sa.Column("app_only_review", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade():
    op.drop_column("bot_user_states", "app_only_review")
