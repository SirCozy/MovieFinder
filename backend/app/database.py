"""Small SQLite persistence layer; uses only the Python standard library."""
import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any

DB_PATH = os.getenv("MOVIEFINDER_DB_PATH", "./data/moviefinder.db")


@contextmanager
def _connect():
    path = Path(DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
    finally:
        connection.close()


def initialize_database() -> None:
    with _connect() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS usage_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_name TEXT NOT NULL,
                anonymous_session_id TEXT,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS idx_usage_events_created
            ON usage_events(created_at)
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS rights_reviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source TEXT NOT NULL,
                identifier TEXT NOT NULL,
                review_status TEXT NOT NULL,
                availability_status TEXT NOT NULL,
                evidence_json TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                UNIQUE(source, identifier)
            )
        """)


def record_usage_event(event_name: str, anonymous_session_id: str | None) -> None:
    with _connect() as db:
        db.execute(
            "INSERT INTO usage_events(event_name, anonymous_session_id) VALUES (?, ?)",
            (event_name, anonymous_session_id),
        )


def usage_summary() -> dict[str, Any]:
    with _connect() as db:
        totals = db.execute(
            "SELECT event_name, COUNT(*) AS count FROM usage_events GROUP BY event_name ORDER BY count DESC"
        ).fetchall()
        daily = db.execute("""
            SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS events
            FROM usage_events GROUP BY day ORDER BY day DESC LIMIT 30
        """).fetchall()
        sessions = db.execute("""
            SELECT COUNT(DISTINCT anonymous_session_id) AS count
            FROM usage_events WHERE anonymous_session_id IS NOT NULL
        """).fetchone()
    return {
        "total_events": sum(row["count"] for row in totals),
        "unique_anonymous_sessions": sessions["count"],
        "events_by_name": [dict(row) for row in totals],
        "daily_events": [dict(row) for row in reversed(daily)],
    }


def save_rights_review(source: str, identifier: str, result: dict, evidence: dict) -> None:
    with _connect() as db:
        db.execute("""
            INSERT INTO rights_reviews(source, identifier, review_status, availability_status, evidence_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(source, identifier) DO UPDATE SET
                review_status=excluded.review_status,
                availability_status=excluded.availability_status,
                evidence_json=excluded.evidence_json,
                created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        """, (
            source, identifier, result["license_review_status"],
            result["availability_status"], json.dumps(evidence, separators=(",", ":")),
        ))


def list_rights_reviews() -> list[dict]:
    with _connect() as db:
        rows = db.execute("""
            SELECT source, identifier, review_status, availability_status, created_at
            FROM rights_reviews ORDER BY created_at DESC
        """).fetchall()
    return [dict(row) for row in rows]
