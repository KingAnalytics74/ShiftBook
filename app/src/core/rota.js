// Reading a rota file, with no AI: calendar files (.ics), spreadsheets and CSV, laid out either as one row per shift
// or as a grid (one row per person, one column per day), and comparing what it says with the shifts already logged.
// Everything here is plain functions on text and arrays, so it can be tested without a screen.
import { ymd, parse, addDays } from "./dates.js";
import { toMin } from "./restCheck.js";

const pad = n => String(n).padStart(2, "0");
export const hhmm = (h, m = 0) => pad(h) + ":" + pad(m);
const clean = v => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();

// ---------- times ----------
// one time: "08:00", "8.30", "0800", "8am", "4:30pm", "16h30". A bare hour ("8") only counts inside a range.
export function parseTime(text, { bare = false } = {}) {
    // spreadsheet times: a Date (the time of day, in UTC) or a fraction of a day
    if (text instanceof Date) return isNaN(text) ? null : hhmm(text.getUTCHours(), text.getUTCMinutes());
    if (typeof text === "number") { if (!(text >= 0 && text < 1)) return null; const m = Math.round(text * 1440) % 1440; return hhmm(Math.floor(m / 60), m % 60); }
    const s = clean(text).toLowerCase().replace(/\.$/, "");
    let m = s.match(/^(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a|p)?$/);
    if (!m) { m = s.match(/^(\d{2})(\d{2})$/); if (m) m = [s, m[1], m[2], undefined]; }
    if (!m) return null;
    let h = Number(m[1]); const mi = m[2] == null ? 0 : Number(m[2]), ap = m[3] ? m[3][0] : "";
    if (m[2] == null && !ap && !bare) return null;
    if (mi > 59) return null;
    if (ap) { if (h < 1 || h > 12) return null; h = (h % 12) + (ap === "p" ? 12 : 0); }
    else if (h === 24 && mi === 0) h = 0;
    else if (h > 23) return null;
    return hhmm(h, mi);
}
const T = "(\\d{1,2}(?:[:.h]\\d{2})?\\s*(?:am|pm)?|\\d{4})";
const RANGE = new RegExp(T + "\\s*(?:-|–|—|to|until|till)\\s*" + T, "gi");
// every "start-finish" in a cell: "07:00-15:00", "7am - 3pm", "0700-1500", "8-4"
export function parseRanges(text) {
    const s = clean(text), out = [];
    for (const m of s.matchAll(RANGE)) {
        const a = parseTime(m[1], { bare: true }); let b = parseTime(m[2], { bare: true });
        if (!a || !b) continue;
        // "8-4": a finish at or before the start, with no am or pm written, means the afternoon
        if (!/[ap]m/i.test(m[2]) && /^\d{1,2}$/.test(m[2].trim()) && Number(m[2]) <= 12 && toMin(b) <= toMin(a) && Number(m[2]) !== 0) b = hhmm(Number(m[2]) + 12, 0);
        if (a === b) continue;
        out.push({ start: a, end: b });
    }
    return out;
}

