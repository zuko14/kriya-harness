import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { safeRealpath } from "../src/skill-switches.js"
import { builtOffers } from "../src/starter-built.js"
import { describe, personRun, proposeStarter, readDraft, runStarter, startStarter, visible } from "../src/starter.js"
import { kriya } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Harness 4.x F4-08: a built app or a tool is offered, and runs only on the person's yes. The fixtures' own `vite` and
// `next` are small servers in node_modules/.bin, so no framework is installed; a real dev server's noise is imitated.

delete process.env.NODE_TEST_CONTEXT
const win = process.platform === "win32"

function project(files) {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-built-")))
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true })
    writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body))
  }
  return dir
}
/** A program of the project's own, as npm links one */
const program = (name, code) => ({
  [`node_modules/.bin/${name}`]: `#!/usr/bin/env node\nrequire("../${name}.cjs")\n`,
  [`node_modules/.bin/${name}.cmd`]: `@node "%~dp0\\..\\${name}.cjs" %*\r\n`,
  [`node_modules/${name}.cjs`]: code,
})
const server = (handler, port = 'process.argv[process.argv.findIndex((a) => a === "--port" || a === "-p") + 1]') => `require("fs").writeFileSync("started", "")\nrequire("http").createServer(${handler}).listen(Number(${port}), "127.0.0.1")\n`
const executable = async (dir, ...names) => {
  if (!win) for (const name of names) (await import("node:fs")).chmodSync(join(dir, "node_modules/.bin", name), 0o755)
}
const shell = (command, limits) => personRun(command, { ...limits, timeoutMs: 90_000 })
const proposed = (cwd) => proposeStarter({ cwd, run: shell })

test("F4-08 Vite: the start line and the router's pages are offered; nothing is started until the yes", { timeout: 120_000 }, async () => {
  const dir = project({
    "package.json": { scripts: { dev: "vite", build: "vite build" }, devDependencies: { vite: "7" } },
    "index.html": '<div id="root"></div><script type="module" src="/src/main.jsx"></script>',
    "src/main.jsx": '<Route path="/about" />; <Route path="/user/:id" />; const r = [{ path: "/help/" }]\n',
    ...program("vite", server('(q, r) => r.writeHead(200, { "content-type": "text/html" }).end(`<title>Shop</title><div id="root"></div><script>${Math.random()}</script>`)')),
  })
  await executable(dir, "vite")
  const draft = await proposed(dir)
  assert.deepEqual(draft.offers.app, { start: "npm run dev -- --port {port} --strictPort --host 127.0.0.1", paths: ["/", "/help", "/about"] })
  assert.deepEqual(draft.behaviours, [])
  assert.ok(!existsSync(join(dir, "started")))
  const done = await startStarter({ cwd: dir, run: shell })
  assert.deepEqual(done.behaviours.map((b) => [b.path, b.status, b.drawn, b.text]), [["/", 200, undefined, "Shop"], ["/help", 200, undefined, "Shop"], ["/about", 200, undefined, "Shop"]], JSON.stringify(done.skipped))
  assert.equal(done.offers, undefined)
  // Looking again doesn't start the app, and keeps what was started once
  const { rmSync } = await import("node:fs")
  rmSync(join(dir, "started"))
  assert.equal((await proposed(dir)).behaviours.length, 3)
  assert.ok(!existsSync(join(dir, "started")))
  assert.equal((await runStarter({ behaviours: done.behaviours }, { root: dir, run: shell })).exitCode, 0)
  writeFileSync(join(dir, "node_modules/vite.cjs"), server('(q, r) => r.writeHead(200, { "content-type": "text/html" }).end("<title>Broken</title>")'))
  const red = await runStarter({ behaviours: done.behaviours }, { root: dir, run: shell })
  assert.equal(red.exitCode, 1)
  assert.match(red.output, /shows something else/)
})

