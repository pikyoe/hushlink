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

## Run it

```bash
npm test          # 8 tests: roundtrip, no-leak public view, tamper, expiry, denominations
npm start         # serve the demo site on http://localhost:4173
```

No dependencies. The demo site is static (`public/`) and ready to deploy to
any static host (Cloudflare Pages, Vercel, GitHub Pages).

## Layout

- `contracts/PrivatePaymentLink.sol` — BSC Testnet (chain 97) commitment escrow
- `src/crypto.mjs` — isomorphic WebCrypto primitives (browser + Node)
- `public/` — demo site + plain-language privacy explainer
- `test/crypto.test.mjs` — test suite

## Safety

Testnet only. Never use real funds. Anyone holding a link can claim it —
treat links like cash. This is a hackathon demo, not audited production code.

## Status / remaining

- [x] Crypto core + tests passing
- [x] Escrow contract (fixed denominations, nullifier, refund)
- [x] Demo site with explainer
- [x] Deploy contract to BSC Testnet — `0x4fb0e1096d11b924aba6cf15f43d95ea1b44639d` (chain 97, block 148714339, tx `0x8f15bf76e9f899bd13d386f4fbd09ae9baea0be7488a3dfdfb5e2270fe5e16fe`, verified on two RPCs)
- [ ] Wire wallet claim flow in the demo UI
- [x] Deploy demo site publicly — https://hushlink.pages.dev
- [ ] Video pitch (scripted screen recording, no live speaking needed)
- [ ] X post introducing HushLink
- [ ] Submit on HackQuest (repo + demo + X post + video) before 15 Jan 2027 23:59 UTC
