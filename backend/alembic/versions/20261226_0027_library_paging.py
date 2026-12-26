"""Index the stable library sort and select-in progress lookup."""
from alembic import op
import sqlalchemy as sa

revision = "20261226_0027"
down_revision = "20261212_0026"
branch_labels = None
depends_on = None

order = ["is_hidden", "is_embedded", sa.text("is_pinned DESC"), sa.text("created_at DESC"), "id"]
indexes = [
    ("idx_files_name_page", "files", ["user_id", "is_hidden", "is_embedded", sa.text("is_pinned DESC"), sa.text("lower(file_name)"), "id", "file_type"]),
    ("idx_files_folder_page", "files", ["user_id", "folder_id", *order]),
    ("idx_files_library_page", "files", ["user_id", *order]),
    ("idx_watch_file", "watch_progress", ["file_id"]),
]


def upgrade():
    inspector = sa.inspect(op.get_bind())
    for name, table, columns in indexes:
        # SQLite reflection skips expression indexes.
        if op.get_bind().dialect.name == "sqlite":
            exists = op.get_bind().execute(sa.text(
                "SELECT 1 FROM sqlite_master WHERE type='index' AND name=:name"
            ), {"name": name}).scalar()
        else:
            exists = name in {idx["name"] for idx in inspector.get_indexes(table)}
        if not exists:
            op.create_index(name, table, columns)


def downgrade():
    for name, table, _ in reversed(indexes):
        op.drop_index(name, table_name=table)
