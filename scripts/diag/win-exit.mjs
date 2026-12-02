// Diagnosis (Windows CI only): which part of a signed-in `kriya run` trips libuv's
// "!(handle->flags & UV_HANDLE_CLOSING)" assertion at exit.
import { spawn } from "node:child_process"

// Asynchronous: the fake Kriya below lives in this process and must keep answering
const spawnSync = (cmd, args, options) =>
  new Promise((done) => {
    const child = spawn(cmd, args, { cwd: options.cwd, env: options.env })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill(), options.timeout ?? 60_000)
    child.on("exit", (status) => (clearTimeout(timer), done({ status, stdout, stderr })))
  })
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..")
const report = (name, r) => console.log(`DIAG ${name}: exit=${r.status} ${/async\.c/.test(`${r.stderr}${r.stdout}`) ? "ASSERT" : ""} ${String(r.stderr).split("\n").filter((l) => /kriya:|Assertion|Error/.test(l)).slice(-3).join(" | ")}`)

// 1. Plain Node: fetch then process.exit
const { startFakeKriya } = await import(new URL("../../tests/fake-kriya.js", import.meta.url).href)
// The model: when the run says "write", one write tool call first, as the modes tests do
const fake = await startFakeKriya({
  chat: (body) => {
    if (!body.tools?.length) return { content: "Title" }
    const job = JSON.stringify(body.messages.filter((m) => m.role === "user"))
    const done = body.messages.filter((m) => m.role === "tool").length
    if (/write a file/.test(job) && done === 0) return { toolCall: { name: "write", args: { file_path: "note.txt", content: "hi\n" } } }
    return { content: "Done." }
  },
})
const node = (code) => spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 60_000 })
report("plain fetch then exit", await node(`await fetch(${JSON.stringify(fake.url)}); process.exit(0)`))
report("fetch with timeout signal then exit", await node(`await fetch(${JSON.stringify(fake.url)}, { signal: AbortSignal.timeout(5000) }); process.exit(0)`))
report("fetch then natural end", await node(`await fetch(${JSON.stringify(fake.url)})`))

// 2. kriya run, signed in to the fake, with parts turned off one at a time
const home = realpathSync(mkdtempSync(join(tmpdir(), "kriya-diag-")))
const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-diag-dir-")))
mkdirSync(join(dir, ".git"))
writeFileSync(join(dir, "a.txt"), "x")
const base = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_"))), KRIYA_HOME: home }
const kriya = (args, extra = {}) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd: dir, env: { ...base, ...extra }, encoding: "utf8", timeout: 120_000 })
report("login", await kriya(["login", "--url", fake.url, "--no-browser"]))
const traced = (extra) => ({ ...extra, NODE_OPTIONS: "--trace-exit" })
const variants = {
  "traced run, as is": traced({}),
  "traced run, no relay": traced({ KRIYA_RELAY: "off" }),
  "traced run, a write tool call": traced({ __job: "Please write a file" }),
  "traced run, a write tool call, no relay": traced({ KRIYA_RELAY: "off", __job: "Please write a file" }),
  "run, as is": {},
  "run, no relay": { KRIYA_RELAY: "off" },
  "run, no loop": { KRIYA_LOOP: "off" },
  "run, no browser tools": { KRIYA_BROWSER: "off" },
  "run, minimal": { KRIYA_MINIMAL: "on", KRIYA_LOOP: "off" },
  "run, --standalone": { __standalone: "1" },
}
for (const [name, extra] of Object.entries(variants)) {
  const { __standalone, __job, ...env } = extra
  const r = await kriya(["run", ...(__standalone ? ["--standalone"] : []), __job ?? "Say hello"], env)
  report(name, r)
  // Who called exit, and from where, for the runs that hit the assertion
  if (/async\.c/.test(`${r.stderr}${r.stdout}`) || /traced/.test(name)) console.log(`DIAG-TRACE ${name}:\n${String(r.stderr).split("\n").filter((l) => /Exited the environment|at |Assertion|pid|PID|\(node:/.test(l)).slice(0, 40).join("\n")}`)
}
await fake.close()
process.exit(0)
