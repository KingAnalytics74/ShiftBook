/*
 * christmas.js — seasonal decorations, 1 December to 6 January only.
 *
 *   - Fairy lights: glass bulbs on a looping wire, hanging under the purple header on phones and tablets, and
 *     along the top of the page beside the sidebar on wide screens. Under the header they scroll with the page. Each bulb glows and twinkles at its own pace.
 *   - Snow: three layers of flakes (far, middle, near) falling behind the header, or down the whole sidebar.
 *   - A bauble swinging from the top of the pay card on Home.
 *
 * Purely visual: aria-hidden, no clicks caught. With reduced motion (the phone's setting or Settings → Reduce
 * animations) the lights glow steadily and the snow and bauble stay still. Settings → Christmas decorations
 * turns it all off on this device (localStorage "sb-xmas" = "off"). Outside the season none of this runs.
 */
(function () {
  const now = new Date(), m = now.getMonth(), d = now.getDate();
  const SEASON = (m === 11 && d >= 1) || (m === 0 && d <= 6);
  window.SBXmas = { season: SEASON, on: () => SEASON && read() !== "off" };
  if (!SEASON) return;

  const root = document.documentElement, NS = "http://www.w3.org/2000/svg";
  function read() { try { return localStorage.getItem("sb-xmas"); } catch (e) { return null; } }
  const calm = () => (window.SBCalm ? window.SBCalm() : matchMedia("(prefers-reduced-motion: reduce)").matches);
  const COLORS = [
    ["#FF6B6B", "#C81E3A"],   // red: light centre, deep edge
    ["#FFE08A", "#E3A008"],   // gold
    ["#7EE2A8", "#1E9E5A"],   // green
    ["#8FD8FF", "#1A8FD6"],   // blue
    ["#F3D3FF", "#B57BD6"]    // lilac, Shiftbuck's accent
  ];
  // a fixed sequence of "random" numbers, so the lights don't jump about each time the page draws them
  const rnd = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };

  // ---------- fairy lights ----------
  // shared glass and cap gradients, once per page
  function defs(svg) {
    const g = el("defs", {}, svg);
    COLORS.forEach(([hi, lo], i) => {
      const r = el("radialGradient", { id: "xg" + i, cx: "40%", cy: "35%", r: "75%" }, g);
      el("stop", { offset: "0", "stop-color": "#FFFFFF", "stop-opacity": ".95" }, r);
      el("stop", { offset: ".28", "stop-color": hi }, r);
      el("stop", { offset: "1", "stop-color": lo }, r);
      const h = el("radialGradient", { id: "xh" + i }, g);
      el("stop", { offset: "0", "stop-color": hi, "stop-opacity": ".85" }, h);
      el("stop", { offset: ".45", "stop-color": hi, "stop-opacity": ".28" }, h);
      el("stop", { offset: "1", "stop-color": hi, "stop-opacity": "0" }, h);
    });
    const c = el("linearGradient", { id: "xcap", x1: "0", x2: "1" }, g);
    el("stop", { offset: "0", "stop-color": "#6B5A2E" }, c);
    el("stop", { offset: ".45", "stop-color": "#E8D08A" }, c);
    el("stop", { offset: "1", "stop-color": "#5A4A22" }, c);
  }
  // one bulb, hanging from (x, y) and tilted by angle (degrees)
  function bulb(svg, x, y, angle, ci, r) {
    const g = el("g", { class: "xb", transform: `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle.toFixed(1)})` }, svg);
    g.style.setProperty("--xd", (1.6 + r() * 2.4).toFixed(2) + "s");
    g.style.setProperty("--xo", (-r() * 4).toFixed(2) + "s");
    el("circle", { class: "xhalo", cx: 0, cy: 13, r: 15, fill: `url(#xh${ci})` }, g);
    el("rect", { x: -3.2, y: 0, width: 6.4, height: 5.5, rx: 1.2, fill: "url(#xcap)" }, g);
    el("path", { class: "xglass", d: "M0 4.6 C4.6 4.6 6.4 9.5 6.4 13.2 C6.4 18.4 3.6 22.6 0 22.6 C-3.6 22.6 -6.4 18.4 -6.4 13.2 C-6.4 9.5 -4.6 4.6 0 4.6 Z", fill: `url(#xg${ci})` }, g);
    el("ellipse", { cx: -2.3, cy: 10.5, rx: 1.3, ry: 3, fill: "#FFFFFF", opacity: ".55", transform: "rotate(18 -2.3 10.5)" }, g);
  }
  // a wire looping between hooks every `span` px, with bulbs spaced along each loop
  function garland(box, seed) {
    const w = Math.max(320, Math.round(box.clientWidth || box.getBoundingClientRect().width)), H = 44;
    box.textContent = "";
    const svg = el("svg", { viewBox: `0 0 ${w} ${H}`, width: w, height: H, "aria-hidden": "true", focusable: "false" }, box);
    defs(svg);
    const r = rnd(seed), loops = Math.max(3, Math.round(w / 92)), span = w / loops, sag = 15;
    let d = "M0 2";
    for (let i = 0; i < loops; i++) {
      const x0 = i * span, x1 = x0 + span;
      d += ` C${(x0 + span * .3).toFixed(1)} ${2 + sag * 1.3} ${(x1 - span * .3).toFixed(1)} ${2 + sag * 1.3} ${x1.toFixed(1)} 2`;
    }
    el("path", { d, fill: "none", stroke: "rgba(16,18,51,.65)", "stroke-width": 1.6, "stroke-linecap": "round" }, svg);
    el("path", { d, fill: "none", stroke: "rgba(255,255,255,.18)", "stroke-width": .6, transform: "translate(0 -.6)" }, svg);
    let ci = Math.floor(r() * COLORS.length);
    for (let i = 0; i < loops; i++) {
      const x0 = i * span;
      // bezier with both control points at the same depth: y(t) = 2 + 3t(1-t)·sag·1.3
      [0.22, 0.5, 0.78].forEach(t => {
        const x = x0 + span * t, y = 2 + 3 * t * (1 - t) * sag * 1.3;
        const slope = 3 * (1 - 2 * t) * sag * 1.3 / span; // dy/dx
        bulb(svg, x, y, Math.atan(slope) * 57.3 * .9, ci++ % COLORS.length, r);
      });
    }
  }

  // ---------- snow ----------
  function snow(box, count, seed) {
    box.textContent = "";
    const r = rnd(seed), h = box.clientHeight || 200;
    box.style.setProperty("--xfall", (h + 24) + "px");
    for (let i = 0; i < count; i++) {
      const layer = i % 3, f = document.createElement("i"), s = document.createElement("b");
      const size = [2, 3, 4.5][layer] + r() * 1.5;
      const speed = [16, 26, 38][layer] * (0.85 + r() * 0.3); // px a second: far flakes drift, near ones fall
      f.style.cssText = `left:${(r() * 100).toFixed(2)}%;--xs:${size.toFixed(1)}px;--xt:${((h + 24) / speed).toFixed(1)}s;--xdl:${(-r() * 30).toFixed(2)}s;--xop:${[.45, .7, .92][layer]};--xsw:${(2.4 + r() * 2.6).toFixed(1)}s;--xdx:${(6 + r() * 14).toFixed(0)}px;--xstill:${r().toFixed(2)}`;
      if (layer === 0) f.className = "far"; else if (layer === 2) f.className = "near";
      f.appendChild(s); box.appendChild(f);
    }
  }

  // ---------- putting it on the page ----------
  let built = false;
  function build() {
    const top = document.querySelector(".top"); if (!top) return;
    if (!built) {
      built = true;
      const flakes = document.createElement("div"); flakes.className = "xsnow"; flakes.setAttribute("aria-hidden", "true"); top.prepend(flakes);
      const hang = document.createElement("div"); hang.className = "xlights"; document.body.appendChild(hang);
      const hero = document.querySelector(".hero");
      if (hero) {
        const b = document.createElement("div"); b.className = "xbauble"; b.setAttribute("aria-hidden", "true");
        b.innerHTML = '<svg viewBox="0 0 40 74" width="40" height="74" focusable="false"><defs><radialGradient id="xbg" cx="35%" cy="35%" r="70%"><stop offset="0" stop-color="#FFB3BE"/><stop offset=".35" stop-color="#E5394F"/><stop offset="1" stop-color="#8E1029"/></radialGradient></defs>'
          + '<path d="M20 0v30" stroke="#E8D08A" stroke-width="1.4"/><rect x="14" y="28" width="12" height="7" rx="2" fill="url(#xcap)"/><circle cx="20" cy="31" r="2.6" fill="none" stroke="#E8D08A" stroke-width="1.2"/>'
          + '<circle cx="20" cy="53" r="18" fill="url(#xbg)"/><path d="M3.5 49c10 5 23 5 33 0" stroke="#F7DE9A" stroke-width="2.2" fill="none" opacity=".9"/><path d="M4 57c10 4 22 4 32 0" stroke="#F7DE9A" stroke-width="1.2" fill="none" opacity=".6"/>'
          + '<ellipse cx="13" cy="45" rx="3.4" ry="5.5" fill="#fff" opacity=".45" transform="rotate(30 13 45)"/></svg>';
        hero.appendChild(b);
      }
    }
    draw();
  }
  // the lights hang under the header on phones and tablets, and along the top of the page beside the sidebar on
  // wide screens: either way they sit outside the header, which clips anything below its own edge
  function place() {
    const top = document.querySelector(".top"), hang = document.querySelector(".xlights"); if (!top || !hang) return null;
    const rc = top.getBoundingClientRect(), side = rc.height > innerHeight * .6 && rc.width < innerWidth * .5;
    hang.style.left = (side ? Math.round(rc.right) : 0) + "px";
    // they go where the header goes: beside a sidebar or under a header that stays on screen (sticky), they stay
    // put (position: fixed); under a header that scrolls away (phones), they're placed on the page and scroll with it
    const stays = side || getComputedStyle(top).position === "sticky";
    hang.style.top = (side ? 0 : Math.max(0, Math.round(rc.bottom + (stays ? 0 : scrollY)) - 2)) + "px";
    root.classList.toggle("xmas-side", side);
    root.classList.toggle("xmas-stay", stays);
    return hang;
  }
  function draw() {
    const top = document.querySelector(".top"); if (!top) return;
    const hang = place(); if (hang) garland(hang, 7);
    snow(top.querySelector(".xsnow"), root.classList.contains("xmas-side") ? 46 : (innerWidth < 420 ? 26 : 34), 3);
  }
  function apply() {
    const on = read() !== "off";
    root.classList.toggle("xmas", on);
    root.classList.toggle("xmas-calm", on && calm());
    if (on) build();
  }

  let t = 0;
  addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (root.classList.contains("xmas")) draw(); }, 200); });
  document.addEventListener("sb:appearance", apply);
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", apply);
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-motion"] });
  // the header changes height once signed in (and the sidebar appears on wide screens): redraw the snow to fit
  if ("ResizeObserver" in window) {
    let last = 0;
    const ro = new ResizeObserver(es => {
      if (!root.classList.contains("xmas")) return;
      place(); // keep the lights on the header's edge as it changes height
      const h = Math.round(es[0].contentRect.height); if (Math.abs(h - last) > 24) { last = h; clearTimeout(t); t = setTimeout(draw, 120); }
    });
    const watch = () => { const top = document.querySelector(".top"); if (top) ro.observe(top); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch); else watch();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply); else apply();
})();
