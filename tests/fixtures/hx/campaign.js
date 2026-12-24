import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { createCampaign, readCampaign, startCampaign, startCampaigns } from "../../../src/campaigns.js"
import { safeRealpath } from "../../../src/skill-switches.js"

// Campaigns without a model: real git, real copies and real checks; only what a session would do is scripted.

export const ON = { ...process.env, KRIYA_AUTOMATIONS: "on", KRIYA_STANDALONE: "on", KRIYA_RUN_RECORD: "on", KRIYA_VERIFY_CHECK: undefined, KRIYA_AUTO_CHECK: undefined, KRIYA_START_TIER: undefined, KRIYA_AUTOMATION_CHILD: undefined, KRIYA_GOVERNOR: undefined }
export const g = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
export const put = (root, files) => {
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), body)
  }
}

/** A project in git with one commit. Its check, `node check.js`, fails while a file named BROKEN is there */
export function repo(files = {}) {
  const root = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-camp-")))
  put(root, { "check.js": `import { existsSync } from "node:fs"\nif (existsSync("BROKEN")) { console.log("Error: BROKEN is there"); process.exit(1) }\n`, "package.json": `{"type":"module"}\n`, ...files })
  g(root, "init", "-q", "-b", "main")
  g(root, "config", "user.email", "t@example.com")
  g(root, "config", "user.name", "T")
  g(root, "add", "-A")
  g(root, "commit", "-q", "-m", "start")
  return root
}

/** Stands in for DSH's confined shell: the command, its exit code and output, ended by the signal or its time */
export const plainShell = () => (command, { tree, env, signal, timeoutMs }) =>
  new Promise((done) => {
    const child = spawn(command, { shell: true, cwd: tree, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...env }, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    let timedOut = false
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (output += d))
    const timer = setTimeout(() => ((timedOut = true), child.kill("SIGKILL")), timeoutMs)
    const stop = () => child.kill("SIGKILL")
    signal?.addEventListener("abort", stop, { once: true })
    if (signal?.aborted) stop()
    child.on("close", (exitCode) => (clearTimeout(timer), signal?.removeEventListener("abort", stop), done({ exitCode, timedOut, aborted: Boolean(signal?.aborted), output })))
  })

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function until(find, what = "it never came", seconds = 40) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(20)) {
    const found = await find()
    if (found) return found
  }
  throw new Error(what)
}
export const asleep = () => ({ held: 0, times: 0, hold() { this.held++; this.times++; let once = true; return () => once && ((once = false), this.held--) } })

/** A runner over scripted sessions: `does[phase]` gets { cwd, prompt, signal, n } and may give { code, said, errors } */
export function runner(home, does, more = {}) {
  const seen = []
  const counts = {}
  const awake = more.awake ?? asleep()
  const session = async ({ key, phase, prompt, cwd, check, signal, minutes }) => {
    const pid = key.split("/")[1]
    const n = (counts[key] = (counts[key] ?? 0) + 1)
    const one = { key, pid, prompt, cwd, check, minutes, mode: phase.mode, from: Date.now() }
    seen.push(one)
    const out = (await (does[key] ?? does[pid] ?? does.any)?.({ cwd, prompt, signal, n, key })) ?? {}
    one.to = Date.now()
    return { code: 0, said: "", errors: "", ...out }
  }
  const camp = startCampaigns({ home, env: ON, session, shell: plainShell, awake, every: 30, log: (t) => (more.logged ?? []).push(t), ...more.options })
  return { ...camp, seen, awake }
}

export const phases = (...list) => list.map((p, i) => ({ label: String(i + 1), title: `Part ${i + 1}`, prompt: `Do part ${i + 1}.`, check: "node check.js", ...p }))
export async function begin(home, project, list, more = {}) {
  const c = createCampaign({ project, title: "Test plan", phases: phases(...list), ...more }, home)
  return startCampaign(c.id, { home, env: ON })
}
export const stateOf = (id, pid, home) => readCampaign(id, home).phases.find((p) => p.id === pid)
export const ended = (id, home, status = "finished") => until(() => readCampaign(id, home).status === status, `campaign didn't end: ${readFileSync(join(home, "campaigns", `${id}.json`), "utf8").slice(0, 6000)}`)
export const at = (id, pid, state, home) => until(() => stateOf(id, pid, home).state === state && stateOf(id, pid, home), `${pid} isn't ${state}: ${JSON.stringify(stateOf(id, pid, home))}`)
