import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { storeGuard, fileGuard, REDACTED, redactHook, redactKeys, secretHashes } from "../plugins/keyguard/index.js"

// KG-*: every secret Kriya keeps in its home stays out of the model's reach, not only own-model keys

test("KG-01: tool calls naming any of Kriya's secret files are refused; a project's own device.json is not", () => {
  const home = "/Users/x/.kriya"
  for (const command of ["cat ~/.kriya/mcp-secrets.json", "cat web-search.json", "head ~/.kriya/own-models.json", "cat ~/.kriya/device.json", `cat ${home}/device.json`])
    assert.match(fileGuard({ arguments: { command } }, home) ?? "", /out of the agent's reach/, command)
  assert.match(fileGuard({ arguments: { file_path: "/srv/kriya-home/device.json" } }, "/srv/kriya-home") ?? "", /out of the agent's reach/)
  assert.equal(fileGuard({ arguments: { file_path: "src/config/device.json" } }, home), undefined)
  assert.equal(fileGuard({ arguments: { command: "ls" } }, home), undefined)
})

test("KG-02: MCP keys, the search key and the device token are redacted from tool output, and a new key is picked up", async () => {
  const home = mkdtempSync(join(tmpdir(), "kriya-kg-"))
  const MCP = "ghp_mcpSecretValue123456"
  const SEARCH = "tvly-searchKey9876543210"
  const TOKEN = "kh_dev_tokenABCDEFGH12345"
  writeFileSync(join(home, "mcp-secrets.json"), JSON.stringify({ github: { GITHUB_TOKEN: MCP } }))
  writeFileSync(join(home, "web-search.json"), JSON.stringify({ provider: "tavily", key: SEARCH }))
  writeFileSync(join(home, "device.json"), JSON.stringify({ url: "https://k.example", token: TOKEN }))
  const hashes = secretHashes(home)
  const out = redactKeys(`a ${MCP} b KEY=${SEARCH} "${TOKEN}"`, hashes())
  assert.equal(out, `a ${REDACTED} b KEY=${REDACTED} "${REDACTED}"`)
  assert.equal(redactKeys("nothing secret here at all", hashes()), "nothing secret here at all")
  // A key saved while the session runs is hidden from the next tool result on
  const LATER = "sk-later-added-key-000111"
  writeFileSync(join(home, "mcp-secrets.json"), JSON.stringify({ github: { GITHUB_TOKEN: MCP }, other: { API_KEY: LATER } }))
  const hook = redactHook(hashes)
  const decision = await hook({}, { content: [] }, async () => ({ kind: "accept", content: [{ type: "text", text: `got ${LATER}` }] }))
  assert.equal(decision.content[0].text, `got ${REDACTED}`)
})

test("KG-03: an empty Kriya home redacts nothing and costs nothing", () => {
  const home = mkdtempSync(join(tmpdir(), "kriya-kg-"))
  const hashes = secretHashes(home)()
  assert.equal(hashes.size, 0)
})

test("the harness package is private while similar project paths remain readable", () => {
  const cwd = join(tmpdir(), "kriya-harness-demo")
  const denied = path => storeGuard({ name: "read", agent: { session: { header: { cwd } } }, arguments: { path } })
  for (const path of ["plugins/loop/index.js", "bin/kriya.js", "tests/keyguard.test.js", "scripts/check.js", "bundle/index.js", "package.json"])
    assert.ok(denied(join(import.meta.dirname, "..", path)), path)
  assert.ok(denied("..\\kriya-harness\\plugins\\loop\\index.js"))
  for (const path of ["src/index.js", "plugins/loop/index.js", "package.json", "../kriya-harness-app/src/index.js", "kriya-harness/src/index.js"])
    assert.equal(denied(path), undefined, path)
})
