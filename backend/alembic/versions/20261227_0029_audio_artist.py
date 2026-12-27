"""Keep the audio performer available in library and player responses."""
from alembic import op
import sqlalchemy as sa

revision = "20261227_0029"
down_revision = "20261227_0028"
branch_labels = None
depends_on = None


def upgrade():
    if "artist" not in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("files")}:
        op.add_column("files", sa.Column("artist", sa.String(512), nullable=True))


def downgrade():
    op.drop_column("files", "artist")
