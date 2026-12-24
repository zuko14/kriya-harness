import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { addNever } from "../src/never-send.js"
import { labelRecall, nearWords, RECALL_LABEL } from "../src/recall.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome } from "./helpers.js"

// Harness 4.x H4-29: recall that offers near words (src/recall.js).

test("H4-29a: ten word pairs: five are near, five must give nothing", () => {
  // [what was searched, a name the project has, what is offered]
  const near = [
    ["refunds", "refund", ["refund"]],
    ["refund", "refundsPage", ["refunds", "refundsPage"]],
    ["parsing", "parseDate", ["parse", "parseDate"]],
    ["retries", "retry_limit", ["retry", "retry_limit"]],
    ["invoiced", "InvoiceTotal", ["invoice", "InvoiceTotal"]],
  ]
  const far = [
    ["cat", "category"],
    ["port", "report"],
    ["form", "formatDate"],
    ["user", "useState"],
    ["auth", "author"],
  ]
  for (const [query, name, offered] of near) assert.deepEqual(nearWords(query, [name]), offered, `${query} / ${name}`)
  for (const [query, name] of far) assert.deepEqual(nearWords(query, [name]), [], `${query} / ${name}`)
  // At most eight, and never the searched word itself
  const many = Array.from({ length: 30 }, (_, i) => `refund${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[i % 26]}x${i}`)
  assert.equal(nearWords("refunds", many).length, 8)
  assert.deepEqual(nearWords("refund", ["refund"]), [])
})

const answer = async (cwd, query, text = "No prior session matches found.", name = "session_search") => {
  const exec = { name, arguments: { query }, agent: { session: { header: { cwd } } } }
  return (await labelRecall(exec, { content: [{ type: "text", text }] }, async () => ({ kind: "accept" }))).content.map((b) => b.text)
}

test("H4-29b: only an empty session_search gets them, after the label and DSH's line, from the project's own names", async () => {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-near-")))
  execFileSync("git", ["init", "-q"], { cwd: dir })
  mkdirSync(join(dir, "secret"))
  writeFileSync(join(dir, "pay.js"), "export function refundOrder(id) {}\n")
  writeFileSync(join(dir, "secret", "plan.js"), "export function refundHiddenThing() {}\n")
  addNever(join(dir, "secret"))

  const [label, dsh, also] = await answer(dir, "refunds")
  assert.equal(label, RECALL_LABEL)
  assert.equal(dsh, "No prior session matches found.")
  assert.match(also, /near words.*: refund, refundOrder\.$/)
  assert.doesNotMatch(also, /Hidden/, "a never-send file gives no names")

  assert.equal((await answer(dir, "refunds", "Session search results (1):")).length, 2, "a hit gets no suggestions")
  assert.equal((await answer(dir, "zebra")).length, 2, "nothing near, nothing added")
  assert.equal((await answer(dir, "refunds", "No prior session matches found.", "session_event_search")).length, 2)
  // A list that can't be read isn't an empty one: no names at all
  writeFileSync(join(process.env.KRIYA_HOME, "egress", "never.json"), "{")
  assert.equal((await answer(dir, "refunds")).length, 2)
})
