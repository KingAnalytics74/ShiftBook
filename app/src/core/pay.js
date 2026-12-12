import { ymd } from "./dates.js";
import { daysIn } from "./periods.js";

// PAY RULES: net hours = paid hours - break (+ waking night hours straight after, at its own rate or the shift's); pay = net hours x (the shift's own rate, or hourlyRate) + (sleepIn ? (the shift's own sleep-in pay, or sleepInRate) : 0)
// cfg is the user's settings ({ hourlyRate, sleepInRate }); todayStr is "YYYY-MM-DD".
// ---- more than one shift on a day ----
// A day is saved as one document: its first shift's fields, plus `more`: [shift, ...] for any other shifts that day
// (an early at one place and a late at another). Older days have no `more` and are just one shift.
export function dayParts(raw) {
    if (!raw) return [];
    const { more, parts, ...first } = raw;
    if (Array.isArray(parts) && parts.length) return parts;
    const extra = Array.isArray(more) ? more.filter(Boolean).map(x => ({ ...x, date: raw.date })) : [];
    return [first, ...extra];
}
const toMin = t => { const [a, b] = String(t || "").split(":").map(Number); return (a || 0) * 60 + (b || 0); };
// Sorts a day's shifts by start time; shifts without times keep their place at the end.
export const byStart = (a, b) => (a.start ? toMin(a.start) : 1e5) - (b.start ? toMin(b.start) : 1e5);
// What the rest of the app reads for a day: one shift-shaped object with the hours, breaks, fares and workplaces of
// every shift that day added together, from the first start to the last finish. `parts` keeps each shift for pay
// (each can have its own rate) and for the timesheet. A day with one shift comes back unchanged.
export function dayView(raw) {
    const parts = dayParts(raw);
    if (parts.length < 2) { if (!raw || !raw.more) return raw; const { more, ...one } = raw; return one; }
    const ps = [...parts].sort(byStart), sum = k => { let any = false, t = 0; ps.forEach(p => { if (p[k] != null && p[k] !== "") { any = true; t += Number(p[k]) || 0; } }); return any ? Math.round(t * 100) / 100 : null; };
    const timed = ps.filter(p => p.start && p.end);
    // the last finish: a shift that ends at or before it starts runs past midnight
    const endAbs = p => toMin(p.end) <= toMin(p.start) ? toMin(p.end) + 1440 : toMin(p.end);
    const last = timed.length ? timed.reduce((a, b) => (endAbs(b) > endAbs(a) ? b : a)) : null;
    const anyWake = ps.some(p => p.wakingNight);
    return {
        ...ps[0], parts: ps, date: raw.date,
        type: ps.map(p => p.type).filter(Boolean).join(" + ") || null,
        start: timed.length ? timed[0].start : null, end: last ? last.end : null,
        users: [...new Set(ps.flatMap(p => p.users || []))],
        sleepIn: ps.some(p => p.sleepIn), dayHours: sum("dayHours"), breakHrs: sum("breakHrs"), fare: sum("fare"),
        wakingNight: anyWake || undefined, wakeHours: anyWake ? sum("wakeHours") : undefined,
        notes: ps.map(p => p.notes).filter(Boolean).join(" · ")
    };
}

