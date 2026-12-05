/*
 * totp.js — authenticator-app codes (RFC 6238 TOTP: HMAC-SHA1, 6 digits, 30 seconds), for 2-step verification
 * in DEMO MODE only. With Supabase, Supabase makes and checks the codes; this file isn't used for that.
 * It lets the whole 2-step journey be tried, and tested, without a backend.
 *
 * window.SBTotp = { newSecret(), code(secret, ms?, digits?), check(secret, token, ms?), uri(secret, account), b32encode, b32decode }
 */
(function (g) {
  const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", STEP = 30;
  function b32encode(bytes) {
    let bits = 0, v = 0, out = "";
    for (const b of bytes) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } }
    if (bits > 0) out += B32[(v << (5 - bits)) & 31];
    return out;
  }
  function b32decode(s) {
    let bits = 0, v = 0; const out = [];
    for (const c of String(s).toUpperCase().replace(/[^A-Z2-7]/g, "")) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
    return new Uint8Array(out);
  }
  const newSecret = () => b32encode(g.crypto.getRandomValues(new Uint8Array(20)));
  async function code(secret, ms = Date.now(), digits = 6) {
    const counter = Math.floor(ms / 1000 / STEP), msg = new Uint8Array(8);
    for (let i = 7, c = counter; i >= 0; i--, c = Math.floor(c / 256)) msg[i] = c & 255;
    const key = await g.crypto.subtle.importKey("raw", b32decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const h = new Uint8Array(await g.crypto.subtle.sign("HMAC", key, msg)), o = h[h.length - 1] & 15;
    const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(n % 10 ** digits).padStart(digits, "0");
  }
  // one step either side, so a phone clock a few seconds out still works
  async function check(secret, token, ms = Date.now()) {
    const t = String(token || "").replace(/\D/g, ""); if (t.length !== 6) return false;
    for (const d of [0, -1, 1]) if (await code(secret, ms + d * STEP * 1000) === t) return true;
    return false;
  }
  const uri = (secret, account) => `otpauth://totp/Shiftbuck:${encodeURIComponent(account || "account")}?secret=${secret}&issuer=Shiftbuck&algorithm=SHA1&digits=6&period=${STEP}`;
  g.SBTotp = { newSecret, code, check, uri, b32encode, b32decode };
})(typeof window !== "undefined" ? window : globalThis);
