/*
 * auth.js — sign-in for Shiftbuck. People sign in with a 6-digit code sent to their phone or email,
 * with an email and password, or with Google / Apple.
 * Passwords: Supabase keeps only a hash. "Forgot your password?" emails a link that brings the person
 * back here to choose a new one (type=recovery in the URL). Someone who signed up with an email code
 * can use the same link to add a password to that account.
 *
 * Supabase mode (config.js filled in): real accounts, sessions kept for months on that device.
 * Demo mode (config.js empty): the code is shown on screen and the account lives in this browser,
 * so the whole journey can be tried on GitHub Pages without a backend.
 *
 * Exposes window.SBAuth:
 *   SBAuth.mode            "supabase" | "demo"
 *   SBAuth.session()       Promise that resolves with { id, email, phone } once someone is signed in
 *   SBAuth.client          the Supabase client (null in demo mode)
 *   SBAuth.signOut()       signs out and reloads
 *   SBAuth.signOutEverywhere()  signs out on every device (all sessions), then reloads
 *   SBAuth.deleteAccount() deletes the account itself (after app.js has deleted the data)
 *   SBAuth.accountInfo()   { email, phone, methods, since, lastIn, canPassword } for Settings
 *   SBAuth.changePassword(pw, code?)  { ok } | { error } | { needCode } (Supabase's "secure password change" emails a code)
 *   SBAuth.mfa             2-step verification with an authenticator app (see "2-step verification" below)
 *
 * 2-step verification: once someone turns it on, every new sign-in (code, password, Google or a reset link) stops at
 * "Enter the code from your authenticator app" before the app opens. Supabase records the stronger sign-in in the
 * session ("aal2"), and supabase/schema.sql refuses their data to any session without it, so skipping this screen
 * gets nothing. In demo mode src/totp.js makes and checks the codes in the browser.
 */
