// src/core/repeat.js: repeating shifts
import { test } from "node:test";
import assert from "node:assert/strict";
import { repeatDates, fillRepeats, withoutRepeat, toCheck, clashes, mondayOf, describeDays, addKey } from "../src/core/repeat.js";

// 2026-12-08 is a Tuesday; 2026-12-10 a Thursday
const TODAY = "2026-12-08";
const thu = extra => ({ id: "p1", days: [4], every: 1, from: "2026-12-10", until: null, skip: [], filled: null, shift: { start: "08:00", end: "10:00", dayHours: 2 }, ...extra });
const store = (m = new Map()) => ({ raw: m, partsOf: d => m.get(d) || [] });
const run = (p, s = store(), onHoliday) => fillRepeats([p], { today: TODAY, partsOf: s.partsOf, onHoliday });

test("weekly and fortnightly dates, with an end date", () => {
    assert.deepEqual(repeatDates(thu(), TODAY, "2026-12-31"), ["2026-12-10", "2026-12-17", "2026-12-24", "2026-12-31"]);
    assert.deepEqual(repeatDates(thu({ every: 2 }), TODAY, "2027-01-08"), ["2026-12-10", "2026-12-24", "2027-01-07"]);
    assert.deepEqual(repeatDates(thu({ until: "2026-12-17" }), TODAY, "2027-01-08"), ["2026-12-10", "2026-12-17"]);
});

test("every 2 weeks counts whole weeks, even when the first day ticked is earlier in the week", () => {
    const p = thu({ days: [1, 4], every: 2 }); // Mon and Thu, starting on a Thursday
    assert.deepEqual(repeatDates(p, TODAY, "2026-12-31"), ["2026-12-10", "2026-12-21", "2026-12-24"]);
});

test("fills 8 weeks ahead once, then only what's new", () => {
    const first = run(thu());
    assert.equal(first.added.length, 8);
    assert.equal(first.added[0].date, "2026-12-10");
    assert.equal(first.added.at(-1).date, "2027-01-28");
    assert.equal(first.days.get("2026-12-10")[0].pattern, "p1");
    const again = fillRepeats(first.patterns, { today: TODAY, partsOf: () => [] });
    assert.equal(again.added.length, 0, "a deleted shift isn't put back");
    const later = fillRepeats(first.patterns, { today: "2026-12-15", partsOf: () => [] });
    assert.deepEqual(later.added.map(a => a.date), ["2027-02-04"]);
});

test("leaves out holidays, removed days and clashes, but shares a day when the times don't overlap", () => {
    const s = store(new Map([["2026-12-17", [{ start: "09:00", end: "17:00" }]], ["2026-12-24", [{ start: "14:00", end: "22:00" }]]]));
    const r = run(thu({ skip: ["2026-12-31"] }), s, d => d === "2026-12-10");
    assert.deepEqual(r.skipped.slice(0, 3).map(x => [x.date, x.why]), [["2026-12-10", "holiday"], ["2026-12-17", "clash"], ["2026-12-31", "removed"]]);
    assert.equal(r.days.get("2026-12-24").length, 2);
});

test("a night shift the evening before counts as a clash", () => {
    const s = store(new Map([["2026-12-09", [{ start: "22:00", end: "09:00" }]]]));
    assert.equal(clashes({ start: "08:00", end: "10:00" }, "2026-12-10", s.partsOf), true);
    assert.equal(clashes({ start: "09:00", end: "11:00" }, "2026-12-10", s.partsOf), false);
});

test("without times, any shift that day is a clash", () => {
    const s = store(new Map([["2026-12-10", [{ dayHours: 4 }]]]));
    assert.equal(clashes({ start: "18:00", end: "20:00" }, "2026-12-10", s.partsOf), true);
    assert.equal(clashes({ dayHours: 2 }, "2026-12-17", s.partsOf), false);
});

test("a start in the past fills back to it and doesn't ask about those again; paused adds nothing", () => {
    const r = run(thu({ from: "2026-11-26" }));
    assert.deepEqual(r.added.slice(0, 2).map(a => [a.date, a.part.checked]), [["2026-11-26", true], ["2026-12-03", true]]);
    assert.equal(r.added[2].part.checked, undefined);
    assert.equal(run(thu({ paused: true })).added.length, 0);
});

test("changing a pattern takes off only its own shifts from the date on", () => {
    const m = new Map([
        ["2026-12-03", [{ pattern: "p1" }]],
        ["2026-12-10", [{ pattern: "p1" }, { start: "14:00" }]],
        ["2026-12-17", [{ pattern: "p1" }]],
        ["2026-12-24", [{ start: "08:00" }]],
    ]);
    const s = store(m), out = withoutRepeat("p1", TODAY, m, s.partsOf);
    assert.deepEqual([...out.keys()], ["2026-12-10", "2026-12-17"]);
    assert.equal(out.get("2026-12-10").length, 1);
    assert.equal(out.get("2026-12-17").length, 0);
});

test("asks about last week's unconfirmed repeats, not this week's", () => {
    assert.equal(mondayOf(TODAY), "2026-12-07");
    const m = new Map([
        [addKey(TODAY, -60), [{ pattern: "p1" }]],
        ["2026-12-03", [{ pattern: "p1" }]],
        ["2026-12-04", [{ pattern: "p1", checked: true }]],
        ["2026-12-05", [{ start: "08:00" }]],
        ["2026-12-07", [{ pattern: "p1" }]],
        ["2026-12-02", [{ fromRota: true }]],
        ["2026-12-01", [{ fromRota: true, checked: true }]],
    ]);
    assert.deepEqual(toCheck(m, TODAY, store(m).partsOf).map(x => x.date), ["2026-12-02", "2026-12-03"]);
});

test("describes the days in words", () => {
    assert.equal(describeDays(thu()), "Thursdays, every week");
    assert.equal(describeDays(thu({ days: [5, 1, 3], every: 2 })), "Mon, Wed and Fri, every 2 weeks");
});
