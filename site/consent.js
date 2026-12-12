/*
 * consent.js — the website's cookie banner and Google Tag Manager (GTM-K3BN86PJ), only after the person says yes.
 *
 * Website pages only (homepage, guides, care workers, warehouse, about, legal). The app (/app/) does NOT load GTM:
 * it shows people's pay and shifts, and any tag added in GTM could read the screen. The app keeps its own
 * consent-gated Google Analytics in app/src/analytics.js.
 *
 * Nothing is requested from Google until "Accept" is tapped. The choice is the same one the app uses
 * (localStorage "shiftbuck:analytics" = "yes" | "no", same site), so saying yes or no in one place counts in both.
 * "Cookie settings" in the footer reopens the banner; saying no after yes clears Google's cookies and reloads.
 *
 * Consent sent to Google: analytics allowed; advertising storage, ad user data and ad personalisation denied.
 * Ad pixels added in GTM must respect that until a separate marketing choice is added to the banner.
 * There's no <noscript> GTM iframe, because it would load Google before anyone has said yes.
 */
(function () {
  var GTM = "GTM-K3BN86PJ", KEY = "shiftbuck:analytics", loaded = false;
  var get = function () { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  var set = function (v) { try { localStorage.setItem(KEY, v); } catch (e) {} };

  function load() {
    if (loaded) return; loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    window.gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
    window.dataLayer.push({ "gtm.start": new Date().getTime(), event: "gtm.js" });
    var s = document.createElement("script"); s.async = true; s.src = "https://www.googletagmanager.com/gtm.js?id=" + GTM;
    document.head.appendChild(s);
  }
  function clearGoogleCookies() {
    var host = location.hostname, parts = host.split("."), domains = ["", host];
    for (var i = 1; i < parts.length - 1; i++) domains.push("." + parts.slice(i).join("."));
    document.cookie.split(";").forEach(function (c) {
      var name = c.split("=")[0].trim();
      if (!/^(_ga|_gid|_gcl)/.test(name)) return;
      domains.forEach(function (d) { document.cookie = name + "=; Max-Age=0; path=/" + (d ? "; domain=" + d : ""); });
    });
  }

  var banner;
  function build() {
    banner = document.createElement("section");
    banner.className = "sbconsent"; banner.setAttribute("aria-label", "Cookies"); banner.hidden = true;
    var p = document.createElement("p");
    p.appendChild(document.createTextNode("Can we count visits with Google Analytics? It helps us see which pages help people. No ads, and nothing from your account. "));
    var a = document.createElement("a"); a.href = "/cookies/"; a.textContent = "About cookies"; p.appendChild(a);
    var row = document.createElement("div"); row.className = "sbconsent-row";
    var no = document.createElement("button"); no.type = "button"; no.className = "sbconsent-no"; no.textContent = "No thanks";
    var yes = document.createElement("button"); yes.type = "button"; yes.className = "sbconsent-yes"; yes.textContent = "Accept";
    no.onclick = function () { choose(false); }; yes.onclick = function () { choose(true); };
    row.appendChild(no); row.appendChild(yes);
    banner.appendChild(p); banner.appendChild(row);
    document.body.appendChild(banner);
    // a "Cookie settings" link in every footer, to change your mind later
    Array.prototype.forEach.call(document.querySelectorAll("footer"), function (f) {
      if (f.querySelector("[data-cookie-settings]")) return;
      var b = document.createElement("button"); b.type = "button"; b.className = "sbconsent-link"; b.setAttribute("data-cookie-settings", "");
      b.textContent = "Cookie settings"; b.onclick = function () { show(true, true); };
      f.appendChild(b);
    });
  }
  function show(on, focus) { banner.hidden = !on; if (on && focus) banner.querySelector(".sbconsent-yes").focus(); }
  function choose(yes) {
    var was = get(); set(yes ? "yes" : "no"); show(false);
    if (yes) load();
    else if (was === "yes") { clearGoogleCookies(); location.reload(); }
  }
  function start() {
    build();
    var c = get();
    if (c === "yes") load(); else if (c !== "no") show(true);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
