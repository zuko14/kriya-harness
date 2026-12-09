import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

import { hostCall, ensureHost, stopHost } from "../src/edit/host/client.js"
import { isPipe, socketPath, tokenPath } from "../src/edit/host/paths.js"
import { fakeTools, linkDir, linkFile, pathEnv } from "./edit/fake-tools.js"
import { ROOT } from "./helpers.js"

// The Edit Host as a real detached process, in a temporary home, with a fake FFmpeg
// on PATH. Nothing here touches ~/.kriya; real media is in tests/edit/media/.

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const waitFor = async (check, ms = 8000) => {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await check()) return true
    await new Promise((done) => setTimeout(done, 25))
  }
  return false
}

async function world({ idle = 60_000, ttl, slow, extraEnv = {}, envLog = false } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kh-")))
  const root = join(home, "work")
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "kout-")))
  const bin = join(home, "bin")
  mkdirSync(root)
  const logFile = join(home, "tool-env.log")
  await fakeTools(home, bin, { slow, envLog: envLog ? logFile : null })
  const env = pathEnv(bin, { KRIYA_HOME: home, KRIYA_EDIT_ROOTS: root, KRIYA_EDIT_IDLE_MS: String(idle), ...(ttl ? { KRIYA_EDIT_TOKEN_TTL_MS: String(ttl) } : {}), ...extraEnv })
  const host = await ensureHost({ env, home })
  return { home, root, outside, env, host, envLog: logFile }
}

