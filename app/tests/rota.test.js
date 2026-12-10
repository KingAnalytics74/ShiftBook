import test from "node:test";
import assert from "node:assert/strict";
import { parseTime, parseRanges, parseDate, parseCSV, parseICS, detectLayout, guessList, listShifts, gridInfo, gridShifts, codesIn, applyCodes, compareRota } from "../src/core/rota.js";

const TODAY = "2026-12-09";

test("times in the shapes rotas use", () => {
    assert.equal(parseTime("08:00"), "08:00");
    assert.equal(parseTime("8.30"), "08:30");
    assert.equal(parseTime("0800"), "08:00");
    assert.equal(parseTime("4:30pm"), "16:30");
    assert.equal(parseTime("8am"), "08:00");
    assert.equal(parseTime("12am"), "00:00");
    assert.equal(parseTime("12pm"), "12:00");
    assert.equal(parseTime("8"), null);
    assert.equal(parseTime("25:00"), null);
    assert.equal(parseTime("nope"), null);
    assert.equal(parseTime(new Date(Date.UTC(1899, 11, 30, 8, 30))), "08:30");
    assert.equal(parseTime(0.5), "12:00");
    assert.equal(parseTime(1.5), null);
});

test("ranges: several in one cell, and 8-4 means the afternoon", () => {
    assert.deepEqual(parseRanges("07:00-15:00"), [{ start: "07:00", end: "15:00" }]);
    assert.deepEqual(parseRanges("7am - 3pm"), [{ start: "07:00", end: "15:00" }]);
    assert.deepEqual(parseRanges("0700-1500"), [{ start: "07:00", end: "15:00" }]);
    assert.deepEqual(parseRanges("8-4"), [{ start: "08:00", end: "16:00" }]);
    assert.deepEqual(parseRanges("22:00 - 06:00"), [{ start: "22:00", end: "06:00" }]);
    assert.equal(parseRanges("07:00-11:00 / 17:00-21:00").length, 2);
    assert.deepEqual(parseRanges("Late"), []);
});

test("dates in the shapes rotas use", () => {
    assert.equal(parseDate("2026-12-07", TODAY), "2026-12-07");
    assert.equal(parseDate("07/12/2026", TODAY), "2026-12-07");
    assert.equal(parseDate("7/12/26", TODAY), "2026-12-07");
    assert.equal(parseDate("07/12", TODAY), "2026-12-07");
    assert.equal(parseDate("Mon 7th December 2026", TODAY), "2026-12-07");
    assert.equal(parseDate("7 Dec", TODAY), "2026-12-07");
    assert.equal(parseDate("Dec 7", TODAY), "2026-12-07");
    assert.equal(parseDate("31 Dec", "2027-01-02"), "2026-12-31");
    assert.equal(parseDate("31/02/2026", TODAY), null);
    assert.equal(parseDate("hello", TODAY), null);
    assert.equal(parseDate(new Date(Date.UTC(2026, 11, 7)), TODAY), "2026-12-07");
    assert.equal(parseDate(46363, TODAY), "2026-12-07");
    assert.equal(parseDate(12, TODAY), null);
});

test("CSV: quotes, semicolons, blank lines", () => {
    assert.deepEqual(parseCSV('a,b\n"x, y","say ""hi"""\n\n'), [["a", "b"], ["x, y", 'say "hi"']]);
    assert.deepEqual(parseCSV("a;b\r\n1;2"), [["a", "b"], ["1", "2"]]);
});

test("ICS: one-off, UTC, all-day, cancelled", () => {
    const ics = [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", "UID:1", "SUMMARY:Early", "DTSTART:20261207T080000", "DTEND:20261207T160000", "END:VEVENT",
        "BEGIN:VEVENT", "UID:2", "SUMMARY:Holiday", "DTSTART;VALUE=DATE:20261208", "END:VEVENT",
        "BEGIN:VEVENT", "UID:3", "SUMMARY:Gone", "STATUS:CANCELLED", "DTSTART:20261209T080000", "DTEND:20261209T160000", "END:VEVENT",
        "END:VCALENDAR"
    ].join("\r\n");
    const r = parseICS(ics, { from: "2026-12-01", to: "2026-12-31" });
    assert.deepEqual(r.events.map(e => [e.date, e.start, e.end, e.title]), [["2026-12-07", "08:00", "16:00", "Early"]]);
    assert.equal(r.notes.allDay, 1);
    assert.equal(r.notes.cancelled, 1);
});

test("ICS: weekly repeat with days, an exception and an edited day", () => {
    const ics = [
        "BEGIN:VEVENT", "UID:w", "SUMMARY:Thu", "DTSTART:20261203T080000", "DTEND:20261203T100000", "RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=4", "EXDATE:20261210T080000", "END:VEVENT",
        "BEGIN:VEVENT", "UID:w", "SUMMARY:Thu moved", "RECURRENCE-ID:20261217T080000", "DTSTART:20261217T090000", "DTEND:20261217T110000", "END:VEVENT"
    ].join("\n");
    const r = parseICS(ics, { from: "2026-12-01", to: "2027-01-31" });
    assert.deepEqual(r.events.map(e => e.date + " " + e.start), ["2026-12-03 08:00", "2026-12-17 09:00", "2026-12-24 08:00"]);
});

test("ICS: folded lines and an overnight shift", () => {
    const ics = "BEGIN:VEVENT\nUID:n\nSUMMARY:Night\n  shift\nDTSTART:20261207T220000\nDTEND:20261208T060000\nEND:VEVENT";
    const r = parseICS(ics, { from: "2026-12-01", to: "2026-12-31" });
    assert.equal(r.events.length, 1);
    assert.deepEqual([r.events[0].start, r.events[0].end], ["22:00", "06:00"]);
    assert.match(r.events[0].title, /Night/);
});