// One shift's pay. calc() below adds up every shift on the day.
// A shift for another employer (s.employer, see core/employers.js) uses that employer's usual rates.
function empRates(s, cfg) {
    const e = s && s.employer && s.employer !== "main" && Array.isArray(cfg.employers) ? cfg.employers.find(x => x && x.id === s.employer) : null;
    return { rate: e && Number(e.rate) > 0 ? Number(e.rate) : cfg.hourlyRate, sleep: e && Number(e.sleepRate) > 0 ? Number(e.sleepRate) : cfg.sleepInRate, wake: e && Number(e.wakeRate) > 0 ? Number(e.wakeRate) : null };
}
function calcOne(s, cfg) {
    const day = Number(s.dayHours) || 0, brk = Number(s.breakHrs) || 0;
    const dayNet = s.dayHours == null || s.dayHours === "" ? 0 : Math.max(0, day - brk);
    const usual = empRates(s, cfg);
    // a shift that is itself a waking night is paid at the employer's waking-night rate, if it has one
    const rate = Number(s.rate) > 0 ? Number(s.rate) : (usual.wake && /\bwaking\b/i.test(String(s.type || "")) ? usual.wake : usual.rate);
    // a waking night straight after the shift has its own hours and can have its own hourly rate
    const wake = s.wakingNight ? Math.max(0, Number(s.wakeHours) || 0) : 0, wakeRate = Number(s.wakeRate) > 0 ? Number(s.wakeRate) : usual.wake || rate;
    const net = dayNet + wake;
    const hourly = dayNet * rate + wake * wakeRate;
    const sleep = s.sleepIn ? (Number(s.sleepRate) > 0 ? Number(s.sleepRate) : usual.sleep) : 0;
    return { net, hourly, sleep };
}
// One shift on its own (not a whole day): { net, hourly, sleep }
export const calcPart = (s, cfg) => calcOne(s, cfg);
export function calc(s, cfg, todayStr) {
    const ps = dayParts(s); // a day saved with `more`, a day view with `parts`, or one shift
    let net = 0, hourly = 0, sleep = 0;
    ps.forEach(p => { const c = calcOne(p, cfg); net += c.net; hourly += c.hourly; sleep += c.sleep; });
    return { net, hourly, sleep, total: hourly + sleep, status: s.date > todayStr ? "Rostered" : "Worked" };
}

// A waking night is any shift logged with a type whose name says so ("Waking night", or the user's own "Waking nights").
export const isWakingNight = s => /\bwaking\b/i.test(String(s?.type || ""));

// shifts is a Map of "YYYY-MM-DD" -> a day (see dayView). Returns every day of the period plus totals; t.shifts counts each shift, so a day with two counts two.
export function summarise(p, shifts, cfg, todayStr) {
    const rows = daysIn(p).map(d => { const k = ymd(d); const s = shifts.get(k); return { date: d, key: k, s, c: s ? calc(s, cfg, todayStr) : null }; });
    const t = { gross: 0, hourly: 0, sleep: 0, net: 0, sleepIns: 0, wakingNights: 0, shifts: 0, worked: 0, rostered: 0, dayHours: 0, breaks: 0, fares: 0, fareShifts: 0 };
    rows.forEach(r => {
        if (!r.c) return;
        t.gross += r.c.total; t.hourly += r.c.hourly; t.sleep += r.c.sleep; t.net += r.c.net;
        if (r.c.status === "Worked") t.worked += r.c.total; else t.rostered += r.c.total;
        dayParts(r.s).forEach(p => {
            t.shifts++;
            t.dayHours += (Number(p.dayHours) || 0) + (p.wakingNight ? Number(p.wakeHours) || 0 : 0); t.breaks += Number(p.breakHrs) || 0;
            if (Number(p.fare) > 0) { t.fares += Number(p.fare); t.fareShifts++; }
            if (p.sleepIn) t.sleepIns++;
            if (isWakingNight(p) || (p.wakingNight && Number(p.wakeHours) > 0)) t.wakingNights++;
        });
    });
    const weeks = [];
    rows.forEach((r, i) => { const w = Math.floor(i / 7); weeks[w] ||= { from: r.date, to: r.date, hourly: 0, sleep: 0, shifts: 0, net: 0 }; weeks[w].to = r.date; if (r.c) { weeks[w].hourly += r.c.hourly; weeks[w].sleep += r.c.sleep; weeks[w].shifts += dayParts(r.s).length; weeks[w].net += r.c.net; } });
    const users = new Map();
    rows.forEach(r => { if (!r.s) return; dayParts(r.s).forEach(p => { const net = calcOne(p, cfg).net; (p.users || []).forEach(u => { const x = users.get(u) || { shifts: 0, sleeps: 0, net: 0 }; x.shifts++; if (p.sleepIn) x.sleeps++; x.net += net; users.set(u, x); }); }); });
    return { rows, t, weeks, users };
}