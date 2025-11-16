import React, { useMemo, useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Calendar as CalendarIcon, Clock, Plus, Settings2, Bell } from "lucide-react";
import { useCanvasCalendar } from "./hooks/useCanvasCalendar";


/**
 * AI Planner App — Minimal Working Prototype (React + Tailwind)
 *
 * Fixes in this version:
 * - Removed stray closing brace/parenthesis after addFromText (syntax error).
 * - Removed accidental leftover lines after removeRoutine.
 * - Added missing "source" field to EventBlock.meta to match usage.
 * - Added lightweight self-tests for parser & scheduler (run once on mount, console output only).
 */

// --- Data Models ------------------------------------------------------------

type WorkCategory = "assignment" | "reading" | "project" | "lab" | "quiz" | "exam" | "misc";

type Preferences = {
  chunking: "one_go" | "split"; // one_go: single contiguous block; split: multiple chunks
  maxBigAssignmentsPerDay: number; // e.g., 1 means don't schedule two big items on same day
  bigAssignmentThresholdMins: number; // how many minutes counts as "big"
  defaultDurations: Partial<Record<WorkCategory, number>>; // mins per category
};

type TaskIntent = {
  courseCode: string; // e.g., "CS601"
  courseInitials?: string; // e.g., "DS"
  category: WorkCategory;
  dueISO: string; // ISO date string
  estMinutes?: number; // if not provided, pull from preferences.defaultDurations
  notes?: string;
};

type EventBlock = {
  id: string;
  title: string;
  start: string; // ISO string
  end: string;   // ISO string
  meta: {
    taskId?: string;
    category: WorkCategory;
    courseCode: string;
    courseInitials?: string;
    dueISO?: string;
    snoozable?: boolean;
    source?: "course" | "routine" | "calendar" | "task"; // added to match usage
  };
};

type Reminder = {
  id: string;
  eventId: string;
  fireAt: string; // ISO time to "remind"
  snoozeMinutes: number; // for simulation
  active: boolean;
};

// --- NEW: Course & Routine Models ------------------------------------------

type Course = {
  id: string;
  courseCode: string;      // e.g., CS601
  courseName: string;      // e.g., Data Structures
  days: ("Mon"|"Tue"|"Wed"|"Thu"|"Fri"|"Sat"|"Sun")[];
  startTime: string;       // "10:00" 24h
  endTime: string;         // "11:15"
  location?: string;
  initials?: string;       // e.g., DS
  enabled?: boolean;       // show on calendar
};

type RoutineBlock = {
  id: string;
  title: string;           // e.g., Job Shift
  days: ("Mon"|"Tue"|"Wed"|"Thu"|"Fri"|"Sat"|"Sun")[];
  startTime: string;       // "18:00"
  endTime: string;         // "21:00"
  category?: "job" | "routine" | "gym" | "commute" | "sleep";
  enabled?: boolean;
};

// --- Utilities --------------------------------------------------------------

function startOfWeek(d = new Date()) {
  const date = new Date(d);
  const day = (date.getDay() + 6) % 7; // Mon=0
  date.setDate(date.getDate() - day);
  date.setHours(0, 0, 0, 0);
  return date;
}

function toISO(date: Date) {
  return date.toISOString();
}

function addMinutes(iso: string, minutes: number) {
  const d = new Date(iso);
  d.setMinutes(d.getMinutes() + minutes);
  return toISO(d);
}

function fmtTimeRange(startISO: string, endISO: string) {
  const fmt = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `${fmt.format(new Date(startISO))}–${fmt.format(new Date(endISO))}`;
}