// ---------- dates ----------
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = w => MONTHS.indexOf(String(w).toLowerCase().slice(0, 3)) + 1;
const real = (y, m, d) => { const x = new Date(y, m - 1, d); return x.getFullYear() === y && x.getMonth() === m - 1 && x.getDate() === d ? ymd(x) : null; };
// no year written: the year that puts the date nearest to today
function nearYear(m, d, today) {
    const ty = parse(today).getFullYear(); let best = null, gap = Infinity;
    for (const y of [ty - 1, ty, ty + 1]) { const k = real(y, m, d); if (!k) continue; const g = Math.abs(parse(k) - parse(today)); if (g < gap) { gap = g; best = k; } }
    return best;
}
const fullYear = y => (y < 100 ? 2000 + y : y);
const WD = "(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*";
// a date in a cell: ISO, 07/12/2026, 7/12/26, 07/12 (no year), "7 Dec", "Mon 7th December 2026", "Dec 7", a Date, or an Excel date number
export function parseDate(v, today) {
    if (v instanceof Date) {
        if (isNaN(v)) return null;
        const utc = v.getUTCHours() === 0 && v.getUTCMinutes() === 0; // spreadsheet dates come back as midnight UTC
        return real(utc ? v.getUTCFullYear() : v.getFullYear(), (utc ? v.getUTCMonth() : v.getMonth()) + 1, utc ? v.getUTCDate() : v.getDate());
    }
    if (typeof v === "number") {
        if (!(v >= 36000 && v <= 80000)) return null; // 1998 to 2118
        return parseDate(new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5), today);
    }
    let s = clean(v).toLowerCase(); if (!s) return null;
    s = s.replace(new RegExp("^" + WD + "[\\s,.\\-]*"), "").replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/,/g, " ").replace(/\s+/g, " ").trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[t ].*)?$/);
    if (m) return real(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/);
    if (m) return real(fullYear(+m[3]), +m[2], +m[1]);
    m = s.match(/^(\d{1,2})[/.\-](\d{1,2})$/);
    if (m && +m[2] <= 12) return nearYear(+m[2], +m[1], today);
    m = s.match(/^(\d{1,2})[ \-/]([a-z]{3,9})\.?(?:[ \-/](\d{2}|\d{4}))?$/);
    if (m && monthOf(m[2]) > 0) return m[3] ? real(fullYear(+m[3]), monthOf(m[2]), +m[1]) : nearYear(monthOf(m[2]), +m[1], today);
    m = s.match(/^([a-z]{3,9})\.? (\d{1,2})(?: (\d{2}|\d{4}))?$/);
    if (m && monthOf(m[1]) > 0) return m[3] ? real(fullYear(+m[3]), monthOf(m[1]), +m[2]) : nearYear(monthOf(m[1]), +m[2], today);
    return null;
}

// ---------- CSV ----------
export function parseCSV(text, maxRows = 5000) {
    let t = String(text).replace(/^﻿/, "");
    const first = t.split(/\r?\n/).slice(0, 5).join("\n"), count = c => (first.match(new RegExp(c === "\t" ? "\t" : "\\" + c, "g")) || []).length;
    const delim = [",", ";", "\t", "|"].map(c => [c, count(c)]).sort((a, b) => b[1] - a[1])[0];
    const d = delim[1] ? delim[0] : ",";
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < t.length && rows.length < maxRows; i++) {
        const c = t[i];
        if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
        else if (c === '"' && !cell) q = true;
        else if (c === d) { row.push(cell.trim()); cell = ""; }
        else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cell.trim()); rows.push(row); row = []; cell = ""; }
        else cell += c;
    }
    if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
    return rows.filter(r => r.some(x => x !== ""));
}

