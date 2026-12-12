import { deductions } from "./tax.js";
import { dayParts, calcPart } from "./pay.js";

// ---- more than one employer ----
// The main job is the person's usual rates (cfg.hourlyRate, cfg.sleepInRate) and their tax settings (money).
// Any other employer is in cfg.employers: { id, name, kind, rate, sleepRate, wakeRate, taxCode, pensionPct }.
// kind is the work done there: care (sleep-ins and waking nights have their own pay), factory, security or other (paid by the hour).
// A shift (or shift type) with `employer: "<id>"` belongs to that employer; no employer means the main job.
// A second job is usually taxed on BR (20% on every pound), so that is the default tax code.
export const MAIN = "main";
export const MAX_EMPLOYERS = 5;
export const KINDS = [{ id: "care", name: "Care or support" }, { id: "factory", name: "Factory or warehouse" }, { id: "security", name: "Security" }, { id: "other", name: "Other" }];
export const isCareKind = k => !k || k === "care";

export function others(cfg) {
    return (Array.isArray(cfg?.employers) ? cfg.employers : []).filter(e => e && e.id && e.id !== MAIN);
}
export const hasOthers = cfg => others(cfg).length > 0;
// Every employer, the main job first: [{ id, name, rate, sleepRate, ... }]
export function employerList(cfg) {
    return [{ id: MAIN, name: String(cfg?.mainEmployer || "").trim() || "Main job", rate: Number(cfg?.hourlyRate) || 0, sleepRate: Number(cfg?.sleepInRate) || 0 }, ...others(cfg)];
}
// The employer a shift belongs to; a shift naming an employer that was removed counts as the main job.
export function employerOf(s, cfg) {
    const id = s?.employer;
    return (id && id !== MAIN && others(cfg).find(e => e.id === id)) || null;
}
export const employerId = (s, cfg) => employerOf(s, cfg)?.id || MAIN;
export function employerName(id, cfg) {
    return (employerList(cfg).find(e => e.id === id) || employerList(cfg)[0]).name;
}
// The usual rates for a shift: its employer's, or the main job's.
export function usualRates(s, cfg) {
    const e = employerOf(s, cfg);
    const rate = e && Number(e.rate) > 0 ? Number(e.rate) : Number(cfg?.hourlyRate) || 0;
    return {
        rate,
        sleepRate: e && Number(e.sleepRate) > 0 ? Number(e.sleepRate) : Number(cfg?.sleepInRate) || 0,
        // a waking night is paid by the hour: the employer's waking-night rate, or its usual hourly rate
        wakeRate: e && Number(e.wakeRate) > 0 ? Number(e.wakeRate) : rate
    };
}
// Tidy one employer from the settings form.
export function cleanEmployer(e, i = 0) {
    const n = x => (Number(x) > 0 ? Math.round(Number(x) * 100) / 100 : null);
    const kind = KINDS.some(k => k.id === e?.kind) ? e.kind : "care", care = isCareKind(kind);
    return {
        id: String(e?.id || "").trim() || "e" + Date.now().toString(36) + i,
        name: String(e?.name || "").replace(/\s+/g, " ").trim().slice(0, 40) || `Employer ${i + 2}`,
        kind, rate: n(e?.rate), sleepRate: care ? n(e?.sleepRate) : null, wakeRate: care ? n(e?.wakeRate) : null,
        taxCode: String(e?.taxCode || "BR").toUpperCase().replace(/\s+/g, "").slice(0, 10) || "BR",
        pensionPct: Math.max(0, Math.min(100, Number(e?.pensionPct) || 0))
    };
}

// Pay, hours and shifts in a list of days (rows from summarise), split by employer: { id: { gross, hourly, sleep, net, shifts } }
export function byEmployer(rows, cfg) {
    const out = {};
    employerList(cfg).forEach(e => { out[e.id] = { id: e.id, name: e.name, gross: 0, hourly: 0, sleep: 0, net: 0, shifts: 0 }; });
    rows.forEach(r => {
        if (!r.s) return;
        dayParts(r.s).forEach(p => {
            const c = calcPart(p, cfg), x = out[employerId(p, cfg)];
            x.gross += c.hourly + c.sleep; x.hourly += c.hourly; x.sleep += c.sleep; x.net += c.net; x.shifts++;
        });
    });
    return out;
}

// Take-home for a month of pay from several employers: each employer runs its own payroll, so tax and NI are
// worked out on each job's pay separately. The main job uses the person's tax settings; another job uses its own
// tax code (BR if none) and pension %, with the same employment type and student loan plan.
export function deductionsSplit(byEmp, money) {
    const tot = { tax: 0, ni: 0, pension: 0, sl: 0, net: 0, jobs: [] };
    Object.values(byEmp).forEach(x => {
        if (!(x.gross > 0) && x.id !== MAIN) return;
        const mc = x.id === MAIN ? money : { ...money, taxCode: x.taxCode || "BR", pensionPct: x.pensionPct || 0 };
        const d = deductions(x.gross, mc);
        ["tax", "ni", "pension", "sl", "net"].forEach(k => { tot[k] += d[k]; });
        tot.jobs.push({ id: x.id, name: x.name, gross: x.gross, ...d });
    });
    return tot;
}
// The same, given the rows of a period and the settings.
export function periodDeductions(rows, cfg, money) {
    const be = byEmployer(rows, cfg);
    others(cfg).forEach(e => { if (be[e.id]) { be[e.id].taxCode = e.taxCode; be[e.id].pensionPct = e.pensionPct; } });
    return deductionsSplit(be, money);
}