test("F4-08 Next: pages from both routers; a changing page and a login are left out and named", { timeout: 120_000 }, async () => {
  const dir = project({
    "package.json": { scripts: { dev: "next dev", start: "next start" }, dependencies: { next: "16" } },
    "app/page.tsx": "", "app/(shop)/cart/page.tsx": "", "app/item/[id]/page.tsx": "", "app/clock/page.tsx": "", "pages/account.tsx": "", "pages/_app.tsx": "", "pages/api/x.ts": "",
    ...program("next", server('(q, r) => q.url === "/account" ? r.writeHead(307, { location: "/login" }).end() : r.writeHead(200, { "content-type": "text/html" }).end(`<script src="/x.js?v=${Date.now()}"></script><h1>${q.url === "/clock" ? Math.random() : "Page " + q.url}</h1>`)')),
  })
  await executable(dir, "next")
  const draft = await proposed(dir)
  assert.deepEqual(draft.offers.app.paths, ["/", "/cart", "/clock", "/account"])
  assert.match(draft.offers.app.start, /^npm run dev -- -p \{port\}/)
  const done = await startStarter({ cwd: dir, run: shell })
  assert.deepEqual(done.behaviours.map((b) => [b.path, b.text]), [["/", "Page /"], ["/cart", "Page /cart"]], JSON.stringify(done.skipped))
  assert.match(done.skipped.map((s) => `${s.what}: ${s.why}`).join("\n"), /\/clock of .*: it shows something else each time[\s\S]*\/account of .*: it is behind a login/)
  // A build that is there is started instead
  mkdirSync(join(dir, ".next"))
  writeFileSync(join(dir, ".next/BUILD_ID"), "x")
  assert.match(builtOffers(dir, JSON.parse('{"scripts":{"dev":"next dev","start":"next start"},"dependencies":{"next":"16"}}'), "pnpm").app.start, /^pnpm run start -p \{port\}/)
})

test("F4-08 Express: a server that sends mail when it starts is only offered; it sends nothing before the yes", { timeout: 120_000 }, async () => {
  const dir = project({
    "package.json": { scripts: { start: "node server.js" }, dependencies: { express: "5", nodemailer: "7" } },
    "server.js": 'require("fs").writeFileSync("mail-sent", "")\nconst express = require("express")\nconst app = express()\napp.get("/health", (q, r) => r.json({ ok: true }))\napp.get("/item/:id", () => {})\napp.listen(process.env.PORT)\n',
    "node_modules/express/index.js": 'const routes = {}\nmodule.exports = () => ({ get: (p, f) => (routes[p] = f), listen: (port) => require("http").createServer((q, r) => { r.json = (v) => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v)); routes[q.url] ? routes[q.url](q, r) : r.writeHead(404).end() }).listen(port, "127.0.0.1") })\n',
  })
  const draft = await proposed(dir)
  assert.deepEqual(draft.offers.app, { start: "npm run start", paths: ["/", "/health"] })
  assert.ok(!existsSync(join(dir, "mail-sent")))
  const done = await startStarter({ cwd: dir, run: shell })
  assert.ok(existsSync(join(dir, "mail-sent")))
  assert.deepEqual(done.behaviours.map((b) => [b.path, b.status, b.body]), [["/health", 200, '{"ok":true}']])
  assert.match(done.skipped.at(-1).why, /answers 404/)
  assert.match(describe(done.behaviours[0]), /answers 200 with what it answers today/)
})

test("F4-08: a tool's --help and --version wait for the yes; a hosted database means no app is offered", { timeout: 120_000 }, async () => {
  const dir = project({
    "package.json": { version: "1.2.0", bin: { tool: "./bin/tool.js" }, scripts: { lint: "node -e 0" } },
    "bin/tool.js": 'require("fs").writeFileSync("ran", "")\nconsole.log(process.argv[2] === "--version" ? "1.2.0" : "usage: tool <file>")\n',
  })
  const draft = await proposed(dir)
  assert.deepEqual(draft.offers, { commands: ["node bin/tool.js --help", "node bin/tool.js --version"] })
  assert.ok(!existsSync(join(dir, "ran")))
  const env = { KRIYA_HOME: process.env.KRIYA_HOME }
  // The command line, in a project whose only script is lint
  const listed = await kriya(["verify", "starter"], dir, env)
  assert.match(listed.stdout, /Not run, because it is your project's own code[\s\S]*kriya verify starter start/)
  assert.ok(!existsSync(join(dir, "ran")))
  const refused = await kriya(["verify", "starter", "start"], dir, { ...env, KRIYA_AGENT_SHELL: "1" })
  assert.notEqual(refused.code, 0)
  assert.ok(!existsSync(join(dir, "ran")))
  const started = await kriya(["verify", "starter", "start"], dir, env)
  assert.equal(started.code, 0, started.stderr)
  assert.deepEqual(readDraft(dir).behaviours.map((b) => [b.command, b.output]), [["node bin/tool.js --help", "usage: tool <file>"], ["node bin/tool.js --version", "1.2.0"]])

  const hosted = project({ "package.json": { scripts: { dev: "vite" }, devDependencies: { vite: "7" } }, ".env": "DATABASE_URL=postgres://u:p@db.abc.supabase.co:5432/postgres\n" })
  const none = await proposed(hosted)
  assert.equal(none.offers, undefined)
  assert.match(none.skipped[0].why, /DATABASE_URL in \.env isn't on this computer/)
  assert.equal(visible("<style>a{}</style><p>Hi <b>there</b></p><!-- x --><script>1</script>"), "Hi there")
})
