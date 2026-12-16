// Wallet deposit / claim / refund for HushLink on BSC Testnet.
//
// The user's own browser wallet (window.ethereum, EIP-1193) signs every
// transaction. This code never sees or holds a private key. It only builds
// calldata for PrivatePaymentLink.sol, asks the wallet to send it on chain
// 97, and waits for the receipt — success is claimed only after a receipt
// with status 0x1. tBNB is testnet money with no real value.

import { ESCROW_CONTRACT, BSC_TESTNET_RPC } from "./explorer.mjs";
import { assertDenomination, ZERO_ADDRESS } from "./crypto.mjs";

export const BSC_TESTNET = {
  chainId: 97,
  chainIdHex: "0x61",
  chainName: "BNB Smart Chain Testnet",
  rpcUrl: BSC_TESTNET_RPC,
  explorerUrl: "https://testnet.bscscan.com",
  symbol: "tBNB",
};

// Function selectors, keccak256(signature)[:4], computed from the exact
// signatures in contracts/PrivatePaymentLink.sol. The deposits(bytes32)
// selector (0x3d4dff7b, already live-verified in explorer.mjs) confirms the
// method used to derive these.
export const SELECTORS = {
  deposit: "0x70aae7b8", // deposit(bytes32,uint64) payable
  claim: "0x96c144f0", // claim(bytes32,address)
  refund: "0x7249fbb6", // refund(bytes32)
};

const WEI = {
  "0.01": 10000000000000000n,
  "0.05": 50000000000000000n,
  "0.1": 100000000000000000n,
  "0.5": 500000000000000000n,
  "1": 1000000000000000000n,
};

/** Exact wei for a fixed denomination. No float math near money. */
export function denominationWei(amount) {
  assertDenomination(amount);
  return WEI[String(Number(amount))];
}

function bytes32Hex(value, label) {
  if (value instanceof Uint8Array) {
    if (value.length !== 32) throw new Error(`${label} must be 32 bytes`);
    return [...value].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const clean = String(value ?? "").replace(/^0x/, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error(`${label} must be a 32-byte hex value`);
  return clean;
}

function addressHex(value, label = "Address") {
  const clean = String(value ?? "").replace(/^0x/, "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(clean)) throw new Error(`${label} must be an EVM address`);
  if ("0x" + clean === ZERO_ADDRESS) throw new Error(`${label} must not be the zero address — funds sent there are burned`);
  return clean;
}

/** Refund opens 1h after link expiry so the depositor cannot front-run a
 * claim sent just before expiry. No expiry: refund after 7 days. */
export function refundDelayForExpiry(expiryMs) {
  if (expiryMs == null) return 604800;
  return Math.floor(expiryMs / 1000) + 3600;
}

const word = (hex) => hex.padStart(64, "0");

/** deposit(bytes32 commitment, uint64 refundDelay) — payable, value = denomination. */
export function encodeDeposit(commitment, refundDelaySec) {
  if (!Number.isInteger(refundDelaySec)) throw new Error("Refund delay must be a whole number of seconds");
  const delay = BigInt(refundDelaySec);
  if (delay < 0n || delay > 0xffffffffffffffffn) throw new Error("Refund delay out of range");
  return SELECTORS.deposit + bytes32Hex(commitment, "Commitment") + word(delay.toString(16));
}

/** claim(bytes32 claimSecret, address recipient) — secret revealed on-chain. */
export function encodeClaim(claimSecret, recipient) {
  return SELECTORS.claim + bytes32Hex(claimSecret, "Claim secret") + word(addressHex(recipient, "Recipient"));
}

/** refund(bytes32 commitment) — depositor only, after refundAfter. */
export function encodeRefund(commitment) {
  return SELECTORS.refund + bytes32Hex(commitment, "Commitment");
}

export function shortAddress(address) {
  const a = String(address ?? "");
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function explorerTxUrl(hash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash ?? "")) throw new Error("Not a transaction hash");
  return `${BSC_TESTNET.explorerUrl}/tx/${hash}`;
}

/** Plain-English wallet errors. Never dress a failure up as success. */
export function friendlyWalletError(error) {
  const code = error?.code;
  const message = String(error?.message ?? error ?? "");
  if (code === 4001 || /user rejected|user denied/i.test(message)) {
    return "You rejected the request in your wallet. Nothing was sent.";
  }
  if (code === -32002) return "Your wallet already has a pending request. Open it and finish that first.";
  if (code === 4902) return "BSC Testnet is not in your wallet yet, and adding it did not complete.";
  if (/insufficient funds/i.test(message)) {
    return "Not enough tBNB for this deposit plus gas. tBNB is free testnet money — get some from a BSC Testnet faucet, then try again.";
  }
  if (/alreadyexists/i.test(message)) return "This link was already deposited. Each link can be deposited only once.";
  if (/notfound/i.test(message)) return "No deposit found for this link yet. The sender must deposit before anyone can claim.";
  if (/alreadyclaimed/i.test(message)) return "This link was already claimed or refunded. Each box opens exactly once.";
  if (/tooearlytorefund/i.test(message)) return "Too early to refund, or this wallet is not the depositor.";
  if (/baddenomination/i.test(message)) return "Amount must be one of the fixed denominations.";
  return message || "Wallet request failed.";
}

function requireProvider(provider) {
  if (!provider || typeof provider.request !== "function") {
    throw new Error(
      "No browser wallet found. Install a wallet such as MetaMask, or open this page in a wallet browser, then try again.",
    );
  }
  return provider;
}

/** Make sure the wallet is on BSC Testnet (97); switch, or add then switch. */
export async function ensureTestnet(provider) {
  requireProvider(provider);
  const chainId = await provider.request({ method: "eth_chainId" });
  if (String(chainId).toLowerCase() === BSC_TESTNET.chainIdHex) return BSC_TESTNET.chainId;
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: BSC_TESTNET.chainIdHex }],
    });
  } catch (error) {
    if (error?.code !== 4902) throw new Error(friendlyWalletError(error));
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId: BSC_TESTNET.chainIdHex,
        chainName: BSC_TESTNET.chainName,
        nativeCurrency: { name: "Testnet BNB", symbol: BSC_TESTNET.symbol, decimals: 18 },
        rpcUrls: [BSC_TESTNET.rpcUrl],
        blockExplorerUrls: [BSC_TESTNET.explorerUrl],
      }],
    });
  }
  const after = await provider.request({ method: "eth_chainId" });
  if (String(after).toLowerCase() !== BSC_TESTNET.chainIdHex) {
    throw new Error("Wallet is still not on BSC Testnet (chain 97). Switch networks in your wallet, then try again.");
  }
  return BSC_TESTNET.chainId;
}

