#!/usr/bin/env node
/*
 * UI check: signs in to Shiftbuck and screenshots every main screen, so a change can be looked at
 * before anyone says it's done.
 *
 *   npm run shots                 # this copy of the code, served from this machine
 *   npm run shots -- --live       # shiftbuck.com as it is right now
 *   npm run shots -- --only=support,home
 *
 * No real account is needed: the browser is put in Shiftbuck's demo mode (config.js without the Supabase
 * keys), signed in as a demo user and given a few weeks of sample shifts, all in that browser's own storage.
 * Nothing is written to Supabase, and the real config.js is never changed.
 *
 * Pictures go to .ui-shots/ at the repository root (git ignores it): <screen>-<small-phone|phone|laptop>-<light|dark>.png (small-phone is 360px wide, like a Redmi 14C).
 * Needs Google Chrome (or set CHROME=/path/to/chrome).
 */
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright-core");

const ROOT = path.resolve(__dirname, "../..");
const OUT = path.join(ROOT, ".ui-shots");
const args = process.argv.slice(2);
const LIVE = args.includes("--live");
const ONLY = (args.find(a => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean);
const CHROME = process.env.CHROME || ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(f => fs.existsSync(f));

const DEVICES = { "small-phone": { width: 360, height: 800, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, laptop: { width: 1366, height: 820 } };
const THEMES = ["light", "dark"];

// ---- a tiny static server for this copy of the code ----
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
function serve() {
  return new Promise(res => {
    const srv = http.createServer((req, rsp) => {
      let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (p.endsWith("/")) p += "index.html";
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT)) { rsp.writeHead(403); return rsp.end(); }
      fs.readFile(f, (e, d) => { if (e) { rsp.writeHead(404); return rsp.end(); } rsp.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); rsp.end(d); });
    }).listen(0, "127.0.0.1", () => res(srv));
  });
}

// ---- sample data: a demo user with three weeks of shifts ----
const EMAIL = "ui-check@shiftbuck.test";
const demoId = id => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return "demo-" + h.toString(36); };
function seed() {
  const uid = demoId(EMAIL), base = "shiftbook:data/users/" + uid, put = {};
  put["shiftbook:auth"] = { id: uid, email: EMAIL };
  put["sb.support"] = { gave: Date.now() }; // so the end-of-period "Support Shiftbuck" prompt doesn't cover Home
  put[base + "/main"] = { name: "Sam", role: "Support Worker", hourlyRate: 13.5, sleepInRate: 45, periodStartDay: 26, serviceUsers: ["Ade", "Bola"], busFare: 3, pattern: { dayStart: "08:00", dayHours: 12, breakHrs: 2, sleepStart: "20:00", sleepEnd: "08:00" } };
  const ymd = d => d.toISOString().slice(0, 10), today = new Date();
  for (let i = 1; i <= 21; i++) {
    if ([2, 5, 6, 9, 12, 13, 16, 19, 20].includes(i)) continue; // days off
    const d = new Date(today); d.setDate(d.getDate() - i); const date = ymd(d);
    put[base + "/main/shifts/" + date] = i % 4 === 0
      ? { date, dayHours: null, sleepIn: true, fare: 3, users: ["Bola"], updatedAt: d.toISOString() }
      : { date, dayHours: 12, breakHrs: 2, users: [i % 2 ? "Ade" : "Bola"], updatedAt: d.toISOString() };
  }
  return put;
}

// ---- the screens: each gets the page ready, then is photographed ----
const tab = v => async p => { await p.click(`.tab[data-view="${v}"]`).catch(() => p.evaluate(v => document.querySelector(`[data-view="${v}"]`)?.click(), v)); };
const SCREENS = [
  ["home", async p => { }],
  ["home-support", async p => { await p.evaluate(() => document.querySelector("#ovSup")?.scrollIntoView({ block: "center" })); }],
  ["stats", tab("stats")],
  ["holiday", tab("holiday")],
  ["settings", async p => { await p.click("#gear"); }],
  ["log", async p => { await p.evaluate(() => document.querySelector("#fab")?.click()); }],
  ["support", async p => { await p.evaluate(() => document.querySelector("[data-support]:not([hidden])")?.click()); }],
  ["support-other", async p => { await p.evaluate(() => document.querySelector("[data-support]:not([hidden])")?.click()); await p.waitForTimeout(400); await p.evaluate(() => [...document.querySelectorAll("#payAmts button")].pop()?.click()); }]
];

(async () => {
  if (!CHROME) { console.error("Chrome not found: set CHROME=/path/to/chrome"); process.exit(1); }
  fs.mkdirSync(OUT, { recursive: true });
  const srv = LIVE ? null : await serve();
  const url = LIVE ? "https://shiftbuck.com/app/" : `http://127.0.0.1:${srv.address().port}/app/`;
  const browser = await chromium.launch({ executablePath: CHROME });
  const data = seed(), problems = [], made = [];
  for (const [dev, vp] of Object.entries(DEVICES)) for (const theme of THEMES) {
    for (const [name, prep] of SCREENS) {
      if (ONLY.length && !ONLY.some(o => name === o || name.startsWith(o + "-"))) continue;
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch, deviceScaleFactor: vp.deviceScaleFactor || 1, colorScheme: theme, reducedMotion: "reduce" });
      // demo mode: the same config.js, minus the Supabase keys
      await ctx.route("**/src/config.js*", async r => {
        const res = await r.fetch(); const body = await res.text();
        r.fulfill({ response: res, body: body + '\nwindow.SHIFTBOOK_CONFIG.supabaseUrl = ""; window.SHIFTBOOK_CONFIG.supabaseAnonKey = "";\n' });
      });
      await ctx.route(/googletagmanager|google-analytics|clarity\.ms/, r => r.abort());
      await ctx.addInitScript(([d, th]) => {
        if (sessionStorage.getItem("ui-check")) return; sessionStorage.setItem("ui-check", "1");
        localStorage.clear(); for (const [k, v] of Object.entries(d)) localStorage.setItem(k, JSON.stringify(v)); localStorage.setItem("sb-theme", th);
      }, [data, theme]);
      const p = await ctx.newPage();
      p.on("pageerror", e => problems.push(`${name}/${dev}/${theme}: page error: ${e.message}`));
      await p.goto(url, { waitUntil: "load" });
      await p.waitForFunction(() => !document.body.classList.contains("authing") && document.querySelector("#view-overview") && !document.querySelector("#view-overview").hidden, null, { timeout: 15000 })
        .catch(() => problems.push(`${name}/${dev}/${theme}: never got past sign-in`));
      await p.evaluate(() => { const c = document.querySelector("#consent"); if (c) c.hidden = true; });
      await p.waitForTimeout(800);
      await prep(p);
      await p.waitForTimeout(900);
      const f = path.join(OUT, `${name}-${dev}-${theme}.png`);
      await p.screenshot({ path: f });
      made.push(path.relative(ROOT, f));
      await ctx.close();
    }
  }
  await browser.close(); if (srv) srv.close();
  console.log(`${made.length} screenshots in ${path.relative(process.cwd(), OUT) || OUT}/ (${LIVE ? "shiftbuck.com" : "this copy"}, demo user)`);
  made.forEach(m => console.log("  " + m));
  if (problems.length) { console.log("\nProblems:"); problems.forEach(x => console.log("  " + x)); process.exitCode = 1; }
})();