// ---------- calendar files (.ics) ----------
const unesc = s => String(s || "").replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");
function icsProp(line) {
    let q = false, i = 0;
    for (; i < line.length; i++) { const c = line[i]; if (c === '"') q = !q; else if (c === ":" && !q) break; }
    if (i >= line.length) return null;
    const [name, ...ps] = line.slice(0, i).split(";"), params = {};
    ps.forEach(p => { const [k, v] = p.split("="); params[k.toUpperCase()] = (v || "").replace(/"/g, ""); });
    return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}
// "20261207T080000Z" (UTC, shown in local time), "20261207T080000" (as written), or a whole day
function icsWhen(p) {
    if (!p) return null;
    const m = p.value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
    if (!m) return null;
    if (m[4] == null || p.params.VALUE === "DATE") return { allDay: true, date: real(+m[1], +m[2], +m[3]) };
    const d = m[7] ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])) : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    return { allDay: false, at: d };
}
const hm = d => hhmm(d.getHours(), d.getMinutes());
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
export function parseICS(text, { from, to }) {
    const lines = String(text).replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
    const raw = []; let cur = null;
    for (const l of lines) { if (l.trim() === "BEGIN:VEVENT") cur = []; else if (l.trim() === "END:VEVENT") { if (cur) raw.push(cur); cur = null; } else if (cur) cur.push(l); }
    const notes = { allDay: 0, cancelled: 0, unsupported: 0, long: 0 }, out = [], skip = new Set(), overrides = [];
    const get = (props, n) => props.filter(p => p.name === n);
    const evs = raw.map(ls => { const props = ls.map(icsProp).filter(Boolean); const one = n => (get(props, n)[0] || {}).value; return { props, uid: one("UID") || "", title: unesc(one("SUMMARY")), place: unesc(one("LOCATION")), status: (one("STATUS") || "").toUpperCase() }; });
    // an edited or cancelled single day of a repeating event
    for (const e of evs) {
        const rid = icsWhen(get(e.props, "RECURRENCE-ID")[0]);
        if (rid) { const k = e.uid + "|" + (rid.allDay ? rid.date : ymd(rid.at)); skip.add(k); }
    }
    for (const e of evs) {
        const rid = get(e.props, "RECURRENCE-ID")[0];
        if (e.status === "CANCELLED") { notes.cancelled++; continue; }
        const s = icsWhen(get(e.props, "DTSTART")[0]);
        if (!s) continue;
        if (s.allDay) { notes.allDay++; continue; }
        const de = icsWhen(get(e.props, "DTEND")[0]), dur = (get(e.props, "DURATION")[0] || {}).value;
        let end = de && !de.allDay ? de.at : null;
        if (!end && dur) { const d = dur.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/); if (d) end = new Date(s.at.getTime() + ((+d[1] || 0) * 1440 + (+d[2] || 0) * 60 + (+d[3] || 0)) * 6e4); }
        if (!end) continue;
        const mins = Math.round((end - s.at) / 6e4);
        if (mins <= 0 || mins > 1440) { notes.long++; continue; }
        const base = { start: hm(s.at), end: hm(end), title: e.title, place: e.place };
        const rule = (get(e.props, "RRULE")[0] || {}).value;
        if (!rule || rid) { const date = ymd(s.at); if (date >= from && date <= to) out.push({ date, ...base }); continue; }
        // repeating: daily or weekly, with an interval, days, a count or an end date
        const r = Object.fromEntries(rule.split(";").map(x => x.split("=")));
        if (!["DAILY", "WEEKLY"].includes(r.FREQ) || r.BYMONTHDAY || r.BYSETPOS || r.BYWEEKNO || r.BYYEARDAY) { notes.unsupported++; const date = ymd(s.at); if (date >= from && date <= to) out.push({ date, ...base }); continue; }
        const step = Math.max(1, Number(r.INTERVAL) || 1), count = Number(r.COUNT) || Infinity;
        const until = r.UNTIL ? (icsWhen({ value: r.UNTIL, params: {} }) || {}) : null, untilKey = until ? (until.allDay ? until.date : ymd(until.at)) : "9999-12-31";
        const days = r.FREQ === "WEEKLY" ? (r.BYDAY ? r.BYDAY.split(",").map(x => DAYS.indexOf(x.slice(-2))).filter(x => x >= 0) : [s.at.getDay()]) : null;
        const ex = new Set(get(e.props, "EXDATE").flatMap(p => p.value.split(",").map(v => icsWhen({ value: v, params: p.params })).filter(Boolean).map(w => (w.allDay ? w.date : ymd(w.at)))));
        const start0 = ymd(s.at), mon0 = ymd(addDays(parse(start0), -((parse(start0).getDay() + 6) % 7)));
        let n = 0;
        for (let k = start0, i = 0; k <= to && k <= untilKey && n < count && i < 4000; k = ymd(addDays(parse(k), 1)), i++) {
            const dow = parse(k).getDay();
            const hit = r.FREQ === "DAILY" ? Math.round((parse(k) - parse(start0)) / 864e5) % step === 0
                : days.includes(dow) && Math.round((parse(ymd(addDays(parse(k), -((dow + 6) % 7)))) - parse(mon0)) / (7 * 864e5)) % step === 0;
            if (!hit) continue;
            n++;
            if (k < from || ex.has(k) || skip.has(e.uid + "|" + k)) continue;
            out.push({ date: k, ...base });
        }
    }
    out.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    return { events: out, notes };
}