function http(port, method, path, { headers = {}, body, hostHeader = `127.0.0.1:${port}` } = {}) {
  return new Promise((done, fail) => {
    const data = body === undefined ? null : JSON.stringify(body)
    const req = request({ host: "127.0.0.1", port, method, path, headers: { host: hostHeader, ...(data ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString()
        let json = null
        try {
          json = JSON.parse(text)
        } catch {
          // A document
        }
        done({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on("error", fail)
    if (data) req.write(data)
    req.end()
  })
}

async function session(w) {
  const { token } = await hostCall(w.home, "POST", "/internal/launch")
  const res = await http(w.host.port, "POST", "/session", { body: { token } })
  assert.equal(res.status, 200)
  const cookie = res.headers["set-cookie"][0].split(";")[0]
  return (method, path, body, headers = {}) => http(w.host.port, method, path, { body, headers: { cookie, ...headers } })
}

test("ET-HOST-01: one Host per machine: a second start attaches, and it outlives whoever started it", async () => {
  const w = await world()
  try {
    assert.ok(alive(w.host.pid))
    const again = await ensureHost({ env: w.env, home: w.home })
    assert.equal(again.pid, w.host.pid)
    assert.equal(again.port, w.host.port)

    await stopHost(w.home)
    assert.ok(await waitFor(() => !alive(w.host.pid)))

    // Started by a process that then exits, as the harness or the daemon might
    const starter = spawn(process.execPath, ["--input-type=module", "-e", `import { ensureHost } from ${JSON.stringify(pathToFileURL(join(ROOT, "src/edit/host/client.js")).href)}; const h = await ensureHost({ env: process.env, home: process.env.KRIYA_HOME }); process.stdout.write(String(h.pid), () => process.exit(0))`], { env: w.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    let out = ""
    let err = ""
    starter.stdout.on("data", (d) => (out += d))
    starter.stderr.on("data", (d) => (err += d))
    const code = await new Promise((done) => starter.on("close", done))
    const pid = Number(out.trim())
    assert.ok(pid > 0, JSON.stringify({ code, out, err }))
    await new Promise((done) => setTimeout(done, 200))
    assert.ok(alive(pid), "the parent is gone, the Host isn't")
    assert.equal((await ensureHost({ env: w.env, home: w.home })).pid, pid)
    assert.equal((await ensureHost({ env: w.env, home: w.home })).port, w.host.port, "the port is stable, so an installed app keeps working")
  } finally {
    await stopHost(w.home)
  }
})

test("ET-HOST-01: a stale lock from a killed Host doesn't stop a new one", async () => {
  const w = await world()
  process.kill(w.host.pid, "SIGKILL")
  assert.ok(await waitFor(() => !alive(w.host.pid)))
  const next = await ensureHost({ env: w.env, home: w.home })
  try {
    assert.notEqual(next.pid, w.host.pid)
    assert.ok(alive(next.pid))
  } finally {
    await stopHost(w.home)
  }
})

test("ET-HOST-02: a launch token works once, expires, and never reaches a log", async () => {
  const w = await world({ ttl: 400 })
  try {
    const { token } = await hostCall(w.home, "POST", "/internal/launch")
    assert.equal((await http(w.host.port, "POST", "/session", { body: { token } })).status, 200)
    assert.equal((await http(w.host.port, "POST", "/session", { body: { token } })).status, 401, "single use")

    const late = (await hostCall(w.home, "POST", "/internal/launch")).token
    await new Promise((done) => setTimeout(done, 500))
    assert.equal((await http(w.host.port, "POST", "/session", { body: { token: late } })).status, 401, "expired")

    assert.equal((await http(w.host.port, "POST", "/session", { body: { token: "guess" } })).status, 401)
    const log = readFileSync(join(w.home, "edit", "host.log"), "utf8")
    assert.equal(log.includes(token) || log.includes(late), false)

    const cookie = (await http(w.host.port, "POST", "/session", { body: { token: (await hostCall(w.home, "POST", "/internal/launch")).token } })).headers["set-cookie"][0]
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Strict/)
  } finally {
    await stopHost(w.home)
  }
})

test("ET-SEC-09: a foreign Host or Origin is refused on every route; no session means 401; the socket is owner-only", async () => {
  const w = await world()
  try {
    const { port } = w.host
    assert.equal((await http(port, "GET", "/host")).status, 401)
    assert.equal((await http(port, "GET", "/host", { hostHeader: "evil.example" })).status, 403)
    assert.equal((await http(port, "GET", "/host", { hostHeader: `evil.example:${port}` })).status, 403, "DNS rebinding")
    assert.equal((await http(port, "GET", "/host", { headers: { origin: "http://evil.example" } })).status, 403)
    assert.equal((await http(port, "GET", "/host", { headers: { "sec-fetch-site": "cross-site" } })).status, 403)
    assert.equal((await http(port, "POST", "/session", { body: { token: "x" }, headers: { origin: "http://evil.example" } })).status, 403)
    assert.equal((await http(port, "POST", "/internal/launch")).status, 404, "the launch route is on the socket only")
    if (!isPipe(socketPath(w.home))) assert.equal(statSync(socketPath(w.home)).mode & 0o077, 0)
    else assert.ok(existsSync(tokenPath(w.home)) && !existsSync(join(w.home, "edit", "host.sock")))
    const res = await http(port, "GET", "/host")
    assert.equal(res.headers["access-control-allow-origin"], undefined, "no CORS, ever")
  } finally {
    await stopHost(w.home)
  }
})

test("ET-HOST-04: every document carries the COOP, COEP and CSP headers", async () => {
  const w = await world()
  try {
    const api = await session(w)
    for (const res of [await http(w.host.port, "GET", "/launch"), await api("GET", "/"), await api("GET", "/host"), await http(w.host.port, "GET", "/host")]) {
      assert.equal(res.headers["cross-origin-opener-policy"], "same-origin")
      assert.equal(res.headers["cross-origin-embedder-policy"], "require-corp")
      assert.match(res.headers["content-security-policy"], /default-src 'self'/)
      assert.match(res.headers["content-security-policy"], /frame-ancestors 'none'/)
      assert.equal(res.headers["x-content-type-options"], "nosniff")
    }
    const page = await http(w.host.port, "GET", "/launch")
    assert.match(page.text, /<script src="\/launch\.js">/)
    assert.doesNotMatch(page.text, /<script>/, "no inline script: the CSP would refuse it")
  } finally {
    await stopHost(w.home)
  }
})

test("ET-HOST-03: a path outside a project is refused on every route, including through a symlink", async () => {
  const w = await world()
  try {
    const api = await session(w)
    const folder = join(w.root, "film")
    mkdirSync(folder)
    writeFileSync(join(folder, "take.wav"), "x")
    writeFileSync(join(w.outside, "secret.wav"), "x")
    const linked = linkFile(join(w.outside, "secret.wav"), join(folder, "link.wav"))
    linkDir(w.outside, join(folder, "dir"))

    assert.equal((await api("POST", "/projects", { name: "Bad", folder: w.outside })).status, 403)
    assert.equal((await api("GET", `/browse?root=${encodeURIComponent(w.outside)}`)).status, 403)
    assert.equal((await api("GET", `/browse?root=${encodeURIComponent(join(folder, "dir"))}`)).status, 403)
    assert.equal((await api("GET", "/browse?root=/etc")).status, 403)
    const listing = await api("GET", `/browse?root=${encodeURIComponent(folder)}`)
    assert.equal(listing.status, 200)
    assert.ok(listing.json.entries.some((e) => e.name === "take.wav"))

    const made = await api("POST", "/projects", { name: "Film", folder })
    assert.equal(made.status, 200)
    const { id } = made.json
    assert.ok(existsSync(join(folder, "Film.kriya-edit")))

    for (const path of [join(w.outside, "secret.wav"), ...(linked ? [join(folder, "link.wav")] : []), join(folder, "dir", "secret.wav"), `${folder}/../../../etc/hosts`, "/etc/hosts"]) {
      const res = await api("POST", `/projects/${id}/assets`, { path })
      assert.ok([403, 404].includes(res.status), `${path}: ${res.status}`)
    }
    const good = await api("POST", `/projects/${id}/assets`, { path: join(folder, "take.wav") })
    assert.equal(good.status, 200, good.text)

    // An operation can't smuggle a path in, and a media id isn't a path
    assert.equal((await api("PATCH", `/projects/${id}`, { ops: [{ op: "add_asset", id: "x", kind: "video", fingerprint: "f", path: "/etc/hosts", linked: true, rights: "own", facts: {} }] })).json.diagnostics[0].code, "code_only")
    assert.equal((await api("GET", "/media/..%2F..%2Fetc%2Fhosts")).status, 404)
    assert.equal((await api("GET", "/tiles/..%2Fsecret?kind=peaks")).status, 404)
    assert.equal((await api("GET", "/projects/..%2F..")).status, 404)
    const upload = await http(w.host.port, "POST", `/projects/${id}/upload?name=${encodeURIComponent("../../../evil.mov")}`, { headers: { cookie: (await session(w).then(() => "")) } })
    assert.equal(upload.status, 401)
  } finally {
    await stopHost(w.home)
  }
})

test("projects: create, apply operations, survive a restart, with history replayable", async () => {
  const w = await world()
  try {
    let api = await session(w)
    const folder = join(w.root, "reel")
    mkdirSync(folder)
    writeFileSync(join(folder, "take.wav"), "x")
    const { id } = (await api("POST", "/projects", { name: "Reel", folder })).json
    const asset = (await api("POST", `/projects/${id}/assets`, { path: join(folder, "take.wav") })).json
    assert.equal(asset.facts.sampleRate, 48000)
    assert.equal(asset.path, "take.wav", "relative inside the project")

    const good = await api("PATCH", `/projects/${id}`, { ops: [{ op: "keep_range", asset: asset.id, from: 0, to: 705_600_000 }] })
    assert.deepEqual(good.json.diagnostics, [])
    const refused = await api("PATCH", `/projects/${id}`, { ops: [{ op: "ripple_delete", clip: "nope" }] })
    assert.equal(refused.status, 422)
    assert.equal(refused.json.diagnostics[0].code, "unknown_clip")

    assert.equal((await api("GET", "/projects")).json.projects[0].id, id)
    assert.equal((await api("GET", `/projects/${id}/plan`)).status, 200)
    assert.equal((await api("GET", `/projects/${id}/plan`)).json.duration > 0, true)
    assert.equal(readFileSync(join(folder, "Reel.kriya-edit"), "utf8").includes('"keep_range"'), false, "the file holds decisions, not operations")

    const lines = readFileSync(join(w.home, "edit", id, "ops.jsonl"), "utf8").trim().split("\n")
    assert.equal(lines.length, 2, "the asset and the cut; a refused change isn't history")

    await stopHost(w.home)
    await ensureHost({ env: w.env, home: w.home })
    api = await session(w)
    const back = (await api("GET", `/projects/${id}`)).json
    assert.equal(back.project.sequences[0].clips.length, 1)
    assert.equal(JSON.parse(readFileSync(join(folder, "Reel.kriya-edit"), "utf8")).history.length, 2, "a compact history mirrors into the file")
    assert.equal((await api("PATCH", `/projects/${id}`, { undo: true })).json.project.sequences[0].clips.length, 0)
  } finally {
    await stopHost(w.home)
  }
})

function findFile(dir, name) {
  if (!existsSync(dir)) return null
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      const hit = findFile(p, name)
      if (hit) return hit
    } else if (entry.name === name) return p
  }
  return null
}

test("ET-HOST-05: no child process's environment holds the device token", async () => {
  const w = await world({ envLog: true, extraEnv: { KRIYA_DEVICE_TOKEN: "sentinel-device-token", OPENROUTER_API_KEY: "sentinel-key" } })
  try {
    const api = await session(w)
    assert.equal((await api("GET", "/host")).status, 200)
    let logFile = w.envLog
    if (process.platform === "win32") {
      // Inside AppContainer, FFmpeg can write only to the output directory granted for a render job
      const folder = join(w.root, "env")
      mkdirSync(folder)
      writeFileSync(join(folder, "take.wav"), "x")
      const { id } = (await api("POST", "/projects", { name: "Env", folder })).json
      const asset = (await api("POST", `/projects/${id}/assets`, { path: join(folder, "take.wav") })).json
      await api("PATCH", `/projects/${id}`, { ops: [{ op: "keep_range", asset: asset.id, from: 0, to: 705_600_000 }] })
      await api("POST", "/jobs", { project: id, quality: "draft" })
      assert.ok(await waitFor(() => (logFile = findFile(join(w.home, "edit", id, "cache"), "tool-env.log"))), "FFmpeg ran inside its sandbox")
    } else {
      assert.ok(await waitFor(() => existsSync(logFile)), "FFmpeg was asked what it can do")
    }
    const seen = readFileSync(logFile, "utf8")
    assert.equal(seen.includes("sentinel"), false)
    assert.match(seen, /PATH=/i)
  } finally {
    await stopHost(w.home)
  }
})

test("ET-HOST-06: it exits when idle with no jobs, and a job in progress keeps it alive", async () => {
  const quiet = await world({ idle: 250 })
  assert.ok(await waitFor(() => !alive(quiet.host.pid)), "idle: gone")
  assert.equal(existsSync(join(quiet.home, "edit", "host.lock")), false, "and it cleans up")

  const busy = await world({ idle: 400, slow: 2 })
  try {
    const api = await session(busy)
    const folder = join(busy.root, "job")
    mkdirSync(folder)
    writeFileSync(join(folder, "take.wav"), "x")
    const { id } = (await api("POST", "/projects", { name: "Job", folder })).json
    const asset = (await api("POST", `/projects/${id}/assets`, { path: join(folder, "take.wav") })).json
    await api("PATCH", `/projects/${id}`, { ops: [{ op: "keep_range", asset: asset.id, from: 0, to: 705_600_000 }] })
    const job = await api("POST", "/jobs", { project: id, quality: "draft" })
    assert.equal(job.status, 200, job.text)
    await new Promise((done) => setTimeout(done, 1000))
    assert.ok(alive(busy.host.pid), "past the idle limit, with a job running")
    assert.ok(await waitFor(() => !alive(busy.host.pid), 15000), "and it leaves once the job ends")
  } finally {
    await stopHost(busy.home).catch(() => {})
  }
})

test("media and tiles serve by opaque id, with Range; jobs list, and a cancel sticks", async () => {
  const w = await world({ slow: 5 })
  try {
    const api = await session(w)
    const folder = join(w.root, "m")
    mkdirSync(folder)
    writeFileSync(join(folder, "take.wav"), "x")
    const { id } = (await api("POST", "/projects", { name: "M", folder })).json
    const asset = (await api("POST", `/projects/${id}/assets`, { path: join(folder, "take.wav") })).json
    assert.match(asset.media, /^[0-9a-f]{32}$/)
    assert.doesNotMatch(asset.media, /take/)
    await api("PATCH", `/projects/${id}`, { ops: [{ op: "keep_range", asset: asset.id, from: 0, to: 705_600_000 }] })

    const job = (await api("POST", "/jobs", { project: id, quality: "draft" })).json
    assert.equal((await api("GET", "/jobs")).json.jobs.find((j) => j.id === job.id).kind, "render")
    assert.equal((await api("DELETE", `/jobs/${job.id}`)).status, 200)
    assert.ok(await waitFor(async () => (await api("GET", "/jobs")).json.jobs.find((j) => j.id === job.id).status === "canceled"))
    assert.equal((await api("POST", "/jobs", { project: id, quality: "best" })).status, 400)
    assert.equal((await api("POST", "/jobs", { project: "nope", quality: "draft" })).status, 404)
  } finally {
    await stopHost(w.home)
  }
})

test("ET-FRESH-01: a fresh install, never signed in: the Studio opens, the Director asks for a model, and an API key saved in the Studio is never shown back", async () => {
  // A model server running on this machine would be found (correctly); the fresh install has none
  const w = await world({ extraEnv: { KRIYA_LOCAL_MODEL: "off" } })
  try {
    const api = await session(w)
    const before = (await api("GET", "/director")).json
    assert.equal(before.status.mode, "none")
    assert.deepEqual(before.models, [])
    assert.ok(before.keys.some((k) => k.id === "openrouter" && k.saved === false && /^https:\/\//.test(k.keysUrl)))
    assert.equal(before.keys.some((k) => k.id === "custom"), false, "a custom provider needs its address: the harness's Developer tab")
    const key = "sk-or-fresh-install-0123456789abcdef"
    assert.equal((await api("POST", "/director/key", { provider: "openrouter", key: "" })).status, 400)
    assert.equal((await api("POST", "/director/key", { provider: "custom", key })).status, 400)
    const saved = await api("POST", "/director/key", { provider: "openrouter", key: ` ${key} ` })
    assert.equal(saved.status, 200)
    assert.equal(saved.text.includes(key), false, "never the key back")
    assert.deepEqual(saved.json.providers.map((p) => p.id), ["openrouter"])
    assert.equal(saved.json.keys.find((k) => k.id === "openrouter").last4, key.slice(-4))
    assert.equal(JSON.parse(readFileSync(join(w.home, "own-models.json"), "utf8")).keys.openrouter.key, key, "stored as Kriya Harness stores it")
    // Only the person, in the Studio: a key or a choice never comes in over the socket
    await assert.rejects(hostCall(w.home, "POST", "/director/key", { provider: "openrouter", key }), /Only the person/)
    assert.equal((await api("GET", "/runtime")).status, 200)
  } finally {
    await stopHost(w.home)
  }
})
