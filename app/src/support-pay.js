/*
 * support-pay.js — "Support Shiftbuck" payments inside the page, with Stripe.
 *
 * Someone picks an amount, taps Apple Pay or Google Pay, and confirms in their phone's own payment sheet: the page never
 * changes. A device with neither wallet gets Stripe's card form in the same place. Stripe.js loads only when the sheet
 * opens, so nobody else's visit sends anything to Stripe.
 *
 * The browser never holds a secret. It sends just the amount to /api/support-intent (api/support-intent.js, a Vercel
 * function with STRIPE_SECRET_KEY), which creates the PaymentIntent and returns its client secret, and Stripe.js
 * confirms the payment with it. The amount the server charges is checked there too (£1 to £100).
 *
 * Elements is made in "deferred intent" mode: the wallet buttons show before any PaymentIntent exists, and one is
 * created only when someone confirms. Both sides allow card only (Apple Pay and Google Pay are cards), so they match.
 */
const STRIPE_JS = "https://js.stripe.com/v3/";
const MIN = 1, MAX = 100;
let stripeLoad = null;

function loadStripe(pk) {
  if (!stripeLoad) stripeLoad = new Promise((resolve, reject) => {
    const done = () => (window.Stripe ? resolve(window.Stripe(pk)) : reject(new Error("Stripe didn't load")));
    if (window.Stripe) return done();
    const s = document.createElement("script");
    s.src = STRIPE_JS; s.async = true; s.onload = done;
    s.onerror = () => { stripeLoad = null; s.remove(); reject(new Error("Stripe didn't load")); };
    document.head.appendChild(s);
  });
  return stripeLoad;
}

const money = p => "£" + (p % 100 ? (p / 100).toFixed(2) : String(p / 100));

/**
 * els: { box, amts, otherRow, other, wallet, cardBox, cardEl, cardGo, cardShow, msg }
 * opts: { pk, endpoint, amounts (pounds), start (pounds), returnUrl, onPaid(pence), dark() }
 */
