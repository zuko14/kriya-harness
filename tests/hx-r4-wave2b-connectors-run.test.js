import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { previewOf, savedMedia } from "../src/connector-media.js"
import { addServer, updateServer } from "../src/my-mcp.js"
import { PNG, startMedia } from "./fixtures/media-server.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Harness 4.0 H4-20 on the real, pinned DSH with a scripted model and a loopback service: the person approves one paid
// call, code waits for its job, the picture is saved, an address on this computer is refused, and the second paid call is
// over the limit. No stub resolver here: this is the guard as it ships.

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))

test("H4-20n: one approval, one paid call, no model turn spent waiting; the file is saved, loopback refused, the limit holds", { timeout: 300_000 }, async () => {
  const media = await startMedia({
    slow: 1,
    result: (name, _args, state) => (name === "get_job_result" ? { content: [{ type: "text", text: JSON.stringify({ url: `http://127.0.0.1:${new URL(state.base).port}/a.png`, credits_used: 2 }) }, { type: "image", mimeType: "image/png", data: PNG.toString("base64") }] } : undefined),
  })
  const home = freshHome()
  addServer({ id: "studio", name: "Studio", transport: "http", url: media.url }, home)
  updateServer("studio", { limit: { calls: 1 } }, home)
  const dir = folder()
  const { run, chats, asked } = await spikeRun({
    home,
    dir,
    args: ["--long-jobs", "--inline-ui"],
    mode: "ask",
    answer: "approved",
    job: "Make a picture of a cat",
    chat: (body) => {
      if (!body.tools?.length) return { content: "Cat" }
      const results = body.messages.filter((m) => m.role === "tool")
      // A call that makes no file, with the card's data on: it must come back as it always did
      if (results.length === 2) return { toolCall: { name: "mcp__studio__get_pricing", args: { model: "a/b" } } }
      return results.length < 2 ? { toolCall: { name: "mcp__studio__make", args: { model: "a/b", prompt: `cat ${results.length}` } } } : { content: "Done." }
    },
  })
  await media.close()
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const results = chats.at(-1).body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
  assert.equal(results.length, 3)
  assert.match(results[0], /Kriya waited for this job[\s\S]*Kriya saved 1 file[\s\S]*Not saved: one from 127\.0\.0\.1[\s\S]*Untrusted content from an MCP server/)
  assert.match(results[1], /1 of at most 1 paid call/)
  assert.match(results[2], /^\[Untrusted content from an MCP server[\s\S]*0\.25 per image/)
  assert.equal(asked.length, 1, "the refused call never reached the person")
  assert.match(JSON.stringify(asked[0]), /paid call 1 of at most 1 this session/)
  assert.deepEqual(media.state.calls.map((c) => c.name), ["get_pricing", "make", "check_job", "check_job", "get_job_result", "get_pricing"])
  assert.equal(media.state.gets.length, 0, "nothing was fetched from this computer")
  const [file] = savedMedia(home)
  assert.ok(existsSync(join(dir, "kriya-media", file.name)))
  assert.deepEqual(readFileSync(file.path), PNG)
  assert.equal(previewOf(file.name, home).data, PNG.toString("base64"))
  const [spent] = Object.values(JSON.parse(readFileSync(join(home, "connectors", "spend.json"), "utf8")))
  assert.deepEqual(spent, { studio: { calls: 1, micros: 2_000_000 } })
})
