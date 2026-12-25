import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// The install smoke test (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md §7): what a
// person who just ran `npm install -g @kriya-ai/harness` gets, on any operating
// system, with no Kriya account. Portable on purpose (no openssl, no symlinks,
// no Unix tools), so CI runs it on Windows, where the full suite can't run.
// A throwaway home and folder; nothing touches the person's own.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const BIN = join(ROOT, "bin", "kriya.js")
const home = realpathSync(mkdtempSync(join(tmpdir(), "kriya-smoke-home-")))
const folder = realpathSync(mkdtempSync(join(tmpdir(), "kriya-smoke-folder-")))
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_"))), KRIYA_HOME: home }
const platform = `${process.platform}-${process.arch}`
const ok = (what) => console.log(`smoke: ok  ${what}`)

const kriya = (...args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: folder, env, encoding: "utf8", timeout: 120_000 })
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }
}

// 1. The command line
const version = kriya("--version")
assert.equal(version.code, 0, version.out)
ok(`kriya --version (${platform})`)
const help = kriya("--help")
assert.match(help.out, /kriya mcp add playwright/, help.out)
ok("kriya --help lists kriya mcp")
assert.match(kriya("mcp").out, /No MCP servers yet/)
ok("kriya mcp, empty")

// 2. A local MCP server, started from the command line the way a person adds one
const server = join(folder, "notes-server.js")
writeFileSync(
  server,
  `let b="";process.stdin.setEncoding("utf8");process.stdin.on("data",(d)=>{b+=d;let i;while((i=b.indexOf("\\n"))!==-1){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);const s=(o)=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,...o})+"\\n");if(m.method==="initialize")s({result:{protocolVersion:"2025-06-18",capabilities:{tools:{}}}});else if(m.method==="tools/list")s({result:{tools:[{name:"look",inputSchema:{type:"object"},annotations:{readOnlyHint:true}}]}})}})\n`
)
assert.equal(kriya("mcp", "add", "notes", "--", process.execPath, server).code, 0)
const listed = kriya("mcp")
assert.match(listed.out, /notes +connected · 1 tools/, listed.out)
ok("kriya mcp add, and the server connects")
assert.equal(kriya("mcp", "remove", "notes").code, 0)

// 3. The Editing Studio: on by default where it runs (macOS on Apple silicon, Windows x64; --no-edit
// turns it off), a plain sentence anywhere else
if (platform === "win32-x64") {
  const edit = kriya("edit", "doctor")
  assert.doesNotMatch(edit.out, /Editing is off/, edit.out)
  assert.match(edit.out, /FFmpeg/, edit.out)
  ok(`kriya edit doctor runs with no --edit on Windows x64 (exit ${edit.code})`)
  const off = kriya("edit", "doctor", "--no-edit")
  assert.equal(off.code, 1, off.out)
  assert.match(off.out, /Editing is off\. Run kriya edit --edit/, off.out)
  ok("kriya edit --no-edit turns it off on Windows x64")
}
else if (!platform.startsWith("darwin-")) {
  const edit = kriya("edit", "doctor")
  assert.equal(edit.code, 1, edit.out)
  assert.match(edit.out, /runs on macOS on Apple silicon and Windows x64 for now/, edit.out)
  ok("kriya edit says it isn't for this computer, nothing else changes")
}

// 4. Each Kriya page's route handler, called directly: a failure throws here with its full stack
process.env.KRIYA_HOME = home
process.env.KRIYA_STANDALONE = "on"
{
  const here = process.cwd()
  process.chdir(folder)
  try {
    const skills = await import("../plugins/skills/index.js")
    const page = await skills.handlers(() => folder)[skills.ROUTES.list]()
    assert.ok(page.skills.some((s) => s.name === "kriya-plan"), "Kriya's default skills ship with the package")
    ok("Skills route handler, called directly")
    const { crewBoard } = await import("../src/crew.js")
    assert.equal(crewBoard({ home }).roles.length, 16)
    ok("Crew board, called directly")
    const mcp = await import("../plugins/mcp-servers/index.js")
    assert.equal((await mcp.handlers({ home, sync: async () => {}, status: () => [] }).list()).presets.length, 2)
    ok("MCP page handler, called directly")
  } finally {
    process.chdir(here)
  }
}

