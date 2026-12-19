import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply as applyRouter } from "../plugins/router/index.js"
import { answer, apply as applySkills, ROUTES } from "../plugins/skills/index.js"
import { safeRealpath, setSkillSwitch, switchProvider } from "../src/skill-switches.js"
import { freshHome } from "./helpers.js"

// Harness 3.0 HX1 (HXF-01…03): one Web UI holds sessions in several folders, so
// skills and skill switches follow the session's folder, not the folder Kriya was
// started in. process.cwd() stays only as the fallback when there is no session.

const folder = (prefix) => safeRealpath(mkdtempSync(join(tmpdir(), prefix)))
const agentIn = (cwd) => ({ id: `agent-${cwd}`, session: { header: { cwd } } })

/** The router on a fake DSH that records what it was asked */
async function router() {
  const asked = []
  const on = {}
  const ctx = {
    skills: {
      list: async (options) => (asked.push(["list", options]), [{ name: "date-fixing", description: "Use when fixing a failing date test." }]),
      get: async (name, options) => (asked.push(["get", options]), { content: "body" }),
    },
    tools: { schemas: () => [] },
    on: (event, fn) => (on[event] = fn),
    systemPrompt: { section() {} },
  }
  await applyRouter(ctx)
  // The listener doesn't return the router's promise: let the catalog read and skill load settle
  const message = async (agent) => {
    on["agent/inbox/inserted"]({ agent, message: { source: { kind: "user" }, content: [{ type: "text", text: "date fixing please: the date test fails" }] } })
    await new Promise((done) => setTimeout(done, 50))
  }
  return { asked, message }
}

test("HXT-MP-01: single folder: the router asks DSH exactly what it asked before", async () => {
  const r = await router()
  // Plugin start, no session: the launch folder, as before
  assert.deepEqual(r.asked.shift(), ["list", { cwd: process.cwd() }])
  const agent = agentIn(process.cwd())
  await r.message(agent)
  assert.deepEqual(r.asked, [
    ["list", { cwd: process.cwd(), scope: agent }],
    ["get", { cwd: process.cwd(), scope: agent }],
  ])
})

test("HXT-MP-02: a session in folder B lists B's skills and B's skill switches", async () => {
  freshHome()
  const a = folder("kriya-mp-a-")
  const b = folder("kriya-mp-b-")
  const r = await router()
  r.asked.length = 0
  const agent = agentIn(b)
  await r.message(agent)
  assert.deepEqual(r.asked, [
    ["list", { cwd: b, scope: agent }],
    ["get", { cwd: b, scope: agent }],
  ])
  // A session without a recorded folder (none yet): the launch folder
  r.asked.length = 0
  await r.message({ id: "bare", session: {} })
  assert.equal(r.asked[0][1].cwd, process.cwd())

  // The switch provider DSH calls with that cwd: B's own switch, not A's
  mkdirSync(join(b, ".git"))
  mkdirSync(join(a, ".git"))
  setSkillSwitch(b, "hx-skill", "off-here")
  const switches = switchProvider()
  assert.deepEqual((await switches.list({ cwd: b })).map((s) => s.name), ["hx-skill"])
  assert.deepEqual(await switches.list({ cwd: a }), [])
})

test("HXT-MP-03: the Skills page for a workspace other than the launch folder", async () => {
  freshHome()
  const b = folder("kriya-mp-page-")
  mkdirSync(join(b, ".git"))
  mkdirSync(join(b, ".agents", "skills", "only-in-b"), { recursive: true })
  writeFileSync(join(b, ".agents", "skills", "only-in-b", "SKILL.md"), "---\nname: only-in-b\ndescription: Use when testing folder B.\n---\n\n# B\n")
  const routes = {}
  applySkills({
    effect: (fn) => fn(),
    logger: () => ({ warn() {} }),
    get: (name) => (name === "workspaceRegistry" ? { list: () => [{ id: "w1", path: b, title: "b" }] } : undefined),
    connection: { fetch: { register: (route) => ((routes[route.path] = route.fetch), async () => {}) } },
  })
  const get = async (path, query) => {
    const response = await routes[path](new Request(`http://127.0.0.1${path}${query}`))
    return { status: response.status, body: await response.json() }
  }
  const page = await get(ROUTES.list, `?workspace=${encodeURIComponent(b)}`)
  assert.equal(page.status, 200, page.body.error)
  assert.equal(page.body.project, b)
  assert.ok(page.body.skills.some((s) => s.name === "only-in-b"))
  const read = await get(ROUTES.read, `?workspace=${encodeURIComponent(b)}&name=only-in-b`)
  assert.equal(read.status, 200, read.body.error)

  // Only a folder the person opened as a workspace: never any path the browser names
  const other = folder("kriya-mp-other-")
  const refused = await get(ROUTES.list, `?workspace=${encodeURIComponent(other)}`)
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /isn't a project open in Kriya Harness/)

  // No workspace named: the launch folder, as before
  const launch = await get(ROUTES.list, "")
  assert.equal(launch.status, 200)
  assert.ok(!launch.body.skills.some((s) => s.name === "only-in-b"))
  assert.equal(typeof answer, "function")
})
