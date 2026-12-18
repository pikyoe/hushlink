// Build the demo: bundle public/app.js (incl. AnomaPay SDK) for the browser,
// then emit dist-single.html with CSS+JS inlined for single-file deploys
// (Cloudflare Pages direct upload via the custom.cloudflare helper).
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

await build({
  entryPoints: ["public/app.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  outfile: "public/app.bundle.js",
});

const [html, css, js] = await Promise.all([
  readFile("public/index.html", "utf8"),
  readFile("public/styles.css", "utf8"),
  readFile("public/app.bundle.js", "utf8"),
]);

const inlineJs = js.replaceAll("</script", "<\\/script");
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("base64");
// Single-file CSP: allow exactly the inlined script/style by hash instead of
// 'unsafe-inline'. connect-src is the read-only BSC Testnet RPC only.
const singleCsp =
  `default-src 'none'; script-src 'sha256-${sha256(inlineJs)}' 'wasm-unsafe-eval'; ` +
  `style-src 'sha256-${sha256(css)}'; ` +
  "connect-src https://data-seed-prebsc-1-s1.binance.org:8545; " +
  "img-src data:; object-src 'none'; base-uri 'none'; form-action 'none'";

const single = html
  .replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/,
    `<meta http-equiv="Content-Security-Policy" content="${singleCsp}">`)
  .replace('<link rel="stylesheet" href="styles.css">', `<style>${css}</style>`)
  .replace(
    '<script type="module" src="app.bundle.js"></script>',
    () => `<script type="module">${inlineJs}</script>`,
  );

if (single.includes('src="app.bundle.js"') || single.includes('href="styles.css"')) {
  throw new Error("single-file inline failed — external reference remains");
}
if (!single.includes(singleCsp)) {
  throw new Error("single-file CSP injection failed");
}
await writeFile("dist-single.html", single);
console.log(`built public/app.bundle.js (${js.length} B) and dist-single.html (${single.length} B)`);
