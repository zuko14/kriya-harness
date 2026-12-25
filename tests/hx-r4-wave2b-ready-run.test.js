import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { confirmRecipe, listLeases, readRecipe } from "../src/ready.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"
import { startDb } from "./fixtures/ready-db.js"
import { spikeRun } from "./fixtures/hx/spike.js"

// Harness 4.0 H4-16 on the real, pinned DSH with a scripted model: a lead's swarm of three real `kriya run` children, each
// in a worktree its recipe set up through DSH's own sandboxed shell, each proved by the project's check.

const PASSWORD = "Zx9-ready-7Qp2mL"
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, encoding: "utf8" })
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))

test("H4-16n: three real agents at once, each on its own port and database, pass the project's check; nothing crosses, leaks or stays", { timeout: 300_000 }, async () => {
  const databases = new Map()
  const db = await startDb({ databases, password: PASSWORD, patienceMs: 45_000 })
  const home = freshHome()
  const root = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-ready-")))
  cpSync(join(ROOT, "tests", "fixtures", "ready"), root, { recursive: true })
  mkdirSync(join(root, ".kriya"))
  // Setup may write in its copy and the temp folder: this tries a folder that is neither (the project here is in temp)
  const outside = join(ROOT, `.ready-escaped-${process.pid}`)
  const escape = `import { writeFileSync } from "node:fs"\ntry { writeFileSync(${JSON.stringify(outside)}, "x") } catch {}\n`
  const recipe = { prepare: "node escape.mjs && node db.mjs create {db}", cleanup: "node db.mjs drop {db}", env: ["DB_PASSWORD"], set: { PORT: "{port}", DB_NAME: "{db}", DB_PORT: String(db.port) }, checks: ["npm test"] }
  for (const [file, text] of Object.entries({ "defaults.json": JSON.stringify({ port: 19_788, db: "shared" }), "package.json": JSON.stringify({ name: "app", scripts: { test: "node check.mjs" } }), ".gitignore": ".env\n", ".env": `DB_PASSWORD=${PASSWORD}\n`, "escape.mjs": escape, ".kriya/worktree.json": JSON.stringify(recipe, null, 2) })) writeFileSync(join(root, file), text)
  git(root, "init", "-q")
  git(root, "config", "core.autocrlf", "false")
  git(root, "add", "-A")
  git(root, "commit", "-qm", "start")
  confirmRecipe(root, readRecipe(root, home).id, home)
  const parts = [0, 1, 2].map((i) => ({ id: `p${i}`, title: `Part ${i}`, task: `PART ${i}: write p${i}.txt`, paths: [`p${i}.txt`] }))
  let report = ""
  const { run, chats } = await spikeRun({
    home,
    dir: root,
    job: "LEAD: split it",
    args: ["--work", "swarm"],
    env: { KRIYA_SWARM2: "on", KRIYA_SWARM_CONCURRENCY: "3" },
    chat: (body) => {
      // A child that asks its model is on its way to the check
      db.alive()
      if (!body.tools?.length) return { content: "Title" }
      const said = body.messages.filter((m) => m.role === "user").map((m) => textOf(m.content)).join("\n")
      const results = body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
      const part = /PART (\d): write (\S+)/.exec(said)
      if (!part) {
        if (!results.length) return { toolCall: { name: "kriya_swarm", args: { parts } } }
        report = results.at(-1)
        return { content: "Done." }
      }
      if (!results.length) return { toolCall: { name: "write", args: { file_path: part[2], content: "new\n" } } }
      if (results.length === 1) return { toolCall: { name: "kriya_verify", args: {} } }
      return { content: `Done: ${results.at(-1).slice(0, 300)}` }
    },
  })
  db.close()
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.match(report, /3 of 3 parts applied/, report)
  assert.equal(db.met, 3, "all three were at their check at the same moment")
  for (const i of [0, 1, 2]) assert.equal(readFileSync(join(root, `p${i}.txt`), "utf8"), "new\n")
  const verified = chats.map((c) => c.body.messages.at(-1)).filter((m) => m?.role === "tool" && /pass/i.test(textOf(m.content)) && /npm test/.test(textOf(m.content)))
  assert.ok(verified.length >= 3, "each child's own kriya_verify passed")
  assert.ok(!JSON.stringify(chats.map((c) => c.body)).includes(PASSWORD), "the password reached no request")
  const escaped = existsSync(outside)
  rmSync(outside, { force: true })
  if (process.platform !== "win32") assert.equal(escaped, false, "setup is confined to its copy")
  assert.deepEqual([...databases.keys()], [])
  assert.deepEqual(listLeases(home), [])
  assert.equal(git(root, "worktree", "list").trim().split("\n").length, 1)
})