// ---------- which layout is this table? ----------
const dateCells = (row, today) => row.reduce((n, c) => n + (parseDate(c, today) ? 1 : 0), 0);
// one row per shift ("list") or one row per person with a column for each day ("grid")
export function detectLayout(rows, today) {
    let gridMax = 0, listMax = 0;
    const head = rows.slice(0, 60);
    head.forEach(r => { gridMax = Math.max(gridMax, dateCells(r, today)); });
    const width = Math.max(0, ...head.map(r => r.length));
    for (let c = 0; c < width; c++) listMax = Math.max(listMax, head.reduce((n, r) => n + (parseDate(r[c], today) ? 1 : 0), 0));
    return gridMax >= 5 && gridMax >= listMax ? "grid" : "list";
}

// ---------- list layout ----------
const HEADS = {
    date: /^(date|day|shift date|work date|start date|dates)$/, start: /^(start|starts|start time|from|begin|time in|in|clock in|shift start)$/,
    end: /^(end|ends|finish|finishes|end time|finish time|to|until|time out|out|clock out|shift end)$/,
    range: /^(time|times|hours|shift time|shift times|working hours|duty times)$/, who: /^(name|staff|staff name|employee|carer|worker|person|team member|resource|assignee)$/,
    type: /^(shift|shift type|type|code|duty|role|position|pattern)$/, place: /^(location|site|place|where|venue|house|service|unit|ward)$/
};
// the header row and which column is which, guessed from the names and from what's in the columns
export function guessList(rows, today) {
    const cols = { date: -1, start: -1, end: -1, range: -1, who: -1, type: -1, place: -1 };
    let headerRow = -1, best = 0;
    rows.slice(0, 12).forEach((r, i) => { const n = r.filter(c => Object.values(HEADS).some(re => re.test(clean(c).toLowerCase()))).length; if (n > best) { best = n; headerRow = i; } });
    const body = rows.slice(headerRow + 1, headerRow + 41), width = Math.max(0, ...rows.slice(0, 40).map(r => r.length));
    if (headerRow >= 0) rows[headerRow].forEach((c, i) => { const h = clean(c).toLowerCase(); for (const k of Object.keys(cols)) if (cols[k] < 0 && HEADS[k].test(h)) { cols[k] = i; break; } });
    const share = (i, f) => { const cells = body.map(r => r[i]).filter(c => clean(c) !== ""); return cells.length ? cells.filter(f).length / cells.length : 0; };
    for (let i = 0; i < width; i++) {
        if (Object.values(cols).includes(i)) continue;
        if (cols.date < 0 && share(i, c => !!parseDate(c, today)) > 0.7) cols.date = i;
        else if (cols.range < 0 && cols.start < 0 && share(i, c => parseRanges(c).length > 0) > 0.7) cols.range = i;
        else if (share(i, c => !!parseTime(c)) > 0.7) { if (cols.start < 0) cols.start = i; else if (cols.end < 0) cols.end = i; }
    }
    // "Shift" over times is the time range; "Shift" over codes is the shift type
    if (cols.type >= 0 && cols.range < 0 && share(cols.type, c => parseRanges(c).length > 0) > 0.7) { cols.range = cols.type; cols.type = -1; }
    if (cols.range >= 0 && cols.start < 0 && share(cols.range, c => parseRanges(c).length > 0) < 0.3 && share(cols.range, c => !!clean(c)) > 0) { cols.type = cols.type < 0 ? cols.range : cols.type; cols.range = -1; }
    return { headerRow, cols };
}
// shifts from a list: { date, start?, end?, code?, who?, place? }. A row with a date and a code but no times is a code to explain.
export function listShifts(rows, { headerRow, cols }, today) {
    const out = [];
    for (let i = headerRow + 1; i < rows.length; i++) {
        const r = rows[i], date = cols.date >= 0 ? parseDate(r[cols.date], today) : null; if (!date) continue;
        const who = cols.who >= 0 ? clean(r[cols.who]) : "", place = cols.place >= 0 ? clean(r[cols.place]) : "", code = cols.type >= 0 ? clean(r[cols.type]) : "";
        let ranges = cols.range >= 0 ? parseRanges(r[cols.range]) : [];
        if (!ranges.length && cols.start >= 0 && cols.end >= 0) { const a = parseTime(r[cols.start]), b = parseTime(r[cols.end]); if (a && b && a !== b) ranges = [{ start: a, end: b }]; }
        if (ranges.length) ranges.forEach(x => out.push({ date, ...x, code, who, place }));
        else if (code && !isOff(code)) out.push({ date, code, who, place });
    }
    return out;
}

