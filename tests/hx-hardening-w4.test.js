import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { EventEmitter } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

import { agentsRoute } from "../plugins/agents/index.js"
import { openWork } from "../plugins/clear/index.js"
import { apiLookup } from "../plugins/grounding/lookup.js"
import { missionBoard, missionRoute, recordInsights } from "../plugins/mission/index.js"
import { reconnect } from "../plugins/my-mcp/index.js"
import { reviewRoute } from "../plugins/review/index.js"
import { uxRoutes } from "../plugins/ux/index.js"
import { applyEntry, automationArgs, runAutomation } from "../src/automations.js"
import { runsDir } from "../src/runrecord.js"
import { LocalBrowser } from "../src/browser.js"
import { stopServer } from "../src/cockpit.js"
import { renderWidget } from "../src/inline-ui.js"
import { headBudget } from "../src/local-lead.js"
import { discover, freshToken, signIn } from "../src/mcp-oauth.js"
import { addServer, keysHash, readServers, removeServer } from "../src/my-mcp.js"
import { stepsProof } from "../src/proof.js"
import { stepLabel } from "../src/verify.js"
import { WebBrowser } from "../src/web-browse.js"
import { freshHome, ROOT } from "./helpers.js"
import { safeRealpath } from "../src/skill-switches.js"

// Harness 3.1.x hardening, Wave 4 (owner brief in chat, 2026-12-21; Kriya-Tavi CHANGE_IMPACT_AND_SAFETY §3): MCP OAuth
// lifecycle, browser resilience, automations, UI races, route guards and bounded maps. Fakes and loopback only.

const tmp = (name) => safeRealpath(mkdtempSync(join(tmpdir(), `kriya-w4-${name}-`)))
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" })
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 })
const json = (body, status = 200) => ({ headers: new Headers(), ok: status < 400, status, json: async () => body })

function signedInHome({ token = "tok-1", expiresAt = Date.now() + 3_600_000 } = {}) {
  const home = freshHome()
  addServer({ id: "docs", transport: "http", url: "https://mcp.example.com/mcp", oauth: true }, home)
  writeJson(join(home, "mcp-secrets.json"), { docs: { token, refresh: "refresh-1" } })
  writeJson(join(home, "mcp-oauth.json"), { docs: { issuer: "https://auth.example.com/", token: "https://auth.example.com/token", clientId: "c1", resource: "https://mcp.example.com/mcp", expiresAt } })
  return { home, server: readServers(home).find((s) => s.id === "docs") }
}

test("W4-01: a token refresh never restarts a connected server; sign-in and sign-out still do (HXR-58)", () => {
  const { home, server } = signedInHome()
  const signedIn = keysHash(server, home)
  writeJson(join(home, "mcp-secrets.json"), { docs: { token: "tok-2-rotated", refresh: "refresh-2" } })
  assert.equal(keysHash(server, home), signedIn, "a rotated token keeps the same fingerprint")
  writeJson(join(home, "mcp-secrets.json"), {})
  assert.notEqual(keysHash(server, home), signedIn, "signing out changes it")
})

test("W4-02: freshToken({ force }) refreshes a token that still looks valid (the 401 retry)", async () => {
  const { home } = signedInHome()
  const asked = []
  const fetchImpl = async (url, init) => (asked.push([url, String(init.body)]), json({ access_token: "tok-new", expires_in: 3600 }))
  assert.equal(await freshToken("docs", { home, fetchImpl }), "tok-1", "not expiring: no refresh")
  assert.equal(asked.length, 0)
  assert.equal(await freshToken("docs", { home, fetchImpl, force: true }), "tok-new")
  assert.match(asked[0][1], /grant_type=refresh_token/)
  assert.equal(JSON.parse(readFileSync(join(home, "mcp-secrets.json"), "utf8")).docs.token, "tok-new")
})