export function createPay(els, opts) {
  const amounts = (opts.amounts && opts.amounts.length ? opts.amounts : [2, 3, 5, 10]).map(Number).filter(n => n >= MIN && n <= MAX);
  let pence = Math.round((amounts.includes(opts.start) ? opts.start : amounts[Math.min(1, amounts.length - 1)]) * 100);
  let stripe = null, elements = null, express = null, card = null, busy = false, mounted = false, other = false, theme = "";

  // ---- amount chips ----
  els.amts.innerHTML = amounts.map(a => `<button type="button" role="radio" data-amt="${a}">£${a}</button>`).join("") + `<button type="button" role="radio" data-amt="other">Other</button>`;
  const valid = () => pence >= MIN * 100 && pence <= MAX * 100;
  function paint() {
    els.amts.querySelectorAll("[data-amt]").forEach(b => {
      const on = b.dataset.amt === "other" ? other : !other && Number(b.dataset.amt) * 100 === pence;
      b.setAttribute("aria-checked", String(on)); b.tabIndex = on ? 0 : -1;
    });
    els.otherRow.hidden = !other;
    els.cardGo.textContent = valid() ? `Pay ${money(pence)}` : "Pay";
    els.cardGo.disabled = busy || !valid();
    els.box.classList.toggle("invalid", !valid());
  }
  function setPence(p) {
    pence = p; paint();
    if (elements && valid()) { try { elements.update({ amount: pence }); } catch (e) { } }
  }
  els.amts.addEventListener("click", e => {
    const b = e.target.closest("[data-amt]"); if (!b || busy) return;
    hideMsg();
    if (b.dataset.amt === "other") { other = true; paint(); readOther(); els.other.focus(); return; }
    other = false; setPence(Number(b.dataset.amt) * 100);
  });
  // arrow keys move between the chips, as in any radio group
  els.amts.addEventListener("keydown", e => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    const bs = [...els.amts.querySelectorAll("[data-amt]")], i = bs.indexOf(document.activeElement); if (i < 0) return;
    e.preventDefault(); const n = bs[(i + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) + bs.length) % bs.length]; n.focus(); n.click();
  });
  function readOther() {
    const v = parseFloat(String(els.other.value).replace(/[£,\s]/g, ""));
    setPence(isFinite(v) ? Math.round(v * 100) : 0);
  }
  els.other.addEventListener("input", readOther);
  els.other.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); if (!els.cardBox.hidden) els.cardGo.click(); } }); // Enter mustn't close the dialog

  // ---- messages ----
  function showMsg(t) { els.msg.textContent = t; els.msg.hidden = false; }
  function hideMsg() { els.msg.hidden = true; }
  function setBusy(b) { busy = b; els.box.classList.toggle("busy", b); paint(); }

  // ---- the payment itself, shared by the wallet buttons and the card form ----
  async function pay(walletEvent) {
    if (busy) return;
    if (!valid()) { const t = `Choose an amount from £${MIN} to £${MAX}.`; showMsg(t); if (walletEvent && walletEvent.paymentFailed) walletEvent.paymentFailed({ reason: "fail" }); return; }
    setBusy(true); hideMsg();
    const fail = t => { setBusy(false); showMsg(t); if (walletEvent && walletEvent.paymentFailed) walletEvent.paymentFailed({ reason: "fail" }); };
    try {
      const sub = await elements.submit();
      if (sub.error) return fail(sub.error.message || "Check the details and try again.");
      let r, j = {};
      try {
        r = await fetch(opts.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ amount: pence }) });
        j = await r.json().catch(() => ({}));
      } catch (e) { return fail("Shiftbuck couldn't reach the payment service. Check your connection and try again."); }
      if (!r.ok || !j.clientSecret) return fail(j.error || "The payment couldn't start. Try again in a moment.");
      const res = await stripe.confirmPayment({ elements, clientSecret: j.clientSecret, confirmParams: { return_url: opts.returnUrl }, redirect: "if_required" });
      if (res.error) return fail(res.error.message || "The payment didn't go through. Nothing was taken.");
      const st = res.paymentIntent && res.paymentIntent.status;
      if (st === "succeeded" || st === "processing") { setBusy(false); opts.onPaid(pence, st); }
      else fail("The payment didn't finish. Nothing was taken.");
    } catch (e) { fail("Something went wrong with the payment. Nothing was taken."); }
  }
  els.cardGo.addEventListener("click", () => pay(null));
  els.cardShow.addEventListener("click", () => { showCard(); els.cardShow.hidden = true; });

  function appearance() {
    const dark = opts.dark();
    return { theme: dark ? "night" : "stripe", variables: { colorPrimary: dark ? "#D2BDE2" : "#3E4095", borderRadius: "12px", fontSizeBase: "16px", spacingUnit: "4px" } };
  }
  function showCard() {
    els.cardBox.hidden = false;
    if (!card) { card = elements.create("payment", { layout: "tabs", wallets: { applePay: "never", googlePay: "never" } }); card.mount(els.cardEl); }
  }

  // ---- mount once, the first time the sheet opens ----
  async function mount() {
    paint();
    if (mounted) {
      const t = opts.dark() ? "dark" : "light"; // the theme may have changed since
      if (t !== theme && elements) { theme = t; elements.update({ appearance: appearance() }); }
      return;
    }
    mounted = true; theme = opts.dark() ? "dark" : "light";
    try { stripe = await loadStripe(opts.pk); }
    catch (e) { mounted = false; els.wallet.innerHTML = ""; els.wallet.removeAttribute("aria-busy"); showMsg("The payment form didn't load. Check your connection, then close this and try again."); return; }
    elements = stripe.elements({ mode: "payment", amount: valid() ? pence : 300, currency: "gbp", paymentMethodTypes: ["card"], appearance: appearance() });
    express = elements.create("expressCheckout", {
      paymentMethods: { applePay: "auto", googlePay: "auto", link: "never", paypal: "never", amazonPay: "never", klarna: "never" },
      buttonType: { applePay: "plain", googlePay: "plain" },
      buttonHeight: 48,
      layout: { maxColumns: 1, maxRows: 2, overflow: "never" }
    });
    let shown = false;
    express.on("ready", e => {
      els.wallet.removeAttribute("aria-busy"); const w = els.wallet.querySelector(".paywait"); if (w) w.remove();
      const ok = e && e.availablePaymentMethods && Object.values(e.availablePaymentMethods).some(Boolean);
      shown = !!ok;
      if (ok) { els.wallet.classList.add("has"); els.cardShow.hidden = false; }
      else { els.wallet.hidden = true; showCard(); }
    });
    express.on("click", e => { if (!valid()) { showMsg(`Choose an amount from £${MIN} to £${MAX}.`); e.reject && e.reject(); return; } hideMsg(); e.resolve(); });
    express.on("confirm", e => pay(e));
    express.on("loaderror", () => { if (!shown) { els.wallet.hidden = true; showCard(); } });
    express.mount(els.wallet);
  }

  return { open: mount, reset() { hideMsg(); setBusy(false); } };
}
