/*
 * analytics.js — Google Analytics (G-LKRQBCE20K) and Microsoft Clarity (zf9j8mgk7b), only after the person says yes.
 *
 * Nothing is requested from Google or Microsoft until "Accept" is tapped on the cookie banner. The choice is kept in
 * this browser (shiftbuck:analytics = "yes" | "no") and can be changed any time from "Cookie settings"
 * in the footer. Saying no after yes clears Google's cookies and reloads the page.
 *
 * What's sent: page visits only. No user id, no shifts, pay or account details, and Google's advertising
 * features (signals, ad personalisation, ad storage) stay off. The address sent to Google is the page
 * without its #hash or query string, because sign-in and password-reset links carry private codes there;
 * only ad campaign tags (utm_*, gclid) are kept so you can see which ads bring people in.
 *
 * App events (window.sbTrack / window.sbScreen, called from app.js): which screen is open (Overview, Log a shift,
 * Stats…) and that something happened: signed up, logged a shift, booked holiday, checked a payslip, set a budget,
 * exported a timesheet. Only the kind of thing, never the content: no amounts, dates, times, names or notes.
 * Before consent (or after "No thanks") these do nothing.
 *
 * Clarity records clicks, taps and scrolling to show where people get stuck. Every bit of text on every screen
 * is masked (data-clarity-mask on <body>), so recordings show the layout and taps but never pay, payslips,
 * messages, names or anything typed. Its advertising use is switched off with Clarity's consent signal.
 */
(function () {
  var ID = "G-LKRQBCE20K", CLARITY = "zf9j8mgk7b", KEY = "shiftbuck:analytics";
  var get = function () { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  var set = function (v) { try { localStorage.setItem(KEY, v); } catch (e) {} };
  var $ = function (id) { return document.getElementById(id); };
  var loaded = false, lastScreen = "";
  // safe to call any time: they only send once the person has said yes
  window.sbTrack = function (name, params) { if (loaded && window.gtag) window.gtag("event", name, params || {}); };
  window.sbScreen = function (screen) {
    if (!screen || screen === lastScreen) return; lastScreen = screen;
    if (loaded && window.gtag) window.gtag("event", "page_view", { page_title: "App: " + screen, page_location: location.origin + "/app/" + screen });
  };

  function safeUrl() {
    var keep = [];
    new URLSearchParams(location.search).forEach(function (v, k) { if (/^utm_|^gclid$/.test(k)) keep.push(encodeURIComponent(k) + "=" + encodeURIComponent(v)); });
    return location.origin + location.pathname + (keep.length ? "?" + keep.join("&") : "");
  }
  function load() {
    if (loaded) return; loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
    window.gtag("js", new Date());
    window.gtag("config", ID, { page_location: safeUrl(), page_referrer: document.referrer ? document.referrer.split(/[?#]/)[0] : undefined,
      allow_google_signals: false, allow_ad_personalization_signals: false });
    var s = document.createElement("script"); s.async = true; s.src = "https://www.googletagmanager.com/gtag/js?id=" + ID;
    document.head.appendChild(s);
    loadClarity();
  }
  function loadClarity() {
    if (document.body) document.body.setAttribute("data-clarity-mask", "True");
    window.clarity = window.clarity || function () { (window.clarity.q = window.clarity.q || []).push(arguments); };
    window.clarity("consentv2", { ad_Storage: "denied", analytics_Storage: "granted" });
    var c = document.createElement("script"); c.async = true; c.src = "https://www.clarity.ms/tag/" + CLARITY;
    document.head.appendChild(c);
  }
  function clearGoogleCookies() {
    var host = location.hostname, parts = host.split("."), domains = ["", host];
    for (var i = 1; i < parts.length - 1; i++) domains.push("." + parts.slice(i).join("."));
    document.cookie.split(";").forEach(function (c) {
      var name = c.split("=")[0].trim();
      if (!/^(_ga|_clck|_clsk)/.test(name)) return;
      domains.forEach(function (d) { document.cookie = name + "=; Max-Age=0; path=/" + (d ? "; domain=" + d : ""); });
    });
  }
  // focus moves to the banner only when someone opens it from "Cookie settings", never on page load
  function show(on, focus) { var b = $("consent"); if (b) b.hidden = !on; if (on && focus && $("consentYes")) $("consentYes").focus(); }
  function choose(yes) {
    var was = get(); set(yes ? "yes" : "no"); show(false);
    if (yes) load();
    else if (was === "yes") { clearGoogleCookies(); location.reload(); }
  }
  function start() {
    if ($("consentYes")) $("consentYes").onclick = function () { choose(true); };
    if ($("consentNo")) $("consentNo").onclick = function () { choose(false); };
    Array.prototype.forEach.call(document.querySelectorAll("#cookieSettings,[data-cookie-settings]"), function (cs) { cs.onclick = function () { show(true, true); }; });
    var c = get();
    if (c === "yes") load(); else if (c !== "no") show(true);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
