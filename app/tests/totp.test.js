// src/totp.js: the authenticator-app codes demo mode uses for 2-step verification.
import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto; // browsers and newer Node have it built in
await import("../src/totp.js");
const T = globalThis.SBTotp;
const RFC = T.b32encode(new TextEncoder().encode("12345678901234567890")); // the RFC 6238 test key

test("matches the RFC 6238 SHA-1 test values", async () => {
  for (const [s, want] of [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]])
    assert.equal(await T.code(RFC, s * 1000, 8), want, String(s));
});

test("6-digit codes, accepted one 30-second step either side and no further", async () => {
  const now = 1_800_000_000_000, c = await T.code(RFC, now);
  assert.match(c, /^\d{6}$/);
  assert.equal(await T.check(RFC, c, now), true);
  assert.equal(await T.check(RFC, c, now + 30_000), true);
  assert.equal(await T.check(RFC, c, now - 30_000), true);
  assert.equal(await T.check(RFC, c, now + 95_000), false);
  assert.equal(await T.check(RFC, "12345", now), false);
  assert.equal(await T.check(RFC, "", now), false);
});

test("a new key is 160 bits of base32 and round-trips", () => {
  const s = T.newSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(T.b32decode(s).length, 20);
  assert.equal(T.b32encode(T.b32decode(s)), s);
  assert.notEqual(T.newSecret(), s);
});

test("the setup link names Shiftbuck and the account", () => {
  const u = T.uri("ABC", "sam@example.com");
  assert.equal(u, "otpauth://totp/Shiftbuck:sam%40example.com?secret=ABC&issuer=Shiftbuck&algorithm=SHA1&digits=6&period=30");
});