(function () {
  const CFG = window.SHIFTBOOK_CONFIG || {};
  const WANT = { phone: true, email: true, password: true, google: false, apple: false, ...(CFG.signIn || {}) };
  // read before the Supabase client tidies the URL: a password-reset link lands here with type=recovery
  let recovering = /(^|[#&?])type=recovery(&|$)/.test(location.hash + location.search);
  const mode = CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase ? "supabase" : "demo";
  // People stay signed in on their own phone for 7 days, then sign in again. "Sign out" ends it straight away.
  const KEEP_MS = 7 * 24 * 3600 * 1000, SINCE = "shiftbook:since";
  try {
    const t = Number(localStorage.getItem(SINCE));
    if (t && Date.now() - t > KEEP_MS) { localStorage.removeItem(SINCE); localStorage.removeItem("shiftbook:auth"); Object.keys(localStorage).filter(k => /^sb-.+-auth-token$/.test(k)).forEach(k => localStorage.removeItem(k)); }
  } catch (e) {}
  const client = mode === "supabase" ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { storage: window.localStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null;
  const DEMO_KEY = "shiftbook:auth";
  const sess = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }, del: k => { try { localStorage.removeItem(k); } catch (e) {} } };
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  let resolveSession; const sessionP = new Promise(r => { resolveSession = r; });
  let current = null;
  const store = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }, del: k => { try { localStorage.removeItem(k); } catch (e) {} } };

  // ---- identifiers ----
  function normPhone(v) {
    let s = String(v || "").replace(/[\s()-]/g, "");
    if (/^00/.test(s)) s = "+" + s.slice(2);
    if (/^0\d{9,10}$/.test(s)) s = (CFG.defaultCountryCode || "+44") + s.slice(1);
    return /^\+\d{8,15}$/.test(s) ? s : null;
  }
  const normEmail = v => { const s = String(v || "").trim().toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : null; };
  const showId = (kind, id) => kind === "phone" ? id.replace(/^\+44(\d{4})(\d{6})$/, "0$1 $2") : id;
  const demoId = id => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return "demo-" + h.toString(36); };

  // ---- screens ----
  let kind = null, ident = null, demoCode = null, resendAt = 0, timer = null, busy = false;
  const root = () => $("#authBox");

  // ---- motion: one small system. Springs for movement, ease-out for fades, nothing when reduced motion is on ----
  const calm = () => (window.SBCalm ? window.SBCalm() : matchMedia("(prefers-reduced-motion: reduce)").matches);
  const tok = n => getComputedStyle(document.body).getPropertyValue(n).trim();
  function play(el, frames, opts) {
    if (!el || !el.animate || calm()) return;
    try { return el.animate(frames, opts); }
    catch (e) { try { return el.animate(frames, { ...opts, easing: "cubic-bezier(.22,1,.36,1)" }); } catch (e2) {} }
  }
  let navDir = 1;                                   // 1 = going forward, -1 = going back
  function enter(el, dir) {
    if (!el) return;
    play(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: "cubic-bezier(.22,1,.36,1)" });
    play(el, [{ transform: `translate3d(${26 * dir}px,0,0)` }, { transform: "none" }], { duration: 420, easing: tok("--spring") || "cubic-bezier(.22,1,.36,1)" });
  }
  function shake(el) {
    play(el, [{ transform: "translateX(0)" }, { transform: "translateX(-8px)" }, { transform: "translateX(7px)" }, { transform: "translateX(-5px)" }, { transform: "translateX(3px)" }, { transform: "translateX(0)" }], { duration: 420, easing: "cubic-bezier(.36,.07,.19,.97)" });
  }
  function watchScreens() {                          // every new screen slides in from the side you're heading towards
    const r = root(); if (!r || r.dataset.watched) return; r.dataset.watched = "1";
    r.addEventListener("click", e => { navDir = e.target.closest(".linkback") ? -1 : 1; }, true);
    new MutationObserver(() => { const w = r.querySelector(".welcome"); if (!(w && !w.classList.contains("again") && !r.dataset.seen)) enter(r, navDir); r.dataset.seen = "1"; }).observe(r, { childList: true });
  }
  function setBusy(on, btn) { busy = on; root().querySelectorAll("button").forEach(b => b.disabled = on); if (btn) btn.dataset.label ||= btn.textContent, btn.textContent = on ? "Please wait…" : btn.dataset.label, btn.classList.toggle("busy", on); }
  function err(msg) { const e = $("#authErr"); if (!e) return; e.textContent = msg || ""; e.hidden = !msg; if (msg) shake(e.closest("form")); }

  // Two clear paths: "Create my Shiftbuck" (sign up) and "I already have an account" (sign in).
  // Both use a code; signing in with a number or email we don't know offers to create the account instead.
  const ACCOUNTS = "shiftbook:accounts";           // demo mode only: which phones / emails have an account
  const demoHas = id => (store.get(ACCOUNTS) || []).includes(id);
  const demoAdd = id => store.set(ACCOUNTS, [...new Set([...(store.get(ACCOUNTS) || []), id])]);
  const demoDrop = id => store.set(ACCOUNTS, (store.get(ACCOUNTS) || []).filter(x => x !== id));
  let intent = "signup";
  const up = () => intent === "signup";
  const what = k => k === "phone" ? "phone number" : "email";

  // The app opens straight on "Google or email". The homepage links in with ?go=signup or ?go=signin.
  function screenStart() {
    const go = new URLSearchParams(location.search).get("go");
    intent = go === "signup" ? "signup" : "signin";
    if (go) history.replaceState(null, "", location.pathname + location.hash);
    screenChoose();
    // the logo eases in as the page arrives
    play(document.querySelector(".top .logo"), [{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }], { duration: 900, delay: 120, easing: tok("--spring") || "cubic-bezier(.22,1,.36,1)" });
  }

  // Google and Apple buttons show only once Supabase says that provider is switched on, so turning Google on in
  // Supabase is all it takes: no app update. Until the answer comes back (or if it never does) they stay hidden.
  let social_ok = null;
  const socialShown = () => mode !== "supabase" || social_ok !== null;
  async function checkSocial() {
    social_ok = {};
    if (mode !== "supabase") return;
    social_ok = null;
    const [g, a] = await Promise.all([WANT.google ? providerOn("google", false) : false, WANT.apple ? providerOn("apple", false) : false]);
    social_ok = { google: g, apple: a };
    if (!document.getElementById("authSocial") || kind !== null) return;   // only redraw the first screen, and only while it's showing
    screenChoose();
  }
  function screenChoose() {
    kind = null; ident = null; clearInterval(timer);
    const verb = up() ? "Sign up" : "Sign in";
    const opts = [];
    if (WANT.phone) opts.push(`<button type="button" class="btn authbtn" data-a="phone">${verb} with phone number</button>`);
    if (WANT.email) opts.push(`<button type="button" class="btn ${WANT.phone ? "secondary" : ""} authbtn" data-a="email">${verb} with email code</button>`);
    if (WANT.password) opts.push(`<button type="button" class="btn ${WANT.phone || WANT.email ? "secondary" : ""} authbtn" data-a="password">${verb} with email and password</button>`);
    const social = [];
    if (social_ok === null && (WANT.google || WANT.apple)) checkSocial();
    if (WANT.google && social_ok?.google !== false) social.push(`${useGis() ? `<div class="gisslot" id="gisSlot"><div id="gisMount"></div>` : ""}<button type="button" class="btn secondary authbtn gbtn" data-a="google"><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Continue with Google</button>${useGis() ? "</div>" : ""}`);
    if (WANT.apple && social_ok?.apple !== false) social.push(`<button type="button" class="btn secondary authbtn" data-a="apple">Continue with Apple</button>`);
    root().innerHTML = `
      <button type="button" class="linkback" id="authBack">‹ Home</button>
      <h2 class="obh">${up() ? "Create your Shiftbuck" : "Welcome back"}</h2>
      <p class="obsub">${up() ? (WANT.password ? "Choose a password, or skip it and we'll text or email you a code each time you sign in on a new device." : "No password to remember. We'll text or email you a code each time you sign in on a new device.") : (WANT.password ? "Use the phone number or email you signed up with. We'll send you a code, or you can use your password." : "Use the phone number or email you signed up with. We'll send you a code.")}</p>
      <div class="authstack">${social.length ? `<div id="authSocial" style="display:${socialShown() ? "contents" : "none"}">${social.join("")}<div class="author"><span>or</span></div></div>` : ""}${opts.join("")}</div>
      <div class="banner bad" id="authErr" hidden></div>
      <p class="obpriv">${up() ? `Already have an account? <button type="button" class="linkinline" id="swap">Sign in</button>` : `New to Shiftbuck? <button type="button" class="linkinline" id="swap">Create an account</button>`}</p>`;
    $("#authBack").onclick = () => { location.assign("/"); };
    $("#swap").onclick = () => { intent = up() ? "signin" : "signup"; screenChoose(); };
    root().querySelectorAll("[data-a]").forEach(b => b.onclick = () => { const a = b.dataset.a; if (a === "google" || a === "apple") oauth(a); else if (a === "password") screenPassword(); else screenEnter(a); });
    mountGoogle();
  }

  // ---- Google on shiftbuck.com ----
  // With googleClientId set, Google's own button signs people in here and hands back a signed token, which Supabase
  // checks. Google then names shiftbuck.com, not the Supabase address. Our button stays as a fallback until Google's
  // has drawn, and stays for good if Google's script can't load.
  const GCID = String(CFG.googleClientId || "").trim();
  // Google only accepts its button on the addresses listed under the client's "Authorised JavaScript origins".
  // Anywhere else (Vercel previews, shiftbook-two.vercel.app, localhost) Google shows "Error 400: origin_mismatch",
  // so there we keep the old redirect button, which works on any address Supabase allows.
  const GIS_HOSTS = ["shiftbuck.com", "www.shiftbuck.com"];
  const useGis = () => mode === "supabase" && !!GCID && !!(window.crypto && crypto.subtle) && GIS_HOSTS.includes(location.hostname);
  let gisP = null;
  function loadGis() {
    return gisP ||= new Promise((ok, no) => {
      if (window.google && google.accounts && google.accounts.id) return ok();
      const sc = document.createElement("script"); sc.src = "https://accounts.google.com/gsi/client"; sc.async = true;
      sc.onload = ok; sc.onerror = () => { gisP = null; no(new Error("gsi")); }; document.head.appendChild(sc);
    });
  }
  async function sha256hex(t) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join(""); }
  let gisNonce = null;
  // a phone turned or a window resized: draw Google's button again at the new width
  let gisResize = 0;
  addEventListener("resize", () => {
    clearTimeout(gisResize);
    gisResize = setTimeout(() => {
      const m = document.getElementById("gisMount"); if (!m || !m.dataset.w || !window.google?.accounts?.id) return;
      const s = m.closest(".authstack") || m.parentElement, w = Math.max(200, Math.min(400, Math.floor(s.clientWidth) || 320));
      if (Math.abs(w - Number(m.dataset.w)) > 8) mountGoogle();
    }, 200);
  });
  async function mountGoogle() {
    if (!useGis() || !document.getElementById("gisMount")) return;
    try { await loadGis(); } catch (e) { return; }
    if (!gisNonce) {
      const raw = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, "0")).join("");
      gisNonce = { raw, hashed: await sha256hex(raw) };
      google.accounts.id.initialize({
        client_id: GCID, nonce: gisNonce.hashed, ux_mode: "popup", itp_support: true, use_fedcm_for_button: true,
        callback: async r => {
          err("");
          const { error } = await client.auth.signInWithIdToken({ provider: "google", token: r.credential, nonce: gisNonce.raw });
          if (error) { gisNonce = null; err("Google sign-in didn't work. Try again, or use your email."); mountGoogle(); }
        }
      });
    }
    const mount = document.getElementById("gisMount"); if (!mount) return;   // the screen moved on while Google loaded
    // the layout width, not getBoundingClientRect: that includes the screen's entrance animation, so a phone got a button wider than the screen
    const slot = mount.closest(".authstack") || mount.parentElement;
    const w = Math.max(200, Math.min(400, Math.floor(slot.clientWidth) || 320));
    mount.dataset.w = w;
    mount.innerHTML = "";
    google.accounts.id.renderButton(mount, { type: "standard", theme: "outline", size: "large", text: "continue_with", shape: "pill", logo_alignment: "center", width: w });
    const ours = mount.parentElement.querySelector(".gbtn"); if (ours) ours.remove();
  }

  // ---- email and password ----
  const PW_MIN = 8;
  const here = () => location.origin + location.pathname;
  const PWS = "shiftbook:passwords";               // demo mode only: { email: { salt, hash } }
  async function demoHash(pw, salt) {
    const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + pw));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  async function demoSetPw(email, pw) {
    const salt = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, "0")).join("");
    store.set(PWS, { ...(store.get(PWS) || {}), [email]: { salt, hash: await demoHash(pw, salt) } });
  }
  function pwProblem(pw, email) {
    if (pw.length < PW_MIN) return `Use at least ${PW_MIN} characters.`;
    if (/^(.)\1+$/.test(pw) || /^(12345678|password|qwerty|iloveyou|shiftbook)/i.test(pw)) return "That password is too easy to guess. Try three random words, like 'teapot-river-jumper'.";
    const name = (email || "").split("@")[0];
    if (name.length >= 4 && pw.toLowerCase().includes(name)) return "Don't put your email name in your password.";
    return "";
  }
  // password box with a Show button; `mine` sets the autocomplete hint for password managers
  const pwField = (id, label, hint, mine) => `<div class="field"><label for="${id}">${label}${hint ? ` <span class="hint">${hint}</span>` : ""}</label>
    <div class="pwrow"><input id="${id}" type="password" autocomplete="${mine}" autocapitalize="off" spellcheck="false"><button type="button" class="pwshow" data-show="${id}" aria-controls="${id}" aria-pressed="false">Show</button></div></div>`;
  function wireShow() {
    root().querySelectorAll("[data-show]").forEach(b => b.onclick = () => {
      const i = document.getElementById(b.dataset.show), on = i.type === "password";
      i.type = on ? "text" : "password"; b.textContent = on ? "Hide" : "Show"; b.setAttribute("aria-pressed", String(on));
    });
  }

  function screenPassword() {
    kind = "email"; err("");
    root().innerHTML = `
      <button type="button" class="linkback" id="authBack">‹ Back</button>
      <h2 class="obh">${up() ? "Create your account" : "Sign in with your password"}</h2>
      <p class="obsub">${up() ? "Use an email you can open. We'll send you a link to check it's yours." : "Use the email and password you signed up with."}</p>
      <form id="authForm" novalidate>
        <div class="field"><label for="authId">Email address</label>
          <input id="authId" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="you@example.com" value="${esc(ident || "")}"></div>
        ${pwField("authPw", up() ? "Choose a password" : "Password", up() ? `at least ${PW_MIN} characters` : "", up() ? "new-password" : "current-password")}
        <div class="banner bad" id="authErr" hidden></div>
        <button class="btn authbtn" type="submit" id="authGo">${up() ? "Create my account" : "Sign in"}</button>
        ${up() ? `<p class="obpriv" style="margin:0">By creating an account you confirm you're 18 or over and agree to the <a href="#terms" data-info="terms">Terms of use</a> and to how we keep your data in our <a href="#privacy" data-info="privacy">privacy notice</a>.</p>` : `<button type="button" class="linkbtn2" id="pwForgot">Forgot your password?</button>`}
      </form>`;
    $("#authBack").onclick = screenChoose;
    wireShow();
    setTimeout(() => $(ident ? "#authPw" : "#authId")?.focus(), 50);
    if (!up()) $("#pwForgot").onclick = () => { ident = normEmail($("#authId").value) || ident; screenForgot(); };
    $("#authForm").onsubmit = async e => {
      e.preventDefault(); if (busy) return;
      const email = normEmail($("#authId").value), pw = $("#authPw").value;
      if (!email) { err("Enter an email address like you@example.com."); return; }
      if (!pw) { err("Enter your password."); return; }
      if (up()) { const p = pwProblem(pw, email); if (p) { err(p); return; } }
      ident = email; err(""); setBusy(true, $("#authGo"));
      try { await (up() ? pwSignUp(email, pw) : pwSignIn(email, pw)); }
      catch (e2) { pwError(e2, email); }
      finally { setBusy(false, $("#authGo")); }
    };
  }
  async function pwSignUp(email, pw) {
    if (mode === "supabase") {
      const { data, error } = await client.auth.signUp({ email, password: pw, options: { emailRedirectTo: here() } });
      if (error) throw error;
      // with email checks on, Supabase answers an existing email with a user that has no identities
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw { exists: true };
      if (data.session) signedIn(fromSupabase(data.user)); else screenCheckEmail(email);
    } else {
      if ((store.get(PWS) || {})[email]) throw { exists: true };
      await demoSetPw(email, pw); demoAdd(email);
      const u = { id: demoId(email), email }; sess.set(DEMO_KEY, u); signedIn(u);
    }
  }
  async function pwSignIn(email, pw) {
    if (mode === "supabase") {
      const { data, error } = await client.auth.signInWithPassword({ email, password: pw });
      if (error) throw error; signedIn(fromSupabase(data.user));
    } else {
      const rec = (store.get(PWS) || {})[email];
      if (!rec || rec.hash !== await demoHash(pw, rec.salt)) throw { badLogin: true };
      const u = { id: demoId(email), email }; sess.set(DEMO_KEY, u); signedIn(u);
    }
  }
  function pwError(e, email) {
    const m = (e && e.message) || "";
    const offer = (label, fn) => { const box = $("#authErr"); if (box) { box.insertAdjacentHTML("beforeend", ` <button type="button" class="linkinline" id="pwOffer">${label}</button>`); $("#pwOffer").onclick = fn; } };
    if (e && e.exists || /already registered|already exists/i.test(m)) { err("There's already an account for that email."); offer("Sign in instead", () => { intent = "signin"; screenPassword(); }); }
    else if (e && e.badLogin || /invalid login credentials/i.test(m)) { err("The email or password is wrong. If you usually sign in with a code, use that, or reset your password to add one."); offer("Reset my password", screenForgot); }
    else if (/not confirmed/i.test(m)) { err("Confirm your email first: tap the link we sent you."); offer("Send the link again", () => screenCheckEmail(email, true)); }
    else if (/weak|pwned|leaked|characters/i.test(m)) err("That password is too easy to guess or has appeared in a data leak. Choose a different one.");
    else err(/rate|security purposes|seconds|too many/i.test(m) ? "Too many tries. Wait a minute and try again." : "That didn't work. Check your connection and try again.");
  }
  async function screenCheckEmail(email, resend) {
    root().innerHTML = `
      <h2 class="obh">Check your email</h2>
      <p class="obsub">We've sent a link to <b>${esc(email)}</b>. Tap it to finish creating your account. It brings you straight back to Shiftbuck.</p>
      <p class="obpriv" style="margin:0">Can't see it? Check your spam folder.</p>
      <div class="banner bad" id="authErr" hidden></div>
      <button type="button" class="linkbtn2" id="authResend">Send the link again</button>
      <button type="button" class="linkback" id="authBack">‹ Back to sign in</button>`;
    const again = async () => {
      setBusy(true, $("#authResend"));
      try { const { error } = await client.auth.resend({ type: "signup", email, options: { emailRedirectTo: here() } }); if (error) throw error; err(""); $("#authResend").dataset.label = "Link sent again"; }
      catch (e) { err(/rate|seconds/i.test((e && e.message) || "") ? "Wait a minute before asking for another link." : "We couldn't send the link. Try again."); }
      finally { setBusy(false, $("#authResend")); }
    };
    $("#authResend").onclick = again;
    $("#authBack").onclick = () => { intent = "signin"; screenPassword(); };
    if (resend) again();
  }
  function screenForgot() {
    err("");
    root().innerHTML = `
      <button type="button" class="linkback" id="authBack">‹ Back</button>
      <h2 class="obh">Reset your password</h2>
      <p class="obsub">We'll email you a link to choose a new password. It works for one hour.</p>
      <form id="authForm" novalidate>
        <div class="field"><label for="authId">Email address</label>
          <input id="authId" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="you@example.com" value="${esc(ident || "")}"></div>
        <div class="banner bad" id="authErr" hidden></div>
        <button class="btn authbtn" type="submit" id="authGo">Email me a reset link</button>
      </form>`;
    $("#authBack").onclick = () => { intent = "signin"; screenPassword(); };
    setTimeout(() => $("#authId")?.focus(), 50);
    $("#authForm").onsubmit = async e => {
      e.preventDefault(); if (busy) return;
      const email = normEmail($("#authId").value);
      if (!email) { err("Enter an email address like you@example.com."); return; }
      ident = email;
      if (mode !== "supabase") { screenNewPassword(email); return; }
      const btn = $("#authGo"); setBusy(true, btn);
      try {
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: here() });
        if (error) throw error;
        // same answer whether or not the email has an account, so nobody can use this to check who's signed up
        root().innerHTML = `
          <h2 class="obh">Check your email</h2>
          <p class="obsub">If there's a Shiftbuck account for <b>${esc(email)}</b>, we've sent it a link to choose a new password. The link works for one hour.</p>
          <p class="obpriv" style="margin:0">Can't see it? Check your spam folder.</p>
          <button type="button" class="linkback" id="authBack">‹ Back to sign in</button>`;
        $("#authBack").onclick = () => { intent = "signin"; screenPassword(); };
      } catch (e2) { err(/rate|seconds/i.test((e2 && e2.message) || "") ? "Wait a minute before asking for another link." : "We couldn't send the link. Try again."); }
      finally { setBusy(false, btn); }
    };
  }
  // reached from the reset link (Supabase), or straight from "Forgot your password?" in demo mode
  function screenNewPassword(demoEmail) {
    document.body.classList.add("authing");
    const box = $("#view-auth"); if (box) box.hidden = false;
    root().innerHTML = `
      <h2 class="obh">Choose a new password</h2>
      ${mode === "demo" ? `<p class="authdemo"><b>Demo mode.</b> No email is sent, so you can choose a new password for ${esc(demoEmail || "")} here.</p>` : `<p class="obsub">Then you'll go straight to your shifts.</p>`}
      <form id="authForm" novalidate>
        ${pwField("authPw", "New password", `at least ${PW_MIN} characters`, "new-password")}
        <div class="banner bad" id="authErr" hidden></div>
        <button class="btn authbtn" type="submit" id="authGo">Save my new password</button>
      </form>`;
    wireShow();
    setTimeout(() => $("#authPw")?.focus(), 50);
    $("#authForm").onsubmit = async e => {
      e.preventDefault(); if (busy) return;
      const pw = $("#authPw").value, p = pwProblem(pw, demoEmail || "");
      if (p) { err(p); return; }
      setBusy(true, $("#authGo"));
      try {
        if (mode === "supabase") {
          const { data, error } = await client.auth.updateUser({ password: pw });
          if (error) throw error;
          recovering = false; try { history.replaceState(null, "", location.pathname); } catch (e3) {}
          signedIn(fromSupabase(data.user));
        } else {
          await demoSetPw(demoEmail, pw); demoAdd(demoEmail);
          const u = { id: demoId(demoEmail), email: demoEmail }; sess.set(DEMO_KEY, u); signedIn(u);
        }
      } catch (e2) {
        const m = (e2 && e2.message) || "";
        err(/same|different from the old/i.test(m) ? "Choose a password you haven't used here before." : /weak|pwned|leaked/i.test(m) ? "That password is too easy to guess or has appeared in a data leak. Choose a different one." : /session|expired|jwt/i.test(m) ? "This reset link has expired. Ask for a new one from the sign-in screen." : "That didn't save. Try again.");
      } finally { setBusy(false, $("#authGo")); }
    };
  }

  function screenEnter(k) {
    kind = k; err("");
    root().innerHTML = `
      <button type="button" class="linkback" id="authBack">‹ Back</button>
      <h2 class="obh">${k === "phone" ? "What's your mobile number?" : "What's your email?"}</h2>
      <p class="obsub">We'll send a 6-digit code to ${up() ? "create your account" : "sign you in"}. ${k === "phone" ? "Standard text rates may apply." : "Check your spam folder if it doesn't arrive."}</p>
      <form id="authForm" novalidate>
        <div class="field"><label for="authId">${k === "phone" ? "Mobile number" : "Email address"}</label>
          <input id="authId" ${k === "phone" ? 'type="tel" inputmode="tel" autocomplete="tel" placeholder="07700 900123"' : 'type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="you@example.com"'}></div>
        <div class="banner bad" id="authErr" hidden></div>
        <button class="btn authbtn" type="submit" id="authSend">Send my code</button>
        ${up() ? `<p class="obpriv" style="margin:0">By creating an account you confirm you're 18 or over and agree to the <a href="#terms" data-info="terms">Terms of use</a> and to how we keep your data in our <a href="#privacy" data-info="privacy">privacy notice</a>.</p>` : ""}
      </form>`;
    $("#authBack").onclick = screenChoose;
    setTimeout(() => $("#authId")?.focus(), 50);
    $("#authForm").onsubmit = async e => {
      e.preventDefault(); if (busy) return;
      const v = k === "phone" ? normPhone($("#authId").value) : normEmail($("#authId").value);
      if (!v) { err(k === "phone" ? "Enter a UK mobile number like 07700 900123, or a full number starting with +." : "Enter an email address like you@example.com."); return; }
      ident = v; await sendCode($("#authSend"));
    };
  }

  async function sendCode(btn) {
    err(""); setBusy(true, btn);
    try {
      if (mode === "supabase") {
        const options = { shouldCreateUser: up() };
        const { error } = await client.auth.signInWithOtp(kind === "phone" ? { phone: ident, options } : { email: ident, options });
        if (error) throw error;
      } else {
        if (!up() && !demoHas(ident)) throw { noAccount: true };
        demoCode = String(Math.floor(100000 + Math.random() * 900000));
      }
      resendAt = Date.now() + 60000; screenCode();   // Supabase allows one email per 60 seconds, so a sooner resend would only be refused
    } catch (e) {
      const m = (e && e.message) || "";
      if (e && e.noAccount || /signups not allowed|user not found|not found/i.test(m)) {
        err(`We couldn't find a Shiftbuck account for that ${what(kind)}.`);
        const box = $("#authErr");
        if (box) { box.insertAdjacentHTML("beforeend", ` <button type="button" class="linkinline" id="makeIt">Create one instead</button>`); $("#makeIt").onclick = () => { intent = "signup"; sendCode($("#authSend")); }; }
      } else err(/rate|security purposes|seconds/i.test(m) ? "Too many codes asked for. Wait a minute and try again." : "We couldn't send a code. Check the number or email and try again.");
    } finally { setBusy(false, btn); }
  }

  function screenCode() {
    root().innerHTML = `
      <button type="button" class="linkback" id="authBack">‹ Change ${kind === "phone" ? "number" : "email"}</button>
      <h2 class="obh">Enter your code</h2>
      <p class="obsub">We sent a 6-digit code to <b>${esc(showId(kind, ident))}</b>.</p>
      ${mode === "demo" ? `<p class="authdemo">Demo mode: your code is <b class="num">${demoCode}</b></p>` : ""}
      ${mode === "demo" && up() && demoHas(ident) ? `<p class="obpriv" style="margin:0">You already have an account with this ${what(kind)}, so this code signs you in.</p>` : ""}
      <form id="codeForm" novalidate>
        <div class="field"><label for="authCode">6-digit code</label>
          <input id="authCode" class="codebox" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" placeholder="••••••"></div>
        <div class="banner bad" id="authErr" hidden></div>
        <button class="btn authbtn" type="submit" id="authVerify">${up() ? "Create my account" : "Sign in"}</button>
      </form>
      <button type="button" class="linkbtn2" id="authResend" disabled></button>`;
    $("#authBack").onclick = () => screenEnter(kind);
    const code = $("#authCode");
    setTimeout(() => { if (document.body.contains(code)) code.focus(); }, 50);
    code.oninput = () => { code.value = code.value.replace(/\D/g, "").slice(0, 6); err(""); if (code.value.length === 6) $("#codeForm").requestSubmit(); };
    $("#codeForm").onsubmit = async e => {
      e.preventDefault(); if (busy) return;
      const t = code.value.trim(); if (t.length !== 6) { err("Enter all 6 digits."); return; }
      setBusy(true, $("#authVerify"));
      try {
        if (mode === "supabase") {
          const { data, error } = await client.auth.verifyOtp(kind === "phone" ? { phone: ident, token: t, type: "sms" } : { email: ident, token: t, type: "email" });
          if (error) throw error; signedIn(fromSupabase(data.user));
        } else {
          if (t !== demoCode) throw new Error("bad code");
          const u = { id: demoId(ident), [kind]: ident }; demoAdd(ident); sess.set(DEMO_KEY, u); signedIn(u);
        }
      } catch (e2) { err("That code didn't work. Check the digits, and use the newest email: each new code replaces the one before it. Or ask for a new code."); code.select(); }
      finally { setBusy(false, $("#authVerify")); }
    };
    const r = $("#authResend");
    const tick = () => { const s = Math.ceil((resendAt - Date.now()) / 1000); r.disabled = s > 0; r.textContent = s > 0 ? `Resend code in ${s}s` : "Resend code"; };
    clearInterval(timer); timer = setInterval(tick, 1000); tick();
    r.onclick = () => { if (!r.disabled) sendCode(r); };
  }

  // Supabase's public settings say which providers are switched on, so an unfinished setup shows
  // a plain message instead of sending people to an error page
  let settingsP = null;
  async function providerOn(provider, ifUnknown = true) {
    try {
      settingsP ||= fetch(CFG.supabaseUrl.replace(/\/+$/, "") + "/auth/v1/settings", { headers: { apikey: CFG.supabaseAnonKey } }).then(r => r.json());
      const j = await settingsP; return !!(j.external && j.external[provider]);
    } catch (e) { settingsP = null; return ifUnknown; }
  }
  async function oauth(provider) {
    const name = provider === "google" ? "Google" : "Apple";
    if (mode !== "supabase") { if (provider === "google") screenDemoGoogle(); else err(`${name} sign-in needs Supabase set up first.`); return; }
    err("");
    if (!(await providerOn(provider))) { err(`${name} sign-in isn't switched on yet. Use your phone number or email for now.`); return; }
    const { error } = await client.auth.signInWithOAuth({ provider, options: { redirectTo: here() } });
    if (error) err("That didn't work. Try another way to sign in.");
  }
  // demo mode can't open Google, so it asks for the Gmail address the real flow would hand back
  function screenDemoGoogle() {
    err("");
    root().innerHTML = `
      <button type="button" class="linkback" id="authBack">‹ Back</button>
      <h2 class="obh">Continue with Google</h2>
      <p class="authdemo"><b>Demo mode.</b> In the live app this opens Google so you can pick your account. Here, type the Gmail address you'd use.</p>
      <form id="authForm" novalidate>
        <div class="field"><label for="authId">Google email address</label>
          <input id="authId" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="you@gmail.com"></div>
        <div class="banner bad" id="authErr" hidden></div>
        <button class="btn secondary authbtn gbtn" type="submit" id="authGo"><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Continue</button>
        ${up() ? `<p class="obpriv" style="margin:0">By creating an account you confirm you're 18 or over and agree to the <a href="#terms" data-info="terms">Terms of use</a> and to how we keep your data in our <a href="#privacy" data-info="privacy">privacy notice</a>.</p>` : ""}
      </form>`;
    $("#authBack").onclick = screenChoose;
    setTimeout(() => $("#authId")?.focus(), 50);
    $("#authForm").onsubmit = e => {
      e.preventDefault();
      const email = normEmail($("#authId").value);
      if (!email) { err("Enter an email address like you@gmail.com."); return; }
      const u = { id: demoId(email), email }; demoAdd(email); sess.set(DEMO_KEY, u); signedIn(u);
    };
  }

  const fromSupabase = u => u ? { id: u.id, email: u.email || null, phone: u.phone ? "+" + String(u.phone).replace(/^\+/, "") : null } : null;
  // ---- paused accounts ----
  // Pausing keeps everything but signs the person out. data/users/<id>/account = { status: "paused" | "active", since }
  const acctPath = id => `data/users/${id}/account`;
  async function readAcct(id) {
    if (mode === "supabase") { const r = await client.from("documents").select("data").eq("path", acctPath(id)).limit(1); return r.data && r.data[0] ? r.data[0].data : null; }
    return store.get("shiftbook:" + acctPath(id));
  }
  async function writeAcct(id, data) {
    if (mode === "supabase") { const r = await client.from("documents").upsert({ path: acctPath(id), parent: `data/users/${id}`, user_id: id, data, updated_at: new Date().toISOString() }, { onConflict: "path" }); if (r.error) throw r.error; }
    else store.set("shiftbook:" + acctPath(id), data);
  }
  // Every sign-in comes through here. With 2-step verification on, it stops for the authenticator code first.
  let gating = false;
  async function signedIn(u, then) {
    if (gating) return; gating = true;                // a sign-in and Supabase's SIGNED_IN event can both arrive
    let need = false; try { need = await mfaNeeded(); } catch (e) {}
    if (need) { screenMfa(u, then); return; }        // stays gated until the code is right
    gating = false;
    if (then) then(); else enterApp(u);
  }
  async function enterApp(u) {
    current = u; clearInterval(timer);
    try { if (!localStorage.getItem(SINCE)) localStorage.setItem(SINCE, String(Date.now())); } catch (e) {}
    let acct = null; try { acct = await readAcct(u.id); } catch (e) {}
    if (acct && acct.status === "paused") { screenPaused(acct); if (window.SBReveal) SBReveal(); return; }
    document.body.classList.remove("authing");
    const box = $("#view-auth"); if (box) box.hidden = true;
    fillAccount();
    resolveSession(u);
    welcome(u);
  }
  // A new account gets one welcome email. The server (supabase/functions/welcome-email) decides: only accounts
  // under 2 days old, only once ever. This device asks once; nothing here waits for it or shows an error.
  function welcome(u) {
    if (mode !== "supabase" || !u || !u.email) return;
    const k = "shiftbook:welcome:" + u.id;
    try { if (localStorage.getItem(k)) return; } catch (e) {}
    client.functions.invoke("welcome-email", { body: {} }).then(({ data, error }) => {
      if (!error && data && (data.sent || data.reason === "already" || data.reason === "not-new" || data.reason === "no-email")) { try { localStorage.setItem(k, "1"); } catch (e) {} }
    }).catch(() => {});
  }
  function screenPaused(acct) {
    document.body.classList.add("authing");
    const box = $("#view-auth"); if (box) box.hidden = false;
    const since = acct.since ? new Date(acct.since).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";
    root().innerHTML = `
      <h2 class="obh">Your account is paused</h2>
      <p class="obsub">You paused Shiftbuck${since ? ` on ${esc(since)}` : ""}. All your shifts, payslips and settings are still here, just as you left them.</p>
      <div class="authstack">
        <button type="button" class="btn authbtn" id="reactBtn">Reactivate my account</button>
        <button type="button" class="btn secondary authbtn" id="pausedOut">Sign out</button>
      </div>
      <div class="banner bad" id="authErr" hidden></div>
      <p class="obpriv">Want to remove everything instead? Reactivate, then go to Settings → Delete my account.</p>`;
    $("#reactBtn").onclick = async () => {
      setBusy(true, $("#reactBtn"));
      try { await writeAcct(current.id, { status: "active", since: new Date().toISOString(), reactivated: true }); location.reload(); }
      catch (e) { setBusy(false, $("#reactBtn")); err("That didn't work. Check your connection and try again."); }
    };
    $("#pausedOut").onclick = signOut;
  }
  async function pauseAccount() {
    if (!current) return;
    await writeAcct(current.id, { status: "paused", since: new Date().toISOString() });
    await signOut();
  }
  function fillAccount() {
    const w = $("#acctWho"); if (!w || !current) return;
    const who = current.phone ? showId("phone", current.phone) : current.email || "your account";
    w.innerHTML = `Signed in as <b>${esc(who)}</b>${mode === "demo" ? " · demo mode, saved in this browser" : ""}`;
  }
  async function signOut() {
    if (mode === "supabase") { try { await client.auth.signOut(); } catch (e) {} } else sess.del(DEMO_KEY);
    try { localStorage.removeItem(SINCE); sessionStorage.setItem("shiftbook:signedout", "1"); } catch (e) {}
    location.reload();
  }
  // Ends the session on every device (Supabase revokes all refresh tokens), then this one reloads to sign-in.
  async function signOutEverywhere() {
    if (mode === "supabase") { try { await client.auth.signOut({ scope: "global" }); } catch (e) {} } else sess.del(DEMO_KEY);
    try { localStorage.removeItem(SINCE); sessionStorage.setItem("shiftbook:signedout", "1"); } catch (e) {}
    location.reload();
  }
  async function deleteAccount() {
    if (mode === "supabase") { const { error } = await client.rpc("delete_my_account"); if (error) throw error; await client.auth.signOut(); }
    else { const u = sess.get(DEMO_KEY); if (u) { demoDrop(u.phone || u.email); store.del("shiftbook:" + acctPath(u.id)); store.del(MFA_KEY(u.id)); } sess.del(DEMO_KEY); }
  }

  // ---- start ----
  function needSignIn() {
    try { localStorage.removeItem(SINCE); } catch (e) {}
    document.body.classList.add("authing");
    watchScreens();
    const tc = document.querySelector('meta[name="theme-color"]'); if (tc) tc.content = "#FFFFFF";
    const box = $("#view-auth"); if (box) box.hidden = false;
    let out = false; try { out = sessionStorage.getItem("shiftbook:signedout") === "1"; sessionStorage.removeItem("shiftbook:signedout"); } catch (e) {}
    screenStart();
    if (window.SBReveal) SBReveal();
    if (out) { const h = root().querySelector(".obh"); if (h) h.insertAdjacentHTML("beforebegin", `<p class="authdemo" style="background:var(--good-soft)">You've signed out. Your data is safe and will be here when you sign back in.</p>`); }
  }
  async function start() {
    // "Sign out" on the homepage links here
    if (new URLSearchParams(location.search).get("signout")) { history.replaceState(null, "", location.pathname + location.hash); await signOut(); return; }
    if (mode === "supabase") {
      // Email links: either ?token_hash=...&type=... (our own email templates) or a #error=... that Supabase sends when a link has already been used or has run out
      const qs = new URLSearchParams(location.search), hs = new URLSearchParams(location.hash.replace(/^#/, ""));
      const th = qs.get("token_hash"), ty = qs.get("type");
      let linkNote = "";
      if (th && ty) {
        try { history.replaceState(null, "", location.pathname); } catch (e) {}
        if (ty === "recovery") recovering = true;
        const { error } = await client.auth.verifyOtp({ token_hash: th, type: ty });
        if (error) { recovering = false; linkNote = "That link has expired or was already used. Email links only work once. Sign in below, or ask for a new one."; }
      } else if (hs.get("error") || hs.get("error_description") || qs.get("error_description")) {
        const d = (hs.get("error_description") || qs.get("error_description") || "").toLowerCase();
        try { history.replaceState(null, "", location.pathname); } catch (e) {}
        recovering = false;
        linkNote = /expired|invalid|used/.test(d) ? "That link has expired or was already used. Email links only work once. Sign in below, or ask for a new one." : "We couldn't open that email link. Sign in below, or ask for a new one.";
      }
      const { data } = await client.auth.getSession();
      if (data && data.session && recovering) signedIn(fromSupabase(data.session.user), () => screenNewPassword());
      else if (data && data.session) signedIn(fromSupabase(data.session.user)); else { needSignIn(); if (linkNote) { const h = root().querySelector(".obh"); if (h) h.insertAdjacentHTML("beforebegin", `<p class="authdemo" style="background:var(--warn-soft,#FFF3D6)">${esc(linkNote)}</p>`); } }
      client.auth.onAuthStateChange((ev, s) => {
        if (ev === "PASSWORD_RECOVERY") { recovering = true; signedIn(fromSupabase(s.user), () => screenNewPassword()); return; }
        if (ev === "SIGNED_IN" && s && !current && !recovering) signedIn(fromSupabase(s.user));
      });
    } else {
      const u = sess.get(DEMO_KEY);
      if (u && u.id) signedIn(u); else needSignIn();
    }
    document.querySelectorAll("[data-signout]").forEach(b => b.onclick = signOut);
    const pz = $("#pauseBtn"), pzc = $("#pauseConfirm");
    if (pz && pzc) { pz.onclick = () => { pzc.hidden = false; pz.hidden = true; }; $("#pauseNo").onclick = () => { pzc.hidden = true; pz.hidden = false; }; $("#pauseYes").onclick = async () => { $("#pauseYes").disabled = true; try { await pauseAccount(); } catch (e) { $("#pauseYes").disabled = false; alertBox("That didn't work. Check your connection and try again."); } }; }
  }
  const alertBox = m => { const e = $("#pauseErr"); if (e) { e.textContent = m; e.hidden = false; } };
  // ---- account details and password, for Settings ----
  // What Settings shows about the account: the email or phone, how the person signs in, and when they joined.
  async function accountInfo() {
    const base = { email: current?.email || null, phone: current?.phone || null, mode, methods: [], since: null, lastIn: null, canPassword: !!(current && current.email) };
    if (mode !== "supabase") { base.methods = [(store.get(PWS) || {})[current?.email] ? "password" : "code"]; return base; }
    try {
      const { data } = await client.auth.getUser(), u = data && data.user; if (!u) return base;
      const prov = (u.app_metadata && u.app_metadata.providers) || [u.app_metadata?.provider].filter(Boolean);
      return { ...base, email: u.email || base.email, phone: u.phone ? "+" + String(u.phone).replace(/^\+/, "") : base.phone, methods: prov, since: u.created_at || null, lastIn: u.last_sign_in_at || null, canPassword: !!u.email };
    } catch (e) { return base; }
  }
  // Set a new password (or a first one, for someone who signs in with Google or a code).
  // Returns { ok } or { error: "words to show" } or { needCode: true } when Supabase wants the code it just emailed.
  async function changePassword(pw, code) {
    const email = current?.email || "";
    if (!email) return { error: "Passwords work with an email address. Your account signs in with your phone number." };
    const bad = pwProblem(pw, email); if (bad) return { error: bad };
    if (mode !== "supabase") { await demoSetPw(email, pw); return { ok: true }; }
    const { error } = await client.auth.updateUser(code ? { password: pw, nonce: code.trim() } : { password: pw });
    if (!error) return { ok: true };
    const m = `${error.code || ""} ${error.message || ""}`;
    if (/reauthenticat/i.test(m)) { const r = await client.auth.reauthenticate(); return r.error ? { error: "We couldn't send you a code. Try again in a minute." } : { needCode: true }; }
    if (/same_password|different from the old/i.test(m)) return { error: "That's the password you have now. Choose a new one." };
    if (/weak_password|pwned|leaked/i.test(m)) return { error: "That password has appeared in a data breach somewhere, so it's easy to guess. Try three random words." };
    if (/nonce|otp|expired|invalid/i.test(m) && code) return { error: "That code didn't work. Check it, or ask for a new one." };
    return { error: "Your password didn't change. Check your connection and try again." };
  }

  // ---- 2-step verification ----
  const MFA_KEY = id => "shiftbook:mfa:" + id;                 // demo mode only: { secret, on, since } or { pending }
  const demoUser = () => sess.get(DEMO_KEY);
  async function mfaNeeded() {
    if (mode === "supabase") { const { data } = await client.auth.mfa.getAuthenticatorAssuranceLevel(); return !!data && data.nextLevel === "aal2" && data.currentLevel !== "aal2"; }
    const u = demoUser(), m = u && store.get(MFA_KEY(u.id));
    return !!(m && m.on && u.aal !== 2);
  }
  async function verifiedFactors() {
    const { data, error } = await client.auth.mfa.listFactors(); if (error) throw error;
    return (data.totp || []).filter(f => f.status === "verified");
  }
  // Checks a code against the account's authenticator(s). true, false, or throws { tooMany } when Supabase is slowing tries down.
  async function mfaCheck(code) {
    const t = String(code || "").replace(/\D/g, ""); if (t.length !== 6) return false;
    if (mode === "supabase") {
      for (const f of await verifiedFactors()) {
        const { error } = await client.auth.mfa.challengeAndVerify({ factorId: f.id, code: t });
        if (!error) return true;
        if (/rate|too many|429/i.test(`${error.status || ""} ${error.code || ""} ${error.message || ""}`)) throw { tooMany: true };
      }
      return false;
    }
    const u = demoUser(), m = u && store.get(MFA_KEY(u.id));
    if (!m || !m.on || !await window.SBTotp.check(m.secret, t)) return false;
    sess.set(DEMO_KEY, { ...u, aal: 2 }); return true;
  }
  const lostPhone = () => {
    const mail = CFG.supportEmail ? ` at <a href="mailto:${esc(CFG.supportEmail)}?subject=${encodeURIComponent("Shiftbuck: I can't get my 2-step code")}">${esc(CFG.supportEmail)}</a>` : "";
    return `If you added Shiftbuck to a second phone or a password manager, use the code from there. If not, ${mail ? "email WesByte Systems" + mail : "contact WesByte Systems"} from the email address on your account. Once we've checked it's you, we'll turn 2-step verification off so you can sign in.`;
  };
  async function demoCodeNow() { const u = demoUser(), m = u && store.get(MFA_KEY(u.id)); return m && (m.secret || m.pending) ? window.SBTotp.code(m.secret || m.pending) : ""; }
  function screenMfa(u, then) {
    document.body.classList.add("authing"); clearInterval(timer);
    const tc = document.querySelector('meta[name="theme-color"]'); if (tc) tc.content = "#FFFFFF";
    const box = $("#view-auth"); if (box) box.hidden = false;
    root().innerHTML = `
      <h2 class="obh">Enter the code from your authenticator app</h2>
      <p class="obsub">2-step verification is on for this account. Open your authenticator app and type the 6-digit code it shows for Shiftbuck.</p>
      ${mode === "demo" ? `<p class="authdemo">Demo mode: the code right now is <b class="num" id="mfaDemo"></b></p>` : ""}
      <form id="mfaForm" novalidate>
        <div class="field"><label for="mfaIn">6-digit code</label>
          <input id="mfaIn" class="codebox" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" placeholder="••••••"></div>
        <div class="banner bad" id="authErr" hidden></div>
        <button class="btn authbtn" type="submit" id="mfaGo">Continue</button>
      </form>
      <details class="mfahelp"><summary>Lost your phone, or no code?</summary><p class="obpriv">${lostPhone()}</p></details>
      <button type="button" class="linkback" id="mfaOut">Sign out</button>`;
    if (window.SBReveal) SBReveal();
    if (mode === "demo") { const show = async () => { const d = $("#mfaDemo"); if (d) d.textContent = await demoCodeNow(); else clearInterval(timer); }; show(); timer = setInterval(show, 5000); }
    const inp = $("#mfaIn");
    setTimeout(() => { if (document.body.contains(inp)) inp.focus(); }, 50);
    inp.oninput = () => { inp.value = inp.value.replace(/\D/g, "").slice(0, 6); err(""); if (inp.value.length === 6) $("#mfaForm").requestSubmit(); };
    $("#mfaOut").onclick = signOut;
    $("#mfaForm").onsubmit = async e => {
      e.preventDefault(); if (busy) return;
      if (inp.value.length !== 6) { err("Enter all 6 digits."); return; }
      setBusy(true, $("#mfaGo"));
      let ok = false;
      try { ok = await mfaCheck(inp.value); }
      catch (e2) { setBusy(false, $("#mfaGo")); err(e2 && e2.tooMany ? "Too many tries. Wait a minute, then try again." : "That didn't work. Check your connection and try again."); return; }
      setBusy(false, $("#mfaGo"));
      if (!ok) { err("That code didn't work. Use the newest code for Shiftbuck in your app: each one lasts 30 seconds."); inp.select(); return; }
      gating = false; clearInterval(timer);
      if (then) then(); else enterApp(u);
    };
  }
  // For Settings → Security. Turning on is two steps: start() gives a QR code and key for the app, finish() checks
  // the first code. Turning off needs a current code, so an unlocked phone left on a table isn't enough.
  const mfa = {
    async status() {
      if (mode === "supabase") { const v = await verifiedFactors(); return { on: v.length > 0, since: v[0] ? v[0].created_at : null }; }
      const u = demoUser(), m = u && store.get(MFA_KEY(u.id)); return { on: !!(m && m.on), since: m && m.since || null };
    },
    async start() {
      const account = current?.email || current?.phone || "account";
      if (mode === "supabase") {
        const { data: l } = await client.auth.mfa.listFactors();
        for (const f of (l && l.all) || []) if (f.status !== "verified") await client.auth.mfa.unenroll({ factorId: f.id }).catch(() => {}); // a set-up left half-done
        const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", issuer: "Shiftbuck", friendlyName: "Authenticator app " + Date.now().toString(36) });
        if (error) throw error;
        const qr = String(data.totp.qr_code || "").replace(/^data:image\/svg\+xml;utf-8,([\s\S]*)$/, (m, svg) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)); // raw SVG text breaks at its first "#"
        return { id: data.id, qr, secret: data.totp.secret, uri: data.totp.uri };
      }
      const u = demoUser(), secret = window.SBTotp.newSecret();
      store.set(MFA_KEY(u.id), { ...(store.get(MFA_KEY(u.id)) || {}), pending: secret });
      return { id: "demo", qr: "", secret, uri: window.SBTotp.uri(secret, account) };
    },
    async finish(id, code) {
      const t = String(code || "").replace(/\D/g, ""); if (t.length !== 6) return false;
      if (mode === "supabase") {
        const { error } = await client.auth.mfa.challengeAndVerify({ factorId: id, code: t });
        if (error && /rate|too many|429/i.test(`${error.status || ""} ${error.code || ""} ${error.message || ""}`)) throw { tooMany: true };
        return !error;
      }
      const u = demoUser(), m = store.get(MFA_KEY(u.id)) || {};
      if (!m.pending || !await window.SBTotp.check(m.pending, t)) return false;
      store.set(MFA_KEY(u.id), { secret: m.pending, on: true, since: new Date().toISOString() }); sess.set(DEMO_KEY, { ...u, aal: 2 }); return true;
    },
    async cancel(id) {
      if (mode === "supabase") { if (id) await client.auth.mfa.unenroll({ factorId: id }).catch(() => {}); return; }
      const u = demoUser(), m = store.get(MFA_KEY(u.id)) || {}; delete m.pending; store.set(MFA_KEY(u.id), m);
    },
    async off(code) {
      if (!await mfaCheck(code)) return false;
      if (mode === "supabase") { for (const f of await verifiedFactors()) { const { error } = await client.auth.mfa.unenroll({ factorId: f.id }); if (error) throw error; } return true; }
      store.del(MFA_KEY(demoUser().id)); return true;
    },
    demoCode: demoCodeNow,
    lostPhone
  };

  window.SBAuth = { mode, client, session: () => sessionP, signOut, signOutEverywhere, keepDays: KEEP_MS / 864e5, pauseAccount, deleteAccount, accountInfo, changePassword, mfa, get user() { return current; } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