// ---------- grid layout ----------
const OFF = /^(off|day off|d\/o|do|r\/d|rd|rest|rest day|x|-+|–|—|\.|n\/a|na|nil|none|leave|al|a\/l|annual leave|hol|holiday|sick|s\/l|sl|ph|bh|bank holiday|bank hol|unavailable|n\/a)$/i;
export const isOff = s => !clean(s) || OFF.test(clean(s));
const WEEKDAYS = /^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?$/i;

// every block of a grid: the date headers, and the people under them. Two header rows (days, then dates) work too.
export function gridInfo(rows, today) {
    const heads = [];
    rows.forEach((r, i) => {
        const dates = [];
        r.forEach((c, col) => { const d = parseDate(c, today); if (d) dates.push({ col, date: d }); });
        if (dates.length >= 5) heads.push({ row: i, dates });
    });
    // day numbers under a month title ("December 2026" over 1 2 3 ...)
    if (!heads.length) rows.forEach((r, i) => {
        const nums = r.map((c, col) => ({ col, n: typeof c === "number" ? c : /^\d{1,2}$/.test(clean(c)) ? Number(clean(c)) : NaN })).filter(x => x.n >= 1 && x.n <= 31);
        if (nums.length < 5) return;
        let title = ""; for (let k = Math.max(0, i - 6); k <= i; k++) for (const c of rows[k]) if (/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{4})?/i.test(clean(c)) && !/^\d{1,2}$/.test(clean(c))) title = clean(c);
        const m = title.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{4})?/i); if (!m) return;
        const ty = parse(today).getFullYear(); let y = m[2] ? +m[2] : ty, mo = monthOf(m[1]), prev = 0; const dates = [];
        for (const x of nums) { if (x.n < prev) { mo++; if (mo > 12) { mo = 1; y++; } } prev = x.n; const d = real(y, mo, x.n); if (d) dates.push({ col: x.col, date: d }); }
        if (dates.length >= 5) heads.push({ row: i, dates });
    });
    const firstCol = heads.length ? Math.min(...heads.map(h => h.dates[0].col)) : 0;
    const blocks = heads.map((h, k) => ({ ...h, end: k + 1 < heads.length ? heads[k + 1].row : rows.length }));
    // the name column: the one left of the dates with the most text under the first header
    let nameCol = 0, most = -1;
    if (blocks.length) for (let c = 0; c < firstCol; c++) { const n = rows.slice(blocks[0].row + 1, blocks[0].end).filter(r => clean(r[c]) && !WEEKDAYS.test(clean(r[c]))).length; if (n > most) { most = n; nameCol = c; } }
    const people = new Map();
    for (const b of blocks) for (let i = b.row + 1; i < b.end; i++) {
        const r = rows[i], label = clean(r[nameCol]); if (!label || WEEKDAYS.test(label) || parseDate(label, today) || /^(total|totals|notes?|key|legend)$/i.test(label)) continue;
        if (!b.dates.some(d => clean(r[d.col]))) continue;
        if (!people.has(label)) people.set(label, []);
        people.get(label).push({ row: i, block: b });
    }
    return { blocks, nameCol, people: [...people.keys()], rowsOf: label => people.get(label) || [] };
}
// one person's days: { date, start?, end?, code? }. Several times in a cell make several shifts.
export function gridShifts(rows, info, label) {
    const out = [];
    for (const { row, block } of info.rowsOf(label)) for (const { col, date } of block.dates) {
        const cell = rows[row][col], s = typeof cell === "number" || cell instanceof Date ? "" : clean(cell);
        if (!s || isOff(s)) continue;
        const ranges = parseRanges(s);
        if (ranges.length) ranges.forEach(x => out.push({ date, ...x }));
        else out.push({ date, code: s.toUpperCase().slice(0, 30) });
    }
    return out;
}
// the distinct codes among shifts that have no times, with how many days each covers
export function codesIn(items) {
    const m = new Map(); items.filter(x => x.code && !x.start).forEach(x => m.set(x.code, (m.get(x.code) || 0) + 1));
    return [...m].map(([code, days]) => ({ code, days })).sort((a, b) => b.days - a.days);
}
// give coded days their times: map[code] = { start, end, type? } or "off"; days with an unexplained code are left out and counted
export function applyCodes(items, map) {
    const out = []; let unmapped = 0;
    for (const x of items) {
        if (x.start) { out.push(x); continue; }
        const m = map[x.code];
        if (m === "off") continue;
        if (m && m.start && m.end) out.push({ ...x, start: m.start, end: m.end, type: m.type || x.type }); else unmapped++;
    }
    return { shifts: out, unmapped };
}

