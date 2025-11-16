import { useEffect, useState } from "react";
import ICAL from "ical.js";

/**
 * Hook: useCanvasCalendar
 * Fetches and parses a Canvas .ics feed (calendar export).
 *
 * @param icsUrl  The Canvas calendar feed URL (.ics)
 * @returns { events }  An array of event objects: { id, title, start, end }
 */
export function useCanvasCalendar(icsUrl: string) {
  const [events, setEvents] = useState<
    { id: string; title: string; start: string; end: string }[]
  >([]);

  useEffect(() => {
    async function loadICS() {
      try {
        // ⚠️ Some Canvas feeds block CORS; use a proxy for dev testing
        const finalUrl =
          icsUrl.startsWith("http") && window.location.hostname === "localhost"
            ? "https://corsproxy.io/?" + encodeURIComponent(icsUrl)
            : icsUrl;

        console.log("📡 Fetching Canvas ICS from:", finalUrl);

        const res = await fetch(finalUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} while fetching ${finalUrl}`);
        }

        const text = await res.text();

        // Parse .ics text
        const jcalData = ICAL.parse(text);
        const comp = new ICAL.Component(jcalData);
        const vevents = comp.getAllSubcomponents("vevent");

        const parsed = vevents.map((v) => {
          const e = new ICAL.Event(v);
          return {
            id: e.uid || crypto.randomUUID(),
            title: e.summary || "Untitled Event",
            start: e.startDate.toJSDate().toISOString(),
            end: e.endDate.toJSDate().toISOString(),
          };
        });

        console.log("✅ Canvas ICS parsed events:", parsed.length, parsed.slice(0, 5));
        setEvents(parsed);
      } catch (err) {
        console.error("❌ Failed to load Canvas ICS:", err);
        setEvents([]);
      }
    }

    loadICS();
  }, [icsUrl]);

  return { events };
}
