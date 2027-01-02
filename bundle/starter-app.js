import { spawn, spawnSync } from "node:child_process"
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs"
import { createServer as createHttp } from "node:http"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Self-contained so the sandbox can keep the Harness source tree private.
const ERROR = /^\W*(?:Uncaught )?(?:[\w$]+\.)*[\w$]*(?:Error|Exception)\b[^:]{0,80}:/
function errorLine(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !/^Node\.js v\d/.test(l))
  return lines.findLast((l) => ERROR.test(l)) ?? lines.findLast((l) => /error/i.test(l) && !/^at /.test(l)) ?? lines.at(-1) ?? ""
}

// Starts an app, asks it for some paths on this computer, prints what it answered and stops it. src/starter.js runs
// this as one command, inside the session's own sandbox, so an app never runs with more than the agent's shell has.
// With `hold` (a scenario, src/scenario.js) it keeps the app up instead, until that port is asked to let go: the first
// answer there says where the app is, and it is only given once the app answers.

const { start, paths, seconds, port: given, hold, holdSeconds } = JSON.parse(Buffer.from(process.argv[2], "base64url").toString())
const MAX_BODY = 64 * 1024
const win = process.platform === "win32"

const port = given ?? await new Promise((done, fail) => {
  const probe = createServer().on("error", fail)
  probe.listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address()
    probe.close(() => done(free))
  })
})

// A session's sandbox on Windows lets no program in it start another with a pipe, or with a window of its own to hide:
// there what the app says on stderr goes to a file
const notes = win && mkdtempSync(join(tmpdir(), "kriya-app-said-"))
const log = win && openSync(join(notes, "stderr"), "w")
const app = spawn(start.replaceAll("{port}", String(port)), { shell: true, detached: !win, stdio: ["ignore", "ignore", win ? log : "pipe"], env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" } })
let said = ""
let ended
if (win) closeSync(log)
else app.stderr.on("data", (chunk) => (said = (said + chunk).slice(-2000)))
app.on("error", (error) => (ended = error.message))
app.on("exit", (code) => (ended = `it stopped with exit ${code ?? "none"}`))

function stop() {
  if (ended || !app.pid) return
  // In the sandbox taskkill may not see the processes; what is left then ends with the command (the sandbox's own job)
  if (win) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" }).status === 0 || app.kill()
  else
    try {
      process.kill(-app.pid, "SIGKILL")
    } catch {
      // Gone already
    }
}
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
  process.on(signal, () => {
    stop()
    process.exit(1)
  })

// `localhost` is ::1 for some servers and 127.0.0.1 for others
let origin
const until = Date.now() + seconds * 1000
while (!origin && !ended && Date.now() < until) {
  for (const host of ["127.0.0.1", "[::1]"])
    try {
      const response = await fetch(`http://${host}:${port}${paths[0]}`, { redirect: "manual", signal: AbortSignal.timeout(5000) })
      await response.arrayBuffer()
      origin = `http://${host}:${port}`
      break
    } catch {
      // Not up yet
    }
  if (!origin) await new Promise((next) => setTimeout(next, 100))
}

const answers = {}
for (const path of origin ? paths : [])
  try {
    const response = await fetch(origin + path, { redirect: "manual", signal: AbortSignal.timeout(10_000) })
    const body = Buffer.from(await response.arrayBuffer())
    const location = response.headers.get("location")
    answers[path] = { status: response.status, ...(location && { location }), type: (response.headers.get("content-type") ?? "").split(";")[0].trim(), ...(body.length <= MAX_BODY && { body: body.toString() }) }
  } catch (error) {
    answers[path] = { error: ended ?? String(error?.cause?.message ?? error?.message ?? error) }
  }
if (hold && origin)
  await new Promise((done) => {
    let asked = false
    const control = createHttp((req, res) => {
      asked = true
      res.writeHead(200, { "content-type": "text/plain" }).end(origin)
      if (req.url === "/stop") done()
    }).on("error", done)
    control.listen(hold, "127.0.0.1")
    app.on("exit", done)
    setTimeout(done, holdSeconds * 1000)
    // In a sandbox with a network of its own nobody can come to ask
    setTimeout(() => asked || done(), 15_000)
  })
if (win) said = readFileSync(join(notes, "stderr"), "utf8").slice(-2000)
const lastWords = errorLine(said)
const error = origin ? undefined : `${ended ?? `nothing answered on the port in PORT within ${seconds} seconds`}${lastWords ? ` (${lastWords.slice(0, 300)})` : ""}`
stop()
// On Windows an app that is still ending holds its folder
for (const end = Date.now() + 5000; !ended && Date.now() < end; ) await new Promise((next) => setTimeout(next, 20))
if (win)
  try {
    rmSync(notes, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Still held by an app that wouldn't end; the answer matters more than one file in the temp folder
  }
process.stdout.write(`\nkriya-starter:${JSON.stringify({ answers, ...(error && { error }) })}\n`, () => process.exit(0))