// ---------- comparing with what's logged ----------
const same = (a, b) => a.start === b.start && a.end === b.end;
const mins = (a, b) => { let m = toMin(b) - toMin(a); if (m <= 0) m += 1440; return m; };
export const overlaps = (a, b) => {
    if (!a.start || !b.start || !a.end || !b.end) return true; // without times, the same day is the best guess
    const s1 = toMin(a.start), e1 = s1 + mins(a.start, a.end), s2 = toMin(b.start), e2 = s2 + mins(b.start, b.end);
    return s1 < e2 && s2 < e1 || s1 < e2 - 1440 && s2 - 1440 < e1 || s1 + 1440 < e2 && s2 < e1 + 1440;
};
// rota: [{ date, start, end, ... }]; partsOf(date): the shifts logged that day; cover: { from, to }, the dates the rota speaks for.
// Returns rows { kind: "match" | "new" | "differs" | "missing", date, rota?, logged?, index? } (index: which of the day's logged shifts).
export function compareRota(rota, partsOf, cover) {
    const out = [], byDate = new Map();
    rota.forEach(x => { if (!byDate.has(x.date)) byDate.set(x.date, []); byDate.get(x.date).push(x); });
    const dates = new Set(byDate.keys());
    // logged days inside the rota's dates still count when the rota has nothing on them: those shifts aren't on it
    for (let k = cover.from; k <= cover.to; k = ymd(addDays(parse(k), 1))) if (partsOf(k).length) dates.add(k);
    for (const date of [...dates].sort()) {
        const rs = [...(byDate.get(date) || [])].sort((a, b) => a.start.localeCompare(b.start)), logged = partsOf(date).map((p, index) => ({ p, index })), used = new Set(), left = [];
        for (const r of rs) {
            const hit = logged.find(l => !used.has(l.index) && l.p.start && same(l.p, r));
            if (hit) { used.add(hit.index); out.push({ kind: "match", date, rota: r, logged: hit.p, index: hit.index }); } else left.push(r);
        }
        for (const r of left) {
            const hit = logged.find(l => !used.has(l.index) && overlaps(l.p, r));
            if (hit) { used.add(hit.index); out.push({ kind: "differs", date, rota: r, logged: hit.p, index: hit.index }); } else out.push({ kind: "new", date, rota: r });
        }
        logged.filter(l => !used.has(l.index)).forEach(l => out.push({ kind: "missing", date, logged: l.p, index: l.index }));
    }
    return out;
}
