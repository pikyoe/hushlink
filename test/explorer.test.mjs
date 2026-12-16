import { test } from "node:test";
import assert from "node:assert/strict";
import {
  explorerView, buildReceipt, receiptText, shortCommitment,
  statusFromDeposit, decodeDepositResult, checkOnChain,
} from "../src/explorer.mjs";
import { createPaymentLink, openPaymentLink } from "../src/crypto.mjs";

const RECIPIENT = "0x3753A30660746Ac16Bb389aE968168c7AB07eCb9";
const COMMITMENT = "0x" + "ab".repeat(32);

test("explorer view: public shows commitment + denomination, private hides recipient/memo/secret", () => {
  const view = explorerView({ commitment: COMMITMENT, denomination: 0.1, status: "created", expiresAt: 1893456000000 });
  const pub = JSON.stringify(view.public);
  assert.ok(pub.includes(COMMITMENT));
  assert.ok(pub.includes("0.1 tBNB"));
  const priv = JSON.stringify(view.private);
  assert.ok(!priv.includes(RECIPIENT));
  for (const row of view.private) assert.equal(row.value, "hidden");
});

test("receipt contains only chosen fields", () => {
  const receipt = buildReceipt(
    { commitment: COMMITMENT, denomination: 0.5, status: "created", expiresAt: 1893456000000 },
    { status: true, denomination: true },
  );
  assert.equal(receipt.status, "created");
  assert.equal(receipt.denomination, "0.5 tBNB");
  assert.equal(receipt.commitment, undefined);
  assert.equal(receipt.expiry, undefined);
  assert.equal(receipt.contract, undefined);
});

test("receipt never contains secret, recipient, or memo — even if passed in", async () => {
  const { fragment, commitment } = await createPaymentLink({
    recipient: RECIPIENT, amount: 0.1, memo: "salary March",
  });
  const opened = await openPaymentLink(fragment);
  const receipt = buildReceipt(
    {
      commitment, denomination: 0.1, status: "created", expiresAt: null,
      recipient: RECIPIENT, memo: "salary March", claimSecret: opened.claimSecret, fragment,
    },
    { status: true, denomination: true, expiry: true, commitment: true, contract: true, chain: true },
  );
  const blob = JSON.stringify(receipt) + receiptText(receipt);
  assert.ok(!blob.includes(RECIPIENT));
  assert.ok(!blob.includes("salary"));
  assert.ok(!blob.includes(opened.claimSecret));
  assert.ok(!blob.includes(fragment));
  // Commitment is shortened, not the full hash.
  assert.ok(!blob.includes(commitment));
  assert.ok(blob.includes(shortCommitment(commitment)));
});

test("status derivation from deposit tuple", () => {
  const base = { amountWei: 100000000000000000n, claimed: false, refunded: false, refundAfter: 2000000000 };
  assert.equal(statusFromDeposit({ ...base, amountWei: 0n }), "not-found");
  assert.equal(statusFromDeposit({ ...base, claimed: true }), "claimed");
  assert.equal(statusFromDeposit({ ...base, refunded: true }), "refunded");
  assert.equal(statusFromDeposit(base, 1000), "deposited");
  assert.equal(statusFromDeposit(base, 2000000000 * 1000), "refundable");
});

test("decodeDepositResult parses the 5-word tuple", () => {
  const word = (hex) => hex.padStart(64, "0");
  const hex = "0x" + [
    word((100000000000000000n).toString(16)),
    word("1"),
    word("0"),
    word(RECIPIENT.slice(2).toLowerCase()),
    word((2000000000).toString(16)),
  ].join("");
  const d = decodeDepositResult(hex);
  assert.equal(d.amountWei, 100000000000000000n);
  assert.equal(d.claimed, true);
  assert.equal(d.refunded, false);
  assert.equal(d.depositor, RECIPIENT.toLowerCase());
  assert.equal(d.refundAfter, 2000000000);
});

test("checkOnChain is read-only eth_call to the escrow contract", async () => {
  let sent = null;
  const word = (hex) => hex.padStart(64, "0");
  const result = "0x" + [word("0"), word("0"), word("0"), word("0"), word("0")].join("");
  const fakeFetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    return { json: async () => ({ result }) };
  };
  const { status } = await checkOnChain(COMMITMENT, fakeFetch);
  assert.equal(status, "not-found");
  assert.equal(sent.body.method, "eth_call");
  assert.equal(sent.body.params[0].to, "0x4fb0e1096d11b924aba6cf15f43d95ea1b44639d");
  assert.ok(sent.body.params[0].data.startsWith("0x3d4dff7b"));
  assert.ok(sent.body.params[0].data.endsWith("ab".repeat(32)));
});