/** Connect the browser wallet and land on BSC Testnet. */
export async function connectWallet(provider) {
  requireProvider(provider);
  let accounts;
  try {
    accounts = await provider.request({ method: "eth_requestAccounts" });
  } catch (error) {
    throw new Error(friendlyWalletError(error));
  }
  if (!accounts?.length) throw new Error("Wallet returned no account. Unlock your wallet, then try again.");
  await ensureTestnet(provider);
  return { address: accounts[0], chainId: BSC_TESTNET.chainId };
}

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll for the receipt. Throws on revert (status 0x0) or timeout. */
export async function waitForReceipt(provider, hash, { pollMs = 2000, timeoutMs = 180000, sleep = sleepDefault } = {}) {
  const started = Date.now();
  for (;;) {
    const receipt = await provider.request({
      method: "eth_getTransactionReceipt",
      params: [hash],
    });
    if (receipt) {
      if (receipt.status === "0x0" || receipt.status === 0) {
        throw new Error("Transaction reverted on-chain. Nothing changed; check the link status and try again.");
      }
      return receipt;
    }
    if (Date.now() - started >= timeoutMs) {
      throw new Error(`No receipt yet after ${Math.round(timeoutMs / 1000)}s. Check the transaction on the explorer before retrying: ${explorerTxUrl(hash)}`);
    }
    await sleep(pollMs);
  }
}

/** Status machine for the explorer view. Invalid moves throw. */
export function nextStatus(current, action) {
  const moves = {
    created: { deposit: "deposited" },
    deposited: { claim: "claimed", refund: "refunded" },
    refundable: { claim: "claimed", refund: "refunded" },
  };
  const next = moves[current]?.[action];
  if (!next) throw new Error(`Cannot ${action} a link with status "${current}".`);
  return next;
}

async function sendAndWait(provider, tx, action, currentStatus, opts) {
  // Validate the status move BEFORE sending: validating after the receipt
  // would report failure for a transaction that already succeeded on-chain.
  const status = nextStatus(currentStatus, action);
  requireProvider(provider);
  // Guard the chain again right before sending: a wallet can switch networks
  // between connect and click, and this must never send on mainnet.
  const chainId = await provider.request({ method: "eth_chainId" });
  if (String(chainId).toLowerCase() !== BSC_TESTNET.chainIdHex) {
    throw new Error("Wallet is not on BSC Testnet (chain 97). Nothing was sent. Switch networks, then try again.");
  }
  let hash;
  try {
    hash = await provider.request({ method: "eth_sendTransaction", params: [tx] });
  } catch (error) {
    throw new Error(friendlyWalletError(error));
  }
  const receipt = await waitForReceipt(provider, hash, opts);
  return { hash, receipt, status, explorerUrl: explorerTxUrl(hash) };
}

/** Deposit the fixed denomination under the link commitment. User signs. */
export async function sendDeposit(provider, { from, commitment, denomination, refundDelaySec, status = "created" }, opts) {
  const value = denominationWei(denomination);
  return sendAndWait(provider, {
    from: "0x" + addressHex(from, "Sender"),
    to: ESCROW_CONTRACT,
    value: "0x" + value.toString(16),
    data: encodeDeposit(commitment, refundDelaySec),
  }, "deposit", status, opts);
}

/** Claim by revealing the secret to the chosen recipient. User signs. */
export async function sendClaim(provider, { from, claimSecret, recipient, status = "deposited" }, opts) {
  return sendAndWait(provider, {
    from: "0x" + addressHex(from, "Sender"),
    to: ESCROW_CONTRACT,
    value: "0x0",
    data: encodeClaim(claimSecret, recipient),
  }, "claim", status, opts);
}

/** Refund to the depositor after refundAfter. User signs. */
export async function sendRefund(provider, { from, commitment, status = "refundable" }, opts) {
  return sendAndWait(provider, {
    from: "0x" + addressHex(from, "Sender"),
    to: ESCROW_CONTRACT,
    value: "0x0",
    data: encodeRefund(commitment),
  }, "refund", status, opts);
}