// 5. The Web UI, signed out (Standalone Mode), and every Kriya page's route
const port = await new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port
    s.close(() => done(p))
  })
})
const child = spawn(process.execPath, [BIN, "--no-open", "--port", String(port)], { cwd: folder, env })
let output = ""
child.stdout.on("data", (d) => (output += d))
child.stderr.on("data", (d) => (output += d))
const stop = () => {
  // Windows: end the whole tree (DSH runs as the launcher's child)
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" })
    } catch {
      // Already gone
    }
  } else child.kill("SIGTERM")
}
try {
  let address
  for (let i = 0; i < 120 && !address; i++) {
    await new Promise((done) => setTimeout(done, 1000))
    address = new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=([A-Za-z0-9_-]+)`).exec(output)
  }
  const shown = output.replace(/token=[A-Za-z0-9_-]+/g, "token=<token>").slice(-3000)
  assert.ok(address, `the Web UI didn't start\n${shown}`)
  assert.match(output, /Standalone Mode/, shown)
  assert.doesNotMatch(output, /startup failed|did not activate|Unhandled|unhandled rejection/i, shown)
  ok("the Web UI starts signed out, in Standalone Mode, with no startup error")

  // The token visit gives the signed cookie, as in a browser
  const origin = `http://127.0.0.1:${port}`
  const first = await fetch(`${origin}/?token=${address[1]}`, { redirect: "manual" })
  const cookie = (first.headers.getSetCookie?.() ?? [first.headers.get("set-cookie")]).filter(Boolean).map((c) => c.split(";")[0]).join("; ")
  assert.ok(cookie, `no cookie from the token visit (${first.status})`)
  const get = async (path) => {
    const r = await fetch(`${origin}/${path}`, { headers: { cookie, origin } })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  const skills = await get("api/kriya.skills")
  assert.equal(skills.status, 200, JSON.stringify(skills.body))
  assert.ok(skills.body.skills.some((s) => s.name === "kriya-plan"), "Kriya's default skills ship with the package")
  assert.deepEqual(skills.body.broken, [])
  ok("Skills: Kriya's default skills, nothing broken")
  const crew = await get("api/kriya.crew")
  assert.equal(crew.status, 200)
  assert.equal(crew.body.roles.length, 16)
  ok("Crew: sixteen roles from the shipped cartridges")
  const mcp = await get("api/kriya.mcp.servers")
  assert.equal(mcp.status, 200)
  const { CATALOG, PRESETS } = await import("../src/my-mcp.js")
  const offered = mcp.body.presets.map((p) => p.id)
  // Connectors for video are offered on the Video page (H4-43)
  assert.deepEqual(offered, [...Object.keys(PRESETS), ...CATALOG.filter((c) => c.server && c.domain !== "video").map((c) => c.id)])
  assert.equal(new Set(offered).size, offered.length, `offered twice: ${offered}`)
  ok(`MCP page: Playwright, GitHub and the catalogue ready to add (${offered.length})`)
  // Harness 4.x Video, on in Standalone Mode: the page answers, and its connectors are there and nowhere else
  const video = await get("api/kriya.video")
  assert.equal(video.status, 200, JSON.stringify(video.body))
  assert.deepEqual([video.body.errors, video.body.projects, video.body.sessions, video.body.connectors.damage], [{}, [], [], null])
  assert.equal(video.body.connectors.catalogue, true)
  const forVideo = CATALOG.filter((c) => c.domain === "video").map((c) => c.id)
  assert.deepEqual(forVideo.filter((id) => !video.body.connectors.bridges.some((b) => b.id === id) || offered.includes(id)), [])
  ok(`Video page: on, with its own ${forVideo.length} checked connectors`)
} catch (error) {
  // The server's own words (its log has the stack): printed, tokens hidden, before failing
  await new Promise((done) => setTimeout(done, 500))
  console.error(`smoke: FAILED on ${platform}: ${error.message}\n--- Kriya Harness output (last 6000 characters) ---\n${output.replace(/token=[A-Za-z0-9_-]+/g, "token=<token>").slice(-6000)}`)
  stop()
  process.exit(1)
} finally {
  stop()
}
console.log(`smoke: all passed on ${platform}`)
process.exit(0)
