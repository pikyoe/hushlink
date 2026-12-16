import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPaymentLink, openPaymentLink, verifyClaim, assertDenomination,
} from "../src/crypto.mjs";

const RECIPIENT = "0x3753A30660746Ac16Bb389aE968168c7AB07eCb9";

test("roundtrip: holder of link sees recipient, amount, memo", async () => {
  const { fragment } = await createPaymentLink({
    recipient: RECIPIENT, amount: 0.1, memo: "invoice 42",
  });
  const opened = await openPaymentLink(fragment);
  assert.equal(opened.recipient, RECIPIENT);
  assert.equal(opened.amount, 0.1);
  assert.equal(opened.memo, "invoice 42");
});

test("public view leaks neither recipient nor amount nor memo", async () => {
  const { fragment, publicView } = await createPaymentLink({
    recipient: RECIPIENT, amount: 0.5, memo: "salary March",
  });
  const pub = JSON.stringify(publicView);
  assert.ok(!pub.includes(RECIPIENT));
  assert.ok(!pub.includes("0.5"));
  assert.ok(!pub.includes("salary"));
  // Ciphertext in fragment must not contain plaintext either.
  assert.ok(!fragment.includes(RECIPIENT));
  assert.ok(!fragment.includes("salary"));
});

test("commitment verifies against revealed claim secret only", async () => {
  const { fragment, commitment } = await createPaymentLink({ recipient: RECIPIENT, amount: 0.01 });
  const opened = await openPaymentLink(fragment);
  assert.equal(await verifyClaim(opened.claimSecret, commitment), true);
  const other = await createPaymentLink({ recipient: RECIPIENT, amount: 0.01 });
  const otherOpened = await openPaymentLink(other.fragment);
  assert.equal(await verifyClaim(otherOpened.claimSecret, commitment), false);
});

test("tampered ciphertext is rejected (AES-GCM auth)", async () => {
  const { fragment } = await createPaymentLink({ recipient: RECIPIENT, amount: 1 });
  const params = new URLSearchParams(fragment);
  const d = params.get("d");
  params.set("d", (d[0] === "A" ? "B" : "A") + d.slice(1));
  await assert.rejects(() => openPaymentLink(params.toString()));
});

test("expired link is rejected", async () => {
  const { fragment } = await createPaymentLink({
    recipient: RECIPIENT, amount: 0.05, expiresAt: Date.now() - 1000,
  });
  await assert.rejects(() => openPaymentLink(fragment), /expired/);
});

test("only fixed denominations allowed (breaks amount fingerprinting)", () => {
  for (const ok of [0.01, 0.05, 0.1, 0.5, 1]) assert.equal(assertDenomination(ok), ok);
  assert.throws(() => assertDenomination(0.123456));
  assert.throws(() => assertDenomination(2));
});

test("invalid recipient rejected", async () => {
  await assert.rejects(() => createPaymentLink({ recipient: "not-an-address", amount: 0.1 }));
});

test("two links for same payment are unlinkable (different commitment + ciphertext)", async () => {
  const a = await createPaymentLink({ recipient: RECIPIENT, amount: 0.1, memo: "x" });
  const b = await createPaymentLink({ recipient: RECIPIENT, amount: 0.1, memo: "x" });
  assert.notEqual(a.commitment, b.commitment);
  assert.notEqual(a.fragment, b.fragment);
});
