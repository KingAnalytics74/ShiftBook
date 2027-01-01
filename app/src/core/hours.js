import { ymd, parse, addDays } from "./dates.js";
import { dayParts, calcPart } from "./pay.js";
import { spanOf } from "./restCheck.js";

// ---- hours worked, for "Your hours" ----
// Paid hours: what the shift is paid by the hour (the day's hours less unpaid breaks, plus waking-night hours).
// Hours on duty: the whole time at work, from the start to the finish of each shift, sleep-ins and breaks included,
// which is what rest rules count. A shift with no times counts its paid hours (plus a sleep-in's own times, if any).
function dutyHours(p) {
    const sp = spanOf(p);
    if (sp) return (sp.en - sp.st) / 36e5;
    let h = Math.max(0, (Number(p.dayHours) || 0) - (Number(p.breakHrs) || 0)) + (Number(p.breakHrs) || 0) * (Number(p.dayHours) > 0 ? 1 : 0);
    if (p.wakingNight) h += Number(p.wakeHours) || 0;
    if (p.sleepIn && p.sleepStart && p.sleepEnd) { const s = spanOf({ date: p.date, start: p.sleepStart, end: p.sleepEnd }); if (s) h += (s.en - s.st) / 36e5; }
    return h;
}
const r1 = n => Math.round(n * 10) / 10;

// Hours between two dates (inclusive, "YYYY-MM-DD"), split into done (up to today) and still rostered (after today).
// shifts is a Map of date -> day (as the app keeps them); cfg is the settings (for rates it doesn't need here).
export function hoursBetween(shifts, fromKey, toKey, todayKey, cfg = {}) {
    const out = { paid: 0, duty: 0, shifts: 0, sleepIns: 0, wakingNights: 0, days: 0, rosteredPaid: 0, rosteredShifts: 0 };
    for (let d = parse(fromKey); ymd(d) <= toKey; d = addDays(d, 1)) {
        const key = ymd(d), day = shifts.get(key); if (!day) continue;
        const parts = dayParts(day); if (!parts.length) continue;
        const later = key > todayKey;
        let any = false;
        parts.forEach(p => {
            const paid = calcPart({ ...p, date: p.date || key }, { hourlyRate: 0, sleepInRate: 0, ...cfg }).net;
            if (later) { out.rosteredPaid += paid; out.rosteredShifts++; return; }
            out.paid += paid; out.duty += dutyHours({ ...p, date: p.date || key }); out.shifts++; any = true;
            if (p.sleepIn) out.sleepIns++; if (p.wakingNight) out.wakingNights++;
        });
        if (any) out.days++;
    }
    out.paid = r1(out.paid); out.duty = r1(out.duty); out.rosteredPaid = r1(out.rosteredPaid);
    return out;
}

// Monday of the week a date falls in
export const mondayOf = d => addDays(d, -((d.getDay() + 6) % 7));
