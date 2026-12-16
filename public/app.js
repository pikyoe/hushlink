import { createPaymentLink, openPaymentLink } from "./crypto.mjs";
const $ = (id) => document.getElementById(id);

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
