// Real AnomaPay SDK integration (Path B) — @anomaorg/anoma-app-sdk 2.0.1.
//
// What this uses from the published SDK (verified live against the installed
// package, 16 Dec 2026): createUserKeyring, getPayAddressFromKeyring,
// isValidPayAddress, decodePayAddress. These are domain logic and run fully
// locally — no backend, no indexer, no funds.
//
// What this deliberately does NOT do yet (Path A): shielded transfer
// settlement. The published 2.0.1 package does not export the backend/indexer
// clients the docs describe, and TransferBuilder needs a verifying key from
// the backend network configuration, which we do not have yet. Until that
// config is available, demo settlement stays the BSC Testnet escrow contract,
// and SHIELDED_TRANSFER_ENABLED stays false. The UI labels this honestly.
//
// Secret handling: the keyring seed is generated in the browser, kept only in
// memory (and, if the holder chooses, copied by them). It is never sent to a
// server and never logged. Closing the tab destroys an unsaved identity.

import {
  createUserKeyring,
  getPayAddressFromKeyring,
  isValidPayAddress,
  decodePayAddress,
} from "@anomaorg/anoma-app-sdk";

export const ANOMA_SDK_VERSION = "2.0.1";

// Path A gate: flips only when backend network configuration (chains, tokens,
// transfer-logic verifying key) is actually available to build transfers.
export const SHIELDED_TRANSFER_ENABLED = false;
export const SETTLEMENT_LABEL =
  "Demo settlement: BSC Testnet escrow. AnomaPay shielded transfer (Path A) " +
  "is behind a flag, waiting on backend network configuration.";

const SEED_BYTES = 32;

function randomSeed() {
  const seed = new Uint8Array(SEED_BYTES);
  globalThis.crypto.getRandomValues(seed);
  return seed;
}

export function seedToHex(seed) {
  return [...seed].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function seedFromHex(hex) {
  if (typeof hex !== "string" || !/^[0-9a-fA-F]{64}$/.test(hex.trim())) {
    throw new Error("Recovery seed must be 64 hex characters (32 bytes).");
  }
  const clean = hex.trim();
  const seed = new Uint8Array(SEED_BYTES);
  for (let i = 0; i < SEED_BYTES; i++) {
    seed[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return seed;
}

/**
 * Create an ephemeral AnomaPay identity: a real SDK keyring plus its Pay
 * Address. Pass a 32-byte seed to restore the same identity deterministically.
 * Returns the seed so the holder can save it; callers must keep it in memory
 * or the URL fragment only — never send or log it.
 */
export function createEphemeralIdentity(seed) {
  const usedSeed = seed ?? randomSeed();
  if (!(usedSeed instanceof Uint8Array) || usedSeed.length !== SEED_BYTES) {
    throw new Error("Seed must be a 32-byte Uint8Array.");
  }
  const keyring = createUserKeyring(usedSeed);
  const payAddress = getPayAddressFromKeyring(keyring);
  if (!isValidPayAddress(payAddress)) {
    throw new Error("SDK produced an invalid Pay Address — refusing to show it.");
  }
  return { payAddress, seed: usedSeed };
}

export function restoreIdentity(seedHex) {
  return createEphemeralIdentity(seedFromHex(seedHex));
}

/** Validate a Pay Address someone pasted, using the SDK's own checks. */
export function checkPayAddress(payAddress) {
  const value = typeof payAddress === "string" ? payAddress.trim() : "";
  if (!value || !isValidPayAddress(value)) {
    return { valid: false };
  }
  const keys = decodePayAddress(value);
  return {
    valid: true,
    keyLengths: Object.fromEntries(
      Object.entries(keys).map(([name, bytes]) => [name, bytes.length]),
    ),
  };
}
