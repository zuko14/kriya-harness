import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startFakeKriya } from "../../fake-kriya.js"
import { freshHome, ROOT } from "../../helpers.js"
import { safeRealpath } from "../../../src/skill-switches.js"

// Harness 3.0 HX0 spikes and regression snapshots on the real, pinned DSH with
// a scripted model (the fake Kriya gateway). A throwaway Kriya home per run;
// the spike plugin (./spike-plugin) is linked into that home's kriya-run
// profile and inserted through the home's cordis.patch.yml, DSH's documented
// user patch layer, so the bundle and DSH stay untouched. Nothing leaves this
// machine.

export const SPIKE_PLUGIN = join(ROOT, "tests", "fixtures", "hx", "spike-plugin")

// Engines with their own model calls stay off unless a test turns them on, as in the other *-run tests
export const QUIET = { KRIYA_LOOP_GUARD: "off", KRIYA_STRICT_LOOP: "off", KRIYA_DEFENSIVE: "off", KRIYA_RECON: "off", KRIYA_JIT_TOOLS: "off", KRIYA_ROUTER: "off", KRIYA_WORK_MODES: undefined, KRIYA_WORK: undefined, KRIYA_RUN_RECORD: undefined }

export function kriya(args, cwd, env = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, env: { ...process.env, ...QUIET, ...env } })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 180_000)
    child.on("exit", (code) => {
      clearTimeout(timer)
      done({ code, stdout, stderr })
    })
  })
}

export function folder(files = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-hx-")))
  mkdirSync(join(dir, ".git"))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}

/** Links the spike plugin into the home's profile and writes the home patch (DSH's user layer). */
export async function installSpike(home, profile = "kriya-run", patch = "") {
  const { ensureProfile } = await import("../../../src/profiles.js")
  const dir = ensureProfile(profile)
  const link = join(dir, "node_modules", "@kriya-hx", "spike")
  mkdirSync(join(dir, "node_modules", "@kriya-hx"), { recursive: true })
  if (!existsSync(link)) symlinkSync(SPIKE_PLUGIN, link, process.platform === "win32" ? "junction" : "dir")
  writeFileSync(join(home, "cordis.patch.yml"), `- insert:\n    - id: kriya-hx-spike\n      name: '@kriya-hx/spike'\n${patch}`)
}

/**
 * One headless run: a fresh home, a fake Kriya with the scripted `chat`, an optional
 * spike plugin and extra home patch rows. @returns the run, the model requests and the spike's notes
 */
export async function spikeRun({ chat, spike, patch = "", job = "Do the task", args = [], mode = "auto", env = {}, dir = folder(), fake: script = {}, home: keep, answer } = {}) {
  const home = keep ?? freshHome()
  process.env.KRIYA_HOME = home
  const out = join(home, "spike.jsonl")
  if (spike !== undefined || patch) await installSpike(home, "kriya-run", spike !== undefined ? patch : "")
  if (spike === undefined && patch) writeFileSync(join(home, "cordis.patch.yml"), patch)
  const asked = []
  // answer: what the person says, on their phone, to every approval ("approved" or "declined")
  const onApproval = answer && ((request) => (asked.push(request), setTimeout(() => fake.answer(request.id, answer), 50)))
  const fake = await startFakeKriya({ approveAfter: 0, models: ["budget", "balanced"], ...(onApproval && { onApproval }), ...script, chat })
  const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })
  if (login.code !== 0) throw new Error(`login failed: ${login.stderr}`)
  const run = await kriya(["run", "--mode", mode, ...args, job], dir, { KRIYA_HOME: home, HX_SPIKE: spike ?? "", HX_SPIKE_OUT: out, ...env })
  const chats = fake.state.requests.filter((r) => r.path === "/chat/completions")
  await fake.close()
  const notes = existsSync(out) ? readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []
  return { run, chats, notes, home, dir, asked }
}

/** Every file under `root` whose text contains `needle` (paths relative to root). */
export function filesContaining(root, needle) {
  const found = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stat = statSync(path, { throwIfNoEntry: false })
      if (!stat) continue
      if (stat.isDirectory()) {
        if (name !== "node_modules") walk(path)
      } else if (stat.size < 20_000_000 && readFileSync(path, "utf8").includes(needle)) found.push(path.slice(root.length + 1).replace(/\\/g, "/"))
    }
  }
  walk(root)
  return found
}

export const toolNames = (body) => (body?.tools ?? []).map((t) => t.function?.name ?? t.name)
export const lastUser = (body) => JSON.stringify(body?.messages?.findLast((m) => m.role === "user")?.content ?? "")

/** A request body with this run's folder, home, ids and call ids replaced, so two runs compare byte for byte. */
export const normalized = (run, body) => {
  const variants = (value) => {
    const once = JSON.stringify(value).slice(1, -1)
    const twice = JSON.stringify(once).slice(1, -1)
    return [...new Set([twice, once, value])].sort((a, b) => b.length - a.length)
  }
  let out = JSON.stringify(body)
  for (const v of variants(run.dir)) out = out.split(v).join("<dir>")
  for (const v of variants(run.home)) out = out.split(v).join("<home>")
  return out
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/call_[A-Za-z0-9_-]+/g, "<call>")
}
