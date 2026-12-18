// Regression tests for the 18 Dec 2026 audit fixes: honest privacy claims,
// CSP, and UX hardening. Static checks guard against the overclaims and
// missing protections creeping back in.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { explorerView } from "../src/explorer.mjs";

const read = (p) => readFile(new URL(p, import.meta.url), "utf8");
const COMMITMENT = "0x" + "ab".repeat(32);

test("audit18: explorer public view admits deposit-claim linkability", () => {
  const view = explorerView({ commitment: COMMITMENT, denomination: 0.1, status: "deposited" });
  const pub = JSON.stringify(view.public);
  for (const needle of ["Depositor address", "Claim recipient", "Timing", "publicly linkable"]) {
    assert.ok(pub.includes(needle), `public view must mention ${needle}`);
  }
  const priv = JSON.stringify(view.private);
  assert.ok(!/never written on-chain at deposit/.test(priv) || /becomes public at claim/.test(priv));
  assert.ok(priv.includes("does not bind"), "recipient non-binding must be stated");
});

test("audit18: README/UI contain no removed privacy overclaims", async () => {
  const [readme, index, explorer] = await Promise.all([
    read("../README.md"), read("../public/index.html"), read("../src/explorer.mjs"),
  ]);
  const overclaims = [
    "sender→recipient link\n(deposit and claim share only a hash)",
    "chain sees only the hash",
    "never who it is for",
    "exactly what a public\n      block explorer would show",
    "nothing else",
    "amounts cannot fingerprint a payment",
  ];
  for (const phrase of overclaims) {
    assert.ok(!readme.includes(phrase), `README overclaim back: ${phrase}`);
    assert.ok(!index.includes(phrase), `UI overclaim back: ${phrase}`);
    assert.ok(!explorer.includes(phrase), `explorer overclaim back: ${phrase}`);
  }
  assert.ok(readme.includes("publicly link"), "README must state linkability");
  assert.ok(index.includes("publicly linkable"), "UI must state linkability");
});

test("audit18: CSP meta and _headers restrict scripts/connect", async () => {
  const [index, headers] = await Promise.all([
    read("../public/index.html"), read("../public/_headers"),
  ]);
  for (const doc of [index, headers]) {
    assert.ok(doc.includes("default-src 'none'"));
    assert.ok(doc.includes("script-src 'self' 'wasm-unsafe-eval'"));
    assert.ok(doc.includes("connect-src https://data-seed-prebsc-1-s1.binance.org:8545"));
    assert.ok(doc.includes("object-src 'none'"));
    assert.ok(!doc.includes("unsafe-inline"), "no unsafe-inline");
    assert.ok(!/'unsafe-eval'/.test(doc.replace("wasm-unsafe-eval", "")), "no unsafe-eval");
  }
  assert.ok(headers.includes("frame-ancestors 'none'"));
});

test("audit18: UX fixes present (recheck, session restore, copy fallback, wallet revalidation)", async () => {
  const [app, index] = await Promise.all([
    read("../public/app.js"), read("../public/index.html"),
  ]);
  assert.ok(index.includes('id="recheckClaim"'), "recipient recheck button");
  assert.ok(app.includes("refreshClaimStatus"), "recheck handler");
  assert.ok(app.includes("sessionStorage"), "sender session persists");
  assert.ok(app.includes("link itself was not stored"), "session stores no secret");
  assert.ok(!/sessionStorage\.setItem\([^)]*(secret|fragment|link)/i.test(app),
    "secret/link must never be persisted");
  assert.ok(app.includes("Copy failed"), "clipboard failure handled");
  assert.ok(app.includes("eth_accounts"), "cached wallet revalidated");
  assert.ok(app.includes("deposit?.refundAfter"), "refundAfter read from chain");
});
