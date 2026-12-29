"""Regression tests for the versioned database schema."""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


BACKEND_ROOT = Path(__file__).resolve().parents[1]
HEAD_REVISION = "20261229_0035"


def migration_env(database_path: Path) -> dict[str, str]:
    env = os.environ.copy()
    env.update({
        "DATABASE_URL": f"sqlite:///{database_path.as_posix()}",
        "TELEGRAM_API_ID": "12345",
        "TELEGRAM_API_HASH": "test-hash",
        "TELEGRAM_BOT_TOKEN": "000000:test-token",
        "TELEGRAM_STORAGE_CHANNEL_ID": "-1001234567890",
        "JWT_SECRET": "migration-test-secret",
    })
    return env


def run_alembic(database_path: Path, *arguments: str) -> None:
    subprocess.run(
        [sys.executable, "-m", "alembic", *arguments],
        cwd=BACKEND_ROOT,
        env=migration_env(database_path),
        check=True,
        capture_output=True,
        text=True,
    )


class MigrationTests(unittest.TestCase):
    def test_fresh_database_reaches_current_revision(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "fresh.sqlite"
            run_alembic(database, "upgrade", "head")
            connection = sqlite3.connect(database)
            try:
                revision = connection.execute("SELECT version_num FROM alembic_version").fetchone()[0]
                tables = {row[0] for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )}
                indexes = {row[0] for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='index'"
                )}
                blurred_columns = {
                    table: {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
                    for table in ("files", "folders", "packs")
                }
                user_columns = {row[1] for row in connection.execute("PRAGMA table_info(users)")}
                room_columns = {row[1] for row in connection.execute("PRAGMA table_info(watch_rooms)")}
            finally:
                connection.close()
            self.assertEqual(revision, HEAD_REVISION)
            self.assertTrue({"ix_files_lyrics_lookup", "idx_files_name_page", "idx_files_folder_page",
                             "idx_files_library_page", "idx_watch_file"} <= indexes)
            self.assertIn("users", tables)
            self.assertIn("remote_api_keys", tables)
            self.assertIn("bot_chat_messages", tables)
            self.assertIn("pending_review", blurred_columns["files"])
            self.assertIn("files", tables)
            self.assertIn("artist", blurred_columns["files"])
            self.assertIn("file_activity", tables)
            self.assertIn("processing_jobs", tables)
            self.assertIn("watch_rooms", tables)
            self.assertIn("room_members", tables)
            self.assertIn("room_items", tables)
            self.assertIn("room_messages", tables)
            self.assertIn("room_message_reactions", tables)
            for columns in blurred_columns.values():
                self.assertIn("is_blurred", columns)
            self.assertIn("is_embedded", blurred_columns["files"])
            self.assertIn("profile_photo", user_columns)
            self.assertIn("profile_photo_mime", user_columns)
            self.assertIn("profile_photo_updated_at", user_columns)
            self.assertIn("can_create_rooms", user_columns)
            self.assertIn("incoming_file_routing_json", user_columns)
            self.assertIn("queue_visible_to_viewers", room_columns)

    def test_legacy_bot_inbox_excludes_vault_and_temporary_items(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "before-inbox.sqlite"
            with sqlite3.connect(database) as db:
                db.executescript("""
                    CREATE TABLE alembic_version (version_num VARCHAR(32) PRIMARY KEY);
                    INSERT INTO alembic_version VALUES ('20261228_0032');
                    CREATE TABLE bot_user_states (user_id INTEGER PRIMARY KEY, review_uploads BOOLEAN);
                    INSERT INTO bot_user_states VALUES (1,1);
                    CREATE TABLE users (id INTEGER PRIMARY KEY, vault_password_hash TEXT);
                    INSERT INTO users VALUES (1,NULL),(2,'configured');
                    CREATE TABLE files (id INTEGER PRIMARY KEY,user_id INTEGER,is_hidden BOOLEAN,is_embedded BOOLEAN);
                    INSERT INTO files VALUES (1,1,1,0),(2,2,1,0),(3,1,1,0),(4,1,0,0);
                    CREATE TABLE file_activity (file_id INTEGER,user_id INTEGER,kind TEXT,source TEXT);
                    INSERT INTO file_activity VALUES (1,1,'add','telegram'),(2,2,'add','telegram'),(4,1,'add','telegram');
                """)
            db.close()
            run_alembic(database, "upgrade", "head")
            with sqlite3.connect(database) as db:
                self.assertEqual(db.execute("SELECT id FROM files WHERE pending_review").fetchall(), [(1,)])
                self.assertEqual(db.execute("SELECT review_uploads, app_only_review FROM bot_user_states").fetchall(), [(1,0)])
            db.close()

    def test_existing_current_schema_is_adopted_without_data_loss(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "existing.sqlite"
            create_schema = (
                "from sqlalchemy import create_engine; "
                "from app.database import Base; "
                "from app import models; "
                f"engine=create_engine('sqlite:///{database.as_posix()}'); "
                "Base.metadata.create_all(engine); "
                "connection=engine.connect(); "
                "connection.exec_driver_sql('CREATE TABLE legacy_marker (value INTEGER NOT NULL)'); "
                "connection.exec_driver_sql('INSERT INTO legacy_marker VALUES (42)'); "
                "connection.commit(); connection.close()"
            )
            subprocess.run(
                [sys.executable, "-c", create_schema],
                cwd=BACKEND_ROOT,
                env=migration_env(database),
                check=True,
                capture_output=True,
                text=True,
            )
            run_alembic(database, "upgrade", "head")
            connection = sqlite3.connect(database)
            try:
                revision = connection.execute("SELECT version_num FROM alembic_version").fetchone()[0]
                marker = connection.execute("SELECT value FROM legacy_marker").fetchone()[0]
            finally:
                connection.close()
            self.assertEqual(revision, HEAD_REVISION)
            self.assertEqual(marker, 42)


if __name__ == "__main__":
    unittest.main()
