// Build the demo: bundle public/app.js (incl. AnomaPay SDK) for the browser,
// then emit dist-single.html with CSS+JS inlined for single-file deploys
// (Cloudflare Pages direct upload via the custom.cloudflare helper).
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";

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

const single = html
  .replace('<link rel="stylesheet" href="styles.css">', `<style>${css}</style>`)
  .replace(
    '<script type="module" src="app.bundle.js"></script>',
    () => `<script type="module">${js.replaceAll("</script", "<\\/script")}</script>`,
  );

if (single.includes('src="app.bundle.js"') || single.includes('href="styles.css"')) {
  throw new Error("single-file inline failed — external reference remains");
}
await writeFile("dist-single.html", single);
console.log(`built public/app.bundle.js (${js.length} B) and dist-single.html (${single.length} B)`);
