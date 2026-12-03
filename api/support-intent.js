/*
 * POST /api/support-intent   { "amount": 300 }   ->   { "clientSecret": "pi_..._secret_..." }
 *
 * Starts a one-off "Support Shiftbuck" payment: creates a Stripe PaymentIntent for the amount (in pence) and returns its
 * client secret, which app/src/support-pay.js uses to confirm the payment with Apple Pay, Google Pay or a card.
 *
 * Vercel runs this file as a serverless function. It needs one environment variable, set in Vercel → Project →
 * Settings → Environment Variables (never in the code or in app/src/config.js):
 *   STRIPE_SECRET_KEY   sk_live_... for production, sk_test_... for preview deployments
 * Optional:
 *   SUPPORT_ORIGINS     extra sites allowed to call this, comma-separated (the site's own address is always allowed)
 *
 * The browser decides nothing but the amount, and that is checked here: whole pence, £1 to £100, pounds sterling,
 * card only (Apple Pay and Google Pay are cards), matching the Elements set-up in support-pay.js.
 */
const MIN = 100, MAX = 10000;
const WINDOW = 60 * 1000, LIMIT = 8;
const hits = new Map(); // a light per-instance brake on repeated calls from one address; Stripe Radar does the real fraud checks

function sameSite(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // a same-origin fetch may leave it out; the browser always sends it cross-site
  let host = "";
  try { host = new URL(origin).host; } catch (e) { return false; }
  if (host === req.headers.host) return true;
  return String(process.env.SUPPORT_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean).includes(origin);
}

function tooMany(req) {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown", now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < WINDOW);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > LIMIT;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Use POST." }); }
  if (!sameSite(req)) return res.status(403).json({ error: "Payments can only start from Shiftbuck." });
  if (tooMany(req)) return res.status(429).json({ error: "Too many tries. Wait a minute, then try again." });
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return res.status(503).json({ error: "Payments aren't set up yet." });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const amount = Number(body && body.amount);
  if (!Number.isInteger(amount) || amount < MIN || amount > MAX) return res.status(400).json({ error: "Choose an amount from £1 to £100." });

  const form = new URLSearchParams();
  form.set("amount", String(amount));
  form.set("currency", "gbp");
  form.append("payment_method_types[]", "card");
  form.set("description", "Support Shiftbuck");
  form.set("metadata[source]", "shiftbuck-app");

  try {
    const r = await fetch("https://api.stripe.com/v1/payment_intents", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/x-www-form-urlencoded" },
      body: form
    });
    const j = await r.json();
    if (!r.ok || !j.client_secret) {
      console.error("support-intent: Stripe refused", j && j.error ? `${j.error.type} ${j.error.code || ""}` : r.status);
      return res.status(502).json({ error: "The payment couldn't start. Try again in a moment." });
    }
    return res.status(200).json({ clientSecret: j.client_secret });
  } catch (e) {
    console.error("support-intent: Stripe unreachable", e && e.message);
    return res.status(502).json({ error: "The payment couldn't start. Try again in a moment." });
  }
};
