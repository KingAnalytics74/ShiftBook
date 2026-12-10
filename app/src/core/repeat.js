// Repeating shifts ("08:00–10:00 every Thursday"). A pattern is
//   { id, days: [0-6, 0 = Sunday], every: 1 | 2 (weeks), from, until | null, shift, skip: [dates], filled, paused }
// and it adds real shifts to the log, up to HORIZON days ahead, each marked with `pattern: id`. Changing or deleting
// one of those days takes the mark off (or adds the date to `skip`), so the pattern leaves that day alone for good.
import { ymd, parse, addDays } from "./dates.js";
import { spanOf } from "./restCheck.js";

export const HORIZON = 56;   // how far ahead shifts are added: 8 weeks
export const BACK = 62;      // a repeat started in the past fills this far back at most
export const CHECK_BACK = 42; // "Did you work these?" asks about the last 6 weeks at most

export const addKey = (key, n) => ymd(addDays(parse(key), n));
export const mondayOf = key => addKey(key, -((parse(key).getDay() + 6) % 7));
const weeksBetween = (a, b) => Math.round((parse(mondayOf(b)) - parse(mondayOf(a))) / (7 * 864e5));

// the dates a pattern falls on between two dates (both included)
export function repeatDates(p, fromKey, toKey) {
    const out = [];
    const start = fromKey > p.from ? fromKey : p.from;
    const end = p.until && p.until < toKey ? p.until : toKey;
    for (let k = start; k <= end; k = addKey(k, 1)) {
        if (!(p.days || []).includes(parse(k).getDay())) continue;
        if ((p.every || 1) > 1 && weeksBetween(p.from, k) % p.every !== 0) continue;
        out.push(k);
    }
    return out;
}

// Would shift `s` on `date` run into one already logged: that day, or a night either side? partsOf(date) gives the
// day's saved shifts. Without start and finish times there's no telling, so any shift that day counts.
export function clashes(s, date, partsOf) {
    const a = spanOf({ ...s, date });
    if (partsOf(date).length && (!a || partsOf(date).some(p => !spanOf({ ...p, date })))) return true;
    if (!a) return false;
    return [-1, 0, 1].some(n => {
        const k = addKey(date, n);
        return partsOf(k).some(p => { const b = spanOf({ ...p, date: k }); return !!b && a.st < b.en && b.st < a.en; });
    });
}

// Add the shifts each pattern still owes. Returns the days to write (date -> every shift on it), the patterns with
// `filled` moved on, what was added, and what was left out and why. Days before `filled` are never looked at again.
export function fillRepeats(patterns, { today, partsOf, onHoliday = () => false }) {
    const days = new Map(), added = [], skipped = [];
    const view = k => days.get(k) || partsOf(k);
    const limit = addKey(today, HORIZON), floor = addKey(today, -BACK);
    const next = patterns.map(p => {
        if (p.paused) return p;
        let from = p.filled ? addKey(p.filled, 1) : p.from;
        if (from < floor) from = floor;
        const to = p.until && p.until < limit ? p.until : limit;
        if (from > to) return p;
        for (const date of repeatDates(p, from, to)) {
            const why = (p.skip || []).includes(date) ? "removed" : onHoliday(date) ? "holiday" : clashes(p.shift, date, view) ? "clash" : "";
            if (why) { skipped.push({ date, id: p.id, why }); continue; }
            // a repeat started in the past is the person telling us they worked it, so don't ask again
            const part = { ...p.shift, date, pattern: p.id, ...(date < today ? { checked: true } : {}) };
            days.set(date, [...view(date), part]);
            added.push({ date, id: p.id, part });
        }
        return { ...p, filled: to };
    });
    return { days, patterns: next, added, skipped };
}

// The days a pattern's untouched shifts come off from `fromKey` on (to change, pause or delete it):
// date -> the shifts left on that day (an empty list means delete the day). raw is the Map of saved days.
export function withoutRepeat(id, fromKey, raw, partsOf) {
    const days = new Map();
    for (const date of raw.keys()) {
        if (date < fromKey) continue;
        const ps = partsOf(date), left = ps.filter(p => p.pattern !== id);
        if (left.length !== ps.length) days.set(date, left);
    }
    return days;
}

// Repeating shifts (and shifts added from a rota) from before this week that nobody has confirmed: [{ date, index, part }], oldest first
export function toCheck(raw, today, partsOf) {
    const monday = mondayOf(today), since = addKey(monday, -CHECK_BACK), out = [];
    for (const date of [...raw.keys()].sort()) {
        if (date >= monday || date < since) continue;
        partsOf(date).forEach((part, index) => { if ((part.pattern || part.fromRota) && !part.checked) out.push({ date, index, part }); });
    }
    return out;
}

const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const list = a => a.length < 2 ? a[0] || "" : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
// "Thursdays", "Monday, Wednesday and Friday", "every other Thursday"
export function describeDays(p) {
    const days = [1, 2, 3, 4, 5, 6, 0].filter(d => (p.days || []).includes(d));
    const text = days.length === 7 ? "Every day" : days.length === 1 ? NAMES[days[0]] + "s" : list(days.map(d => NAMES[d].slice(0, 3)));
    return (p.every || 1) > 1 ? `${text}, every ${p.every} weeks` : `${text}, every week`;
}
