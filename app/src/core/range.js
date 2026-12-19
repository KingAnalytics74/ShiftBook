// The dates a download covers.
import { ymd, parse } from "./dates.js";

// key: "view" (the period on screen), "last" (the one before today's), "3m", "tax" (from 6 April) or "custom" (from, to as
// yyyy-mm-dd). periodFor(date, offset) gives the pay period. Returns { start, end } as dates, or { error }.
export function rangeFor(key, { today, periodFor, offset = 0, from = "", to = "" }) {
    const now = parse(today);
    if (key === "view") return periodFor(now, offset);
    if (key === "last") return periodFor(now, -1);
    if (key === "3m") {
        // the same day three months back (or that month's last day), then the day after, so it's exactly three months
        const y = now.getFullYear(), m = now.getMonth() - 3, last = new Date(y, m + 1, 0).getDate();
        return { start: new Date(y, m, Math.min(now.getDate(), last) + 1), end: now };
    }
    if (key === "tax") {
        const y = now.getFullYear(), begun = new Date(y, 3, 6);
        return { start: now >= begun ? begun : new Date(y - 1, 3, 6), end: now };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return { error: "Choose both dates." };
    if (from > to) return { error: "The first date is after the last one." };
    const start = parse(from), end = parse(to);
    if (end - start > 3 * 366 * 864e5) return { error: "Choose three years or less." };
    return { start, end };
}
export const rangeText = r => `${ymd(r.start)} to ${ymd(r.end)}`;
