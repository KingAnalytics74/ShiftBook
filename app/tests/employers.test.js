import test from "node:test";
import assert from "node:assert/strict";
import { calc, summarise } from "../src/core/pay.js";
import { employerList, employerOf, usualRates, cleanEmployer, byEmployer, deductionsSplit, periodDeductions, hasOthers } from "../src/core/employers.js";
import { deductions } from "../src/core/tax.js";
import { periodFor } from "../src/core/periods.js";

const cfg = { hourlyRate: 13, sleepInRate: 40, mainEmployer: "Home Care Ltd", employers: [{ id: "b", name: "Agency B", rate: 13.5, sleepRate: 50, taxCode: "BR" }] };
const money = { employment: "paye", taxCode: "1257L", pensionPct: 5, studentLoan: "" };

test("no other employers: one main job, nothing changes", () => {
  const c = { hourlyRate: 13, sleepInRate: 40 };
  assert.equal(hasOthers(c), false);
  assert.deepEqual(employerList(c).map(e => e.name), ["Main job"]);
  assert.equal(calc({ date: "2026-12-01", dayHours: 8, breakHrs: 0 }, c, "2026-12-31").total, 104);
});

test("a shift for another employer is paid at that employer's rates", () => {
  const s = { date: "2026-12-01", employer: "b", dayHours: 8, breakHrs: 0, sleepIn: true };
  assert.equal(calc(s, cfg, "2026-12-31").total, 8 * 13.5 + 50);
  assert.equal(calc({ ...s, employer: undefined }, cfg, "2026-12-31").total, 8 * 13 + 40);
  // the shift's own rate still wins
  assert.equal(calc({ ...s, rate: 15, sleepRate: 45 }, cfg, "2026-12-31").total, 8 * 15 + 45);
});

test("a removed employer falls back to the main job", () => {
  assert.equal(employerOf({ employer: "gone" }, cfg), null);
  assert.deepEqual(usualRates({ employer: "gone" }, cfg), { rate: 13, sleepRate: 40, wakeRate: 13 });
  assert.equal(calc({ date: "2026-12-01", employer: "gone", dayHours: 2, breakHrs: 0 }, cfg, "2026-12-31").total, 26);
});

test("cleanEmployer tidies names, rates and defaults the tax code to BR", () => {
  const e = cleanEmployer({ name: "  Agency   C ", rate: "12.345", sleepRate: "", taxCode: "" }, 1);
  assert.equal(e.name, "Agency C"); assert.equal(e.rate, 12.35); assert.equal(e.sleepRate, null); assert.equal(e.taxCode, "BR");
  assert.ok(e.id);
});

test("pay splits by employer, including two shifts on one day", () => {
  const shifts = new Map([
    ["2026-12-01", { date: "2026-12-01", dayHours: 8, breakHrs: 0, more: [{ employer: "b", dayHours: 3, breakHrs: 0 }] }],
    ["2026-12-02", { date: "2026-12-02", employer: "b", dayHours: 10, breakHrs: 0 }]
  ]);
  const sm = summarise(periodFor(new Date(2026, 11, 1), 0, 26), shifts, cfg, "2026-12-31");
  const be = byEmployer(sm.rows, cfg);
  assert.equal(be.main.gross, 104); assert.equal(be.main.shifts, 1); assert.equal(be.main.name, "Home Care Ltd");
  assert.equal(be.b.gross, 13 * 13.5); assert.equal(be.b.shifts, 2);
  assert.equal(sm.t.gross, be.main.gross + be.b.gross);
});

test("each job is taxed on its own: the second job on BR, NI per job", () => {
  const split = deductionsSplit({ main: { id: "main", gross: 1500 }, b: { id: "b", gross: 500, taxCode: "BR" } }, money);
  const a = deductions(1500, money), b = deductions(500, { ...money, taxCode: "BR", pensionPct: 0 });
  assert.equal(Math.round(split.tax * 100), Math.round((a.tax + b.tax) * 100));
  assert.equal(b.tax, 100);  // 20% of every pound
  assert.equal(b.ni, 0);     // under the NI threshold for that job
  assert.equal(Math.round(split.net * 100), Math.round((a.net + b.net) * 100));
  assert.equal(split.jobs.length, 2);
});

test("periodDeductions with only the main job equals the old single-job maths", () => {
  const c = { hourlyRate: 13, sleepInRate: 40 };
  const shifts = new Map([["2026-12-01", { date: "2026-12-01", dayHours: 100, breakHrs: 0 }]]);
  const sm = summarise(periodFor(new Date(2026, 11, 1), 0, 26), shifts, c, "2026-12-31");
  const d = periodDeductions(sm.rows, c, money), one = deductions(1300, money);
  assert.equal(Math.round(d.net * 100), Math.round(one.net * 100));
});

test("an employer's waking-night rate pays waking nights; factory and security work has no sleep-in pay", () => {
  const c = { hourlyRate: 13, sleepInRate: 40, employers: [{ id: "w", name: "Care Co", kind: "care", rate: 12, wakeRate: 14, sleepRate: 45 }] };
  // a waking night straight after a day shift
  assert.equal(calc({ date: "2026-12-01", employer: "w", dayHours: 8, breakHrs: 0, wakingNight: true, wakeHours: 10 }, c, "2026-12-31").total, 8 * 12 + 10 * 14);
  // a shift that is itself a waking night
  assert.equal(calc({ date: "2026-12-01", employer: "w", type: "Waking night", dayHours: 10, breakHrs: 0 }, c, "2026-12-31").total, 140);
  // no waking-night rate: the hourly rate
  assert.equal(usualRates({ employer: "w" }, { ...c, employers: [{ id: "w", rate: 12 }] }).wakeRate, 12);
  const f = cleanEmployer({ name: "Gate Security", kind: "security", rate: 12.6, sleepRate: 50, wakeRate: 14 });
  assert.equal(f.kind, "security"); assert.equal(f.sleepRate, null); assert.equal(f.wakeRate, null);
  assert.equal(cleanEmployer({ kind: "nonsense" }).kind, "care");
});
