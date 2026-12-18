// Explorer view + selective receipt for HushLink.
//
// The point of this module is honesty you can check: it separates what a
// public block explorer shows for a payment (including the depositor,
// claim recipient, and timing that link deposit to claim) from what stays
// inside the encrypted link until claim,
// and it builds shareable receipts that contain ONLY the fields the holder
// chose. Secret, recipient, and memo can never enter a receipt — they are
// not read from the input at all, even if a caller passes them.

// PrivatePaymentLinkV2 (commit-reveal claim), deployed 2026-12-18.
// v1 was 0x4fb0e1096d11b924aba6cf15f43d95ea1b44639d.
export const ESCROW_CONTRACT = "0xc4863a688ca56028b2c0287f91504cf3a82ff5b5";
export const BSC_TESTNET_RPC = "https://data-seed-prebsc-1-s1.binance.org:8545";
// keccak256("deposits(bytes32)")[:4] — public getter of the deposits mapping.
export const DEPOSITS_SELECTOR = "0x3d4dff7b";
export const LINK_STATUSES = ["created", "deposited", "refundable", "claimed", "refunded", "not-found"];
const DENOMINATION_WEI = { "0.01": 10000000000000000n, "0.05": 50000000000000000n, "0.1": 100000000000000000n, "0.5": 500000000000000000n, "1": 1000000000000000000n };

export function assertStatus(status) {
  if (!LINK_STATUSES.includes(status)) throw new Error(`Unknown link status: ${JSON.stringify(String(status)).slice(0, 40)}`);
  return status;
}
export function assertDenominationValue(denomination) {
  if (!(String(Number(denomination)) in DENOMINATION_WEI)) {
    throw new Error("Denomination must be one of the fixed denominations: 0.01, 0.05, 0.1, 0.5, 1");
  }
  return Number(denomination);
}
/** True only if the on-chain deposit equals the amount the link promises. */
export function amountMatchesLink(deposit, amount) {
  const expected = DENOMINATION_WEI[String(Number(amount))];
  return expected != null && deposit?.amountWei === expected;
}

export function shortCommitment(commitment) {
  const c = String(commitment ?? "");
  return c.length > 18 ? `${c.slice(0, 10)}…${c.slice(-6)}` : c;
}

function isoOrNull(ms) {
  return ms ? new Date(ms).toISOString() : null;
}

/**
 * What the public sees vs what stays private for one payment link.
 * status: "created" (demo link, not deposited) | "deposited" | "claimed" |
 *         "refunded" | "not-found"
 */
export function explorerView({ commitment, denomination, status = "created", expiresAt = null, refundAfter = null }) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(commitment ?? "")) {
    throw new Error("Commitment must be a 32-byte hex hash");
  }
  denomination = assertDenominationValue(denomination);
  assertStatus(status);
  return {
    public: [
      { label: "Commitment hash", value: commitment, note: "sha256(secret). The same commitment appears in deposit and claim, so the two are publicly linkable." },
      { label: "Fixed denomination", value: `${denomination} tBNB`, note: "One of five fixed sizes. Fixed sizes avoid odd-amount fingerprinting; they do not unlink this payment." },
      { label: "Depositor address", value: "public on-chain", note: "The deposit transaction and deposits() getter expose who deposited." },
      { label: "Claim recipient + gas payer", value: "public at claim", note: "The claim transaction and Claimed event expose who received it and who paid gas." },
      { label: "Timing", value: "public on-chain", note: "Deposit and claim timestamps are public, completing the sender to recipient link." },
      { label: "Status", value: status, note: "Anyone can see a box exists and whether it was opened." },
      { label: "Expiry / refund after", value: isoOrNull(refundAfter ?? expiresAt) ?? "not set", note: "Link expiry, then a grace period, then an unclaimed deposit can be refunded to the sender." },
      { label: "Escrow contract", value: ESCROW_CONTRACT, note: "BSC Testnet (chain 97). Demo settlement; shielded AnomaPay settlement is Path A." },
    ],
    private: [
      { label: "Intended recipient", value: "hidden", note: "Inside the encrypted link and not on-chain at deposit; the actual claim recipient becomes public at claim, and the link does not bind it." },
      { label: "Memo / purpose", value: "hidden", note: "Encrypted inside the link fragment; browsers never send it to a server and it never goes on-chain." },
      { label: "Claim secret", value: "hidden", note: "Lives only in the link fragment until claim reveals it on-chain. Whoever holds the link can claim to any address — treat it like cash." },
    ],
  };
}

