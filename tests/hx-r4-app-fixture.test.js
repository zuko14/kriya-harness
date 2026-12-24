import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

import { app, scriptedModel } from "./fixtures/hx/app.js"

// The fixture the real-app tests share. A stop that waited for an exit already past held a whole CI job for its hour
// (run 51575603846), and hid why the app had not started.

test("the app fixture: a lost port gets another, a second stop ends, an app that dies at its start says why at once", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "kriya-fixture-"))
  const model = await scriptedModel(() => "Done.")
  try {
    // Dies on its first start only, as when another program took the port
    const once = join(dir, "once.mjs")
    writeFileSync(once, `import { existsSync, writeFileSync } from "node:fs"\nif (process.argv.includes("--port") && !existsSync(${JSON.stringify(join(dir, "died"))})) {\n  writeFileSync(${JSON.stringify(join(dir, "died"))}, "")\n  console.error("Error: listen EADDRINUSE")\n  process.exit(1)\n}\n`)
    const web = await app(model.url, dir, { env: { NODE_OPTIONS: `--import=${pathToFileURL(once).href}` } })
    await web.stop()
    await web.stop()
    const started = performance.now()
    await assert.rejects(app(model.url, dir, { args: ["--no-such-option"] }), /the app ended at its start\n\S/)
    assert.ok(performance.now() - started < 60_000, "it doesn't wait for a page that can't come")
  } finally {
    await model.close()
  }
})
