import test from "node:test";
import assert from "node:assert/strict";
import { tablePDF, winAnsi, fit, textWidth } from "../src/core/pdf.js";
import { rangeFor, rangeText } from "../src/core/range.js";
import { periodFor } from "../src/core/periods.js";

const opts = { today: "2026-12-14", periodFor: (d, k) => periodFor(d, k, 26) };

test("download ranges", () => {
    assert.equal(rangeText(rangeFor("view", opts)), "2026-11-26 to 2026-12-25");
    assert.equal(rangeText(rangeFor("view", { ...opts, offset: -2 })), "2026-09-26 to 2026-10-25");
    assert.equal(rangeText(rangeFor("last", opts)), "2026-10-26 to 2026-11-25");
    assert.equal(rangeText(rangeFor("3m", opts)), "2026-09-15 to 2026-12-14");
    assert.equal(rangeText(rangeFor("3m", { ...opts, today: "2026-05-31" })), "2026-03-01 to 2026-05-31");
    assert.equal(rangeText(rangeFor("tax", opts)), "2026-04-06 to 2026-12-14");
    assert.equal(rangeText(rangeFor("tax", { ...opts, today: "2027-04-05" })), "2026-04-06 to 2027-04-05");
    assert.equal(rangeText(rangeFor("custom", { ...opts, from: "2026-01-01", to: "2026-01-31" })), "2026-01-01 to 2026-01-31");
    assert.match(rangeFor("custom", { ...opts, from: "2026-02-01", to: "2026-01-01" }).error, /after/);
    assert.match(rangeFor("custom", opts).error, /both/);
});

test("pdf text: pounds, dashes, and letters the font can't draw", () => {
    assert.deepEqual(winAnsi("£–é"), [163, 150, 233]);
    assert.deepEqual(winAnsi("Ọpẹ 中"), [79, 112, 101, 32, 63]);
    assert.ok(textWidth(fit("A very long workplace name indeed", 9, 60), 9) <= 60);
    assert.equal(fit("Early", 9, 60), "Early");
});

test("pdf: pages, escaping and a cross-reference table that points at its objects", () => {
    const rows = Array.from({ length: 80 }, (_, i) => ["2026-12-" + (i % 28 + 1), "Night (bank) \\ cover", "£104.00"]);
    const bytes = tablePDF({ title: "Timesheet", meta: ["Ada"], cols: [{ label: "Date", width: 2 }, { label: "Shift", width: 3 }, { label: "Total", width: 1, right: true }], rows, totals: ["TOTAL", "", "£8,320.00"], notes: ["A note"] });
    const s = new TextDecoder("latin1").decode(bytes);
    assert.ok(s.startsWith("%PDF-1.4") && s.trimEnd().endsWith("%%EOF"));
    assert.match(s, /\/Count 3 /);
    assert.ok(s.includes("Night \\(bank\\) \\\\ cover"));
    assert.ok(s.includes("\\243104.00"));
    const xref = Number(s.match(/startxref\n(\d+)/)[1]);
    assert.ok(s.slice(xref).startsWith("xref"));
    [...s.slice(xref).matchAll(/(\d{10}) 00000 n/g)].forEach((m, i) => assert.ok(s.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)));
});
