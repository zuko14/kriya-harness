import { spawn, spawnSync } from "node:child_process"
import { createServer as createHttp } from "node:http"
import { createServer } from "node:net"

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

const app = spawn(start.replaceAll("{port}", String(port)), { shell: true, detached: !win, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" } })
let said = ""
let ended
app.stderr.on("data", (chunk) => (said = (said + chunk).slice(-2000)))
app.on("error", (error) => (ended = error.message))
app.on("exit", (code) => (ended = `it stopped with exit ${code ?? "none"}`))

function stop() {
  if (ended || !app.pid) return
  if (win) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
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
    answers[path] = { status: response.status, type: (response.headers.get("content-type") ?? "").split(";")[0].trim(), ...(body.length <= MAX_BODY && { body: body.toString() }) }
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
const lastWords = said.trim().split("\n").findLast((l) => /error/i.test(l)) ?? said.trim().split("\n").at(-1)
const error = origin ? undefined : `${ended ?? `nothing answered on the port in PORT within ${seconds} seconds`}${lastWords ? ` (${lastWords.trim().slice(0, 300)})` : ""}`
stop()
// On Windows an app that is still ending holds its folder
for (const end = Date.now() + 5000; !ended && Date.now() < end; ) await new Promise((next) => setTimeout(next, 20))
process.stdout.write(`\nkriya-starter:${JSON.stringify({ answers, ...(error && { error }) })}\n`, () => process.exit(0))
