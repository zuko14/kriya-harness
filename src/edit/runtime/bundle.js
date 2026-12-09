// Puts a signed Media Runtime manifest into the package, so `kriya edit setup` works without a
// Kriya account (src/edit/runtime/fetch.js bundledManifest). It writes only what the pinned key
// signed: the owner signs offline (Kriya's lib/editing/sign.ts), this checks and copies.
//
//   node src/edit/runtime/bundle.js <Kriya>/lib/editing/runtime/manifest.<version>.json <signature>

import { readFileSync, writeFileSync } from "node:fs"

import { openManifest } from "./manifest.js"

const [file, signature] = process.argv.slice(2)
if (!file || !signature) {
  console.error("Usage: node src/edit/runtime/bundle.js <manifest.json> <signature>")
  process.exit(1)
}
// The exact text Kriya signs and serves: keys sorted (lib/editing/manifest.ts manifestText)
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v === null || typeof v !== "object" ? v : Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])))
const manifest = JSON.stringify(sorted(JSON.parse(readFileSync(file, "utf8"))))
const opened = openManifest({ manifest, signature })
writeFileSync(new URL("./manifest.signed.json", import.meta.url), `${JSON.stringify({ manifest, signature })}\n`)
console.log(`Bundled Media Runtime ${opened.data.version}, signed by a trusted key.`)
