import os
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path
from typing import Dict
from uuid import UUID

from dateutil.relativedelta import relativedelta
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from pydantic import BaseModel

from db import get_conn, init_db

GOOGLE_CLIENT_ID = os.environ["GOOGLE_CLIENT_ID"]
ALLOWED_EMAILS = {
    email.strip().lower()
    for email in os.environ.get("ALLOWED_EMAILS", "").split(",")
    if email.strip()
}


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(lifespan=lifespan)


# --- Auth ---

def get_current_user(authorization: str = Header(None)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    token = authorization.split(" ", 1)[1]
    try:
        idinfo = id_token.verify_oauth2_token(
            token, google_requests.Request(), GOOGLE_CLIENT_ID
        )
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired Google token")

    email = (idinfo.get("email") or "").lower()
    email_verified = idinfo.get("email_verified", False)

    if not email_verified or email not in ALLOWED_EMAILS:
        raise HTTPException(status_code=403, detail="Access denied: email not authorized")

    return email


def verify_calendar_exists(cur, calendar_id: UUID):
    cur.execute(
        "SELECT id FROM calendars WHERE id = %s",
        (str(calendar_id),),
    )
    if not cur.fetchone():
        raise HTTPException(status_code=404, detail="Calendar not found")


# --- Schemas ---

class CreateCalendarRequest(BaseModel):
    name: str
    start_date: date  # First working day


class ToggleDayRequest(BaseModel):
    is_working: bool


class ResumeRotaRequest(BaseModel):
    last_working_date: date


# --- Public Config ---

@app.get("/api/config")
def get_config():
    return {"google_client_id": GOOGLE_CLIENT_ID}


# --- Calendar Endpoints (Shared across allowed emails) ---

@app.get("/api/calendars")
def list_calendars(_user_email: str = Depends(get_current_user)):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, name, created_at
                FROM calendars
                ORDER BY created_at DESC
                """
            )
            return cur.fetchall()


@app.post("/api/calendars")
def create_calendar(
    payload: CreateCalendarRequest, user_email: str = Depends(get_current_user)
):
    end_date = payload.start_date + relativedelta(months=9)
    rows = []
    current = payload.start_date
    offset = 0
    while current <= end_date:
        is_working = (offset % 8) < 4  # 4 on, 4 off
        rows.append((current, is_working))
        current += timedelta(days=1)
        offset += 1

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO calendars (user_id, name)
                VALUES (%s, %s)
                RETURNING id, name, created_at
                """,
                (user_email, payload.name.strip() or "My Rota"),
            )
            cal = cur.fetchone()
            cal_id = str(cal["id"])

            cur.executemany(
                """
                INSERT INTO calendar_days (calendar_id, day_date, is_working)
                VALUES (%s, %s, %s)
                """,
                [(cal_id, d, w) for d, w in rows],
            )
        conn.commit()
    return cal


@app.delete("/api/calendars/{calendar_id}")
def delete_calendar(calendar_id: UUID, _user_email: str = Depends(get_current_user)):
    with get_conn() as conn:
        with conn.cursor() as cur:
            verify_calendar_exists(cur, calendar_id)
            cur.execute("DELETE FROM calendars WHERE id = %s", (str(calendar_id),))
        conn.commit()
    return {"ok": True}


@app.get("/api/calendars/{calendar_id}/days")
def get_calendar_days(
    calendar_id: UUID, _user_email: str = Depends(get_current_user)
) -> Dict[str, bool]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            verify_calendar_exists(cur, calendar_id)
            cur.execute(
                """
                SELECT day_date, is_working
                FROM calendar_days
                WHERE calendar_id = %s
                ORDER BY day_date ASC
                """,
                (str(calendar_id),),
            )
            return {row["day_date"].isoformat(): row["is_working"] for row in cur.fetchall()}


@app.patch("/api/calendars/{calendar_id}/days/{day_date}")
def set_day(
    calendar_id: UUID,
    day_date: date,
    payload: ToggleDayRequest,
    _user_email: str = Depends(get_current_user),
):
    with get_conn() as conn:
        with conn.cursor() as cur:
            verify_calendar_exists(cur, calendar_id)
            cur.execute(
                """
                INSERT INTO calendar_days (calendar_id, day_date, is_working)
                VALUES (%s, %s, %s)
                ON CONFLICT (calendar_id, day_date)
                DO UPDATE SET is_working = EXCLUDED.is_working
                """,
                (str(calendar_id), day_date, payload.is_working),
            )
        conn.commit()
    return {"date": day_date.isoformat(), "is_working": payload.is_working}


@app.post("/api/calendars/{calendar_id}/resume")
def resume_rota(
    calendar_id: UUID,
    payload: ResumeRotaRequest,
    _user_email: str = Depends(get_current_user),
):
    anchor = payload.last_working_date
    end_date = anchor + relativedelta(months=9)

    rows = [(str(calendar_id), anchor, True)]

    current = anchor + timedelta(days=1)
    offset = 0
    while current <= end_date:
        is_working = (offset % 8) >= 4
        rows.append((str(calendar_id), current, is_working))
        current += timedelta(days=1)
        offset += 1

    with get_conn() as conn:
        with conn.cursor() as cur:
            verify_calendar_exists(cur, calendar_id)
            cur.execute(
                """
                DELETE FROM calendar_days
                WHERE calendar_id = %s AND day_date > %s
                """,
                (str(calendar_id), end_date),
            )
            cur.executemany(
                """
                INSERT INTO calendar_days (calendar_id, day_date, is_working)
                VALUES (%s, %s, %s)
                ON CONFLICT (calendar_id, day_date)
                DO UPDATE SET is_working = EXCLUDED.is_working
                """,
                rows,
            )
        conn.commit()

    return {"ok": True, "anchor": anchor.isoformat(), "end_date": end_date.isoformat()}


# --- Serve Built Frontend (Vite dist) ---

DIST_DIR = Path(__file__).resolve().parent.parent / "frontend" / "dist"

if DIST_DIR.exists():
    app.mount("/assets", StaticFiles(directory=DIST_DIR / "assets"), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        file_path = DIST_DIR / full_path
        if file_path.is_file():
            return FileResponse(file_path)
        return FileResponse(DIST_DIR / "index.html")
