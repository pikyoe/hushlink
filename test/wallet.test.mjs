import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BSC_TESTNET, SELECTORS, denominationWei,
  encodeDeposit, encodeCommit, encodeReveal, computeCommitHash, encodeRefund,
  connectWallet, ensureTestnet, sendDeposit, sendClaim, sendRefund,
  nextStatus, friendlyWalletError, explorerTxUrl, shortAddress,
} from "../src/wallet.mjs";
import { ESCROW_CONTRACT } from "../src/explorer.mjs";
import { createPaymentLink, openPaymentLink, fromBase64Url, commitmentFor } from "../src/crypto.mjs";

const SENDER = "0x1111111111111111111111111111111111111111";
const RECIPIENT = "0x3753A30660746Ac16Bb389aE968168c7AB07eCb9";
const COMMITMENT = "0x" + "ab".repeat(32);
const SECRET = new Uint8Array(32).fill(7);
const HASH = "0x" + "cd".repeat(32);
const noSleep = async () => {};

// Mock EIP-1193 provider: records every request, answers from a script.
function mockProvider(handlers) {
  const calls = [];
  return {
    calls,
    async request({ method, params }) {
      calls.push({ method, params });
      const handler = handlers[method];
      if (!handler) throw new Error(`unexpected method ${method}`);
      return typeof handler === "function" ? handler(params, calls) : handler;
    },
  };
}

test("calldata encoding matches the contract ABI exactly", () => {
  const deposit = encodeDeposit(COMMITMENT, 604800);
  assert.ok(deposit.startsWith(SELECTORS.deposit));
  assert.equal(deposit.length, 2 + 8 + 64 + 64);
  assert.ok(deposit.includes("ab".repeat(32)));
  assert.ok(deposit.endsWith((604800).toString(16).padStart(64, "0")));

  const reveal = encodeReveal(SECRET, RECIPIENT);
  assert.ok(reveal.startsWith(SELECTORS.reveal));
  assert.ok(reveal.includes("07".repeat(32)));
  assert.ok(reveal.endsWith(RECIPIENT.slice(2).toLowerCase().padStart(64, "0")));

  // Commit hash known vector, cross-checked with cast:
  // keccak256(abi.encode(0x11..11, 0x2222..2222, escrow v2, 97))
  const commitHash = computeCommitHash(
    new Uint8Array(32).fill(0x11),
    "0x2222222222222222222222222222222222222222",
  );
  assert.equal(commitHash, "0xccf885182b393ae7570992436dcc323f3934761c02da1d4619a1e51de4252c6d");
  assert.equal(encodeCommit(commitHash), SELECTORS.commit + commitHash.slice(2));
  // Recipient is bound: a different recipient gives a different hash.
  assert.notEqual(computeCommitHash(SECRET, RECIPIENT), computeCommitHash(SECRET, SENDER));

  const refund = encodeRefund(COMMITMENT);
  assert.equal(refund, SELECTORS.refund + "ab".repeat(32));

  assert.throws(() => encodeDeposit("0x1234", 1), /32-byte/);
  assert.throws(() => encodeReveal(SECRET, "not-an-address"), /EVM address/);
});

test("denomination wei is exact, no float drift", () => {
  assert.equal(denominationWei(0.01), 10000000000000000n);
  assert.equal(denominationWei(0.1), 100000000000000000n);
  assert.equal(denominationWei(1), 1000000000000000000n);
  assert.throws(() => denominationWei(0.2), /fixed denomination/);
});

test("connect: requests accounts, switches to chain 97", async () => {
  let chain = "0x38"; // BSC mainnet — must be switched away from
  const provider = mockProvider({
    eth_requestAccounts: [SENDER],
    eth_chainId: () => chain,
    wallet_switchEthereumChain: (params) => { chain = params[0].chainId; return null; },
  });
  const { address, chainId } = await connectWallet(provider);
  assert.equal(address, SENDER);
  assert.equal(chainId, 97);
  assert.equal(chain, "0x61");
});

test("connect: adds BSC Testnet when the wallet does not know it (4902)", async () => {
  let chain = "0x1";
  const provider = mockProvider({
    eth_requestAccounts: [SENDER],
    eth_chainId: () => chain,
    wallet_switchEthereumChain: () => { const e = new Error("unknown chain"); e.code = 4902; throw e; },
    wallet_addEthereumChain: (params) => { chain = params[0].chainId; return null; },
  });
  await connectWallet(provider);
  const add = provider.calls.find((c) => c.method === "wallet_addEthereumChain");
  assert.equal(add.params[0].chainId, "0x61");
  assert.equal(add.params[0].nativeCurrency.symbol, "tBNB");
});

test("no wallet and user rejection are honest errors", async () => {
  await assert.rejects(() => connectWallet(undefined), /No browser wallet found/);
  const rejecting = mockProvider({
    eth_requestAccounts: () => { const e = new Error("User rejected the request"); e.code = 4001; throw e; },
  });
  await assert.rejects(() => connectWallet(rejecting), /rejected the request.*Nothing was sent/);
  assert.match(friendlyWalletError({ code: 4001 }), /Nothing was sent/);
});

