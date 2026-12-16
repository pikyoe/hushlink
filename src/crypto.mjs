// Isomorphic (browser + Node 20+) privacy primitives for HushLink.
// The decryption key and claim secret live ONLY in the URL fragment (#...),
// which browsers never send to a server. The public payload is ciphertext.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const DENOMINATIONS = [0.01, 0.05, 0.1, 0.5, 1];

export function assertDenomination(amount) {
  if (!DENOMINATIONS.includes(Number(amount))) {
    throw new Error(`Amount must be a fixed denomination: ${DENOMINATIONS.join(", ")}`);
  }
  return Number(amount);
}

export function toBase64Url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const MAX_MEMO_LENGTH = 500;

export function assertRecipient(recipient) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(recipient ?? "")) throw new Error("Recipient must be an EVM address");
  if (recipient.toLowerCase() === ZERO_ADDRESS) throw new Error("Recipient must not be the zero address — funds sent there are burned");
  return recipient;
}

export function fromBase64Url(str) {
  if (typeof str !== "string" || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error("Malformed payment link");
  const b64 = str.replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Commitment stored on-chain: sha256(claimSecret). Reveals nothing about recipient/amount. */
export async function commitmentFor(claimSecretBytes) {
  return "0x" + (await sha256Hex(claimSecretBytes));
}

async function aesKey(rawKeyBytes) {
  return crypto.subtle.importKey("raw", rawKeyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/**
 * Create a private payment link.
 * Returns { fragment, commitment, publicView }.
 * - fragment: put after '#'. Contains key + ciphertext + claim secret.
 * - publicView: what a server / explorer / bystander may see. No amount, no recipient.
 */
export async function createPaymentLink({ recipient, amount, token = "tBNB", memo = "", expiresAt = null }) {
  assertRecipient(recipient);
  assertDenomination(amount);
  if (typeof memo !== "string" || memo.length > MAX_MEMO_LENGTH) {
    throw new Error(`Memo must be text of at most ${MAX_MEMO_LENGTH} characters`);
  }
  if (expiresAt != null && (!Number.isFinite(expiresAt) || false)) {
    throw new Error("Link expiry must be a timestamp");
  }

  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const claimSecret = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const plaintext = enc.encode(JSON.stringify({
    v: 1, recipient, amount: Number(amount), token, memo,
    expiresAt, claimSecret: toBase64Url(claimSecret),
  }));

  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(keyBytes), plaintext),
  );

  const commitment = await commitmentFor(claimSecret);
  const fragment = `k=${toBase64Url(keyBytes)}&iv=${toBase64Url(iv)}&d=${toBase64Url(cipher)}`;

  return {
    fragment,
    commitment,
    publicView: { commitment, chain: "BNB Smart Chain Testnet (97)", scheme: "fixed-denomination commitment" },
  };
}

/** Open a link fragment locally. Throws if tampered (AES-GCM auth tag). */
export async function openPaymentLink(fragment) {
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  const keyBytes = fromBase64Url(params.get("k") ?? "");
  const iv = fromBase64Url(params.get("iv") ?? "");
  const cipher = fromBase64Url(params.get("d") ?? "");
  if (keyBytes.length !== 32 || iv.length !== 12 || cipher.length === 0) {
    throw new Error("Malformed payment link");
  }
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(keyBytes), cipher);
  let data;
  try { data = JSON.parse(dec.decode(plain)); } catch { throw new Error("Malformed payment link"); }
  // Anyone can encrypt arbitrary JSON with their own key, so every field is
  // validated before the UI trusts or renders it.
  if (!data || typeof data !== "object" || data.v !== 1) throw new Error("Malformed payment link");
  assertRecipient(data.recipient);
  assertDenomination(data.amount);
  if (typeof data.memo !== "string" || data.memo.length > MAX_MEMO_LENGTH) {
    throw new Error("Malformed payment link: memo");
  }
  if (typeof data.token !== "string" || data.token.length > 16) throw new Error("Malformed payment link: token");
  if (data.expiresAt != null && !Number.isFinite(data.expiresAt)) throw new Error("Malformed payment link: expiry");
  let secret;
  try { secret = fromBase64Url(data.claimSecret ?? ""); } catch { throw new Error("Malformed payment link: claim secret"); }
  if (secret.length !== 32) throw new Error("Malformed payment link: claim secret must be 32 bytes");
  if (data.expiresAt && Date.now() > data.expiresAt) throw new Error("Payment link expired");
  return data;
}

/** Verify a revealed claim secret matches an on-chain commitment. */
export async function verifyClaim(claimSecretB64, commitment) {
  return (await commitmentFor(fromBase64Url(claimSecretB64))) === commitment.toLowerCase();
}
