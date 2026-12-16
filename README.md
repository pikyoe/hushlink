# HushLink — Private Payment Links on BNB Chain

**BNB Chain Privacy Hackathon · AnomaPay track: "Onchain Privacy Made Easy"**

Send a payment link. The public sees a locked box — not who it is for, not
how much is inside, not what it is for.

## Why

A normal BSC transfer publishes sender, recipient, exact amount, and timing
forever. For payroll, invoices, tips, and remittances that is a privacy leak
most people never agreed to. AnomaPay fixes this with a shielded pool:
deposit publicly, transfer privately inside the pool, withdraw when you
choose. HushLink turns that idea into the simplest possible UX — a link —
and explains it in plain language.

## How it works

1. **Commit.** The sender locks a fixed denomination of testnet BNB in
   `PrivatePaymentLink.sol` under a commitment: `sha256(claimSecret)`.
   The chain sees only the hash and one of five fixed sizes
   (0.01 / 0.05 / 0.1 / 0.5 / 1 tBNB), so amounts cannot fingerprint a payment.
2. **Share the link.** Recipient, amount, and memo are encrypted with
   AES-256-GCM. The key, ciphertext, and claim secret live in the URL
   fragment (`#...`), which browsers never send to a server.
3. **Claim.** Whoever holds the link reveals the secret on-chain and claims
   to any address they choose. Each commitment is a nullifier: it can be
   claimed exactly once. Unclaimed deposits are refundable after a delay.

What stays private: recipient (chosen at claim time, absent at deposit),
exact payment purpose/memo (encrypted), and the sender→recipient link
(deposit and claim share only a hash). What is public: that *someone*
locked a fixed-size box, and that *someone* opened it.

### Relation to AnomaPay

AnomaPay provides shielded ERC-20 transfers on EVM chains including BSC:
assets enter a shielded pool whose total is public while ownership inside
is private, and internal transfers are visible only to the parties.
HushLink is the onboarding/UX layer for that model — the same
deposit → private transfer → withdraw shape, presented as a shareable link
with a plain-language explainer. The production path is to settle claims
through AnomaPay shielded transfers instead of the demo escrow contract.

**Real SDK use today (Path B, 16 Dec 2026):** the demo imports the published
`@anomaorg/anoma-app-sdk` 2.0.1 and uses its actual domain logic in the
browser — `createUserKeyring` generates an ephemeral keyring,
`getPayAddressFromKeyring` derives the user's Pay Address,
`isValidPayAddress`/`decodePayAddress` validate Pay Addresses other people
share. The seed stays in tab memory only (copyable by the holder, never sent
or logged); closing the tab destroys an unsaved identity.

**Honest limit:** shielded-transfer settlement (Path A) is behind
`SHIELDED_TRANSFER_ENABLED = false` in `src/anoma.mjs`. The published 2.0.1
package does not export the backend/indexer clients the docs describe, and
`TransferBuilder` needs a verifying key from the backend network
configuration, which is not yet available to us. Until it is, demo settlement
remains the BSC Testnet escrow contract, and the UI says so.

## Run it

```bash
npm install
npm test          # 42 tests: link crypto (8) + AnomaPay keyring/Pay Address (7) + explorer/receipt (6) + wallet (11) + audit hardening (10)
npm run build     # bundle demo (incl. SDK) -> public/app.bundle.js + dist-single.html
npm start         # serve the demo site on http://localhost:4173
```

The demo site is static (`public/`, after `npm run build`) and ready to
deploy to any static host (Cloudflare Pages, Vercel, GitHub Pages).
`dist-single.html` is the same demo as one self-contained file.

## Layout

- `contracts/PrivatePaymentLink.sol` — BSC Testnet (chain 97) commitment escrow
- `src/crypto.mjs` — isomorphic WebCrypto primitives (browser + Node)
- `src/anoma.mjs` — real AnomaPay SDK keyring/Pay Address (Path B); Path A flag
- `src/explorer.mjs` — explorer view (public vs private) + selective receipt + read-only on-chain check
- `src/wallet.mjs` — browser-wallet deposit/claim/refund on BSC Testnet (EIP-1193, chain-97 guard, user signs, no keys in code)
- `public/` — demo site + plain-language privacy explainer
- `test/` — `crypto.test.mjs` (8) + `anoma.test.mjs` (7) + `explorer.test.mjs` (6) + `wallet.test.mjs` (11, mock provider) + `hardening.test.mjs` (9, audit reproductions)
- `docs/CONTRACT-AUDIT.md` — internal audit 16 Dec 2026: findings, client fixes, v2 recommendations

## Safety

Testnet only. Never use real funds. Anyone holding a link can claim it —
treat links like cash. This is a hackathon demo, not audited production code.

## Status / remaining

- [x] Crypto core + tests passing (42/42 incl. AnomaPay keyring/Pay Address + explorer/receipt + wallet + audit hardening)
- [x] Internal audit + hardening (16 Dec 2026): status validated before sending, link amount checked against on-chain deposit, crafted-payload validation, no-innerHTML rendering, fragment cleared from history, refund grace period, mobile UX — see `docs/CONTRACT-AUDIT.md`
- [x] Explorer view + selective receipt in demo (16 Dec 2026): public-vs-private panel, read-only `eth_call` status check against the escrow contract, receipt with holder-chosen fields only (secret/recipient/memo can never enter it)
- [x] Real AnomaPay SDK 2.0.1 keyring + Pay Address in demo (Path B, 16 Dec 2026)
- [ ] AnomaPay shielded-transfer settlement (Path A — gated on backend network config)
- [x] Escrow contract (fixed denominations, nullifier, refund)
- [x] Demo site with explainer
- [x] Deploy contract to BSC Testnet — `0x4fb0e1096d11b924aba6cf15f43d95ea1b44639d` (chain 97, block 148714339, tx `0x8f15bf76e9f899bd13d386f4fbd09ae9baea0be7488a3dfdfb5e2270fe5e16fe`, verified on two RPCs)
- [x] Wallet deposit/claim/refund flow in the demo UI (16 Dec 2026): connect browser wallet, chain-97 switch/add guard, deposit fixed denomination, claim to a chosen address, refund after expiry; verified with mock-provider tests and a headless UI flow — no real transaction sent by the builders
- [x] Deploy demo site publicly — https://hushlink.pages.dev
- [ ] Video pitch (scripted screen recording, no live speaking needed)
- [ ] X post introducing HushLink
- [ ] Submit on HackQuest (repo + demo + X post + video) before 15 Jan 2027 23:59 UTC