test("deposit: sends value + calldata to escrow, status created -> deposited only after receipt", async () => {
  let receiptCalls = 0;
  const provider = mockProvider({
    eth_chainId: "0x61",
    eth_sendTransaction: HASH,
    eth_getTransactionReceipt: () => (++receiptCalls < 2 ? null : { status: "0x1", transactionHash: HASH }),
  });
  const result = await sendDeposit(provider, {
    from: SENDER, commitment: COMMITMENT, denomination: 0.1, refundDelaySec: 604800,
  }, { sleep: noSleep });
  const tx = provider.calls.find((c) => c.method === "eth_sendTransaction").params[0];
  assert.equal(tx.to, ESCROW_CONTRACT);
  assert.equal(tx.value, "0x" + (100000000000000000n).toString(16));
  assert.equal(tx.data, encodeDeposit(COMMITMENT, 604800));
  assert.equal(result.hash, HASH);
  assert.equal(result.status, "deposited");
  assert.equal(result.explorerUrl, `https://testnet.bscscan.com/tx/${HASH}`);
});

test("claim: commit then reveal, secret from a real link, status -> claimed", async () => {
  const { fragment, commitment } = await createPaymentLink({ recipient: RECIPIENT, amount: 0.05 });
  const opened = await openPaymentLink(fragment);
  const secretBytes = fromBase64Url(opened.claimSecret);
  assert.equal(await commitmentFor(secretBytes), commitment);

  const provider = mockProvider({
    eth_chainId: "0x61",
    eth_sendTransaction: HASH,
    eth_getTransactionReceipt: { status: "0x1", transactionHash: HASH },
  });
  const steps = [];
  const result = await sendClaim(provider, { from: SENDER, claimSecret: secretBytes, recipient: RECIPIENT },
    { sleep: noSleep, commitWaitMs: 0, onStep: (step) => steps.push(step) });
  const txs = provider.calls.filter((c) => c.method === "eth_sendTransaction").map((c) => c.params[0]);
  assert.equal(txs.length, 2);
  assert.equal(txs[0].value, "0x0");
  assert.equal(txs[0].data, encodeCommit(computeCommitHash(secretBytes, RECIPIENT)));
  assert.ok(!txs[0].data.includes(Buffer.from(secretBytes).toString("hex")), "commit must not leak the secret");
  assert.equal(txs[1].data, encodeReveal(secretBytes, RECIPIENT));
  assert.deepEqual(steps, ["commit-sent", "committed", "reveal-sent"]);
  assert.equal(result.status, "claimed");
});

test("refund: calldata + status refundable -> refunded", async () => {
  const provider = mockProvider({
    eth_chainId: "0x61",
    eth_sendTransaction: HASH,
    eth_getTransactionReceipt: { status: "0x1", transactionHash: HASH },
  });
  const result = await sendRefund(provider, { from: SENDER, commitment: COMMITMENT }, { sleep: noSleep });
  const tx = provider.calls.find((c) => c.method === "eth_sendTransaction").params[0];
  assert.equal(tx.data, encodeRefund(COMMITMENT));
  assert.equal(result.status, "refunded");
});

test("wrong chain at send time: nothing is sent", async () => {
  const provider = mockProvider({
    eth_chainId: "0x38", // mainnet
    eth_sendTransaction: () => { throw new Error("must not be called"); },
  });
  await assert.rejects(
    () => sendDeposit(provider, { from: SENDER, commitment: COMMITMENT, denomination: 0.1, refundDelaySec: 1 }),
    /not on BSC Testnet.*Nothing was sent/,
  );
  assert.ok(!provider.calls.some((c) => c.method === "eth_sendTransaction"));
});

test("reverted receipt is a failure, never a success status", async () => {
  const provider = mockProvider({
    eth_chainId: "0x61",
    eth_sendTransaction: HASH,
    eth_getTransactionReceipt: { status: "0x0", transactionHash: HASH },
  });
  await assert.rejects(
    () => sendClaim(provider, { from: SENDER, claimSecret: SECRET, recipient: RECIPIENT }, { sleep: noSleep, commitWaitMs: 0 }),
    /reverted on-chain/,
  );
});

test("status machine rejects invalid moves", () => {
  assert.equal(nextStatus("created", "deposit"), "deposited");
  assert.equal(nextStatus("deposited", "claim"), "claimed");
  assert.equal(nextStatus("refundable", "refund"), "refunded");
  assert.throws(() => nextStatus("created", "claim"), /Cannot claim/);
  assert.throws(() => nextStatus("claimed", "refund"), /Cannot refund/);
  assert.throws(() => nextStatus("refundable", "claim"), /Cannot claim/); // v2 deadline
  assert.equal(shortAddress(RECIPIENT), "0x3753…eCb9");
  assert.throws(() => explorerTxUrl("0x1234"), /transaction hash/);
  assert.equal(BSC_TESTNET.chainIdHex, "0x61");
});