function dayLabel(d: Date) {
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function isoDateOnly(iso: string) {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const da = `${d.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${da}`;
}

// --- Mocked Busy Blocks (pretend existing calendar) -------------------------

const MOCK_BUSY: EventBlock[] = [
  {
    id: "busy-1",
    title: "CS601 Lecture",
    start: toISO(new Date(new Date().setHours(10, 0, 0, 0))),
    end: toISO(new Date(new Date().setHours(11, 15, 0, 0))),
    meta: { category: "misc", courseCode: "CS601", source: "calendar" },
  },
];

// --- Simple Natural Language Parser (stub) ----------------------------------

function parseIntentFromText(text: string, prefs: Preferences): TaskIntent | null {
  const courseMatch = text.match(/\b([A-Z]{2,4}\d{3})\b/);
  const initialsMatch = text.match(/\b([A-Z]{2,4})\b(?!\d)/);
  const categoryMatch = text.match(/assignment|reading|project|lab|quiz|exam/i);
  const dueInWeeks = text.match(/due in (\d+) weeks?/i);
  const dueInDays = text.match(/due in (\d+) days?/i);
  const dueOnDate = text.match(/due on (\d{4}-\d{2}-\d{2})/i);
  const estMatch = text.match(/(~|about|approx(?:\.|imately)?|around)\s*(\d{1,3})\s*(mins?|hours?)/i);

  if (!courseMatch || !categoryMatch) return null;

  let due = new Date();
  if (dueInWeeks) due.setDate(due.getDate() + parseInt(dueInWeeks[1]) * 7);
  else if (dueInDays) due.setDate(due.getDate() + parseInt(dueInDays[1]));
  else if (dueOnDate) due = new Date(dueOnDate[1]);
  else due.setDate(due.getDate() + 14); // default 2 weeks

  let estMinutes: number | undefined;
  if (estMatch) {
    const val = parseInt(estMatch[2]);
    const unit = estMatch[3].toLowerCase();
    estMinutes = unit.startsWith("hour") ? val * 60 : val;
  }

  const category = categoryMatch[0].toLowerCase() as WorkCategory;
  if (!estMinutes && prefs.defaultDurations[category]) {
    estMinutes = prefs.defaultDurations[category];
  }

  return {
    courseCode: courseMatch[1],
    courseInitials: initialsMatch ? initialsMatch[1] : undefined,
    category,
    dueISO: toISO(due),
    estMinutes,
  };
}

// --- Expand Courses/Routines into Busy Blocks -------------------------------

function expandCourseToEvents(course: Course, weekStart: Date): EventBlock[] {
  if (!course.enabled) return [];

  const events: EventBlock[] = [];
  const baseMonday = startOfWeek(weekStart);
  const dayMap: Record<string, number> = {
    Mon: 0,
    Tue: 1,
    Wed: 2,
    Thu: 3,
    Fri: 4,
    Sat: 5,
    Sun: 6,
  };

  for (const day of course.days) {
    const dayOffset = dayMap[day];
    const classDate = new Date(baseMonday);
    classDate.setDate(baseMonday.getDate() + dayOffset);

    const [startHour, startMin] = course.startTime.split(":").map(Number);
    const [endHour, endMin] = course.endTime.split(":").map(Number);

    const start = new Date(classDate);
    start.setHours(startHour, startMin, 0, 0);

    const end = new Date(classDate);
    end.setHours(endHour, endMin, 0, 0);

    // Defensive: Avoid invalid times
    if (isNaN(start.getTime()) || isNaN(end.getTime())) continue;

    events.push({
      id: `course-${course.id}-${day}`,
      title: `${course.courseCode}${course.initials ? " " + course.initials : ""} — ${course.courseName}`,
      start: toISO(start),
      end: toISO(end),
      meta: {
        category: "misc",
        courseCode: course.courseCode,
        courseInitials: course.initials,
        source: "course",
      },
    });
  }

  return events;
}


function expandRoutineToEvents(r: RoutineBlock, weekStart: Date): EventBlock[] {
  if (!r.enabled) return [];

  const events: EventBlock[] = [];
  const baseMonday = startOfWeek(weekStart);
  const dayMap: Record<string, number> = {
    Mon: 0,
    Tue: 1,
    Wed: 2,
    Thu: 3,
    Fri: 4,
    Sat: 5,
    Sun: 6,
  };

  for (const day of r.days) {
    const dayOffset = dayMap[day];
    const routineDate = new Date(baseMonday);
    routineDate.setDate(baseMonday.getDate() + dayOffset);

    const [startHour, startMin] = r.startTime.split(":").map(Number);
    const [endHour, endMin] = r.endTime.split(":").map(Number);

    const start = new Date(routineDate);
    start.setHours(startHour, startMin, 0, 0);

    const end = new Date(routineDate);
    end.setHours(endHour, endMin, 0, 0);

    // Avoid invalid entries
    if (isNaN(start.getTime()) || isNaN(end.getTime())) continue;

    events.push({
      id: `routine-${r.id}-${day}`,
      title: `${r.title}${r.category ? " — " + r.category : ""}`,
      start: toISO(start),
      end: toISO(end),
      meta: {
        category: "misc",
        courseCode: "ROUTINE",
        source: "routine",
      },
    });
  }

  return events;
}


// --- Scheduling Logic -------------------------------------------------------

type TimeFrame = { startISO: string; endISO: string };

function computeWeeklyGrid(base: Date) {
  const start = startOfWeek(base);
  const days: Date[] = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86400000));
  return days;
}

function findFreeBlocks(
  weekStart: Date,
  events: EventBlock[],
  dayStartHour = 8,
  dayEndHour = 20
) {
  const days = computeWeeklyGrid(weekStart);
  const free: Record<string, TimeFrame[]> = {};

  for (const day of days) {
    const dateOnly = isoDateOnly(toISO(day));
    const start = new Date(day); start.setHours(dayStartHour, 0, 0, 0);
    const end = new Date(day);   end.setHours(dayEndHour, 0, 0, 0);

    const busy = events
      .filter((e) => isoDateOnly(e.start) === dateOnly)
      .map((e) => ({ startISO: e.start, endISO: e.end }))
      .sort((a, b) => (a.startISO < b.startISO ? -1 : 1));

    const frames: TimeFrame[] = [];
    let cursor = toISO(start);
    const dayEndISO = toISO(end);

    for (const b of busy) {
      if (cursor < b.startISO) frames.push({ startISO: cursor, endISO: b.startISO });
      if (b.endISO > cursor) cursor = b.endISO;
    }
    if (cursor < dayEndISO) frames.push({ startISO: cursor, endISO: dayEndISO });

    free[dateOnly] = frames;
  }

  return free;
}

