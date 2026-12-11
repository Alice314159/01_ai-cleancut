"""Small, idempotent SQLite upgrades for databases created by older releases."""

from sqlalchemy import Engine, inspect, text


def _columns(engine: Engine, table: str) -> set[str]:
    return {column["name"] for column in inspect(engine).get_columns(table)}


def _add_column(engine: Engine, table: str, column: str, definition: str) -> None:
    if column not in _columns(engine, table):
        with engine.begin() as connection:
            connection.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}"))


def _add_created_at(engine: Engine, table: str) -> None:
    if "created_at_ns" not in _columns(engine, table):
        with engine.begin() as connection:
            connection.execute(
                text(f"ALTER TABLE {table} ADD COLUMN created_at_ns BIGINT NOT NULL DEFAULT 0")
            )
            connection.execute(text(f"UPDATE {table} SET created_at_ns = rowid"))


def migrate_legacy_schema(engine: Engine) -> None:
    """Bring pre-migration SQLite tables up to the current ORM schema."""
    _add_created_at(engine, "enhancement_jobs")
    _add_column(engine, "transcript_tokens", "end_ms", "INTEGER")
    _add_column(engine, "transcript_tokens", "job_id", "VARCHAR")
    _add_column(engine, "render_outputs", "transcript_snapshot", "JSON")
    _add_column(engine, "edit_decisions", "revision", "INTEGER NOT NULL DEFAULT 0")
    _add_column(engine, "edit_decisions", "replacement_version_id", "VARCHAR")
    _add_column(engine, "edit_decisions", "replacement_duration_ms", "INTEGER")
    _add_created_at(engine, "recording_sessions")
    _add_column(engine, "render_outputs", "timeline", "JSON")
    _add_column(engine, "recording_sessions", "original_media", "JSON")
    _add_column(engine, "recording_sessions", "last_edited_at_ns", "BIGINT")

    _add_column(engine, "transcription_jobs", "preview", "JSON")

    for column in ("started_at_ns", "finished_at_ns"):
        _add_column(engine, "voice_generation_jobs", column, "BIGINT")
    for column in ("reference_check", "verification"):
        _add_column(engine, "voice_generation_jobs", column, "JSON")
