"""Separate pending uploads from private files and index recent chat IDs."""
from alembic import op
import sqlalchemy as sa

revision = "20261228_0033"
down_revision = "20261228_0032"
branch_labels = None
depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if "pending_review" not in {col["name"] for col in inspector.get_columns("files")}:
        op.add_column("files", sa.Column("pending_review", sa.Boolean(), nullable=False, server_default=sa.false()))
        # Without a vault password the app cannot hide a saved file. Require
        # Telegram's addition record too, excluding temporary speech sources.
        op.execute(sa.text("""
            UPDATE files SET pending_review = TRUE
            WHERE is_hidden = TRUE AND is_embedded = FALSE
              AND user_id IN (SELECT id FROM users WHERE vault_password_hash IS NULL)
              AND EXISTS (
                SELECT 1 FROM file_activity a WHERE a.file_id = files.id
                 AND a.user_id = files.user_id AND a.kind = 'add' AND a.source = 'telegram'
              )
        """))
    if not inspector.has_table("bot_chat_messages"):
        op.create_table(
            "bot_chat_messages",
            sa.Column("bot_id", sa.BigInteger(), primary_key=True),
            sa.Column("chat_id", sa.BigInteger(), primary_key=True),
            sa.Column("message_id", sa.BigInteger(), primary_key=True),
            sa.Column("created_at", sa.DateTime(), nullable=False, index=True),
        )


def downgrade():
    op.drop_table("bot_chat_messages")
    op.drop_column("files", "pending_review")
