export interface Calendar {
  id: string;
  name: string;
  created_at: string;
}

export type DayMap = Record<string, boolean>;

export class AuthExpiredError extends Error {}

async function apiFetch<T>(
  path: string,
  token: string | null,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });

  if (res.status === 401) {
    throw new AuthExpiredError("Session expired");
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Request failed (${res.status})`);
  }
  return res.json();
}

export const api = {
  getConfig: () => apiFetch<{ google_client_id: string }>("/api/config", null),

  listCalendars: (token: string) => apiFetch<Calendar[]>("/api/calendars", token),

  createCalendar: (token: string, name: string, start_date: string) =>
    apiFetch<Calendar>("/api/calendars", token, {
      method: "POST",
      body: JSON.stringify({ name, start_date }),
    }),

  deleteCalendar: (token: string, id: string) =>
    apiFetch<{ ok: boolean }>(`/api/calendars/${id}`, token, {
      method: "DELETE",
    }),

  getDays: (token: string, calendarId: string) =>
    apiFetch<DayMap>(`/api/calendars/${calendarId}/days`, token),

  setDay: (token: string, calendarId: string, date: string, is_working: boolean) =>
    apiFetch<{ date: string; is_working: boolean }>(
      `/api/calendars/${calendarId}/days/${date}`,
      token,
      {
        method: "PATCH",
        body: JSON.stringify({ is_working }),
      }
    ),

  resumeRota: (token: string, calendarId: string, last_working_date: string) =>
    apiFetch<{ ok: boolean; anchor: string; end_date: string }>(
      `/api/calendars/${calendarId}/resume`,
      token,
      {
        method: "POST",
        body: JSON.stringify({ last_working_date }),
      }
    ),
};