test("W4-03: discover() tries RFC 8414's path-aware URL first, then the root one", async () => {
  const seen = []
  const meta = { authorization_endpoint: "https://auth.example.com/t1/authorize", token_endpoint: "https://auth.example.com/t1/token" }
  const fetchImpl = (wanted) => async (url) => {
    seen.push(String(url))
    if (String(url).endsWith("/oauth-protected-resource")) return json({ authorization_servers: ["https://auth.example.com/t1/"] })
    return String(url) === wanted ? json(meta) : json({}, 404)
  }
  const pathAware = await discover("https://mcp.example.com/mcp", { fetchImpl: fetchImpl("https://auth.example.com/.well-known/oauth-authorization-server/t1") })
  assert.equal(pathAware.token, meta.token_endpoint)
  // Where the resource's own details are looked for (RFC 9728) comes first; this is about the sign-in service's
  const asked = () => seen.filter((u) => u.startsWith("https://auth.example.com/"))
  assert.equal(asked()[0], "https://auth.example.com/.well-known/oauth-authorization-server/t1")
  seen.length = 0
  const root = await discover("https://mcp.example.com/mcp", { fetchImpl: fetchImpl("https://auth.example.com/.well-known/oauth-authorization-server") })
  assert.equal(root.authorization, meta.authorization_endpoint)
  assert.deepEqual(asked(), ["https://auth.example.com/.well-known/oauth-authorization-server/t1", "https://auth.example.com/.well-known/oauth-authorization-server"])
})

test("W4-04: a stray /callback (wrong state, no code) gets 400 and the sign-in keeps waiting for the real one", async () => {
  const home = freshHome()
  addServer({ id: "docs", transport: "http", url: "https://mcp.example.com/mcp", oauth: true }, home)
  const server = readServers(home)[0]
  const fetchImpl = async (url) => {
    const u = String(url)
    if (u.endsWith("/oauth-protected-resource")) return json({}, 404)
    if (u.endsWith("/oauth-authorization-server")) return json({ authorization_endpoint: "https://mcp.example.com/authorize", token_endpoint: "https://mcp.example.com/token", registration_endpoint: "https://mcp.example.com/register" })
    if (u.endsWith("/register")) return json({ client_id: "c1" }, 201)
    if (u.endsWith("/token")) return json({ access_token: "tok-ok", expires_in: 60 })
    return json({}, 404)
  }
  const statuses = []
  let browsing
  const open = (href) => {
    const auth = new URL(href)
    const back = auth.searchParams.get("redirect_uri")
    browsing = (async () => {
      statuses.push((await fetch(`${back}?state=forged&code=x`)).status)
      statuses.push((await fetch(`${back}?state=${auth.searchParams.get("state")}`)).status)
      statuses.push((await fetch(`${back}?state=${auth.searchParams.get("state")}&code=real`)).status)
    })()
  }
  const status = await signIn(server, { home, fetchImpl, open, timeoutMs: 5000 })
  await browsing
  assert.deepEqual(statuses, [400, 400, 200])
  assert.equal(status.signedIn, true)
})

test("W4-05: removing a server forgets its OAuth sign-in too", () => {
  const { home } = signedInHome()
  removeServer("docs", home)
  assert.deepEqual(JSON.parse(readFileSync(join(home, "mcp-oauth.json"), "utf8")), {})
  assert.deepEqual(JSON.parse(readFileSync(join(home, "mcp-secrets.json"), "utf8")), {})
})

test("W4-06: concurrent reconnects of one server share one restart", async () => {
  const home = freshHome()
  addServer({ id: "keyed", transport: "http", url: "https://mcp.example.com/mcp", bearer: true }, home)
  const entry = { server: readServers(home)[0], options: { home }, session: null, tools: [], disposers: [], state: "failed" }
  const a = reconnect(entry)
  const b = reconnect(entry)
  assert.equal(a, b, "the second caller waits on the first restart")
  await assert.rejects(a, /needs its key/)
  assert.equal(entry.reconnecting, undefined, "a later call may try again")
})

