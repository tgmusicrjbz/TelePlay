"""Keep user-entered lyrics separate from captions and embedded metadata."""
from alembic import op
import sqlalchemy as sa

revision = "20261227_0030"
down_revision = "20261227_0029"
branch_labels = None
depends_on = None


def upgrade():
    if "custom_lyrics" not in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("files")}:
        op.add_column("files", sa.Column("custom_lyrics", sa.Text(), nullable=True))


def downgrade():
    op.drop_column("files", "custom_lyrics")