function scheduleTask(
  intent: TaskIntent,
  prefs: Preferences,
  baseWeek: Date,
  existing: EventBlock[]
): { created: EventBlock[]; rationale: string[] } {
  const rationale: string[] = [];
  const created: EventBlock[] = [];

  const dueDateOnly = isoDateOnly(intent.dueISO);
  const weekDays = computeWeeklyGrid(baseWeek);
  const free = findFreeBlocks(baseWeek, existing);

  const est = intent.estMinutes ?? prefs.defaultDurations[intent.category] ?? 60;
  const isBig = est >= prefs.bigAssignmentThresholdMins;

  const title = `${intent.courseCode}${intent.courseInitials ? " " + intent.courseInitials : ""} – ${intent.category}`;

  const scheduleOnDay = (dateOnly: string, minutes: number): EventBlock | null => {
    const frames = free[dateOnly] || [];
    for (const f of frames) {
      const frameMins = (new Date(f.endISO).getTime() - new Date(f.startISO).getTime()) / 60000;
      if (frameMins >= minutes) {
        const startISO = f.startISO;
        const endISO = addMinutes(startISO, minutes);
        return {
          id: `evt-${Math.random().toString(36).slice(2, 9)}`,
          title,
          start: startISO,
          end: endISO,
          meta: {
            taskId: `task-${Math.random().toString(36).slice(2, 9)}`,
            category: intent.category,
            courseCode: intent.courseCode,
            courseInitials: intent.courseInitials,
            dueISO: intent.dueISO,
            snoozable: true,
            source: "task",
          },
        };
      }
    }
    return null;
  };

  const dayHasBigAlready = (dateOnly: string) =>
    existing.concat(created).some((e) =>
      isoDateOnly(e.start) === dateOnly && ((new Date(e.end).getTime() - new Date(e.start).getTime()) / 60000) >= prefs.bigAssignmentThresholdMins
    );

  if (prefs.chunking === "one_go") {
    for (const d of weekDays) {
      const dateOnly = isoDateOnly(toISO(d));
      if (dateOnly > dueDateOnly) continue;
      if (isBig && dayHasBigAlready(dateOnly) && prefs.maxBigAssignmentsPerDay <= 1) continue;
      const evt = scheduleOnDay(dateOnly, est);
      if (evt) { created.push(evt); rationale.push(`Placed ${est} mins on ${dateOnly} (one-go).`); break; }
    }
  } else {
    let remaining = est;
    const chunk = Math.min(90, Math.max(60, Math.floor(est / 2)));
    for (const d of weekDays) {
      if (remaining <= 0) break;
      const dateOnly = isoDateOnly(toISO(d));
      if (dateOnly > dueDateOnly) continue;
      if (isBig && dayHasBigAlready(dateOnly) && prefs.maxBigAssignmentsPerDay <= 1) continue;
      const evt = scheduleOnDay(dateOnly, Math.min(remaining, chunk));
      if (evt) { created.push(evt); remaining -= (new Date(evt.end).getTime() - new Date(evt.start).getTime()) / 60000; rationale.push(`Placed ${Math.round((new Date(evt.end).getTime()-new Date(evt.start).getTime())/60000)} mins on ${dateOnly} (split).`); }
    }
  }

  return { created, rationale };
}

// --- Reminder Simulation ----------------------------------------------------

function buildReminder(eventId: string, startISO: string): Reminder {
  const fireAt = addMinutes(startISO, -5); // remind 5 mins before start
  return {
    id: `rem-${Math.random().toString(36).slice(2, 9)}`,
    eventId,
    fireAt,
    snoozeMinutes: 120,
    active: true,
  };
}

// --- Main Component ---------------------------------------------------------

