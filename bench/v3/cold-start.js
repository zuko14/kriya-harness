// Harness 3.0 HX18 PT-ENG-01/02: cold start of `kriya` (web UI ready) for one checkout, as the
// median of RUNS runs after one warm-up. "Ready" = the launcher printed its address and GET on it
// answered (the token redirect). Signed out (a fresh KRIYA_HOME: Standalone, no keys), no local-model probe, nothing
// leaves this computer. Usage: node bench/v3/cold-start.js <checkout> [flags…]; prints one JSON line.
import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const [checkout, ...flags] = process.argv.slice(2)
const runs = Number(process.env.RUNS ?? 10)
const home = mkdtempSync(join(tmpdir(), "kriya-cold-"))
const bin = join(checkout, "bin", "kriya.js")

function once(port) {
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint()
    const child = spawn(process.execPath, [bin, "--standalone", "--no-open", "--port", String(port), ...flags], { cwd: home, env: { ...process.env, KRIYA_HOME: home, KRIYA_LOCAL_MODEL: "off", OPENROUTER_API_KEY: "" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" })
    let out = ""
    let done = false
    const finish = (value, error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        process.platform === "win32" ? child.kill() : process.kill(-child.pid, "SIGTERM")
      } catch {
        // gone
      }
      child.once("close", () => (error ? reject(error) : resolve(value)))
    }
    const timer = setTimeout(() => finish(null, new Error(`no address in 60 s: ${out.slice(-400)}`)), 60_000)
    const onData = async (b) => {
      out += b.toString()
      const m = /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.exec(out)
      if (!m || done) return
      child.stdout.off("data", onData)
      for (let i = 0; i < 200 && !done; i++) {
        // The token address answers with a redirect that sets the session cookie: any answer below 500 is "up"
        const ok = await fetch(m[0], { redirect: "manual" }).then((r) => r.status < 500, () => false)
        if (ok) return finish(Number(process.hrtime.bigint() - started) / 1e6)
        await new Promise((r) => setTimeout(r, 25))
      }
      finish(null, new Error("address never answered 200"))
    }
    child.stdout.on("data", onData)
    child.stderr.on("data", (b) => (out += b.toString()))
  })
}

const times = []
await once(6950)
for (let i = 0; i < runs; i++) times.push(await once(6951 + i))
times.sort((a, b) => a - b)
const median = runs % 2 ? times[(runs - 1) / 2] : (times[runs / 2 - 1] + times[runs / 2]) / 2
console.log(JSON.stringify({ checkout, flags, runs, medianMs: Math.round(median), minMs: Math.round(times[0]), maxMs: Math.round(times.at(-1)), node: process.version, platform: `${process.platform}-${process.arch}` }))
