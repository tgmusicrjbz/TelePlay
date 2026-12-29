"""Track the source of imported lyrics and schedule bounded lookups."""
from alembic import op
import sqlalchemy as sa

revision = "20261227_0031"
down_revision = "20261227_0030"
branch_labels = None
depends_on = None

eligible = sa.text(
    "file_type = 'audio' AND is_hidden IS false AND custom_lyrics IS NULL "
    "AND duration > 0"
)


def upgrade():
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("files")}
    if "lyrics_source_url" not in columns:
        op.add_column("files", sa.Column("lyrics_source_url", sa.Text(), nullable=True))
    if "lyrics_lookup_after" not in columns:
        op.add_column("files", sa.Column("lyrics_lookup_after", sa.DateTime(), nullable=True))
    op.create_index(
        "ix_files_lyrics_lookup", "files", ["lyrics_lookup_after", "id"],
        postgresql_where=eligible, sqlite_where=eligible, if_not_exists=True,
    )


def downgrade():
    op.drop_index("ix_files_lyrics_lookup", table_name="files")
    op.drop_column("files", "lyrics_lookup_after")
    op.drop_column("files", "lyrics_source_url")