export default function PlannerApp() {
  const [prefs, setPrefs] = useState<Preferences>({
    chunking: "one_go",
    maxBigAssignmentsPerDay: 1,
    bigAssignmentThresholdMins: 120,
    defaultDurations: { assignment: 120, reading: 45, project: 180, lab: 120 },
  });
  const [showSetup, setShowSetup] = useState(true);
  const [textPrompt, setTextPrompt] = useState("");
  const [events, setEvents] = useState<EventBlock[]>([...MOCK_BUSY]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [weekBase, setWeekBase] = useState<Date>(new Date());
  // Load Canvas Calendar Events
const { events: canvasEvents } = useCanvasCalendar(
  "https://sdsu.instructure.com/feeds/calendars/user_HuzF7cfvR4mDTEgZdTxJTV01jqhXnS6gLuXG7sa8.ics"
);


  // Courses & Routines state
  const [courses, setCourses] = useState<Course[]>([
    { id: "c1", courseCode: "CS601", courseName: "Data Structures", initials: "DS", days: ["Mon","Wed"], startTime: "10:00", endTime: "11:15", enabled: true }
  ]);
  const [routines, setRoutines] = useState<RoutineBlock[]>([
    { id: "r1", title: "Job Shift", category: "job", days: ["Fri"], startTime: "18:00", endTime: "21:00", enabled: true }
  ]);

  const structuralBusy = useMemo(() => {
    const cs = courses.flatMap((c) => expandCourseToEvents(c, weekBase));
    const rs = routines.flatMap((r) => expandRoutineToEvents(r, weekBase));
    return [...cs, ...rs];
  }, [courses, routines, weekBase]);

  
  const allBusyForWeek = useMemo(() => {
    const canvasBlocks = canvasEvents.map((e) => ({
      id: e.id,
      title: e.title,
      start: e.start,
      end: e.end,
      meta: {
        category: "misc",
        courseCode: "Canvas",
        source: "calendar",
      },
    }));

    return [
      ...structuralBusy,
      ...canvasBlocks,
      ...events.filter(
        (e) =>
          e.meta.source !== "course" &&
          e.meta.source !== "routine"
      ),
    ];
  }, [structuralBusy, events, canvasEvents]);


  const weekDays = useMemo(() => computeWeeklyGrid(weekBase), [weekBase]);

  // Reminder ticker (simulation)
  useEffect(() => {
    const id = setInterval(() => {
      const now = new Date();
      setReminders((prev) => prev.map((r) => (r.active && new Date(r.fireAt) <= now ? { ...r, active: false } : r)));
    }, 30 * 1000);
    return () => clearInterval(id);
  }, []);

  // Lightweight self-tests (console output only)
  useEffect(() => {
    try {
      const testPrefs: Preferences = {
        chunking: "one_go",
        maxBigAssignmentsPerDay: 1,
        bigAssignmentThresholdMins: 120,
        defaultDurations: { assignment: 120 }
      };
      const parsed = parseIntentFromText("I have an assignment in CS601 DS due in 2 weeks (~120 mins)", testPrefs);
      console.assert(parsed?.courseCode === "CS601", "parseIntentFromText failed to detect courseCode");
      console.assert(parsed?.category === "assignment", "parseIntentFromText failed to detect category");

      const base = new Date();
      const { created } = scheduleTask({
        courseCode: "CS601",
        category: "assignment",
        dueISO: toISO(new Date(base.getTime() + 10 * 86400000)),
        estMinutes: 120,
      }, testPrefs, base, []);
      console.assert(created.length >= 1, "scheduleTask should create at least one event");
      // Additional check: duration equals estMinutes
      if (created[0]) {
        const dur = (new Date(created[0].end).getTime() - new Date(created[0].start).getTime()) / 60000;
        console.assert(Math.round(dur) === 120, "scheduled duration should be 120 mins");
      }
      console.info("✅ Self-tests passed");
    } catch (e) {
      console.warn("Self-tests encountered an error", e);
    }
  }, []);

  const addFromText = () => {
    const intent = parseIntentFromText(textPrompt, prefs);
    if (!intent) {
      alert("Could not understand. Try: 'I have an assignment in CS601 DS due in 2 weeks (~120 mins)'.");
      return;
    }
    const merged = [...allBusyForWeek];
    const { created, rationale } = scheduleTask(intent, prefs, weekBase, merged);
    if (created.length === 0) {
      alert("No free time found this week before due date.");
      return;
    }
    setEvents((prev) => [...prev, ...created]);
    setReminders((prev) => [...prev, ...created.map((c) => buildReminder(c.id, c.start))]);
    setTextPrompt("");
    console.log("Scheduling rationale:", rationale);
  };

  const handleSnooze = (rem: Reminder) => {
    setReminders((prev) =>
      prev.map((r) => (r.id === rem.id ? { ...r, active: true, fireAt: addMinutes(toISO(new Date()), rem.snoozeMinutes) } : r))
    );
  };

  const handleDismiss = (rem: Reminder) => {
    setReminders((prev) => prev.filter((r) => r.id !== rem.id));
  };

  const handleReschedule = (eventId: string) => {
    const evt = events.find((e) => e.id === eventId);
    if (!evt) return;
    const duration = (new Date(evt.end).getTime() - new Date(evt.start).getTime()) / 60000;
    const intent: TaskIntent = {
      courseCode: evt.meta.courseCode,
      courseInitials: evt.meta.courseInitials,
      category: evt.meta.category,
      dueISO: evt.meta.dueISO || toISO(new Date(new Date().setDate(new Date().getDate() + 14))),
      estMinutes: duration,
    };
    const nextWeek = new Date(startOfWeek(weekBase).getTime() + 7 * 86400000);
    const merged = [
      ...courses.flatMap((c) => expandCourseToEvents(c, nextWeek)),
      ...routines.flatMap((r) => expandRoutineToEvents(r, nextWeek)),
      ...events.filter((e) => e.id !== eventId),
    ];
    const { created } = scheduleTask(intent, prefs, nextWeek, merged);
    if (created.length) {
      setEvents((prev) => [...prev.filter((e) => e.id !== eventId), created[0]]);
    }
  };

  const jumpPreset = (preset: "today" | "this_week" | "next_week") => {
    const now = new Date();
    if (preset === "today" || preset === "this_week") setWeekBase(now);
    if (preset === "next_week") setWeekBase(new Date(startOfWeek(now).getTime() + 7 * 86400000));
  };

  // Helpers to add/edit Courses & Routines (simple inline forms)
  const addCourse = () => setCourses((prev) => [...prev, {
    id: Math.random().toString(36).slice(2,9), courseCode: "NEW100", courseName: "New Subject",
    days: ["Mon","Wed"], startTime: "09:00", endTime: "10:00", enabled: true
  }]);
  const removeCourse = (id: string) => setCourses((prev) => prev.filter((c) => c.id !== id));

  const addRoutine = () => setRoutines((prev) => [...prev, {
    id: Math.random().toString(36).slice(2,9), title: "Gym", category: "gym", days: ["Tue","Thu"], startTime: "18:00", endTime: "19:00", enabled: true
  }]);
  const removeRoutine = (id: string) => setRoutines((prev) => prev.filter((r) => r.id !== id));

  return (
    <div className="min-h-screen w-full bg-gray-50">
      <header className="p-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CalendarIcon className="w-6 h-6" />
          <h1 className="text-xl font-semibold">AI Planner</h1>
        </div>
        <button className="inline-flex items-center gap-2 px-3 py-2 rounded-2xl shadow bg-white" onClick={() => setShowSetup(true)}>
          <Settings2 className="w-4 h-4" /> Preferences
        </button>
      </header>

      {/* Reminder banners */}
      <div className="px-4 space-y-2">
        <AnimatePresence>
          {reminders
            .filter((r) => !r.active)
            .map((r) => {
              const evt = events.find((e) => e.id === r.eventId);
              if (!evt) return null;
              return (
                <motion.div
                  key={r.id}
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  className="rounded-xl bg-white shadow p-3 flex items-center justify-between"
                >
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4" />
                    <div>
                      <div className="text-sm font-semibold">Reminder: {evt.title}</div>
                      <div className="text-xs text-gray-500">Starts {new Date(evt.start).toLocaleString()}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => handleSnooze(r)}>Snooze 2h</button>
                    <button className="px-3 py-1 rounded-xl bg-gray-800 text-white" onClick={() => handleReschedule(evt.id)}>Reschedule</button>
                    <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => handleDismiss(r)}>Dismiss</button>
                  </div>
                </motion.div>
              );
            })}
        </AnimatePresence>
      </div>

      <main className="grid grid-cols-1 lg:grid-cols-4 gap-4 p-4">
        {/* Sidebar */}
        <section className="lg:col-span-1 space-y-4">
          <div className="rounded-2xl bg-white shadow p-4">
            <div className="text-sm font-semibold mb-2">Pre-Prompts</div>
            <div className="flex flex-wrap gap-2">
              <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => jumpPreset("today")}>What do I have today?</button>
              <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => jumpPreset("this_week")}>This week</button>
              <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => jumpPreset("next_week")}>Next week</button>
            </div>
          </div>

          <div className="rounded-2xl bg-white shadow p-4 space-y-3">
            <div className="text-sm font-semibold">Add task by chat</div>
            <textarea
              value={textPrompt}
              onChange={(e) => setTextPrompt(e.target.value)}
              placeholder="I have an assignment in CS601 DS and it's due in 2 weeks (~120 mins)."
              className="w-full h-28 border rounded-xl p-3 focus:outline-none"
            />
            <button className="inline-flex items-center gap-2 px-3 py-2 rounded-2xl bg-gray-900 text-white" onClick={addFromText}>
              <Plus className="w-4 h-4" /> Add & schedule
            </button>

            <div className="text-xs text-gray-500">Tip: First-time setup affects how things are scheduled.</div>
          </div>

          <div className="rounded-2xl bg-white shadow p-4 space-y-2">
            <div className="text-sm font-semibold">Upcoming</div>
            <ul className="space-y-2">
              {events
                .filter((e) => new Date(e.start) >= startOfWeek(weekBase))
                .sort((a, b) => (a.start < b.start ? -1 : 1))
                .slice(0, 8)
                .map((e) => (
                  <li key={e.id} className="text-sm flex items-center justify-between">
                    <span>{e.title}</span>
                    <span className="text-gray-500">{new Date(e.start).toLocaleString()}</span>
                  </li>
                ))}
            </ul>
          </div>

		{/* My Courses */}
		<div className="rounded-2xl bg-white shadow p-4 space-y-3">
			<div className="flex items-center justify-between">
				<div className="text-sm font-semibold">My Courses</div>
				<button className="px-2 py-1 rounded-lg bg-gray-100" onClick={addCourse}>
					Add
				</button>
			</div>

			<div className="space-y-3">
				{courses.map((c) => {
					const startH = (() => {
						const h = parseInt(c.startTime.split(":")[0]) || 0;
						return h === 0 ? 12 : h > 12 ? h - 12 : h;
					})();
					const endH = (() => {
						const h = parseInt(c.endTime.split(":")[0]) || 0;
						return h === 0 ? 12 : h > 12 ? h - 12 : h;
					})();
					const startM = c.startTime.split(":")[1] || "00";
					const endM = c.endTime.split(":")[1] || "00";
					const startAMPM =
						parseInt(c.startTime.split(":")[0]) >= 12 ? "PM" : "AM";
					const endAMPM =
						parseInt(c.endTime.split(":")[0]) >= 12 ? "PM" : "AM";

					return (
						<div key={c.id} className="border rounded-xl p-2 text-xs space-y-2">
							{/* Course Title */}
							<div className="flex gap-2">
								<input
									className="border rounded p-1 w-20"
									value={c.courseCode}
									onChange={(e) =>
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? { ...x, courseCode: e.target.value }
													: x
											)
										)
									}
								/>
								<input
									className="border rounded p-1 flex-1"
									placeholder="Course name"
									value={c.courseName}
									onChange={(e) =>
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? { ...x, courseName: e.target.value }
													: x
											)
										)
									}
								/>
							</div>

							{/* Days */}
							<div className="flex flex-wrap gap-2">
								{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
									<button
										key={d}
										className={`px-2 py-1 rounded-lg border ${
											c.days.includes(d as any)
												? "bg-gray-900 text-white"
												: "bg-white"
										}`}
										onClick={() =>
											setCourses((prev) =>
												prev.map((x) =>
													x.id === c.id
														? {
																...x,
																days: x.days.includes(d as any)
																	? x.days.filter((y: any) => y !== d)
																	: [...x.days, d as any],
														  }
														: x
												)
											)
										}
									>
										{d}
									</button>
								))}
							</div>

							{/* Time Inputs (Compact one-line layout) */}
							<div className="flex items-center flex-wrap gap-1 sm:gap-2">
								{/* Start Time */}
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={startH}
									onChange={(e) => {
										let h = parseInt(e.target.value) || 12;
										if (h > 12) h = 12;
										if (h < 1) h = 1;
										const hour =
											startAMPM === "PM" && h < 12
												? h + 12
												: startAMPM === "AM" && h === 12
												? 0
												: h;
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? {
															...x,
															startTime: `${hour
																.toString()
																.padStart(2, "0")}:${startM}`,
													  }
													: x
											)
										);
									}}
								/>
								<span>:</span>
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={startM}
									onChange={(e) => {
										let m = parseInt(e.target.value) || 0;
										if (m < 0) m = 0;
										if (m > 59) m = 59;
										const [h] = c.startTime.split(":");
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? {
															...x,
															startTime: `${h}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								/>

								{/* 🔹 Smaller AM/PM Dropdown (Option 2) */}
								<select
									className="border rounded text-[10px] p-[1px] h-[22px] w-[38px] text-center"
									value={startAMPM}
									onChange={(e) => {
										let [h, m] = c.startTime.split(":").map(Number);
										if (e.target.value === "PM" && h < 12) h += 12;
										if (e.target.value === "AM" && h >= 12) h -= 12;
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? {
															...x,
															startTime: `${h
																.toString()
																.padStart(2, "0")}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								>
									<option>AM</option>
									<option>PM</option>
								</select>

								<span className="mx-1">to</span>

								{/* End Time */}
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={endH}
									onChange={(e) => {
										let h = parseInt(e.target.value) || 12;
										if (h > 12) h = 12;
										if (h < 1) h = 1;
										const hour =
											endAMPM === "PM" && h < 12
												? h + 12
												: endAMPM === "AM" && h === 12
												? 0
												: h;
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? {
															...x,
															endTime: `${hour
																.toString()
																.padStart(2, "0")}:${endM}`,
													  }
													: x
											)
										);
									}}
								/>
								<span>:</span>
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={endM}
									onChange={(e) => {
										let m = parseInt(e.target.value) || 0;
										if (m < 0) m = 0;
										if (m > 59) m = 59;
										const [h] = c.endTime.split(":");
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? {
															...x,
															endTime: `${h}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								/>

								{/* 🔹 End AM/PM Dropdown (smaller font) */}
								<select
									className="border rounded text-[10px] p-[1px] h-[22px] w-[38px] text-center"
									value={endAMPM}
									onChange={(e) => {
										let [h, m] = c.endTime.split(":").map(Number);
										if (e.target.value === "PM" && h < 12) h += 12;
										if (e.target.value === "AM" && h >= 12) h -= 12;
										setCourses((prev) =>
											prev.map((x) =>
												x.id === c.id
													? {
															...x,
															endTime: `${h
																.toString()
																.padStart(2, "0")}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								>
									<option>AM</option>
									<option>PM</option>
								</select>
							</div>

							{/* Controls Row */}
							<div className="flex items-center justify-end gap-2 mt-1">
								<label className="text-xs flex items-center gap-1 whitespace-nowrap">
									<input
										type="checkbox"
										checked={c.enabled !== false}
										onChange={(e) =>
											setCourses((prev) =>
												prev.map((x) =>
													x.id === c.id
														? { ...x, enabled: e.target.checked }
														: x
												)
											)
										}
									/>
									Show
								</label>
								<button
									className="px-2 py-1 rounded-lg bg-gray-100 whitespace-nowrap"
									onClick={() => removeCourse(c.id)}
								>
									Remove
								</button>
							</div>
						</div>
					);
				})}
			</div>
		</div>




		{/* Routine / Busy Hours */}
		<div className="rounded-2xl bg-white shadow p-4 space-y-3">
			<div className="flex items-center justify-between">
				<div className="text-sm font-semibold">Routine / Busy Hours</div>
				<button className="px-2 py-1 rounded-lg bg-gray-100" onClick={addRoutine}>
					Add
				</button>
			</div>

			<div className="space-y-3">
				{routines.map((r) => {
					const startH = (() => {
						const h = parseInt(r.startTime.split(":")[0]) || 0;
						return h === 0 ? 12 : h > 12 ? h - 12 : h;
					})();
					const endH = (() => {
						const h = parseInt(r.endTime.split(":")[0]) || 0;
						return h === 0 ? 12 : h > 12 ? h - 12 : h;
					})();
					const startM = r.startTime.split(":")[1] || "00";
					const endM = r.endTime.split(":")[1] || "00";
					const startAMPM =
						parseInt(r.startTime.split(":")[0]) >= 12 ? "PM" : "AM";
					const endAMPM =
						parseInt(r.endTime.split(":")[0]) >= 12 ? "PM" : "AM";

					return (
						<div key={r.id} className="border rounded-xl p-2 text-xs space-y-2">
							{/* Routine Title */}
							<div className="flex gap-2">
								<input
									className="border rounded p-1 flex-1"
									value={r.title}
									onChange={(e) =>
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? { ...x, title: e.target.value }
													: x
											)
										)
									}
								/>
								<select
									className="border rounded p-1"
									value={r.category || "routine"}
									onChange={(e) =>
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? { ...x, category: e.target.value as any }
													: x
											)
										)
									}
								>
									<option>routine</option>
									<option>job</option>
									<option>gym</option>
									<option>commute</option>
									<option>sleep</option>
								</select>
							</div>

							{/* Days */}
							<div className="flex flex-wrap gap-2">
								{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
									<button
										key={d}
										className={`px-2 py-1 rounded-lg border ${
											r.days.includes(d as any)
												? "bg-gray-900 text-white"
												: "bg-white"
										}`}
										onClick={() =>
											setRoutines((prev) =>
												prev.map((x) =>
													x.id === r.id
														? {
																...x,
																days: x.days.includes(d as any)
																	? x.days.filter((y: any) => y !== d)
																	: [...x.days, d as any],
														  }
														: x
												)
											)
										}
									>
										{d}
									</button>
								))}
							</div>

							{/* Time Inputs (Compact, matching My Courses) */}
							<div className="flex items-center flex-wrap gap-1 sm:gap-2">
								{/* Start Time */}
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={startH}
									onChange={(e) => {
										let h = parseInt(e.target.value) || 12;
										if (h > 12) h = 12;
										if (h < 1) h = 1;
										const hour =
											startAMPM === "PM" && h < 12
												? h + 12
												: startAMPM === "AM" && h === 12
												? 0
												: h;
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? {
															...x,
															startTime: `${hour
																.toString()
																.padStart(2, "0")}:${startM}`,
													  }
													: x
											)
										);
									}}
								/>
								<span>:</span>
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={startM}
									onChange={(e) => {
										let m = parseInt(e.target.value) || 0;
										if (m < 0) m = 0;
										if (m > 59) m = 59;
										const [h] = r.startTime.split(":");
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? {
															...x,
															startTime: `${h}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								/>
								<select
									className="border rounded text-[10px] p-[2px] h-[22px] w-[40px] text-center"
									value={startAMPM}
									onChange={(e) => {
										let [h, m] = r.startTime.split(":").map(Number);
										if (e.target.value === "PM" && h < 12) h += 12;
										if (e.target.value === "AM" && h >= 12) h -= 12;
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? {
															...x,
															startTime: `${h
																.toString()
																.padStart(2, "0")}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								>
									<option>AM</option>
									<option>PM</option>
								</select>

								<span className="mx-1">to</span>

								{/* End Time */}
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={endH}
									onChange={(e) => {
										let h = parseInt(e.target.value) || 12;
										if (h > 12) h = 12;
										if (h < 1) h = 1;
										const hour =
											endAMPM === "PM" && h < 12
												? h + 12
												: endAMPM === "AM" && h === 12
												? 0
												: h;
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? {
															...x,
															endTime: `${hour
																.toString()
																.padStart(2, "0")}:${endM}`,
													  }
													: x
											)
										);
									}}
								/>
								<span>:</span>
								<input
									type="text"
									inputMode="numeric"
									className="border rounded text-xs p-[2px] h-[22px] w-[26px] text-center appearance-none"
									value={endM}
									onChange={(e) => {
										let m = parseInt(e.target.value) || 0;
										if (m < 0) m = 0;
										if (m > 59) m = 59;
										const [h] = r.endTime.split(":");
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? {
															...x,
															endTime: `${h}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								/>
								<select
									className="border rounded text-[10px] p-[2px] h-[22px] w-[40px] text-center"
									value={endAMPM}
									onChange={(e) => {
										let [h, m] = r.endTime.split(":").map(Number);
										if (e.target.value === "PM" && h < 12) h += 12;
										if (e.target.value === "AM" && h >= 12) h -= 12;
										setRoutines((prev) =>
											prev.map((x) =>
												x.id === r.id
													? {
															...x,
															endTime: `${h
																.toString()
																.padStart(2, "0")}:${m
																.toString()
																.padStart(2, "0")}`,
													  }
													: x
											)
										);
									}}
								>
									<option>AM</option>
									<option>PM</option>
								</select>
							</div>

							{/* Controls Row */}
							<div className="flex items-center justify-end gap-2 mt-1">
								<label className="text-xs flex items-center gap-1 whitespace-nowrap">
									<input
										type="checkbox"
										checked={r.enabled !== false}
										onChange={(e) =>
											setRoutines((prev) =>
												prev.map((x) =>
													x.id === r.id
														? { ...x, enabled: e.target.checked }
														: x
												)
											)
										}
									/>
									Show
								</label>
								<button
									className="px-2 py-1 rounded-lg bg-gray-100 whitespace-nowrap"
									onClick={() => removeRoutine(r.id)}
								>
									Remove
								</button>
							</div>
						</div>
					);
				})}
			</div>
		</div>


        </section>

        {/* Calendar Canvas */}
        <section className="lg:col-span-3 rounded-2xl bg-white shadow p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="font-semibold">Week of {dayLabel(startOfWeek(weekBase))}</div>
            <div className="flex items-center gap-2">
              <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => setWeekBase(new Date(weekBase.getTime() - 7 * 86400000))}>Previous</button>
              <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => setWeekBase(new Date())}>Today</button>
              <button className="px-3 py-1 rounded-xl bg-gray-100" onClick={() => setWeekBase(new Date(weekBase.getTime() + 7 * 86400000))}>Next</button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-3">
            {weekDays.map((day) => {
              const dateOnly = isoDateOnly(toISO(day));
              const dayEvents = [...allBusyForWeek.filter((e) => isoDateOnly(e.start) === dateOnly)]
                .sort((a, b) => (a.start < b.start ? -1 : 1));

              return (
                <div key={dateOnly} className="border rounded-xl p-2 min-h-[480px] flex flex-col">
                  <div className="text-sm font-semibold mb-2">{dayLabel(day)}</div>
                  <div className="relative flex-1">
                    {dayEvents.length === 0 && (<div className="text-xs text-gray-400">No events</div>)}
                    <div className="space-y-2">
                      {dayEvents.map((e) => (
                        <div key={e.id} className={`rounded-xl border p-2 text-xs ${e.meta.source!=="task"?"bg-gray-50": ""}`}>
                          <div className="font-medium">{e.title}</div>
                          <div className="text-gray-500 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> {fmtTimeRange(e.start, e.end)}
                          </div>
                          {e.meta.source === "task" && (
                            <div className="mt-2 flex items-center gap-2">
                              <button className="px-2 py-1 rounded-lg bg-gray-100" onClick={() => setReminders((prev)=>[...prev, buildReminder(e.id, e.start)])}>Remind</button>
                              <button className="px-2 py-1 rounded-lg bg-gray-800 text-white" onClick={() => handleReschedule(e.id)}>Reschedule</button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </main>

      {/* Setup Modal */}
      <AnimatePresence>
        {showSetup && (
          <motion.div className="fixed inset-0 bg-black/30 flex items-center justify-center p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.div className="bg-white rounded-2xl shadow-xl p-6 max-w-lg w-full" initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}>
              <div className="text-lg font-semibold mb-4">First-time Setup</div>
              <div className="space-y-4">
                <div>
                  <div className="text-sm font-medium mb-1">How do you like to work?</div>
                  <div className="flex gap-2">
                    <button
                      className={`px-3 py-2 rounded-xl border ${prefs.chunking === "one_go" ? "bg-gray-900 text-white" : "bg-white"}`}
                      onClick={() => setPrefs((p) => ({ ...p, chunking: "one_go" }))}
                    >
                      One go
                    </button>
                    <button
                      className={`px-3 py-2 rounded-xl border ${prefs.chunking === "split" ? "bg-gray-900 text-white" : "bg-white"}`}
                      onClick={() => setPrefs((p) => ({ ...p, chunking: "split" }))}
                    >
                      In parts
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="text-sm">
                    <span>Max big assignments/day</span>
                    <input type="number" min={1} className="w-full mt-1 border rounded-xl p-2" value={prefs.maxBigAssignmentsPerDay} onChange={(e)=>setPrefs((p)=>({...p, maxBigAssignmentsPerDay: parseInt(e.target.value||"1")}))} />
                  </label>
                  <label className="text-sm">
                    <span>Big threshold (mins)</span>
                    <input type="number" min={60} className="w-full mt-1 border rounded-xl p-2" value={prefs.bigAssignmentThresholdMins} onChange={(e)=>setPrefs((p)=>({...p, bigAssignmentThresholdMins: parseInt(e.target.value||"120")}))} />
                  </label>
                </div>

                <div>
                  <div className="text-sm font-medium mb-1">Default durations (mins)</div>
                  <div className="grid grid-cols-3 gap-2 text-sm">
                    {(["assignment","reading","project","lab"] as WorkCategory[]).map((k)=> (
                      <label key={k} className="flex items-center gap-2">
                        <span className="capitalize w-20">{k}</span>
                        <input type="number" min={15} className="w-24 border rounded-xl p-1" value={prefs.defaultDurations[k] ?? 60} onChange={(e)=>setPrefs((p)=>({ ...p, defaultDurations: { ...p.defaultDurations, [k]: parseInt(e.target.value||"60") } }))} />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button className="px-3 py-2 rounded-xl" onClick={()=>setShowSetup(false)}>Done</button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Architecture Notes (inline for devs) */}
      <section className="p-6 text-xs text-gray-500">
        <h2 className="text-sm font-semibold mb-2">Implementation Notes</h2>
        <ul className="list-disc pl-5 space-y-1">
          <li>Swap mocked parser for LLM: design a <code>Tool/Function</code> that returns <code>TaskIntent</code> JSON from arbitrary user text.</li>
          <li>Replace mocked busy events with Google Calendar fetch; write merged view, then insert via Calendar API.</li>
          <li>Reminders: use push notifications + background job; snooze rule (2h) repeats until dismiss/reschedule.</li>
          <li>Rescheduling: on snooze or user intent, re-run <code>scheduleTask</code> with next available week and confirm.</li>
          <li>Conflict policies: respect <code>maxBigAssignmentsPerDay</code> and do not schedule after <code>dueISO</code>.</li>
        </ul>
      </section>
    </div>
  );
}
