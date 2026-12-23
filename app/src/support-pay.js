/*
 * support-pay.js — "Support Shiftbuck" payments inside the page, with Paystack.
 *
 * Someone picks an amount and taps Pay. Paystack's own checkout opens over the page (card, and whatever else the
 * Paystack account has turned on), and closes when they've paid or cancelled. Paystack's script loads only when the
 * sheet opens, so nobody else's visit sends anything to Paystack.
 *
 * Only the public key (pk_...) is used: a tip unlocks nothing, so there's no server step. Card details stay inside
 * Paystack's checkout and never reach Shiftbuck. Paystack needs an email for every payment (it sends the receipt there):
 * the signed-in person's, or config.supportEmailFallback for someone who signed in with a phone number.
 *
 * Amounts are whole units of the currency (dollars, naira); Paystack takes them in the smallest unit (cents, kobo).
 */
const PAYSTACK_JS = "https://js.paystack.co/v2/inline.js";
const LIMITS = { USD: [1, 100], NGN: [500, 100000], GHS: [10, 1000], ZAR: [20, 2000], KES: [100, 10000] };
const SIGN = { USD: "$", NGN: "₦", GHS: "GH₵", ZAR: "R", KES: "KSh " };
let load = null;

function loadPaystack() {
  if (!load) load = new Promise((resolve, reject) => {
    const done = () => (window.PaystackPop ? resolve(window.PaystackPop) : reject(new Error("Paystack didn't load")));
    if (window.PaystackPop) return done();
    const s = document.createElement("script");
    s.src = PAYSTACK_JS; s.async = true; s.onload = done;
    s.onerror = () => { load = null; s.remove(); reject(new Error("Paystack didn't load")); };
    document.head.appendChild(s);
  });
  return load;
}

/** "$3", "$2.50", "₦1,000" — amount in whole units */
export function moneyIn(cur, n) {
  const s = SIGN[cur] || cur + " ";
  return s + (n % 1 ? n.toFixed(2) : n.toLocaleString("en-GB"));
}
export const limitsFor = cur => LIMITS[cur] || LIMITS.USD;

/**
 * els: { box, amts, otherRow, other, otherSign, otherHint, go, msg }
 * opts: { pk, currency, amounts (whole units), start, email(), away(on), onPaid(amount, reference) }
 *   away(true) moves the support sheet aside while Paystack's checkout is open (a modal <dialog> would sit above it and
 *   block it); away(false) brings it back.
 */
export function createPay(els, opts) {
  const cur = (opts.currency || "USD").toUpperCase(), [MIN, MAX] = limitsFor(cur);
  const fm = n => moneyIn(cur, n);
  const amounts = (opts.amounts && opts.amounts.length ? opts.amounts : [3, 5, 10, 20]).map(Number).filter(n => n >= MIN && n <= MAX);
  let amt = amounts.includes(opts.start) ? opts.start : amounts[Math.min(1, amounts.length - 1)];
  let busy = false, other = false;

  els.otherSign.textContent = (SIGN[cur] || cur).trim();
  els.otherHint.textContent = `${fm(MIN)} to ${fm(MAX)}`;
  els.other.placeholder = "e.g. " + String(cur === "USD" ? 4 : Math.round(MIN * 6 / 1000) * 1000 || MIN * 6);
  els.amts.innerHTML = amounts.map(a => `<button type="button" role="radio" data-amt="${a}">${fm(a)}</button>`).join("") + `<button type="button" role="radio" data-amt="other">Other</button>`;
  const valid = () => amt >= MIN && amt <= MAX && Math.round(amt * 100) === amt * 100;
  function paint() {
    els.amts.querySelectorAll("[data-amt]").forEach(b => {
      const on = b.dataset.amt === "other" ? other : !other && Number(b.dataset.amt) === amt;
      b.setAttribute("aria-checked", String(on)); b.tabIndex = on ? 0 : -1;
    });
    els.otherRow.hidden = !other;
    els.go.textContent = valid() ? `Pay ${fm(amt)}` : "Pay";
    els.go.disabled = busy || !valid();
    els.box.classList.toggle("invalid", !valid());
  }
  els.amts.addEventListener("click", e => {
    const b = e.target.closest("[data-amt]"); if (!b || busy) return;
    hideMsg();
    if (b.dataset.amt === "other") { other = true; readOther(); els.other.focus(); return; }
    other = false; amt = Number(b.dataset.amt); paint();
  });
  // arrow keys move between the chips, as in any radio group
  els.amts.addEventListener("keydown", e => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    const bs = [...els.amts.querySelectorAll("[data-amt]")], i = bs.indexOf(document.activeElement); if (i < 0) return;
    e.preventDefault(); const n = bs[(i + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) + bs.length) % bs.length]; n.focus(); n.click();
  });
  function readOther() {
    const v = parseFloat(String(els.other.value).replace(/[^\d.]/g, ""));
    amt = isFinite(v) ? Math.round(v * 100) / 100 : 0; paint();
  }
  els.other.addEventListener("input", readOther);
  els.other.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); els.go.click(); } }); // Enter mustn't close the dialog

  function showMsg(t) { els.msg.textContent = t; els.msg.hidden = false; }
  function hideMsg() { els.msg.hidden = true; }
  function setBusy(b) { busy = b; els.box.classList.toggle("busy", b); paint(); }

  async function pay() {
    if (busy) return;
    if (!valid()) return showMsg(`Choose an amount from ${fm(MIN)} to ${fm(MAX)}.`);
    setBusy(true); hideMsg();
    let Pop;
    try { Pop = await loadPaystack(); }
    catch (e) { setBusy(false); return showMsg("The payment form didn't load. Check your connection and try again."); }
    const paying = amt, back = () => { setBusy(false); opts.away(false); };
    try {
      opts.away(true);
      new Pop().newTransaction({
        key: opts.pk, email: opts.email(), amount: Math.round(paying * 100), currency: cur,
        metadata: { source: "shiftbuck-app", custom_fields: [{ display_name: "For", variable_name: "for", value: "Support Shiftbuck" }] },
        onSuccess: tx => { back(); opts.onPaid(paying, tx && tx.reference); },
        onCancel: back,
        onError: err => {
          back();
          const m = String(err && err.message || "");
          showMsg(/currency/i.test(m) ? `Payments in ${cur} aren't turned on yet. Nothing was taken.` : "The payment couldn't start. Nothing was taken. Try again in a moment.");
        }
      });
    } catch (e) { back(); showMsg("Something went wrong with the payment. Nothing was taken."); }
  }
  els.go.addEventListener("click", pay);

  return { open() { paint(); loadPaystack().catch(() => { }); }, reset() { hideMsg(); setBusy(false); } };
}