function fakeContext(pages = []) {
  const ctx = new EventEmitter()
  ctx.pages = () => pages
  ctx.route = async () => {}
  ctx.made = 0
  ctx.newPage = async () => {
    ctx.made++
    await new Promise((r) => setImmediate(r))
    return fakePage()
  }
  ctx.close = async () => ctx.emit("close")
  return ctx
}
function fakePage({ handles = [] } = {}) {
  const page = new EventEmitter()
  let closed = false
  Object.assign(page, {
    isClosed: () => closed,
    close: async () => void (closed = true),
    mainFrame: () => ({}),
    url: () => "http://127.0.0.1:5173/",
    title: async () => "App",
    $$: async () => handles,
    evaluate: async () => "",
  })
  return page
}

test("W4-07: WebBrowser forgets a crashed browser (context, pages, refs, proxy) and counts concurrent opens", async () => {
  const contexts = []
  const browser = new WebBrowser({ profileDir: join(tmp("wb"), "profile"), target: {}, launch: async () => (contexts.push(fakeContext()), contexts.at(-1)) })
  await Promise.all([browser.pageFor("s1"), browser.pageFor("s2")])
  assert.equal(browser.opening, 0, "both opens finished: the counter is back at 0")
  assert.equal(browser.pages.size, 2)
  browser.refs.set("s1", new Map())
  contexts[0].emit("close")
  assert.equal(browser.ctx, undefined)
  assert.equal(browser.pages.size, 0)
  assert.equal(browser.refs.size, 0)
  assert.equal(browser.proxy, undefined)
  await browser.pageFor("s1")
  assert.equal(contexts.length, 2, "the next call starts a fresh browser")
  await browser.close()
})

test("W4-08: LocalBrowser opens a new tab in the live context when its tab was closed, and skips a detached node", async () => {
  let launched = 0
  const ctx = fakeContext()
  const browser = new LocalBrowser({ profileDir: join(tmp("lb"), "profile"), launch: async () => (launched++, ctx) })
  const first = await browser.page()
  await first.close()
  const second = await browser.page()
  assert.notEqual(second, first)
  assert.equal(launched, 1, "Chrome isn't relaunched for a closed tab")
  assert.equal(ctx.made, 2)
  // A node a single-page app removed meanwhile: its evaluate rejects, the read goes on
  const gone = { evaluate: async () => Promise.reject(new Error("Element is not attached to the DOM")) }
  const live = { evaluate: async () => ({ visible: true, role: "button", name: "Save" }) }
  browser.current = Object.assign(fakePage({ handles: [gone, live] }), {})
  const read = await browser.read()
  assert.deepEqual(read.elements.map((e) => e.name), ["Save"])
  // The context itself closed: the next page() relaunches
  ctx.emit("close")
  await browser.page()
  assert.equal(launched, 2)
})

function repo() {
  const dir = tmp("auto")
  sh(dir, "init", "-q", "-b", "main")
  sh(dir, "config", "user.email", "t@example.invalid")
  sh(dir, "config", "user.name", "T")
  writeFileSync(join(dir, "a.txt"), "one\n")
  sh(dir, "add", "-A")
  sh(dir, "commit", "-q", "-m", "init")
  return dir
}

test("W4-09: an automation's prompt follows `--`; a failed apply removes its worktree, then its branch", async () => {
  assert.deepEqual(automationArgs({ mode: "read", prompt: "-v looks like a flag" }, {}).slice(1), ["run", "--mode", "read", "--", "-v looks like a flag"])
  const home = freshHome()
  const dir = repo()
  const def = { id: "nightly", name: "Nightly", project: dir, schedule: "daily 09:00", mode: "read", prompt: "Review", budget: 5 }
  const entry = await runAutomation(def, { home, env: {}, run: async ({ cwd }) => (writeFileSync(join(cwd, "b.txt"), "made\n"), { code: 0, output: "ok" }) })
  // The project moved on so the patch no longer applies at its base: b.txt already exists there
  writeFileSync(join(home, "automations", "queue", `${entry.id}.patch`), "not a patch\n")
  await assert.rejects(applyEntry(entry.id, { home }), /Couldn't apply/)
  assert.equal(sh(dir, "branch", "--list", `kriya/auto-${entry.id}`).trim(), "", "the branch is gone (its worktree was removed first)")
  assert.equal(sh(dir, "worktree", "list").trim().split("\n").length, 1)
})

function loadClient(path, extra = {}) {
  let loaded
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), Fragment: "Fragment", useState: () => [], useEffect: () => {}, useCallback: (f) => f, useRef: (v) => ({ current: v }), useMemo: (f) => f(), useId: () => "id" }
  const sandbox = { window: { __ModuleLoader__: { load: (m) => (loaded = m.factory((id) => (id === "react" ? react : {}))) } }, ...extra }
  runInContext(readFileSync(join(ROOT, path), "utf8"), createContext(sandbox))
  return loaded
}

