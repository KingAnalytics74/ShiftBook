// A small PDF writer for a table: A4 landscape, Helvetica, no library. Enough for a timesheet.
// Text is limited to what the PDF's built-in font can draw (Western European); other letters lose their marks or become "?".

// widths of the characters 32..126 in Helvetica, in thousandths of the text size
const W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333,
    556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const EXTRA = { "€": 128, "…": 133, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151 };

// text -> character codes the font knows
export function winAnsi(text) {
    const out = [];
    for (const ch of String(text ?? "").replace(/\s+/g, " ")) {
        const c = ch.codePointAt(0);
        if ((c >= 32 && c <= 126) || (c >= 160 && c <= 255)) out.push(c);
        else if (EXTRA[ch]) out.push(EXTRA[ch]);
        else {
            const plain = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
            const p = plain.codePointAt(0);
            out.push(p >= 32 && p <= 126 ? p : 63);
        }
    }
    return out;
}
export const textWidth = (text, size) => winAnsi(text).reduce((n, c) => n + (c >= 32 && c <= 126 ? W[c - 32] : 556), 0) * size / 1000;
// shorten with "…" until it fits
export function fit(text, size, width) {
    let s = String(text ?? "");
    if (textWidth(s, size) <= width) return s;
    while (s && textWidth(s + "…", size) > width) s = s.slice(0, -1);
    return s.trimEnd() + "…";
}
const literal = text => "(" + winAnsi(text).map(c => (c === 40 || c === 41 || c === 92 ? "\\" + String.fromCharCode(c) : c <= 126 ? String.fromCharCode(c) : "\\" + c.toString(8).padStart(3, "0"))).join("") + ")";

const PW = 842, PH = 595, M = 36, SIZE = 9, ROW = 16;
// cols: [{ label, width, right? }]; rows: arrays of cell text; totals: one row in bold; notes: lines under the table.
// Column widths are shares: they are stretched to fill the page. Returns the file's bytes.
export function tablePDF({ title, meta = [], cols, rows, totals = null, notes = [] }) {
    const scale = (PW - 2 * M) / cols.reduce((n, c) => n + c.width, 0), widths = cols.map(c => c.width * scale);
    const pages = [];
    let ops = [], y = 0;
    const text = (s, x, at, size = SIZE, bold = false) => ops.push(`BT /F${bold ? 2 : 1} ${size} Tf ${x.toFixed(2)} ${at.toFixed(2)} Td ${literal(s)} Tj ET`);
    const rule = (at, grey = 0.8) => ops.push(`${grey} G 0.6 w ${M} ${at.toFixed(2)} m ${PW - M} ${at.toFixed(2)} l S`);
    const line = (cells, bold) => {
        let x = M;
        cols.forEach((c, i) => {
            const s = fit(cells[i] ?? "", SIZE, widths[i] - 6);
            if (s) text(s, c.right ? x + widths[i] - 3 - textWidth(s, SIZE) * (bold ? 1.04 : 1) : x + 3, y, SIZE, bold);
            x += widths[i];
        });
        rule(y - 5); y -= ROW;
    };
    const head = () => { line(cols.map(c => c.label), true); };
    const newPage = first => {
        if (ops.length) pages.push(ops);
        ops = []; y = PH - M - 14;
        if (first) {
            text(title, M, y, 16, true); y -= 20;
            meta.forEach(m => { text(m, M, y, 10); y -= 14; });
            y -= 10;
        }
        head();
    };
    newPage(true);
    for (const r of rows) { if (y < M + 20) newPage(false); line(r, false); }
    if (totals) { if (y < M + 20) newPage(false); line(totals, true); }
    for (const n of notes) { if (y < M + 14) { pages.push(ops); ops = []; y = PH - M - 14; } y -= 2; text(n, M, y); y -= 12; }
    pages.push(ops);
    pages.forEach((p, i) => p.push(`BT /F1 8 Tf ${PW - M - 50} 20 Td (Page ${i + 1} of ${pages.length}) Tj ET`));

    const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"];
    const kids = [];
    for (const p of pages) {
        const body = p.join("\n"), n = objs.length + 1;
        kids.push(`${n} 0 R`);
        objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${n + 1} 0 R >>`);
        objs.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
    }
    objs[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
    // everything written is ASCII, so a character's position is its byte's position
    let out = "%PDF-1.4\n"; const at = [];
    objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map(n => String(n).padStart(10, "0") + " 00000 n \n").join("");
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new TextEncoder().encode(out);
}
