// Internal audit hardening tests (16 Dec 2026, Path B maturation).
// Each test reproduces a real bug found in the audit before the fix.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createPaymentLink, openPaymentLink, toBase64Url,
} from "../src/crypto.mjs";
import { explorerView, buildReceipt, receiptText, amountMatchesLink, checkOnChain } from "../src/explorer.mjs";
import { sendClaim, sendDeposit, encodeReveal, encodeDeposit, refundDelayForExpiry } from "../src/wallet.mjs";

const RECIPIENT = "0x1111111111111111111111111111111111111111";
const ZERO = "0x0000000000000000000000000000000000000000";
const COMMITMENT = "0x" + "ab".repeat(32);

function mockProvider() {
  const calls = [];
  return {
    calls,
    async request({ method }) {
      calls.push(method);
      if (method === "eth_chainId") return "0x61";
      if (method === "eth_sendTransaction") return "0x" + "cd".repeat(32);
      if (method === "eth_getTransactionReceipt") return { status: "0x1" };
      throw new Error("unexpected " + method);
    },
  };
}

test("audit: invalid status must be rejected BEFORE any transaction is sent", async () => {
  const p = mockProvider();
  await assert.rejects(
    sendClaim(p, { from: RECIPIENT, claimSecret: new Uint8Array(32), recipient: RECIPIENT, status: "created" }),
    /Cannot claim/,
  );
  assert.ok(!p.calls.includes("eth_sendTransaction"), "no tx may be sent for an invalid status move");
  const p2 = mockProvider();
  await assert.rejects(
    sendDeposit(p2, { from: RECIPIENT, commitment: COMMITMENT, denomination: 0.1, refundDelaySec: 60, status: "deposited" }),
    /Cannot deposit/,
  );
  assert.ok(!p2.calls.includes("eth_sendTransaction"));
});

test("audit: zero address is rejected as recipient everywhere", async () => {
  await assert.rejects(createPaymentLink({ recipient: ZERO, amount: 0.1 }), /zero/i);
  assert.throws(() => encodeReveal(new Uint8Array(32), ZERO), /zero/i);
});

test("audit: crafted link payloads are validated on open", async () => {
  // Attacker encrypts arbitrary JSON with their own key: bad recipient,
  // non-denomination amount, short claim secret must all be rejected.
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  async function craft(data) {
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, aes, new TextEncoder().encode(JSON.stringify(data)),
    ));
    return `k=${toBase64Url(key)}&iv=${toBase64Url(iv)}&d=${toBase64Url(cipher)}`;
  }
  const base = { v: 1, recipient: RECIPIENT, amount: 0.1, token: "tBNB", memo: "x", expiresAt: null, claimSecret: toBase64Url(new Uint8Array(32)) };
  await assert.rejects(openPaymentLink(await craft({ ...base, recipient: "not-an-address" })), /recipient/i);
  await assert.rejects(openPaymentLink(await craft({ ...base, recipient: ZERO })), /zero/i);
  await assert.rejects(openPaymentLink(await craft({ ...base, amount: 0.07 })), /denomination/i);
  await assert.rejects(openPaymentLink(await craft({ ...base, claimSecret: toBase64Url(new Uint8Array(4)) })), /secret/i);
  await assert.rejects(openPaymentLink(await craft({ ...base, memo: 42 })), /memo/i);
  const ok = await openPaymentLink(await craft(base));
  assert.equal(ok.amount, 0.1);
});

test("audit: create rejects oversized memo", async () => {
  await assert.rejects(
    createPaymentLink({ recipient: RECIPIENT, amount: 0.1, memo: "x".repeat(501) }), /memo/i);
});

test("audit: on-chain amount must match the amount promised in the link", () => {
  // Sender deposits 0.01 but the link promises 1 tBNB: claim UI must warn.
  assert.equal(amountMatchesLink({ amountWei: 10000000000000000n }, 0.01), true);
  assert.equal(amountMatchesLink({ amountWei: 10000000000000000n }, 1), false);
  assert.equal(amountMatchesLink({ amountWei: 0n }, 0.01), false);
});

test("audit: explorer/receipt reject injected status and denomination strings", () => {
  assert.throws(() => explorerView({ commitment: COMMITMENT, denomination: "<img src=x onerror=alert(1)>", status: "created" }), /denomination/i);
  assert.throws(() => explorerView({ commitment: COMMITMENT, denomination: 0.1, status: "created\nstatus: claimed" }), /status/i);
  assert.throws(() => buildReceipt({ commitment: COMMITMENT, denomination: 0.1, status: "x\namount: 999" }, { status: true }), /status/i);
  const r = buildReceipt({ commitment: COMMITMENT, denomination: 0.1, status: "deposited" }, { status: true, denomination: true });
  assert.ok(!receiptText(r).includes("\namount:"));
});

test("audit: refund delay has a grace period after link expiry (claim/refund race)", () => {
  // Refund must not open the same second the link expires, or the depositor
  // can front-run a pending claim. 1h grace; no-expiry stays 7 days.
  assert.equal(refundDelayForExpiry(3600_000), 3600 + 3600);
  assert.equal(refundDelayForExpiry(null), 604800);
  assert.throws(() => encodeDeposit(COMMITMENT, 1.5), /integer|delay/i);
});

test("audit: checkOnChain surfaces HTTP and malformed RPC responses honestly", async () => {
  await assert.rejects(
    checkOnChain(COMMITMENT, async () => ({ ok: false, status: 502, json: async () => ({}) })),
    /502|RPC/i,
  );
  await assert.rejects(
    checkOnChain(COMMITMENT, async () => ({ ok: true, status: 200, json: async () => ({ result: "0x1234" }) })),
    /deposits|unexpected/i,
  );
});

test("audit: app.js renders explorer rows without innerHTML and clears the fragment", async () => {
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(!app.includes("innerHTML"), "explorer rows must be built with textContent, not innerHTML");
  assert.ok(app.includes("replaceState"), "opened fragment must be cleared from the URL/history");
  assert.ok(app.includes("amountMatchesLink"), "claim flow must compare on-chain amount with the link");
});

test("audit: public/crypto.mjs copy must not drift from src/crypto.mjs", async () => {
  const [src, pub] = await Promise.all([
    readFile(new URL("../src/crypto.mjs", import.meta.url), "utf8"),
    readFile(new URL("../public/crypto.mjs", import.meta.url), "utf8"),
  ]);
  assert.equal(pub, src, "demo bundle imports public/crypto.mjs; keep it identical to src");
});
