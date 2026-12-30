import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Moon,
  Pencil,
  RotateCcw,
  Sun,
  Trash2,
} from "lucide-react";
import { api, AuthExpiredError, Calendar, DayMap } from "./api";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (resp: { credential: string }) => void;
          }) => void;
          renderButton: (el: HTMLElement, options: Record<string, unknown>) => void;
        };
      };
    };
  }
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function toYMD(year: number, month: number, day: number): string {
  const m = String(month + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

function todayYMD(): string {
  const now = new Date();
  return toYMD(now.getFullYear(), now.getMonth(), now.getDate());
}

export default function App() {
  // Theme
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem("theme");
    if (saved) return saved === "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("theme", dark ? "dark" : "light");
  }, [dark]);

  // Auth
  const [clientId, setClientId] = useState<string>("");
  const [token, setToken] = useState<string | null>(() => localStorage.getItem("google_id_token"));
  const googleBtnRef = useRef<HTMLDivElement>(null);

  // Data
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [days, setDays] = useState<DayMap>({});
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // View month
  const now = new Date();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth());

  // Edit mode
  const [editMode, setEditMode] = useState(false);
  const [editTool, setEditTool] = useState<"toggle" | "resume">("toggle");
  const [anchorDate, setAnchorDate] = useState<string | null>(null);

  // New calendar modal
  const [showNewModal, setShowNewModal] = useState(false);
  const [newName, setNewName] = useState("My 4-on 4-off");
  const [newStartDate, setNewStartDate] = useState(todayYMD());

  const handleAuthError = (err: unknown) => {
    if (err instanceof AuthExpiredError) {
      localStorage.removeItem("google_id_token");
      setToken(null);
      setStatusMsg("Session expired — please sign in again.");
    } else {
      setStatusMsg(err instanceof Error ? err.message : "Something went wrong");
    }
  };

  // Load Google Client ID
  useEffect(() => {
    api.getConfig().then((cfg) => setClientId(cfg.google_client_id)).catch(() => {});
  }, []);

  // Render Google Sign-In button when signed out
  useEffect(() => {
    if (token || !clientId || !googleBtnRef.current) return;

    const initGoogle = () => {
      if (!window.google || !googleBtnRef.current) return false;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (resp) => {
          localStorage.setItem("google_id_token", resp.credential);
          setToken(resp.credential);
          setStatusMsg(null);
        },
      });
      googleBtnRef.current.innerHTML = "";
      window.google.accounts.id.renderButton(googleBtnRef.current, {
        theme: dark ? "filled_black" : "outline",
        size: "large",
        shape: "pill",
        width: 280,
      });
      return true;
    };

    if (!initGoogle()) {
      const timer = setInterval(() => {
        if (initGoogle()) clearInterval(timer);
      }, 250);
      return () => clearInterval(timer);
    }
  }, [token, clientId, dark]);

  // Load calendars on sign-in
  useEffect(() => {
    if (!token) return;
    setLoading(true);
    api
      .listCalendars(token)
      .then((list) => {
        setCalendars(list);
        if (list.length > 0) {
          setActiveId((prev) => (prev && list.some((c) => c.id === prev) ? prev : list[0].id));
        } else {
          setActiveId(null);
          setDays({});
          setShowNewModal(true);
        }
      })
      .catch(handleAuthError)
      .finally(() => setLoading(false));
  }, [token]);

  // Load days when active calendar changes
  useEffect(() => {
    if (!token || !activeId) return;
    setLoading(true);
    api
      .getDays(token, activeId)
      .then(setDays)
      .catch(handleAuthError)
      .finally(() => setLoading(false));
  }, [token, activeId]);

  const signOut = () => {
    localStorage.removeItem("google_id_token");
    setToken(null);
    setCalendars([]);
    setActiveId(null);
    setDays({});
    setEditMode(false);
  };

  const handleCreateCalendar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setLoading(true);
    try {
      const created = await api.createCalendar(token, newName, newStartDate);
      setCalendars((prev) => [created, ...prev]);
      setActiveId(created.id);
      const [y, m] = newStartDate.split("-").map(Number);
      setViewYear(y);
      setViewMonth(m - 1);
      setShowNewModal(false);
      setStatusMsg(null);
    } catch (err) {
      handleAuthError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteCalendar = async () => {
    if (!token || !activeId) return;
    if (!confirm("Delete this calendar permanently?")) return;
    setLoading(true);
    try {
      await api.deleteCalendar(token, activeId);
      const remaining = calendars.filter((c) => c.id !== activeId);
      setCalendars(remaining);
      setActiveId(remaining[0]?.id ?? null);
      if (remaining.length === 0) setDays({});
    } catch (err) {
      handleAuthError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleDayTap = async (ymd: string) => {
    if (!editMode || !token || !activeId) return;

    if (editTool === "resume") {
      setAnchorDate(ymd);
      return;
    }

    // Optimistic toggle
    const nextVal = !days[ymd];
    setDays((prev) => ({ ...prev, [ymd]: nextVal }));
    try {
      await api.setDay(token, activeId, ymd, nextVal);
    } catch (err) {
      // Revert on failure
      setDays((prev) => ({ ...prev, [ymd]: !nextVal }));
      handleAuthError(err);
    }
  };

  const handleResumeRota = async () => {
    if (!token || !activeId || !anchorDate) return;
    setLoading(true);
    try {
      await api.resumeRota(token, activeId, anchorDate);
      const updated = await api.getDays(token, activeId);
      setDays(updated);
      setAnchorDate(null);
      setEditTool("toggle");
      setStatusMsg("Rota recalculated for the next 9 months.");
    } catch (err) {
      handleAuthError(err);
    } finally {
      setLoading(false);
    }
  };

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const goToday = () => {
    const t = new Date();
    setViewYear(t.getFullYear());
    setViewMonth(t.getMonth());
  };

  // Build Monday-first calendar cells
  const cells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // Mon=0 ... Sun=6
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

    const result: Array<{ ymd: string; day: number } | null> = [];
    for (let i = 0; i < startOffset; i++) result.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      result.push({ ymd: toYMD(viewYear, viewMonth, d), day: d });
    }
    return result;
  }, [viewYear, viewMonth]);

  const today = todayYMD();

  // --- Sign-In Screen ---
  if (!token) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center px-6 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <button
          onClick={() => setDark((d) => !d)}
          className="fixed top-[calc(env(safe-area-inset-top)+1rem)] right-4 p-2.5 rounded-full bg-slate-200/80 dark:bg-slate-800/80"
          aria-label="Toggle theme"
        >
          {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
        </button>

        <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 shadow-xl text-center">
          <div className="mx-auto mb-4 grid grid-cols-2 gap-1.5 w-12 h-12 p-2 rounded-2xl bg-blue-600/10 dark:bg-blue-500/15">
            <div className="rounded bg-blue-600 dark:bg-blue-500" />
            <div className="rounded bg-blue-600 dark:bg-blue-500" />
            <div className="rounded bg-slate-300 dark:bg-slate-700" />
            <div className="rounded bg-slate-300 dark:bg-slate-700" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">Rota 4x4</h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Track your 4-on / 4-off schedule and easily reset after holiday changes.
          </p>
          {statusMsg && (
            <p className="mt-4 text-xs text-amber-600 dark:text-amber-400">{statusMsg}</p>
          )}
          <div className="mt-6 flex justify-center min-h-[44px]" ref={googleBtnRef} />
        </div>
      </div>
    );
  }

  // --- Main Calendar Screen ---
  return (
    <div className="min-h-dvh flex flex-col max-w-md mx-auto pt-[env(safe-area-inset-top)] pb-[calc(env(safe-area-inset-bottom)+6.5rem)]">
      {/* Top Bar */}
      <header className="px-4 pt-3 pb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {calendars.length > 0 ? (
            <select
              value={activeId ?? ""}
              onChange={(e) => {
                setActiveId(e.target.value);
                setAnchorDate(null);
              }}
              className="truncate max-w-[200px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-sm font-semibold text-slate-500">No Calendar</span>
          )}

          <button
            onClick={() => setShowNewModal(true)}
            className="p-2 rounded-xl bg-blue-600 text-white active:scale-95 transition"
            aria-label="New calendar"
          >
            <CalendarPlus className="w-4 h-4" />
          </button>

          {activeId && (
            <button
              onClick={handleDeleteCalendar}
              className="p-2 rounded-xl text-slate-500 hover:text-red-500 dark:text-slate-400 active:scale-95 transition"
              aria-label="Delete calendar"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setDark((d) => !d)}
            className="p-2 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 active:scale-95 transition"
            aria-label="Toggle theme"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            onClick={signOut}
            className="p-2 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 active:scale-95 transition"
            aria-label="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Month Header */}
      <div className="px-4 py-3 flex items-center justify-between">
        <button
          onClick={prevMonth}
          className="p-2.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 active:scale-95 transition"
          aria-label="Previous month"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <button onClick={goToday} className="text-center active:opacity-70">
          <h2 className="text-lg font-bold tracking-tight">
            {MONTHS[viewMonth]} {viewYear}
          </h2>
          <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
            Tap for Today
          </span>
        </button>

        <button
          onClick={nextMonth}
          className="p-2.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 active:scale-95 transition"
          aria-label="Next month"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>

      {/* Edit Mode Banner */}
      {editMode && (
        <div className="mx-4 mb-3 px-3.5 py-2.5 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200">
          {editTool === "toggle" ? (
            <span>
              <strong>Toggle Mode:</strong> Tap any day to switch between Working (blue) and Off.
            </span>
          ) : (
            <span>
              <strong>Resume Rota:</strong> Tap the <strong>last working day</strong> of the
              irregular stretch, then press <strong>Apply</strong> below.
            </span>
          )}
        </div>
      )}

      {statusMsg && (
        <div className="mx-4 mb-3 px-3.5 py-2 rounded-xl bg-blue-500/10 text-blue-700 dark:text-blue-300 text-xs flex justify-between items-center">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg(null)} className="ml-2 font-bold">
            ×
          </button>
        </div>
      )}

      {/* Calendar Grid */}
      <main className="px-4 flex-1">
        <div className="grid grid-cols-7 gap-1.5 mb-2">
          {WEEKDAYS.map((w) => (
            <div
              key={w}
              className="text-center text-xs font-semibold text-slate-400 dark:text-slate-500 py-1"
            >
              {w}
            </div>
          ))}
        </div>

        <div className={`grid grid-cols-7 gap-1.5 transition-opacity ${loading ? "opacity-60" : ""}`}>
          {cells.map((cell, idx) => {
            if (!cell) return <div key={`empty-${idx}`} className="aspect-square" />;

            const isWorking = Boolean(days[cell.ymd]);
            const isToday = cell.ymd === today;
            const isAnchor = editMode && editTool === "resume" && anchorDate === cell.ymd;

            return (
              <button
                key={cell.ymd}
                type="button"
                disabled={!editMode}
                onClick={() => handleDayTap(cell.ymd)}
                className={[
                  "aspect-square rounded-2xl flex flex-col items-center justify-center text-base font-semibold transition select-none",
                  isWorking
                    ? "bg-blue-600 text-white dark:bg-blue-500 shadow-sm shadow-blue-600/20"
                    : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-800",
                  isToday ? "ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-slate-950" : "",
                  isAnchor ? "!ring-2 !ring-amber-400 !ring-offset-2 dark:!ring-offset-slate-950 scale-105" : "",
                  editMode ? "active:scale-90 cursor-pointer" : "cursor-default",
                ].join(" ")}
              >
                <span>{cell.day}</span>
              </button>
            );
          })}
        </div>

        {/* Legend */}
        <div className="mt-5 flex items-center justify-center gap-6 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <span className="w-3.5 h-3.5 rounded bg-blue-600 dark:bg-blue-500 inline-block" />
            <span>Working</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="w-3.5 h-3.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 inline-block" />
            <span>Day Off</span>
          </div>
        </div>
      </main>

      {/* Thumb-friendly Sticky Bottom Bar */}
      <div className="fixed bottom-0 inset-x-0 bg-white/90 dark:bg-slate-900/90 backdrop-blur-lg border-t border-slate-200 dark:border-slate-800 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
        <div className="max-w-md mx-auto flex flex-col gap-2.5">
          {editMode && (
            <div className="flex gap-2">
              <button
                onClick={() => {
                  setEditTool("toggle");
                  setAnchorDate(null);
                }}
                className={`flex-1 py-2 rounded-xl text-xs font-semibold transition ${
                  editTool === "toggle"
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                }`}
              >
                Toggle Days
              </button>
              <button
                onClick={() => setEditTool("resume")}
                className={`flex-1 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                  editTool === "resume"
                    ? "bg-amber-500 text-slate-950"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Resume 4-Off / 4-On
              </button>
            </div>
          )}

          {editMode && editTool === "resume" && anchorDate ? (
            <button
              onClick={handleResumeRota}
              disabled={loading}
              className="w-full py-3.5 rounded-2xl bg-amber-500 text-slate-950 font-bold text-sm active:scale-[0.98] transition"
            >
              Apply 4-Off / 4-On after {anchorDate} (9 mo)
            </button>
          ) : (
            <button
              onClick={() => {
                setEditMode((m) => !m);
                setEditTool("toggle");
                setAnchorDate(null);
              }}
              disabled={!activeId}
              className={`w-full py-3.5 rounded-2xl font-semibold text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition ${
                editMode
                  ? "bg-emerald-600 text-white"
                  : "bg-blue-600 text-white dark:bg-blue-500"
              }`}
            >
              {editMode ? (
                <>
                  <Check className="w-4 h-4" />
                  Done Editing
                </>
              ) : (
                <>
                  <Pencil className="w-4 h-4" />
                  Edit Calendar
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* New Calendar Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-4">
          <form
            onSubmit={handleCreateCalendar}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-lg font-bold">Start New Calendar</h3>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Calendar Name
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                First Working Day (Day 1 of 4)
              </label>
              <input
                type="date"
                required
                value={newStartDate}
                onChange={(e) => setNewStartDate(e.target.value)}
                className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="flex gap-2 pt-2">
              {calendars.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="flex-1 py-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-sm font-semibold"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={loading}
                className="flex-1 py-3 rounded-xl bg-blue-600 text-white text-sm font-semibold"
              >
                Create (9 Months)
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