const LIST = [
    ["Name", "Date", "Start", "Finish", "Location"],
    ["Ada", "07/12/2026", "08:00", "16:00", "Oak House"],
    ["Bo", "07/12/2026", "09:00", "17:00", "Oak House"],
    ["Ada", "09/12/2026", "22:00", "06:00", "Oak House"]
];
test("list layout is detected and read", () => {
    assert.equal(detectLayout(LIST, TODAY), "list");
    const g = guessList(LIST, TODAY);
    assert.equal(g.headerRow, 0);
    assert.deepEqual([g.cols.date, g.cols.start, g.cols.end, g.cols.who], [1, 2, 3, 0]);
    const s = listShifts(LIST, g, TODAY).filter(x => x.who === "Ada");
    assert.deepEqual(s.map(x => [x.date, x.start, x.end]), [["2026-12-07", "08:00", "16:00"], ["2026-12-09", "22:00", "06:00"]]);
});

test("list layout without headings still finds the columns", () => {
    const rows = Array.from({ length: 8 }, (_, i) => ["0" + (i + 1) + "/12/2026", "8am - 4pm"]);
    const g = guessList(rows, TODAY);
    assert.equal(g.cols.date, 0);
    assert.equal(g.cols.range, 1);
    assert.equal(listShifts(rows, g, TODAY).length, 8);
});

const GRID = [
    ["Rota w/c 7 Dec", "", "", "", "", "", "", ""],
    ["Name", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    ["", "07/12", "08/12", "09/12", "10/12", "11/12", "12/12", "13/12"],
    ["Ada", "8-4", "OFF", "E", "08:00-10:00", "", "L", "N"],
    ["Bo", "OFF", "8-4", "8-4", "", "", "", ""]
];
test("grid layout: two header rows, one person, times and codes", () => {
    assert.equal(detectLayout(GRID, TODAY), "grid");
    const info = gridInfo(GRID, TODAY);
    assert.deepEqual(info.people, ["Ada", "Bo"]);
    const s = gridShifts(GRID, info, "Ada");
    assert.deepEqual(s.map(x => x.date + (x.start ? " " + x.start + "-" + x.end : " " + x.code)), [
        "2026-12-07 08:00-16:00", "2026-12-09 E", "2026-12-10 08:00-10:00", "2026-12-12 L", "2026-12-13 N"]);
    assert.deepEqual(codesIn(s).map(c => c.code).sort(), ["E", "L", "N"]);
});

test("grid layout: several blocks (one per week) fold into one person", () => {
    const rows = [
        ["Name", "07/12", "08/12", "09/12", "10/12", "11/12"],
        ["Ada", "8-4", "8-4", "", "", ""],
        ["Name", "14/12", "15/12", "16/12", "17/12", "18/12"],
        ["Ada", "", "", "9-5", "9-5", ""]
    ];
    const info = gridInfo(rows, TODAY);
    assert.deepEqual(gridShifts(rows, info, "Ada").map(x => x.date), ["2026-12-07", "2026-12-08", "2026-12-16", "2026-12-17"]);
});

test("grid layout: day numbers under a month title", () => {
    const rows = [["December 2026"], ["Name", 1, 2, 3, 4, 5], ["Ada", "8-4", "", "8-4", "", ""]];
    const info = gridInfo(rows, TODAY);
    assert.deepEqual(gridShifts(rows, info, "Ada").map(x => x.date), ["2026-12-01", "2026-12-03"]);
});

test("codes: apply times, off, and count the unexplained", () => {
    const items = [{ date: "2026-12-09", code: "E" }, { date: "2026-12-10", code: "L" }, { date: "2026-12-11", code: "X1" }, { date: "2026-12-12", start: "08:00", end: "10:00" }];
    const r = applyCodes(items, { E: { start: "07:00", end: "15:00" }, L: "off" });
    assert.equal(r.unmapped, 1);
    assert.deepEqual(r.shifts.map(x => [x.date, x.start]), [["2026-12-09", "07:00"], ["2026-12-12", "08:00"]]);
});

test("compare: match, differs, new and missing", () => {
    const logged = {
        "2026-12-07": [{ start: "08:00", end: "16:00" }],
        "2026-12-08": [{ start: "09:00", end: "17:00" }],
        "2026-12-10": [{ start: "08:00", end: "12:00" }]
    };
    const rota = [
        { date: "2026-12-07", start: "08:00", end: "16:00" },
        { date: "2026-12-08", start: "10:00", end: "18:00" },
        { date: "2026-12-09", start: "08:00", end: "16:00" }
    ];
    const r = compareRota(rota, d => logged[d] || [], { from: "2026-12-07", to: "2026-12-10" });
    assert.deepEqual(r.map(x => x.date.slice(8) + x.kind), ["07match", "08differs", "09new", "10missing"]);
});

test("compare: two shifts in a day pair up independently", () => {
    const logged = [{ start: "07:00", end: "11:00" }, { start: "17:00", end: "21:00" }];
    const rota = [{ date: "2026-12-07", start: "17:00", end: "21:00" }, { date: "2026-12-07", start: "07:00", end: "11:00" }];
    const r = compareRota(rota, () => logged, { from: "2026-12-07", to: "2026-12-07" });
    assert.deepEqual(r.map(x => x.kind), ["match", "match"]);
});
