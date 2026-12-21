import assert from "node:assert/strict"
import { mkdtempSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { watchServers } from "../plugins/my-mcp/index.js"

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// MW-01: `kriya mcp add` outside the page (a terminal, or the agent's shell with the person's
// approval) reaches the running session: one resync per burst of writes, none for other files
test("MW-01: a change to the servers or their keys resyncs once; other files don't", async () => {
  const home = mkdtempSync(join(tmpdir(), "kriya-mw-"))
  let syncs = 0
  // macOS FSEvents on busy CI runners can split adjacent writes by >50 ms; stay close to production SETTLE_MS (300 ms)
  const stop = watchServers(home, () => syncs++, 250)
  try {
    await wait(100)
    writeFileSync(join(home, "share.json"), "{}")
    await wait(400)
    assert.equal(syncs, 0)
    // Written the way src/my-mcp.js writes: a .saving file, then a rename
    writeFileSync(join(home, "mcp-servers.json.saving"), "[]")
    renameSync(join(home, "mcp-servers.json.saving"), join(home, "mcp-servers.json"))
    writeFileSync(join(home, "mcp-secrets.json"), "{}")
    await wait(700)
    assert.equal(syncs, 1)
  } finally {
    stop()
  }
})
