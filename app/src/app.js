/* Shiftbuck app logic. Built from the Shiftbuck for Carers edition: every path lives under data/users/<signed-in user id>/ */
/*
 * Shiftbuck — personal shift log, pay and budget app.
 *
 * MULTI-USER EDITION: every path below lives under the viewer's private subtree data/users/<id>/
 * DATA MODEL (artifact db)
 *   main          {name, role, hourlyRate, sleepInRate, periodStartDay, serviceUsers[] (workplace labels; key kept for old data), busFare, workType, workDescription (what they typed about their job), shiftTypes[]}
 *                 shiftTypes[]: {name, paid: hours|sleep|both, start, end, hours?, breakHrs, rate?}
 *   money         {employment: "paye"|"self", taxCode: "1257L"|"BR", pensionPct, studentLoan, pots[]}
 *                 pot = {id, name, mode: "pct"|"fixed", value, kind: "need"|"want"|"save"}
 *   main/shifts/<YYYY-MM-DD>  {date, type?, start?, end?, users[], sleepIn, dayHours|null, breakHrs|null, rate?, fare|null, notes, jotformId?, updatedAt}
 *                 fare = bus fare the carer paid to get to and from that shift (£); never on the employer timesheet
 *   main/spend/<periodStart>  {<potId>: amountSpent, ...}
 *
 * PAY RULES   net hours = paid hours − break; pay = net hours × (shift rate or hourlyRate) + (sleepIn ? sleepInRate : 0)
 * PERIODS     run from periodStartDay of one month to the day before it next month
 * TAX         monthly estimate, 2026/27 rUK rates (see R below) — not a payslip
 * SYNC        none in this edition (no Jotform)
 */

import { pad, ymd, parse, addDays } from "./core/dates.js";
import { periodFor as periodForCore, daysIn } from "./core/periods.js";
import { calc as calcCore, summarise as summariseCore, dayParts, dayView, byStart } from "./core/pay.js";
import { REST, hasDayHrs, worked, isNight, restDay as restDayCore, restNow, BACK_ON_TRACK_DAYS, overlapOf, spanOf } from "./core/restCheck.js";
import { parseTaxCode, deductions } from "./core/tax.js";
import { MAIN, MAX_EMPLOYERS, others as otherEmps, hasOthers, employerList, employerOf, employerId, employerName, usualRates, cleanEmployer, byEmployer, periodDeductions } from "./core/employers.js";
import { forecast as forecastCore, shiftKind } from "./core/forecast.js";
import { parseCSV, parseICS, detectLayout, guessList, listShifts, gridInfo, gridShifts, codesIn, applyCodes, compareRota, overlaps } from "./core/rota.js";
import { HORIZON, addKey, repeatDates, fillRepeats, withoutRepeat, toCheck, describeDays } from "./core/repeat.js";
import { holidaySummary, rolledUp, bankHolidaysIn, leaveYear, isAnnual, normalWeek, payEstimate, rotaHours, statusOf, kindOf } from "./core/holiday.js";
import { resolveArea } from "./core/areas.js";
import { FIXED_SHIFTS, checkShiftName, paidFor, workKind } from "./core/shiftNames.js";
import { mountAreaPicker } from "./area-picker.js";
import "./timepicker.js";
import { dragSheet, swipeTabs, swipePages } from "./fluid.js";
import { createPay } from "./support-pay.js";
import "./datepicker.js";
import "./scene.js";


(() => {
  if (!document.documentElement.lang) document.documentElement.lang = "en-GB";
  const DEFAULTS = { name: "", role: "Support Worker", hourlyRate: 13, sleepInRate: 40, periodStartDay: 26, serviceUsers: [], busFare: 0, pattern: { dayStart: "08:00", dayHours: 12, breakHrs: 2, sleepStart: "20:00", sleepEnd: "08:00" } };
  // Shift pattern for the one-tap shift types: day 08:00–20:00 (12 hours, 2 hours unpaid break), sleep-in 20:00–08:00.
  const pat = () => ({ ...DEFAULTS.pattern, ...(state.cfg.pattern || {}) });
  // Charts are drawn at the width they're shown at, so their labels stay the size of the text around them
  // (a fixed 640-wide drawing shrank them to 6px on a phone and blew them up to 18px on a desktop).
  // A hidden chart has no width yet: it uses the fallback, and is drawn again when it's shown (see the ResizeObserver at boot).
  // A day's saved shifts (see dayParts in core/pay.js), and the document that saves them: the first shift's fields
  // plus `more` for the others, sorted by start time. Writes always go through buildDay, never through a day view.
  const partsOf = date => dayParts(state.raw.get(date));
  function buildDay(parts) {
    const ps = parts.map(({ more, parts: _p, ...p }) => p).sort(byStart), [first, ...rest] = ps;
    const doc = { ...first, updatedAt: new Date().toISOString() };
    if (rest.length) doc.more = rest.map(({ date, ...p }) => p);
    return doc;
  }
  const chartW = (sel, min, fallback) => {
    const el = document.querySelector(sel), w = el ? el.clientWidth : 0;
    if (el) el.dataset.w = w;
    return w ? Math.max(min, Math.round(w)) : fallback;
  };
  // Shift types: any start and finish time, including nights past midnight.
  // paid: "hours" = paid by the hour, "sleep" = sleep-in only (flat rate), "both" = paid hours then a sleep-in.
  const TYPE_LIB = {
    care: [
      { name: "Early", paid: "hours", start: "07:00", end: "15:00", breakHrs: 0.5 },
      { name: "Late", paid: "hours", start: "14:00", end: "22:00", breakHrs: 0.5 },
      { name: "Long day", paid: "hours", start: "08:00", end: "20:00", breakHrs: 2 },
      { name: "Night", paid: "hours", start: "22:00", end: "07:00", breakHrs: 0 },
      { name: "Waking night", paid: "hours", start: "20:00", end: "08:00", breakHrs: 0 },
      { name: "Sleep-in", paid: "sleep", start: "20:00", end: "08:00", breakHrs: 0 },
      { name: "Day + sleep-in", paid: "both", start: "08:00", end: "08:00", hours: 12, breakHrs: 2 }
    ],
    other: [
      { name: "Early", paid: "hours", start: "06:00", end: "14:00", breakHrs: 0.5 },
      { name: "Late", paid: "hours", start: "14:00", end: "22:00", breakHrs: 0.5 },
      { name: "Night", paid: "hours", start: "22:00", end: "06:00", breakHrs: 0.5 },
      { name: "Long day", paid: "hours", start: "07:00", end: "19:00", breakHrs: 1 },
      { name: "Long night", paid: "hours", start: "19:00", end: "07:00", breakHrs: 1 },
      { name: "Twilight", paid: "hours", start: "17:00", end: "22:00", breakHrs: 0 }
    ]
  };
  const toMin = t => { const [a, b] = String(t || "0:0").split(":").map(Number); return a * 60 + (b || 0); };
  // hours from start to finish; a finish at or before the start is the next day
  const spanHrs = (a, b) => { if (!a || !b) return 0; let m = toMin(b) - toMin(a); if (m <= 0) m += 1440; return Math.round(m / 15) / 4; };
  const typeHours = t => t.paid === "sleep" ? null : t.paid === "both" ? (Number(t.hours) || 0) : spanHrs(t.start, t.end);
  const isCare = () => (state.cfg.workType || "care") === "care";
  function shiftTypes() {
    if (Array.isArray(state.cfg.shiftTypes) && state.cfg.shiftTypes.length) return state.cfg.shiftTypes;
    const P = pat();
    return [
      { name: "Day", paid: "hours", start: P.dayStart, end: addHrs(P.dayStart, P.dayHours), breakHrs: P.breakHrs },
      { name: "Sleep-in", paid: "sleep", start: P.sleepStart, end: P.sleepEnd, breakHrs: 0 },
      { name: "Day + sleep-in", paid: "both", start: P.dayStart, end: P.sleepEnd, hours: P.dayHours, breakHrs: P.breakHrs },
      { name: "Waking night", paid: "hours", start: P.sleepStart, end: P.sleepEnd, breakHrs: 0 }
    ];
  }
  const addHrs = (hhmm, h) => { const [a, b] = hhmm.split(":").map(Number), m = ((a * 60 + b + Math.round(h * 60)) % 1440 + 1440) % 1440; return pad(Math.floor(m / 60)) + ":" + pad(m % 60); };
  const $ = s => document.querySelector(s);
  const gbp = n => "£" + (Math.round(n * 100) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const hrs = n => (Math.round(n * 10) / 10).toLocaleString("en-GB", { maximumFractionDigits: 1 });
  const fmt = (d, o) => d.toLocaleDateString("en-GB", o);
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const todayStr = ymd(new Date());

  const state = { cfg: { ...DEFAULTS }, shifts: new Map(), raw: new Map(), slot: 0, loaded: false, offset: 0, view: "overview", db: null, mcp: null, downloads: null, canWrite: true, editing: null, form: { users: new Set(), sleep: false, type: null } };

  // Repeating shifts: the saved patterns, and the Repeat choice in the log form (edit = the pattern being changed)
  state.rota = { patterns: [] }; state.checkOff = new Set();
  const rp = { every: 0, days: new Set(), touched: false, edit: null };
  // the rota being read (see "rota import" below); cleared whenever the person leaves that screen
  const rt = { step: "pick", file: "", sheets: [], sheet: 0, rows: [], layout: "list", cols: null, info: null, who: "", codes: {}, codeKey: "", items: [], cmp: [], pick: new Set(), notes: null, from: "overview", co: "main" };

  // ---------- periods & pay (logic lives in ./core/) ----------
  // The company filter (beside the pay period): "all", MAIN or another company's id. Home, Stats and the timesheet show
  // only that company's shifts and use its pay month. Rest warnings and holiday always look at every shift.
  state.coView = (() => { try { return localStorage.getItem("sb.co") || "all"; } catch (e) { return "all"; } })();
  const coViewId = () => (state.coView !== "all" && hasOthers(state.cfg) && employerList(state.cfg).some(e => e.id === state.coView) ? state.coView : "all");
  const coStartDay = () => { const id = coViewId(), co = id !== "all" && id !== MAIN ? employerOf({ employer: id }, state.cfg) : null; return co && Number(co.periodStartDay) ? Number(co.periodStartDay) : state.cfg.periodStartDay; };
  const periodFor = (d, k = 0) => periodForCore(d, k, coStartDay());
  const periodForMain = (d, k = 0) => periodForCore(d, k, state.cfg.periodStartDay);
  const curPeriod = () => periodFor(new Date(), state.offset);
  const calc = s => calcCore(s, state.cfg, todayStr);
  const viewShifts = () => (coViewId() === "all" ? state.shifts : shiftsFor(coViewId()));
  const summarise = p => summariseCore(p, viewShifts(), state.cfg, todayStr);
  // Take-home for a pay period: one job uses the person's tax settings; with other employers each job is taxed on its own
  const periodDed = sm => (hasOthers(state.cfg) ? periodDeductions(sm.rows, state.cfg, state.money) : deductions(sm.t.gross, state.money));
  // The name of another employer for a shift, to show beside it ("" for the main job, or when there's only one job)
  const empTag = s => { const e = hasOthers(state.cfg) && employerOf(s, state.cfg); return e ? e.name : ""; };
  // Only one employer's shifts (for its own timesheet): a copy of the shifts with the other jobs' shifts left out
  function shiftsFor(id) {
    const m = new Map();
    state.shifts.forEach((v, k) => { const ps = dayParts(v).filter(x => employerId(x, state.cfg) === id); if (ps.length) m.set(k, ps.length > 1 ? dayView({ ...ps[0], more: ps.slice(1) }) : ps[0]); });
    return m;
  }

  // ---------- render ----------
  // Charts animate in when they are first seen, or when the period changes: not when they redraw for a resize or a save.
  // A chart drawn while its view is hidden keeps the class, so it plays when the view opens (display:none restarts CSS animations).
  // A chart that was hidden is redrawn by the ResizeObserver as soon as it gets a width, so a redraw just after a screen opens still animates.
  let animNext = true, animAt = 0;
  const animSoon = () => { animAt = performance.now(); };
  function motion(el) { if (!el) return; el.classList.add("chartmo"); el.classList.toggle("anim", animNext || !!el.closest("[hidden]") || performance.now() - animAt < 600); }
  function render() {
    const p = curPeriod();
    const sm = summarise(p);
    $("#who").textContent = [state.cfg.name, state.cfg.role].filter(Boolean).join(" · ") || "Support Worker";
    renderCoFilter();
    $("#periodLabel").innerHTML = `${fmt(p.start, { day: "numeric", month: "short" })} – ${fmt(p.end, { day: "numeric", month: "short", year: "numeric" })}<small>${state.offset === 0 ? "Current pay period" : state.offset < 0 ? Math.abs(state.offset) + " period" + (state.offset < -1 ? "s" : "") + " ago" : "Upcoming"}${coViewId() !== "all" ? ` · ${esc(employerName(coViewId(), state.cfg))}` : ""}</small>`;
    renderOverview(p, sm); renderSheet(p, sm); renderMoney(p, sm); renderForecast(); renderRecent(sm); renderProfile(); renderHello(sm); renderHoliday(); renderCheck(); renderRepeats();
    animNext = false; landTry(); landWatch();
  }

  // Profile: who you are, this pay period at a glance, and everything saved about you.
  function renderCoFilter() {
    const box = $("#coFilter"), on = hasOthers(state.cfg); box.hidden = !on; if (!on) return;
    const cur = coViewId();
    box.innerHTML = [{ id: "all", name: "All companies" }, ...employerList(state.cfg)].map(e => `<button type="button" data-cov="${esc(e.id)}" aria-pressed="${cur === e.id}">${esc(e.name)}</button>`).join("");
  }
  $("#coFilter").addEventListener("click", e => {
    const b = e.target.closest("[data-cov]"); if (!b || b.dataset.cov === coViewId()) return;
    state.coView = b.dataset.cov; try { localStorage.setItem("sb.co", state.coView); } catch (e2) { }
    state.offset = 0; animSoon(); render();
    track.event("company_filter", { view: b.dataset.cov === "all" ? "all" : b.dataset.cov === MAIN ? "main" : "other" });
  });
  function renderProfile() {
    const c = state.cfg, name = (c.name || "").trim(), p0 = periodFor(new Date(), 0), t = summarise(p0).t;
    $("#pfAvatar").textContent = (name[0] || "S").toUpperCase();
    $("#pfName").textContent = name || "Your name"; $("#pfRole").textContent = c.role || "Support Worker";
    $("#pfPeriod").textContent = `${fmt(p0.start, { day: "numeric", month: "short" })} – ${fmt(p0.end, { day: "numeric", month: "short", year: "numeric" })}`;
    $("#pfGross").textContent = gbp(t.gross); $("#pfShifts").textContent = t.shifts; $("#pfHours").textContent = hrs(t.net); $("#pfSleeps").textContent = t.sleepIns;
    let n = 0, h = 0, g = 0, first = "";
    state.shifts.forEach((s, k) => { if (k > todayStr) return; const x = calc(s); n++; h += x.net; g += x.total; if (!first || k < first) first = k; });
    $("#pfAll").textContent = n ? `Since ${fmt(new Date(first + "T12:00:00"), { day: "numeric", month: "short", year: "numeric" })}: ${n} shift${n === 1 ? "" : "s"}, ${hrs(h)} paid hours, ${gbp(g)} before tax.` : "Once you log shifts, your totals since you started show here.";
    // Holiday lives here and on Home now, not in the tab bar
    let hol = ""; try { const hs = holSummary(); hol = `${hrsTxt(hs.left)} left`; } catch (e) { }
    $("#pfHol").textContent = hol;
    renderSupport();
  }

  // A shift's times for lists: a day shift with a sleep-in or waking night after it is stored with end = the end of
  // the whole thing (often 08:00 next day) and dayEnd = the day part's finish. Show "08:00–20:00 + sleep-in", not
  // "08:00–08:00", which reads like a 24-hour shift.
  function timesText(s) {
    if (!s || !s.start || !s.end) return "";
    if (s.dayEnd && s.wakingNight) return `${s.start}–${s.dayEnd} + waking night${s.wakeStart && s.wakeEnd ? ` ${s.wakeStart}–${s.wakeEnd}` : ""}`;
    if (s.dayEnd && s.sleepIn) return `${s.start}–${s.dayEnd} + sleep-in`;
    return `${s.start}–${s.end}`;
  }

  // Small motions that show what changed (all skipped when "Reduce animations" is on, or the device asks for less motion).
  // A new shift "lands": the Save button turns into a tick, then on Home the pay figure counts up from the old total to
  // the new one, a "+£143" chip pops out and floats away with a few sparks, and the shift's day lands on the calendar
  // (when it's scrolled into view) and in Recent shifts. A rest card that turns amber or red pulses twice.
  const calmNow = () => (window.SBCalm ? window.SBCalm() : matchMedia("(prefers-reduced-motion: reduce)").matches);
  const nap = ms => new Promise(r => setTimeout(r, ms));
  // the Save button's tick; resolves when it's time to move on. The button's own label comes back when the form next opens.
  async function saveTick(btn) {
    if (!btn || calmNow()) return;
    btn.classList.add("saved");
    btn.innerHTML = `<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><span>Saved</span>`;
    await nap(560);
  }
  function saveTickReset(btn, label) { if (!btn) return; btn.classList.remove("saved"); if (label) btn.textContent = label; }
  // what to play on Home once it shows the new figure: { date, amount, from, at }
  // from: Home's pay total before saving (read it before the save, because the saved shift can re-render it straight away)
  function landSet(date, amount, before) {
    if (calmNow()) { state.landed = null; return; }
    const p = curPeriod(), d = parse(date);
    state.landed = { date, amount, from: d >= p.start && d <= p.end && Number.isFinite(before) ? before : null, at: Date.now() };
  }
  function landTry() {
    const L = state.landed; if (!L || state.view !== "overview" || !state.loaded) return;
    if (Date.now() - L.at > 6000) { state.landed = null; return; }
    // the save can reach Home before the new figure does: wait for the render that has it
    if (L.from !== null && L.amount && state.lastGross === L.from) return;
    state.landed = null;
    landPlay(L);
  }
  function landPlay(L) {
    const big = $("#gross"), hero = big && big.closest(".hero");
    if (hero && L.from !== null && L.amount > 0) {
      // the old figure shows at once and the count starts once Home has slid in. While it counts, renders update the
      // target (big.dataset.to) instead of the figure, so a second render can't cut it short.
      const from = Math.max(0, L.from);
      big.dataset.hold = "1"; big.dataset.to = String(state.lastGross); big.textContent = gbp(from);
      let t0 = 0;
      const step = () => {
        const to = Number(big.dataset.to), k = Math.min(1, Math.max(0, performance.now() - t0) / 1000), e = 1 - Math.pow(1 - k, 4);
        big.textContent = gbp(k < 1 ? from + (to - from) * e : to);
        if (k < 1) requestAnimationFrame(step); else { delete big.dataset.hold; big.classList.remove("settle"); void big.offsetWidth; big.classList.add("settle"); }
      };
      setTimeout(() => { t0 = performance.now(); requestAnimationFrame(step); landHero(hero, L); }, LAND_WAIT);
    }
    landMark(L.date);
  }
  const LAND_WAIT = 320;
  // a sweep of light across the pay card, and "+£143" popping out with sparks, then floating off
  function landHero(hero, L) {
    hero.classList.remove("landing"); void hero.offsetWidth; hero.classList.add("landing");
    setTimeout(() => hero.classList.remove("landing"), 1400);
    const chip = document.createElement("span"); chip.className = "landchip num"; chip.setAttribute("aria-hidden", "true");
    chip.innerHTML = `<b>+${gbp(L.amount)}</b>` + Array.from({ length: 10 }, (_, i) => {
      const a = (i / 10) * Math.PI * 2 + 0.3, r = 26 + (i % 3) * 9;
      return `<i style="--dx:${(Math.cos(a) * r).toFixed(1)}px;--dy:${(Math.sin(a) * r).toFixed(1)}px;--dl:${120 + (i % 4) * 25}ms"></i>`;
    }).join("");
    hero.appendChild(chip); setTimeout(() => chip.remove(), 1900);
  }
  // the day on the calendar and the row in Recent shifts land when they're on screen, within a few seconds of saving.
  // Home can render again meanwhile and replace them, so render() calls landWatch() to watch the new ones.
  let landM = null, landIO = null;
  function landMark(date) { landM = { date, until: Date.now() + 8000, done: new Set() }; landWatch(); }
  function landWatch() {
    if (landIO) { landIO.disconnect(); landIO = null; }
    if (!landM || Date.now() > landM.until || !("IntersectionObserver" in window)) { landM = null; return; }
    const M = landM, els = ["cal", "recent"].filter(k => !M.done.has(k)).map(k => document.querySelector(`#${k} button[data-date="${M.date}"]`)).filter(Boolean);
    if (!els.length) return;
    const io = landIO = new IntersectionObserver(es => es.forEach(en => {
      if (!en.isIntersecting || landM !== M) return;
      const el = en.target, k = el.closest("#cal") ? "cal" : "recent"; io.unobserve(el); M.done.add(k);
      setTimeout(() => { el.classList.remove("landed"); void el.offsetWidth; el.classList.add("landed"); setTimeout(() => el.classList.remove("landed"), 1300); }, k === "cal" ? 380 : 620);
    }), { threshold: 0.6 });
    els.forEach(el => io.observe(el));
    setTimeout(() => { if (landIO === io) { io.disconnect(); landIO = null; } }, M.until - Date.now());
  }
  const lastRest = new Map();
  function restPulse(card, level) {
    const prev = lastRest.get(card.id); lastRest.set(card.id, level);
    // the card's class is rewritten on every render: keep a pulse that's still running
    if (Number(card.dataset.pulseUntil || 0) > Date.now()) { card.classList.add("pulse"); return; }
    if (prev === undefined || prev === level || level === "ok" || calmNow()) return;
    card.classList.remove("pulse"); void card.offsetWidth; card.classList.add("pulse");
    card.dataset.pulseUntil = Date.now() + 1500;
    setTimeout(() => card.classList.remove("pulse"), 1500);
  }

  function renderRecent(sm) {
    const rows = sm.rows.filter(r => r.s && r.key <= todayStr).slice(-5).reverse();
    const tags = r => [...new Set(dayParts(r.s).map(empTag).filter(Boolean))];
    $("#recent").innerHTML = rows.length ? rows.map(r => `<button type="button" class="rrow" data-date="${r.key}"><span class="rd"><b>${fmt(r.date, { weekday: "short" })}</b>${fmt(r.date, { day: "numeric", month: "short" })}</span><span class="rt">${r.s.parts ? `${r.s.parts.length} shifts · ${r.s.parts.map(q => q.start && q.end ? esc(timesText(q)) : esc(shiftKind(q))).join(", ")}` : `${esc(shiftKind(r.s))}${r.s.start && r.s.end ? ` · ${esc(timesText(r.s))}` : ""}`}${tags(r).length ? ` · ${esc(tags(r).join(", "))}` : ""}</span><span class="rp">${gbp(r.c ? r.c.total : 0)}</span></button>`).join("")
      : `<p class="hint" style="margin:0">No shifts logged in this pay period yet. Tap <b>Log shift</b> to add one.</p>`;
  }
  $("#recent").addEventListener("click", e => { const b = e.target.closest("button[data-date]"); if (b) { openLog(b.dataset.date); show("log"); } });

  function renderOverview(p, sm) {
    const t = sm.t;
    const grossEl = $("#gross"); state.lastGross = t.gross;
    if (grossEl.dataset.hold) grossEl.dataset.to = String(t.gross); else grossEl.textContent = gbp(t.gross); // the shift-saved count-up is running
    const dd = periodDed(sm);
    $("#grossNet").innerHTML = `<span>Estimated take-home after tax, NI and pension <b>${gbp(dd.net)}</b></span><span>Unpaid breaks <b>${hrs(t.breaks)} hrs</b>, worth <b>${gbp(t.breaks * state.cfg.hourlyRate)}</b></span>${t.fares ? `<span>Bus fares you paid <b>${gbp(t.fares)}</b></span>` : ""}`;
    const g = t.gross || 1;
    $("#split").innerHTML = `<i style="width:${(t.worked / g) * 100}%;background:var(--day)"></i><i style="width:${(t.rostered / g) * 100}%;background:var(--amber)"></i>`;
    $("#splitLegend").innerHTML = `<span><span class="sw" style="background:var(--day)"></span>Earned so far <b>${gbp(t.worked)}</b></span><span><span class="sw" style="background:var(--amber)"></span>Still rostered <b>${gbp(t.rostered)}</b></span>`;
    const eff = t.net ? t.gross / t.net : 0;
    const kp = [["Shifts", t.shifts, `${daysIn(p).length - t.shifts} days off`], ["Net hours", hrs(t.net), `${hrs(t.breaks)} hrs breaks`], ["Sleep-ins", t.sleepIns, gbp(t.sleep)], ["Effective £/hr", gbp(eff), `base ${gbp(coViewId() !== "all" ? usualRates({ employer: coViewId() }, state.cfg).rate : state.cfg.hourlyRate)}`]];
    $("#kpis").innerHTML = kp.map(([l, v, s]) => `<div class="kpi"><div class="eyebrow">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join("");

    // weekly chart: Monday to Sunday weeks, so each bar is what you've made by that Sunday. Holiday pay counts
    // too (approved holiday only, at the same estimate the timesheet uses); a rolled-up holiday has none to add.
    const wkHolD = holidayDays();
    const wkEst = (() => { try { const s2 = holSummary(); return n => s2.mode === "rolledup" || !s2.pay.weeks ? 0 : payEstimate(n, s2.pay, state.cfg.hourlyRate).likely; } catch (e) { return () => 0; } })();
    const wks = [];
    sm.rows.forEach(r => {
      const sun = addDays(r.date, (7 - r.date.getDay()) % 7), key = ymd(sun);
      let w = wks[wks.length - 1];
      if (!w || w.key !== key) { w = { key, from: r.date, to: r.date, hourly: 0, sleep: 0, hol: 0 }; wks.push(w); }
      w.to = r.date; // the Sunday, or the pay period's last day when it ends mid-week
      if (r.c) { w.hourly += r.c.hourly; w.sleep += r.c.sleep; }
      const hd = wkHolD.get(r.key);
      if (hd && hd.status === "approved" && hd.hours && !r.s) w.hol += wkEst(hd.hours) || 0;
    });
    const wTot = w => w.hourly + w.sleep + w.hol;
    sm.wks = wks;
    const W = chartW("#weekly", 300, 520), H = 200, padL = 8, padB = 34, padT = 22, n = wks.length;
    const max = Math.max(1, ...wks.map(wTot));
    const nice = Math.ceil(max / 200) * 200;
    const bw = (W - padL * 2) / n, inner = Math.min(56, bw * 0.6);
    const y = v => H - padB - (v / nice) * (H - padB - padT);
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Weekly earnings, Monday to Sunday: ${wks.map(w => `${fmt(w.from, { day: "numeric", month: "short" })} to ${fmt(w.to, { day: "numeric", month: "short" })} ${gbp(wTot(w))}`).join(", ")}">`;
    [0, 0.5, 1].forEach(f => { const yy = y(nice * f); svg += `<line x1="${padL}" x2="${W - padL}" y1="${yy}" y2="${yy}" stroke="var(--line)" stroke-width="1"/>`; });
    wks.forEach((w, i) => {
      const x = padL + i * bw + (bw - inner) / 2, tot = wTot(w);
      const yh = y(w.hourly), ys = y(w.hourly + w.sleep), yt = y(tot);
      svg += `<rect class="bar" style="--d:${i * 60}ms" x="${x}" y="${yh}" width="${inner}" height="${H - padB - yh}" fill="var(--day)" rx="3"/>`;
      if (w.sleep) svg += `<rect class="bar" style="--d:${i * 60 + 160}ms" x="${x}" y="${ys}" width="${inner}" height="${yh - ys}" fill="var(--night)" rx="3"/>`;
      if (w.hol) svg += `<rect class="bar" style="--d:${i * 60 + 240}ms" x="${x}" y="${yt}" width="${inner}" height="${ys - yt}" fill="var(--good)" rx="3"/>`;
      svg += `<text class="tot" x="${x + inner / 2}" y="${yt - 6}" text-anchor="middle">${tot ? "£" + Math.round(tot) : ""}</text>`;
      // each bar's dates: "26 Nov –" over "29 Nov", so the pay period reads 26th to 25th across the bars
      const one = ymd(w.from) === ymd(w.to), dm = d => fmt(d, { day: "numeric", month: "short" });
      svg += `<text x="${x + inner / 2}" y="${H - padB + 15}" text-anchor="middle">${one ? fmt(w.to, { weekday: "short" }) : dm(w.from) + " –"}</text>`;
      svg += `<text x="${x + inner / 2}" y="${H - padB + 28}" text-anchor="middle">${dm(w.to)}</text>`;
    });
    $("#weekly").innerHTML = svg + "</svg>"; motion($("#weekly"));
    $("#weeklyHint").textContent = `${fmt(p.start, { day: "numeric", month: "short" })} – ${fmt(p.end, { day: "numeric", month: "short" })}, week by week (Monday to Sunday).`;

    // insights
    const ins = [];
    if (t.shifts) {
      const best = sm.wks.reduce((a, w, i) => (w.hourly + w.sleep + w.hol > a.v ? { v: w.hourly + w.sleep + w.hol, i } : a), { v: -1, i: 0 });
      ins.push(`${fmt(sm.wks[best.i].from, { day: "numeric", month: "short" })} to ${fmt(sm.wks[best.i].to, { day: "numeric", month: "short" })} is your biggest week at <b class="num">${gbp(best.v)}</b>.`);
      ins.push(`Sleep-ins make up <b class="num">${Math.round((t.sleep / (t.gross || 1)) * 100)}%</b> of pay and lift your effective rate from ${gbp(state.cfg.hourlyRate)} to <b class="num">${gbp(eff)}</b> an hour.`);
      const top = [...sm.users.entries()].sort((a, b) => b[1].shifts - a[1].shifts)[0];
      if (top) ins.push(`${esc(top[0])} is on <b class="num">${Math.round((top[1].shifts / t.shifts) * 100)}%</b> of your shifts (${top[1].shifts} of ${t.shifts}).`);
      const prev = summarise(periodFor(new Date(), state.offset - 1)).t;
      if (prev.shifts) { const d = t.gross - prev.gross; ins.push(`That is <b class="num">${gbp(Math.abs(d))}</b> ${d >= 0 ? "more" : "less"} than the previous pay period (${gbp(prev.gross)}).`); }
      if (t.breaks) ins.push(`You give <b class="num">${hrs(t.breaks)} hours</b> of unpaid breaks this period, worth <b class="num">${gbp(t.breaks * state.cfg.hourlyRate)}</b> at your rate.`);
      if (t.fares) { const fh = sm_hours(t.fares); ins.push(`Bus fares cost you <b class="num">${gbp(t.fares)}</b> across ${t.fareShifts} shift${t.fareShifts === 1 ? "" : "s"} this period${fh ? `, about <b class="num">${fh < 1 ? Math.max(1, Math.round(fh * 60)) + " minutes" : fh + " hours"}</b> of work` : ""}.`); }
      if (t.rostered) ins.push(`<b class="num">${gbp(t.rostered)}</b> is still to come from rostered shifts.`);
    }
    $("#insights").innerHTML = ins.length ? ins.map(x => `<li><span>${x}</span></li>`).join("") : `<li><span>${state.loaded ? "No shifts in this period yet. Use Log shift to add one." : "Loading your shifts…"}</span></li>`;

    // calendar
    const dows = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    let cal = dows.map(d => `<div class="dow">${d[0]}</div>`).join("");
    const lead = (p.start.getDay() + 6) % 7;
    for (let i = 0; i < lead; i++) cal += `<div class="pad"></div>`;
    const holD = holidayDays();
    sm.rows.forEach(r => {
      let cls = "";
      const hd = holD.get(r.key);
      if (hd) cls = "hol" + (hd.status === "pending" ? " pending" : "");
      else if (r.s) cls = r.s.sleepIn && r.c.net ? "both" : r.s.sleepIn || isNight(r.s) ? "night" : "day";
      if (r.key > todayStr) cls += " future";
      if (r.key === todayStr) cls += " today";
      const rx = restDay(r.key); if (rx.level === "red") cls += " rest-red"; else if (rx.level === "amber") cls += " rest-amber";
      cal += `<button class="${cls}" data-date="${r.key}" aria-label="${fmt(r.date, { weekday: "long", day: "numeric", month: "long" })}${hd ? `, holiday${hd.hours ? ", " + hrs(hd.hours) + " hours" : ""}${hd.status === "pending" ? ", waiting for approval" : ""}` : r.c ? ", " + gbp(r.c.total) : ", day off"}"><span class="d">${r.date.getDate()}</span><span class="e">${hd ? (hd.hours ? hrs(hd.hours) + "h" : "Hol") : r.c ? "£" + Math.round(r.c.total) : ""}</span></button>`;
    // holiday left, booked and waiting, under the calendar
    renderCalHol();
    });
    $("#cal").innerHTML = cal;

    // users
    const us = [...sm.users.entries()].sort((a, b) => b[1].shifts - a[1].shifts);
    const umax = Math.max(1, ...us.map(u => u[1].shifts));
    $("#users").innerHTML = us.length ? us.map(([n, v]) => `<div class="hbar"><span>${esc(n)}</span><div class="track"><div class="fill" style="width:${(v.shifts / umax) * 100}%"></div></div><span class="val num">${v.shifts}</span></div>`).join("") : `<div class="empty">No shifts yet</div>`;

    renderCumulative(p, sm); renderDow(p); renderRest(p, sm); renderEmp(p, sm);
    // trend
    const periods = [];
    for (let k = -5; k <= 0; k++) { const pp = periodFor(new Date(), state.offset + k); const s = summarise(pp).t; periods.push({ p: pp, g: s.gross, n: s.shifts }); }
    const withData = periods.filter(x => x.n);
    $("#trendCard").hidden = withData.length < 2;
    if (withData.length >= 2) {
      const tmax = Math.max(...periods.map(x => x.g)) || 1;
      $("#trend").innerHTML = `<div class="hbars">${periods.filter(x => x.n || x === periods[periods.length - 1]).map(x => `<div class="hbar"><span>${fmt(x.p.start, { month: "short" })}–${fmt(x.p.end, { month: "short" })}</span><div class="track"><div class="fill" style="width:${(x.g / tmax) * 100}%;background:var(--night)"></div></div><span class="val num">${gbp(x.g)}</span></div>`).join("")}</div>`;
    }
  }

  // ---------- rest check ----------
  // Day-level guide based on UK Working Time Regulations: 24h off in every 7 days,
  // rest between shifts, 48h a week. Shifts carry no clock times, so these are approximations.
  const restDay = (key, m = state.shifts) => restDayCore(key, m);

  function renderRest(p, sm) {
    const days = sm.rows.map(r => ({ r, x: restDay(r.key) }));
    const red = days.filter(d => d.x.level === "red"), amber = days.filter(d => d.x.level === "amber");
    // The status is about now, not the whole period: three clear days put someone back on green, while the red days stay in the strip below
    const nowKey = todayStr < sm.rows[0].key ? sm.rows[0].key : todayStr > sm.rows[sm.rows.length - 1].key ? sm.rows[sm.rows.length - 1].key : todayStr;
    const rn = restNow(nowKey, state.shifts), level = rn.level, earlier = red.length + amber.length;
    const card = $("#restCard"); card.className = "card restcard lvl-" + level; restPulse(card, level);
    const pill = $("#restPill"); pill.className = "rpill " + level;
    // a red caused by the day + sleep-in + day pattern gets its own label: "Not resting enough" read as a mistake
    // to people who were asleep during the sleep-in
    const longStretch = rn.worst && (rn.worst.reasons || []).some(t => /sleep-in, then another day shift/.test(t));
    pill.textContent = level === "red" ? (longStretch ? "⚠ Long stretch on duty" : "⚠ Not resting enough") : level === "amber" ? "Watch your rest" : "✓ Well rested";
    const top = days.reduce((a, d) => (d.x.run > a.x.run ? d : a), days[0]);
    const nowX = restDay(nowKey), f = d => fmt(d, { day: "numeric", month: "short" });
    let head = "";
    if (level === "ok" && !earlier) head = "You're getting regular days off and breaks between shifts this period.";
    else if (level === "ok") head = `You're back on track: your last ${BACK_ON_TRACK_DAYS} days have been well rested. Earlier this period, <b>${red.length}</b> day${red.length === 1 ? "" : "s"} were in red and <b>${amber.length}</b> to watch. They stay in the strip below.`;
    else if (nowX.run >= REST.amberRun) head = `You've worked <b>${nowX.run} days in a row</b> up to ${f(parse(nowKey))} with no full day off.`;
    else head = `On ${f(parse(rn.worst.key))}: ${rn.worst.reasons[0]}.${longStretch ? " Try to get a full day off after it." : ""}`;
    if (level !== "ok") head += ` Rest well for ${BACK_ON_TRACK_DAYS} days and this goes back to green. <b>${red.length}</b> day${red.length === 1 ? "" : "s"} in red and <b>${amber.length}</b> to watch this period.`;
    $("#restHead").innerHTML = head;
    $("#restStrip").innerHTML = days.map(d => {
      const tip = `<div class="t">${fmt(d.r.date, { weekday: "short", day: "numeric", month: "short" })}</div>${d.x.level === "off" ? "Day off" : d.x.reasons.length ? d.x.reasons.map(x => "• " + x).join("<br>") : "Worked, rested enough"}<br>Hours in last 7 days <b>${d.x.hrs7}</b>`;
      return `<i class="${d.x.level}${d.r.key === todayStr ? " today" : ""}" data-tip="${esc(tip)}"></i>`;
    }).join("");
    $("#restAx").innerHTML = `<span>${f(p.start)}</span><span>${f(p.end)}</span>`;
    const now = nowX, maxHrs = Math.max(...days.map(d => d.x.hrs7));
    $("#restKpis").innerHTML = [
      ["Working days in a row", now.run, now.run ? `worked every day since your last day off${nowKey === todayStr ? "" : " (as at " + f(parse(nowKey)) + ")"}` : nowKey === todayStr ? "no shift today, so the count is back to 0" : "no shift on " + f(parse(nowKey))],
      ["Longest stretch this period", (top ? top.x.run : 0) + (top && top.x.run === 1 ? " day" : " days"), "worked back to back with no day off"],
      ["Days off", days.filter(d => d.x.level === "off").length, `of ${days.length} this period`],
      ["Busiest 7 days", hrs(maxHrs) + " hrs", maxHrs > REST.redHrs ? "over the 48-hour limit" : "under the 48-hour limit"]
    ].map(([l, v, sub]) => `<div class="kpi"><div class="eyebrow">${l}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`).join("");
  }

  // ---------- charts ----------
  const gbp0 = n => (n < 0 ? "−£" : "£") + Math.round(Math.abs(n)).toLocaleString("en-GB");
  function showTip(html, cx, cy) {
    const t = $("#tip"); t.innerHTML = html; t.hidden = false;
    const r = t.getBoundingClientRect();
    let x = cx + 14, y = cy - r.height - 12;
    if (x + r.width > innerWidth - 8) x = cx - r.width - 14;
    if (x < 8) x = 8; if (y < 8) y = cy + 18;
    t.style.left = x + "px"; t.style.top = y + "px";
  }
  function hideTip() { $("#tip").hidden = true; }
  document.addEventListener("pointermove", e => {
    const el = e.target.closest?.("[data-tip]");
    if (el) showTip(el.dataset.tip, e.clientX, e.clientY);
    else if (!e.target.closest?.(".hit")) hideTip();
  });
  document.addEventListener("pointerdown", e => { const el = e.target.closest?.("[data-tip]"); if (el) showTip(el.dataset.tip, e.clientX, e.clientY); });
  addEventListener("scroll", hideTip, { passive: true });
  const svgX = (svg, e) => { const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };

  // each day of booked holiday (approved or waiting) and the hours it uses: the rota shifts saved with the booking,
  // else the hours shared across the days
  function holidayDays() {
    const m = new Map();
    for (const [, h] of (state.holidays || new Map())) {
      if (!h || !h.from || kindOf(h) !== "leave" || !["approved", "pending"].includes(statusOf(h))) continue;
      const to = h.to || h.from, per = new Map((h.shifts || []).map(x => [x.date, Number(x.hours) || 0]));
      // the booking's hours are what counts (it may be rounded or changed by hand), shared by the shifts' sizes
      const perSum = [...per.values()].reduce((a, b) => a + b, 0);
      if (perSum > 0) per.forEach((v, k) => per.set(k, v * (Number(h.hours) || 0) / perSum));
      const days = Math.round((parse(to) - parse(h.from)) / 864e5) + 1, share = per.size ? 0 : (Number(h.hours) || 0) / days;
      for (let d = parse(h.from); ymd(d) <= to; d = addDays(d, 1)) {
        const k = ymd(d); m.set(k, { hours: per.size ? per.get(k) || 0 : share, status: statusOf(h), note: h.note || "" });
      }
    }
    return m;
  }
  function renderCalHol() {
    const sm = holSummary(), box = $("#calHol");
    box.innerHTML = `<div class="left"><span>Holiday left</span><b>${hrsTxt(sm.left)}</b></div><div><span>Taken</span><b>${hrsTxt(sm.taken + sm.bankTaken)}</b></div><div><span>Booked</span><b>${hrsTxt(sm.booked + sm.bankBooked)}</b></div><div><span>Waiting</span><b>${hrsTxt(sm.pending)}</b></div><button type="button" id="calHolGo">Book or see holiday</button>`;
  }
  $("#calHol").addEventListener("click", e => { if (e.target.closest("#calHolGo")) show("holiday"); });

  function renderCumulative(p, sm) {
    const rows = sm.rows, n = rows.length;
    let c = 0; const cum = rows.map(r => (c += r.c ? r.c.total : 0));
    const ps = summarise(periodFor(new Date(), state.offset - 1));
    let c2 = 0; const prev = ps.t.shifts ? ps.rows.map(r => (c2 += r.c ? r.c.total : 0)) : null;
    $("#cumPrevKey").hidden = !prev;
    const W = chartW("#cum", 300, 640), H = W < 520 ? 230 : 250, L = 50, R2 = W < 520 ? 84 : 92, T = 20, B = 28, pw = W - L - R2, ph = H - T - B;
    const maxV = Math.max(1, cum[n - 1], prev ? prev[Math.min(prev.length, n) - 1] : 0);
    const step = maxV > 2400 ? 1000 : maxV > 900 ? 500 : 200, top = Math.ceil(maxV / step) * step;
    const x = i => L + (n > 1 ? (i / (n - 1)) * pw : 0), y = v => T + ph - (v / top) * ph;
    const ti = rows.findIndex(r => r.key === todayStr);
    const solidEnd = todayStr > rows[n - 1].key ? n - 1 : todayStr < rows[0].key ? -1 : ti;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative earnings through the pay period">`;
    for (let v = 0; v <= top; v += step) s += `<line x1="${L}" x2="${L + pw}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1"/><text class="axis" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${gbp0(v)}</text>`;
    const every = pw < 320 ? 14 : 7; // a date a week, or a fortnight when the chart is phone-narrow and they would run into each other
    rows.forEach((r, i) => { if (i % every === 0 || (i === n - 1 && (n - 1) % every >= every / 2)) s += `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${fmt(r.date, { day: "numeric", month: "short" })}</text>`; });
    s += `<rect id="cumBand" y="${T}" height="${ph}" fill="var(--day)" fill-opacity=".14" rx="4" style="display:none"/>`;
    if (prev) s += `<polyline class="draw" pathLength="1" points="${prev.slice(0, n).map((v, i) => `${x(i)},${y(v)}`).join(" ")}" fill="none" stroke="var(--faint)" stroke-width="1.5" stroke-linejoin="round"/>`;
    if (solidEnd >= 0) {
      const pts = cum.slice(0, solidEnd + 1).map((v, i) => `${x(i)},${y(v)}`).join(" ");
      s += `<polygon class="area" points="${x(0)},${y(0)} ${pts} ${x(solidEnd)},${y(0)}" fill="var(--day)" fill-opacity=".12"/>`;
      s += `<polyline class="draw" pathLength="1" points="${pts}" fill="none" stroke="var(--day)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    if (solidEnd < n - 1) { const st = Math.max(0, solidEnd); s += `<polyline class="late" points="${cum.slice(st).map((v, k) => `${x(st + k)},${y(v)}`).join(" ")}" fill="none" stroke="var(--day)" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round"/>`; }
    if (ti >= 0 && ti < n - 1) {
      s += `<line x1="${x(ti)}" x2="${x(ti)}" y1="${T - 6}" y2="${T + ph}" stroke="var(--ink)" stroke-width="1" stroke-dasharray="2 3"/><text class="axis" x="${x(ti)}" y="${T - 9}" text-anchor="middle">Today</text>`;
      s += `<circle cx="${x(ti)}" cy="${y(cum[ti])}" r="4.5" fill="var(--day)" stroke="var(--surface)" stroke-width="2"/><text class="lbl" x="${x(ti) - 8}" y="${y(cum[ti]) - 9}" text-anchor="end">${gbp0(cum[ti])} earned</text>`;
    }
    const endLbl = solidEnd >= n - 1 ? "total" : "if all rostered";
    s += `<circle cx="${x(n - 1)}" cy="${y(cum[n - 1])}" r="4.5" fill="var(--day)" stroke="var(--surface)" stroke-width="2"/><text class="lbl" x="${x(n - 1) + 9}" y="${y(cum[n - 1]) + 2}">${gbp0(cum[n - 1])}</text><text class="axis" x="${x(n - 1) + 9}" y="${y(cum[n - 1]) + 15}">${endLbl}</text>`;
    s += `<g id="cumX" style="display:none"><line y1="${T}" y2="${T + ph}" stroke="var(--muted)" stroke-width="1"/><circle r="5" fill="var(--day)" stroke="var(--surface)" stroke-width="2"/></g>`;
    s += `<rect class="hit" x="${L}" y="${T}" width="${pw}" height="${ph}"/></svg>`;
    $("#cum").innerHTML = s; motion($("#cum"));
    const at = ti >= 0 ? ti : solidEnd >= 0 ? solidEnd : -1;
    $("#cumNote").textContent = prev && at >= 0 ? (() => { const dlt = cum[at] - (prev[Math.min(at, prev.length - 1)] || 0); return `${gbp0(Math.abs(dlt))} ${dlt >= 0 ? "ahead of" : "behind"} last period at this point`; })() : "";
    const svg = $("#cum svg"), g = $("#cumX"), hit = svg.querySelector(".hit");
    const move = e => {
      const i = Math.max(0, Math.min(n - 1, Math.round(((svgX(svg, e).x - L) / pw) * (n - 1))));
      g.style.display = ""; const ln = g.querySelector("line"), cc = g.querySelector("circle");
      ln.setAttribute("x1", x(i)); ln.setAttribute("x2", x(i)); cc.setAttribute("cx", x(i)); cc.setAttribute("cy", y(cum[i]));
      const r = rows[i];
      showTip(`<div class="t">${fmt(r.date, { weekday: "short", day: "numeric", month: "short" })}${r.key > todayStr && r.s ? " · rostered" : ""}</div>${r.s ? `${esc((r.s.users || []).join(", "))} · <b>${gbp(r.c.total)}</b>` : (() => { const hd = holidayDays().get(r.key); return hd ? `Holiday${hd.hours ? ` · <b>${hrs(hd.hours)} hrs</b>` : ""}${hd.status === "pending" ? " (waiting)" : ""}` : "Day off"; })()}<br>Running total <b>${gbp(cum[i])}</b>${prev ? `<br>Last period by this day <b>${gbp(prev[Math.min(i, prev.length - 1)])}</b>` : ""}`, e.clientX, e.clientY);
    };
    // tap a day or drag across days: they're picked out on the shift calendar
    const idx = e => Math.max(0, Math.min(n - 1, Math.round(((svgX(svg, e).x - L) / pw) * (n - 1))));
    let drag = null;
    hit.addEventListener("pointerdown", e => { drag = { a: idx(e), b: idx(e) }; move(e); try { hit.setPointerCapture(e.pointerId); } catch (_) { } });
    hit.addEventListener("pointermove", e => { move(e); if (drag) { drag.b = idx(e); drawBand(drag.a, drag.b); } });
    hit.addEventListener("pointerup", e => {
      if (!drag) return; const a = Math.min(drag.a, drag.b), b = Math.max(drag.a, drag.b); drag = null;
      const cur = state.cumSel, same = cur && cur.from === rows[a].key && cur.to === rows[b].key;
      state.cumSel = same && a === b ? null : { from: rows[a].key, to: rows[b].key };
      applyCumSel();
    });
    hit.addEventListener("pointercancel", () => { drag = null; applyCumSel(); });
    hit.addEventListener("pointerleave", () => { g.style.display = "none"; hideTip(); });
    const half = n > 1 ? pw / (n - 1) / 2 : 6;
    function drawBand(a, b) {
      const band = $("#cumBand"); if (!band) return;
      const lo = Math.min(a, b), hi = Math.max(a, b);
      band.setAttribute("x", Math.max(L, x(lo) - half)); band.setAttribute("width", Math.min(L + pw, x(hi) + half) - Math.max(L, x(lo) - half)); band.style.display = "";
    }
    state.cumCtx = { rows, cum, drawBand };
    applyCumSel();
  }
  // the selection, shown on the build-up chart, the line under it and the shift calendar
  function applyCumSel() {
    const ctx = state.cumCtx; if (!ctx) return;
    const { rows, cum } = ctx, sel = state.cumSel;
    const a = sel ? rows.findIndex(r => r.key === sel.from) : -1, b = sel ? rows.findIndex(r => r.key === sel.to) : -1;
    if (sel && (a < 0 || b < 0)) state.cumSel = null; // a different pay period
    const on = !!state.cumSel, box = $("#cumSel"), cal = $("#cal"), band = $("#cumBand");
    cal.classList.toggle("filtering", on); $("#calClear").hidden = !on; $("#cumTip").hidden = on;
    cal.querySelectorAll("button[data-date]").forEach(btn => btn.classList.toggle("sel", on && btn.dataset.date >= state.cumSel.from && btn.dataset.date <= state.cumSel.to));
    if (!on) { box.hidden = true; if (band) band.style.display = "none"; return; }
    ctx.drawBand(a, b);
    const pick = rows.slice(a, b + 1), sh = pick.filter(r => r.s && r.c);
    const pay = sh.reduce((t, r) => t + r.c.total, 0), hrsW = sh.reduce((t, r) => t + r.c.net, 0), sl = sh.filter(r => r.s.sleepIn).length;
    const one = a === b, d = o => fmt(rows[a].date, o), when = one ? d({ weekday: "short", day: "numeric", month: "short" }) : `${fmt(rows[a].date, { day: "numeric", month: "short" })} – ${fmt(rows[b].date, { day: "numeric", month: "short" })}`;
    const fut = sh.some(r => r.key > todayStr);
    const holD = holidayDays(); let holH = 0, holN = 0, holWait = false;
    pick.forEach(r => { const hd = holD.get(r.key); if (hd) { holH += hd.hours; holN++; if (hd.status === "pending") holWait = true; } });
    const holTxt = holN ? `<span class="holsel">Holiday ${holH ? hrsTxt(holH) : `${holN} day${holN === 1 ? "" : "s"}`}${holWait ? " (some waiting)" : ""}</span>` : "";
    box.innerHTML = `<span class="what">${when}</span>` + (sh.length
      ? `<span>${sh.length} shift${sh.length === 1 ? "" : "s"}</span><span><b>${gbp(pay)}</b>${fut ? " incl. rostered" : ""}</span><span>${hrs(hrsW)} hrs${sl ? ` + ${sl} sleep-in${sl === 1 ? "" : "s"}` : ""}</span><span>Running total <b>${gbp(cum[b])}</b></span>`
      : `<span>${holN ? "" : one ? "Day off" : "No shifts"}</span>`) + holTxt + `<span>Holiday left <b>${hrsTxt(holSummary().left)}</b></span><button type="button" data-cumclear>Clear</button>`;
    box.hidden = false;
  }
  $("#cumSel").addEventListener("click", e => { if (e.target.closest("[data-cumclear]")) { state.cumSel = null; applyCumSel(); } });
  $("#calClear").addEventListener("click", () => { state.cumSel = null; applyCumSel(); });

  // This week, Monday to Sunday, day by day: what each day pays. On a past or future pay period it shows that period's last week.
  // Holiday pay counts on approved holiday days, at the same estimate the weekly chart uses; rostered days show paler.
  function renderDow(p) {
    const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const today = parse(todayStr), inP = today >= p.start && today <= p.end, anchor = inP ? today : p.end;
    const mon = addDays(anchor, -((anchor.getDay() + 6) % 7));
    const holD = holidayDays();
    const est = (() => { try { const s2 = holSummary(); return n => s2.mode === "rolledup" || !s2.pay.weeks ? 0 : payEstimate(n, s2.pay, state.cfg.hourlyRate).likely; } catch (e) { return () => 0; } })();
    const days = names.map((_, i) => {
      const d = addDays(mon, i), key = ymd(d), s = viewShifts().get(key), c = s ? calc(s) : null, hd = holD.get(key);
      const hol = !s && hd && hd.status === "approved" && hd.hours ? est(hd.hours) || 0 : 0;
      return { d, key, h: c ? c.hourly : 0, s: c ? c.sleep : 0, hr: c ? c.net : 0, sl: s ? dayParts(s).filter(x => x.sleepIn).length : 0, hol, n: s ? dayParts(s).length : 0, fut: key > todayStr, today: key === todayStr };
    });
    const sum = days.reduce((t, a) => t + a.h + a.s + a.hol, 0), past = days.filter(a => !a.fut), sofar = past.reduce((t, a) => t + a.h + a.s + a.hol, 0);
    const hrsDone = past.reduce((t, a) => t + a.hr, 0), hrsAll = days.reduce((t, a) => t + a.hr, 0), slDone = past.reduce((t, a) => t + a.sl, 0);
    const hTxt = n => `${hrs(n)} hr${Math.abs(n - 1) < 0.05 ? "" : "s"}`;
    const W = chartW("#dow", 300, 640), H = 244, L = 8, T = 24, B = 54, ph = H - T - B, bw = (W - 2 * L) / 7, inner = Math.min(54, bw * 0.6);
    const max = Math.max(1, ...days.map(a => a.h + a.s + a.hol)), y = v => T + ph - (v / max) * ph, base = T + ph;
    const dm = d => fmt(d, { day: "numeric", month: "short" });
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Earnings this week, ${dm(mon)} to ${dm(days[6].d)}: ${gbp(sum)}"><line x1="${L}" x2="${W - L}" y1="${base}" y2="${base}" stroke="var(--line)"/>`;
    days.forEach((a, i) => {
      const cx = L + i * bw + bw / 2, x0 = cx - inner / 2, tot = a.h + a.s + a.hol, op = a.fut ? ' opacity="0.45"' : "";
      if (a.h) s += `<rect class="bar" style="--d:${i * 50}ms" x="${x0}" y="${y(a.h)}" width="${inner}" height="${base - y(a.h)}" rx="4" fill="var(--day)"${op}/>`;
      if (a.s) { const top = y(a.h + a.s), bot = a.h ? y(a.h) - 2 : base; s += `<rect class="bar" style="--d:${i * 50 + 160}ms" x="${x0}" y="${top}" width="${inner}" height="${Math.max(2, bot - top)}" rx="4" fill="var(--night)"${op}/>`; }
      if (a.hol) { const top = y(tot), bot = a.h + a.s ? y(a.h + a.s) - 2 : base; s += `<rect class="bar" style="--d:${i * 50 + 240}ms" x="${x0}" y="${top}" width="${inner}" height="${Math.max(2, bot - top)}" rx="4" fill="var(--good)"${op}/>`; }
      s += `<text class="lbl" x="${cx}" y="${(tot ? y(tot) : base) - 7}" text-anchor="middle">${tot ? gbp0(tot) : ""}</text>`;
      const strong = a.today ? "fill:var(--ink);font-weight:700" : "";
      s += `<text class="axis" x="${cx}" y="${base + 15}" text-anchor="middle" style="${strong}">${a.today ? "Today" : names[i]}</text><text class="axis" x="${cx}" y="${base + 29}" text-anchor="middle" style="${strong}">${dm(a.d)}</text>`;
      if (a.hr) s += `<text class="axis" x="${cx}" y="${base + 43}" text-anchor="middle"${a.fut ? ' opacity="0.6"' : ""}>${hrs(a.hr)}h</text>`;
      const what = a.n ? `${a.n} shift${a.n === 1 ? "" : "s"}${a.fut ? " (rostered)" : ""}` : a.hol ? "Holiday" : a.fut ? "Nothing rostered" : "Day off";
      const tip = `<div class="t">${fmt(a.d, { weekday: "long", day: "numeric", month: "short" })}</div>${what}${a.hr ? ` · <b>${hTxt(a.hr)}</b>` : ""}${a.sl ? ` + ${a.sl} sleep-in${a.sl === 1 ? "" : "s"}` : ""}<br>Hourly <b>${gbp(a.h)}</b> · Sleep-in <b>${gbp(a.s)}</b>${a.hol ? ` · Holiday <b>${gbp(a.hol)}</b>` : ""}<br>Total <b>${gbp(tot)}</b>`;
      s += `<rect class="hit" x="${L + i * bw}" y="${T - 10}" width="${bw}" height="${ph + 44}" data-tip="${esc(tip)}"/>`;
    });
    $("#dow").innerHTML = s + "</svg>"; motion($("#dow"));
    $("#dowHint").textContent = `${dm(mon)} – ${dm(days[6].d)}: ${gbp(sofar)} and ${hTxt(hrsDone)} worked so far${slDone ? ` + ${slDone} sleep-in${slDone === 1 ? "" : "s"}` : ""}${sum > sofar ? `. With rostered shifts: ${gbp(sum)}, ${hTxt(hrsAll)}` : ""}.`;
  }

  // By employer: each job's shifts, hours, pay and estimated take-home this pay period
  function renderEmp(p, sm) {
    const on = hasOthers(state.cfg) && coViewId() === "all"; $("#empCard").hidden = !on; if (!on) return;
    const d = periodDeductions(sm.rows, state.cfg, state.money), be = byEmployer(sm.rows, state.cfg);
    const job = id => d.jobs.find(j => j.id === id);
    $("#empHintPeriod").textContent = `${fmt(p.start, { day: "numeric", month: "short" })} – ${fmt(p.end, { day: "numeric", month: "short" })}.`;
    const rows = employerList(state.cfg).map(e => { const x = be[e.id], j = job(e.id);
      return `<tr><td>${esc(e.name)}</td><td class="num">${x.shifts}</td><td class="num">${hrs(x.net)}</td><td class="num">${gbp(x.gross)}</td><td class="num">${j ? gbp(j.tax + j.ni + j.pension + j.sl) : gbp(0)}</td><td class="num"><b>${j ? gbp(j.net) : gbp(0)}</b></td></tr>`; }).join("");
    const T = Object.values(be).reduce((a, x) => ({ shifts: a.shifts + x.shifts, net: a.net + x.net, gross: a.gross + x.gross }), { shifts: 0, net: 0, gross: 0 });
    $("#empTbl").innerHTML = `<thead><tr><th>Company</th><th>Shifts</th><th>Paid hrs</th><th>Gross</th><th>Tax, NI, pension</th><th>Take-home</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td>Total</td><td class="num">${T.shifts}</td><td class="num">${hrs(T.net)}</td><td class="num">${gbp(T.gross)}</td><td class="num">${gbp(d.tax + d.ni + d.pension + d.sl)}</td><td class="num"><b>${gbp(d.net)}</b></td></tr></tfoot>`;
  }
  function renderWaterfall(g, d, byKind, net) {
    if (!d) return;
    const st = [{ l: "Gross", v: g, total: true, c: "var(--ink)", tip: "Gross pay from your shifts" }, { l: "Tax", v: -d.tax, c: "var(--amber)", tip: "Income tax" }, { l: "NI", v: -d.ni, c: "var(--amber)", tip: "National Insurance" }];
    if (d.pension) st.push({ l: "Pension", v: -d.pension, c: "var(--amber)", tip: "Workplace pension" });
    if (d.sl) st.push({ l: "Loan", v: -d.sl, c: "var(--amber)", tip: "Student loan" });
    st.push({ l: "Take-home", v: net, total: true, c: "var(--ink)", tip: "Take-home pay" });
    [["need", "Needs", "var(--day)"], ["want", "Wants", "var(--night)"], ["save", "Savings", "var(--c4)"]].forEach(([k, l, c]) => { if (byKind[k]) st.push({ l, v: -byKind[k], c, tip: `${l} in your plan` }); });
    const left = net - (byKind.need + byKind.want + byKind.save);
    st.push({ l: left >= 0 ? "Unplanned" : "Short", v: left, total: true, c: left >= 0 ? "var(--faint)" : "var(--amber)", tip: left >= 0 ? "Take-home not yet given a job" : "Your plan is bigger than your take-home" });
    let run = 0; const bars = st.map(b => { const from = b.total ? 0 : run, to = b.total ? b.v : run + b.v; run = b.total ? b.v : to; return { ...b, from, to }; });
    const lo = Math.min(0, ...bars.map(b => Math.min(b.from, b.to))), hi = Math.max(1, ...bars.map(b => Math.max(b.from, b.to)));
    const W = chartW("#wf", 400, 640), H = 250, L = 6, T = 22, B = 26, ph = H - T - B, n = bars.length, bw = (W - 2 * L) / n, inner = Math.min(46, bw * 0.64);
    const y = v => T + ((hi - v) / (hi - lo)) * ph;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Waterfall from gross pay to take-home and your spending plan"><line x1="${L}" x2="${W - L}" y1="${y(0)}" y2="${y(0)}" stroke="var(--muted)" stroke-width="1"/>`;
    bars.forEach((b, i) => {
      const cx = L + i * bw + bw / 2, x0 = cx - inner / 2, yt = y(Math.max(b.from, b.to)), yb = y(Math.min(b.from, b.to));
      s += `<rect class="bar${b.to < b.from && !b.total ? " dn" : ""}" style="--d:${i * 90}ms" x="${x0}" y="${yt}" width="${inner}" height="${Math.max(2, yb - yt)}" rx="4" fill="${b.c}"/>`;
      if (i < n - 1 && !bars[i + 1].total) s += `<line x1="${x0 + inner}" x2="${x0 + bw}" y1="${y(b.to)}" y2="${y(b.to)}" stroke="var(--faint)" stroke-dasharray="2 2"/>`;
      const lblY = b.v >= 0 || b.total ? yt - 6 : yt - 6;
      s += `<text class="lbl" x="${cx}" y="${lblY}" text-anchor="middle">${b.total ? gbp0(b.v) : gbp0(b.v)}</text>`;
      s += `<text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle"${b.total ? ' style="fill:var(--ink);font-weight:700"' : ""}>${b.l}</text>`;
      const pct = g ? ` · ${Math.round((Math.abs(b.v) / g) * 100)}% of gross` : "";
      s += `<rect class="hit" x="${L + i * bw}" y="${T - 14}" width="${bw}" height="${ph + 40}" data-tip="${esc(`<div class="t">${b.tip}</div><b>${b.v < 0 && !b.total ? "−" + gbp(-b.v) : gbp(b.v)}</b>${pct}`)}"/>`;
    });
    $("#wf").innerHTML = s + "</svg>"; motion($("#wf"));
  }

  function renderBurn(spent, net, elapsed, total) {
    const ps = net ? spent / net : 0, pt = total ? elapsed / total : 0;
    const verdict = !spent ? "No spending logged yet" : ps > pt + 0.05 ? "Spending faster than the period is passing" : ps < pt - 0.05 ? "Spending slower than the period is passing" : "Spending in step with the period";
    $("#burn").innerHTML = `<div class="cap"><span>Spent <b>${Math.round(ps * 100)}%</b> of take-home</span><span><b>${Math.round(pt * 100)}%</b> of the pay period gone</span></div>
      <div class="bar" role="img" aria-label="${Math.round(ps * 100)}% of take-home spent, ${Math.round(pt * 100)}% of period gone"><div class="fill${ps > 1 ? " over" : ""}" style="width:${Math.min(100, ps * 100)}%"></div><div class="mark" style="left:calc(${Math.min(100, pt * 100)}% - 1px)" title="Today"></div></div>
      <div class="cap"><span>${verdict}</span><span>The black line marks today</span></div>`;
  }

  // which employer's timesheet is showing ("all" = every job); only offered when there are other employers
  const sheetSm = p => { const sm = summarise(p); sm.p = p; return sm; };
  function renderSheet(p, smAll) {
    const sm = smAll;
    // holiday is booked with the main job, so another employer's timesheet leaves it out
    const holOn = coViewId() === "all" || coViewId() === MAIN;
    const er = coViewId() === "all" ? usualRates({}, state.cfg) : usualRates({ employer: coViewId() }, state.cfg);
    const t = sm.t;
    let h = `<thead><tr><th>Date</th><th>Day</th><th>Time</th><th>Workplace</th><th>Sleep-in</th><th>On shift</th><th>Unpaid break</th><th>Paid hrs</th><th>Hourly £</th><th>Sleep-in £</th><th>Total £</th><th>Status</th></tr></thead><tbody>`;
    const holD = holOn ? holidayDays() : new Map(); let holH = 0, holDays = 0;
    const est = (() => { try { const sm2 = holSummary(); return n => sm2.mode === "rolledup" || !sm2.pay.weeks ? null : payEstimate(n, sm2.pay, state.cfg.hourlyRate).likely; } catch (e) { return () => null; } })();
    sm.rows.forEach(r => {
      const wk = r.date.getDay() === 0 || r.date.getDay() === 6;
      const hd = holD.get(r.key);
      if (hd) { holDays++; holH += hd.hours; }
      if (hd && !r.s) {
        const pay = hd.hours ? est(hd.hours) : null;
        h += `<tr class="hol clickable${wk ? " wkend" : ""}" data-date="${r.key}"><td>${fmt(r.date, { day: "2-digit", month: "short" })}</td><td>${fmt(r.date, { weekday: "short" })}</td><td></td><td>Holiday${hd.note ? ` · ${esc(hd.note)}` : ""}</td><td></td><td></td><td></td><td class="num">${hd.hours ? hrs(hd.hours) : ""}</td><td></td><td></td><td class="num">${pay != null ? `<small>about</small> ${gbp(pay)}` : ""}</td><td><span class="pill holiday${hd.status === "pending" ? " wait" : ""}">${hd.status === "pending" ? "Holiday · waiting" : "Holiday"}</span></td></tr>`;
        return;
      }
      if (!r.s) { h += `<tr class="off clickable${wk ? " wkend" : ""}" data-date="${r.key}"><td>${fmt(r.date, { day: "2-digit", month: "short" })}</td><td>${fmt(r.date, { weekday: "short" })}</td><td></td><td>Day off</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`; return; }
      // one row for each shift: a day with an early at one place and a late at another has two
      dayParts(r.s).forEach((s, i, all) => { const c = all.length > 1 ? calc(s) : r.c;
      h += `<tr class="clickable${wk ? " wkend" : ""}${i ? " more" : ""}" data-date="${r.key}" data-slot="${i}"><td>${fmt(r.date, { day: "2-digit", month: "short" })}</td><td>${fmt(r.date, { weekday: "short" })}</td><td>${s.start && s.end ? `${esc(s.start)}–${esc(s.end)}` : ""}${s.type ? `<br><small>${esc(s.type)}${s.wakingNight ? " + waking night" : ""}</small>` : ""}</td><td>${esc([empTag(s), ...(s.users || [])].filter(Boolean).join(" · "))}</td><td>${s.sleepIn ? '<span class="pill sleep">Yes</span>' : "No"}</td><td class="num">${s.dayHours == null || s.dayHours === "" ? "" : hrs(Number(s.dayHours) + (s.wakingNight ? Number(s.wakeHours) || 0 : 0))}</td><td class="num">${s.breakHrs ? hrs(s.breakHrs) : ""}</td><td class="num">${c.net ? hrs(c.net) : ""}</td><td class="num">${c.hourly ? gbp(c.hourly) : ""}</td><td class="num">${c.sleep ? gbp(c.sleep) : ""}</td><td class="num"><b>${gbp(c.total)}</b></td><td><span class="pill ${c.status.toLowerCase()}">${c.status}</span>${hd ? ` <span class="pill holiday${hd.status === "pending" ? " wait" : ""}">Holiday</span>` : ""}</td></tr>`;
      });
    });
    const holPay = holH ? est(holH) : null;
    h += `</tbody><tfoot><tr><td colspan="4">Total · ${t.shifts} shifts</td><td>${t.sleepIns}</td><td class="num">${hrs(t.dayHours)}</td><td class="num">${hrs(t.breaks)}</td><td class="num">${hrs(t.net)}</td><td class="num">${gbp(t.hourly)}</td><td class="num">${gbp(t.sleep)}</td><td class="num">${gbp(t.gross)}</td><td></td></tr>${holDays ? `<tr class="holtot"><td colspan="4">Holiday · ${holDays} day${holDays === 1 ? "" : "s"} (not in the total above)</td><td></td><td></td><td></td><td class="num">${hrs(holH)}</td><td></td><td></td><td class="num">${holPay != null ? `about ${gbp(holPay)}` : ""}</td><td></td></tr>` : ""}</tfoot>`;
    $("#sheet").innerHTML = h;
    // label every cell (the phone layout shows them) and mark where each week starts
    const heads = [...document.querySelectorAll("#sheet thead th")].map(x => x.textContent);
    document.querySelectorAll("#sheet tbody tr").forEach(tr => {
      [...tr.children].forEach((td, i) => { td.dataset.l = heads[i] || ""; if (td.textContent === "No") td.dataset.no = "1"; });
      if (!tr.classList.contains("off") && !tr.classList.contains("hol")) [5, 6, 7].forEach(i => { const td = tr.children[i]; if (td && !td.textContent) td.innerHTML = '<i class="mz" aria-hidden="true">0</i>'; });
      if (tr.dataset.date && !tr.classList.contains("more") && new Date(tr.dataset.date + "T12:00:00").getDay() === 1) tr.classList.add("wkstart");
    });
    document.querySelectorAll("#sheet tfoot tr").forEach(tr => [...tr.children].forEach((td, i) => { if (i) td.dataset.l = heads[i + 3] || ""; }));
    $("#calc").innerHTML = `<div class="hbars">
      <div class="preview"><span>${hrs(t.net)} net hrs${coViewId() === "all" && hasOthers(state.cfg) ? "" : ` × ${gbp(er.rate)}`}</span><span class="num">${gbp(t.hourly)}</span></div>
      <div class="preview"><span>${t.sleepIns} sleep-ins${coViewId() === "all" && hasOthers(state.cfg) ? "" : ` × ${gbp(er.sleepRate)}`}</span><span class="num">${gbp(t.sleep)}</span></div>
      <div class="preview" style="background:var(--day-soft)"><b>Gross pay</b><span class="num">${gbp(t.gross)}</span></div>
      <div class="preview" style="background:transparent;border:1px dashed var(--line)"><span>Unpaid breaks: ${hrs(t.breaks)} hrs × ${gbp(er.rate)} <span class="hint">(not paid)</span></span><span class="num" style="color:var(--muted)">${gbp(t.breaks * er.rate)}</span></div>${t.fares ? `<div class="preview" style="background:transparent;border:1px dashed var(--line)"><span>Bus fares on ${t.fareShifts} shift${t.fareShifts === 1 ? "" : "s"} <span class="hint">(paid by you, not on the timesheet)</span></span><span class="num" style="color:var(--muted)">${gbp(t.fares)}</span></div>` : ""}</div>`;
  }

  // ---------- views ----------
  // Screens: Overview, Stats (five panes under pills), Holiday, Community, Settings (the gear) and Log shift (the + button).
  const VIEWS = ["overview", "stats", "holiday", "community", "settings", "profile", "log", "rota"], PANES = ["earnings", "takehome", "spending", "forecast", "sheet"];
  // saved from older versions of the app, when these were tabs of their own
  const LEGACY = { sheet: ["stats", "sheet"], money: ["stats", "takehome"], forecast: ["stats", "forecast"] };
  function setPane(name) {
    if (name === "holiday") return show("holiday");
    if (!PANES.includes(name)) name = "earnings";
    state.pane = name;
    PANES.forEach(n => { $("#pane-" + n).hidden = n !== name; const b = $("#pill-" + n); b.setAttribute("aria-selected", String(n === name)); b.tabIndex = n === name ? 0 : -1; });
    $("#pane-" + name).querySelectorAll(".chartmo").forEach(el => el.classList.add("anim")); animSoon();
    try { localStorage.setItem("sb.pane", name); } catch (e) { }
  }
  // ---------- hello, and the money counting up ----------
  function renderHello(sm) {
    const el = $("#helloTxt"); if (!el) return;
    const first = String(state.cfg.name || "").trim().split(/\s+/)[0];
    el.textContent = first ? `Hello, ${first}` : "Hello";
    if (!state._cu && sm && sm.t && sm.t.gross > 0) { state._cu = true; countUp($("#view-" + state.view)); }
  }
  function countUp(root) {
    if (!root || (window.SBCalm ? window.SBCalm() : matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
    root.querySelectorAll(".hero .big, .pfstat b").forEach(el => {
      if (el.dataset.hold || (state.landed && el.id === "gross")) return; // the shift-saved count-up has it
      const txt = el.textContent.trim(), m = txt.match(/^(£)(-?[\d,]+(?:\.\d\d)?)$/);
      if (!m) return;
      const to = parseFloat(m[2].replace(/,/g, "")), dec = (m[2].split(".")[1] || "").length, t0 = performance.now();
      if (!(to > 0)) return;
      let last = "";
      const step = t => {
        // something else updated it (a new figure after saving a shift): stop, so the old figure isn't put back.
        // Before the first frame, compare with the figure the count started from.
        if (el.textContent !== (last || txt)) return;
        const p = Math.min(1, (t - t0) / 900), e = 1 - Math.pow(1 - p, 3);
        last = p < 1 ? m[1] + (to * e).toLocaleString("en-GB", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : txt;
        el.textContent = last; if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
  // Analytics (app/src/analytics.js): only the kind of action, never amounts, dates, names or notes, and nothing
  // at all unless the person accepted cookies.
  const track = {
    event: (n, p) => { try { window.sbTrack && window.sbTrack(n, p); } catch (e) {} },
    screen: v => { try { window.sbScreen && window.sbScreen(v); } catch (e) {} }
  };
  function show(view, pane) {
    if (state.needsSetup) return;
    if (LEGACY[view]) [view, pane] = LEGACY[view];
    if (view === "stats" && pane === "holiday") view = "holiday"; // Holiday used to be a Stats pane
    if (!VIEWS.includes(view)) view = "overview";
    if (view !== "rota" && rt.file) rotaReset();
    if (view !== "log" && rp.edit) { state.editing = null; repeatReset(todayStr); }
    state.view = view;
    track.screen(view + (pane ? "/" + pane : ""));
    document.body.dataset.view = view; if (typeof cmFabSync === "function") cmFabSync();
    VIEWS.forEach(v => { $("#view-" + v).hidden = v !== view; });
    if (view === "stats") setPane(pane || state.pane);
    if (view === "community") renderCommunity();
    if (view === "settings") renderAccount();
    $("#view-" + view).querySelectorAll(".chartmo").forEach(el => el.classList.add("anim")); animSoon();
    document.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.view === view)));
    $("#gear").setAttribute("aria-current", view === "settings" ? "page" : "false");
    document.querySelectorAll(".sidelink[data-go]").forEach(b => { if (b.dataset.go === view) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    try { localStorage.setItem("sb.view", view); } catch (e) { }
    window.scrollTo({ top: 0 });
    countUp($("#view-" + view));
    if (view === "overview") landTry();
  }
  document.querySelectorAll("[data-view],[data-go]").forEach(b => b.addEventListener("click", () => { const v = b.dataset.view || b.dataset.go; if (v === "log" && !state.editing) openLog(todayStr, "new"); show(v); }));
  // pills, and the links on Overview that jump to a pane
  $("#pills").addEventListener("click", e => { const b = e.target.closest("[data-pane]"); if (b) setPane(b.dataset.pane); });
  $("#pills").addEventListener("keydown", e => {
    const i = PANES.indexOf(state.pane), d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return; e.preventDefault(); const n = PANES[(i + d + PANES.length) % PANES.length]; setPane(n); $("#pill-" + n).focus();
  });
  document.addEventListener("click", e => { const g = e.target.closest("[data-gopane]"); if (g) show("stats", g.dataset.gopane); });
  $("#prev").onclick = () => { state.offset--; animNext = true; render(); };
  $("#next").onclick = () => { state.offset++; animNext = true; render(); };
  $("#cal").addEventListener("click", e => { const b = e.target.closest("button[data-date]"); if (b) { openLog(b.dataset.date); show("log"); } });
  $("#sheet").addEventListener("click", e => { const r = e.target.closest("tr[data-date]"); if (r) { openLog(r.dataset.date, Number(r.dataset.slot) || 0); show("log"); } });

  let toastT;
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3200); }
  function setSync(cls, text) { const el = $("#sync"); el.hidden = cls !== "warn" && cls !== "bad"; el.innerHTML = `<span class="dot ${cls}"></span><span>${esc(text)}</span>`; el.title = text; }

  // ---------- log form ----------
  function renderUserChips() {
    const all = new Set([...((curEmp() || state.cfg).serviceUsers || []), ...state.form.users]);
    $("#fUsers").innerHTML = [...all].map(u => `<button type="button" class="chip" aria-pressed="${state.form.users.has(u)}" data-u="${esc(u)}">${esc(u)}</button>`).join("") + `<button type="button" class="chip ghost" id="addUserToggle">+ Add workplace</button>`;
  }
  $("#fUsers").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "addUserToggle") { $("#addUserRow").hidden = false; $("#fNewUser").focus(); return; }
    const u = b.dataset.u; state.form.users.has(u) ? state.form.users.delete(u) : state.form.users.add(u); renderUserChips(); preview();
  });
  $("#addUserBtn").onclick = () => { const v = $("#fNewUser").value.trim(); if (!v) return; state.form.users.add(v); $("#fNewUser").value = ""; $("#addUserRow").hidden = true; renderUserChips(); };
  $("#fNewUser").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("#addUserBtn").click(); } });
  // Log a shift offers the person's own shifts, and Waking night and Sleep-in are always there (as at sign-up).
  const FIXED_TYPES = { "Waking night": { name: "Waking night", paid: "hours", start: "20:00", end: "08:00", breakHrs: 0 }, "Sleep-in": { name: "Sleep-in", paid: "sleep", start: "20:00", end: "08:00", breakHrs: 0 } };
  // the shift types of the company picked in Log a shift (the main job's, or another company's own list)
  const curEmp = () => (state.form.emp && state.form.emp !== MAIN ? employerOf({ employer: state.form.emp }, state.cfg) : null);
  const empFare = () => Number((curEmp() || state.cfg).busFare) || 0;
  const logTypes = () => typesFor(curEmp());
  // the shift types a company offers: its own, or the main job's until it has some
  function typesFor(co) {
    const own = co && (co.shiftTypes || []).length ? co.shiftTypes : shiftTypes(), have = new Set(own.map(t => t.name.toLowerCase()));
    return [...own, ...FIXED_SHIFTS.filter(n => !have.has(n.toLowerCase())).map(n => ({ ...FIXED_TYPES[n] }))];
  }
  // Sleep-in on its own (picked as the shift, or an old shift with no paid hours) is paid a set amount, not by the hour.
  function sleepOnlyNow() {
    if (!state.form.sleep || state.form.extra === "sleep") return false;
    const t = logTypes().find(x => x.name === state.form.type);
    return t ? t.paid === "sleep" : !hasDayHrs({ dayHours: $("#fHours").value === "" ? null : Number($("#fHours").value) });
  }
  function sleepUI() {
    const sleepOnly = sleepOnlyNow(), x = state.form.extra;
    $("#fHoursRow").hidden = sleepOnly;
    // what comes straight after the shift (a sleep-in or a waking night) is the person's choice: a tick box, then its own
    // times and pay. The boxes need a shift with times first, and stay visible while ticked so they can be unticked.
    const hasTimes = !!($("#fStart").value && $("#fEnd").value), canTick = hasTimes && !sleepOnly && state.form.type !== "Waking night";
    $("#fSleepAddRow").hidden = !canTick && x !== "sleep"; $("#fSleepAdd").checked = x === "sleep";
    $("#fWakeAddRow").hidden = !canTick && x !== "wake"; $("#fWakeAdd").checked = x === "wake";
    $("#fSleepBox").hidden = x !== "sleep"; $("#fWakeBox").hidden = x !== "wake";
    // pay boxes: a sleep-in has its own amount (blank = usual); a waking night has its own hourly rate (blank = the shift's)
    $("#fSleepRateField").hidden = !state.form.sleep;
    // the pay boxes start on the usual amounts, so there is nothing to explain; typing over one changes it for this shift only
    const fillPay = (id, v) => { const el = $(id); if (el.value === "" || el.value === el.dataset.def) { el.value = v > 0 ? String(v) : ""; el.dataset.def = el.value; } };
    fillPay("#fSleepRate", formUsual().sleepRate);
    $("#fRateLbl").textContent = /\bwaking\b/i.test(state.form.type || "") ? "Hourly rate for the waking night (£)" : "Hourly rate for this shift (£)";
    $("#fRate").closest(".field").hidden = sleepOnly;
    const dayRate = Number($("#fRate").value) > 0 ? Number($("#fRate").value) : formUsual().rate;
    fillPay("#fWakeRate", dayRate);
    const sleepPay = gbp(Number($("#fSleepRate").value) > 0 ? Number($("#fSleepRate").value) : formUsual().sleepRate);
    const dayNet = Math.max(0, (Number($("#fHours").value) || 0) - (Number($("#fBreak").value) || 0)), wh = Number($("#fWakeHours").value) || 0;
    const wr = Number($("#fWakeRate").value) > 0 ? Number($("#fWakeRate").value) : dayRate;
    $("#fSleepNote").hidden = !state.form.sleep && x !== "wake";
    $("#fSleepNoteTxt").textContent = x === "wake" ? (wh > 0 ? `Your shift: ${hrs(dayNet)} paid hours, then the waking night: ${hrs(wh)} hours at ${gbp(wr)} an hour.` : "Set when the waking night starts and finishes.")
      : sleepOnly ? `Sleep-in: paid ${sleepPay}, not by the hour.` : `Your shift: ${hrs(dayNet)} paid hours, then the sleep-in, ${sleepPay}.`;
  }
  // the employer picked in Log a shift (MAIN = the main job); its rates are the form's usual rates
  const formUsual = () => usualRates({ employer: state.form.emp }, state.cfg);
  const usualRate = () => formUsual().rate > 0 ? String(formUsual().rate) : "";
  // Company buttons in Log a shift; "+ Add company" adds another company right here (its rate; the rest in Settings)
  function renderEmpChips() {
    const on = hasOthers(state.cfg);
    $("#fEmpField").hidden = false;
    if (state.form.emp !== MAIN && !employerOf({ employer: state.form.emp }, state.cfg)) state.form.emp = MAIN;
    const add = otherEmps(state.cfg).length < MAX_EMPLOYERS ? `<button type="button" class="chip ghost" id="fAddCoToggle">+ Add company</button>` : "";
    $("#fEmp").innerHTML = (on ? employerList(state.cfg).map(e => `<button type="button" class="chip" data-emp="${esc(e.id)}" aria-pressed="${(state.form.emp || MAIN) === e.id}">${esc(e.name)}</button>`).join("") : "") + add;
  }
  async function addLogCompany() {
    const name = $("#fNewCo").value.replace(/\s+/g, " ").trim().slice(0, 40), rate = Number($("#fNewCoRate").value), err = $("#fCoErr");
    const say = t => { err.textContent = t; err.hidden = !t; };
    if (!name) { say("Type the company name."); $("#fNewCo").focus(); return; }
    if (employerList(state.cfg).some(e => e.name.toLowerCase() === name.toLowerCase())) { say(`${name} is already in your list.`); return; }
    if (!(rate > 0) || rate > 200) { say("Type the hourly rate at this company."); $("#fNewCoRate").focus(); return; }
    say("");
    const co = cleanEmployer({ name, rate, kind: state.cfg.workType, periodStartDay: state.cfg.periodStartDay, busFare: state.cfg.busFare }, otherEmps(state.cfg).length);
    const next = { ...state.cfg, employers: [...otherEmps(state.cfg), co] };
    if (state.db) { try { await S.main().set(next); } catch (e) { say("The company didn't save. Try again."); return; } }
    state.cfg = next; $("#fNewCo").value = ""; $("#fNewCoRate").value = ""; $("#fAddCoRow").hidden = true;
    setEmp(co.id);
    toast(`${name} added. Change its sleep-in rate, pay month and shifts in Settings, Work and pay.`);
  }
  $("#fAddCoBtn").addEventListener("click", addLogCompany);
  ["#fNewCo", "#fNewCoRate"].forEach(id => $(id).addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); addLogCompany(); } }));
  // picking an employer moves the pay boxes to its rates, unless the person typed their own for this shift
  function setEmp(id) {
    const was = formUsual(), wasFare = empFare();
    state.form.emp = id || MAIN;
    // each company has its own shift types, workplaces and bus fare
    if (state.form.type && !logTypes().some(t => t.name === state.form.type)) state.form.type = null;
    if (Number($("#fFare").value || 0) === wasFare) $("#fFare").value = empFare() || 0;
    renderPresets(); renderUserChips(); fareUsualUI();
    const now = formUsual();
    if ($("#fRate").value === "" || Number($("#fRate").value) === was.rate) $("#fRate").value = now.rate > 0 ? String(now.rate) : "";
    const sr = $("#fSleepRate"); if (sr.value === "" || Number(sr.value) === was.sleepRate) { sr.value = ""; sr.dataset.def = ""; }
    renderEmpChips(); sleepUI(); preview();
  }
  $("#fEmp").addEventListener("click", e => {
    if (e.target.closest("#fAddCoToggle")) { $("#fAddCoRow").hidden = false; $("#fNewCo").focus(); return; }
    const b = e.target.closest("[data-emp]"); if (b) setEmp(b.dataset.emp);
  });
  function renderPresets() {
    $("#fPreset").innerHTML = logTypes().map((t, i) => `<button type="button" data-pre="${i}" aria-pressed="${state.form.type === t.name}">${esc(t.name)} · ${esc(t.start)}–${esc(t.end)}</button>`).join("");
  }
  function applyType(t) {
    if (t.employer && hasOthers(state.cfg)) { state.form.emp = employerOf(t, state.cfg) ? t.employer : MAIN; renderEmpChips(); }
    state.form.type = t.name; clearExtra();
    $("#fStart").value = t.start || ""; $("#fEnd").value = t.end || "";
    const h = typeHours(t);
    $("#fHours").value = h == null ? "" : h; $("#fBreak").value = h == null ? "" : (t.breakHrs ?? "");
    $("#fRate").value = Number(t.rate) > 0 ? t.rate : usualRate(); $("#fSleepRate").value = "";
    if (t.paid === "both" && t.start && h) {
      // an old "hours + sleep-in" type: the hours are the shift, then the sleep-in runs to the type's finish
      $("#fEnd").value = addHrs(t.start, h); state.form.extra = "sleep";
      $("#fSleepStart").value = $("#fEnd").value; $("#fSleepEnd").value = t.end || "";
    }
    setSleep(t.paid !== "hours"); renderPresets();
    if (t.start && t.paid !== "both") $("#fStart").dispatchEvent(new Event("change"));
  }
  // add a new shift name right here; it joins the person's shift list (saved with Settings' list)
  $("#fAddType").addEventListener("click", () => { $("#fAddTypeRow").hidden = false; $("#fNewType").focus(); });
  async function addLogType() {
    const co = curEmp() && (curEmp().shiftTypes || []).length ? curEmp() : null, base = co ? co.shiftTypes : shiftTypes();
    const own = base.map(t => t.name).filter(n => !FIXED_SHIFTS.includes(n));
    const r = checkShiftName($("#fNewType").value, own), e = $("#fTypeErr");
    if (r.error) { e.textContent = r.error; e.hidden = false; return; }
    const st = $("#fStart").value, en = $("#fEnd").value, b = Number($("#fBreak").value) || 0;
    const t = { name: r.name, paid: "hours", start: st || "09:00", end: en || "17:00", hours: null, breakHrs: b, rate: null };
    const list = [...base.map(x => ({ ...x })), t];
    e.hidden = true; $("#fNewType").value = ""; $("#fAddTypeRow").hidden = true;
    state.cfg = co ? { ...state.cfg, employers: (state.cfg.employers || []).map(x => (x.id === co.id ? { ...x, shiftTypes: list } : x)) } : { ...state.cfg, shiftTypes: list };
    if (state.db) { try { await S.main().set({ ...state.cfg }); } catch (e2) { toast("The new shift didn't save to your list"); } }
    state.form.type = t.name; setSleep(false); renderPresets(); preview();
    toast(`${t.name} added to your shifts`);
  }
  $("#fAddTypeBtn").addEventListener("click", addLogType);
  $("#fNewType").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); addLogType(); } });
  $("#fNewType").addEventListener("input", () => { $("#fTypeErr").hidden = true; });
  $("#fPreset").addEventListener("click", e => {
    const b = e.target.closest("[data-pre]"); if (!b) return;
    const t = logTypes()[Number(b.dataset.pre)]; if (!t) return;
    if (state.form.type === t.name) { clearType(); return; }   // tap the picked shift again to undo it
    applyType(t);
  });
  function clearType() {
    state.form.type = null; clearExtra();
    ["#fStart", "#fEnd", "#fHours", "#fBreak", "#fSleepRate"].forEach(id => { $(id).value = ""; }); $("#fRate").value = usualRate();
    setSleep(false); renderPresets(); preview();
    $("#fPreset button")?.focus();
    toast("Shift type cleared");
  }
  $("#fSleepRate").addEventListener("input", () => { sleepUI(); preview(); });
  // changing the times works out the paid hours (not for a sleep-in on its own, which isn't paid by the hour)
  ["#fStart", "#fEnd"].forEach(id => $(id).addEventListener("change", () => {
    if (!sleepOnlyNow() && $("#fStart").value && $("#fEnd").value) $("#fHours").value = spanHrs($("#fStart").value, $("#fEnd").value);
    // the part straight after follows on from the shift's finish
    if (id === "#fEnd" && $("#fEnd").value) { if (state.form.extra === "sleep") $("#fSleepStart").value = $("#fEnd").value; if (state.form.extra === "wake") { $("#fWakeStart").value = $("#fEnd").value; wakeHoursFromTimes(); } }
    preview();
  }));
  $("#fRate").addEventListener("input", () => { sleepUI(); preview(); });
  $("#fTypeInfoBtn").addEventListener("click", () => {
    const b = $("#fTypeInfoBtn"), open = b.getAttribute("aria-expanded") !== "true", d = $("#fTypeInfo");
    b.setAttribute("aria-expanded", String(open)); d.classList.toggle("open", open); d.inert = !open;
  });
  // tick boxes for what comes straight after the shift: a sleep-in or a waking night (one of them), each with its own times and pay
  function clearExtra() {
    state.form.extra = null; state.form.wake = false;
    ["#fSleepStart", "#fSleepEnd", "#fWakeStart", "#fWakeEnd", "#fWakeHours", "#fWakeRate"].forEach(id => { $(id).value = ""; });
  }
  function wakeHoursFromTimes() { if ($("#fWakeStart").value && $("#fWakeEnd").value) $("#fWakeHours").value = spanHrs($("#fWakeStart").value, $("#fWakeEnd").value); }
  // a tick box needs the shift's times first; say so rather than leave a 0-hour shift
  const needTimes = box => { if ($("#fStart").value && $("#fEnd").value) return false; box.checked = false; toast("Pick your shift, or set its start and finish, first"); sleepUI(); return true; };
  const fixedEnd = name => (logTypes().find(t => t.name === name) || {}).end || "08:00";
  $("#fWakeAdd").addEventListener("change", () => {
    if ($("#fWakeAdd").checked && needTimes($("#fWakeAdd"))) return;
    const on = $("#fWakeAdd").checked; clearExtra();
    if (on) {
      state.form.extra = "wake"; state.form.wake = true;
      $("#fWakeStart").value = $("#fEnd").value; $("#fWakeEnd").value = fixedEnd("Waking night"); wakeHoursFromTimes();
    }
    setSleep(false);
    if (on) $("#fWakeStart-tp")?.focus();
  });
  $("#fSleepAdd").addEventListener("change", () => {
    if ($("#fSleepAdd").checked && needTimes($("#fSleepAdd"))) return;
    const on = $("#fSleepAdd").checked; clearExtra();
    if (on) { state.form.extra = "sleep"; $("#fSleepStart").value = $("#fEnd").value; $("#fSleepEnd").value = fixedEnd("Sleep-in"); }
    else $("#fSleepRate").value = "";
    setSleep(on);
    if (on) $("#fSleepStart-tp")?.focus();
  });
  ["#fWakeStart", "#fWakeEnd"].forEach(id => $(id).addEventListener("change", () => { wakeHoursFromTimes(); sleepUI(); preview(); }));
  ["#fWakeHours", "#fWakeRate", "#fHours", "#fBreak"].forEach(id => $(id).addEventListener("input", () => { sleepUI(); preview(); }));
  ["#fSleepStart", "#fSleepEnd"].forEach(id => $(id).addEventListener("change", preview));
  // sleep-in comes from the shift picked (Sleep-in, or an old "hours + sleep-in" type); we don't ask
  function setSleep(v) { state.form.sleep = v; sleepUI(); preview(); }
  ["#fStart", "#fEnd"].forEach(id => $(id).addEventListener("change", sleepUI));
  document.querySelectorAll("[data-h]").forEach(b => b.onclick = () => { $("#fHours").value = b.dataset.h; if (b.dataset.h === "12" && $("#fBreak").value === "") $("#fBreak").value = 2; preview(); });
  document.querySelectorAll("[data-b]").forEach(b => b.onclick = () => { $("#fBreak").value = b.dataset.b; preview(); });
  ["#fHours", "#fBreak", "#fFare"].forEach(s => $(s).addEventListener("input", preview));
  $("#fFareQuick").addEventListener("click", e => { const b = e.target.closest("[data-fare]"); if (!b) return; $("#fFare").value = state.cfg.busFare || 0; preview(); });
  $("#fDate").addEventListener("change", () => {
    const v = $("#fDate").value; if (!v) return;
    if (state.logKind === "holiday") { if (!$("#fHolTo").value || $("#fHolTo").value < v) $("#fHolTo").value = v; logHolCalc(); return; }
    // a new shift keeps what's been filled in when its date changes, and is added alongside any shift already on
    // that day; a holiday day opens the holiday; an existing shift moved to another day opens that day's shifts
    const isNew = state.isNew;
    if (!rp.touched) rp.days = new Set([parse(v).getDay()]);
    if (isNew && (rp.edit || !holidayOn(v))) { state.editing = v; state.logDate = v; state.slot = partsOf(v).length; state.logNotes = $("#fNotes").value; shiftLabels(); preview(); return; }
    openLog(v, isNew ? "new" : 0);
  });

  // "Usual" fare button follows the bus fare saved in settings
  function fareUsualUI() {
    const usual = empFare();
    $("#fFareUsual").hidden = !usual; $("#fFareUsual").textContent = `Usual · ${gbp(usual)}`;
  }
  function formShift() {
    const h = $("#fHours").value, b = $("#fBreak").value;
    const st = $("#fStart").value, en = $("#fEnd").value, rt = $("#fRate").value, x = state.form.extra;
    // with a part straight after, the shift's times run from the start to the end of that part; the day finish is kept too
    const xEnd = x === "wake" ? $("#fWakeEnd").value : x === "sleep" ? $("#fSleepEnd").value : "";
    const num = (v, d = 2) => v === "" || !(Number(v) > 0) ? null : Math.round(Number(v) * 10 ** d) / 10 ** d;
    const extra = x === "wake" ? { wakingNight: true, dayEnd: en || null, wakeStart: $("#fWakeStart").value || null, wakeEnd: $("#fWakeEnd").value || null, wakeHours: num($("#fWakeHours").value), wakeRate: (Number($("#fWakeRate").value) === (Number(rt) > 0 ? Number(rt) : formUsual().rate)) ? null : num($("#fWakeRate").value) }
      : x === "sleep" ? { dayEnd: en || null, sleepStart: $("#fSleepStart").value || null, sleepEnd: $("#fSleepEnd").value || null } : {};
    return { date: $("#fDate").value, type: state.form.type || null, start: st || null, end: (xEnd || en) || null, users: [...state.form.users], sleepIn: state.form.sleep, ...extra, ...(state.form.emp && state.form.emp !== MAIN && hasOthers(state.cfg) ? { employer: state.form.emp } : {}), ...(state.form.sleep && Number($("#fSleepRate").value) > 0 && Number($("#fSleepRate").value) !== formUsual().sleepRate ? { sleepRate: Math.round(Number($("#fSleepRate").value) * 100) / 100 } : {}), dayHours: h === "" ? null : Number(h), breakHrs: b === "" ? null : Number(b), rate: rt === "" || !(Number(rt) > 0) || Number(rt) === formUsual().rate ? null : Math.round(Number(rt) * 100) / 100, fare: !(Number($("#fFare").value) > 0) ? null : Math.round(Number($("#fFare").value) * 100) / 100, notes: $("#fNotes").value.trim() };
  }
  function preview() {
    const f = formShift();
    $("#fPreview").textContent = gbp(calc(f).total);
    const bk = f.dayHours != null ? Number(f.breakHrs) || 0 : 0;
    $("#fBreakNote").hidden = !bk;
    if (bk) $("#fBreakNote").textContent = `Unpaid break: ${hrs(bk)} hrs, worth ${gbp(bk * (Number(f.rate) > 0 ? f.rate : formUsual().rate))} at this shift's rate.`;
    const fare = Number(f.fare) || 0, pay = calc(f).total;
    $("#fFareNote").hidden = !(fare > 0 && pay > 0);
    if (fare > 0 && pay > 0) $("#fFareNote").textContent = `After your ${gbp(fare)} bus fare, this shift leaves you ${gbp(pay - fare)} before tax.`;
    const w = $("#restWarn");
    if (rp.every) return repeatPreview(f);
    if (!f.date || !worked(f)) { w.hidden = true; return; }
    const clash = sameDayClash(f);
    if (clash) { w.className = "banner bad"; w.hidden = false; w.textContent = `These times overlap your ${clash.type || "other shift"} on this day (${clash.start}–${clash.end}). Change the times, or open that shift above to edit it.`; return; }
    const m = new Map(state.shifts); m.set(f.date, dayView(buildDay(withSlot(f))));
    const x = restDay(f.date, m), nx = restDay(ymd(addDays(parse(f.date), 1)), m);
    const ov = overlapOf(f, m);
    if (ov) {
      const o = m.get(ov.key), name = o.type || (o.sleepIn ? "sleep-in" : "shift"), h = Math.floor(ov.mins / 60), mn = ov.mins % 60;
      const len = (h ? `${h} hour${h === 1 ? "" : "s"}` : "") + (h && mn ? " " : "") + (mn ? `${mn} minutes` : "");
      w.className = "banner bad"; w.hidden = false;
      w.textContent = `These times overlap your ${name} on ${fmt(parse(ov.key), { weekday: "short", day: "numeric", month: "short" })} (${o.start}–${o.end}) by ${len}. Check the start and finish.`;
      return;
    }
    const worst = x.level === "red" || nx.level === "red" ? "red" : x.level === "amber" || nx.level === "amber" ? "amber" : "";
    if (!worst) { w.hidden = true; return; }
    w.className = "banner " + worst; w.hidden = false;
    const why = (x.level === worst ? x.reasons[0] : nx.reasons[0]) || x.reasons[0] || nx.reasons[0];
    w.textContent = (worst === "red" ? (/sleep-in, then another day shift/.test(why) ? "Long stretch on duty: " : "Not resting enough: ") : "Watch your rest: ") + why + ".";
  }

  // slot: which shift on the day to open (0 = the first); one past the last opens a new shift on that day
  // slot "new" = a fresh shift added alongside any already on that day (Log shift button, picking a new date);
  // a number = that shift, for editing (tapping a day in the calendar, recent shifts or the timesheet)
  // preset: fill the form from this shift instead (changing a repeating shift)
  function openLog(date, slot = 0, preset = null) {
    const parts = partsOf(date);
    state.slot = slot === "new" ? parts.length : Math.max(0, Math.min(Number(slot) || 0, parts.length));
    // a new shift stays new even if the day's shifts arrive or change while the form is open, so saving it never
    // overwrites a shift already on that day
    state.isNew = state.slot >= parts.length;
    const s = preset || parts[state.slot];
    repeatReset(date);
    state.editing = date;
    $("#fDate").value = date;
    state.form.users = new Set(s?.users || []);
    $("#fHours").value = s?.dayHours ?? "";
    $("#fBreak").value = s?.breakHrs ?? "";
    state.form.emp = s ? (employerOf(s, state.cfg) ? s.employer : MAIN) : (state.form.emp || MAIN);
    renderEmpChips();
    state.form.type = s?.type || null; clearExtra();
    $("#fStart").value = s?.start || ""; $("#fEnd").value = s?.dayEnd || s?.end || "";
    if (s?.wakingNight && s.wakeHours != null) {
      state.form.extra = "wake"; state.form.wake = true;
      $("#fWakeStart").value = s.wakeStart || ""; $("#fWakeEnd").value = s.wakeEnd || ""; $("#fWakeHours").value = s.wakeHours ?? ""; $("#fWakeRate").value = s.wakeRate ?? "";
    } else if (s?.sleepIn && (s.dayEnd || hasDayHrs(s))) {
      state.form.extra = "sleep"; $("#fSleepStart").value = s.sleepStart || ""; $("#fSleepEnd").value = s.sleepEnd || "";
    }
    $("#fRate").value = s?.rate ?? usualRate(); $("#fSleepRate").value = s?.sleepRate ?? "";
    $("#fNotes").value = s?.notes || "";
    $("#fFare").value = s ? (s.fare ?? 0) : empFare();
    fareUsualUI();
    setSleep(!!s?.sleepIn);
    state.logDate = date; state.logNotes = s?.notes || "";
    renderUserChips();
    renderPresets(); preview();
    // a day inside booked holiday opens as that holiday
    const hd = holidayOn(date);
    state.holEditing = hd ? hd.id : null; state.holTouched = !!hd;
    $("#fHolTo").value = hd ? (hd.to || hd.from) : date;
    $("#fHolHours").value = hd ? hd.hours : "";
    $("#fHolStatus").value = hd && statusOf(hd) === "approved" ? "approved" : "pending";
    $("#fHolRemove").checked = true;
    setLogKind(hd ? "holiday" : state.nextLogKind || "shift");
    state.nextLogKind = null;
  }
  function shiftLabels() {
    const date = state.logDate, parts = partsOf(date), n = parts.length, s = state.isNew ? undefined : parts[state.slot];
    const day = date ? fmt(parse(date), { weekday: "long", day: "numeric", month: "long" }) : "";
    $("#fDate").value = date; $("#fNotes").value = state.logNotes || "";
    $("#logTitle").textContent = s ? "Edit shift" : n ? "Add another shift" : "Log a shift"; $("#logRota").hidden = !!s;
    const note = !s && n ? `You already have ${n === 1 ? "a shift" : n + " shifts"} on ${day}. This one is saved alongside, so you can log work at two places on the same day.`
      : s && n > 1 ? `Shift ${state.slot + 1} of ${n} on ${day}. Your other ${n === 2 ? "shift stays as it is" : "shifts stay as they are"}.` : "";
    $("#editNote").hidden = !note; $("#editNote").textContent = note;
    $("#delBtn").hidden = !s; $("#delConfirm").hidden = true; $("#formError").hidden = true;
    $("#saveBtn").textContent = s ? "Save changes" : n ? "Add this shift" : "Save shift";
    renderParts();
    repeatUI();
  }
  // the shifts already on this day, and a button to add another one
  const partLabel = p => `${esc(p.type || (p.sleepIn ? "Sleep-in" : "Shift"))}${p.start && p.end ? ` <small>${esc(timesText(p))}</small>` : ""}${empTag(p) ? ` <small>${esc(empTag(p))}</small>` : ""}${(p.users || []).length ? ` <small>${esc(p.users.join(", "))}</small>` : ""}`;
  function renderParts() {
    const box = $("#fParts"), parts = partsOf(state.logDate);
    if (!parts.length || state.logKind === "holiday") { box.hidden = true; return; }
    box.innerHTML = `<span class="lbl">Shifts on this day</span><div class="fpartrow">${parts.map((p, i) => `<button type="button" class="fpart" data-slot="${i}" aria-pressed="${!state.isNew && i === state.slot}">${partLabel(p)}</button>`).join("")}<button type="button" class="fpart add" data-slot="new" aria-pressed="${!!state.isNew}"><span aria-hidden="true">+</span> Another shift</button></div>`;
    box.hidden = false;
  }
  $("#fParts").addEventListener("click", e => { const b = e.target.closest("[data-slot]"); if (!b) return; const nw = b.dataset.slot === "new"; if (nw ? state.isNew : !state.isNew && Number(b.dataset.slot) === state.slot) return; openLog(state.logDate, nw ? "new" : Number(b.dataset.slot)); });
  // the day's shifts with the one in the form in its place (or added), and any other shift that day whose times it overlaps
  const withSlot = f => { const ps = partsOf(f.date); if (f.date === state.logDate && !state.isNew && state.slot < ps.length) ps[state.slot] = f; else ps.push(f); return ps; };
  function sameDayClash(f) {
    const a = spanOf(f); if (!a) return null;
    return partsOf(f.date).find((p, i) => { if (f.date === state.logDate && !state.isNew && i === state.slot) return false; const b = spanOf({ ...p, date: f.date }); return b && a.st < b.en && b.st < a.en; }) || null;
  }
  // ---------- Log: shift or holiday ----------
  const holidayOn = date => holList().find(h => kindOf(h) === "leave" && ["approved", "pending"].includes(statusOf(h)) && h.from <= date && (h.to || h.from) >= date);
  function setLogKind(k) {
    state.logKind = k;
    const hol = k === "holiday", h = state.holEditing ? state.holidays.get(state.holEditing) : null;
    $("#fKind").querySelectorAll("[data-k]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.k === k)));
    $("#logForm").classList.toggle("holmode", hol); $("#fHolBox").hidden = !hol; renderParts();
    $("#fDateLbl").textContent = hol ? "First day off" : "Shift date";
    if (!hol) { shiftLabels(); return; }
    if (h) { $("#fDate").value = h.from; $("#fNotes").value = h.note || ""; }
    else { if (state.logNotes && $("#fNotes").value === state.logNotes) $("#fNotes").value = ""; }
    $("#logTitle").textContent = h ? "Edit holiday" : "Book holiday"; $("#logRota").hidden = true;
    $("#saveBtn").textContent = h ? "Save changes" : "Save holiday";
    $("#delBtn").hidden = !h; $("#delConfirm").hidden = true; $("#formError").hidden = true;
    $("#editNote").hidden = !h;
    if (h) $("#editNote").textContent = `This day is part of your holiday${h.from === (h.to || h.from) ? "" : ` from ${dShort(h.from)} to ${dShort(h.to)}`}. Change it here, or switch to Shift to log a shift instead.`;
    logHolCalc();
  }
  $("#fKind").addEventListener("click", e => {
    const b = e.target.closest("[data-k]"); if (!b || b.dataset.k === state.logKind) return;
    if (b.dataset.k === "holiday" && !state.holEditing) { const d = $("#fDate").value || state.logDate; $("#fHolTo").value = d; state.holTouched = false; $("#fHolHours").value = ""; }
    setLogKind(b.dataset.k);
  });
  // the shifts the holiday covers, the hours, what it pays and what's left
  function logHolCalc() {
    const f = $("#fDate").value, t = $("#fHolTo").value || f, box = $("#fHolShifts");
    if (!f || t < f) { box.hidden = true; $("#fHolPreview").hidden = true; return; }
    const r = rotaHours(state.shifts, f, t, state.cfg, holCfg());
    state.logHolRota = r;
    if (r.source === "estimate") { box.hidden = true; $("#fHolHint").textContent = `no shifts logged · about ${r.estimateDays} working day${r.estimateDays === 1 ? "" : "s"} × ${hrs(r.perDay)} hrs`; }
    else {
      box.innerHTML = `<div class="hint">${r.days.length ? "Shifts this covers:" : "You're not down to work on these days."}</div>` + r.days.map(d => `<div class="row"><span>${fmt(parse(d.date), { weekday: "short", day: "numeric", month: "short" })} · ${d.source === "shift" ? hlShiftLabel(d) : "your normal week"}</span><span>${hrs(d.hours)} hrs</span></div>`).join("") + (r.days.length > 1 ? `<div class="row tot"><span>Total</span><span>${hrs(r.total)} hrs</span></div>` : "");
      box.hidden = false; $("#fHolHint").textContent = "from your rota · you can change it";
    }
    if (!state.holTouched) $("#fHolHours").value = r.total;
    const logged = r.days.filter(d => d.source === "shift").length;
    $("#fHolRemoveRow").hidden = !logged;
    $("#fHolRemoveTxt").textContent = `Take ${logged === 1 ? "the shift on this day" : `the ${logged} shifts on these days`} out of my log, because I won't work ${logged === 1 ? "it" : "them"}`;
    logHolPreview();
  }
  function logHolPreview() {
    const box = $("#fHolPreview"), raw = $("#fHolHours").value, h = Number(raw);
    if (raw === "" || !(h > 0)) { box.hidden = true; return; }
    const sm = holSummary(), per = holCfg().hoursPerDay, ed = state.holEditing ? state.holidays.get(state.holEditing) : null;
    const old = ed && statusOf(ed) === "approved" ? Number(ed.hours) || 0 : 0, pend = $("#fHolStatus").value === "pending", after = sm.left + old - h;
    const R = [`<div class="pv"><span>Holiday hours</span><b>${hrsTxt(h)} (${asDays(h, per)})</b></div>`];
    if (sm.mode === "rolledup") R.push(`<div class="pv"><span>Holiday pay</span><b>already paid on your payslips</b></div>`);
    else if (sm.pay.weeks) { const e = payEstimate(h, sm.pay, state.cfg.hourlyRate); R.push(`<div class="pv"><span>Estimated holiday pay</span><b>${e.extras && e.low < e.likely - 0.5 ? `${gbp(e.low)} – ${gbp(e.likely)}` : gbp(e.likely)}</b></div>`); }
    R.push(`<div class="pv"><span>Holiday left ${pend ? "if it's approved" : "after this"}</span><b>${hrsTxt(after)}</b></div>`);
    if (after < 0) R.push(`<div class="hint warn">That's ${hrsTxt(-after)} more than you've built up so far.</div>`);
    box.innerHTML = R.join(""); box.hidden = false;
  }
  $("#fHolTo").addEventListener("change", () => { if ($("#fHolTo").value && $("#fHolTo").value < $("#fDate").value) $("#fHolTo").value = $("#fDate").value; logHolCalc(); });
  $("#fHolHours").addEventListener("input", () => { state.holTouched = true; logHolPreview(); });
  $("#fHolStatus").addEventListener("change", logHolPreview);
  async function saveLogHoliday() {
    const f = $("#fDate").value, t = $("#fHolTo").value || f, h = Number($("#fHolHours").value), note = $("#fNotes").value.trim().slice(0, 60);
    const err = m => { $("#formError").textContent = m; $("#formError").hidden = false; };
    if (!f) return err("Pick the first day of your holiday.");
    if (t < f) return err("The last day can't be before the first day.");
    if ($("#fHolHours").value === "" || !(h >= 0)) return err("Add how many holiday hours this uses.");
    if (Math.round((parse(t) - parse(f)) / 864e5) > 366) return err("Book a year or less at a time.");
    const overlap = holList().find(x => x.id !== state.holEditing && kindOf(x) === "leave" && ["pending", "approved"].includes(statusOf(x)) && x.from <= t && (x.to || x.from) >= f);
    if (overlap) return err(`You already have holiday from ${dShort(overlap.from)} to ${dShort(overlap.to || overlap.from)}. Open that day to change it.`);
    if (!state.db) return err("Saving isn't available. Sign in again.");
    const r = rotaHours(state.shifts, f, t, state.cfg, holCfg());
    const id = state.holEditing || f + "-" + Math.random().toString(36).slice(2, 6), prev = state.holEditing ? state.holidays.get(state.holEditing) || {} : {};
    const doc = { ...prev, kind: "leave", from: f, to: t, hours: Math.round(h * 4) / 4, note, status: $("#fHolStatus").value,
      shifts: r.days.length ? r.days.map(d => ({ date: d.date, hours: d.hours })) : null, createdAt: prev.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    $("#saveBtn").disabled = true;
    try {
      await S.holidays().doc(id).set(doc);
      const drop = !$("#fHolRemoveRow").hidden && $("#fHolRemove").checked ? r.days.filter(d => d.source === "shift").map(d => d.date) : [];
      for (const k of drop) { try { await S.shifts().doc(k).delete(); } catch (e3) { } }
      track.event("book_holiday", { status: doc.status === "pending" ? "pending" : "approved" });
      toast(`Holiday saved · ${hrsTxt(doc.hours)}${doc.status === "pending" ? " · waiting for approval" : ""}${drop.length ? ` · ${drop.length} shift${drop.length === 1 ? "" : "s"} taken out of your log` : ""}`);
      const label = $("#saveBtn").textContent;
      if (!state.holEditing) { landSet(f, 0); await saveTick($("#saveBtn")); }
      state.editing = null; show("overview"); saveTickReset($("#saveBtn"), label);
    } catch (e2) { err("The holiday didn't save. Check your connection and try again."); }
    finally { $("#saveBtn").disabled = false; }
  }

  function validate(s) {
    if (!s.date) return "Pick the shift date.";
    if (s.dayHours == null && !s.sleepIn) return "Add paid hours, or mark it as a sleep-in.";
    if (s.wakingNight && s.wakeHours != null && !(s.wakeHours > 0)) return "Set when the waking night starts and finishes.";
    if (s.wakingNight && s.wakeHours == null && state.form.extra === "wake") return "Set when the waking night starts and finishes.";
    if ((Number(s.dayHours) || 0) + (Number(s.wakeHours) || 0) > 24) return "The shift and waking night come to more than 24 hours. Check the times.";
    if (s.dayHours != null && (s.dayHours < 0 || s.dayHours > 24)) return "Paid hours must be between 0 and 24.";
    if (s.breakHrs != null && s.dayHours == null) return "A break needs paid hours too.";
    if ((s.start && !s.end) || (!s.start && s.end)) return "Add both the start and finish times, or neither.";
    if (s.rate != null && s.rate > 200) return "Check the hourly rate for this shift.";
    if (s.breakHrs != null && s.breakHrs >= s.dayHours) return "The break is as long as the shift. Check the hours.";
    if (s.fare != null && (!(s.fare >= 0) || s.fare > 200)) return "The bus fare should be between £0 and £200.";
    return "";
  }

  async function syncJotform(s) {
    if (!state.mcp) { setSync("ok", "Saved · private to you"); return; }
    const qa = [{ question_text: "Shift date", answer: s.date }, { question_text: "Workplace", answer: s.users.join(", ") }, { question_text: "Sleep-in?", answer: s.sleepIn ? "Yes" : "No" }];
    if (s.start && s.end) qa.push({ question_text: "Shift times", answer: `${s.type ? s.type + " " : ""}${s.start}–${s.end}` });
    if (s.dayHours != null) qa.push({ question_text: "Day hours", answer: String(s.dayHours) });
    if (s.breakHrs != null) qa.push({ question_text: "Break (hours)", answer: String(s.breakHrs) });
    if (s.notes) qa.push({ question_text: "Notes", answer: s.notes });
    setSync("", "Sending to Jotform…");
    try {
      const res = await state.mcp.callTool("Jotform", "create_submission", { question_answers: qa }, { cache: false });
      const id = res?.payload?.data?.submission_id || null;
      if (id && state.db) { try { await S.shifts().doc(s.date).update({ jotformId: id }); } catch (e) { } }
      setSync("ok", "Synced to Jotform");
    } catch (e) {
      const msg = { needs_reauth: "Reconnect Jotform in Settings → Connectors", server_not_connected: "Add the Jotform connector to sync", not_in_manifest: "Jotform sync is turned off for this page", approval_required: "Allow Jotform to sync copies", blocked_by_policy: "Jotform is blocked by your organisation" }[e?.code] || "Saved here · Jotform copy did not send";
      setSync("warn", msg);
    }
  }

  $("#logForm").addEventListener("submit", async e => {
    e.preventDefault();
    if (state.logKind === "holiday") return saveLogHoliday();
    const s = formShift(); const err = validate(s);
    if (rp.every) return saveRepeat(s, err);
    const was = state.isNew ? null : partsOf(s.date)[state.slot];
    const clash = !err && sameDayClash(s);
    if (err || clash) { $("#formError").textContent = err || `These times overlap your ${clash.type || "other shift"} on this day (${clash.start}–${clash.end}). Change the times, or open that shift to edit it.`; $("#formError").hidden = false; return; }
    $("#formError").hidden = true;
    if (!state.db) { $("#formError").textContent = "Saving isn't available. Sign in again, or check that this browser allows site storage."; $("#formError").hidden = false; return; }
    $("#saveBtn").disabled = true;
    const before = state.lastGross;
    try {
      await S.shifts().doc(s.date).set(buildDay(withSlot(s)));
      if (was && was.pattern) await addSkips([{ id: was.pattern, date: was.date }]).catch(() => { });
      const newOnes = s.users.filter(u => !(state.cfg.serviceUsers || []).includes(u));
      if (newOnes.length) { state.cfg.serviceUsers = [...(state.cfg.serviceUsers || []), ...newOnes]; try { await S.main().set({ ...state.cfg }); } catch (e) { } }
      toast(`Shift saved · ${gbp(calc(s).total)}`);
      track.event("log_shift", { after: s.wakingNight ? "waking_night" : s.sleepIn && s.dayEnd ? "sleep_in" : s.sleepIn ? "sleep_in_only" : "none", new_shift: !!state.isNew, extra_shift_that_day: !!(state.isNew && state.slot > 0) });
      const label = $("#saveBtn").textContent;
      if (state.isNew) { landSet(s.date, calc(s).total, before); await saveTick($("#saveBtn")); }
      state.editing = null; show("overview"); saveTickReset($("#saveBtn"), label);
      syncJotform(s);
    } catch (e2) {
      $("#formError").textContent = e2?.code === "invalid_argument" ? "Shiftbuck couldn't save. Sign out and back in, then try again." : "The shift didn't save. Check your connection and try again.";
      $("#formError").hidden = false;
    } finally { $("#saveBtn").disabled = false; }
  });
  $("#delBtn").onclick = () => {
    const h = state.logKind === "holiday" && state.holEditing ? state.holidays.get(state.holEditing) : null;
    $("#delText").textContent = h ? `Delete your holiday ${h.from === (h.to || h.from) ? `on ${fmt(parse(h.from), { weekday: "long", day: "numeric", month: "long" })}` : `from ${dShort(h.from)} to ${dShort(h.to)}`}? Your holiday balance goes back up.` : (() => { const ps = partsOf(state.editing), p = ps[state.slot], day = fmt(parse(state.editing), { weekday: "long", day: "numeric", month: "long" }); return ps.length > 1 && p ? `Delete your ${p.type || "shift"}${p.start && p.end ? ` (${p.start}–${p.end})` : ""} on ${day}? Your other ${ps.length === 2 ? "shift" : "shifts"} that day ${ps.length === 2 ? "stays" : "stay"}.` : `Delete the shift on ${day}?`; })();
    $("#delConfirm").hidden = false;
  };
  $("#delNo").onclick = () => { $("#delConfirm").hidden = true; };
  $("#delYes").onclick = async () => {
    if (state.logKind === "holiday" && state.holEditing) {
      try { await S.holidays().doc(state.holEditing).delete(); toast("Holiday deleted"); state.editing = null; show("overview"); }
      catch (e) { $("#formError").textContent = "The holiday wasn't deleted. Try again."; $("#formError").hidden = false; }
      return;
    }
    try {
      const ps = partsOf(state.editing), gone = ps[state.slot];
      if (ps.length > 1) { ps.splice(state.slot, 1); await S.shifts().doc(state.editing).set(buildDay(ps)); }
      else await S.shifts().doc(state.editing).delete();
      if (gone && gone.pattern) await addSkips([{ id: gone.pattern, date: gone.date }]).catch(() => { });
      toast("Shift deleted"); state.editing = null; show("overview");
    }
    catch (e) { $("#formError").textContent = "The shift wasn't deleted. Try again."; $("#formError").hidden = false; }
  };

  // ---------- repeating shifts (logic in core/repeat.js) ----------
  const patList = () => state.rota.patterns || [];
  const patById = id => patList().find(p => p.id === id);
  const saveRota = patterns => { state.rota = { ...state.rota, patterns }; return S.rota().set(state.rota); };
  const writeDays = days => Promise.all([...days].map(([date, ps]) => ps.length ? S.shifts().doc(date).set(buildDay(ps)) : S.shifts().doc(date).delete()));
  const onHoliday = d => !!holidayOn(d);
  const shiftOnly = ({ date, pattern, checked, jotformId, ...t }) => t;
  const dayName = k => fmt(parse(k), { weekday: "short", day: "numeric", month: "short" });
  const shiftTimes = t => t.start && t.end ? timesText(t) : t.sleepIn ? "Sleep-in" : `${hrs(t.dayHours)} hrs`;
  // a renamed or removed workplace changes in the repeats too, so new weeks don't bring the old name back
  async function repeatUsers(change) {
    const next = patList().map(p => ({ ...p, shift: { ...p.shift, users: change(p.shift.users || []) } }));
    if (JSON.stringify(next) !== JSON.stringify(patList())) await saveRota(next);
  }
  // dates a pattern shouldn't fill again: the person changed or removed that day
  function addSkips(list) {
    const next = patList().map(p => { const d = list.filter(x => x.id === p.id).map(x => x.date); return d.length ? { ...p, skip: [...new Set([...(p.skip || []), ...d])].sort().slice(-200) } : p; });
    return saveRota(next);
  }
  function repeatReset(date) {
    rp.every = 0; rp.edit = null; rp.touched = false; rp.days = new Set([parse(date).getDay()]);
    $("#fRepUntil").value = ""; $("#logForm").classList.remove("repedit");
  }
  function repeatUI() {
    const was = state.isNew ? null : partsOf(state.logDate)[state.slot], own = !!(was && was.pattern && patById(was.pattern));
    if (own) rp.every = 0;
    $("#fRepField").hidden = own; $("#fRepNote").hidden = !own;
    $("#fRepeat").querySelectorAll("[data-every]").forEach(b => { b.setAttribute("aria-pressed", String(Number(b.dataset.every) === rp.every)); b.hidden = !!rp.edit && b.dataset.every === "0"; });
    $("#fRepMore").hidden = !rp.every;
    $("#fRepDays").querySelectorAll("[data-dow]").forEach(b => b.setAttribute("aria-pressed", String(rp.days.has(Number(b.dataset.dow)))));
    $("#fRepClear").hidden = !$("#fRepUntil").value;
    if (rp.every) $("#saveBtn").textContent = rp.edit ? "Save changes" : "Save repeating shift";
    else if (state.logKind !== "holiday") $("#saveBtn").textContent = was ? "Save changes" : partsOf(state.logDate).length ? "Add this shift" : "Save shift";
    if (!rp.edit) return;
    $("#logTitle").textContent = "Change a repeating shift"; $("#fDateLbl").textContent = "Changes start on";
    $("#editNote").hidden = false; $("#editNote").textContent = "Past shifts stay as they are, and so do days you've already changed or removed.";
    $("#delBtn").hidden = true; $("#fParts").hidden = true;
  }
  // what saving this repeat would do: the pattern, every day to write, and what gets added or left out
  function repeatPlan(s) {
    const old = rp.edit ? patById(rp.edit) : null;
    let p = { id: old ? old.id : "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), days: [...rp.days], every: rp.every, from: s.date,
      until: $("#fRepUntil").value || null, shift: shiftOnly(s), skip: old ? old.skip || [] : [], filled: null, paused: old ? !!old.paused : false };
    const days = old ? withoutRepeat(old.id, s.date, state.raw, partsOf) : new Map();
    const get = d => days.has(d) ? days.get(d) : partsOf(d);
    // a shift already saved stays on its day (it joins the repeat if the day is ticked), and the repeat carries on from the next day
    if (!old && !state.isNew && state.slot < partsOf(s.date).length) {
      const ps = [...partsOf(s.date)], on = repeatDates(p, s.date, s.date).length;
      ps[state.slot] = on ? { ...s, pattern: p.id, ...(s.date < todayStr ? { checked: true } : {}) } : s;
      days.set(s.date, ps); p.filled = s.date;
    }
    const r = fillRepeats([p], { today: todayStr, partsOf: get, onHoliday });
    r.days.forEach((ps, d) => days.set(d, ps));
    const added = [...days].flatMap(([d, ps]) => ps.filter(x => x.pattern === p.id).map(part => ({ date: d, part }))).sort((a, b) => a.date.localeCompare(b.date));
    // an already-saved shift that joins the repeat isn't one it adds
    return { old, pattern: r.patterns[0], days, added: !old && !state.isNew ? added.filter(a => a.date !== s.date) : added, skipped: r.skipped };
  }
  // under the Repeat choice: what will be added, and whether the run leaves enough rest
  function repeatPreview(f) {
    const w = $("#restWarn"), sum = $("#fRepSum"); w.hidden = true;
    if (!f.date || !worked(f)) { sum.textContent = "Add the times or paid hours to see what it adds."; return; }
    if (!rp.days.size) { sum.textContent = "Pick at least one day."; return; }
    const plan = repeatPlan(f), n = plan.added.length;
    const left = plan.skipped.filter(x => x.why !== "removed"), hol = left.filter(x => x.why === "holiday").length, clash = left.length - hol;
    const out = [hol ? `${hol} on holiday` : "", clash ? `${clash} where you already have a shift at that time` : ""].filter(Boolean).join(" and ");
    sum.textContent = (n ? `Adds ${n} shift${n === 1 ? "" : "s"} from ${dayName(plan.added[0].date)} to ${dayName(plan.added[n - 1].date)}.${plan.pattern.until ? "" : " More are added as the weeks go by."}`
      : f.date > addKey(todayStr, HORIZON) ? "Shifts appear 8 weeks before they start." : "No shifts to add with these days and dates.") + (out ? ` Leaves out ${out}.` : "");
    const m = new Map(state.shifts);
    plan.days.forEach((ps, d) => { if (ps.length) m.set(d, dayView(buildDay(ps))); else m.delete(d); });
    let bad = null;
    for (const a of [{ date: f.date }, ...plan.added]) for (const k of [a.date, addKey(a.date, 1)]) {
      const x = restDay(k, m); if (x.level !== "red" && x.level !== "amber") continue;
      if (!bad || (x.level === "red" && bad.level !== "red")) bad = { ...x, date: k };
    }
    if (!bad) return;
    w.className = "banner " + bad.level; w.hidden = false;
    w.textContent = `${bad.level === "red" ? "Not resting enough" : "Watch your rest"} with this repeat. ${dayName(bad.date)}: ${bad.reasons[0]}.`;
  }
  async function saveRepeat(s, err) {
    const until = $("#fRepUntil").value;
    const problem = err || (!rp.days.size ? "Pick at least one day it repeats on." : until && until < s.date ? "The last date is before the first one."
      : rp.edit && s.date < todayStr ? "Changes can start today or later. Past shifts stay as they were." : "")
      || (!rp.edit && state.isNew && sameDayClash(s) ? "These times overlap a shift already on this day. Change the times or the start date." : "");
    const fail = t => { $("#formError").textContent = t; $("#formError").hidden = false; };
    if (problem) return fail(problem);
    $("#formError").hidden = true;
    if (!state.db) return fail("Saving isn't available. Sign in again, or check that this browser allows site storage.");
    const plan = repeatPlan(s), before = state.lastGross, edit = !!plan.old, n = plan.added.length;
    $("#saveBtn").disabled = true;
    try {
      // the days first: if that fails, the pattern isn't saved and trying again does it all
      await writeDays(plan.days);
      await saveRota([...patList().filter(p => p.id !== plan.pattern.id), plan.pattern]);
      const newOnes = s.users.filter(u => !(state.cfg.serviceUsers || []).includes(u));
      if (newOnes.length) { state.cfg.serviceUsers = [...(state.cfg.serviceUsers || []), ...newOnes]; try { await S.main().set({ ...state.cfg }); } catch (e) { } }
      toast(edit ? "Repeating shift changed" : `Repeating shift saved · ${n} shift${n === 1 ? "" : "s"} added`);
      const label = $("#saveBtn").textContent;
      if (!edit && n) {
        const per = curPeriod(), here = plan.added.filter(a => a.date >= ymd(per.start) && a.date <= ymd(per.end));
        landSet((here[0] || plan.added[0]).date, here.reduce((t, a) => t + calc(a.part).total, 0), before);
        await saveTick($("#saveBtn"));
      }
      state.editing = null; repeatReset(todayStr);
      if (edit) openSettings("work"); else show("overview");
      saveTickReset($("#saveBtn"), label); renderRepeats();
    } catch (e) { fail("The repeating shift didn't save. Check your connection and try again."); }
    finally { $("#saveBtn").disabled = false; }
  }
  $("#fRepeat").addEventListener("click", e => { const b = e.target.closest("[data-every]"); if (!b) return; rp.every = Number(b.dataset.every); repeatUI(); preview(); });
  $("#fRepDays").addEventListener("click", e => { const b = e.target.closest("[data-dow]"); if (!b) return; const d = Number(b.dataset.dow); rp.touched = true; if (rp.days.has(d)) rp.days.delete(d); else rp.days.add(d); repeatUI(); preview(); });
  $("#fRepUntil").addEventListener("change", () => { repeatUI(); preview(); });
  $("#fRepClear").addEventListener("click", () => { $("#fRepUntil").value = ""; repeatUI(); preview(); });
  function openRepeat(id) {
    const p = patById(id); if (!p) return;
    const next = repeatDates(p, addKey(todayStr, 1), addKey(todayStr, 70))[0] || (p.from > todayStr ? p.from : addKey(todayStr, 1));
    state.nextLogKind = "shift"; openLog(next, "new", { ...p.shift, date: next });
    setLogKind("shift");
    rp.edit = id; rp.every = p.every || 1; rp.days = new Set(p.days); rp.touched = true; $("#fRepUntil").value = p.until && p.until >= next ? p.until : "";
    $("#logForm").classList.add("repedit"); shiftLabels(); preview(); show("log");
  }
  $("#fRepAll").addEventListener("click", () => { const was = partsOf(state.logDate)[state.slot]; if (was) openRepeat(was.pattern); });
  $("#repAdd").addEventListener("click", () => { openLog(todayStr, "new"); setLogKind("shift"); rp.every = 1; repeatUI(); preview(); show("log"); });

  // Settings → Work and pay: each repeat, with change, pause and delete
  function renderRepeats() {
    const list = patList();
    $("#repList").innerHTML = list.length ? `<ul class="replist">${list.map(p => {
      const ended = p.until && p.until < todayStr, when = [p.from > todayStr ? `starts ${dayName(p.from)}` : "", p.until ? `${ended ? "ended" : "until"} ${dayName(p.until)}` : "", p.paused ? "paused" : ""].filter(Boolean).join(" · ");
      return `<li class="${p.paused || ended ? "off" : ""}" data-id="${esc(p.id)}"><div class="repwhat"><b>${esc(p.shift.type || "Shift")} · ${esc(shiftTimes(p.shift))}</b><span>${esc(describeDays(p))}${empTag(p.shift) ? ` · ${esc(empTag(p.shift))}` : ""}${(p.shift.users || []).length ? ` · ${esc(p.shift.users.join(", "))}` : ""}</span>${when ? `<small>${esc(when)}</small>` : ""}</div>`
        + (state.repDel === p.id ? `<div class="repsure"><span>Upcoming shifts it added come off your log. Past ones stay.</span><button type="button" class="btn danger" data-rep="yes">Delete</button><button type="button" class="btn secondary" data-rep="no">Keep it</button></div>`
          : `<div class="repacts"><button type="button" data-rep="edit">Change</button>${ended ? "" : `<button type="button" data-rep="pause">${p.paused ? "Resume" : "Pause"}</button>`}<button type="button" data-rep="del">Delete</button></div>`) + `</li>`;
    }).join("")}</ul>` : `<p class="repnone">None yet. Work the same hours each week? Add them once and Shiftbuck logs them for you.</p>`;
  }
  async function repeatPause(id) {
    const p = patById(id); if (!p) return;
    if (!p.paused) {
      await writeDays(withoutRepeat(id, addKey(todayStr, 1), state.raw, partsOf));
      await saveRota(patList().map(x => x.id === id ? { ...x, paused: true, filled: todayStr } : x));
      toast("Paused. Its upcoming shifts are off your log.");
    } else {
      const r = fillRepeats([{ ...p, paused: false, filled: todayStr }], { today: todayStr, partsOf, onHoliday });
      await writeDays(r.days);
      await saveRota(patList().map(x => x.id === id ? r.patterns[0] : x));
      toast(`Back on · ${r.added.length} shift${r.added.length === 1 ? "" : "s"} added`);
    }
  }
  $("#repList").addEventListener("click", async e => {
    const b = e.target.closest("[data-rep]"); if (!b) return;
    const id = b.closest("[data-id]").dataset.id, a = b.dataset.rep;
    if (a === "edit") return openRepeat(id);
    if (a === "del" || a === "no") { state.repDel = a === "del" ? id : null; return renderRepeats(); }
    b.disabled = true;
    try {
      if (a === "pause") await repeatPause(id);
      else { await writeDays(withoutRepeat(id, addKey(todayStr, 1), state.raw, partsOf)); state.repDel = null; await saveRota(patList().filter(p => p.id !== id)); toast("Repeating shift deleted"); }
    } catch (e2) { toast("That didn't save. Try again."); }
    renderRepeats();
  });

  // Home: did last week's repeating shifts really happen? (a cancelled one would otherwise stay in the pay)
  const checkKey = x => `${x.date}|${x.part.pattern || "rota"}|${x.part.start || ""}`;
  function renderCheck() {
    const items = state.loaded ? toCheck(state.raw, todayStr, partsOf) : [];
    $("#ovCheck").hidden = !items.length; if (!items.length) return;
    $("#ovCheckList").innerHTML = items.map(x => `<label class="checkrow"><input type="checkbox" data-check="${esc(checkKey(x))}"${state.checkOff.has(checkKey(x)) ? "" : " checked"}><span><b>${esc(dayName(x.date))}</b><small>${esc(x.part.type || "Shift")} · ${esc(shiftTimes(x.part))}${empTag(x.part) ? ` · ${esc(empTag(x.part))}` : ""}</small></span><em class="num">${gbp(calc(x.part).total)}</em></label>`).join("");
    checkLabel(items);
  }
  function checkLabel(items) {
    const n = items.filter(x => state.checkOff.has(checkKey(x))).length;
    $("#ovCheckSave").textContent = !n ? (items.length === 1 ? "Yes, I worked it" : "Yes, I worked them all") : n === items.length ? (n === 1 ? "Remove it" : `Remove all ${n}`) : `Remove ${n} and keep the rest`;
  }
  $("#ovCheckList").addEventListener("change", e => { const c = e.target.closest("[data-check]"); if (!c) return; if (c.checked) state.checkOff.delete(c.dataset.check); else state.checkOff.add(c.dataset.check); checkLabel(toCheck(state.raw, todayStr, partsOf)); });
  $("#ovCheckSave").addEventListener("click", async () => {
    const items = toCheck(state.raw, todayStr, partsOf), gone = items.filter(x => state.checkOff.has(checkKey(x)));
    const asked = new Set(items.map(checkKey)), days = new Map();
    for (const date of new Set(items.map(x => x.date))) {
      days.set(date, partsOf(date).flatMap(part => { const k = checkKey({ date, part }); return !asked.has(k) ? [part] : state.checkOff.has(k) ? [] : [{ ...part, checked: true }]; }));
    }
    $("#ovCheckSave").disabled = true;
    try {
      await writeDays(days);
      const skip = gone.filter(x => x.part.pattern); if (skip.length) await addSkips(skip.map(x => ({ id: x.part.pattern, date: x.date })));
      state.checkOff.clear(); toast(gone.length ? `${gone.length} shift${gone.length === 1 ? "" : "s"} removed from your pay` : "Thanks, all confirmed");
    } catch (e) { toast("That didn't save. Try again."); }
    finally { $("#ovCheckSave").disabled = false; }
  });

  // ---------- rota import (reading and comparing is in core/rota.js; the file never leaves this device) ----------
  const colLetter = i => { let s = "", n = i; do { s = String.fromCharCode(65 + n % 26) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; };
  const rtWindow = () => ({ from: addKey(todayStr, -90), to: addKey(todayStr, 365) });
  // the company the rota is from (another company object, or null for the main job)
  const rtCo = () => (rt.co !== MAIN ? employerOf({ employer: rt.co }, state.cfg) : null);
  const rtTypes = () => typesFor(rtCo());
  // only this company's shifts are compared; _i remembers where each sits among all the day's shifts
  const rtLogged = d => partsOf(d).map((p, i) => ({ ...p, _i: i })).filter(p => employerId(p, state.cfg) === (rtCo()?.id || MAIN));
  function rtView() {
    const many = hasOthers(state.cfg); $("#rtCoF").hidden = !many;
    if (many) $("#rtCo").innerHTML = employerList(state.cfg).map(e => `<option value="${esc(e.id)}"${e.id === (rtCo()?.id || MAIN) ? " selected" : ""}>${esc(e.name)}</option>`).join("");
    $("#rtPick").hidden = rt.step !== "pick"; $("#rtSetup").hidden = rt.step !== "setup"; $("#rtCompare").hidden = rt.step !== "compare"; $("#rtErr").hidden = true;
  }
  const rtError = m => { $("#rtErr").textContent = m; $("#rtErr").hidden = false; };
  // forget the file: nothing from it stays in memory once the person leaves
  function rotaReset() {
    Object.assign(rt, { step: "pick", file: "", sheets: [], sheet: 0, rows: [], layout: "list", cols: null, info: null, who: "", codes: {}, items: [], cmp: [], pick: new Set(), notes: null, codeKey: "" });
    $("#rtFile").value = ""; $("#rtCodeList").innerHTML = ""; $("#rtRows").innerHTML = ""; rtView();
  }
  function openRota() { const from = state.view; rt.co = coViewId() === "all" ? MAIN : coViewId(); rotaReset(); if (from !== "rota") rt.from = from; show("rota"); }
  $("#rtCo").addEventListener("change", () => {
    rt.co = $("#rtCo").value; rt.codes = {}; rt.codeKey = "";
    if (rt.rows.length) { rt.step = "setup"; rtView(); rtRecalc(); } else if (rt.items.length) rtCompare();
  });
  $("#rtOpen").addEventListener("click", openRota);
  $("#logRota").addEventListener("click", openRota);
  $("#rtBack").addEventListener("click", () => show(rt.from || "overview"));
  $("#rtChoose").addEventListener("click", () => $("#rtFile").click());
  $("#rtOther").addEventListener("click", () => { rotaReset(); $("#rtFile").click(); });
  $("#rtBack2").addEventListener("click", () => { rt.step = rt.rows.length ? "setup" : "pick"; if (!rt.rows.length) rotaReset(); rtView(); });

  $("#rtFile").addEventListener("change", async () => {
    const f = $("#rtFile").files[0]; if (!f) return;
    rotaReset(); rt.file = f.name;
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    if (["pdf", "png", "jpg", "jpeg", "heic", "webp", "gif"].includes(ext)) return rtError("Reading a photo or a PDF needs AI, and that isn't ready yet. For now, use a calendar, Excel or CSV file.");
    if (ext === "xls") return rtError("Shiftbuck reads .xlsx files, not the older .xls. In Excel, choose Save As, then pick .xlsx or CSV.");
    if (!["ics", "xlsx", "csv", "txt"].includes(ext)) return rtError("Choose a calendar (.ics), Excel (.xlsx) or CSV file.");
    if (f.size > 5e6) return rtError("That file is over 5 MB. Save just the weeks you need and try again.");
    try {
      if (ext === "ics") {
        const r = parseICS(await f.text(), rtWindow());
        rt.notes = r.notes; rt.items = r.events.map(e => ({ date: e.date, start: e.start, end: e.end, place: e.place, title: e.title }));
        if (!rt.items.length) return rtError(`No shifts with a start and finish time were found in that calendar.${r.notes.allDay ? ` ${r.notes.allDay} all-day event${r.notes.allDay === 1 ? " was" : "s were"} left out.` : ""}`);
        return rtCompare();
      }
      if (ext === "xlsx") {
        const { readXlsx } = await import("./vendor/read-excel-file.js");
        rt.sheets = (await readXlsx(f)).map(s => ({ name: s.sheet, rows: s.data.slice(0, 3000).map(r => r.map(c => c == null ? "" : c)) })).filter(s => s.rows.length);
      } else rt.sheets = [{ name: "", rows: parseCSV(await f.text()) }];
      if (!rt.sheets.length || !rt.sheets[0].rows.length) return rtError("That file looks empty.");
      rt.file = f.name; rtSheet(0);
    } catch (e) { rtError("Shiftbuck couldn't read that file. Check it isn't password protected, or save it as CSV and try again."); }
  });

  function rtSheet(i) {
    rt.sheet = i; rt.rows = rt.sheets[i].rows; rt.layout = detectLayout(rt.rows, todayStr);
    rt.cols = guessList(rt.rows, todayStr); rt.info = gridInfo(rt.rows, todayStr); rt.who = ""; rt.codes = {}; rt.codeKey = "";
    rt.step = "setup"; rtSetup();
  }
  const COLS = [["date", "Date"], ["start", "Start"], ["end", "Finish"], ["range", "Start and finish together"], ["who", "Name"], ["type", "Shift or code"], ["place", "Workplace"]];
  function rtSetup() {
    rtView();
    $("#rtFileName").textContent = rt.file;
    $("#rtSheetF").hidden = rt.sheets.length < 2;
    $("#rtSheet").innerHTML = rt.sheets.map((s, i) => `<option value="${i}"${i === rt.sheet ? " selected" : ""}>${esc(s.name || "Sheet " + (i + 1))}</option>`).join("");
    document.querySelectorAll("#rtLayout [data-lay]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.lay === rt.layout)));
    const list = rt.layout === "list", hr = rt.cols.headerRow, width = Math.max(0, ...rt.rows.slice(0, 40).map(r => r.length));
    const label = i => { const h = String(rt.rows[hr]?.[i] ?? "").trim(), v = rt.rows.slice(hr + 1, hr + 8).map(r => r[i]).find(x => String(x ?? "").trim()); const t = String(h || (v instanceof Date ? "date" : v) || "").trim().slice(0, 22); return `${colLetter(i)}${t ? ": " + t : ""}`; };
    $("#rtCols").hidden = !list;
    $("#rtCols").innerHTML = list ? COLS.map(([k, name]) => `<div class="field"><label for="rtc-${k}">${name}</label><select id="rtc-${k}" data-col="${k}"><option value="-1">Not in this file</option>${Array.from({ length: width }, (_, i) => `<option value="${i}"${rt.cols.cols[k] === i ? " selected" : ""}>${esc(label(i))}</option>`).join("")}</select></div>`).join("") : "";
    rtWho(); rtRecalc();
  }
  // who is the person: a name column in a list, or a row in a grid
  function rtWho() {
    let names = [], text = "Which one is you?";
    if (rt.layout === "grid") { names = rt.info.people; text = "Which row is you?"; }
    else if (rt.cols.cols.who >= 0) names = [...new Set(listShifts(rt.rows, rt.cols, todayStr).map(x => x.who).filter(Boolean))];
    $("#rtWhoF").hidden = !names.length; $("#rtWhoL").textContent = text;
    const me = String(state.cfg.name || "").trim().toLowerCase(), first = me.split(/\s+/)[0];
    if (!names.includes(rt.who)) rt.who = names.length === 1 ? names[0] : me && names.find(n => n.toLowerCase() === me) || (first.length > 2 && names.filter(n => n.toLowerCase().includes(first)).length === 1 ? names.find(n => n.toLowerCase().includes(first)) : "") || "";
    $("#rtWho").innerHTML = `<option value="">Choose…</option>` + names.map(n => `<option value="${esc(n)}"${n === rt.who ? " selected" : ""}>${esc(n)}</option>`).join("");
  }
  const CODE_WORDS = { e: "early", l: "late", n: "night", ld: "long day", d: "day", wn: "waking night", si: "sleep-in" };
  function guessCode(code) {
    const lc = code.toLowerCase(), want = CODE_WORDS[lc], i = rtTypes().findIndex(t => t.name.toLowerCase() === lc || t.name.toLowerCase() === want);
    return { sel: i >= 0 ? "t" + i : "", start: "", end: "" };
  }
  function rtCodeMap() {
    const types = rtTypes(), map = {};
    for (const [code, c] of Object.entries(rt.codes)) {
      if (c.sel === "off") map[code] = "off";
      else if (/^t\d+$/.test(c.sel)) { const t = types[Number(c.sel.slice(1))]; if (t) map[code] = { start: t.start, end: t.end, type: t.name }; }
      else if (c.sel === "custom" && c.start && c.end) map[code] = { start: c.start, end: c.end };
    }
    return map;
  }
  // everything chosen so far -> the shifts to compare
  function rtRecalc() {
    let list = [];
    const askWho = !$("#rtWhoF").hidden;
    if (!askWho || rt.who) {
      if (rt.layout === "grid") list = gridShifts(rt.rows, rt.info, rt.who);
      else { list = listShifts(rt.rows, rt.cols, todayStr); if (rt.cols.cols.who >= 0) list = list.filter(x => x.who === rt.who); }
    }
    const codes = codesIn(list), key = codes.map(c => c.code).join("|");
    if (key !== rt.codeKey) {
      rt.codeKey = key; const old = rt.codes; rt.codes = {}; codes.forEach(c => { rt.codes[c.code] = old[c.code] || guessCode(c.code); });
      const types = rtTypes();
      $("#rtCodeList").innerHTML = codes.map(c => `<div class="rtcode" data-code="${esc(c.code)}"><b>${esc(c.code)}</b><small>${c.days} day${c.days === 1 ? "" : "s"}</small><select data-f="sel" aria-label="What ${esc(c.code)} means"><option value="">Choose…</option><option value="off">Not a shift (ignore)</option>${types.map((t, i) => `<option value="t${i}">${esc(t.name)} · ${esc(t.start)}–${esc(t.end)}</option>`).join("")}<option value="custom">Other times…</option></select><div class="rttimes" hidden><input type="time" data-f="start" aria-label="Starts"><span>to</span><input type="time" data-f="end" aria-label="Finishes"></div></div>`).join("");
      $("#rtCodeList").querySelectorAll(".rtcode").forEach(el => { const c = rt.codes[el.dataset.code]; el.querySelector("[data-f=sel]").value = c.sel; el.querySelector(".rttimes").hidden = c.sel !== "custom"; });
    }
    $("#rtCodes").hidden = !codes.length;
    const r = applyCodes(list, rtCodeMap()), win = rtWindow(), seen = new Set(), inside = [];
    let outside = 0;
    for (const x of r.shifts) { if (x.date < win.from || x.date > win.to) { outside++; continue; } const k = x.date + x.start + x.end; if (!seen.has(k)) { seen.add(k); inside.push(x); } }
    rt.items = inside.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    const f = $("#rtFound"), n = rt.items.length;
    f.hidden = askWho && !rt.who;
    f.textContent = !n ? (r.unmapped ? "Say what the codes mean above and your shifts will appear here." : "No shifts found yet. Check the columns above, or pick your name.")
      : `Found ${n} shift${n === 1 ? "" : "s"}, from ${dShort(rt.items[0].date)} to ${dShort(rt.items[n - 1].date)}.${r.unmapped ? ` ${r.unmapped} day${r.unmapped === 1 ? "" : "s"} with a code you haven't explained ${r.unmapped === 1 ? "is" : "are"} left out.` : ""}${outside ? ` ${outside} more ${outside === 1 ? "is" : "are"} too far from today and left out.` : ""}`;
    $("#rtNext").disabled = !n;
  }
  $("#rtSheet").addEventListener("change", () => rtSheet(Number($("#rtSheet").value)));
  $("#rtLayout").addEventListener("click", e => { const b = e.target.closest("[data-lay]"); if (!b || b.dataset.lay === rt.layout) return; rt.layout = b.dataset.lay; rt.who = ""; rt.codes = {}; rt.codeKey = ""; rtSetup(); });
  $("#rtCols").addEventListener("change", e => { const s = e.target.closest("[data-col]"); if (!s) return; rt.cols.cols[s.dataset.col] = Number(s.value); rt.codes = {}; rt.codeKey = ""; rtWho(); rtRecalc(); });
  $("#rtWho").addEventListener("change", () => { rt.who = $("#rtWho").value; rtRecalc(); });
  $("#rtCodeList").addEventListener("input", e => {
    const f = e.target.closest("[data-f]"), row = e.target.closest("[data-code]"); if (!f || !row) return;
    const c = rt.codes[row.dataset.code]; c[f.dataset.f] = f.value;
    if (f.dataset.f === "sel") row.querySelector(".rttimes").hidden = f.value !== "custom";
    rtRecalc();
  });
  $("#rtNext").addEventListener("click", rtCompare);

  // what a rota shift becomes on the log: the matching shift type's break and pay, else just its times
  function rtPart(x) {
    const co = rtCo(), types = rtTypes(), usual = usualRates({ employer: co?.id }, state.cfg).rate, busFare = Number((co || state.cfg).busFare) || 0, want = String(x.type || x.title || "").trim().toLowerCase();
    const t = (want && types.find(t => t.name.toLowerCase() === want)) || types.find(t => t.paid !== "both" && t.start === x.start && t.end === x.end);
    const sleep = !!t && t.paid === "sleep", place = String(x.place || "").trim().toLowerCase(), user = ((co || state.cfg).serviceUsers || []).find(u => place && u.toLowerCase() === place);
    const part = { date: x.date, type: t ? t.name : null, start: x.start, end: x.end, users: user ? [user] : [], sleepIn: sleep, dayHours: sleep ? null : spanHrs(x.start, x.end), breakHrs: sleep ? null : t ? Number(t.breakHrs) || 0 : 0,
      rate: t && Number(t.rate) > 0 && Number(t.rate) !== usual ? Number(t.rate) : null, fare: busFare > 0 ? busFare : null, notes: "", fromRota: true, ...(co ? { employer: co.id } : {}) };
    if (x.date < todayStr) part.checked = true; // a day that has gone is the person's word, so the Monday check doesn't ask again
    return part;
  }
  function rtCompare() {
    const dates = rt.items.map(x => x.date);
    rt.cmp = compareRota(rt.items, rtLogged, { from: dates[0], to: dates[dates.length - 1] });
    // a new shift that runs into one at another company is flagged and left for the person to tick
    rt.cmp.forEach(r => { if (r.kind === "new") r.clash = partsOf(r.date).find(p => employerId(p, state.cfg) !== (rtCo()?.id || MAIN) && p.start && p.end && overlaps(p, r.rota)) || null; });
    rt.pick = new Set(rt.cmp.flatMap((r, i) => r.kind === "new" ? (onHoliday(r.date) || r.clash ? [] : [i]) : r.kind === "differs" ? [i] : []));
    rt.step = "compare"; rtView(); rtRows();
  }
  const rtCount = k => rt.cmp.filter(r => r.kind === k).length;
  function rtRows() {
    const G = [["new", "New on your log"], ["differs", "Times are different"], ["missing", "On your log, not on the rota"], ["match", "Already on your log"]];
    const n = Object.fromEntries(G.map(([k]) => [k, rtCount(k)]));
    $("#rtSum").textContent = !(n.new || n.differs || n.missing) ? "Your log already matches this rota." : [n.new && `${n.new} new`, n.differs && `${n.differs} with different times`, n.missing && `${n.missing} not on the rota`, n.match && `${n.match} already match`].filter(Boolean).join(" · ");
    $("#rtRows").innerHTML = G.map(([k, title]) => {
      const rows = rt.cmp.map((r, i) => [r, i]).filter(([r]) => r.kind === k); if (!rows.length) return "";
      return `<h3 class="rtgroup">${title}</h3>` + rows.map(([r, i]) => {
        const p = r.rota ? rtPart(r.rota) : r.logged, time = x => x.start && x.end ? `${x.start}–${x.end}` : "no times", name = p.type || "Shift";
        const sub = k === "differs" ? `Logged ${time(r.logged)}, rota ${time(r.rota)}` : k === "missing" ? `${r.logged.type || "Shift"} · ${time(r.logged)} · tick to remove it` : `${name} · ${time(p)}${k === "new" && onHoliday(r.date) ? " · you have holiday booked" : ""}${r.clash ? ` · overlaps your ${time(r.clash)} at ${employerName(employerId(r.clash, state.cfg), state.cfg)}` : ""}`;
        const body = `<span><b>${esc(dayName(r.date))}</b><small>${esc(sub)}</small></span><em class="num">${gbp(calc(p).total)}</em>`;
        return k === "match" ? `<div class="rtrow static match">${body}</div>` : `<label class="rtrow"><input type="checkbox" data-i="${i}"${rt.pick.has(i) ? " checked" : ""}>${body}</label>`;
      }).join("");
    }).join("");
    rtApplyLabel();
  }
  function rtApplyLabel() {
    const c = { new: 0, differs: 0, missing: 0 }; rt.pick.forEach(i => { c[rt.cmp[i].kind]++; });
    const bits = [c.new && `add ${c.new}`, c.differs && `change ${c.differs}`, c.missing && `remove ${c.missing}`].filter(Boolean), t = bits.join(", ").replace(/, ([^,]*)$/, " and $1");
    $("#rtApply").textContent = bits.length ? t[0].toUpperCase() + t.slice(1) : "Nothing to change"; $("#rtApply").disabled = !bits.length;
  }
  $("#rtRows").addEventListener("change", e => { const c = e.target.closest("[data-i]"); if (!c) return; if (c.checked) rt.pick.add(Number(c.dataset.i)); else rt.pick.delete(Number(c.dataset.i)); rtApplyLabel(); });
  $("#rtApply").addEventListener("click", async () => {
    const days = new Map(), skips = [], n = { new: 0, differs: 0, missing: 0 };
    const work = d => { if (!days.has(d)) days.set(d, partsOf(d).map(p => ({ ...p }))); return days.get(d); };
    [...rt.pick].sort((a, b) => a - b).forEach(i => {
      const r = rt.cmp[i], ps = work(r.date); n[r.kind]++;
      if (r.kind === "new") ps.push(rtPart(r.rota));
      else if (r.kind === "differs") {
        const b = rtPart(r.rota), { pattern, checked, dayEnd, sleepStart, sleepEnd, wakingNight, wakeStart, wakeEnd, wakeHours, wakeRate, sleepRate, ...old } = ps[r.logged._i];
        if (pattern) skips.push({ id: pattern, date: r.date });
        ps[r.logged._i] = { ...old, type: b.type, start: b.start, end: b.end, dayHours: b.dayHours, breakHrs: b.breakHrs, sleepIn: b.sleepIn, fromRota: true, ...(b.checked ? { checked: true } : {}) };
      } else { const i0 = r.logged._i; if (ps[i0]?.pattern) skips.push({ id: ps[i0].pattern, date: r.date }); ps[i0] = null; }
    });
    for (const [d, ps] of days) days.set(d, ps.filter(Boolean));
    $("#rtApply").disabled = true;
    try {
      await writeDays(days);
      if (skips.length) await addSkips(skips).catch(() => { });
      const said = [n.new && `${n.new} added`, n.differs && `${n.differs} changed`, n.missing && `${n.missing} removed`].filter(Boolean).join(", ");
      toast(`Rota done · ${said}`); state.editing = null; rotaReset(); show("overview");
    } catch (e) { rtError("Your log didn't save. Check your connection and try again."); $("#rtApply").disabled = false; }
  });

  // when the app opens, add the shifts each repeat now owes (8 weeks ahead)
  async function topUp() {
    if (state.topped || state.needsSetup || !(state.loaded && state.rotaLoaded && state.holLoaded && state.mainLoaded)) return;
    state.topped = true;
    const r = fillRepeats(patList(), { today: todayStr, partsOf, onHoliday });
    if (JSON.stringify(r.patterns) === JSON.stringify(patList())) return;
    try { await writeDays(r.days); await saveRota(r.patterns); } catch (e) { state.topped = false; }
  }

  // ---------- timesheet actions ----------
  function csv() {
    const p0 = curPeriod(), sm = sheetSm(p0), p = sm.p || p0, onlyEmp = hasOthers(state.cfg) && coViewId() !== "all";
    const er = onlyEmp ? usualRates({ employer: coViewId() }, state.cfg) : usualRates({}, state.cfg);
    // quote every text cell; Excel runs a cell starting with = + - or @ as a formula, so those get a leading '
    const q = v => { let t = String(v ?? ""); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; };
    const name = (state.cfg.name || "").trim();
    const head = [["Employee", q(name || "Not set")], ["Role", q(state.cfg.role || "")],
    ...(hasOthers(state.cfg) ? [["Company", q(onlyEmp ? employerName(coViewId(), state.cfg) : "All companies")]] : []),
    ["Pay period", `${ymd(p.start)} to ${ymd(p.end)}`], ["Hourly rate", er.rate], ["Sleep-in rate", er.sleepRate], []].map(r => r.join(","));
    const lines = [...head, ["Date", "Day", "Shift", "Start", "Finish", "Workplace", "Sleep-in", "Paid hours", "Break", "Net hours", "Hourly pay", "Sleep-in pay", "Total", "Notes"].join(",")];
    const holD = !onlyEmp || coViewId() === MAIN ? holidayDays() : new Map(); let holH = 0;
    sm.rows.forEach(r => { const s = r.s, c = r.c, hd = holD.get(r.key); if (hd) holH += hd.hours;
      if (hd && !s) { lines.push([r.key, fmt(r.date, { weekday: "short" }), "Holiday", "", "", hd.status === "pending" ? "Holiday (waiting for approval)" : "Holiday", "", "", "", hd.hours ? Math.round(hd.hours * 100) / 100 : "", "", "", "", hd.note ? q(hd.note) : ""].join(",")); return; }
      // one line for each shift on the day
      (s ? dayParts(s) : [null]).forEach((s, i, all) => { const c = s && all.length > 1 ? calc(s) : r.c;
      lines.push([r.key, fmt(r.date, { weekday: "short" }), s?.type ? q(s.type + (s.wakingNight ? " + waking night" : "")) : "", s?.start || "", s?.end || "", s ? q([empTag(s), ...(s.users || [])].filter(Boolean).join(" · ")) : "Day off", s ? (s.sleepIn ? "Y" : "N") : "", s?.dayHours == null ? "" : Number(s.dayHours) + (s.wakingNight ? Number(s.wakeHours) || 0 : 0), s?.breakHrs ?? "", c ? c.net : "", c ? c.hourly.toFixed(2) : "", c ? c.sleep.toFixed(2) : "", c ? c.total.toFixed(2) : "", s?.notes ? q(s.notes) : ""].join(",")); }); });
    lines.push(["TOTAL", "", "", "", "", "", sm.t.sleepIns, sm.t.dayHours, sm.t.breaks, sm.t.net, sm.t.hourly.toFixed(2), sm.t.sleep.toFixed(2), sm.t.gross.toFixed(2), ""].join(","));
    if (holH) lines.push(["HOLIDAY HOURS", "", "", "", "", "", "", "", "", Math.round(holH * 100) / 100, "", "", "", "Not in the total above"].join(","));
    return { text: lines.join("\n"), name: `Timesheet_${(name || "worker").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "")}_${ymd(p.start)}_to_${ymd(p.end)}.csv` };
  }
  $("#csvBtn").onclick = async () => {
    track.event("export_timesheet");
    if (!state.downloads) { toast("Downloads aren't available in this view"); return; }
    const f = csv();
    try { await state.downloads.save({ filename: f.name, data: f.text }); } catch (e) { if (e?.code !== "cancelled") toast("The file wasn't saved"); }
  };
  // Full JSON backup: every shift, setting, plan and spending record (also the hand-off format for a future GitHub build)
  $("#backupBtn").onclick = async () => {
    if (!state.downloads) { toast("Downloads aren't available in this view"); return; }
    // app: "Shiftbook" is the backup format's label from before the rename to Shiftbuck; kept so old and new backups match
    const data = {
      exportedAt: new Date().toISOString(), app: "Shiftbook", schemaVersion: 1, config: state.cfg, money: state.money,
      shifts: [...state.raw.values()].sort((a, b) => a.date.localeCompare(b.date)), spend: Object.fromEntries(state.spend), payslips: Object.fromEntries(state.payslips), holidays: Object.fromEntries(state.holidays || new Map()), repeats: state.rota
    };
    try { await state.downloads.save({ filename: `Shiftbuck_backup_${todayStr}.json`, data: JSON.stringify(data, null, 2) }); } catch (e) { if (e?.code !== "cancelled") toast("The backup wasn't saved"); }
  };
  $("#copyBtn").onclick = async () => {
    const p = curPeriod(), t = sheetSm(p).t, onlyEmp = hasOthers(state.cfg) && coViewId() !== "all";
    const txt = `Timesheet – ${state.cfg.name || ""} (${state.cfg.role})${onlyEmp ? ` · ${employerName(coViewId(), state.cfg)}` : ""}\nPay period: ${fmt(p.start, { day: "numeric", month: "short" })} – ${fmt(p.end, { day: "numeric", month: "short", year: "numeric" })}\nShifts: ${t.shifts}\nNet hours: ${hrs(t.net)} × ${gbp(state.cfg.hourlyRate)} = ${gbp(t.hourly)}\nSleep-ins: ${t.sleepIns} × ${gbp(state.cfg.sleepInRate)} = ${gbp(t.sleep)}\nGross pay: ${gbp(t.gross)}`;
    try { await navigator.clipboard.writeText(txt); toast("Summary copied"); } catch (e) { toast("Copy isn't available here"); }
  };

  // ---------- settings ----------
  // ---------- shift types editor (Settings) ----------
  let stDraft = null;
  const stClean = t => ({ name: String(t.name || "").trim().slice(0, 30) || "Shift", paid: ["hours", "sleep", "both"].includes(t.paid) ? t.paid : "hours",
    start: t.start || "08:00", end: t.end || "20:00", hours: t.paid === "both" ? (Number(t.hours) || 0) : null,
    breakHrs: t.paid === "sleep" ? 0 : Math.max(0, Number(t.breakHrs) || 0), rate: Number(t.rate) > 0 ? Math.round(Number(t.rate) * 100) / 100 : null,
    ...(t.employer ? { employer: String(t.employer) } : {}) });
  function renderStList() {
    if (!stDraft) stDraft = shiftTypes().map(t => ({ ...t }));
    $("#stList").innerHTML = stDraft.length ? stDraft.map((t, i) => `<div class="strow" data-i="${i}">
      <label>Name<input type="text" data-k="name" maxlength="30" value="${esc(t.name)}"></label>
      <label>Starts<input type="time" data-k="start" value="${esc(t.start)}"></label>
      <label>Finishes<input type="time" data-k="end" value="${esc(t.end)}"></label>
      <label>Paid as<select data-k="paid"><option value="hours"${t.paid === "hours" ? " selected" : ""}>By the hour</option><option value="sleep"${t.paid === "sleep" ? " selected" : ""}>Sleep-in only</option><option value="both"${t.paid === "both" ? " selected" : ""}>Hours + sleep-in</option></select></label>
      ${t.paid === "both" ? `<label>Paid hours<input type="number" data-k="hours" min="0" max="24" step="0.25" value="${t.hours ?? ""}"></label>` : ""}
      ${t.paid !== "sleep" ? `<label>Unpaid break (hrs)<input type="number" data-k="breakHrs" min="0" max="8" step="0.25" value="${t.breakHrs ?? 0}"></label>` : ""}
      ${t.paid !== "sleep" ? `<label>Own rate £/hr<input type="number" data-k="rate" min="0" step="0.01" placeholder="Usual" value="${t.rate ?? ""}"></label>` : ""}
      <button type="button" class="btn secondary strm" data-rm="${i}" aria-label="Remove ${esc(t.name)}">Remove</button></div>`).join("") : `<p class="hint">No shift types yet. Add one below.</p>`;
    const have = new Set(stDraft.map(t => t.name.toLowerCase() + t.start + t.end));
    const lib = [...TYPE_LIB[$("#sWork").value || "care"], ...TYPE_LIB[$("#sWork").value === "other" ? "care" : "other"]];
    $("#stLib").innerHTML = lib.filter((t, i, a) => !have.has(t.name.toLowerCase() + t.start + t.end) && a.findIndex(x => x.name === t.name && x.start === t.start) === i)
      .map(t => `<button type="button" data-lib="${esc(t.name)}|${t.start}">+ ${esc(t.name)} · ${t.start}–${t.end}</button>`).join("");
  }
  $("#stList").addEventListener("input", e => {
    const row = e.target.closest(".strow"), k = e.target.dataset.k; if (!row || !k) return;
    stDraft[Number(row.dataset.i)][k] = e.target.value;
    if (k === "paid") renderStList();
  });
  $("#stList").addEventListener("change", e => { if (e.target.dataset.k === "paid") { stDraft[Number(e.target.closest(".strow").dataset.i)].paid = e.target.value; renderStList(); } });
  $("#stList").addEventListener("click", e => { const b = e.target.closest("[data-rm]"); if (!b) return; stDraft.splice(Number(b.dataset.rm), 1); renderStList(); });
  $("#stAdd").onclick = () => { stDraft.push({ name: "My shift", paid: "hours", start: "09:00", end: "17:00", breakHrs: 0.5 }); renderStList(); const r = $("#stList").lastElementChild?.querySelector("input"); if (r) r.focus(); };
  $("#stLib").addEventListener("click", e => {
    const b = e.target.closest("[data-lib]"); if (!b) return; const [n, st] = b.dataset.lib.split("|");
    const t = [...TYPE_LIB.care, ...TYPE_LIB.other].find(x => x.name === n && x.start === st); if (t) { stDraft.push({ ...t }); renderStList(); }
  });
  $("#sWork").addEventListener("change", renderStList);

  // ---------- Settings: one tab per job ----------
  // Work and pay has a tab for the main job and one for each other company. Every tab has the same boxes (about the
  // job, pay, shifts, workplaces); switching tabs keeps what was typed in a draft, and Save changes saves every tab.
  let coDrafts = null, coTab = MAIN, coRmArmed = false;
  const coIds = () => Object.keys(coDrafts || {});
  function coFromCfg() {
    const c = state.cfg, d = { [MAIN]: { coName: c.mainEmployer || "", personName: c.name || "", role: c.role || "", work: c.workType || "care", rate: c.hourlyRate, sleepRate: c.sleepInRate, periodStartDay: c.periodStartDay, busFare: c.busFare || "", shiftTypes: shiftTypes().map(t => ({ ...t })), serviceUsers: c.serviceUsers || [] } };
    otherEmps(c).forEach(e => { d[e.id] = { coName: e.name || "", role: e.role || "", work: e.kind === "other" ? "other" : "care", rate: e.rate ?? "", sleepRate: e.sleepRate ?? "", periodStartDay: e.periodStartDay || c.periodStartDay, busFare: e.busFare || "", taxCode: e.taxCode || "", shiftTypes: (e.shiftTypes || []).map(t => ({ ...t })), serviceUsers: e.serviceUsers || [] }; });
    return d;
  }
  function coRead() {
    const d = coDrafts[coTab]; if (!d) return;
    Object.assign(d, { coName: $("#sCoName").value, role: $("#sRole").value, work: $("#sWork").value, rate: $("#sRate").value, sleepRate: $("#sSleep").value, periodStartDay: $("#sStart").value, busFare: $("#sFare").value,
      shiftTypes: stDraft || d.shiftTypes, serviceUsers: $("#sUsers").value.split(",").map(x => x.trim()).filter(Boolean) });
    if (coTab === MAIN) d.personName = $("#sName").value; else d.taxCode = $("#sCoTax").value;
  }
  function coWrite() {
    const d = coDrafts[coTab], main = coTab === MAIN;
    $("#sCoName").value = d.coName || ""; $("#sRole").value = d.role || ""; $("#sWork").value = d.work || "care";
    $("#sRate").value = d.rate ?? ""; $("#sSleep").value = d.sleepRate ?? ""; $("#sStart").value = d.periodStartDay ?? ""; $("#sFare").value = d.busFare || "";
    $("#sUsers").value = (d.serviceUsers || []).join(", ");
    if (main) $("#sName").value = d.personName || ""; else $("#sCoTax").value = d.taxCode || "";
    $("#sNameField").hidden = !main; $("#sCoTaxField").hidden = main; $("#rnWrap").hidden = !main; $("#coRemoveRow").hidden = main;
    $("#aboutLeg").textContent = main ? "About you" : "About this job";
    $("#sCoNameLbl").textContent = main ? "Main company" : "Company name"; $("#sCoNameHint").textContent = main ? "optional · a name or nickname" : "a name or nickname";
    $("#sCoName").placeholder = main ? "Main job" : "e.g. Agency B";
    coRmArmed = false; $("#coRemove").textContent = "Remove this company";
    stDraft = (d.shiftTypes || []).map(t => ({ ...t })); renderStList();
  }
  function renderCoTabs() {
    const ids = coIds(), on = ids.length > 1;
    const label = id => (coDrafts[id].coName || "").trim() || (id === MAIN ? "Main job" : `Company ${ids.indexOf(id) + 1}`);
    $("#coTabs").innerHTML = ids.map(id => `<button type="button" role="tab" data-co="${esc(id)}" aria-selected="${id === coTab}">${esc(label(id))}${id === MAIN && on ? ' <small>Main</small>' : ""}</button>`).join("")
      + (ids.length <= MAX_EMPLOYERS ? `<button type="button" class="coadd" id="coAdd">+ Add company</button>` : "");
  }
  function coSwitch(id) { coRead(); coTab = id; coWrite(); renderCoTabs(); $("#coTabs [aria-selected=true]")?.focus(); }
  $("#coTabs").addEventListener("click", e => {
    const t = e.target.closest("[data-co]"); if (t) { if (t.dataset.co !== coTab) coSwitch(t.dataset.co); return; }
    if (e.target.closest("#coAdd")) {
      coRead();
      const id = "e" + Date.now().toString(36), m = coDrafts[MAIN];
      coDrafts[id] = { coName: "", role: m.role, work: m.work, rate: "", sleepRate: "", periodStartDay: m.periodStartDay, busFare: "", taxCode: "", shiftTypes: [], serviceUsers: [] };
      coTab = id; coWrite(); renderCoTabs(); setDirty(true); $("#sCoName").focus();
    }
  });
  $("#sCoName").addEventListener("input", () => { coDrafts[coTab].coName = $("#sCoName").value; renderCoTabs(); });
  $("#coRemove").onclick = () => {
    if (!coRmArmed) { coRmArmed = true; $("#coRemove").textContent = "Tap again to remove"; return; }
    delete coDrafts[coTab]; coTab = MAIN; coWrite(); renderCoTabs(); setDirty(true); toast("Company removed. Save changes to keep this.");
  };

  function fillSettings() {
    setDirty(false);
    renderEmpChips(); renderPresets();
    $("#sWork").value = state.cfg.workType || "care";
    coDrafts = coFromCfg(); if (!coDrafts[coTab]) coTab = MAIN; coWrite(); renderCoTabs();

    {
      const names = [...new Set([...(state.cfg.serviceUsers || []), ...[...state.shifts.values()].flatMap(s => s.users || [])])].sort((a, b) => a.localeCompare(b));
      const cur = $("#rnFrom").value; $("#rnFrom").innerHTML = names.length ? names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("") : `<option value="">No workplaces yet</option>`;
      if (names.includes(cur)) $("#rnFrom").value = cur;
    }
    fareUsualUI();
    // a new shift opened before settings loaded picks up the usual fare
    if (state.editing && !state.shifts.has(state.editing) && !(Number($("#fFare").value) > 0) && Number(state.cfg.busFare) > 0) { $("#fFare").value = state.cfg.busFare; preview(); }
  }
  // ---------- Settings: the account ----------
  // Email, how the person signs in, and when they joined; then a way to change the password
  async function renderAccount() {
    const A = window.SBAuth; if (!A || !A.accountInfo) return;
    const a = await A.accountInfo();
    const how = { email: "Email", password: "Email and password", code: "Email code", google: "Google", apple: "Apple", phone: "Phone" };
    const methods = [...new Set((a.methods || []).map(m => how[m] || m))].join(", ");
    const day = v => v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";
    const row = (k, v) => v ? `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>` : "";
    const who = a.email || (a.phone || "").replace(/^\+44(\d{4})(\d{6})$/, "0$1 $2");
    $("#acctInfo").innerHTML = row(a.email ? "Email" : "Phone", who) + row("Name", state.cfg.name || "") + row("Member since", day(a.since))
      + (a.mode !== "supabase" ? row("Saved", "In this browser only (demo mode)") : row("Saved", "In your Shiftbuck account, on every device you sign in on"));
    const keep = A.keepDays || 7;
    $("#secInfo").innerHTML = row("Signs in with", methods) + row("Last signed in", day(a.lastIn))
      + row("Stays signed in", `${keep} days on each device`);
    $("#pwBox").hidden = !a.canPassword;
    $("#outAllBtn").closest(".secrow").hidden = a.mode !== "supabase";
    mfaRender();
  }

  // ---- 2-step verification (Settings → Security) ----
  let mfaPending = null, mfaTick = null;
  const mfaMsg = (sel, kind, text) => { const m = $(sel); m.className = "banner " + kind; m.textContent = text; m.hidden = !text; };
  const mfaDay = v => v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";
  // demo mode shows the code the app would show, as the sign-in screens do
  function mfaDemo(sel) {
    clearInterval(mfaTick); const A = window.SBAuth, el = $(sel);
    if (!A || A.mode !== "demo") { el.hidden = true; return; }
    const show = async () => { el.hidden = false; el.innerHTML = `Demo mode: the code right now is <b class="num">${esc(await A.mfa.demoCode())}</b>`; };
    show(); mfaTick = setInterval(() => { if ($(sel).offsetParent) show(); else clearInterval(mfaTick); }, 5000);
  }
  async function mfaRender() {
    const A = window.SBAuth; if (!A || !A.mfa) return;
    let st; try { st = await A.mfa.status(); } catch (e) { return; }
    $("#mfaRow").hidden = false;
    $("#mfaPill").textContent = st.on ? "On" : "Off"; $("#mfaPill").classList.toggle("on", st.on);
    $("#mfaState").textContent = st.on ? `Turned on${st.since ? " " + mfaDay(st.since) : ""}. Each new sign-in asks for a code from your authenticator app.` : "Asks for a code from an app on your phone when you sign in, so a stolen password isn't enough to get in.";
    $("#mfaBtn").textContent = st.on ? "Turn off" : "Turn on"; $("#mfaBtn").dataset.on = st.on ? "1" : "";
    $("#mfaBtn").hidden = !$("#mfaSetup").hidden || !$("#mfaOff").hidden;
  }
  function mfaClose() { clearInterval(mfaTick); $("#mfaSetup").hidden = true; $("#mfaOff").hidden = true; $("#mfaBtn").hidden = false; $("#mfaBtn").focus(); }
  $("#mfaBtn").onclick = async () => {
    const A = window.SBAuth, btn = $("#mfaBtn");
    if (btn.dataset.on) { $("#mfaOff").hidden = false; btn.hidden = true; $("#mfaOffCode").value = ""; mfaMsg("#mfaOffMsg", "", ""); mfaDemo("#mfaDemoOff"); $("#mfaOffCode").focus(); return; }
    btn.disabled = true;
    try { mfaPending = await A.mfa.start(); }
    catch (e) { btn.disabled = false; toast(/disabled|not enabled|mfa_totp/i.test((e && (e.code || e.message)) || "") ? "2-step verification isn't switched on for Shiftbuck yet" : "That didn't start. Check your connection and try again."); return; }
    btn.disabled = false; btn.hidden = true;
    const p = mfaPending;
    $("#mfaQr").hidden = !p.qr; if (p.qr) $("#mfaQr").src = p.qr;
    $("#mfaSetup").classList.toggle("noqr", !p.qr);
    $(".mfa-scan").hidden = !p.qr;
    $("#mfaOpen").href = p.uri;
    $("#mfaKey").textContent = p.secret.replace(/(.{4})/g, "$1 ").trim();
    $("#mfaCode").value = ""; mfaMsg("#mfaMsg", "", "");
    $("#mfaSetup").hidden = false; mfaDemo("#mfaDemoSet");
    $("#mfaSetup").scrollIntoView({ block: "nearest", behavior: window.SBCalm && SBCalm() ? "auto" : "smooth" });
  };
  $("#mfaCopy").onclick = async () => {
    try { await navigator.clipboard.writeText(mfaPending ? mfaPending.secret : ""); toast("Key copied"); } catch (e) { toast("Select the key and copy it"); }
  };
  const digitsOnly = (inp, go) => { inp.addEventListener("input", () => { inp.value = inp.value.replace(/\D/g, "").slice(0, 6); if (inp.value.length === 6) go(); }); inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); go(); } }); };
  async function mfaTurnOn() {
    const btn = $("#mfaOnBtn"), code = $("#mfaCode").value;
    if (code.length !== 6 || btn.disabled) { if (code.length !== 6) mfaMsg("#mfaMsg", "bad", "Type the 6-digit code your app shows for Shiftbuck."); return; }
    btn.disabled = true;
    try {
      if (!await window.SBAuth.mfa.finish(mfaPending.id, code)) { mfaMsg("#mfaMsg", "bad", "That code didn't work. Check Shiftbuck was added to the app, then type the newest code: each one lasts 30 seconds."); $("#mfaCode").select(); return; }
      mfaPending = null; mfaClose(); toast("2-step verification is on"); renderAccount();
    } catch (e) { mfaMsg("#mfaMsg", "bad", e && e.tooMany ? "Too many tries. Wait a minute, then try again." : "That didn't work. Check your connection and try again."); }
    finally { btn.disabled = false; }
  }
  digitsOnly($("#mfaCode"), mfaTurnOn);
  $("#mfaOnBtn").onclick = mfaTurnOn;
  $("#mfaCancel").onclick = async () => { const p = mfaPending; mfaPending = null; mfaClose(); if (p) try { await window.SBAuth.mfa.cancel(p.id); } catch (e) { } };
  async function mfaTurnOff() {
    const btn = $("#mfaOffYes"), code = $("#mfaOffCode").value;
    if (code.length !== 6 || btn.disabled) { if (code.length !== 6) mfaMsg("#mfaOffMsg", "bad", "Type the 6-digit code your app shows for Shiftbuck."); return; }
    btn.disabled = true;
    try {
      if (!await window.SBAuth.mfa.off(code)) { mfaMsg("#mfaOffMsg", "bad", "That code didn't work. Type the newest code for Shiftbuck from your app."); $("#mfaOffCode").select(); return; }
      mfaClose(); toast("2-step verification is off"); renderAccount();
    } catch (e) { mfaMsg("#mfaOffMsg", "bad", e && e.tooMany ? "Too many tries. Wait a minute, then try again." : "That didn't work. Check your connection and try again."); }
    finally { btn.disabled = false; }
  }
  digitsOnly($("#mfaOffCode"), mfaTurnOff);
  $("#mfaOffYes").onclick = mfaTurnOff;
  $("#mfaOffNo").onclick = mfaClose;
  const pwMsg = (kind, text) => { const m = $("#pwMsg"); m.className = "banner " + kind; m.textContent = text; m.hidden = !text; };
  $("#pwShow").addEventListener("change", e => { ["#pwNew", "#pwNew2"].forEach(q => { $(q).type = e.target.checked ? "text" : "password"; }); });
  $("#pwForm").addEventListener("input", () => { if ($("#pwMsg").classList.contains("bad")) pwMsg("", ""); });
  $("#pwForm").addEventListener("submit", async e => {
    e.preventDefault();
    const pw = $("#pwNew").value, code = $("#pwCodeRow").hidden ? "" : $("#pwCode").value.trim();
    if (!pw) { pwMsg("bad", "Type a new password."); $("#pwNew").focus(); return; }
    if (pw !== $("#pwNew2").value) { pwMsg("bad", "The two passwords don't match. Type them again."); $("#pwNew2").focus(); return; }
    if (!$("#pwCodeRow").hidden && !code) { pwMsg("bad", "Type the code we emailed you."); $("#pwCode").focus(); return; }
    $("#pwSave").disabled = true;
    try {
      const r = await window.SBAuth.changePassword(pw, code);
      if (r.needCode) { $("#pwCodeRow").hidden = false; pwMsg("info", "To keep your account safe, we've emailed you a code. Type it below, then press Change password again."); $("#pwCode").focus(); }
      else if (r.error) pwMsg("bad", r.error);
      else { $("#pwForm").reset(); ["#pwNew", "#pwNew2"].forEach(q => { $(q).type = "password"; }); $("#pwCodeRow").hidden = true; pwMsg("ok", "Password changed. Use it next time you sign in with your email."); toast("Password changed"); renderAccount(); }
    } catch (e2) { pwMsg("bad", "Your password didn't change. Check your connection and try again."); }
    finally { $("#pwSave").disabled = false; }
  });
  // Help: the team thread, which lives with Community messages
  $("#contactTeam").onclick = () => { show("community"); cmOpen({ kind: "team" }); };
  document.querySelectorAll("[data-contact]").forEach(b => { b.onclick = () => { show("community"); cmOpen({ kind: "team" }); }; });

  // ---- Settings: sections, the menu that jumps between them, and the one that's in view ----
  const SETSECS = ["account", "security", "work", "holiday", "look", "device", "help", "data", "legal"];
  function setSecCurrent(k) { document.querySelectorAll("#setNav [data-sec]").forEach(b => b.setAttribute("aria-current", String(b.dataset.sec === k))); }
  function openSettings(sec, focus) {
    if (state.view !== "settings") show("settings");
    if (!SETSECS.includes(sec)) return;
    const el = $("#set-" + sec), calm = window.SBCalm ? window.SBCalm() : false;
    requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" }); setSecCurrent(sec);
      if (focus) setTimeout(() => { const f = $(focus); if (f) f.focus({ preventScroll: true }); }, calm ? 0 : 450);
    });
  }
  $("#setNav").addEventListener("click", e => { const b = e.target.closest("[data-sec]"); if (b) openSettings(b.dataset.sec); });
  document.addEventListener("click", e => { const b = e.target.closest("[data-setsec]"); if (b) openSettings(b.dataset.setsec); });
  // the chip (or side item) for the section being read lights up as you scroll
  if ("IntersectionObserver" in window) {
    const seen = new Map();
    const io = new IntersectionObserver(es => {
      es.forEach(en => seen.set(en.target.id, en.isIntersecting));
      const se = document.scrollingElement, top = se.scrollTop < 40, end = se.scrollTop + innerHeight >= se.scrollHeight - 40;
      const k = top ? SETSECS[0] : end ? SETSECS[SETSECS.length - 1] : SETSECS.find(x => seen.get("set-" + x)); if (k) setSecCurrent(k); // the first and last sections may never reach the middle band
      const cur = document.querySelector('#setNav [aria-current="true"]'); if (cur && matchMedia("(max-width:1099.98px)").matches) cur.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, { rootMargin: "-25% 0px -65% 0px" });
    SETSECS.forEach(k => io.observe($("#set-" + k)));
  }
  setSecCurrent("account");
  // "Sign out everywhere": confirm first, it ends every session including this one
  $("#outAllBtn").onclick = () => { $("#outAllConfirm").hidden = false; $("#outAllBtn").hidden = true; $("#outAllYes").focus(); };
  $("#outAllNo").onclick = () => { $("#outAllConfirm").hidden = true; $("#outAllBtn").hidden = false; };
  $("#outAllYes").onclick = async () => { $("#outAllYes").disabled = true; try { await window.SBAuth.signOutEverywhere(); } catch (e) { $("#outAllYes").disabled = false; toast("That didn't work. Check your connection and try again."); } };
  // ---- This device: where the app opens, and putting this device's choices back ----
  const devGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  $("#setStart").value = ["overview", "stats"].includes(devGet("sb.start")) ? devGet("sb.start") : "last";
  $("#setStart").addEventListener("change", e => { try { if (e.target.value === "last") localStorage.removeItem("sb.start"); else localStorage.setItem("sb.start", e.target.value); } catch (e2) { } toast("Saved on this device"); });
  $("#devReset").onclick = () => {
    try { ["sb-theme", "sb-motion", "sb.start"].forEach(k => localStorage.removeItem(k)); } catch (e) { }
    $("#setStart").value = "last"; document.dispatchEvent(new CustomEvent("sb:appearance")); toast("This device's choices are back to how they were");
  };

  $("#pfEdit").onclick = () => openSettings("work", "#sName");
  // "You have changes that aren't saved yet", beside the Save button, once anything in the form changes
  function setDirty(on) { const d = $("#setDirty"); if (d) d.hidden = !on; }
  const markDirty = e => { if (!e.target.closest("#rnFrom, #rnTo, #rnBtn, #rmBtn")) setDirty(true); };
  $("#setForm").addEventListener("input", markDirty);
  $("#setForm").addEventListener("change", markDirty);
  $("#setForm").addEventListener("click", e => { if (e.target.closest("#stAdd, #stLib button, #stList button")) setDirty(true); });
  $("#setForm").addEventListener("submit", async e => {
    e.preventDefault();
    if (!state.db) { toast("Settings can't be saved in this view"); return; }
    coRead();
    const num = (v, d = 0) => Math.max(0, Math.round((Number(v) || 0) * 100) / 100) || d;
    const m = coDrafts[MAIN];
    const next = { name: String(m.personName || "").trim(), role: String(m.role || "").trim(), hourlyRate: Number(m.rate) || 0, sleepInRate: Number(m.sleepRate) || 0, periodStartDay: Math.min(31, Math.max(1, Number(m.periodStartDay) || 1)), serviceUsers: m.serviceUsers || [], busFare: num(m.busFare),
      workType: m.work || "care", mainEmployer: String(m.coName || "").replace(/\s+/g, " ").trim().slice(0, 40), shiftTypes: (m.shiftTypes || []).map(stClean) };
    const cos = coIds().filter(id => id !== MAIN).map(id => ({ id, ...coDrafts[id] }));
    const noName = cos.find(c => !String(c.coName || "").trim());
    if (noName) { coSwitch(noName.id); toast("Give this company a name, or remove it"); $("#sCoName").focus(); return; }
    next.employers = cos.slice(0, MAX_EMPLOYERS).map((c, i) => cleanEmployer({ id: c.id, name: c.coName, role: c.role, kind: c.work, rate: c.rate, sleepRate: c.sleepRate, periodStartDay: c.periodStartDay, busFare: c.busFare, taxCode: c.taxCode, shiftTypes: (c.shiftTypes || []).map(stClean), serviceUsers: c.serviceUsers }, i));
    for (const c of [{ id: MAIN, shiftTypes: next.shiftTypes }, ...next.employers]) {
      const badT = c.shiftTypes.find(t => t.paid === "both" && !(t.hours > 0)) || c.shiftTypes.find(t => t.paid !== "sleep" && t.breakHrs >= (typeHours(t) || 0));
      if (badT) { if (c.id !== coTab) coSwitch(c.id); toast(`Check the hours and break for "${badT.name}"`); return; }
    }

    try { await S.main().set({ ...state.cfg, ...next }); setDirty(false); toast("Changes saved"); } catch (e2) { toast("Your changes didn't save. Try again."); }
  });

  // Rename a workplace everywhere: the list in settings and every shift that names it
  $("#rnBtn").onclick = async () => {
    const from = $("#rnFrom").value, to = $("#rnTo").value.trim();
    if (!from) return;
    if (!to) { toast("Type the new workplace name"); $("#rnTo").focus(); return; }
    if (to === from) { toast("That's the same name"); return; }
    if (!state.db) { toast("Renaming isn't available in this view"); return; }
    $("#rnBtn").disabled = true;
    try {
      let n = 0;
      for (const [k, raw] of state.raw) {
        if (!dayParts(raw).some(p => (p.users || []).includes(from))) continue;
        await S.shifts().doc(k).set(buildDay(dayParts(raw).map(p => ({ ...p, users: [...new Set((p.users || []).map(u => (u === from ? to : u)))] })))); n++;
      }
      await repeatUsers(us => [...new Set(us.map(u => (u === from ? to : u)))]);
      const list = [...new Set((state.cfg.serviceUsers || []).map(u => (u === from ? to : u)))];
      const next = { ...state.cfg, serviceUsers: list.includes(to) ? list : [...list, to] };
      if (next.userPlaces && next.userPlaces[from] != null) { const m = { ...next.userPlaces }; if (m[to] == null) m[to] = m[from]; delete m[from]; next.userPlaces = m; }
      await S.main().set(next);
      $("#rnTo").value = ""; toast(`${from} is now ${to} in ${n} shift${n === 1 ? "" : "s"}`);
    } catch (e) { toast("That didn't finish. Try again."); }
    finally { $("#rnBtn").disabled = false; }
  };

  // Remove a workplace (or a name added before workplaces) from the list and from every shift.
  // The shifts themselves stay. First tap asks, second tap within 5 seconds removes.
  let rmArmed = null, rmT;
  const rmReset = () => { rmArmed = null; clearTimeout(rmT); $("#rmBtn").textContent = "Remove from all shifts"; };
  $("#rnFrom").addEventListener("change", rmReset);
  $("#rmBtn").onclick = async () => {
    const from = $("#rnFrom").value;
    if (!from) return;
    if (!state.db) { toast("Removing isn't available in this view"); return; }
    if (rmArmed !== from) { rmArmed = from; $("#rmBtn").textContent = `Tap again to remove "${from}"`; clearTimeout(rmT); rmT = setTimeout(rmReset, 5000); return; }
    rmReset(); $("#rmBtn").disabled = true;
    try {
      let n = 0;
      for (const [k, raw] of state.raw) {
        if (!dayParts(raw).some(p => (p.users || []).includes(from))) continue;
        await S.shifts().doc(k).set(buildDay(dayParts(raw).map(p => ({ ...p, users: (p.users || []).filter(u => u !== from) })))); n++;
      }
      await repeatUsers(us => us.filter(u => u !== from));
      const next = { ...state.cfg, serviceUsers: (state.cfg.serviceUsers || []).filter(u => u !== from) };
      if (next.userPlaces && next.userPlaces[from] != null) { const m = { ...next.userPlaces }; delete m[from]; next.userPlaces = m; }
      await S.main().set(next);
      toast(`Removed "${from}" from ${n} shift${n === 1 ? "" : "s"}`);
    } catch (e) { toast("That didn't finish. Try again."); }
    finally { $("#rmBtn").disabled = false; }
  };

  // ---------- money ----------
  const MONEY_DEFAULTS = { employment: "paye", taxCode: "1257L", pensionPct: 4, studentLoan: "none", pots: [] };
  const KIND = { need: "Needs", want: "Wants", save: "Savings" };
  state.money = { ...MONEY_DEFAULTS }; state.spend = new Map(); state.planDraft = null; state.builtKey = "";
  let spendTimer;

  // a first-time person sees one box, Rent & bills; it is only saved once they use it
  const STARTER = [{ id: "rent", name: "Rent & bills", mode: "fixed", value: 0, kind: "need" }];
  const pots = () => { if (state.planDraft) return state.planDraft; const mp = state.money.pots || []; return mp.length ? mp : (state.loaded ? STARTER : []); };
  const PALETTE = ["#3E4095", "#0098DA", "#A17BB6", "#12A594", "#F2A93B", "#E0679A", "#6B7FD6", "#8A8FA3"];
  const CATALOG = [{ n: "Rent & bills", k: "need" }, { n: "Food & groceries", k: "need" }, { n: "Transport", k: "need" }, { n: "Phone & subscriptions", k: "need" }, { n: "Health", k: "need" }, { n: "Family & kids", k: "need" }, { n: "Eating out & fun", k: "want" }, { n: "Clothes & shopping", k: "want" }, { n: "Savings", k: "save" }, { n: "Something else", k: "want", custom: true }];
  state.potOpen = new Set(); state.potInit = false; state.anUser = null;
  const planned = (pot, net) => pot.mode === "fixed" ? Number(pot.value) || 0 : (Number(pot.value) || 0) / 100 * net;
  // a pot is compared in whole pennies, so spending exactly the amount shown (15% of £2,296.64 shows £344.50)
  // isn't "over plan"; plan totals keep the exact amounts so % pots still add up to the take-home
  const pennies = n => Math.round(n * 100) / 100;
  const spendFor = key => state.spend.get(key) || {};

  function renderMoney(p, sm) {
    const mc = state.money, g = sm.t.gross, d = periodDed(sm), self = mc.employment === "self";
    state.moneyNet = d.net; state.moneyKey = ymd(p.start); state.moneyD = d; state.moneyG = g;
    $("#mNet").textContent = gbp(d.net);
    const parts = [["Take-home", d.net, "var(--day)"], [self ? "Tax to set aside" : "Income tax", d.tax, "var(--amber)"], [self ? "NI to set aside" : "National Insurance", d.ni, "var(--night)"], ["Pension", d.pension, "var(--ink)"], ["Student loan", d.sl, "var(--faint)"]].filter(x => x[1] > 0.004 || x[0] === "Take-home");
    const gg = g || 1;
    $("#mSplit").innerHTML = parts.map(x => `<i style="width:${(x[1] / gg) * 100}%;background:${x[2]}"></i>`).join("");
    $("#mLegend").innerHTML = parts.map(x => `<span><span class="sw" style="background:${x[2]}"></span>${x[0]} <b>${gbp(x[1])}</b></span>`).join("");
    const keep = g ? d.net / g : 0;
    $("#mKpis").innerHTML = [
      ["You keep", g ? Math.round(keep * 100) + "p" : "–", "of every £1 earned"],
      ["Per shift", gbp(sm.t.shifts ? d.net / sm.t.shifts : 0), "take-home on average"],
      ["Per net hour", gbp(sm.t.net ? d.net / sm.t.net : 0), "after tax, sleep-ins included"],
      ["Yearly pace", gbp(d.net * 12), "if every period is like this"]
    ].map(([l, v, s]) => `<div class="kpi"><div class="eyebrow">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join("");
    const steps = [["Gross pay from your shifts", g, ""], [self ? "Income tax to set aside" : `Income tax (code ${String(mc.taxCode || "1257L").toUpperCase()})`, -d.tax, "minus"], [self ? "Class 4 NI to set aside" : "National Insurance", -d.ni, "minus"]];
    if (d.pension) steps.push([`Pension (${mc.pensionPct}%)`, -d.pension, "minus"]);
    if (d.sl) steps.push(["Student loan", -d.sl, "minus"]);
    steps.push(["Take-home", d.net, "total"]);
    if (sm.t.fares) { steps.push(["Bus fares to work (you paid)", -sm.t.fares, "minus"]); steps.push(["Left after travel", d.net - sm.t.fares, "total"]); }
    $("#mSteps").innerHTML = steps.map(([l, v, c]) => `<div class="step ${c}"><span>${l}</span><span class="num">${v < 0 ? "−" + gbp(-v) : gbp(v)}</span></div>`).join("");
    if (document.activeElement?.closest?.("#taxForm") == null) {
      $("#tEmp").value = mc.employment; $("#tCode").value = mc.taxCode; $("#tPension").value = mc.pensionPct; $("#tLoan").value = mc.studentLoan;
    }
    $("#tCode").disabled = self;
    const tcI = parseTaxCode(mc.taxCode);
    $("#tCodeHelp").textContent = self ? "Not used when you're self-employed." : !tcI.ok ? `"${mc.taxCode}" isn't a tax code Shiftbuck recognises, so it's using 1257L. Check your payslip.` : tcI.region === "scotland" ? "Scottish tax bands aren't supported yet, so this uses UK rates." : tcI.kind === "flat" ? `All your pay is taxed at ${Math.round(tcI.rate * 100)}%.` : tcI.kind === "none" ? "No tax is taken with this code." : tcI.k ? `K code: about ${gbp(-tcI.freeM)} a month is added to your taxable pay.` : `About ${gbp(tcI.freeM)} a month is tax-free.`;
    $("#tCodeHelp").style.color = !self && !tcI.ok ? "var(--bad)" : "";
    const key = state.moneyKey + "|" + JSON.stringify(pots()) + "|" + JSON.stringify(spendFor(state.moneyKey));
    const typing = $("#planRows").contains(document.activeElement);
    if (key !== state.builtKey && !typing) { buildPlanRows(); state.builtKey = key; }
    updatePlanNumbers();
    renderPayslip(p, sm);
  }

  // ---------- support Shiftbuck ----------
  // Pay inside the app (config.stripePublishableKey: amounts, then Apple Pay, Google Pay or a card, in this sheet; see
  // src/support-pay.js and api/support-intent.js), or, failing that, a payment page link (config.supportUrl). With neither,
  // none of this shows.
  // The prompt comes up after a payslip check, or in the last days of a pay period (and the first days of the next) once a few
  // shifts are logged. At most once for each period and each payslip, and not within 3 weeks of the last one unless a payslip
  // check has just found money missing. It only claims money Shiftbuck actually spotted: the amount logged shifts came to above
  // a saved payslip. "Don't ask me again" stops it; paying (or following the link) pauses it for six months.
  const SUPCFG = window.SHIFTBOOK_CONFIG || {};
  const SUPPORT_URL = SUPCFG.supportUrl || "", PAY_PK = SUPCFG.stripePublishableKey || "", SUPPORT_ON = !!(PAY_PK || SUPPORT_URL);
  const supGet = () => { try { return JSON.parse(localStorage.getItem("sb.support") || "{}"); } catch (e) { return {}; } };
  const supSet = o => { try { localStorage.setItem("sb.support", JSON.stringify({ ...supGet(), ...o })); } catch (e) { } };
  const DAY = 864e5;
  // what a saved payslip's check found: more > 0 means the logged shifts came to more than the payslip
  // a payslip is saved under its pay period's start date, plus "~<company id>" for a company other than the main job
  const slipKey = p => { const id = coViewId(); return ymd(p.start) + (hasOthers(state.cfg) && id !== "all" && id !== MAIN ? "~" + id : ""); };
  function slipCheck(key) {
    const ps = state.payslips.get(key); if (!ps || !(ps.gross >= 0)) return null;
    const [day, co] = key.split("~"), job = co || MAIN, multi = hasOthers(state.cfg);
    const e = co ? employerOf({ employer: co }, state.cfg) : null; if (co && !e) return null;
    const p = periodForCore(parse(day), 0, e && Number(e.periodStartDay) ? Number(e.periodStartDay) : state.cfg.periodStartDay);
    const sm = summariseCore(p, multi ? shiftsFor(job) : state.shifts, state.cfg, todayStr); if (!sm.t.shifts) return null;
    return { p, t: sm.t, more: sm.t.gross - ps.gross };
  }
  function spotted() {
    const since = ymd(addDays(new Date(), -365)); let total = 0, n = 0;
    state.payslips.forEach((_, key) => { if (key < since) return; const r = slipCheck(key); if (r && r.more >= 1) { total += r.more; n++; } });
    return { total, n };
  }
  const span = p => `${fmt(p.start, { day: "numeric", month: "short" })} – ${fmt(p.end, { day: "numeric", month: "short" })}`;
  function renderSupport() {
    const on = SUPPORT_ON; $("#sideSup").hidden = !on; $("#sideSupMini").hidden = !on; $("#supCard").hidden = !on; if (!on) return;
    const sp = spotted();
    $("#sideSupMiniTxt").textContent = sp.total >= 1 ? `${gbp0(sp.total)} spotted on your payslips` : "";
    $("#sideSupHead").textContent = sp.total >= 1 ? `${gbp0(sp.total)} spotted on your payslips` : "No adverts, ever";
    $("#sideSupTxt").textContent = sp.total >= 1 ? "No adverts, no selling your data. People who use it keep it going." : "No adverts, no selling your data. People who use it keep it going.";
    $("#supCardTxt").textContent = sp.total >= 1
      ? `In the last year your logged shifts came to ${gbp(sp.total)} more than ${sp.n === 1 ? "a payslip" : `${sp.n} payslips`}. Shiftbuck has no adverts and never sells your data. If it helps you, a one-off payment of any amount keeps it going.`
      : "Shiftbuck has no adverts and never sells your data. If it helps you, a one-off payment of any amount keeps it going.";
  }
  const supDlg = $("#supDlg");
  function supportPrompt(kind, key) {
    if (!SUPPORT_ON || !supDlg || !supDlg.showModal || supDlg.open || state.needsSetup || state.view === "log" || document.body.classList.contains("authing")) return false;
    const st = supGet(), now = Date.now(), seen = st.seen || [], id = kind[0] + ":" + key;
    if (st.never || (st.gave && now - st.gave < 182 * DAY) || seen.includes(id)) return false;
    const F = [], fact = (b, t) => F.push(`<li><b>${b}</b><span>${t}</span></li>`);
    const sp = spotted();
    let kick = "", fig = "", title = "", txt = "";
    if (kind === "slip") {
      const r = slipCheck(key); if (!r || r.more <= -1) return false; // a payslip above the logged shifts usually means a shift is missing: no ask
      const found = r.more >= 1;
      if (!found && st.at && now - st.at < 21 * DAY) return false;
      kick = `Payslip for ${span(r.p)} checked`;
      if (found) {
        fig = gbp(r.more); title = "Shiftbuck spotted money missing from this payslip";
        txt = `Your logged shifts come to ${gbp(r.more)} more than you were paid. Show payroll your timesheet and ask about the difference.`;
        if (sp.total - r.more >= 1) fact(gbp(sp.total), "spotted on your payslips in the last year");
      } else {
        title = "Your payslip matches your shifts";
        txt = `Shiftbuck checked your hours, gross pay, tax, National Insurance and pension against the ${r.t.shifts} shift${r.t.shifts === 1 ? "" : "s"} you logged. It all adds up.`;
        if (sp.total >= 1) fact(gbp(sp.total), "spotted on your payslips in the last year");
      }
    } else {
      if (st.at && now - st.at < 21 * DAY) return false;
      const p = periodFor(parse(key)), t = summarise(p).t, ended = ymd(p.end) < todayStr;
      kick = ended ? `Your pay period ended on ${fmt(p.end, { day: "numeric", month: "long" })}` : `Your pay period ends on ${fmt(p.end, { day: "numeric", month: "long" })}`;
      fig = gbp(t.gross); title = `Worked out from ${t.shifts} shift${t.shifts === 1 ? "" : "s"}, to the penny`;
      txt = "Check it against your payslip when it comes. Add the payslip in Stats → Take-home and Shiftbuck compares every line.";
      fact(`${hrs(t.net)} hrs`, "paid hours, after unpaid breaks");
      if (t.sleepIns) fact(String(t.sleepIns), `sleep-in${t.sleepIns === 1 ? "" : "s"}, worth ${gbp(t.sleep)}`);
      if (t.breaks) fact(`${hrs(t.breaks)} hrs`, `of unpaid breaks, worth ${gbp(t.breaks * state.cfg.hourlyRate)}`);
      if (sp.total >= 1) fact(gbp(sp.total), "spotted on your payslips in the last year");
    }
    supSet({ at: now, seen: [...seen, id].slice(-24) });
    openSheet({ kick, fig, title, txt, facts: F.join(""), prompt: true });
    return true;
  }
  // the sheet: what Shiftbuck did (from a prompt) or a plain ask (from a Support button), then the way to pay
  let payer = null;
  const penceTxt = p => "£" + (p % 100 ? (p / 100).toFixed(2) : String(p / 100));
  function openSheet({ kick = "", fig = "", title, txt, facts = "", prompt }) {
    $("#supKick").textContent = kick; $("#supKick").hidden = !kick; $("#supTitle").textContent = title; $("#supTxt").textContent = txt;
    $("#supFig").textContent = fig; $("#supFig").hidden = !fig;
    $("#supFacts").innerHTML = facts; $("#supFacts").hidden = !facts;
    $("#supAsk").hidden = !prompt; $("#supNever").hidden = !prompt; $("#supLater").textContent = prompt ? "Not now" : "Close";
    $("#supAbout").hidden = false; $("#supFoot").hidden = false; $("#supFine").hidden = false; $("#payDone").hidden = true;
    $("#payBox").hidden = !PAY_PK; $("#supLinkActs").hidden = !!PAY_PK;
    supDlg.classList.toggle("paying", !!PAY_PK);
    supDlg.returnValue = ""; supDlg.showModal();
    if (PAY_PK) {
      if (!payer) payer = createPay({
        box: $("#payBox"), amts: $("#payAmts"), otherRow: $("#payOtherRow"), other: $("#payOther"), wallet: $("#payWallet"),
        cardBox: $("#payCardBox"), cardEl: $("#payCardEl"), cardGo: $("#payCardGo"), cardShow: $("#payCardShow"), msg: $("#payMsg")
      }, {
        pk: PAY_PK, endpoint: SUPCFG.supportEndpoint || "/api/support-intent", amounts: SUPCFG.supportAmounts, start: 3,
        returnUrl: location.origin + location.pathname + "?support=thanks",
        dark: () => document.documentElement.dataset.theme === "dark", onPaid: paid
      });
      payer.reset(); payer.open();
    }
  }
  function paid(pence) {
    const st = supGet(); supSet({ gave: Date.now(), paid: (st.paid || 0) + pence });
    ["#supAbout", "#supAsk", "#payBox", "#supFoot", "#supFine"].forEach(s => { $(s).hidden = true; });
    $("#payDoneHead").textContent = `Thank you for the ${penceTxt(pence)}`;
    $("#payDone").hidden = false; $("#payDone").focus();
  }
  function openAsk() {
    const sp = spotted();
    openSheet({
      title: "Support Shiftbuck", prompt: false,
      fig: sp.total >= 1 ? gbp(sp.total) : "",
      kick: sp.total >= 1 ? "Spotted on your payslips in the last year" : "",
      txt: "Shiftbuck has no adverts and never sells your data. Pick an amount and pay with Apple Pay, Google Pay or a card, right here."
    });
  }
  // end of a pay period: the last 3 days of this one, or the first 5 of the next, once at least 4 shifts are logged
  function supportCheck() {
    if (!SUPPORT_ON) return;
    const today = parse(todayStr), cur = periodFor(today, 0), prev = periodFor(today, -1);
    const left = Math.round((cur.end - today) / DAY), since = Math.round((today - prev.end) / DAY);
    const p = left <= 2 ? cur : since <= 5 ? prev : null;
    if (p && summarise(p).t.shifts >= 4) supportPrompt("period", ymd(p.start));
  }
  const payBusy = () => $("#payBox").classList.contains("busy");
  if (supDlg) {
    supDlg.addEventListener("close", () => { if (supDlg.returnValue === "never") { supSet({ never: true }); toast("Shiftbuck won't ask again. Support is in Settings if you change your mind."); } });
    supDlg.addEventListener("cancel", e => { if (payBusy()) e.preventDefault(); }); // Esc mid-payment would hide a payment that's still going
    supDlg.addEventListener("click", e => { if (e.target === supDlg && !payBusy()) supDlg.close("later"); }); // a tap on the backdrop
    // on a phone the sheet drags down to close, from its handle or its top half
    dragSheet(supDlg, [$("#supGrab"), $("#supAbout")], { dismiss: () => setTimeout(() => supDlg.close("later"), 200), enabled: () => matchMedia("(max-width:559px)").matches && !payBusy() });
  }
  function openLink() {
    window.open(SUPPORT_URL, "_blank", "noopener");
    supSet({ gave: Date.now() });
    if (supDlg && supDlg.open) supDlg.close("gave");
    toast("Thank you. The payment page opened in a new tab.");
  }
  document.addEventListener("click", e => {
    if (e.target.closest("[data-support-link]")) { if (SUPPORT_URL) openLink(); return; }
    const b = e.target.closest("[data-support]"); if (!b || !SUPPORT_ON) return;
    if (PAY_PK) openAsk(); else openLink();
  });
  // back from a card payment that needed a bank check (3-D Secure) on another page
  try {
    const q = new URLSearchParams(location.search);
    if (q.get("support") === "thanks") {
      if (q.get("redirect_status") === "succeeded") { supSet({ gave: Date.now() }); setTimeout(() => toast("Thank you. Your payment went through."), 600); }
      else if (q.get("redirect_status")) setTimeout(() => toast("The payment didn't go through. Nothing was taken."), 600);
      ["support", "payment_intent", "payment_intent_client_secret", "redirect_status"].forEach(k => q.delete(k));
      history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : "") + location.hash);
    }
  } catch (e) { }

  // ---------- payslip check ----------
  // A payslip is stored against the Shiftbuck pay period it covers (doc id = period start date).
  state.payslips = new Map(); state.payEditing = null;
  const payCol = () => S.main().collection("payslips");
  function renderPayslip(p, sm) {
    const key = slipKey(p), ps = state.payslips.get(key), editing = state.payEditing === key;
    $("#payHint").textContent = `For work ${fmt(p.start, { day: "numeric", month: "short" })} – ${fmt(p.end, { day: "numeric", month: "short" })}`;
    $("#payForm").hidden = !editing; $("#payEdit").hidden = editing;
    $("#payEdit").textContent = ps ? "Edit this payslip" : "Add the payslip for this period";
    if (!ps) { $("#payBody").innerHTML = `<p class="hint" style="margin:0">No payslip saved for this period yet. When it arrives, add it here and Shiftbuck checks it against your logged shifts and its own tax maths.</p>`; return; }
    // with more than one employer, a payslip comes from one of them: this one is checked against the main job's shifts
    const multi = hasOthers(state.cfg), job = coViewId() === "all" ? MAIN : coViewId(), mj = multi ? byEmployer(sm.rows, state.cfg)[job] : null;
    const jobCo = job !== MAIN ? employerOf({ employer: job }, state.cfg) : null, jobMc = jobCo ? { ...state.money, taxCode: jobCo.taxCode || "BR", pensionPct: jobCo.pensionPct || 0 } : state.money;
    const app = multi ? (mj && mj.shifts ? { hours: mj.net, gross: mj.gross, ...deductions(mj.gross, jobMc) } : null)
      : sm.t.shifts ? { hours: sm.t.net, gross: sm.t.gross, ...deductions(sm.t.gross, state.money) } : null;
    const hF = v => hrs(v) + " hrs";
    const row = (label, slip, est, f = gbp) => {
      if (!app || est == null) return `<tr><td>${label}</td><td class="num">${f(slip)}</td>${app ? "<td></td><td></td>" : ""}</tr>`;
      const diff = slip - est, ok = Math.abs(diff) < 1;
      return `<tr><td>${label}</td><td class="num">${f(slip)}</td><td class="num">${f(est)}</td><td class="num ${ok ? "okc" : "badc"}">${ok ? "✓ matches" : (diff > 0 ? "+" : "−") + f(Math.abs(diff))}</td></tr>`;
    };
    const head = `<thead><tr><th></th><th>Payslip</th>${app ? "<th>Your shifts</th><th>Difference</th>" : ""}</tr></thead>`;
    const nF = v => String(v);
    const counts = [ps.sleepIns != null ? row("Sleep-ins", ps.sleepIns, !multi && sm.t.shifts ? sm.t.sleepIns : null, nF) : "", ps.wakingNights != null ? row("Waking nights", ps.wakingNights, !multi && sm.t.shifts ? sm.t.wakingNights : null, nF) : ""].join("");
    const body = [row("Hours paid", ps.hours, app?.hours, hF), counts, row("Gross pay", ps.gross, app?.gross), row("Income tax", ps.tax, app?.tax), row("National Insurance", ps.ni, app?.ni), row("Pension", ps.pension, app?.pension), row("Net pay", ps.net, app?.net)].join("");
    // deductions re-worked on the payslip's own gross: proves the tax engine independently of hours
    const own = deductions(ps.gross, jobMc);
    const checks = [["Income tax", ps.tax, own.tax], ["National Insurance", ps.ni, own.ni], ["Pension", ps.pension, own.pension]];
    const bad = checks.filter(([, a, b]) => Math.abs(a - b) >= 1);
    let notes = bad.length ? `<div class="banner warn">On this payslip's gross, Shiftbuck's ${bad.map(b => b[0].toLowerCase()).join(" and ")} ${bad.length > 1 ? "differ" : "differs"} from your payslip (${bad.map(([l, a, b]) => `${l}: payslip ${gbp(a)}, Shiftbuck ${gbp(b)}`).join("; ")}).${bad.some(b => b[0] === "Pension") && ps.gross > 520 ? ` Your payslip pension works out at ${Math.round((ps.pension / (Math.min(ps.gross, 4189) - 520)) * 1000) / 10}% of qualifying earnings, so set "Pension you pay" to that.` : ""}</div>`
      : `<div class="banner ok">✓ Shiftbuck's tax, NI and pension maths matches this payslip to within £1.</div>`;
    if (!app) notes += `<p class="hint" style="margin:8px 0 0">No shifts were logged in Shiftbuck for this period, so only the deductions are checked.</p>`;
    if (multi) notes += `<p class="hint" style="margin:8px 0 0">This checks the payslip from ${esc(employerName(job, state.cfg))}. ${job === MAIN ? "To check another company's payslip, pick it at the top, beside the pay period." : "Shifts for your other companies are left out."}</p>`;
    else if (Math.abs(ps.gross - app.gross) >= 1) {
      const more = app.gross - ps.gross;
      notes += `<div class="banner ${more > 0 ? "bad" : "warn"}" style="margin-top:8px">${more > 0 ? `Your logged shifts come to <b>${gbp(more)}</b> more than this payslip.` : `This payslip is <b>${gbp(-more)}</b> more than your logged shifts. A shift may be missing from Shiftbuck.`}${more > 0 && !(ps.sleepPay > 0) && sm.t.sleep > 0 ? ` The payslip shows no sleep-in pay, but you logged ${sm.t.sleepIns} sleep-ins worth ${gbp(sm.t.sleep)}. Ask payroll how sleep-ins are being paid.` : more > 0 ? " Check for hours that weren't paid." : ""}</div>`;
    }
    if (app && ps.wakingNights != null && ps.wakingNights < sm.t.wakingNights) notes += `<div class="banner bad" style="margin-top:8px">You logged <b>${sm.t.wakingNights}</b> waking night${sm.t.wakingNights === 1 ? "" : "s"}, but this payslip shows ${ps.wakingNights}. Ask payroll whether one is missing.</div>`;
    if (app && ps.sleepIns != null && ps.sleepIns < sm.t.sleepIns) notes += `<div class="banner bad" style="margin-top:8px">You logged <b>${sm.t.sleepIns}</b> sleep-in${sm.t.sleepIns === 1 ? "" : "s"}, but this payslip shows ${ps.sleepIns}. Ask payroll whether one is missing.</div>`;
    $("#payBody").innerHTML = `<div class="tablewrap" style="margin-bottom:10px"><table class="paytable">${head}<tbody>${body}</tbody></table></div>${notes}${ps.payDate ? `<p class="hint" style="margin:8px 0 0">Paid ${fmt(parse(ps.payDate), { day: "numeric", month: "long", year: "numeric" })}.</p>` : ""}`;
  }
  $("#payEdit").onclick = () => {
    const key = state.payEditing || slipKey(curPeriod()), ps = state.payslips.get(key) || {};
    state.payEditing = key;
    $("#pDate").value = ps.payDate || ""; $("#pHours").value = ps.hours ?? ""; $("#pGross").value = ps.gross ?? ""; $("#pSleep").value = ps.sleepPay ?? 0;
    $("#pSleepN").value = ps.sleepIns ?? ""; $("#pWaking").value = ps.wakingNights ?? "";
    $("#pTax").value = ps.tax ?? ""; $("#pNi").value = ps.ni ?? ""; $("#pPension").value = ps.pension ?? ""; $("#pNet").value = ps.net ?? "";
    $("#payErr").hidden = true; render();
  };
  $("#payCancel").onclick = () => { state.payEditing = null; render(); };
  $("#payForm").addEventListener("submit", async e => {
    e.preventDefault();
    const n = id => $(id).value === "" ? null : Number($(id).value);
    const d = { payDate: $("#pDate").value || null, hours: n("#pHours"), gross: n("#pGross"), sleepPay: n("#pSleep") || 0, sleepIns: n("#pSleepN"), wakingNights: n("#pWaking"), tax: n("#pTax"), ni: n("#pNi"), pension: n("#pPension") || 0, net: n("#pNet") };
    if ([d.hours, d.gross, d.tax, d.ni, d.net].some(v => v == null || isNaN(v))) { $("#payErr").textContent = "Fill in hours, gross pay, income tax, National Insurance and net pay as they appear on the payslip."; $("#payErr").hidden = false; return; }
    if ([d.sleepIns, d.wakingNights].some(v => v != null && (isNaN(v) || v < 0 || v > 62 || !Number.isInteger(v)))) { $("#payErr").textContent = "Enter sleep-ins and waking nights as whole numbers, or leave them blank."; $("#payErr").hidden = false; return; }
    if (!state.db) { $("#payErr").textContent = "Payslips can't be saved in this view."; $("#payErr").hidden = false; return; }
    try { const key = state.payEditing; await payCol().doc(key).set(d); state.payEditing = null; toast("Payslip saved"); render(); { const ck = slipCheck(key); track.event("check_payslip", { result: !ck ? "no_shifts" : Math.abs(ck.more) < 1 ? "match" : ck.more > 0 ? "paid_less" : "paid_more" }); } setTimeout(() => supportPrompt("slip", key), 1400); }
    catch (e2) { $("#payErr").textContent = "The payslip didn't save. Try again."; $("#payErr").hidden = false; }
  });

  function buildPlanRows() {
    const list = pots();
    if (!state.potInit && list.length) { state.potInit = true; if (list.length === 1 && !(Number(list[0].value) > 0)) state.potOpen.add(list[0].id); }
    const sp = spendFor(state.moneyKey);
    $("#planRows").innerHTML = list.map((pt, i) => {
      const id = esc(pt.id), open = state.potOpen.has(pt.id);
      return `<div class="pot2" data-id="${id}" data-open="${open ? 1 : 0}" style="--pc:${PALETTE[i % PALETTE.length]}">
        <button type="button" class="phead" aria-expanded="${open}" aria-controls="pb2-${id}"><i class="pdot" aria-hidden="true"></i><span class="pmain"><b class="pnm">${esc(pt.name || "Spending box")}</b><span class="psub" id="pp-${id}"></span></span><svg class="chev" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 7.5 10 12.5 15 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div class="pbar"><i id="pb-${id}"></i></div>
        <div class="fold${open ? " open" : ""}" id="pb2-${id}"${open ? "" : " inert"}><div class="foldin"><div class="pbody">
          <div class="pfields">
            <label>Planned<span class="pamt"><input type="number" id="pv-${id}" value="${esc(pt.value || "")}" min="0" step="0.5" inputmode="decimal" placeholder="0"><select id="pm-${id}" aria-label="Plan type"><option value="fixed"${pt.mode === "fixed" ? " selected" : ""}>£</option><option value="pct"${pt.mode !== "fixed" ? " selected" : ""}>% of pay</option></select></span></label>
            <label>Spent so far (£)<input type="number" id="ps-${id}" value="${sp[pt.id] ?? ""}" min="0" step="0.01" inputmode="decimal" placeholder="0"></label>
          </div>
          <details class="pmore"><summary>Rename or change type</summary><div class="pfields">
            <label>Name<input type="text" id="pn-${id}" value="${esc(pt.name)}" maxlength="40"></label>
            <label>Counts as<select id="pk-${id}">${Object.entries(KIND).map(([k, l]) => `<option value="${k}"${(pt.kind || "need") === k ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          </div></details>
          <div class="pfoot"><span id="pl-${id}"></span><button type="button" class="pdel" aria-label="Remove ${esc(pt.name)}">Remove</button></div>
        </div></div></div>
      </div>`; }).join("");
  }

  const reduceMotion = () => (window.SBCalm ? window.SBCalm() : matchMedia("(prefers-reduced-motion: reduce)").matches);
  // The headline for the budget: a donut of how the plan is split, with what has been spent in the middle
  let bgShown = 0;
  function renderBudget(net, list, sp) {
    const spendPots = list.filter(x => (x.kind || "need") !== "save"), savePots = list.filter(x => x.kind === "save");
    const budget = spendPots.reduce((a, x) => a + planned(x, net), 0), spent = spendPots.reduce((a, x) => a + (Number(sp[x.id]) || 0), 0);
    const saveGoal = savePots.reduce((a, x) => a + planned(x, net), 0), saved = savePots.reduce((a, x) => a + (Number(sp[x.id]) || 0), 0);
    const card = $("#bgCard"); if (!card) return;
    card.hidden = !(budget > 0 || spent > 0 || saveGoal > 0);
    const pct = budget ? (spent / budget) * 100 : spent ? 100 : 0, left = budget - spent;
    const p = curPeriod(), total = daysIn(p).length, today = parse(todayStr);
    const elapsed = today < p.start ? 0 : today > p.end ? total : Math.round((today - p.start) / 864e5) + 1;
    const timePct = total ? Math.round((elapsed / total) * 100) : 0;
    const state_ = !budget ? "none" : pct > 100 ? "over" : pct >= 85 ? "near" : "ok";
    card.dataset.state = state_;
    const C = 2 * Math.PI * 52, ring = $("#bgRing");
    ring.style.setProperty("--circ", C.toFixed(1));
    ring.style.strokeDasharray = C.toFixed(1); ring.style.strokeDashoffset = (C * (1 - Math.min(1, pct / 100))).toFixed(1);
    const from = bgShown, to = Math.round(pct); bgShown = to;
    const el = $("#bgPct");
    if (reduceMotion() || from === to) el.textContent = to + "%";
    else { const t0 = performance.now(); const step = now => { const k = Math.min(1, (now - t0) / 700); el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))) + "%"; if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); }
    $("#bgPlanned").textContent = gbp(budget); $("#bgSpent").textContent = gbp(spent);
    $("#bgLeft").textContent = left >= 0 ? gbp(left) : gbp(-left) + " over";
    $("#bgLeftLbl").textContent = left >= 0 ? "Left to spend" : "Over budget by";
    $("#bgState").textContent = { none: "Set up your pots", ok: "On track", near: "Nearly at your budget", over: "Over budget" }[state_];
    $("#bgNote").textContent = budget ? `${timePct}% of the pay period has gone (day ${Math.min(elapsed, total)} of ${total}) and ${Math.round(pct)}% of the budget.` : "Add a % or £ amount to your pots to set a budget.";
    $("#bgTick").style.left = timePct + "%"; $("#bgFill").style.width = Math.min(100, pct) + "%";
    $("#bgUse").textContent = net ? `Plan uses ${Math.round(((budget + saveGoal) / net) * 100)}% of your ${gbp(net)} take-home` : "";
    $("#bgSave").textContent = saveGoal ? `Saving: ${gbp(saved)} of ${gbp(saveGoal)} planned (${Math.round((saved / saveGoal) * 100)}%)` : "";
  }
  function updatePlanNumbers() {
    const net = state.moneyNet || 0, sp = spendFor(state.moneyKey), list = pots();
    const byKind = { need: 0, want: 0, save: 0 }; let total = 0;
    list.forEach(pt => {
      const pl = planned(pt, net), s = Number(sp[pt.id]) || 0;
      total += pl; byKind[pt.kind || "need"] += pl;
      const el = id => document.getElementById(id + "-" + pt.id);
      if (!el("pp")) return;
      const plp = pennies(pl), r = plp ? s / plp : s ? 1.01 : 0;
      el("pp").textContent = pt.kind === "save" ? `${gbp(s)} put away of ${gbp(pl)}` : `${gbp(s)} spent of ${gbp(pl)}`;
      el("pb").style.width = Math.min(100, r * 100) + "%"; el("pb").className = r > 1 ? "over" : "";
      const hrs = pt.kind !== "save" && pl && sm_hours(pl) ? ` · about ${sm_hours(pl)} hrs of work` : "";
      el("pl").textContent = s ? (s <= plp ? `${gbp(plp - s)} left · ${Math.round(r * 100)}% used` : `${gbp(s - plp)} over plan`) + hrs : (pl ? "Nothing spent yet" : "Set an amount to plan this box");
    });
    const left = net - total;
    renderBudget(net, list, sp);
    renderWaterfall(state.moneyG || 0, state.moneyD, byKind, net);
    renderSpendAnalytics(net, list, sp);
    const pctSum = list.filter(x => x.mode !== "fixed").reduce((a, x) => a + (Number(x.value) || 0), 0);
    $("#fitPlan").hidden = !(net > 0 && pctSum > 0 && Math.abs(left) > 0.5);
    renderAnFold(list.filter(x => planned(x, net) > 0 || (Number(sp[x.id]) || 0) > 0).length);
  }
  // spending analytics stay folded away until the person opens them
  function setFold(open) { $("#anBtn").setAttribute("aria-expanded", String(open)); $("#anBody").classList.toggle("open", open); $("#anBody").inert = !open; }
  function renderAnFold(n) {
    $("#anEmpty").hidden = n > 0; $("#anInner").hidden = n === 0;
    $("#anHint").textContent = n ? "" : "Fills in as you budget";
    setFold(!!state.anUser);
  }
  $("#anBtn").addEventListener("click", () => { state.anUser = $("#anBtn").getAttribute("aria-expanded") !== "true"; setFold(state.anUser); });
  function renderSpendAnalytics(net, list, sp) {
    const p = curPeriod(), total = daysIn(p).length, today = parse(todayStr);
    const elapsed = today < p.start ? 0 : today > p.end ? total : Math.round((today - p.start) / 864e5) + 1;
    const daysLeft = total - elapsed;
    const rows = list.map(pt => ({ pt, plan: planned(pt, net), spent: Number(sp[pt.id]) || 0 }));
    const spent = rows.reduce((a, r) => a + r.spent, 0);
    const left = net - spent;
    const pace = elapsed && spent ? (spent / elapsed) * total : 0;
    $("#sEmpty").hidden = spent > 0;
    renderBurn(spent, net, elapsed, total);
    $("#sKpis").innerHTML = [
      ["Per day left", daysLeft ? gbp(Math.max(0, left) / daysLeft) : "–", daysLeft ? `for the ${daysLeft} day${daysLeft === 1 ? "" : "s"} left` : "period has ended"],
      ["On pace for", pace ? gbp(pace) : "–", pace ? "by the end of this period" : "needs some spending first"]
    ].map(([l, v, s]) => `<div class="kpi"><div class="eyebrow">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join("");

    const max = Math.max(1, ...rows.map(r => Math.max(r.plan, r.spent)));
    $("#sPots").innerHTML = rows.length ? rows.map(r => {
      const over = r.spent > pennies(r.plan);
      return `<div class="pvs"><span class="nm" title="${esc(r.pt.name)}">${esc(r.pt.name)}</span>
        <div class="tr"><div class="pl" style="width:${(r.plan / max) * 100}%"></div><div class="sp${over ? " over" : ""}" style="width:calc(${(r.spent / max) * 100}% - 6px);${r.spent ? "" : "display:none"}"></div></div>
        <span class="fig">${gbp(r.spent)} of ${gbp(r.plan)}${over ? ` · ${gbp(r.spent - r.plan)} over` : ""}</span></div>`;
    }).join("") : `<div class="empty">No pots in your plan yet.</div>`;

    const byKind = { need: 0, want: 0, save: 0 };
    rows.forEach(r => (byKind[r.pt.kind || "need"] += r.spent));
    const segs = [["need", "var(--day)"], ["want", "var(--night)"], ["save", "var(--c4)"]];
    const base = Math.max(net, spent) || 1;
    $("#sKindBar").innerHTML = segs.map(([k, c]) => `<i style="width:${(byKind[k] / base) * 100}%;background:${c}"></i>`).join("");
    $("#sKindLegend").innerHTML = segs.map(([k, c]) => `<span><span class="sw" style="background:${c}"></span>${KIND[k]} <b>${gbp(byKind[k])}</b></span>`).join("") + `<span><span class="sw" style="background:var(--sunk);border:1px solid var(--line)"></span>Not spent <b>${gbp(Math.max(0, left))}</b></span>`;

    const ins = [];
    const planTotal = rows.reduce((a, r) => a + r.plan, 0);
    if (planTotal > net + 0.5) ins.push(`Your plan is <b class="num">${gbp(planTotal - net)}</b> more than your take-home. Trim some pots so it balances.`);
    const overs = rows.filter(r => r.spent > r.plan + 0.005).sort((a, b) => (b.spent - b.plan) - (a.spent - a.plan));
    overs.slice(0, 2).forEach(r => ins.push(`${esc(r.pt.name)} is <b class="num">${gbp(r.spent - r.plan)}</b> over plan.`));
    if (spent) {
      const top = rows.slice().sort((a, b) => b.spent - a.spent)[0];
      ins.push(`${esc(top.pt.name)} is your biggest spend: <b class="num">${Math.round((top.spent / spent) * 100)}%</b> of everything spent.`);
      ins.push(`You've put away <b class="num">${gbp(byKind.save)}</b>, which is ${net ? Math.round((byKind.save / net) * 100) : 0}% of your take-home.`);
      if (pace > net) ins.push(`At this pace you'll spend <b class="num">${gbp(pace - net)}</b> more than you take home by ${fmt(p.end, { day: "numeric", month: "short" })}.`);
      else if (pace) ins.push(`At this pace you'll finish the period with about <b class="num">${gbp(net - pace)}</b> spare.`);
      const hrsLeft = sm_hours(Math.max(0, left));
      if (left < 0) ins.push(`Covering the overspend takes about <b class="num">${sm_hours(-left)}</b> more hours of work.`);
      else if (hrsLeft) ins.push(`What you have left is worth about <b class="num">${hrsLeft}</b> hours of work.`);
    }
    $("#sInsights").innerHTML = ins.length ? ins.map(x => `<li><span>${x}</span></li>`).join("") : `<li><span>Nothing to flag yet. Your plan fits your take-home.</span></li>`;

    // trend across pay periods that have spending recorded
    const hist = [...state.spend.entries()].map(([k, amounts]) => {
      const s = Object.values(amounts || {}).reduce((a, v) => a + (Number(v) || 0), 0);
      if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(k)) return null;
      const pp = periodFor(parse(k));
      return { k, pp, s, net: periodDed(summarise(pp)).net };
    }).filter(Boolean).sort((a, b) => a.k.localeCompare(b.k)).slice(-6);
    $("#sTrendWrap").hidden = hist.length < 2;
    if (hist.length >= 2) {
      const tm = Math.max(...hist.map(h => Math.max(h.s, h.net))) || 1;
      $("#sTrend").innerHTML = hist.map(h => `<div class="pvs"><span class="nm">${fmt(h.pp.start, { day: "numeric", month: "short" })} – ${fmt(h.pp.end, { day: "numeric", month: "short" })}</span>
        <div class="tr"><div class="pl" style="width:${(h.net / tm) * 100}%"></div><div class="sp${h.s > h.net ? " over" : ""}" style="width:calc(${(h.s / tm) * 100}% - 6px)"></div></div>
        <span class="fig">${gbp(h.s)} spent of ${gbp(h.net)} take-home</span></div>`).join("");
    }
  }
  // hours of work needed to earn a take-home amount, at this period's take-home per net hour
  function sm_hours(amount) {
    const p = curPeriod(), sm2 = summarise(p), t = sm2.t, d = periodDed(sm2);
    const perHr = t.net ? d.net / t.net : 0;
    return perHr ? Math.round((amount / perHr) * 10) / 10 : 0;
  }

  function draft() { if (!state.planDraft) state.planDraft = pots().map(x => ({ ...x })); return state.planDraft; }
  // the plan saves itself shortly after any change; spent amounts already did
  let planTimer;
  function queueSave() { clearTimeout(planTimer); planTimer = setTimeout(savePlanNow, 900); }
  async function savePlanNow() {
    if (!state.planDraft || !state.db) return;
    const clean = state.planDraft.map(x => ({ id: x.id, name: String(x.name || "Spending box").trim() || "Spending box", mode: x.mode === "fixed" ? "fixed" : "pct", value: Number(x.value) || 0, kind: x.kind || "need" }));
    try { await S.money().set({ ...state.money, pots: clean }); state.money = { ...state.money, pots: clean }; state.planDraft = null; state.builtKey = ""; track.event("set_budget", { pots: clean.length }); }
    catch (e) { toast("Your plan didn't save. Try again."); }
  }
  $("#planRows").addEventListener("input", e => {
    const t = e.target, m = t.id.match(/^(pn|pv|pm|pk|ps)-(.+)$/); if (!m) return;
    const [, f, id] = m;
    if (f === "ps") {
      const cur = { ...spendFor(state.moneyKey) }; if (t.value === "") delete cur[id]; else cur[id] = Number(t.value);
      state.spend.set(state.moneyKey, cur); updatePlanNumbers();
      clearTimeout(spendTimer); const k = state.moneyKey;
      spendTimer = setTimeout(async () => { if (!state.db) return; try { await S.spend().doc(k).set({ ...state.spend.get(k) }); } catch (e2) { toast("Spending didn't save"); } }, 800);
      return;
    }
    const pt = draft().find(x => x.id === id); if (!pt) return;
    if (f === "pn") { pt.name = t.value; const nm = t.closest(".pot2")?.querySelector(".pnm"); if (nm) nm.textContent = t.value || "Spending box"; }
    if (f === "pv") pt.value = t.value === "" ? 0 : Number(t.value);
    if (f === "pm") pt.mode = t.value; if (f === "pk") pt.kind = t.value;
    updatePlanNumbers(); queueSave();
  });
  $("#planRows").addEventListener("change", e => { if (/^p[mk]-/.test(e.target.id)) e.target.dispatchEvent(new Event("input", { bubbles: true })); });
  $("#planRows").addEventListener("click", e => {
    const head = e.target.closest(".phead");
    if (head) {
      const box = head.closest(".pot2"), id = box.dataset.id, open = !state.potOpen.has(id), body = box.querySelector(".fold");
      open ? state.potOpen.add(id) : state.potOpen.delete(id);
      box.dataset.open = open ? 1 : 0; head.setAttribute("aria-expanded", String(open)); body.classList.toggle("open", open); body.inert = !open;
      return;
    }
    const b = e.target.closest(".pdel"); if (!b) return;
    const id = b.closest(".pot2").dataset.id; state.planDraft = draft().filter(x => x.id !== id); state.potOpen.delete(id);
    buildPlanRows(); updatePlanNumbers(); queueSave();
  });
  // "+" opens the list of everyday boxes, so nobody starts from a blank form
  function renderChoices() {
    const used = new Set(pots().map(x => String(x.name || "").trim().toLowerCase()));
    $("#potChoices").innerHTML = CATALOG.filter(c => c.custom || !used.has(c.n.toLowerCase())).map(c => `<button type="button" data-n="${esc(c.n)}" data-k="${c.k}"${c.custom ? ' data-custom="1"' : ""}>${esc(c.n)}</button>`).join("");
  }
  function setMenu(open) { $("#addPot").setAttribute("aria-expanded", String(open)); $("#potMenu").classList.toggle("open", open); $("#potMenu").inert = !open; if (open) renderChoices(); }
  $("#addPot").onclick = () => setMenu($("#addPot").getAttribute("aria-expanded") !== "true");
  // reset: asks first, then clears the boxes and every spent amount (shifts and pay are never touched)
  function setReset(open) { $("#spReset").setAttribute("aria-expanded", String(open)); $("#spResetAsk").classList.toggle("open", open); $("#spResetAsk").inert = !open; }
  $("#spReset").onclick = () => setReset($("#spReset").getAttribute("aria-expanded") !== "true");
  $("#spResetNo").onclick = () => { setReset(false); $("#spReset").focus(); };
  $("#spResetYes").onclick = async () => {
    const b = $("#spResetYes"); b.disabled = true;
    clearTimeout(planTimer); state.planDraft = null; state.potOpen = new Set(); state.potInit = false; state.anUser = null;
    const keys = [...state.spend.keys()];
    try {
      if (state.db) { await S.money().set({ ...state.money, pots: [] }); await Promise.all(keys.map(k => S.spend().doc(k).delete())); }
      state.money = { ...state.money, pots: [] }; state.spend = new Map(); state.builtKey = "";
      setReset(false); render(); toast("Spending reset");
    } catch (e) { toast("Couldn't reset. Try again."); }
    b.disabled = false;
  };
  // the old starter plan put a "Buffer" and a "Personal & fun" box in everyone's account; drop them if they were never changed or used
  async function cleanSeeds() {
    if (state.seedDone || !state.loaded || !state.db) return;
    const list = state.money.pots || [];
    const used = id => [...state.spend.values()].some(s => Number(s && s[id]) > 0);
    const seed = (x, id, nm, v) => x.id === id && x.name === nm && x.mode === "pct" && Number(x.value) === v && !used(id);
    const keep = list.filter(x => !(seed(x, "buffer", "Buffer", 7) || seed(x, "fun", "Personal & fun", 10)));
    state.seedDone = true;
    if (keep.length === list.length) return;
    try { await S.money().set({ ...state.money, pots: keep }); state.money = { ...state.money, pots: keep }; state.builtKey = ""; render(); } catch (e) { state.seedDone = false; }
  }
  $("#potChoices").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    const id = "p" + Date.now().toString(36);
    draft().push({ id, name: b.dataset.custom ? "New box" : b.dataset.n, mode: "fixed", value: 0, kind: b.dataset.k });
    state.potOpen.add(id); setMenu(false); buildPlanRows(); updatePlanNumbers(); queueSave();
    const inp = document.getElementById(b.dataset.custom ? "pn-" + id : "pv-" + id);
    if (b.dataset.custom) document.getElementById("pn-" + id)?.closest("details")?.setAttribute("open", "");
    setTimeout(() => { inp?.focus({ preventScroll: false }); if (b.dataset.custom) inp?.select(); }, 260);
  });
  // Scale the % boxes so % boxes + fixed boxes = take-home exactly; fixed boxes are left alone
  $("#fitPlan").onclick = () => {
    const net = state.moneyNet || 0, d = draft();
    const fixed = d.filter(x => x.mode === "fixed").reduce((a, x) => a + (Number(x.value) || 0), 0);
    const pct = d.filter(x => x.mode !== "fixed");
    const sum = pct.reduce((a, x) => a + (Number(x.value) || 0), 0);
    if (!net || !sum) return;
    if (fixed > net) { toast("Your fixed boxes alone are more than your take-home"); return; }
    const target = ((net - fixed) / net) * 100;
    pct.forEach(x => { x.value = Math.round(((Number(x.value) || 0) * target / sum) * 10) / 10; });
    const biggest = pct.reduce((a, x) => (x.value > a.value ? x : a), pct[0]);
    biggest.value = Math.round((biggest.value + target - pct.reduce((a, x) => a + x.value, 0)) * 10) / 10;
    buildPlanRows(); updatePlanNumbers(); queueSave();
    toast("Plan fitted to your take-home");
  };
  $("#taxForm").addEventListener("change", async () => {
    const next = { ...state.money, employment: $("#tEmp").value, taxCode: ($("#tCode").value || "1257L").toUpperCase().replace(/\s+/g, " ").trim(), pensionPct: Math.max(0, Number($("#tPension").value) || 0), studentLoan: $("#tLoan").value };
    state.money = next; render();
    if (state.db) { try { await S.money().set({ ...next, pots: next.pots || [] }); toast("Tax settings saved"); } catch (e) { toast("Tax settings didn't save"); } }
  });

  // ---------- first-time setup ----------
  let S = null;
  function setupMode(on) {
    if (on && typeof obGo === "function" && !document.querySelector("#view-setup:not([hidden])")) obGo(OB_FIRST);
    document.querySelectorAll("section.view").forEach(v => { v.hidden = on ? v.id !== "view-setup" : v.id !== "view-" + state.view; });
    document.querySelectorAll(".tabs, .bottombar, .period, .fab, .gear").forEach(el => { el.hidden = on; });
    document.body.classList.toggle("onboarding", on);
    if (window.SBReveal) SBReveal();
    const tc = document.querySelector('meta[name="theme-color"]'); if (tc) tc.content = on ? "#FFFFFF" : "#3E4095";
  }
  // ---------- first-time setup: one question per screen ----------
  // ---------- profile: age group, sex, area, employer, community nickname ----------
  const NICK_A = ["NightOwl", "SleepIn", "EarlyBird", "KindHands", "TeaBreak", "LongShift", "CalmCarer", "SteadyHand", "QuietHero", "DayShift"];
  const nickFor = area => NICK_A[Math.floor(Math.random() * NICK_A.length)] + "_" + ((area || "").replace(/[^A-Za-z]/g, "").slice(0, 6) || String(Math.floor(10 + Math.random() * 89)));
  function profileCheck() {
    const err = m => { $("#setupErr").textContent = m; $("#setupErr").hidden = false; return false; };
    return true;
  }
  // The council area and community nickname are asked the first time someone opens Community, not here.
  const profileData = () => ({ createdAt: new Date().toISOString() });
  const OB_LAST = 7, OB_FIRST = window.SBAuth ? 1 : 0, OB_SKIP = 2, OB_TOTAL = OB_LAST - 1, obPos = s => s > OB_SKIP ? s - 1 : s; // step 2 (community) is no longer part of setup
  // Sign-up shifts: people type their own shift names (obNames); Waking night and Sleep-in are always there.
  // Each times row picks one of those names and sets its own start, finish and break. No fixed combinations:
  // shifts people type are paid by the hour; someone who does a long day then a sleep-in adds times for both.
  let obStep = 0, obDay = null, obType = 0, obNames = [], obRows = [], obRowNext = 1;
  const obNewRow = (name = "") => ({ id: obRowNext++, name, start: "", end: "", breakHrs: "" });
  obRows.push(obNewRow());
  const obWork = () => workKind($("#obWorkText").value);
  const obVal = id => $("#" + id).value.trim();
  const obTypesChosen = () => obRows.filter(r => r.name).map(r => {
    const paid = paidFor(r.name);
    return { name: r.name, paid, start: r.start, end: r.end, breakHrs: paid === "sleep" ? 0 : Number(r.breakHrs) || 0 };
  });
  const obPat = () => obTypesChosen();
  function obShiftPay() {
    const t = obTypesChosen()[obType]; if (obType === "none" || !t) return 0;
    const rate = Number(t.rate) > 0 ? Number(t.rate) : Number($("#uRate").value) || 0, sleep = Number($("#uSleep").value) || 0, h = typeHours(t);
    return (h == null ? 0 : Math.max(0, h - (Number(t.breakHrs) || 0)) * rate) + (t.paid === "hours" ? 0 : sleep);
  }
  // ---- setup motion: steps slide in from the direction you're moving; the shift pay rolls to its new value ----
  const calmMotion = () => (window.SBCalm ? window.SBCalm() : matchMedia("(prefers-reduced-motion: reduce)").matches);
  const springEase = () => getComputedStyle(document.body).getPropertyValue("--spring").trim() || "cubic-bezier(.22,1,.36,1)";
  function animateSafe(el, frames, opts) { try { return el.animate(frames, opts); } catch (e) { try { return el.animate(frames, { ...opts, easing: "cubic-bezier(.22,1,.36,1)" }); } catch (e2) {} } }
  function obEnter(dir) {
    const el = document.querySelector(`.obstep[data-step="${obStep}"]`);
    if (!el || !el.animate || calmMotion()) return;
    animateSafe(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: "cubic-bezier(.22,1,.36,1)" });
    animateSafe(el, [{ transform: `translate3d(${26 * dir}px,0,0)` }, { transform: "none" }], { duration: 420, easing: springEase() });
  }
  let obPayShown = 0, obPayRaf = 0;
  function obPayTo(v) {
    const el = $("#obPayV"); cancelAnimationFrame(obPayRaf);
    if (calmMotion() || !el.offsetParent || v === obPayShown) { el.textContent = gbp(v); obPayShown = v; return; }
    const from = obPayShown, t0 = performance.now(), d = 420;
    const tick = now => { const k = Math.min(1, (now - t0) / d), e = 1 - Math.pow(1 - k, 3); obPayShown = from + (v - from) * e; el.textContent = gbp(obPayShown); if (k < 1) obPayRaf = requestAnimationFrame(tick); else obPayShown = v; };
    obPayRaf = requestAnimationFrame(tick);
  }
  // Time pickers: each <input type="time"> in `box` gets an hour and a minute (5-minute steps) select in a pill.
  // The real input stays (hidden) as the value holder, so the code that reads it doesn't change.
  function obTimePickers(box) { return; // the shared time picker (timepicker.js) now handles every time input
    
    const p2 = n => String(n).padStart(2, "0");
    box.querySelectorAll('input[type="time"]').forEach(inp => {
      const pill = document.createElement("div"), hh = document.createElement("select"), mm = document.createElement("select"), colon = document.createElement("span");
      pill.className = "tpick"; pill.setAttribute("role", "group"); pill.setAttribute("aria-label", (inp.closest("label")?.firstChild?.textContent || "Time").trim());
      hh.setAttribute("aria-label", "Hour"); mm.setAttribute("aria-label", "Minutes"); colon.textContent = ":"; colon.setAttribute("aria-hidden", "true");
      for (let h = 0; h < 24; h++) hh.add(new Option(p2(h), p2(h)));
      for (let m = 0; m < 60; m += 5) mm.add(new Option(p2(m), p2(m)));
      const [h, m] = (inp.value || "00:00").split(":"); hh.value = h; mm.value = p2(Math.round(Number(m) / 5) * 5 % 60);
      const push = () => { inp.value = hh.value + ":" + mm.value; inp.dispatchEvent(new Event("input", { bubbles: true })); };
      hh.onchange = mm.onchange = push;
      pill.append(hh, colon, mm); inp.after(pill); inp.hidden = true;
    });
  }
  const obNum = n => String(Math.round(n * 100) / 100);
  // One line under each times card: what the shift adds up to.
  function obRowSummary(r) {
    if (!r.name) return "Choose a shift from your list.";
    if (!r.start || !r.end) return "Set the start and finish times.";
    const span = spanHrs(r.start, r.end), late = toMin(r.end) <= toMin(r.start) ? ", finishing next morning" : "";
    if (paidFor(r.name) === "sleep") return `Sleep-in, ${obNum(span)} hours${late}. Paid your sleep-in rate, not by the hour.`;
    const brk = Number(r.breakHrs) || 0;
    return `${obNum(Math.max(0, span - brk))} paid hours${brk ? ` after a ${obNum(brk)} hour break` : ""}${late}.`;
  }
  function obLibRender() {
    $("#obShiftChips").innerHTML = obNames.map(n => `<span class="obchip" role="listitem">${esc(n)}<button type="button" data-rm="${esc(n)}" aria-label="Remove ${esc(n)}">×</button></span>`).join("") +
      FIXED_SHIFTS.map(n => `<span class="obchip fixed" role="listitem">${esc(n)} <small>always there</small></span>`).join("");
    const all = [...obNames, ...FIXED_SHIFTS];
    $("#obTypeLib").innerHTML = `<div class="obgroup">Your times</div><p class="hint obhint">Pick a shift from your list, then set when it usually starts and finishes. Your shifts are paid by the hour. Doing a sleep-in or a waking night after a shift? Add times for Sleep-in or Waking night as well.</p><div class="stlist">` +
      obRows.map(r => {
        const used = new Set(obRows.filter(x => x.id !== r.id && x.name).map(x => x.name)), paid = paidFor(r.name);
        return `<div class="strow obrow" data-row="${r.id}">
        <div class="obrowhead"><label>Shift<select data-k="name"><option value="">Choose a shift</option>${all.filter(n => !used.has(n)).map(n => `<option value="${esc(n)}"${n === r.name ? " selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
          <button type="button" class="btn secondary obrowdel" data-del="${r.id}" aria-label="Remove these times">Remove</button></div>
        <label>Starts<input type="time" data-k="start" value="${esc(r.start)}"></label><label>Finishes<input type="time" data-k="end" value="${esc(r.end)}"></label>
        ${paid !== "sleep" ? `<label>Unpaid break (hrs)<input type="number" data-k="breakHrs" min="0" max="8" step="0.25" inputmode="decimal" placeholder="0" value="${esc(r.breakHrs)}"></label>` : ""}
        <p class="obrowsum" data-sum>${esc(obRowSummary(r))}</p></div>`;
      }).join("") + `</div><button type="button" class="obaddrow" id="obAddRow">+ Add times for another shift</button>`;
    obTimePickers($("#obTypeLib"));
  }
  function obAddShift() {
    const r = checkShiftName($("#obNewShift").value, obNames), errEl = $("#obShiftErr");
    if (r.error) { errEl.textContent = r.error; errEl.hidden = false; return; }
    obNames.push(r.name);
    const empty = obRows.find(x => !x.name); if (empty) empty.name = r.name; else obRows.push(obNewRow(r.name));
    $("#obNewShift").value = ""; errEl.hidden = true; obType = 0; obRender(); $("#obNewShift").focus();
  }
  $("#obAddShift").addEventListener("click", obAddShift);
  $("#obNewShift").addEventListener("input", () => { $("#obShiftErr").hidden = true; });
  $("#obShiftChips").addEventListener("click", e => {
    const b = e.target.closest("[data-rm]"); if (!b) return; const n = b.dataset.rm;
    obNames = obNames.filter(x => x !== n); obRows = obRows.filter(x => x.name !== n); if (!obRows.length) obRows.push(obNewRow());
    obType = 0; obRender(); $("#obNewShift").focus();
  });
  // Typing in a times card updates that card only (no redraw, so the cursor stays put); changing a dropdown redraws.
  $("#obTypeLib").addEventListener("input", e => {
    const el = e.target.closest("[data-row]"), k = e.target.dataset.k; if (!el || !k || e.target.tagName === "SELECT") return;
    const r = obRows.find(x => x.id === Number(el.dataset.row)); if (!r) return;
    r[k] = e.target.value; el.querySelector("[data-sum]").textContent = obRowSummary(r);
    $("#obPatPrev").innerHTML = obPrevText();
  });
  $("#obTypeLib").addEventListener("change", e => {
    if (e.target.tagName !== "SELECT") return;
    const el = e.target.closest("[data-row]"), k = e.target.dataset.k, r = el && obRows.find(x => x.id === Number(el.dataset.row)); if (!r) return;
    r[k] = e.target.value; obType = 0; obRender();
    const again = $("#obTypeLib").querySelector(`[data-row="${r.id}"] select[data-k="${k}"]`); if (again) again.focus();
  });
  $("#obTypeLib").addEventListener("click", e => {
    if (e.target.closest("#obAddRow")) { obRows.push(obNewRow()); obRender(); const s = $("#obTypeLib").querySelectorAll('select[data-k="name"]'); s[s.length - 1]?.focus(); return; }
    const d = e.target.closest("[data-del]"); if (!d) return;
    obRows = obRows.filter(x => x.id !== Number(d.dataset.del)); if (!obRows.length) obRows.push(obNewRow());
    obType = 0; obRender();
  });
  function obPrevText() {
    const timed = obTypesChosen().filter(t => t.start && t.end), n = obNames.length + FIXED_SHIFTS.length;
    return timed.length ? `You have <b>${n}</b> shifts in your list, with times for <b>${timed.length}</b>: ${timed.map(t => esc(t.name)).join(", ")}` : `You have <b>${n}</b> shifts in your list. Add times for the ones you work.`;
  }
  function obRender() {
    document.querySelectorAll(".obstep").forEach(el => el.hidden = Number(el.dataset.step) !== obStep);
    $("#obTop").hidden = obStep === 0;
    $("#obBar").style.width = (obPos(obStep) / OB_TOTAL * 100) + "%";
    { const pct = obPos(obStep) / OB_TOTAL * 100, c = $("#obCoin"), w = $("#obBar").parentNode.clientWidth;
      c.style.setProperty("--p", String(pct));
      c.style.setProperty("--rot", String(Math.round((w * pct / 100) / (Math.PI * 28) * 360))); } // rolls without slipping: distance / circumference
    document.querySelectorAll("#obAside [data-s], .obaside [data-s]").forEach(li => { const n = Number(li.dataset.s); li.classList.toggle("done", n < obStep); li.classList.toggle("now", n === obStep); li.setAttribute("aria-current", n === obStep ? "step" : "false"); });
    $("#obCount").textContent = obStep ? `Step ${obPos(obStep)} of ${OB_TOTAL}` : "";
    $("#obBack").hidden = obStep <= OB_FIRST;
    $("#obNext").hidden = obStep === OB_LAST; $("#setupBtn").hidden = obStep !== OB_LAST;
    $("#obNext").textContent = obStep === 0 ? "Get started" : obStep === 6 && !obVal("uUsers") ? "Skip" : "Next";
    obLibRender();
    const chosen = obTypesChosen();
    $("#obPatPrev").innerHTML = obPrevText();
    $("#obTypes").innerHTML = chosen.map((t, i) => `<button type="button" data-t="${i}" aria-pressed="${obType === i}">${esc(t.name)}<small>${t.start}–${t.end}</small></button>`).join("") + `<button type="button" data-t="none" aria-pressed="${obType === "none"}">Not now</button>`;
    $("#obPay").hidden = obType === "none"; obPayTo(obShiftPay());
    $("#setupBtn").textContent = obType === "none" || !chosen.length ? "Start my Shiftbook" : "Save and start";
    if (!$("#obDate").value) $("#obDate").value = todayStr;
    $("#setupErr").hidden = true;
  }
  function obCheck() {
    const err = m => { $("#setupErr").textContent = m; $("#setupErr").hidden = false; return false; };
    if (obStep === 1 && !obVal("uName")) return err("Add your first name.");
    if (!profileCheck()) return false;
    if (obStep === 3 && !(Number($("#uRate").value) > 0)) return err("Add your hourly rate, for example 13.00.");
    if (obStep === 3 && !(Number($("#uSleep").value || 0) >= 0)) return err("The sleep-in rate can't be below zero.");
    if (obStep === 4) { const d = Number($("#uDay").value); if (!(d >= 1 && d <= 31 && Number.isInteger(d))) return err("Type the day your pay month starts, from 1 to 31."); }
    if (obStep === 5 && $("#obNewShift").value.trim() && !obNames.length) return err("Tap Add to put your shift in the list.");
    if (obStep === 5 && !obTypesChosen().length) return err("Choose at least one shift and set its times. You can change them later.");
    if (obStep === 5) { const bad = obTypesChosen().find(t => !t.start || !t.end || (t.paid === "both" && !(t.hours > 0)) || (t.paid !== "sleep" && (Number(t.breakHrs) || 0) >= (typeHours(t) || 0))); if (bad) return err(`Check the times and break for ${bad.name}.`); }
    return true;
  }
  const obGo = n => { const prev = obStep; if (n === OB_SKIP) n = prev < OB_SKIP ? n + 1 : n - 1; obStep = Math.max(OB_FIRST, Math.min(OB_LAST, n)); obRender(); obEnter(obStep >= prev ? 1 : -1); const f = document.querySelector(`.obstep[data-step="${obStep}"] input`); if (f && obStep) setTimeout(() => f.focus({ preventScroll: true }), 50); window.scrollTo({ top: 0 }); };
  $("#obNext").onclick = () => { if (obCheck()) obGo(obStep + 1); };
  $("#obBack").onclick = () => obGo(obStep - 1);
  $("#setupForm").addEventListener("keydown", e => {
    if (e.key !== "Enter" || e.target.tagName !== "INPUT" || obStep >= OB_LAST) return;
    e.preventDefault(); if (e.target.id === "obNewShift") obAddShift(); else $("#obNext").click();
  });
  $("#obTypes").addEventListener("click", e => { const b = e.target.closest("[data-t]"); if (!b) return; obType = b.dataset.t === "none" ? "none" : Number(b.dataset.t); obRender(); });
  ["uName", "uRole", "uRate", "uSleep", "uDay", "uUsers"].forEach(id => $("#" + id).addEventListener("input", obRender));
  $("#setupForm").addEventListener("submit", async e => {
    e.preventDefault();
    if (obStep !== OB_LAST) { $("#obNext").click(); return; }
    const name = obVal("uName"), rate = Number($("#uRate").value), sleep = Number($("#uSleep").value) || 0, day = Number($("#uDay").value);
    if (!name || !(rate > 0) || !(day >= 1 && day <= 31)) { obGo(!name ? 1 : !(rate > 0) ? 3 : 4); obCheck(); return; }
    const types = obTypesChosen().map(t => ({ ...t })), t0 = types[obType], users = obVal("uUsers").split(",").map(x => x.trim()).filter(Boolean), pay = obShiftPay();
    $("#setupBtn").disabled = true; $("#setupErr").hidden = true;
    try {
      await S.money().set({ ...MONEY_DEFAULTS, pots: [] });
      await S.profile().set(profileData());
      const date = $("#obDate").value;
      if (obType !== "none" && t0 && date) {
        const h = typeHours(t0);
        await S.shifts().doc(date).set({ date, type: t0.name, start: t0.start, end: t0.end, users: [], sleepIn: t0.paid !== "hours", dayHours: h, breakHrs: h == null ? null : (t0.breakHrs ?? 0), rate: null, notes: "", updatedAt: new Date().toISOString() });
      }
      await S.main().set({ name, role: obVal("uRole") || (obWork() === "care" ? "Support Worker" : "Shift worker"), hourlyRate: rate, sleepInRate: sleep, periodStartDay: day, serviceUsers: users, workType: obWork(), workDescription: obVal("obWorkText"), shiftTypes: types });
      state.view = obType === "none" ? "log" : "overview";
      track.event("sign_up", { method: "shiftbuck", first_shift: obType !== "none" });
      toast(obType === "none" ? `Welcome, ${name}. Log your first shift when you're ready` : `Welcome, ${name}. Your first shift pays ${gbp(pay)}`);
    } catch (e2) {
      $("#setupErr").textContent = e2?.code === "invalid_argument" ? "Shiftbuck couldn't save. Sign out and back in, then try again." : "That didn't save. Check your connection and try again.";
      $("#setupErr").hidden = false;
    } finally { $("#setupBtn").disabled = false; }
  });



  // ---------- forecast ----------
  // Predicts the next 7 days from the last 8 weeks: how often each weekday was worked,
  // the most common shift type on that weekday, and the usual hours, break and workplaces.
  const forecast = () => forecastCore(viewShifts(), todayStr, calc);

  function renderForecast() {
    const f = forecast(), f0 = d => fmt(d, { weekday: "short", day: "numeric", month: "short" });
    if (!f.days.length) {
      $("#fcRange").textContent = "Next 7 days"; $("#fcPay").textContent = "–";
      $("#fcLegend").innerHTML = "<span>Log a few weeks of shifts and Shiftbuck will predict your next week.</span>";
      $("#fcList").innerHTML = ""; $("#fcBasis").textContent = ""; $("#fcRestText").textContent = ""; $("#fcRestPill").textContent = "";
      $("#ovNextPay").textContent = "–"; $("#ovNextPill").textContent = ""; $("#ovNextText").textContent = "Log a few weeks of shifts and Shiftbuck will predict your next week."; return;
    }
    // Pay counts only shifts the person has logged or added to their rota, the same as the rest outlook.
    // Predicted shifts are offers: they show with their pay, marked "Not counted", until they're added.
    const onRota = f.days.filter(x => x.existing), booked = onRota.reduce((a, x) => a + x.pay, 0);
    const extra = f.days.filter(x => !x.existing && x.guess && x.p >= 0.5), extraPay = extra.reduce((a, x) => a + x.pay, 0);
    const n = onRota.length, plural = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
    // Take-home share: tax and NI are worked out on a whole month's pay, so scale this week up to a month
    // (× 52 ÷ 12) and use that month's share. Using the pay period so far gave 100% early in the month, when
    // little had been earned yet and the tax-free allowance covered it all.
    const month = booked * 52 / 12, keep = month > 0 ? deductions(month, state.money).net / month : 0.8;
    $("#fcRange").textContent = `Booked pay · ${f0(f.days[0].d)} – ${f0(f.days[6].d)}`;
    $("#fcPay").textContent = gbp(booked);
    $("#fcLegend").innerHTML = `<span>${n ? `From the ${plural(n, "shift")} on your rota` : "No shifts on your rota yet"}</span>`
      + (extra.length ? `<span>Add the ${plural(extra.length, "likely shift")} and it's <b>${gbp(booked + extraPay)}</b></span>` : "")
      + (booked > 0 ? `<span>About <b>${gbp(booked * keep)}</b> take-home</span>` : "");
    $("#fcBasis").textContent = f.basis ? `From ${f.basis} shifts over the last ${f.weeks} week${f.weeks === 1 ? "" : "s"}` : "Predictions start after a few weeks of shifts";
    $("#fcList").innerHTML = f.days.map(x => {
      const s = x.existing || x.guess, pct = Math.round(x.p * 100);
      const st = x.existing ? ["onrota", "On your rota"] : !f.basis ? ["off", "Nothing on your rota"] : x.p >= 0.5 ? ["likely", `Likely · ${pct}%`] : x.p >= 0.3 ? ["maybe", `Possible · ${pct}%`] : ["off", `Likely day off · ${100 - pct}%`];
      const shown = !!x.existing || (!!x.guess && x.p >= 0.3);
      const det = shown && s ? `${esc(shiftKind(s))}${s.start && s.end ? ` ${esc(timesText(s))}` : ""}${hasDayHrs(s) ? ` · ${hrs(Number(s.dayHours))} hrs, ${hrs(Number(s.breakHrs) || 0)} break` : ""}${(s.users || []).length ? ` · ${esc(s.users.join(", "))}` : ""}` : f.basis ? "Rest day expected" : "Nothing logged";
      const btn = !x.existing && x.guess && x.p >= 0.3 ? `<button type="button" class="btn secondary fcadd" data-fc="${x.key}">Add to rota</button>` : "";
      return `<div class="fcday ${st[0]}"><div class="fcdate"><b>${fmt(x.d, { weekday: "short" })}</b><span>${fmt(x.d, { day: "numeric", month: "short" })}</span></div><div class="fcbody"><span class="fcpill ${st[0]}">${st[1]}</span><div class="fcdet">${det}</div><div class="fcbar" aria-hidden="true"><i style="width:${x.existing ? 100 : pct}%"></i></div></div><div class="fcpay num${shown && !x.existing ? " notcounted" : ""}">${shown ? `<span>${gbp(x.pay)}${x.existing ? "" : `<small class="fcnc">Not counted</small>`}</span>` : "–"}${btn}</div></div>`;
    }).join("");
    // Rest counts only shifts the person has logged or added to their rota. Predicted shifts are suggestions:
    // a day with nothing logged is a day off, so rest improves until they choose to add a shift.
    const rs = f.days.map(x => ({ x, r: restDay(x.key, state.shifts) })), red = rs.filter(o => o.r.level === "red"), amber = rs.filter(o => o.r.level === "amber");
    const lvl = red.length ? "red" : amber.length ? "amber" : "ok", worst = red[0] || amber[0];
    $("#fcRestCard").className = "card restcard lvl-" + lvl; restPulse($("#fcRestCard"), lvl); $("#fcRestPill").className = "rpill " + lvl;
    $("#fcRestPill").textContent = lvl === "red" ? "⚠ Not resting enough" : lvl === "amber" ? "Watch your rest" : "✓ Well rested";
    $("#ovNextPay").textContent = gbp(booked); $("#ovNextPill").className = "rpill " + lvl; $("#ovNextPill").textContent = $("#fcRestPill").textContent;
    $("#ovNextText").textContent = `Booked pay, ${f0(f.days[0].d)} – ${f0(f.days[6].d)}.${extra.length ? ` ${plural(extra.length, "more likely shift")} to add.` : ""} ${worst ? "Watch your rest." : n ? "Rest looks fine." : "Rest is improving."}`;
    $("#fcRestText").innerHTML = worst ? `From the shifts on your rota: ${worst.r.reasons[0]} on ${f0(worst.x.d)}. Try to keep a full day off this week.`
      : n ? `From the ${plural(n, "shift")} on your rota this week, you'll still get regular days off.`
      : "No shifts on your rota for the next 7 days, so your rest is improving. Predicted shifts below don't count until you add them.";
  }
  $("#fcList").addEventListener("click", e => {
    const b = e.target.closest(".fcadd"); if (!b) return;
    const x = forecast().days.find(y => y.key === b.dataset.fc); if (!x || !x.guess) return;
    openLog(x.key);
    state.form.users = new Set(x.guess.users); $("#fHours").value = x.guess.dayHours ?? ""; $("#fBreak").value = x.guess.breakHrs ?? "";
    state.form.type = x.guess.type; $("#fStart").value = x.guess.start || ""; $("#fEnd").value = x.guess.end || ""; $("#fRate").value = x.guess.rate ?? usualRate();
    setSleep(!!x.guess.sleepIn); renderUserChips(); preview();
    show("log"); toast("Predicted shift filled in. Check it, then tap Save shift");
  });
  // ---------- privacy and FAQ ----------
  let infoReturn = null;
  function openInfo(name) {
    infoReturn = state.needsSetup ? "setup" : state.view;
    document.querySelectorAll("section.view").forEach(v => { v.hidden = v.id !== "view-" + name; });
    document.querySelectorAll(".tabs, .bottombar, .period").forEach(el => { el.hidden = true; });
    window.scrollTo({ top: 0 });
  }
  function closeInfo() {
    ["privacy", "terms", "faq"].forEach(n => { $("#view-" + n).hidden = true; });
    if (document.body.classList.contains("authing")) { $("#view-auth").hidden = false; window.scrollTo({ top: 0 }); return; } // signed out: back to the sign-in screen
    document.querySelectorAll(".tabs, .bottombar, .period").forEach(el => { el.hidden = false; });
    if (state.needsSetup && typeof setupMode === "function") { setupMode(true); return; }
    show(infoReturn && infoReturn !== "setup" ? infoReturn : "overview");
  }
  document.addEventListener("click", e => {
    const o = e.target.closest("[data-info]"); if (o) { e.preventDefault(); openInfo(o.dataset.info); return; }
    if (e.target.closest("[data-info-back]")) closeInfo();
  });
  // the public homepage links straight to these pages: /app/#privacy, #terms, #faq
  const deepInfo = (location.hash.match(/^#(privacy|terms|faq)$/) || [])[1];
  if (deepInfo) setTimeout(() => openInfo(deepInfo), 700);
  if ($("#delAll")) {
    const delType = $("#delAllType"), delYes = $("#delAllYes");
    $("#delAll").onclick = () => { $("#delAllConfirm").hidden = false; $("#delAll").hidden = true; delType.value = ""; delYes.disabled = true; delType.focus(); };
    $("#delAllNo").onclick = () => { $("#delAllConfirm").hidden = true; $("#delAll").hidden = false; };
    delType.oninput = () => { delYes.disabled = delType.value.trim().toUpperCase() !== "DELETE"; };
    $("#delAllYes").onclick = async () => {
      if (!S) { toast("Nothing to delete in this view"); return; }
      $("#delAllYes").disabled = true;
      try {
        const jobs = [];
        state.shifts.forEach((_, k) => jobs.push(S.shifts().doc(k).delete()));
        state.spend.forEach((_, k) => jobs.push(S.spend().doc(k).delete()));
        (state.holidays || new Map()).forEach((_, k) => jobs.push(S.holidays().doc(k).delete()));
        (state.payslips || new Map()).forEach((_, k) => jobs.push(payCol().doc(k).delete()));
        await Promise.all(jobs);
        await S.rota().delete(); await S.money().delete(); await S.main().delete();
        if (window.SBAuth) { try { await SBAuth.deleteAccount(); } catch (e3) { } toast("Your account has been deleted"); setTimeout(() => location.reload(), 1200); return; }
        $("#delAllConfirm").hidden = true; $("#delAll").hidden = false; toast("All your Shiftbuck data has been deleted");
      } catch (e2) { toast("Some data wasn't deleted. Try again."); }
      finally { $("#delAllYes").disabled = $("#delAllType").value.trim().toUpperCase() !== "DELETE"; }
    };
  }

  // ---------- community: carers talk under nicknames ----------
  // Store interface (Claude db here; Supabase or demo in the GitHub build via window.makeCommunityStore):
  //   start(onFeed)          onFeed({ posts:[{id, mine, nick, area, space, text, at, replyTo}], hidden:Set, reports:[...] })
  //   post({space, text, replyTo, nick, area})   remove(id)   report(id, reason)   hide(id) / unhide(id) for moderators
  const CM_SPACES = [["all", "Everything"], ["area", "Near me"], ["pay", "Pay & sleep-ins"], ["rights", "Your rights at work"], ["rest", "Rest & wellbeing"], ["meet", "Meet-ups"], ["general", "General chat"]];
  const CM_LABEL = Object.fromEntries(CM_SPACES);
  const CM_HEART = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3s-7.4-4.4-9.2-9.1C1.5 7.6 4 4.6 7.2 4.6c2 0 3.6 1.1 4.8 2.8 1.2-1.7 2.8-2.8 4.8-2.8 3.2 0 5.7 3 4.4 6.6-1.8 4.7-9.2 9.1-9.2 9.1z"/></svg>`;
  const cm = { pane: "feed", store: null, feed: { posts: [], hidden: new Set(), reports: [], people: new Map(), team: { thread: [], unread: 0 }, announcements: [], inbox: [], dms: { threads: [], blocked: new Set() } }, space: "all", replyTo: null, reporting: null, uid: null, isMod: false, isTeam: false, thread: null, sheet: null, marking: "", dmReporting: null, lastBubbles: "" };
  const cmNorm = v => String(v || "").trim().toLowerCase();
  const cmAgo = iso => { const m = Math.round((Date.now() - new Date(iso)) / 60000); if (m < 1) return "just now"; if (m < 60) return m + " min ago"; const h = Math.round(m / 60); if (h < 24) return h + " h ago"; const d = Math.round(h / 24); return d < 7 ? d + (d === 1 ? " day ago" : " days ago") : new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
  const cmNickOk = (n, first) => /^[A-Za-z0-9_]{3,20}$/.test(n) && !(first && first.length > 2 && n.toLowerCase().includes(first.toLowerCase()));
  const cmNickFor = area => ["NightOwl", "SleepIn", "EarlyBird", "KindHands", "TeaBreak", "LongShift", "CalmCarer", "SteadyHand", "QuietHero", "DayShift"][Math.floor(Math.random() * 10)] + "_" + ((area || "").replace(/[^A-Za-z]/g, "").slice(0, 6) || String(Math.floor(10 + Math.random() * 89)));

  // Stops the most common ways a post could identify someone: postcodes, phone numbers,
  // emails, street addresses and the names of this person's workplaces.
  function cmCheck(text, opts = {}) {
    const t = String(text || "").trim();
    if (!t) return "Write something first.";
    if (opts.dm) {
      // private messages may carry the sender's own contact details and workplace, but never a postcode
      if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(t)) return "Take out the postcode. Don't share where someone lives in a message.";
      return null;
    }
    if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(t)) return "Take out the postcode. Posts can't include addresses.";
    if (/(\+44\s?|\b0)\d[\d\s-]{8,12}\d\b/.test(t)) return "Take out the phone number. Share contact details privately, not in a post.";
    if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(t)) return "Take out the email address.";
    if (/\b\d{1,4}[a-z]?\s+[A-Z][a-z]+(\s+[A-Z][a-z]+)?\s+(Road|Rd|Street|St|Avenue|Ave|Close|Court|Ct|Lane|Ln|Drive|Dr|Grove|Way|Gate|Crescent|Place|Terrace|Gardens|Hill)\b/.test(t)) return "Take out the address. Never post where someone lives or works.";
    const names = (state.cfg.serviceUsers || []).map(n => String(n).trim()).filter(n => n.replace(/\./g, "").length >= 2);
    const hit = names.find(n => new RegExp("(^|[^A-Za-z])" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^A-Za-z]|$)", "i").test(t));
    if (hit) return `Take out "${hit}". Posts can't name your workplace.`;
    return null;
  }

  // ---- Claude version of the store: one public doc per person at community/<id> holding their posts ----
  // Messages (Claude version): the team is everyone the owner gives edit access to.
  //   toTeam/<id>   {nick, area, msgs:[{id, text, at}]}   written by that carer, read by them and the team
  //   fromTeam/<id> {msgs:[{id, text, at}], teamSeenAt}   written by the team, read by that carer
  //   announce/all  {items:[{id, text, at}]}              written by the team, read by everyone
  //   data/users/<id>/inbox {teamSeenAt}                  private: when the carer last read the team's replies
  // Private carer-to-carer messages need the full app (Supabase), where only the two people can read them.
  const cmMsgId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function makeClaudeCommunityStore({ db, uid, isMod, isTeam, seenDoc }) {
    let mine = { nick: "", area: "", since: "", posts: [], likes: [] }, mineExists = false, loaded = false, pendingProfile = null;
    let posts = [], people = new Map(), hidden = new Set(), reports = [], cb = () => { };
    let toTeam = [], fromTeam = [], teamSeen = "", ann = [], tTo = new Map(), tFrom = new Map();
    const byAt = (a, b) => a.at.localeCompare(b.at);
    const inbox = () => [...new Set([...tTo.keys(), ...tFrom.keys()])].filter(pid => pid !== uid || (tTo.get(pid) || {}).msgs?.length).map(pid => {
      const a = tTo.get(pid) || {}, b = tFrom.get(pid) || {}, seen = b.teamSeenAt || "";
      const thread = [...(a.msgs || []).map(m => ({ ...m, mine: false, who: a.nick || "Carer" })), ...(b.msgs || []).map(m => ({ ...m, mine: true, who: "Team" }))].sort(byAt);
      const pp = people.get(pid) || {};
      return { pid, nick: a.nick || pp.nick || "Carer", area: a.area || pp.area || "", thread, last: thread[thread.length - 1] || null, unread: (a.msgs || []).filter(m => m.at > seen).length, fromTeamDoc: b };
    }).filter(x => x.thread.length).sort((x, y) => (y.last?.at || "").localeCompare(x.last?.at || ""));
    const emit = () => {
      const thread = [...toTeam.map(m => ({ ...m, mine: true, who: "You" })), ...fromTeam.map(m => ({ ...m, mine: false, who: "Shiftbuck team" }))].sort(byAt);
      cb({
        posts: posts.filter(p => isMod || !hidden.has(p.id) || p.mine), hidden, reports, people, canDM: false, isTeam,
        team: { thread, unread: fromTeam.filter(m => m.at > teamSeen).length }, announcements: ann, inbox: isTeam ? inbox() : [], dms: { threads: [], blocked: new Set() }
      });
    };
    const save = () => { mineExists = true; return db.doc("community/" + uid).set({ nick: mine.nick, area: mine.area, since: mine.since || new Date().toISOString(), posts: mine.posts.slice(-200), likes: (mine.likes || []).slice(-1000), updatedAt: new Date().toISOString() }); };
    async function applyProfile(p) {
      if (!p || !p.nick) return;
      if (mineExists && mine.nick === p.nick && (mine.area || "") === (p.area || "")) return;
      mine.nick = p.nick; mine.area = p.area || ""; mine.since ||= new Date().toISOString();
      await save();
    }
    return {
      start(onFeed) {
        cb = onFeed;
        db.collection("community").limit(500).onSnapshot(snap => {
          posts = []; people = new Map();
          // likes: each person keeps the ids of posts they like in their own doc; a post's count is everyone's total
          const likeCount = new Map(), myLikes = new Set(((snap.docs.find(d => d.id === uid) || { data: () => ({}) }).data() || {}).likes || []);
          snap.docs.forEach(d => new Set((d.data() || {}).likes || []).forEach(id => likeCount.set(id, (likeCount.get(id) || 0) + 1)));
          snap.docs.forEach(d => {
            const x = d.data() || {}; if (d.id === uid) { mine = { nick: x.nick || "", area: x.area || "", since: x.since || "", posts: x.posts || [], likes: x.likes || [] }; mineExists = true; }
            const ps = x.posts || [];
            if (x.nick) people.set(d.id, { nick: x.nick, area: x.area || "", since: x.since || (ps[0] && ps[0].at) || "", posts: ps.length, me: d.id === uid, dmOpen: false });
            ps.forEach(p => posts.push({ ...p, pid: d.id, nick: x.nick, area: x.area, mine: d.id === uid, likes: likeCount.get(p.id) || 0, liked: myLikes.has(p.id) }));
          });
          posts.sort((a, b) => b.at.localeCompare(a.at));
          if (!loaded) { loaded = true; if (pendingProfile) applyProfile(pendingProfile).catch(() => { }); }
          emit();
        }, () => { });
        db.doc("toTeam/" + uid).onSnapshot(s => { toTeam = ((s.exists && s.data()) || {}).msgs || []; emit(); }, () => { });
        db.doc("fromTeam/" + uid).onSnapshot(s => { fromTeam = ((s.exists && s.data()) || {}).msgs || []; emit(); }, () => { });
        if (seenDoc) seenDoc.onSnapshot(s => { teamSeen = ((s.exists && s.data()) || {}).teamSeenAt || ""; emit(); }, () => { });
        db.doc("announce/all").onSnapshot(s => { ann = (((s.exists && s.data()) || {}).items || []).slice().sort((a, b) => b.at.localeCompare(a.at)); emit(); }, () => { });
        if (isTeam) {
          db.collection("toTeam").limit(1000).onSnapshot(snap => { tTo = new Map(snap.docs.map(d => [d.id, d.data() || {}])); emit(); }, () => { });
          db.collection("fromTeam").limit(1000).onSnapshot(snap => { tFrom = new Map(snap.docs.map(d => [d.id, d.data() || {}])); emit(); }, () => { });
        }
        db.doc("moderation/hidden").onSnapshot(s => { hidden = new Set(Object.keys((s.exists && s.data()) || {}).filter(k => (s.data() || {})[k])); emit(); }, () => { });
        if (isMod) db.collection("reports").limit(500).onSnapshot(snap => { reports = []; snap.docs.forEach(d => Object.entries(d.data() || {}).forEach(([id, r]) => reports.push({ id, ...r }))); emit(); }, () => { });
      },
      async post({ space, text, replyTo, nick, area }) {
        mine.nick = nick; mine.area = area;
        mine.posts = [...mine.posts, { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), space, text, replyTo: replyTo || null, at: new Date().toISOString() }];
        await save();
      },
      async remove(id) { mine.posts = mine.posts.filter(p => p.id !== id && p.replyTo !== id); await save(); },
      async like(id, on) { const l = new Set(mine.likes || []); if (on) l.add(id); else l.delete(id); mine.likes = [...l]; await save(); },
      async report(id, reason) {
        const ref = db.doc("reports/" + uid), cur = await ref.get();
        await ref.set({ ...((cur.exists && cur.data()) || {}), [id]: { reason, at: new Date().toISOString() } });
      },
      async hide(id) { await db.doc("moderation/hidden").set({ ...Object.fromEntries([...hidden].map(k => [k, true])), [id]: true }); },
      async unhide(id) { const h = Object.fromEntries([...hidden].filter(k => k !== id).map(k => [k, true])); await db.doc("moderation/hidden").set(h); },
      async syncProfile(p) { if (!loaded) { pendingProfile = p; return; } await applyProfile(p); },
      async sendToTeam(text, me) {
        await db.doc("toTeam/" + uid).set({ nick: me.nick || "", area: me.area || "", msgs: [...toTeam, { id: cmMsgId(), text, at: new Date().toISOString() }].slice(-200), updatedAt: new Date().toISOString() });
      },
      async teamReply(pid, text) {
        const cur = tFrom.get(pid) || {}, now = new Date().toISOString();
        await db.doc("fromTeam/" + pid).set({ msgs: [...(cur.msgs || []), { id: cmMsgId(), text, at: now }].slice(-200), teamSeenAt: now, updatedAt: now });
      },
      async markRead(t) {
        const now = new Date().toISOString();
        if (t.kind === "team" && seenDoc) await seenDoc.set({ teamSeenAt: now });
        if (t.kind === "inbox") { const cur = tFrom.get(t.pid) || {}; await db.doc("fromTeam/" + t.pid).set({ msgs: cur.msgs || [], teamSeenAt: now, updatedAt: cur.updatedAt || now }); }
      },
      async announce(text) { await db.doc("announce/all").set({ items: [{ id: cmMsgId(), text, at: new Date().toISOString() }, ...ann].slice(0, 20) }); },
      async removeAnnouncement(id) { await db.doc("announce/all").set({ items: ann.filter(a => a.id !== id) }); }
    };
  }
  const makeCommunityStore = window.makeCommunityStore || makeClaudeCommunityStore;

  function cmMe() { const p = state.profile || {}; return { nick: p.nickname || "", area: p.area || "" }; }
  // Posts go to the space being looked at; "Everything" and "Near me" post to General chat
  const cmTarget = () => (["all", "area"].includes(cm.space) ? "general" : cm.space);
  function cmFabSync() { document.body.classList.toggle("cmpost-on", state.view === "community" && cm.pane === "feed" && !!cm.store && !$("#cmMain").hidden); }
  function cmOpenComposer() { $("#cmComposer").classList.add("open"); $("#cmScrim").hidden = false; document.body.classList.add("cmcomposing"); requestAnimationFrame(() => $("#cmText").focus({ preventScroll: true })); }
  function cmCloseComposer() { $("#cmComposer").classList.remove("open"); $("#cmScrim").hidden = true; document.body.classList.remove("cmcomposing"); }
  // The background refresh redraws these lists every few seconds. Skip the write when nothing changed, so nothing flickers, restarts or loses its scroll position.
  (() => {
    const d = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    ["#cmSpaces", "#cmFeed", "#cmMsgList", "#cmAnnList", "#cmModList"].forEach(q => {
      const el = document.querySelector(q); if (!el) return;
      Object.defineProperty(el, "innerHTML", { configurable: true, get() { return d.get.call(this); }, set(v) { if (this._h === v) return; this._h = v; d.set.call(this, v); } });
    });
  })();
  // Community is "coming soon" until config.js says communityOpen: true. Until then the tab shows what's planned,
  // and the messages with the Shiftbuck team (support) keep working; posts, spaces and carer-to-carer messages wait.
  const CM_LIVE = !!(window.SHIFTBOOK_CONFIG || {}).communityOpen;
  document.body.classList.toggle("cmsoon", !CM_LIVE);
  function renderSoon() {
    const on = !!(state.profile && state.profile.notifyCommunity);
    $("#cmNotifyRow").hidden = on; $("#cmNotifyDone").hidden = !on;
  }
  $("#cmNotify").onclick = async () => {
    if (!S) { toast("Sign in again to save this"); return; }
    $("#cmNotify").disabled = true;
    try { await S.profile().set({ ...(state.profile || {}), notifyCommunity: new Date().toISOString() }); state.profile = { ...(state.profile || {}), notifyCommunity: true }; renderSoon(); toast("You're on the list"); }
    catch (e) { toast("That didn't save. Try again."); }
    finally { $("#cmNotify").disabled = false; }
  };
  function renderCommunity() {
    if (!$("#view-community")) return;
    $("#cmSoon").hidden = CM_LIVE;
    if (!CM_LIVE) {
      renderSoon();
      $("#cmJoin").hidden = true; $("#cmMain").hidden = false; cm.pane = "msgs";
      $("#cmPaneFeed").hidden = true; $("#cmPaneMsgs").hidden = false;
      cmFabSync(); renderMessages(); return;
    }
    const me = cmMe(), joined = !!me.nick;
    $("#cmJoin").hidden = joined; $("#cmMain").hidden = !joined;
    $("#cmPaneFeed").hidden = cm.pane !== "feed"; $("#cmPaneMsgs").hidden = cm.pane !== "msgs";
    document.querySelectorAll(".cmseg [data-pane]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.pane === cm.pane)));
    document.querySelector(".cmseg").style.setProperty("--cs", cm.pane === "msgs" ? 1 : 0);
    cmFabSync();
    // lists glide in when the pane, the space or the filter changes, not on every background refresh
    const ek = cm.pane + "|" + (cm.space || "") + "|" + (cm.filter || "") + "|" + joined;
    if (ek !== cm._ek) { cm._ek = ek; ["#cmFeed", "#cmMsgList", "#cmSpaces"].forEach(q => { const el = $(q); if (!el) return; el.classList.remove("enter"); void el.offsetWidth; el.classList.add("enter"); }); }
    const myPid = [...(cm.feed.people || new Map()).entries()].find(([, v]) => v.me)?.[0];
    $("#cmMe").innerHTML = joined ? `You're ${myPid ? `<button type="button" class="linkinline" data-prof="${esc(myPid)}">${esc(me.nick)}</button>` : esc(me.nick)}${me.area ? " · " + esc(me.area) : ""}` : "";
    if (!joined) { if (!$("#cmJoin").contains(document.activeElement)) { $("#cmArea").value ||= (state.profile && state.profile.area) || ""; } return; }
    const spaces = CM_SPACES.map(([k, l]) => [k, k === "area" ? (me.area ? `Near me · ${me.area}` : l) : l]);
    $("#cmSpaces").innerHTML = spaces.map(([k, l]) => `<button type="button" data-cs="${k}" aria-pressed="${k === cm.space}">${esc(l)}</button>`).join("");
    const tgt = cmTarget();
    $("#cmPostTo").textContent = cm.replyTo ? "" : `Posting in ${CM_LABEL[tgt] || "General chat"}`;
    const all = cm.feed.posts, top = all.filter(p => !p.replyTo);
    const inSpace = p => cm.space === "all" || (cm.space === "area" ? cmNorm(p.area) === cmNorm(me.area) : p.space === cm.space);
    const list = top.filter(inSpace);
    const card = (p, isReply) => {
      const replies = isReply ? [] : all.filter(r => r.replyTo === p.id).sort((a, b) => a.at.localeCompare(b.at));
      const hiddenNote = cm.feed.hidden.has(p.id) ? `<span class="cmtag" style="background:var(--bad-soft);color:var(--bad)">${p.mine ? "Hidden by a moderator" : "Hidden"}</span>` : "";
      const reporting = cm.reporting === p.id ? `<div class="cmreport"><b>Why are you reporting this?</b><div class="obchips">${[["person", "Names or describes someone"], ["details", "Contact or address details"], ["abuse", "Abusive or unkind"], ["spam", "Spam or selling"], ["other", "Something else"]].map(([k, l]) => `<button type="button" data-rep="${k}" data-id="${esc(p.id)}">${l}</button>`).join("")}</div><button type="button" class="linkinline" data-repcancel>Cancel</button></div>` : "";
      return `<article class="cmpost${p.mine ? " mine" : ""}">
        <div class="cmwho">${p.pid ? `<button type="button" class="cmnick" data-prof="${esc(p.pid)}">${esc(p.nick || "Carer")}</button>` : `<b>${esc(p.nick || "Carer")}</b>`}${p.area ? `<span>${esc(p.area)}</span>` : ""}<span>${cmAgo(p.at)}</span>${!isReply ? `<span class="cmtag">${esc(CM_LABEL[p.space] || "General chat")}</span>` : ""}${p.mine ? '<span class="cmtag">You</span>' : ""}${hiddenNote}</div>
        <div class="cmbody">${esc(p.text)}</div>
        <div class="cmacts">${typeof p.likes === "number" && !cm.feed.hidden.has(p.id) ? `<button type="button" class="cmlike" data-like="${esc(p.id)}" aria-pressed="${!!p.liked}" aria-label="${p.liked ? "Unlike" : "Like"}${p.likes ? `, ${p.likes} like${p.likes === 1 ? "" : "s"}` : ""}">${CM_HEART}<span>${p.likes || "Like"}</span></button>` : ""}${!isReply ? `<button type="button" data-reply="${esc(p.id)}">Comment${replies.length ? ` · ${replies.length}` : ""}</button>` : ""}${p.mine ? `<button type="button" class="danger" data-del="${esc(p.id)}">Delete</button>` : `<button type="button" data-report="${esc(p.id)}">Report</button>`}${cm.isMod && !p.mine ? `<button type="button" class="danger" data-hide="${esc(p.id)}">${cm.feed.hidden.has(p.id) ? "Unhide" : "Hide"}</button>` : ""}</div>
        ${reporting}
        ${replies.length ? `<div class="cmreplies">${replies.map(r => card(r, true)).join("")}</div>` : ""}
      </article>`;
    };
    $("#cmFeed").innerHTML = list.length ? list.map(p => card(p, false)).join("")
      : `<div class="cmempty">${cm.space === "all" ? "No posts yet. Be the first to say hello." : cm.space === "area" ? `No posts from ${esc(me.area || "your area")} yet.` : `Nothing in ${esc(CM_LABEL[cm.space])} yet. Start the conversation.`}</div>`;
    $("#cmMod").hidden = !cm.isMod;
    if (cm.isMod) {
      const byId = Object.fromEntries(all.map(p => [p.id, p])), seen = {};
      cm.feed.reports.forEach(r => { (seen[r.id] = seen[r.id] || []).push(r.reason); });
      const ids = Object.keys(seen);
      const dmr = (cm.feed.dmReports || []).map(r => `<div class="cmpost"><div class="cmwho"><b>Private message from ${esc(r.nick || "a carer")}</b><span>${r.count} report${r.count === 1 ? "" : "s"}: ${esc(r.reason)}</span></div><div class="cmbody">${esc(r.text)}</div><div class="cmacts"><button type="button" class="danger" data-restrict="${esc(r.id)}">Stop them sending messages</button></div></div>`).join("");
      $("#cmModList").innerHTML = dmr + (ids.length ? ids.map(id => { const p = byId[id]; return p ? `<div class="cmpost"><div class="cmwho"><b>${esc(p.nick)}</b><span>${seen[id].length} report${seen[id].length === 1 ? "" : "s"}: ${esc([...new Set(seen[id])].join(", "))}</span></div><div class="cmbody">${esc(p.text)}</div><div class="cmacts"><button type="button" class="danger" data-hide="${esc(id)}">${cm.feed.hidden.has(id) ? "Unhide" : "Hide for everyone"}</button></div></div>` : ""; }).join("") : (dmr ? "" : `<div class="cmempty">No reports.</div>`));
    }
    const rp = cm.replyTo && all.find(p => p.id === cm.replyTo);
    $("#cmReplying").hidden = !rp; $("#cmPostTo").hidden = !!rp;
    $("#cmReplyTxt").textContent = rp ? `Commenting on ${rp.nick}'s post` : "";
    $("#cmTextLbl").textContent = rp ? "Your comment" : "What's on your mind?";
    $("#cmPost").textContent = rp ? "Comment" : "Post";
    renderMessages(); cmRenderSheet();
  }

  // ---------- messages: the Shiftbuck team, and (full app) other carers ----------
  const cmInitial = n => esc(String(n || "?").replace(/[^A-Za-z0-9]/g, "").charAt(0).toUpperCase() || "?");
  function cmUnreadTotal(f = cm.feed) {
    return (f.team?.unread || 0) + (cm.isTeam ? (f.inbox || []).reduce((a, x) => a + (x.unread || 0), 0) : 0) + (f.dms?.threads || []).reduce((a, x) => a + (x.unread || 0), 0);
  }
  function cmBadge() { const n = cmUnreadTotal(); const sb = document.getElementById("cmSegBadge"); if (sb) { sb.hidden = !n; sb.textContent = n > 9 ? "9+" : String(n); } document.querySelectorAll('[data-view="community"]').forEach(b => { b.toggleAttribute("data-unread", n > 0); b.setAttribute("aria-label", n ? `Community, ${n} unread message${n === 1 ? "" : "s"}` : "Community"); }); }
  function cmThreadInfo(t, f = cm.feed) {
    if (!t) return null;
    if (t.kind === "team") return { name: "Shiftbuck team", sub: "Only you and the Shiftbuck team can read these messages.", msgs: f.team?.thread || [], unread: f.team?.unread || 0 };
    const pp = (f.people && f.people.get(t.pid)) || {};
    if (t.kind === "inbox") {
      const x = (f.inbox || []).find(i => i.pid === t.pid) || {};
      const msgs = x.thread || (f.open && f.open.key === "inbox:" + t.pid ? f.open.msgs : null);
      return { name: x.nick || pp.nick || "Carer", sub: `${x.area || pp.area ? esc(x.area || pp.area) + " · " : ""}Writing to the Shiftbuck team. Your replies show as "Shiftbuck team".`, msgs, unread: x.unread || 0 };
    }
    const x = (f.dms?.threads || []).find(i => i.pid === t.pid) || {};
    const msgs = f.open && f.open.key === "dm:" + t.pid ? f.open.msgs : null;
    return { name: x.nick || pp.nick || "Carer", sub: `${x.area || pp.area ? esc(x.area || pp.area) + " · " : ""}Private: only the two of you can read this.`, msgs, unread: x.unread || 0 };
  }
  function cmRow(key, av, name, sub, unread, team) {
    return `<button type="button" class="cmrow" data-open="${esc(key)}"><span class="av${team ? " team" : ""}" aria-hidden="true">${av}</span><span class="tx"><b>${esc(name)}</b><span>${esc(sub)}</span></span>${unread ? `<span class="badge" aria-label="${unread} unread">${unread}</span>` : ""}</button>`;
  }
  // GitHub build without Supabase: everything is kept in this browser only
  const cmDemo = () => !!(window.SBAuth && window.SBAuth.mode !== "supabase");
  const cmLast = l => l ? (l.mine ? "You: " : "") + l.text : "";
  function renderMessages() {
    const f = cm.feed, t = cm.thread;
    cmBadge();
    const ann = f.announcements || [];
    $("#cmAnn").hidden = !ann.length;
    $("#cmAnnList").innerHTML = ann.slice(0, 3).map(a => `<div class="cmannitem"><div class="cmbody">${esc(a.text)}</div><div class="cmwho"><span>${cmAgo(a.at)}</span>${cm.isTeam ? `<button type="button" class="linkinline" data-unann="${esc(a.id)}">Remove</button>` : ""}</div></div>`).join("");
    $("#cmAnnForm").hidden = !(cm.isTeam && !t);
    $("#cmMsgHome").hidden = !!t; $("#cmThread").hidden = !t;
    const total = cmUnreadTotal(f);
    $("#cmMsgHint").textContent = total ? `${total} unread` : "";
    if (!t) {
      const team = f.team || { thread: [] }, lastT = team.thread[team.thread.length - 1];
      let h = cmRow("team", "S", "Shiftbuck team", lastT ? cmLast(lastT) : "Questions, problems or ideas? Message us.", team.unread, true);
      if (cm.isTeam) {
        h += `<div class="cmsect">Carers writing to the team</div>`;
        h += (f.inbox || []).length ? f.inbox.map(x => cmRow("inbox:" + x.pid, cmInitial(x.nick), x.nick || "Carer", cmLast(x.last) || x.area || "", x.unread)).join("") : `<div class="cmempty">No messages from carers yet.</div>`;
      }
      if (!CM_LIVE) { /* carer-to-carer messages open with the community */ }
      else if (f.canDM) {
        h += `<div class="cmsect">Carers</div>`;
        h += (f.dms?.threads || []).length ? f.dms.threads.map(x => cmRow("dm:" + x.pid, cmInitial(x.nick), x.nick || "Carer", cmLast(x.last), x.unread)).join("") : `<p class="hint" style="margin:0">To message a carer, tap their nickname on a post.</p>`;
      } else {
        h += `<p class="hint" style="margin:10px 0 0">${cmDemo() ? "Demo mode: the community and messages only live in this browser, so there's nobody else here yet. Connect Shiftbuck to Supabase (see the README) and carers can post to each other and send private messages." : "Private messages between carers come with the full Shiftbuck app, where only the two people talking can read them. Until then, reply to each other's posts."}</p>`;
      }
      $("#cmMsgList").innerHTML = h; cm.lastBubbles = "";
      return;
    }
    const info = cmThreadInfo(t, f);
    $("#cmThreadName").textContent = info.name;
    const blocked = t.kind === "dm" && f.dms?.blocked?.has(t.pid);
    $("#cmThreadSub").innerHTML = blocked ? "You've blocked this carer. Unblock them to message again." : info.sub;
    $("#cmThreadActs").innerHTML = t.kind === "dm" ? `<button type="button" data-prof="${esc(t.pid)}">Profile</button><button type="button" class="danger" data-${blocked ? "unblock" : "block"}="${esc(t.pid)}">${blocked ? "Unblock" : "Block"}</button>` : "";
    $("#cmMsgForm").hidden = !!blocked;
    $("#cmMsgLbl").textContent = t.kind === "inbox" ? "Reply as the Shiftbuck team" : t.kind === "team" ? "Message the Shiftbuck team" : `Message ${info.name}`;
    const reasons = [["unwanted", "Unwanted or creepy"], ["abuse", "Abusive or threatening"], ["details", "Asks for personal details or money"], ["spam", "Spam or selling"], ["other", "Something else"]];
    const html = info.msgs == null ? `<div class="cmempty">Loading…</div>` : info.msgs.length ? info.msgs.map(m => `<div class="cmbub${m.mine ? " mine" : ""}"><span class="who">${esc(m.who)}</span><span class="txt">${esc(m.text)}</span><span class="when">${cmAgo(m.at)}</span>${t.kind === "dm" && !m.mine ? (cm.dmReporting === m.id ? `<div class="cmreport"><b>Why are you reporting this?</b><div class="obchips">${reasons.map(([k, l]) => `<button type="button" data-dmrep="${k}" data-id="${esc(m.id)}">${l}</button>`).join("")}</div><button type="button" class="linkinline" data-dmrepcancel>Cancel</button></div>` : `<button type="button" class="linkinline" data-dmreport="${esc(m.id)}">Report</button>`) : ""}</div>`).join("")
      : `<div class="cmempty">${t.kind === "team" ? "Tell us what's working, what isn't, or ask anything about Shiftbuck." : "No messages yet. Say hello."}</div>`;
    if (html !== cm.lastBubbles) { const had = !!cm.lastBubbles; $("#cmBubbles").innerHTML = html; if (had && $("#cmBubbles").lastElementChild) $("#cmBubbles").lastElementChild.classList.add("new"); cm.lastBubbles = html; $("#cmBubbles").scrollTop = $("#cmBubbles").scrollHeight; }
    const key = t.kind + ":" + (t.pid || "");
    if (info.unread && cm.marking !== key && cm.store?.markRead) { cm.marking = key; cm.store.markRead(t).catch(() => { }).finally(() => { setTimeout(() => { if (cm.marking === key) cm.marking = ""; }, 1500); }); }
  }
  function cmOpen(t) {
    cm.thread = t; cm.lastBubbles = ""; cm.dmReporting = null; cm.sheet = null;
    $("#cmMsgErr").hidden = true; $("#cmMsgText").value = "";
    if (cm.store?.openThread) cm.store.openThread(t).catch(() => { });
    cm.pane = "msgs"; renderCommunity(); $("#cmMsgs").scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function cmRenderSheet() {
    const pid = cm.sheet, box = $("#cmSheet");
    if (!pid) { box.hidden = true; return; }
    const f = cm.feed, p = (f.people && f.people.get(pid)) || {};
    const fromPosts = f.posts.filter(x => x.pid === pid);
    const nick = p.nick || fromPosts[0]?.nick || "Carer", area = p.area || fromPosts[0]?.area || "";
    $("#cmSheetNick").textContent = nick;
    $("#cmSheetArea").textContent = area ? `Carer · ${area}` : "Carer";
    const since = p.since ? new Date(p.since).toLocaleDateString("en-GB", { month: "long", year: "numeric" }) : "";
    $("#cmSheetStats").innerHTML = `${since ? `<span>Joined <b>${esc(since)}</b></span>` : ""}<span><b>${p.posts ?? fromPosts.length}</b> post${(p.posts ?? fromPosts.length) === 1 ? "" : "s"}</span>`;
    const blocked = f.dms?.blocked?.has(pid);
    let note = "", acts = "";
    if (p.me) {
      note = "This is you. Other carers only see your nickname and area.";
      if (f.canDM) acts = `<button type="button" class="btn secondary" data-dmopen="${p.dmOpen ? "off" : "on"}">${p.dmOpen ? "Stop new messages from carers" : "Let carers message me"}</button>`;
    } else if (!f.canDM) {
      note = cmDemo() ? "In demo mode there are no other carers to message. Connect Supabase to turn on private messages." : "Private messages between carers come with the full Shiftbuck app. For now, reply to their posts.";
    } else if (blocked) {
      note = "You've blocked this carer. They can't message you.";
      acts = `<button type="button" class="btn secondary" data-unblock="${esc(pid)}">Unblock</button>`;
    } else {
      note = p.dmOpen === false ? "This carer isn't taking new messages right now." : "Only the two of you can read private messages. Never share where you or the people you support live.";
      acts = (p.dmOpen === false ? "" : `<button type="button" class="btn" data-msg="${esc(pid)}">Message</button>`) + `<button type="button" class="btn danger" data-block="${esc(pid)}">Block</button>`;
    }
    $("#cmSheetNote").textContent = note; $("#cmSheetActs").innerHTML = acts;
    const wasHidden = box.hidden; box.hidden = false;
    if (wasHidden) $("#cmSheetClose").focus();
  }
  function cmCloseSheet() { const pid = cm.sheet; cm.sheet = null; cmRenderSheet(); const back = pid && document.querySelector(`#cmFeed [data-prof="${CSS.escape(pid)}"]`); if (back) back.focus(); }
  $("#cmSheetClose").onclick = cmCloseSheet;
  document.querySelector(".cmseg").addEventListener("click", e => { const b = e.target.closest("[data-pane]"); if (!b || cm.pane === b.dataset.pane) return; cm.pane = b.dataset.pane; renderCommunity(); window.scrollTo({ top: 0 }); });
  $("#cmMe").addEventListener("click", e => { const b = e.target.closest("[data-prof]"); if (b) { cm.sheet = b.dataset.prof; cmRenderSheet(); } });
  $("#cmSheet").addEventListener("click", e => { if (e.target === $("#cmSheet")) cmCloseSheet(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && cm.sheet) cmCloseSheet(); });
  $("#cmThreadBack").onclick = () => { cm.thread = null; cm.dmReporting = null; if (cm.store?.closeThread) cm.store.closeThread(); renderCommunity(); };
  $("#cmMsgText").addEventListener("input", () => { $("#cmMsgErr").hidden = true; });
  $("#cmMsgForm").addEventListener("submit", async e => {
    e.preventDefault(); const t = cm.thread; if (!t || !cm.store) return;
    const text = $("#cmMsgText").value.trim(), problem = cmCheck(text, { dm: true });
    const err = m => { $("#cmMsgErr").textContent = m; $("#cmMsgErr").hidden = false; };
    if (problem) return err(problem);
    $("#cmMsgSend").disabled = true;
    try {
      if (t.kind === "team") await cm.store.sendToTeam(text, cmMe());
      else if (t.kind === "inbox") await cm.store.teamReply(t.pid, text);
      else await cm.store.dmSend(t.pid, text);
      $("#cmMsgText").value = ""; toast("Message sent");
    } catch (e2) { err(t.kind === "dm" ? "That didn't send. This carer may not be taking messages, or you've sent a lot in the last hour." : t.kind === "inbox" ? "That didn't send. Only the Shiftbuck team can reply here." : "That didn't send. Check your connection and try again."); }
    finally { $("#cmMsgSend").disabled = false; }
  });
  $("#cmAnnForm").addEventListener("submit", async e => {
    e.preventDefault(); const text = $("#cmAnnText").value.trim(); if (!text || !cm.store?.announce) return;
    try { await cm.store.announce(text); $("#cmAnnText").value = ""; toast("Sent to everyone"); } catch (e2) { toast("Only the Shiftbuck team can send announcements."); }
  });
  $("#cmSpaces").addEventListener("click", e => { const b = e.target.closest("[data-cs]"); if (!b) return; cm.space = b.dataset.cs; renderCommunity(); });
  $("#cmText").addEventListener("input", () => { $("#cmCount").textContent = `${$("#cmText").value.length} / 1000`; $("#cmErr").hidden = true; });
  $("#cmReplyCancel").onclick = () => { cm.replyTo = null; cmCloseComposer(); renderCommunity(); };
  $("#cmFab").onclick = () => { cm.replyTo = null; renderCommunity(); cmOpenComposer(); };
  $("#cmScrim").onclick = $("#cmCancel").onclick = () => { cm.replyTo = null; cmCloseComposer(); renderCommunity(); };
  document.addEventListener("keydown", e => { if (e.key === "Escape" && $("#cmComposer").classList.contains("open")) { cm.replyTo = null; cmCloseComposer(); renderCommunity(); } });
  $("#cmNickGen").onclick = () => { $("#cmNick").value = cmNickFor($("#cmArea").value); };
  $("#cmForm").addEventListener("submit", async e => {
    e.preventDefault(); if (!cm.store) { toast("The community isn't available in this view"); return; }
    const text = $("#cmText").value.trim(), problem = cmCheck(text);
    if (problem) { $("#cmErr").textContent = problem; $("#cmErr").hidden = false; return; }
    const me = cmMe(), parent = cm.replyTo && cm.feed.posts.find(p => p.id === cm.replyTo);
    $("#cmPost").disabled = true;
    try { await cm.store.post({ space: parent ? parent.space : cmTarget(), text, replyTo: parent ? parent.id : null, nick: me.nick, area: me.area }); $("#cmText").value = ""; $("#cmCount").textContent = "0 / 1000"; cm.replyTo = null; cmCloseComposer(); toast(parent ? "Comment posted" : "Posted"); renderCommunity(); }
    catch (e2) { $("#cmErr").textContent = "That didn't post. Check your connection and try again."; $("#cmErr").hidden = false; }
    finally { $("#cmPost").disabled = false; }
  });
  $("#cmMain").addEventListener("click", async e => {
    const t = e.target.closest("button"); if (!t || !cm.store) return;
    const d = t.dataset;
    if (d.prof) { cm.sheet = d.prof; cmRenderSheet(); return; }
    if (d.open) { const [k, pid] = d.open.split(":"); cmOpen(k === "team" ? { kind: "team" } : { kind: k, pid }); return; }
    if (d.msg) { cm.sheet = null; cmRenderSheet(); cmOpen({ kind: "dm", pid: d.msg }); return; }
    if (d.block) { try { await cm.store.dmBlock(d.block); toast("Blocked. They can't message you."); } catch (e2) { toast("That didn't work. Try again."); } return; }
    if (d.unblock) { try { await cm.store.dmUnblock(d.unblock); toast("Unblocked"); } catch (e2) { toast("That didn't work. Try again."); } return; }
    if (d.dmopen) { try { await cm.store.setDmOpen(d.dmopen === "on"); toast(d.dmopen === "on" ? "Carers can message you" : "New messages from carers are off"); } catch (e2) { toast("That didn't save. Try again."); } return; }
    if (d.dmreport) { cm.dmReporting = d.dmreport; renderMessages(); return; }
    if ("dmrepcancel" in d) { cm.dmReporting = null; renderMessages(); return; }
    if (d.dmrep) { try { await cm.store.dmReport(d.id, d.dmrep); toast("Thanks. A moderator will look at it. You can also block them."); } catch (e2) { toast("That didn't send. Try again."); } cm.dmReporting = null; renderMessages(); return; }
    if (d.restrict) { try { await cm.store.dmRestrict(d.restrict); toast("They can no longer send private messages."); } catch (e2) { toast("Only moderators can do that."); } return; }
    if (d.unann) { try { await cm.store.removeAnnouncement(d.unann); toast("Announcement removed"); } catch (e2) { toast("Only the Shiftbuck team can do that."); } return; }
    if (t.dataset.like) {
      const id = t.dataset.like, p = cm.feed.posts.find(x => x.id === id); if (!p || !cm.store || !cm.store.like) return;
      const on = !p.liked, flip = v => { p.liked = v; p.likes = Math.max(0, (p.likes || 0) + (v ? 1 : -1)); renderCommunity(); const b = document.querySelector(`[data-like="${CSS.escape(id)}"]`); if (b) { b.focus(); if (v) { b.classList.remove("pop"); void b.offsetWidth; b.classList.add("pop"); } } };
      flip(on);
      try { await cm.store.like(id, on); document.querySelector(`[data-like="${CSS.escape(id)}"]`)?.focus(); }   // the refresh after saving redraws the button
      catch (e2) { flip(!on); toast("That didn't save. Try again."); }
      return;
    }
    if (t.dataset.reply) { cm.replyTo = t.dataset.reply; renderCommunity(); cmOpenComposer(); return; }
    if (t.dataset.del) { try { await cm.store.remove(t.dataset.del); toast("Post deleted"); } catch (e2) { toast("That didn't delete. Try again."); } return; }
    if (t.dataset.report) { cm.reporting = t.dataset.report; renderCommunity(); return; }
    if ("repcancel" in t.dataset) { cm.reporting = null; renderCommunity(); return; }
    if (t.dataset.rep) { try { await cm.store.report(t.dataset.id, t.dataset.rep); toast("Thanks. A moderator will look at it."); } catch (e2) { toast("That didn't send. Try again."); } cm.reporting = null; renderCommunity(); return; }
    if (t.dataset.hide) { try { cm.feed.hidden.has(t.dataset.hide) ? await cm.store.unhide(t.dataset.hide) : await cm.store.hide(t.dataset.hide); } catch (e2) { toast("Only moderators can do that."); } return; }
  });
  mountAreaPicker($("#cmArea"));
  $("#cmJoinForm").addEventListener("submit", async e => {
    e.preventDefault();
    const nick = $("#cmNick").value.trim(), areaPick = resolveArea($("#cmArea").value), area = areaPick ? areaPick.label : "", age = $("#cmAge").value;
    const bad = m => { $("#cmJoinErr").textContent = m; $("#cmJoinErr").hidden = false; };
    if (!cmNickOk(nick, state.cfg.name)) return bad("Pick a nickname of 3 to 20 letters, numbers or _ with no spaces and without your real name. Tap Suggest one for ideas.");
    if (!areaPick) return bad("Pick your council from the list. Start typing its name.");
    if (!age) return bad("Choose your age group.");
    if (age === "under18") return bad("The community is for care workers aged 18 and over.");
    if (!S || !S.profile) return bad("Sign in to join the community.");
    try { await S.profile().set({ ...(state.profile || {}), nickname: nick, area, areaCode: areaPick.code, ageGroup: age, createdAt: (state.profile && state.profile.createdAt) || new Date().toISOString() }); toast(`Welcome, ${nick}`); }
    catch (e2) { bad("That didn't save. Try again."); }
  });

  // ---------- holiday (logic in ./core/holiday.js) ----------
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const WEEK = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]];
  $("#hlStart").innerHTML = MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("");
  $("#hlStartDay").innerHTML = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
  $("#hlPattern").innerHTML = WEEK.map(([d, i]) => `<label>${d}<input type="number" min="0" max="24" step="0.25" inputmode="decimal" data-dow="${i}" aria-label="Hours on ${d}" placeholder="0"></label>`).join("");
  // what the chosen start means, e.g. "6 April 2026 to 5 April 2027", and which quick choice it matches
  function hlStartUI() {
    const d = Number($("#hlStartDay").value) || 1, m = Number($("#hlStart").value) || 1;
    const y = leaveYear(new Date(), m, d), o = { day: "numeric", month: "long", year: "numeric" };
    $("#hlStartShow").textContent = `This leave year: ${fmt(y.start, o)} to ${fmt(y.end, o)}${d > 28 && y.start.getDate() !== d ? ` (${MONTHS[m - 1]} has no ${d}th, so it starts on the last day)` : ""}.`;
    const j = $("#hlStartedJob").value, jb = $("#hlQuickJoined");
    jb.hidden = !j;
    if (j) { const jd = parse(j); jb.dataset.d = jd.getDate(); jb.dataset.m = jd.getMonth() + 1; jb.textContent = `The day I started (${fmt(jd, { day: "numeric", month: "long" })})`; }
    $("#hlQuick").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(!b.hidden && Number(b.dataset.d) === d && Number(b.dataset.m) === m)));
  }
  ["#hlStartDay", "#hlStart", "#hlStartedJob"].forEach(id => $(id).addEventListener("change", hlStartUI));
  $("#hlQuick").addEventListener("click", e => { const b = e.target.closest("button[data-d]"); if (!b) return; $("#hlStartDay").value = b.dataset.d; $("#hlStart").value = b.dataset.m; hlStartUI(); });
  const flash = el => { el.classList.remove("hlflash"); void el.offsetWidth; el.classList.add("hlflash"); };
  function hlGoBook() {
    const c = $("#hlBookCard"); c.scrollIntoView({ behavior: "smooth", block: "start" }); flash(c);
    setTimeout(() => { const i = $("#hlFrom"); (i.hidden && i.nextElementSibling ? i.nextElementSibling : i).focus({ preventScroll: true }); }, 450);
  }
  $("#hlBookBtn").addEventListener("click", hlGoBook);
  $("#hlYearChange").addEventListener("click", () => {
    const f = $("#hlYearField"); f.scrollIntoView({ behavior: "smooth", block: "center" }); flash(f);
    setTimeout(() => $("#hlStartDay").focus({ preventScroll: true }), 400);
  });
  $("#hlRateEdit").addEventListener("click", () => openSettings("work", "#uRate"));
  // a holiday day = the user's setting, or their usual paid hours per shift over the last 12 weeks, or 8
  function holDayHours() {
    const h = state.cfg.holiday || {};
    if (Number(h.hoursPerDay) > 0) return Number(h.hoursPerDay);
    if (h.mode === "weekly" && Number(h.weeklyHours) > 0 && Number(h.daysPerWeek) > 0) return Math.round(h.weeklyHours / h.daysPerWeek * 4) / 4;
    const pw = Array.isArray(h.pattern) ? h.pattern.filter(n => n > 0) : [];
    if (pw.length) return Math.round(pw.reduce((a, b) => a + b, 0) / pw.length * 4) / 4;
    const from = ymd(addDays(new Date(), -84)); let n = 0, t = 0;
    state.shifts.forEach((s, k) => { if (k >= from && k <= todayStr) { const c = calc(s); if (c.net > 0) { n++; t += c.net; } } });
    return n ? Math.round(t / n * 4) / 4 : 8;
  }
  const holCfg = () => { const h = state.cfg.holiday || {}; return { mode: "irregular", startMonth: 1, startDay: 1, weeks: 5.6, sleepIns: "no", carriedHours: 0, nation: "ew", bankHols: "separate", ...h, startedJob: h.startedJob || h.joined || null, joined: h.joined || h.startedJob || null, hoursPerDay: holDayHours() }; };
  const asDays = (h, per) => { const d = h / per; return `${(Math.round(d * 10) / 10).toLocaleString("en-GB")} day${Math.abs(d - 1) < 0.05 ? "" : "s"}`; };
  const hrsTxt = n => `${n < 0 ? "−" : ""}${hrs(Math.abs(n))} hr${Math.abs(Math.abs(n) - 1) < 0.05 ? "" : "s"}`;
  const signed = n => `${n > 0 ? "+" : n < 0 ? "−" : ""}${hrs(Math.abs(n))}`;
  const dShort = k => fmt(parse(k), { day: "numeric", month: "short" });
  const ACCRUING = m => m === "irregular" || m === "partyear" || m === "rolledup";
  const holSummary = () => holidaySummary({ shifts: state.shifts, holidays: state.holidays || new Map(), cfg: state.cfg, hol: holCfg(), todayStr, periodFor: periodForMain });
  state.hlFilter = "upcoming"; state.hlLedgerAll = false;

  function renderHoliday() {
    if (!$("#pane-holiday")) return;
    const hol = holCfg(), per = hol.hoursPerDay;
    const sm = holSummary();
    state.hlSm = sm;
    const y = sm.year, yr = `${fmt(y.start, { day: "numeric", month: "short", year: "numeric" })} – ${fmt(y.end, { day: "numeric", month: "short", year: "numeric" })}`;
    const sy = y.start.getFullYear(), ey = y.end.getFullYear();
    $("#hlBadge").textContent = sy === ey ? String(sy) : `${sy}/${String(ey).slice(2)}`;
    $("#hlYear").textContent = `Leave year ${yr}${hol.employer ? " · " + hol.employer : ""}`;
    const annual = isAnnual(sm.mode), built = sm.carried + sm.earned + sm.adjustments, ent = sm.carried + sm.yearTotal + sm.adjustments;
    const est = payEstimate(Math.max(0, sm.left), sm.pay, state.cfg.hourlyRate);
    // the tiles: the five questions, in hours first and days second
    $("#hlLeft").textContent = hrsTxt(sm.left);
    $("#hlLeftDays").textContent = sm.left < 0 ? "more than you've built up so far" : `about ${asDays(sm.left, per)}${sm.pending ? ` · ${hrsTxt(sm.leftIfPending)} if your requests are approved` : ""}`;
    $("#hlEarned").textContent = hrsTxt(built);
    $("#hlEarnedSub").textContent = annual ? (sm.entitlement.monthly && built < ent ? `of ${hrsTxt(ent)}, building up monthly` : `all of this year's ${hrsTxt(ent)}`) : `from ${hrs(sm.irregular.hoursWorked)} hours worked${sm.carried ? `, incl. ${hrs(sm.carried)} carried over` : ""}`;
    $("#hlTaken").textContent = hrsTxt(sm.taken + sm.bankTaken);
    $("#hlTakenSub").textContent = sm.taken + sm.bankTaken ? `about ${asDays(sm.taken + sm.bankTaken, per)}${sm.bankTaken ? ", incl. bank holidays" : ""}` : "none yet this year";
    $("#hlEntLbl").textContent = annual ? "This year's holiday" : "Expected this year";
    $("#hlEnt").textContent = hrsTxt(ent);
    $("#hlBooked").textContent = hrsTxt(sm.booked + sm.bankBooked);
    $("#hlPending").textContent = hrsTxt(sm.pending);
    if (sm.mode === "rolledup") { $("#hlValue").textContent = "Paid"; $("#hlValueSub").textContent = "on every payslip (rolled-up)"; }
    else if (sm.pay.weeks) { $("#hlValue").textContent = gbp(est.likely).replace(/\.00$/, ""); $("#hlValueSub").textContent = est.extras && est.low < est.likely - 0.5 ? `at least ${gbp(est.low).replace(/\.00$/, "")} · estimate` : `at ${gbp(est.perHour)} an hour · estimate`; }
    else { $("#hlValue").textContent = "–"; $("#hlValueSub").textContent = "log a few weeks of shifts first"; }
    // the bar: the whole year's holiday, split into taken, booked, left and still to build up
    const base = Math.max(ent, built, sm.taken + sm.booked, 1);
    const w = [sm.taken + sm.bankTaken, sm.booked + sm.bankBooked, Math.max(0, sm.left), Math.max(0, ent - built)];
    const tot = Math.max(base, w.reduce((a, b) => a + b, 0));
    [["#hlBarTaken", 0], ["#hlBarBooked", 1], ["#hlBarLeft", 2]].forEach(([id, i]) => { $(id).style.width = `${w[i] / tot * 100}%`; });
    const usedPct = Math.round((w[0] + w[1]) / Math.max(ent, 1) * 1000) / 10;
    $("#hlUsedPct").textContent = `${usedPct.toLocaleString("en-GB")}% used`;
    $("#hlBar").setAttribute("aria-label", `Taken ${hrs(w[0])} hours, booked ${hrs(w[1])}, left ${hrs(w[2])}, still to build up ${hrs(w[3])}`);
    renderHolNotice(sm, hol);
    renderHolMath(sm, hol, per);
    renderHolPay(sm, hol, per, est);
    renderHolList();
    renderHolLedger(sm);
    const bh = bankHolidaysIn(y, hol.nation);
    $("#hlBank").textContent = `There are ${bh.length} bank holidays in your leave year.`;
    $("#hlRate").textContent = `${gbp(state.cfg.hourlyRate)} an hour`;
    if (!state.hlFilled && $("#hlDirty").hidden) fillHolidaySettings(); // never over holiday changes that aren't saved yet
    hlSetSummary();
    $("#hlPerDay").placeholder = `${hrs(per)} (your usual shift)`;
  }

  // reminders, inside the app: nothing is sent anywhere
  function renderHolNotice(sm, hol) {
    const N = [], soon = ymd(addDays(parse(todayStr), 14));
    if (!state.cfg.holiday) N.push(["info", "Set up your holiday so the numbers match your contract.", "Set up", "settings"]);
    for (const h of holList()) {
      if (kindOf(h) !== "leave" || !h.from || h.from < todayStr || h.from > soon) continue;
      const days = Math.round((parse(h.from) - parse(todayStr)) / 864e5), when = days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
      if (statusOf(h) === "pending") N.push(["warn", `Your holiday on ${dShort(h.from)} starts ${when} and isn't approved yet. Check with your manager.`, "Mark approved", "approve:" + h.id]);
      else if (statusOf(h) === "approved") N.push(["ok", `Your holiday starts ${when}, ${dShort(h.from)}. Enjoy it.`]);
    }
    if (sm.left < 0) N.push(["warn", `You've booked ${hrsTxt(-sm.left)} more than you've built up so far.`]);
    const box = $("#hlNotice");
    box.innerHTML = N.map(([k, t, b, a]) => `<div class="banner ${k}"><span>${esc(t)}</span>${b ? `<button type="button" data-hlnote="${esc(a)}">${esc(b)}</button>` : ""}</div>`).join("");
    box.hidden = !N.length;
  }
  $("#hlNotice").addEventListener("click", async e => {
    const b = e.target.closest("[data-hlnote]"); if (!b) return;
    const a = b.dataset.hlnote;
    if (a === "settings") openSettings("holiday");
    else if (a.startsWith("approve:")) hlSetStatus(a.slice(8), "approved");
  });

  function renderHolMath(sm, hol, per) {
    const L = [];
    if (isAnnual(sm.mode)) {
      const e = sm.entitlement, wk = normalWeek(hol);
      if (sm.mode === "regular") { const dpw = Number(hol.daysPerWeek) || 5; L.push(`<p><b>5.6 weeks × ${hrs(dpw)} days a week = ${hrs(Math.min(5.6 * dpw, 28))} days</b>${5.6 * dpw > 28 ? " (the legal limit is 28)" : ""}, × ${hrs(per)} hours a day.</p>`); }
      else if (sm.mode === "weekly") L.push(`<p><b>5.6 weeks × ${hrs(wk.hours)} hours a week = ${hrsTxt(sm.statutory)}</b>${wk.days > 5 ? " (capped at 28 days because you work more than 5 days a week)" : ""}.</p>`);
      else L.push(`<p>Your contract gives <b>${hrsTxt(e.hours)}</b> a year.</p>`);
      if (sm.statutory) L.push(`<p>The legal minimum is <b>${hrsTxt(sm.statutory)}</b>${sm.contractual ? ` and your contract adds <b>${hrsTxt(sm.contractual)}</b>` : ""}.${e.belowMinimum ? " Your contract gives less than the law allows, so you get the legal minimum." : ""}</p>`);
      if (e.how === "joined") L.push(`<p>You started on ${fmt(parse(e.joined), { day: "numeric", month: "long" })}, so you get your share of the year: <b>${hrsTxt(e.yearHours)}</b>, building up 1/12 a month.</p>`);
      if (e.how === "leaving") L.push(`<p>You're leaving on ${fmt(parse(e.leaving), { day: "numeric", month: "long" })}, so you get your share up to then: <b>${hrsTxt(e.yearHours)}</b>. Holiday you haven't taken by then should be paid in your last pay.</p>`);
      if (sm.bank) L.push(`<p>Bank holidays come out of your holiday: <b>${hrsTxt(sm.bank)}</b> this year.</p>`);
    } else {
      const ir = sm.irregular, pct = (sm.rate * 100).toFixed(2);
      L.push(`<p>Every hour you work earns <b>${pct}%</b> of an hour of holiday, because ${hrs(hol.weeks)} weeks off ÷ ${hrs(52 - hol.weeks)} weeks worked = ${pct}%.${sm.mode === "partyear" ? " Part-year workers use the same method, so weeks you don't work don't count against you." : ""}</p>`);
      L.push(`<p><b>${hrs(ir.hoursWorked)} hours worked × ${pct}% = ${hrs(ir.hoursWorked * sm.rate)} hours</b>. Each pay period is rounded to the nearest hour, so you've built up <b>${hrsTxt(ir.earned)}</b>.</p>`);
      if (sm.statutoryShare < 1) L.push(`<p>${hrs(5.6)} of your ${hrs(hol.weeks)} weeks are the legal minimum; the rest comes from your contract.</p>`);
      if (isCare()) L.push(`<p class="hint">${hol.sleepIns === "payroll" ? `Sleep-ins count as ${hrs(state.cfg.sleepInRate / state.cfg.hourlyRate)} hours each (£${state.cfg.sleepInRate} ÷ £${state.cfg.hourlyRate}), the way your payslip does it.` : "Sleep-ins aren't counted. If your payslip turns them into hours, change this in your holiday settings."}</p>`);
    }
    const parts = [`${hrs(sm.carried)} carried over`, `+ ${hrs(sm.earned)} built up`];
    if (sm.adjustments) parts.push(`${sm.adjustments > 0 ? "+" : "−"} ${hrs(Math.abs(sm.adjustments))} adjusted`);
    parts.push(`− ${hrs(sm.taken + sm.bankTaken)} taken`, `− ${hrs(sm.booked + sm.bankBooked)} booked`);
    L.push(`<p><b>Left = ${parts.join(" ")} = ${hrsTxt(sm.left)}</b></p>`);
    L.push(`<p class="hint">Every line is in your holiday history below.</p>`);
    $("#hlMath").innerHTML = L.join("");
  }

  function renderHolPay(sm, hol, per, est) {
    const P = [];
    if (sm.mode === "rolledup") {
      const cur = summarise(periodFor(new Date(), 0)).t.gross;
      P.push(`<p>Your employer adds <b>12.07%</b> to every payslip instead of paying you when you're off.</p>`);
      P.push(`<div class="hlrows"><div><span>This pay period: ${gbp(cur)} × 12.07%</span><b>${gbp(rolledUp(cur))}</b></div><div><span>This leave year so far</span><b>${gbp(sm.rolled.yearPay)}</b></div></div>`);
      P.push(`<p class="hint">Look for a separate "holiday pay" line on your payslip. If there isn't one, holiday pay probably isn't being rolled up. Save some of it so you can afford your time off.</p>`);
    } else if (sm.pay.weeks) {
      const day = payEstimate(per, sm.pay, state.cfg.hourlyRate);
      P.push(`<p>Holiday pay is your <b>average pay</b> over the last ${sm.pay.weeks} week${sm.pay.weeks === 1 ? "" : "s"} you were paid${sm.pay.weeks < 52 ? " (up to 52 count)" : ""}, not just your basic rate:</p>`);
      P.push(`<div class="hlrows"><div><span>Average week's pay</span><b>${gbp(sm.pay.weekly)}</b></div><div><span>Per holiday hour</span><b>${gbp(est.perHour)}</b></div><div><span>One holiday day (${hrs(per)} hrs)</span><b>${gbp(day.likely)}</b></div><div><span>Your ${hrsTxt(Math.max(0, sm.left))} left</span><b>${gbp(est.likely)}</b></div></div>`);
      if (est.extras) P.push(`<p class="hint">Your average (${gbp(est.perHour)}) is above your basic ${gbp(est.basic)} because regular extras like ${isCare() ? "sleep-ins and " : ""}overtime count for 4 of your 5.6 weeks. Your employer may pay the other 1.6 weeks at basic pay, so expect between <b>${gbp(est.low)}</b> and <b>${gbp(est.likely)}</b> for what's left.</p>`);
      P.push(`<p class="hint">This is an estimate from the shifts you've logged. Your payslip is what you'll actually get, before tax and NI.</p>`);
    } else P.push(`<p class="hint">Log a few weeks of shifts and Shiftbuck will work out what a day's holiday pays you.</p>`);
    $("#hlPay").innerHTML = P.join("");
  }

  // ---- bookings ----
  const holList = () => [...(state.holidays || new Map()).entries()].map(([id, h]) => ({ id, ...h })).filter(h => h.from);
  const ST = { pending: "Waiting", approved: "Approved", taken: "Taken", rejected: "Turned down", cancelled: "Cancelled" };
  function renderHolList() {
    const f = state.hlFilter;
    $(".hlfilter").querySelectorAll("[data-hlf]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.hlf === f)));
    const L = holList().filter(h => {
      const end = h.to || h.from;
      if (f === "upcoming") return kindOf(h) === "leave" && end >= todayStr && !["rejected", "cancelled"].includes(statusOf(h));
      if (f === "past") return kindOf(h) === "leave" && end < todayStr && statusOf(h) === "approved";
      return true;
    }).sort((a, b) => f === "upcoming" ? a.from.localeCompare(b.from) : b.from.localeCompare(a.from));
    $("#hlList").innerHTML = L.length ? L.map(h => {
      const end = h.to || h.from, past = end < todayStr, st0 = statusOf(h), adj = kindOf(h) === "adjust";
      const st = adj ? null : st0 === "approved" && past ? "taken" : st0;
      const n = Number(h.hours) || 0;
      const title = adj ? `Change from employer · ${fmt(parse(h.from), { day: "numeric", month: "short", year: "numeric" })}` : `${fmt(parse(h.from), { weekday: "short", day: "numeric", month: "short", year: "numeric" })}${h.from === end ? "" : ` – ${fmt(parse(end), { weekday: "short", day: "numeric", month: "short" })}`}`;
      const acts = [];
      if (!adj && st0 === "pending") acts.push(`<button type="button" class="btn secondary" data-hlst="approved" data-id="${esc(h.id)}">Approved</button><button type="button" class="btn secondary" data-hlst="rejected" data-id="${esc(h.id)}">Turned down</button>`);
      if (!adj && (st0 === "pending" || st0 === "approved") && !past) acts.push(`<button type="button" class="btn secondary" data-hlst="cancelled" data-id="${esc(h.id)}">Cancel</button>`);
      if (!adj && (st0 === "rejected" || st0 === "cancelled")) acts.push(`<button type="button" class="btn secondary" data-hlst="pending" data-id="${esc(h.id)}">Ask again</button>`);
      if (!adj) acts.push(`<button type="button" class="btn secondary" data-hledit="${esc(h.id)}">Edit</button>`);
      acts.push(`<button type="button" class="btn secondary" data-hldel="${esc(h.id)}" aria-label="Delete">Delete</button>`);
      return `<div class="hlitem${past || st0 === "rejected" || st0 === "cancelled" ? " past" : ""}"><div><b>${title}</b><small>${st ? `<span class="st ${st}">${ST[st]}</span>` : ""}${adj ? `${signed(n)} hrs` : hrsTxt(n)}${h.note ? " · " + esc(h.note) : ""}${adj ? "" : hlPayLine(n)}</small></div><span class="acts">${acts.join("")}</span></div>`;
    }).join("") : `<p class="hint">${f === "upcoming" ? "No holiday coming up." : f === "past" ? "No holiday taken yet this year." : "Nothing recorded yet."}</p>`;
  }
  $(".hlfilter").addEventListener("click", e => { const b = e.target.closest("[data-hlf]"); if (!b) return; state.hlFilter = b.dataset.hlf; renderHolList(); });
  // what a holiday of h hours pays
  function hlPayLine(h) {
    const sm = state.hlSm; if (!sm || !h) return "";
    if (sm.mode === "rolledup") return `<span class="pay">Already paid on your payslips (rolled-up)</span>`;
    if (!sm.pay.weeks) return "";
    const e = payEstimate(h, sm.pay, state.cfg.hourlyRate);
    return `<span class="pay">about ${gbp(e.likely)} holiday pay${e.extras && e.low < e.likely - 0.5 ? ` (at least ${gbp(e.low)})` : ""}</span>`;
  }

  // ---- the history ----
  function renderHolLedger(sm) {
    const rows = sm.ledger.slice().reverse(), all = state.hlLedgerAll, show = all ? rows : rows.slice(0, 8);
    $("#hlLedger").innerHTML = rows.length ? `<div class="lr lh"><span>Date</span><span>What</span><span style="text-align:right">Hours</span><span style="text-align:right">Balance</span></div>` + show.map(r => {
      const cls = r.change > 0 ? "plus" : r.change < 0 ? "minus" : "zero";
      return `<div class="lr${r.future ? " future" : ""}"><span class="d">${dShort(r.date)}</span><span class="w">${esc(r.type)}<small>${esc(r.reason.replace(/(\d{4})-(\d{2})-(\d{2})/g, k => dShort(k)).replace(/ x /g, " × "))}</small></span><span class="c ${cls}">${r.change ? signed(r.change) : "–"}</span><span class="b">${hrs(r.balance)}</span></div>`;
    }).join("") : `<p class="hint">Nothing yet. Log shifts or set up your holiday and it fills in.</p>`;
    $("#hlLedgerMore").hidden = rows.length <= 8;
    $("#hlLedgerMore").textContent = all ? "Show fewer" : `Show all ${rows.length}`;
  }
  $("#hlLedgerMore").addEventListener("click", () => { state.hlLedgerAll = !state.hlLedgerAll; renderHolLedger(state.hlSm); });

  // ---- settings ----
  const MODE_HINT = { zero: "irregular", bank: "irregular", agency: "irregular", seasonal: "partyear" };
  // the Holiday page's link to these settings, in Settings → Holiday, says what's set now
  function hlSetSummary() {
    const el = $("#hlSetSum"); if (!el) return;
    if (!state.cfg.holiday) { el.textContent = "Not set up yet. Tell Shiftbuck how you build up holiday so the numbers match your contract."; return; }
    const h = holCfg(), mode = $(`#hlMode [data-mode="${h.mode}"] b`);
    el.textContent = `${mode ? mode.textContent : "Holiday"}. Leave year starts ${h.startDay || 1} ${MONTHS[(h.startMonth || 1) - 1]}.`;
  }
  $("#hlSetGo").addEventListener("click", () => openSettings("holiday"));
  // "You have changes that aren't saved yet" under Save holiday settings
  const hlDirty = on => { $("#hlDirty").hidden = !on; };
  $("#hlSet").addEventListener("input", () => hlDirty(true));
  $("#hlSet").addEventListener("change", e => { if (e.isTrusted) hlDirty(true); });
  $("#hlSet").addEventListener("click", e => { if (e.target.closest("#hlMode [data-mode], #hlQuick button")) hlDirty(true); });
  function fillHolidaySettings() {
    const h = holCfg(); state.hlFilled = true; state.hlMode = h.mode; hlDirty(false);
    $("#hlEmployer").value = h.employer || ""; $("#hlContractType").value = h.contractType || "";
    $("#hlStartedJob").value = h.startedJob || ""; $("#hlLeaving").value = h.leaving || ""; $("#hlNation").value = h.nation;
    $("#hlStart").value = String(h.startMonth); $("#hlStartDay").value = String(h.startDay || 1); hlStartUI();
    $("#hlPerDay").value = (state.cfg.holiday || {}).hoursPerDay || "";
    $("#hlDpw").value = h.daysPerWeek || ""; $("#hlDpwW").value = h.daysPerWeek || ""; $("#hlContract").value = h.contractDays || "";
    $("#hlWeekly").value = h.weeklyHours || "";
    $("#hlAmount").value = h.annualHours || h.annualDays || ""; $("#hlAmountUnit").value = h.annualHours ? "hours" : h.annualDays ? "days" : "hours";
    $("#hlAccrue").value = h.accrue || "upfront"; $("#hlBankHols").value = h.bankHols || "separate";
    $("#hlWeeks").value = h.weeks; $("#hlSleep").value = h.sleepIns; $("#hlCarry").value = h.carriedHours || "";
    const pat = Array.isArray(h.pattern) ? h.pattern : [];
    $("#hlPattern").querySelectorAll("input").forEach(i => { const v = Number(pat[i.dataset.dow]) || 0; i.value = v ? v : ""; });
    holModeUI();
    ["#hlStartedJob", "#hlLeaving"].forEach(id => $(id).dispatchEvent(new Event("change")));
  }
  function holModeUI() {
    const m = state.hlMode || "irregular";
    $("#hlMode").querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-checked", String(b.dataset.mode === m)));
    const on = { regular: m === "regular", weekly: m === "weekly", fixed: m === "fixed", weeks: m === "weekly" || ACCRUING(m), accrual: ACCRUING(m) && isCare(), annual: isAnnual(m) };
    document.querySelectorAll("#hlSet [data-for]").forEach(f => { f.hidden = !on[f.dataset.for]; });
    const ct = $("#hlContractType").value, sug = MODE_HINT[ct];
    $("#hlModeHint").textContent = sug && sug !== m ? `People on ${$("#hlContractType").selectedOptions[0].textContent.toLowerCase()} contracts usually build up holiday the "${sug === "partyear" ? "part of the year" : "my hours change"}" way.` : "";
  }
  $("#hlMode").addEventListener("click", e => { const b = e.target.closest("[data-mode]"); if (!b) return; state.hlMode = b.dataset.mode; holModeUI(); });
  $("#hlContractType").addEventListener("change", holModeUI);
  // what changed, in words, for the history (nothing changes the balance without a line saying so)
  const SET_LABELS = { mode: "how holiday builds up", startMonth: "leave year", startDay: "leave year", hoursPerDay: "hours in a holiday day", daysPerWeek: "days a week", weeklyHours: "hours a week",
    contractDays: "contract days", annualHours: "holiday a year", annualDays: "holiday a year", accrue: "when holiday is available", weeks: "weeks of holiday", sleepIns: "sleep-ins", carriedHours: "hours carried over",
    startedJob: "start date", leaving: "leaving date", bankHols: "bank holidays", pattern: "normal week", nation: "where you work" };
  $("#hlSet").addEventListener("submit", async e => {
    e.preventDefault();
    const num = (id, lo, hi) => { const v = $(id).value.trim(); if (v === "") return null; const n = Number(v); return n >= lo && n <= hi ? n : NaN; };
    const m = state.hlMode || "irregular", amt = num("#hlAmount", 0, 3000), unit = $("#hlAmountUnit").value;
    const pattern = [0, 0, 0, 0, 0, 0, 0]; let patBad = false;
    $("#hlPattern").querySelectorAll("input").forEach(i => { const v = i.value.trim(); if (v === "") return; const n = Number(v); if (!(n >= 0 && n <= 24)) patBad = true; else pattern[i.dataset.dow] = n; });
    const dpw = m === "weekly" ? num("#hlDpwW", 0.5, 7) : num("#hlDpw", 0.5, 7);
    const prev = state.cfg.holiday || {};
    const next = { ...prev, mode: m, employer: $("#hlEmployer").value.trim().slice(0, 60) || null, contractType: $("#hlContractType").value || null,
      startMonth: Number($("#hlStart").value) || 1, startDay: Number($("#hlStartDay").value) || 1, startedJob: $("#hlStartedJob").value || null, joined: null,
      leaving: $("#hlLeaving").value || null, hoursPerDay: num("#hlPerDay", 1, 24), daysPerWeek: dpw, contractDays: num("#hlContract", 0, 60),
      weeklyHours: num("#hlWeekly", 1, 80), annualHours: unit === "hours" ? amt : null, annualDays: unit === "days" ? amt : null, accrue: $("#hlAccrue").value,
      weeks: num("#hlWeeks", 5.6, 12) ?? 5.6, sleepIns: $("#hlSleep").value, carriedHours: num("#hlCarry", 0, 500) ?? 0, nation: $("#hlNation").value,
      bankHols: $("#hlBankHols").value, pattern: pattern.some(n => n > 0) ? pattern : null };
    if (patBad) { toast("Hours in your normal week must be 0 to 24"); return; }
    const bad = Object.entries(next).find(([, v]) => Number.isNaN(v));
    if (bad) { toast(bad[0] === "weeks" ? "Weeks of holiday must be 5.6 or more" : "Check the numbers in your holiday settings"); return; }
    if (m === "weekly" && !next.weeklyHours) { toast("Add the hours you work each week"); return; }
    if (m === "fixed" && !amt) { toast("Add how much holiday your contract gives"); return; }
    if (next.leaving && next.startedJob && next.leaving < next.startedJob) { toast("Your leaving date is before your start date"); return; }
    const changed = [...new Set(Object.keys(SET_LABELS).filter(k => JSON.stringify(prev[k] ?? null) !== JSON.stringify(next[k] ?? null) && !(k === "startedJob" && prev.joined === next.startedJob)).map(k => SET_LABELS[k]))];
    if (state.cfg.holiday && changed.length) next.changes = [...(prev.changes || []), { at: new Date().toISOString(), text: `You changed ${changed.join(", ")}` }].slice(-40);
    else if (!state.cfg.holiday) next.changes = [{ at: new Date().toISOString(), text: "Holiday set up" }];
    try { await S.main().set({ ...state.cfg, holiday: next }); toast("Holiday settings saved"); hlDirty(false); state.hlFilled = false; render(); } catch (e2) { toast("Holiday settings didn't save"); }
  });

  // ---- booking: the hours come from your rota, before you save ----
  let hlEditing = null, hlTouched = false;
  function hlRota() {
    const f = $("#hlFrom").value, t = $("#hlTo").value || f;
    if (!f || t < f) return null;
    return rotaHours(state.shifts, f, t, state.cfg, holCfg());
  }
  function hlShiftLabel(d) {
    const s = d.shift, net = calc(s).net, sl = s.sleepIn && holCfg().sleepIns === "payroll";
    if (!s.dayHours) return "sleep-in";
    return `${hrs(s.dayHours)}-hr shift${Number(s.breakHrs) || sl ? `, ${hrs(net)} paid` : ""}${sl ? " + sleep-in" : ""}`;
  }
  function hlAutoHours() {
    const r = hlRota(), box = $("#hlShifts");
    if (!r) { box.hidden = true; return; }
    if (r.source === "estimate") {
      box.hidden = true;
      $("#hlHoursHint").textContent = `no shifts logged then · about ${r.estimateDays} working days × ${hrs(r.perDay)} hrs · change it to match your rota`;
    } else {
      const rows = r.days.map(d => `<div class="row"><span>${fmt(parse(d.date), { weekday: "short", day: "numeric", month: "short" })} · ${d.source === "shift" ? hlShiftLabel(d) : "your normal week"}</span><span>${hrs(d.hours)} hrs</span></div>`);
      box.innerHTML = `<div class="hint">${r.days.length ? `Shifts this covers:` : "You're not down to work on these days."}</div>${rows.join("")}${r.days.length ? `<div class="row tot"><span>Total · days you're not down to work don't count</span><span>${hrs(r.total)} hrs</span></div>` : ""}${r.days.some(d => d.source === "shift" && d.date >= todayStr) ? `<div class="hint">These shifts are still in your log and count as worked. Delete them from your log if you won't work them.</div>` : ""}`;
      box.hidden = false;
      $("#hlHoursHint").textContent = "from your rota · you can change it";
    }
    if (!hlTouched) $("#hlHours").value = r.total;
  }
  ["#hlFrom", "#hlTo"].forEach(id => $(id).addEventListener("change", () => { if (id === "#hlFrom" && $("#hlFrom").value && (!$("#hlTo").value || $("#hlTo").value < $("#hlFrom").value)) { $("#hlTo").value = $("#hlFrom").value; $("#hlTo").dispatchEvent(new Event("change")); } hlAutoHours(); hlPreview(); }));
  $("#hlHours").addEventListener("input", () => { hlTouched = true; hlPreview(); });
  $("#hlStatus").addEventListener("change", hlPreview);
  // the box under the form: hours, what it pays, and what's left after it
  function hlPreview() {
    const box = $("#hlPreview"), sm = state.hlSm, f = $("#hlFrom").value, raw = $("#hlHours").value;
    const h = Number(raw);
    if (!sm || !f || raw === "" || !(h > 0)) { box.hidden = true; return; }
    const old = hlEditing && state.holidays.get(hlEditing) && statusOf(state.holidays.get(hlEditing)) === "approved" ? Number(state.holidays.get(hlEditing).hours) || 0 : 0;
    const pend = $("#hlStatus").value === "pending", after = sm.left + old - h, per = holCfg().hoursPerDay;
    const R = [`<div class="pv"><span>Holiday hours this uses</span><b>${hrsTxt(h)} (${asDays(h, per)})</b></div>`];
    if (sm.mode === "rolledup") R.push(`<div class="pv"><span>Holiday pay</span><b>already paid on your payslips</b></div>`);
    else if (sm.pay.weeks) {
      const e = payEstimate(h, sm.pay, state.cfg.hourlyRate);
      R.push(`<div class="pv"><span>Estimated holiday pay</span><b>${e.extras && e.low < e.likely - 0.5 ? `${gbp(e.low)} – ${gbp(e.likely)}` : gbp(e.likely)}</b></div><div class="hint">${hrs(h)} hrs × ${gbp(e.perHour)}, your average pay per hour over the last ${sm.pay.weeks} paid week${sm.pay.weeks === 1 ? "" : "s"}${e.extras ? `; the lower figure if 1.6 weeks are paid at basic ${gbp(e.basic)}` : ""}. Before tax. Your payslip is the real figure.</div>`);
    }
    R.push(`<div class="pv"><span>Holiday left ${pend ? "if it's approved" : "after this"}</span><b>${hrsTxt(after)}</b></div>`);
    if (pend) R.push(`<div class="hint">Waiting for approval doesn't change your balance until you mark it approved.</div>`);
    if (after < 0) R.push(`<div class="hint warn">That's ${hrsTxt(-after)} more than you've built up so far. You keep building holiday as you work, so check with your manager.</div>`);
    box.innerHTML = R.join(""); box.hidden = false;
  }
  function hlReset() {
    hlEditing = null; hlTouched = false; $("#hlForm").reset(); $("#hlStatus").value = "pending";
    ["#hlFrom", "#hlTo"].forEach(id => $(id).dispatchEvent(new Event("change")));
    $("#hlSave").textContent = "Save holiday"; $("#hlFormTitle").textContent = "Book holiday"; $("#hlCancel").hidden = true; $("#hlErr").hidden = true;
    $("#hlHoursHint").textContent = "worked out from your rota"; $("#hlPreview").hidden = true; $("#hlShifts").hidden = true;
  }
  $("#hlCancel").onclick = hlReset;
  $("#hlForm").addEventListener("submit", async e => {
    e.preventDefault();
    const f = $("#hlFrom").value, t = $("#hlTo").value || f, h = Number($("#hlHours").value), note = $("#hlNote").value.trim().slice(0, 60);
    const err = m => { $("#hlErr").textContent = m; $("#hlErr").hidden = false; };
    if (!f) return err("Pick the first day of your holiday.");
    if (t < f) return err("The last day can't be before the first day.");
    if (!(h >= 0) || $("#hlHours").value === "") return err("Add how many holiday hours this uses.");
    if (Math.round((parse(t) - parse(f)) / 864e5) > 366) return err("Book a year or less at a time.");
    const overlap = holList().find(x => x.id !== hlEditing && kindOf(x) === "leave" && ["pending", "approved"].includes(statusOf(x)) && x.from <= t && (x.to || x.from) >= f);
    if (overlap) return err(`You already have holiday from ${dShort(overlap.from)} to ${dShort(overlap.to || overlap.from)}. Edit that one instead.`);
    const r = hlRota(), id = hlEditing || f + "-" + Math.random().toString(36).slice(2, 6);
    const prev = hlEditing ? state.holidays.get(hlEditing) || {} : {};
    const doc = { ...prev, kind: "leave", from: f, to: t, hours: Math.round(h * 4) / 4, note, status: $("#hlStatus").value,
      shifts: r && r.days.length ? r.days.map(d => ({ date: d.date, hours: d.hours })) : null, createdAt: prev.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    try { await S.holidays().doc(id).set(doc); toast(hlEditing ? "Holiday updated" : doc.status === "approved" ? "Holiday saved" : "Saved. Mark it approved when your manager says yes."); hlReset(); }
    catch (e2) { err("That didn't save. Try again."); }
  });
  async function hlSetStatus(id, status) {
    const h = state.holidays.get(id); if (!h) return;
    try { await S.holidays().doc(id).set({ ...h, status, updatedAt: new Date().toISOString() }); toast({ approved: "Marked approved", rejected: "Marked turned down", cancelled: "Holiday cancelled", pending: "Waiting for approval again" }[status]); }
    catch (e2) { toast("That didn't save. Try again."); }
  }
  $("#hlList").addEventListener("click", async e => {
    const d = e.target.closest("[data-hldel]"), ed = e.target.closest("[data-hledit]"), st = e.target.closest("[data-hlst]");
    if (st) return hlSetStatus(st.dataset.id, st.dataset.hlst);
    if (d) {
      const h = state.holidays.get(d.dataset.hldel);
      if (h && kindOf(h) === "leave" && statusOf(h) === "approved" && !confirmDelete()) return;
      try { await S.holidays().doc(d.dataset.hldel).delete(); toast("Deleted"); } catch (e2) { toast("That didn't delete. Try again."); } return;
    }
    if (ed) {
      const h = state.holidays.get(ed.dataset.hledit); if (!h) return;
      hlEditing = ed.dataset.hledit; hlTouched = true;
      $("#hlFrom").value = h.from; $("#hlTo").value = h.to || h.from; $("#hlHours").value = h.hours; $("#hlNote").value = h.note || ""; $("#hlStatus").value = statusOf(h) === "approved" ? "approved" : "pending";
      ["#hlFrom", "#hlTo"].forEach(id => $(id).dispatchEvent(new Event("change")));
      $("#hlSave").textContent = "Save changes"; $("#hlFormTitle").textContent = "Change holiday"; $("#hlCancel").hidden = false; hlGoBook();
    }
  });
  // deleting taken or booked holiday changes the balance, so it's a two-tap delete (no browser pop-ups)
  let hlDelArmed = 0;
  function confirmDelete() { if (Date.now() - hlDelArmed < 4000) { hlDelArmed = 0; return true; } hlDelArmed = Date.now(); toast("This changes your balance. Tap Delete again to remove it."); return false; }
  // employer adjustments: + or − hours with a reason
  $("#hlAdjForm").addEventListener("submit", async e => {
    e.preventDefault();
    const d = $("#hlAdjDate").value || todayStr, h = Number($("#hlAdjHours").value), note = $("#hlAdjNote").value.trim().slice(0, 80);
    const err = m => { $("#hlAdjErr").textContent = m; $("#hlAdjErr").hidden = false; };
    if ($("#hlAdjHours").value === "" || !h || Math.abs(h) > 500) return err("Add the hours, like 7.5 or −3.");
    if (!note) return err("Add a reason so your history makes sense later.");
    try { await S.holidays().doc("adj-" + d + "-" + Math.random().toString(36).slice(2, 6)).set({ kind: "adjust", from: d, to: d, hours: Math.round(h * 4) / 4, note, status: "approved", createdAt: new Date().toISOString() }); toast("Change added to your history"); $("#hlAdjForm").reset(); $("#hlAdjErr").hidden = true; }
    catch (e2) { err("That didn't save. Try again."); }
  });


  // ---------- boot ----------
  try { state.pane = localStorage.getItem("sb.pane") || "earnings"; const st = localStorage.getItem("sb.start"), v = st === "overview" || st === "stats" ? st : localStorage.getItem("sb.view"); if (v && v !== "log") show(v); } catch (e) { }
  if (!document.body.dataset.view) document.body.dataset.view = state.view || "overview"; // so the bottom menu highlights the first screen too
  // the form is filled once before anything has loaded; the first tap on Log shift fills it again with the person's own rate
  openLog(todayStr, "new"); state.editing = null; fillSettings(); render();
  // Draw the charts again when their width changes: a screen or pane opening (hidden charts have no width), a phone turning, a window resizing
  if ("ResizeObserver" in window) {
    let raf = 0;
    const ro = new ResizeObserver(es => {
      if (!es.some(e => { const w = e.target.clientWidth; return w && Math.abs(w - Number(e.target.dataset.w || 0)) > 4; })) return;
      cancelAnimationFrame(raf); raf = requestAnimationFrame(() => render());
    });
    ["#weekly", "#cum", "#dow", "#wf"].forEach(s => { const el = document.querySelector(s); if (el) ro.observe(el); });
  }

  (async () => {
    if (!window.claude?.use) { setSync("bad", "Storage is unavailable in this browser"); state.loaded = true; render(); return; }
    const [db, user, dl] = await Promise.all([claude.use("db"), claude.use("user"), claude.use("downloads")]);
    state.db = db; state.mcp = null; state.downloads = dl;
    const uid = user ? await user.id() : null;
    if (!db || !uid) { setSync("bad", "Sign in to use Shiftbuck"); state.loaded = true; render(); return; }
    // every viewer's data lives in their own private subtree: data/users/<their id>/...
    const base = "data/users/" + uid;
    S = {
      profile: () => db.doc(base + "/profile"), main: () => db.doc(base + "/main"), money: () => db.doc(base + "/money"), rota: () => db.doc(base + "/repeats"),
      shifts: () => db.doc(base + "/main").collection("shifts"), spend: () => db.doc(base + "/main").collection("spend"), holidays: () => db.doc(base + "/main").collection("holidays")
    };
    setSync("ok", window.SBAuth && SBAuth.mode === "supabase" ? "Synced · private to you" : "Demo · saved in this browser");
    const cmSync = () => { const me = cmMe(); if (cm.store && cm.store.syncProfile && me.nick) cm.store.syncProfile(me).catch(() => { }); };
    S.profile().onSnapshot(snap => { state.profile = snap.exists ? snap.data() : null; cmSync(); renderCommunity(); }, () => { });
    try { cm.isMod = !!(user && user.isOwner && await user.isOwner()); } catch (e) { cm.isMod = false; }
    // the Shiftbuck team = people the owner gives edit access (the full app uses its moderators table instead)
    try { cm.isTeam = !window.SBAuth && !!(user && user.canEdit && await user.canEdit()); } catch (e) { cm.isTeam = false; }
    cm.uid = uid; cm.store = makeCommunityStore({ db, uid, isMod: cm.isMod, isTeam: cm.isTeam, seenDoc: db.doc(base + "/inbox") });
    cm.store.start(f => { cm.feed = { people: new Map(), team: { thread: [], unread: 0 }, announcements: [], inbox: [], dms: { threads: [], blocked: new Set() }, ...f }; if (typeof f.isMod === "boolean") cm.isMod = f.isMod; if (typeof f.isTeam === "boolean") cm.isTeam = f.isTeam; if (state.view === "community") renderCommunity(); else cmBadge(); });
    cmSync();
    S.main().onSnapshot(snap => {
      state.needsSetup = !snap.exists; setupMode(state.needsSetup); state.hlFilled = false;
      state.cfg = { ...DEFAULTS, ...(snap.exists ? snap.data() : {}) }; fillSettings(); if (!state.editing || state.view !== "log") renderUserChips(); render();
      // reloaded straight onto Log shift: swap the default rate and fare for the person's own, unless they've typed
      if (!state.mainLoaded && state.isNew) {
        if ($("#fRate").value === String(DEFAULTS.hourlyRate)) $("#fRate").value = usualRate();
        if (!Number($("#fFare").value)) $("#fFare").value = Number(state.cfg.busFare) || 0;
        fareUsualUI(); preview();
      }
      state.mainLoaded = true; topUp();
    }, () => { });
    S.money().onSnapshot(snap => { state.money = { ...MONEY_DEFAULTS, ...(snap.exists ? snap.data() : {}) }; render(); }, () => { });
    payCol().limit(120).onSnapshot(snap => { state.payslips = new Map(snap.docs.map(d => [d.id, d.data()])); render(); }, () => { });
    S.holidays().limit(500).onSnapshot(snap => { state.holidays = new Map(snap.docs.map(d => [d.id, d.data()])); render(); state.holLoaded = true; topUp(); }, () => { });
    S.rota().onSnapshot(snap => { state.rota = { patterns: [], ...(snap.exists ? snap.data() : {}) }; state.rotaLoaded = true; render(); topUp(); }, () => { });
    S.spend().limit(200).onSnapshot(snap => {
      const typingSpend = /^ps-/.test(document.activeElement?.id || "");
      if (!typingSpend) { state.spend = new Map(snap.docs.map(d => [d.id, d.data()])); render(); }
    }, () => { });
    S.shifts().limit(1000).onSnapshot(snap => {
      // state.raw is each day as saved; state.shifts is what the rest of the app reads: one view per day, with every shift that day added up (see dayView)
      state.raw = new Map(snap.docs.map(d => [d.id, d.data()]).filter(([, v]) => v && v.date)); // skip a row caught mid-delete
      state.shifts = new Map([...state.raw].map(([k, v]) => [k, dayView(v)]));
      state.loaded = true; render(); cleanSeeds(); topUp();
      if (!state._supChk) { state._supChk = true; setTimeout(supportCheck, 2500); }
    }, e => { setSync("bad", e?.code === "revoked" ? "Access to this Shiftbuck changed" : "Live updates stopped. Reload to reconnect"); });
  })();
})();

// ---- appearance (Settings → Appearance, kept on this device) ----
// Theme: "light", "dark" or "system" (match the device, and follow it when it changes). The sun/moon button in the header
// flips between light and dark. Motion: "Reduce animations" sets data-motion="reduce", which styles.css treats like the
// device's own reduce-motion setting; window.SBCalm() (early.js) answers for both.
(() => {
  const root = document.documentElement, dq = matchMedia("(prefers-color-scheme: dark)"), btn = document.getElementById("themeBtn");
  const get = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const put = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { } };
  const pref = () => { const v = get("sb-theme"); return v === "light" || v === "dark" ? v : "system"; };
  const resolved = p => (p === "system" ? (dq.matches ? "dark" : "light") : p);
  function apply(animate) {
    const p = pref(), t = resolved(p);
    if (animate && root.dataset.theme !== t) { root.classList.add("themeswap"); setTimeout(() => root.classList.remove("themeswap"), 500); }
    root.dataset.theme = t;
    if (btn) { const d = t === "dark"; btn.setAttribute("aria-label", d ? "Switch to light theme" : "Switch to dark theme"); btn.title = d ? "Light theme" : "Dark theme"; btn.dataset.mode = t; }
    document.querySelectorAll('input[name="setTheme"]').forEach(r => { r.checked = r.value === p; });
    const calm = get("sb-motion") === "reduce";
    if (calm) root.dataset.motion = "reduce"; else delete root.dataset.motion;
    const sw = document.getElementById("setCalm"); if (sw) sw.checked = calm;
  }
  apply(false);
  dq.addEventListener("change", () => { if (pref() === "system") apply(true); });
  if (btn) btn.addEventListener("click", () => { put("sb-theme", resolved(pref()) === "dark" ? "light" : "dark"); apply(true); });
  document.addEventListener("change", e => {
    if (e.target.matches('input[name="setTheme"]')) { put("sb-theme", e.target.value === "system" ? null : e.target.value); apply(true); }
    else if (e.target.id === "setCalm") { put("sb-motion", e.target.checked ? "reduce" : null); apply(false); }
  });
  document.addEventListener("sb:appearance", () => apply(true)); // "Reset this device's choices"
})();

// ---- Apple-style fluid touches: pull the post sheet down, swipe along the tab bar, instant press feedback ----
(() => {
  const comp = document.getElementById("cmComposer");
  if (comp) dragSheet(comp, [comp.querySelector(".cmgrab"), comp.querySelector("#cmPostTo")], { dismiss: () => { setTimeout(() => document.getElementById("cmCancel").click(), 230); } });
  const bar = document.querySelector(".bottombar");
  if (bar) {
    const tabs = [...bar.querySelectorAll("[data-view]")];
    swipeTabs(bar, tabs, () => Math.max(0, tabs.findIndex(b => b.getAttribute("aria-selected") === "true")));
  }
  const main = document.getElementById("view-overview")?.parentElement;
  if (main && bar) {
    const tabs2 = [...bar.querySelectorAll("[data-view]")], order = tabs2.map(b => b.dataset.view);
    const compOpen = () => comp && !comp.hidden && getComputedStyle(comp).display !== "none";
    swipePages(main, order, () => document.body.dataset.view, v => tabs2.find(b => b.dataset.view === v)?.click(),
      { blocked: () => document.body.classList.contains("authing") || document.body.classList.contains("onboarding") || !!document.querySelector(".tpov") || compOpen() });
  }
  document.addEventListener("touchstart", () => { }, { passive: true });   // lets :active press styles fire straight away on iOS
})();
