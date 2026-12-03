// api/support-intent.js: the server side of "Support Shiftbuck" payments, with Stripe's API faked.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const handler = require("../../api/support-intent.js");

let calls, realFetch, ipN = 0;
function res() {
  const r = { code: 0, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = c => { r.code = c; return r; };
  r.json = b => { r.body = b; return r; };
  return r;
}
const req = (body, extra = {}) => ({ method: "POST", body, headers: { host: "shiftbuck.com", origin: "https://shiftbuck.com", "x-forwarded-for": "10.0.0." + ++ipN, ...extra.headers }, ...extra.req });

beforeEach(() => {
  calls = []; realFetch = global.fetch; process.env.STRIPE_SECRET_KEY = "sk_test_x"; delete process.env.SUPPORT_ORIGINS;
  global.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ client_secret: "pi_1_secret_2" }) }; };
});
afterEach(() => { global.fetch = realFetch; });

test("creates a card-only GBP PaymentIntent for the amount in pence", async () => {
  const r = res(); await handler(req({ amount: 300 }), r);
  assert.equal(r.code, 200); assert.equal(r.body.clientSecret, "pi_1_secret_2");
  assert.equal(calls.length, 1); assert.equal(calls[0].url, "https://api.stripe.com/v1/payment_intents");
  const f = calls[0].init.body;
  assert.equal(f.get("amount"), "300"); assert.equal(f.get("currency"), "gbp"); assert.deepEqual(f.getAll("payment_method_types[]"), ["card"]);
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk_test_x");
});

test("a JSON string body works too", async () => {
  const r = res(); await handler(req(JSON.stringify({ amount: 500 })), r);
  assert.equal(r.code, 200); assert.equal(calls[0].init.body.get("amount"), "500");
});

test("refuses amounts outside £1 to £100, and fractions of a penny", async () => {
  for (const amount of [99, 10001, 0, -300, 250.5, "abc", null]) {
    const r = res(); await handler(req({ amount }), r);
    assert.equal(r.code, 400, String(amount));
  }
  assert.equal(calls.length, 0);
});

test("only POST, only from Shiftbuck's own site (or a listed one)", async () => {
  let r = res(); await handler(req({ amount: 300 }, { req: { method: "GET" } }), r); assert.equal(r.code, 405);
  r = res(); await handler(req({ amount: 300 }, { headers: { origin: "https://evil.example" } }), r); assert.equal(r.code, 403);
  process.env.SUPPORT_ORIGINS = "https://preview.example";
  r = res(); await handler(req({ amount: 300 }, { headers: { origin: "https://preview.example" } }), r); assert.equal(r.code, 200);
});

test("without a secret key it says payments aren't set up", async () => {
  delete process.env.STRIPE_SECRET_KEY;
  const r = res(); await handler(req({ amount: 300 }), r);
  assert.equal(r.code, 503); assert.equal(calls.length, 0);
});

test("a Stripe error becomes a plain message, never Stripe's details", async () => {
  global.fetch = async () => ({ ok: false, status: 402, json: async () => ({ error: { type: "invalid_request_error", message: "secret internals" } }) });
  const orig = console.error; console.error = () => { };
  const r = res(); await handler(req({ amount: 300 }), r);
  console.error = orig;
  assert.equal(r.code, 502); assert.ok(!JSON.stringify(r.body).includes("secret internals"));
});

test("slows down repeated calls from one address", async () => {
  let last;
  for (let i = 0; i < 10; i++) { last = res(); await handler(req({ amount: 300 }, { headers: { "x-forwarded-for": "9.9.9.9" } }), last); }
  assert.equal(last.code, 429);
});
