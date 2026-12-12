import type { SeenMarks } from "./model";

const KEY = "travstats.backgroundTasks.seen";

export function readSeen(): SeenMarks {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as SeenMarks) : {};
  } catch {
    return {};
  }
}

export function writeSeen(marks: SeenMarks): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(marks));
  } catch {
    /* storage off: the chip reappears after a reload, which is harmless */
  }
}