const RECEIPT_FIELDS = ["status", "denomination", "expiry", "commitment", "contract", "chain"];

/**
 * Build a selective receipt. `include` chooses fields; anything not chosen
 * is omitted. Secret/recipient/memo are never copied, even if present in
 * the input object.
 */
export function buildReceipt(input, include = {}) {
  assertStatus(input.status ?? "created");
  if (input.denomination != null) assertDenominationValue(input.denomination);
  const all = {
    status: input.status ?? "created",
    denomination: input.denomination != null ? `${input.denomination} tBNB` : null,
    expiry: isoOrNull(input.expiresAt),
    commitment: shortCommitment(input.commitment),
    contract: ESCROW_CONTRACT,
    chain: "BNB Smart Chain Testnet (97)",
  };
  const receipt = { type: "hushlink-receipt", version: 1 };
  for (const field of RECEIPT_FIELDS) {
    if (include[field] && all[field] != null) receipt[field] = all[field];
  }
  return receipt;
}

export function receiptText(receipt) {
  const lines = ["HushLink selective receipt"];
  for (const field of RECEIPT_FIELDS) {
    if (receipt[field] != null) lines.push(`${field}: ${receipt[field]}`);
  }
  lines.push("This receipt contains only the fields the holder chose to share.");
  lines.push("It does not contain the recipient, memo, or claim secret.");
  return lines.join("\n");
}

/** Derive a plain status from a decoded deposits() tuple. */
export function statusFromDeposit(deposit, nowMs = Date.now()) {
  if (!deposit || deposit.amountWei === 0n) return "not-found";
  if (deposit.claimed) return "claimed";
  if (deposit.refunded) return "refunded";
  if (deposit.refundAfter && nowMs >= deposit.refundAfter * 1000) return "refundable";
  return "deposited";
}

/** Decode eth_call result of deposits(bytes32): amount, claimed, refunded, depositor, refundAfter. */
export function decodeDepositResult(hex) {
  const clean = String(hex ?? "").replace(/^0x/, "");
  if (clean.length < 64 * 5) throw new Error("Unexpected deposits() result");
  const word = (i) => clean.slice(i * 64, (i + 1) * 64);
  return {
    amountWei: BigInt("0x" + word(0)),
    claimed: BigInt("0x" + word(1)) !== 0n,
    refunded: BigInt("0x" + word(2)) !== 0n,
    depositor: "0x" + word(3).slice(-40),
    refundAfter: Number(BigInt("0x" + word(4))),
  };
}

/**
 * Read-only on-chain check: eth_call deposits(commitment) on BSC Testnet.
 * No wallet, no transaction. `fetchImpl` is injectable for tests.
 */
export async function checkOnChain(commitment, fetchImpl = fetch) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(commitment ?? "")) {
    throw new Error("Commitment must be a 32-byte hex hash");
  }
  const data = DEPOSITS_SELECTOR + commitment.slice(2).toLowerCase();
  const res = await fetchImpl(BSC_TESTNET_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "eth_call",
      params: [{ to: ESCROW_CONTRACT, data }, "latest"],
    }),
  });
  if (res && res.ok === false) throw new Error(`RPC error: HTTP ${res.status}`);
  let json;
  try { json = await res.json(); } catch { throw new Error("RPC error: unreadable response"); }
  if (json.error) throw new Error(`RPC error: ${json.error.message ?? "unknown"}`);
  if (typeof json.result !== "string") throw new Error("RPC error: missing deposits() result");
  const deposit = decodeDepositResult(json.result);
  return { deposit, status: statusFromDeposit(deposit), source: BSC_TESTNET_RPC };
}
