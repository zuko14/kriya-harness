import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { savedMedia } from "../src/connector-media.js"
import { addServer, updateServer } from "../src/my-mcp.js"
import { PNG, startMedia } from "./fixtures/media-server.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Real pinned DSH, isolated fake model and loopback service.
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))

test("H4-20n: unqualified paid jobs and pricing probes are blocked even with approval", { timeout: 300_000 }, async () => {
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
  for (const result of results) assert.match(result,/offline/)
  assert.equal(asked.length,0)
  assert.deepEqual(media.state.calls,[])
  assert.deepEqual(media.state.gets,[])
  assert.deepEqual(savedMedia(home),[])
  assert.ok(!existsSync(join(home,"connectors","spend.json")))
})
