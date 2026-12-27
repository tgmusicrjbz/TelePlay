"""Keep file transfer history independently of processing job lifetimes."""
from alembic import op
import sqlalchemy as sa

revision = "20261227_0028"
down_revision = "20261226_0027"
branch_labels = None
depends_on = None


def upgrade():
    # The initial migration creates the current metadata on a fresh install.
    if sa.inspect(op.get_bind()).has_table("file_activity"):
        return
    op.create_table(
        "file_activity",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("file_id", sa.Integer(), sa.ForeignKey("files.id", ondelete="SET NULL")),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("source", sa.String(64), nullable=False),
        sa.Column("file_type", sa.String(50), nullable=False),
        sa.Column("file_size", sa.BigInteger(), nullable=False),
        sa.Column("storage_channel_id", sa.BigInteger()),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.execute("""
        INSERT INTO file_activity
          (user_id, file_id, kind, source, file_type, file_size, storage_channel_id, created_at)
        SELECT user_id, id, 'add', 'unknown', file_type, file_size, storage_channel_id, created_at
        FROM files
    """)
    op.create_index("ix_file_activity_file_id", "file_activity", ["file_id"])
    op.create_index("idx_activity_user_date", "file_activity", ["user_id", "created_at", "id"])
    op.create_index("idx_activity_date", "file_activity", ["created_at"])


def downgrade():
    op.drop_table("file_activity")
