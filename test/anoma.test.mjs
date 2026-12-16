import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createEphemeralIdentity, restoreIdentity, checkPayAddress,
  seedToHex, seedFromHex, SHIELDED_TRANSFER_ENABLED,
} from "../src/anoma.mjs";
import { isValidPayAddress } from "@anomaorg/anoma-app-sdk";

test("ephemeral identity yields a real, SDK-valid Pay Address", () => {
  const { payAddress, seed } = createEphemeralIdentity();
  assert.equal(seed.length, 32);
  assert.equal(isValidPayAddress(payAddress), true);
  assert.equal(checkPayAddress(payAddress).valid, true);
});

test("same seed restores the same Pay Address (deterministic keyring)", () => {
  const seed = new Uint8Array(32).fill(7);
  const a = createEphemeralIdentity(seed);
  const b = restoreIdentity(seedToHex(seed));
  assert.equal(a.payAddress, b.payAddress);
});

test("different seeds give different Pay Addresses", () => {
  const a = createEphemeralIdentity(new Uint8Array(32).fill(1));
  const b = createEphemeralIdentity(new Uint8Array(32).fill(2));
  assert.notEqual(a.payAddress, b.payAddress);
});

test("decoded Pay Address carries the four public keys at SDK sizes", () => {
  const { payAddress } = createEphemeralIdentity(new Uint8Array(32).fill(9));
  const { valid, keyLengths } = checkPayAddress(payAddress);
  assert.equal(valid, true);
  assert.deepEqual(keyLengths, {
    authorityPublicKey: 33,
    discoveryPublicKey: 33,
    encryptionPublicKey: 33,
    nullifierKeyCommitment: 32,
  });
});

test("tampered or garbage Pay Address is rejected", () => {
  const { payAddress } = createEphemeralIdentity(new Uint8Array(32).fill(3));
  assert.equal(checkPayAddress(payAddress.slice(0, -2) + "xx").valid, false);
  assert.equal(checkPayAddress("hello").valid, false);
  assert.equal(checkPayAddress("").valid, false);
});

test("seed hex roundtrip; malformed seed rejected", () => {
  const seed = new Uint8Array(32).fill(0xab);
  assert.deepEqual(seedFromHex(seedToHex(seed)), seed);
  assert.throws(() => seedFromHex("xyz"));
  assert.throws(() => createEphemeralIdentity(new Uint8Array(16)));
});

test("Path A shielded transfer stays behind its flag (honest label)", () => {
  assert.equal(SHIELDED_TRANSFER_ENABLED, false);
});