test("W4-10: graph skips an `after` naming a missing step and never draws a negative height", () => {
  const { layers } = loadClient("plugins/graph/client.js")
  const { edges, height } = layers([
    { n: 1, title: "a" },
    { n: 2, title: "b", after: [1, 9] },
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(edges)), [{ from: 1, to: 2 }])
  assert.ok(height > 0)
  assert.equal(layers([]).height, 56, "an empty plan is one card tall, not negative")
})

test("W4-11: review groups a comment on a file named constructor or __proto__ as a plain path", async () => {
  const project = tmp("review")
  const run = async (cmd, args) => {
    if (args.includes("view")) return { code: 0, stdout: JSON.stringify({ number: 3, url: "https://github.com/o/r/pull/3", reviews: [] }), stderr: "" }
    return { code: 0, stdout: JSON.stringify([{ path: "constructor", body: "x", line: 1 }, { path: "__proto__", body: "y", line: 2 }]), stderr: "" }
  }
  const route = reviewRoute({ projects: () => [{ id: "p", name: "p", directory: project }], run })
  const response = await route(new Request("http://x/api/kriya.review?project=p"))
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.deepEqual(body.groups.map((g) => [g.path, g.comments.length]).sort(), [["__proto__", 1], ["constructor", 1]])
})

test("W4-12: a JSON body of null, an array or a number is 400, not 500", async () => {
  const post = (body) => new Request("http://x/?session=s1", { method: "POST", headers: { "content-type": "application/json" }, body })
  const ux = uxRoutes({ home: freshHome() })["/api/kriya.ux"]
  const agents = agentsRoute({ stop: () => false, leadOf: () => null, tree: () => ({}) })
  const mission = missionRoute({ board: missionBoard(), projects: () => [], env: {}, home: freshHome() })
  for (const text of ["null", "[]", "3"]) {
    for (const route of [ux, agents, mission]) {
      const r = await route(post(text))
      assert.equal(r.status, 400, `${text} → ${r.status}`)
    }
  }
})

test("W4-13: the calculator treats tabs as spaces and refuses trailing tokens", () => {
  const html = renderWidget({ kind: "calculator", title: "T", summary: "s", data: { fields: [{ id: "a", label: "A", value: 1 }, { id: "b", label: "B", value: 2 }], outputs: [{ label: "Sum", expr: "a\t+\tb" }] } }).srcdoc
  const source = /const ev=(\(s,v\)=>\{.*?\});const run=/.exec(html)?.[1]
  assert.ok(source, "the evaluator is in the widget")
  const ev = new Function(`return ${source}`)()
  assert.equal(ev("a\t+\tb", { a: 1, b: 2 }), 3)
  assert.equal(ev(" a * (b + 1) ", { a: 2, b: 2 }), 6)
  assert.ok(Number.isNaN(ev("1 2", {})), "a trailing token is no silent first number")
})

