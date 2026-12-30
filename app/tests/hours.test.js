import test from "node:test";
import assert from "node:assert/strict";
import { hoursBetween, mondayOf } from "../src/core/hours.js";
import { ymd } from "../src/core/dates.js";

const cfg = { hourlyRate: 13, sleepInRate: 40 };

test("day + sleep-in: 10 paid hours, 24 hours on duty", () => {
  const m = new Map([["2026-12-28", { date: "2026-12-28", type: "Day", start: "08:00", end: "08:00", dayHours: 12, breakHrs: 2, sleepIn: true, dayEnd: "20:00", sleepStart: "20:00", sleepEnd: "08:00" }]]);
  const h = hoursBetween(m, "2026-12-28", "2027-01-03", "2026-12-30", cfg);
  assert.equal(h.paid, 10); assert.equal(h.duty, 24); assert.equal(h.sleepIns, 1); assert.equal(h.shifts, 1);
});

test("two shifts on one day, a waking night, and rostered shifts kept apart", () => {
  const m = new Map([
    ["2026-12-01", { date: "2026-12-01", start: "10:30", end: "12:30", dayHours: 2, breakHrs: 0, more: [{ date: "2026-12-01", start: "17:00", end: "20:00", dayHours: 3, breakHrs: 0 }] }],
    ["2026-12-02", { date: "2026-12-02", type: "Waking night", start: "20:00", end: "08:00", dayHours: 12, breakHrs: 0 }],
    ["2026-12-05", { date: "2026-12-05", start: "08:00", end: "20:00", dayHours: 12, breakHrs: 1 }]
  ]);
  const h = hoursBetween(m, "2026-12-01", "2026-12-07", "2026-12-03", cfg);
  assert.equal(h.paid, 17); assert.equal(h.duty, 17); assert.equal(h.shifts, 3); assert.equal(h.days, 2);
  assert.equal(h.rosteredPaid, 11); assert.equal(h.rosteredShifts, 1);
});

test("a shift without times counts its paid hours", () => {
  const m = new Map([["2026-12-01", { date: "2026-12-01", dayHours: 8, breakHrs: 0.5 }]]);
  const h = hoursBetween(m, "2026-12-01", "2026-12-01", "2026-12-31", cfg);
  assert.equal(h.paid, 7.5); assert.equal(h.duty, 8);
});

test("mondayOf", () => {
  assert.equal(ymd(mondayOf(new Date(2026, 11, 30))), "2026-12-28");
  assert.equal(ymd(mondayOf(new Date(2027, 0, 3))), "2026-12-28");
  assert.equal(ymd(mondayOf(new Date(2026, 11, 28))), "2026-12-28");
});
