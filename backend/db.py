import os
import psycopg
from psycopg.rows import dict_row

DATABASE_URL = os.environ["DATABASE_URL"]


def get_conn():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row)


def init_db():
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS calendars (
                    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );

                CREATE INDEX IF NOT EXISTS idx_calendars_user_id
                    ON calendars(user_id);

                CREATE TABLE IF NOT EXISTS calendar_days (
                    calendar_id UUID REFERENCES calendars(id) ON DELETE CASCADE,
                    day_date DATE NOT NULL,
                    is_working BOOLEAN NOT NULL,
                    PRIMARY KEY (calendar_id, day_date)
                );
                """
            )
        conn.commit()