test("W4-14: inline UI ignores a fully transparent body colour when it guesses the theme", () => {
  const theme = (token, body) => {
    const root = { name: "root" }
    const document = { documentElement: root, body: { name: "body" } }
    const getComputedStyle = (el) => (el === root ? { getPropertyValue: (n) => (n === "--dsw-alias-bg-layer-0" ? token : "") } : { backgroundColor: body })
    return /color-scheme:(\w+)/.exec(loadClient("plugins/inline-ui/client.js", { document, getComputedStyle }).themed("<head></head>", root))[1]
  }
  assert.equal(theme("#ffffff", "rgba(0, 0, 0, 0)"), "light", "a transparent body says nothing: the light token decides")
  assert.equal(theme("#0d1117", "rgba(0, 0, 0, 0)"), "dark")
  assert.equal(theme("#ffffff", "rgb(13, 17, 23)"), "dark", "an opaque body colour still wins")
})

test("W4-15: /clear treats a turn/start from before the latest seed as stale", () => {
  const session = (types) => ({ seq: types.length, eventAt: (i) => ({ type: types[i] }) })
  assert.equal(openWork(session(["turn/start", "session/end-seed"])).turn, false, "a process that died mid-turn doesn't block /clear")
  assert.equal(openWork(session(["session/end-seed", "turn/start"])).turn, true)
  assert.equal(openWork(session(["turn/start", "turn/end"])).turn, false)
})

test("W4-16: proof names Cascade's coder and marks every local pick local", () => {
  const progress = { plan: { steps: [{ title: "one" }] }, runs: [] }
  const env = { KRIYA_ORCHESTRA: "on", KRIYA_ORCHESTRA_HEAD: "pro", KRIYA_ORCHESTRA_CODER: "coder-x", KRIYA_MODEL_NAMES: "{}" }
  const label = stepLabel(progress.plan, 1)
  const who = (tier) => stepsProof({ ...progress, builders: [{ step: label, tier }] }, env)
  const tierOf = (proof) => JSON.stringify(proof)
  assert.match(tierOf(who("coder-x")), /"level":"coder"/)
  assert.match(tierOf(who("pro")), /"level":"head"/)
  assert.match(tierOf(who("fast")), /"level":"worker"/)
  assert.match(tierOf(who("local-2")), /"local":true/)
  assert.doesNotMatch(tierOf(who("localish")), /"local":true/)
})

test("W4-17: grounding follows `export type { … } from` and `export type * from`", () => {
  const root = tmp("ground")
  const pkg = join(root, "node_modules", "lib")
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "lib", version: "1.0.0", types: "index.d.ts" }))
  writeFileSync(join(pkg, "index.d.ts"), 'export type { Options } from "./options"\nexport type * from "./more"\n')
  writeFileSync(join(pkg, "options.d.ts"), "export interface Options {\n  retries: number\n}\n")
  writeFileSync(join(pkg, "more.d.ts"), "export declare function connect(url: string): void\n")
  assert.equal(apiLookup(root, "lib", "Options").found, 1)
  assert.equal(apiLookup(root, "lib", "connect").found, 1)
})

test("W4-18: cockpit's stop refuses a pid it doesn't list; mission insights are kept per Kriya home", async () => {
  await assert.rejects(stopServer(tmp("cockpit"), 123, async () => ({ code: 0, stdout: "", stderr: "" }), () => {}), /isn't running/)
  const lines = (t0) => [{ v: 1, t: t0, kind: "session", work: "quick", model: "m" }, { v: 1, t: t0 + 60_000, kind: "tool", name: "kriya_verify", status: "pass" }].map((e) => JSON.stringify(e)).join("\n")
  const a = freshHome()
  const b = freshHome()
  const dir = join(runsDir(b), "proj")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "s1.jsonl"), `${lines(1)}\n`)
  const now = Date.now()
  assert.deepEqual(recordInsights(a, now), [], "home a has no runs")
  assert.equal(recordInsights(b, now).length, 1, "home b is read, not answered from home a's cache")
})

test("W4-19: head budgets stay bounded and a session still in use keeps its count", () => {
  const budget = headBudget(5)
  budget.use("live", "plan")
  for (let i = 0; i < 300; i++) budget.use(`old-${i}`, "plan")
  budget.use("live", "plan")
  for (let i = 300; i < 600; i++) budget.use(`old-${i}`, "plan")
  assert.equal(budget.used("old-0"), 0, "the least recently used session left")
  assert.equal(budget.used("live"), 2, "touched within the last 500 sessions: kept")
})

