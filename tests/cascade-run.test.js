import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { confirmCheck } from "../src/verify.js"
import { startFakeKriya } from "./fake-kriya.js"
import { freshHome, ROOT } from "./helpers.js"

// Cascade end to end on the real, pinned DSH (CS-RUN-01, 2026-12-05): Kriya offers three levels
// (escalation designs, balanced builds, budget scouts). The lead runs on the head with only its
// planning tools and the scout dossier; the step's builder runs on the coder. The same request on
// plain Orchestration is the "before" for the first request's size. Nothing leaves this machine.

function kriya(args, cwd, env = {}) {
  return new Promise((done) => {
    const off = {
      KRIYA_LOOP_GUARD: "off",
      KRIYA_STRICT_LOOP: "off",
      KRIYA_DEFENSIVE: "off",
      KRIYA_RECON: "off",
      KRIYA_JIT_TOOLS: "off",
      KRIYA_ROUTER: "off",
      KRIYA_LOOP: "off",
      KRIYA_LOOP_V2: "off",
      KRIYA_BUDGET: "off",
      KRIYA_ANCHOR: "off",
      KRIYA_BROWSER: "off",
      KRIYA_CARTRIDGES: "off",
      KRIYA_ORCHESTRA: "off"
    }
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_") || k === "KRIYA_HOME")
    )
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], {
      cwd,
      env: { ...base, ...off, KRIYA_LOCAL_MODEL: "off", ...env }
    })
    let stderr = ""
    child.stdout.on("data", () => {})
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 200_000)
    child.on("exit", (code) => (clearTimeout(timer), done({ code, stderr })))
  })
}

const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n")
const BUILDER = "Do only this step, then stop."

async function once(levels) {
  freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-cascade-run-")))
  mkdirSync(join(dir, ".git"))
  writeFileSync(join(dir, "check.js"), 'console.log("CS-CHECK: ok")\n')
  writeFileSync(join(dir, "holidays.js"), "export function holidaysFor(location) { return [] }\n")
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "commonjs", scripts: { test: "node check.js" } }))
  confirmCheck(dir, "npm test")
  const seen = []
  const fake = await startFakeKriya({
    approveAfter: 0,
    orchestra: levels,
    chat: (body) => {
      const first = textOf(body.messages.find((m) => m.role === "user")?.content)
      const system = textOf(body.messages.find((m) => m.role === "system")?.content)
      const builder = first.includes(BUILDER)
      const results = body.messages.filter((m) => m.role === "tool").length
      const tools = (body.tools ?? []).map((t) => t.function?.name)
      seen.push({
        model: body.model,
        builder,
        tools,
        toolChars: JSON.stringify(body.tools ?? []).length,
        chars: JSON.stringify(body.messages).length + JSON.stringify(body.tools ?? []).length,
        last: textOf(body.messages.filter((m) => m.role === "tool").at(-1)?.content).slice(0, 600),
        dossier: system.includes("<scout_dossier>") || first.includes("<scout_dossier>"),
        cascade: system.includes("This is a Cascade session")
      })
      if (!body.tools?.length) return { content: "Title" }
      if (builder) return { content: "Built." }
      if (results === 0)
        return {
          toolCall: {
            name: "kriya_plan",
            args: {
              goal: "Holiday calendars per location",
              steps: [
                {
                  title: "Return the location's holidays from holidaysFor",
                  done_when: "npm test exits 0",
                  files: ["holidays.js"]
                }
              ]
            }
          }
        }
      if (results === 1) return { toolCall: { name: "kriya_step", args: { step: 1 } } }
      return { content: "Done." }
    }
  })
  try {
    const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT)
    assert.equal(login.code, 0, login.stderr)
    const run = await kriya(
      ["run", "--loop", "--orchestra", "Implement holiday calendars per location in holidays.js"],
      dir
    )
    return { run, seen }
  } finally {
    await fake.close()
  }
}

test(
  "CS-RUN-01: Cascade: the head plans with its planning tools and the scout dossier; the coder builds; first request smaller than Orchestration's (real DSH)",
  { timeout: 400_000 },
  async () => {
    const before = await once({ head: "escalation", worker: "budget" })
    const after = await once({
      head: "escalation",
      worker: "budget",
      coder: "balanced"
    })
    const leadOf = (r) => r.seen.find((s) => !s.builder && s.tools.length)
    const report = JSON.stringify(
      {
        exit: after.run.code,
        seen: after.seen.map(({ tools, ...s }) => ({
          ...s,
          tools: tools.length
        })),
        lead: leadOf(after)?.tools,
        stderr: after.run.stderr.slice(-1500)
      },
      null,
      1
    )
    assert.equal(before.run.code, 0, before.run.stderr.slice(-1500))
    assert.equal(after.run.code, 0, report)
    const lead = leadOf(after)
    // The lead runs on the head, as Cascade, with the dossier and only planning tools
    assert.equal(lead.model, "escalation", report)
    assert.ok(lead.cascade && lead.dossier, report)
    for (const name of ["kriya_plan", "kriya_step", "kriya_scout", "read", "grep"])
      assert.ok(lead.tools.includes(name), `${name} offered\n${report}`)
    for (const name of ["bash", "edit", "write"]) assert.ok(!lead.tools.includes(name), `${name} hidden\n${report}`)
    // The builder: on the coder, with its own full tools (the lead's mask never reaches it)
    const builders = after.seen.filter((s) => s.builder && s.tools.length)
    assert.ok(builders.length >= 1, report)
    assert.ok(
      builders.every((b) => b.model === "balanced"),
      report
    )
    assert.ok(builders[0].tools.includes("edit") && builders[0].tools.includes("bash"), report)
    // Orchestration's builder ran on its worker, as before
    assert.ok(before.seen.filter((s) => s.builder && s.tools.length).every((b) => b.model === "budget"))
    const was = leadOf(before)
    assert.ok(lead.toolChars < was.toolChars, `schemas ${was.toolChars} → ${lead.toolChars}`)
    console.log(
      `CS-RUN-01 first lead request: Orchestration ${was.tools.length} tools, ${was.toolChars} schema chars, ${was.chars} chars in all → Cascade ${lead.tools.length} tools, ${lead.toolChars} schema chars, ${lead.chars} chars in all (dossier included); builder ${builders[0].tools.length} tools, ${builders[0].toolChars} schema chars`
    )
  }
)
