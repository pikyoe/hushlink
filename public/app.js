import { createPaymentLink, openPaymentLink } from "./crypto.mjs";
import {
  createEphemeralIdentity, restoreIdentity, checkPayAddress,
  seedToHex, SETTLEMENT_LABEL,
} from "../src/anoma.mjs";
const $ = (id) => document.getElementById(id);

// --- AnomaPay identity (real SDK keyring + Pay Address, Path B) ---
// The seed lives only in this variable (browser memory). It is never sent
// anywhere and never logged. Closing the tab destroys an unsaved identity.
let identitySeedHex = null;

function showIdentity(payAddress) {
  $("payAddress").value = payAddress;
  $("identity").hidden = false;
}

$("makeIdentity").onclick = () => {
  try {
    const { payAddress, seed } = createEphemeralIdentity();
    identitySeedHex = seedToHex(seed);
    showIdentity(payAddress);
  } catch (e) { alert(e.message); }
};

$("restoreIdentity").onclick = () => {
  try {
    const { payAddress, seed } = restoreIdentity($("seedInput").value);
    identitySeedHex = seedToHex(seed);
    $("seedInput").value = "";
    showIdentity(payAddress);
  } catch (e) { alert(e.message); }
};

$("copyPayAddress").onclick = () => navigator.clipboard.writeText($("payAddress").value);

$("copySeed").onclick = () => {
  if (!identitySeedHex) return;
  if (confirm("Copy your recovery seed? Anyone with it controls this identity. Store it somewhere private.")) {
    navigator.clipboard.writeText(identitySeedHex);
  }
};

$("checkPayAddress").onclick = () => {
  const result = checkPayAddress($("payAddressInput").value);
  $("payAddressCheck").textContent = result.valid
    ? `Valid AnomaPay Pay Address (SDK check passed). Public keys inside: ` +
      Object.entries(result.keyLengths).map(([k, v]) => `${k} ${v}B`).join(", ") + "."
    : "Not a valid AnomaPay Pay Address.";
  $("payAddressCheck").hidden = false;
};

$("settlementLabel").textContent = SETTLEMENT_LABEL;

// --- Private payment link (BSC Testnet escrow demo) ---
$("create").onclick = async () => {
  try {
    const { fragment, publicView } = await createPaymentLink({
      recipient: $("recipient").value.trim(),
      amount: Number($("amount").value),
      memo: $("memo").value.trim(),
    });
    $("link").value = `${location.origin}${location.pathname}#${fragment}`;
    $("publicView").textContent = JSON.stringify(publicView, null, 2);
    $("created").hidden = false;
  } catch (e) { alert(e.message); }
};

$("copy").onclick = () => navigator.clipboard.writeText($("link").value);

async function show(fragment) {
  try {
    const data = await openPaymentLink(fragment);
    $("opened").textContent =
      `Recipient: ${data.recipient}\nAmount: ${data.amount} ${data.token}\nMemo: ${data.memo || "-"}\n\n` +
      `These details were decrypted locally. The server never saw them.`;
    $("opened").hidden = false;
  } catch { alert("This link is invalid, tampered, or expired."); }
}

$("open").onclick = () => {
  const v = $("paste").value.trim();
  show(v.includes("#") ? v.split("#")[1] : v);
};

if (location.hash.length > 1) show(location.hash.slice(1));