test("W4-20: a PostToolUse hook's exit 2 reaches the result; a held first prompt doesn't count the session as started", async () => {
  const home = freshHome()
  const previous = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  try {
    const { apply } = await import("../plugins/hooks/index.js")
    const { projectHooksFile } = await import("../src/hooks.js")
    const { trust } = await import("../src/trust.js")
    const root = tmp("hooks")
    mkdirSync(join(root, ".git"))
    mkdirSync(join(root, ".kriya"))
    const hook = (command) => [{ hooks: [{ type: "command", command }] }]
    writeFileSync(projectHooksFile(root), JSON.stringify({ hooks: { PostToolUse: hook("kw4post"), SessionStart: hook("kw4start"), UserPromptSubmit: hook("kw4prompt") } }))
    trust(projectHooksFile(root), home)
    const ran = []
    let promptExit = 2
    const handlers = new Map()
    const ctx = {
      on: (name, fn) => handlers.set(name, fn),
      get: () => undefined,
      inject: () => {},
      effect: () => {},
      tools: {},
      shellEnv: { collect: () => ({}) },
      shell: {
        resolve: (spec) => spec,
        execute: async (spec) => {
          const which = /kw4(post|start|prompt)/.exec(spec.command)?.[1]
          ran.push(which)
          return { result: async () => ({ exitCode: which === "post" ? 2 : which === "prompt" ? promptExit : 0, timedOut: false, stdout: { text: "" }, stderr: { text: which === "post" ? "lint failed" : "not now" } }) }
        },
      },
    }
    apply(ctx, { KRIYA_RUN_RECORD: "off" })
    const agent = { session: { id: "s1", header: { cwd: root } } }
    const after = await handlers.get("tools/post-execute")({ agent, name: "write", arguments: { file_path: join(root, "a.txt") } }, { content: [] }, async () => ({ kind: "accept", content: [{ type: "text", text: "wrote" }] }))
    assert.match(JSON.stringify(after.content), /A hook objected to this result \(exit 2\): lint failed/)
    const user = { source: { kind: "user" }, content: [{ type: "text", text: "hi" }] }
    const step = () => handlers.get("agent/pre-step")({ agent }, async () => ({ kind: "enter", messages: [user] }))
    assert.equal((await step()).kind, "reject", "the prompt hook held the message")
    promptExit = 0
    await step()
    assert.equal(ran.filter((c) => c === "start").length, 2, "SessionStart runs again: the held message never started the session")
    await step()
    assert.equal(ran.filter((c) => c === "start").length, 2, "once started, never again")
  } finally {
    if (previous === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = previous
  }
})

test("W4-21: Edit sidebar shows DSH's fixed Plugins page ticked and disabled, and Reset leaves it alone", () => {
  const made = []
  const el = (tag) => {
    const node = { tag, children: [], listeners: {}, attrs: {}, append: (...c) => node.children.push(...c), setAttribute: (k, v) => (node.attrs[k] = v), addEventListener: (k, f) => (node.listeners[k] = f), showModal: () => {}, focus: () => {}, remove: () => {}, close: () => {} }
    made.push(node)
    return node
  }
  const storage = new Map()
  const localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) }
  const plugin = loadClient("plugins/sidebar-more/client.js", { document: { createElement: el, body: { append: () => {} } }, localStorage, JSON, Object, Array })
  plugin.openEditor([{ id: "kriya-skills", label: "Skills" }, { id: "plugins", label: "Plugins" }])
  const boxes = made.filter((n) => n.tag === "input")
  const names = made.filter((n) => n.tag === "span").map((n) => n.textContent)
  assert.deepEqual(names, ["Skills", "Plugins (always shown)"])
  assert.equal(boxes[1].disabled, true)
  assert.equal(boxes[1].checked, true)
  assert.notEqual(boxes[0].disabled, true)
})
