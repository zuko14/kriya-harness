import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import vm from "node:vm"

import { answer, handlers, ROUTES } from "../plugins/crew/index.js"
import { flowEnv } from "../src/daemon.js"
import { bundledCartridges, ROLES, selectCartridge } from "../src/cartridges.js"
import { crewBoard, CrewError, GATE_WORDS, lane, pinFor, readPins, roster, ROSTER, setPin } from "../src/crew.js"
import { SWITCHES } from "../src/modes.js"
import { LINKED } from "../src/profiles.js"
import { writeProgress } from "../src/verify.js"
import { contract, freshHome, privateFile, ROOT } from "./helpers.js"

// Crew (Kriya-Tavi docs/kriya-harness/crew/CREW.md), CR-*: the shipped
// cartridges, the project pin, the board computed from the ledger only, the
// two routes, the switch and the page.

const temp = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)))
const CARTS = bundledCartridges()

/* ───────────────────────────── shipped cartridges ───────────────────────────── */

test("CR-01: the harness ships all sixteen cartridges, each body matching its sha256 and its budget", () => {
  const file = JSON.parse(readFileSync(join(ROOT, "cartridges", "index.json"), "utf8"))
  assert.equal(file.kind, "kriya-cartridges")
  assert.deepEqual(file.items.map((c) => c.cartridge.role).sort(), [...contract.cartridgeIds.roles].sort())
  for (const c of file.items) {
    assert.equal(createHash("sha256").update(c.body).digest("hex"), c.sha256, c.id)
    assert.equal(c.id, `kriya-role-${c.cartridge.role}`)
    assert.ok(c.body.length <= c.cartridge.maxPromptChars, c.id)
    assert.ok(!/^---/.test(c.body), `${c.id}: the body is served without its frontmatter`)
    for (const g of c.cartridge.gates) assert.ok(contract.cartridgeIds.gates.includes(g), `${c.id}: ${g}`)
  }
  assert.equal(CARTS.length, 16)
  assert.ok(CARTS.every((c) => c.bundled && Object.isFrozen(c)))
  // The ML cartridge carries the whole playbook, data to deployment
  const ml = CARTS.find((c) => c.cartridge.role === "ml").body
  for (const stage of [/Data:/, /Split once/, /Baseline:/, /Evaluate once on test/, /Ship:/]) assert.match(ml, stage)
  assert.ok(readFileSync(join(ROOT, "package.json"), "utf8").includes('"cartridges/"'), "published with the package")
})

test("CR-02: every role has a short name, a mark and a line; every gate has words", () => {
  assert.deepEqual(Object.keys(ROSTER).sort(), [...ROLES].sort())
  const marks = new Set(Object.values(ROSTER).map((r) => r.mark))
  assert.equal(marks.size, ROLES.length, "marks are distinct")
  for (const r of Object.values(ROSTER)) assert.ok(r.label.length <= 16 && r.mark.length === 2 && r.line.length > 10)
  for (const g of contract.cartridgeIds.gates) assert.ok(GATE_WORDS[g], g)
  const team = roster()
  assert.equal(team.length, 16)
  assert.ok(team.every((r) => r.cartridge && r.gates.length > 0))
})

/* ───────────────────────────── selection ───────────────────────────── */

test("CR-03: a pin comes after the plan's named role and the files, and before guessing from words", () => {
  const step = (extra = {}) => ({ title: "Make the colours nicer", doneWhen: "it looks good", files: [], ...extra })
  assert.equal(selectCartridge(step(), CARTS, { prefer: "ml" }).cartridge.role, "ml")
  // The plan's own role wins
  assert.equal(selectCartridge(step({ role: "security" }), CARTS, { prefer: "ml" }).cartridge.role, "security")
  // Files that match a role's globs win
  assert.equal(selectCartridge(step({ files: ["train_model.py"] }), CARTS, { prefer: "frontend" }).cartridge.role, "ml")
  // An unknown pin is ignored; no pin: as before
  assert.deepEqual(selectCartridge(step(), CARTS, { prefer: "astrology" }), selectCartridge(step(), CARTS))
  assert.deepEqual(selectCartridge(step(), CARTS, {}), selectCartridge(step(), CARTS))
  // The loop passes the pin at every place it picks a cartridge
  const loop = readFileSync(join(ROOT, "plugins", "loop", "index.js"), "utf8")
  assert.equal((loop.match(/selectCartridge\(step, await cartridges\.list\(\), lead\(cwd\)\)/g) ?? []).length, 3)
  assert.match(readFileSync(join(ROOT, "src", "loop.js"), "utf8"), /cartridgeFor\(plan\.steps\[n - 1\], cwd\)/)
})

/* ───────────────────────────── pins ───────────────────────────── */

test("CR-04: pins are the person's, kept per computer, validated, and survive a broken file", () => {
  const home = freshHome()
  const root = temp("kriya-crew-p-")
  assert.deepEqual(readPins(home), {})
  assert.deepEqual(setPin(root, "ml", home), { [root]: "ml" })
  assert.equal(pinFor(root, home), "ml")
  assert.ok(privateFile(join(home, "crew.json")))
  assert.throws(() => setPin("relative/path", "ml", home), CrewError)
  assert.throws(() => setPin(root, "wizard", home), /A lead role is one of/)
  assert.deepEqual(setPin(root, null, home), {})
  writeFileSync(join(home, "crew.json"), "{ not json")
  assert.deepEqual(readPins(home), {})
  // A hand-edited file can't smuggle in a bad role or a relative path
  writeFileSync(join(home, "crew.json"), JSON.stringify({ pins: { [root]: "nope", rel: "ml", "/abs": "qa" } }))
  assert.deepEqual(readPins(home), { "/abs": "qa" })
})

/* ───────────────────────────── board ───────────────────────────── */

const PLAN = {
  goal: "Predict churn",
  at: "2026-12-02T10:00:00.000Z",
  steps: [
    { title: "Find and download a churn dataset", doneWhen: "data saved with its sha256", files: [] },
    { title: "Train the model", doneWhen: "beats the baseline", files: ["train.py"] },
    { title: "Serve predictions", doneWhen: "the API answers", files: [], role: "backend" },
    { title: "Write the report", doneWhen: "report written", files: [] },
  ],
}
const RUNS = [
  { at: "2026-12-02T10:01:00.000Z", step: "1 Find and download a churn dataset", status: "pass", command: "python -m pytest", gates: [{ id: "G-DATA", status: "pass" }] },
  { at: "2026-12-02T10:02:00.000Z", step: "2 Train the model", status: "fail", command: "python -m pytest", gates: [{ id: "G-EVAL", status: "fail", reason: "below the baseline" }] },
]
const BUILDERS = [
  { step: "1 Find and download a churn dataset", cartridge: "kriya-role-data@1.0.0", tier: "budget", summary: "MODEL SAYS ALL GREEN" },
  { step: "2 Train the model", cartridge: "kriya-role-ml@1.1.0", tier: "budget" },
]

test("CR-05: a lane comes from the ledger: the builder's role, then the plan's, then a marked prediction", () => {
  const progress = { root: "/x", sessionId: "s1", plan: PLAN, runs: RUNS, builders: BUILDERS }
  const idle = lane({ progress })
  assert.deepEqual(idle.steps.map((s) => [s.role, s.state, s.predicted]), [
    ["data", "passed", false],
    ["ml", "failed", false],
    ["backend", "waiting", false],
    // No role's words describe a report: no guess (it used to say devops, from one stray word)
    [null, "waiting", false],
  ])
  const docker = lane({ progress: { ...progress, plan: { ...PLAN, steps: [...PLAN.steps.slice(0, 3), { title: "Package the service in a Docker container", doneWhen: "the image builds", files: [] }] } } })
  assert.deepEqual([docker.steps[3].role, docker.steps[3].predicted], ["devops", true])
  assert.equal(idle.done, 1)
  assert.equal(idle.steps[1].gates[0].text, "EVAL · failed: below the baseline")
  assert.equal(idle.steps[0].detail.cartridge, "kriya-role-data@1.0.0")
  // Model text never reaches the page
  assert.ok(!JSON.stringify(idle).includes("MODEL SAYS"))
  // With the project pinned to ML, the unplanned step is predicted as ML; recorded roles never change
  const pinned = lane({ progress, pin: "ml" })
  assert.equal(pinned.steps[3].role, "ml")
  assert.equal(pinned.steps[0].role, "data")
  // Working: the live step, its attempt counted, its gates waiting to be re-checked
  const live = lane({ progress, live: { n: 2, tier: "escalation" } })
  assert.equal(live.running, true)
  assert.deepEqual([live.steps[1].state, live.steps[1].attempts, live.steps[1].detail.tier, live.steps[1].gates[0].state], ["working", 2, "escalation", "waiting"])
  // Blocked, and no plan
  assert.equal(lane({ progress: { ...progress, runs: [{ ...RUNS[0], status: "blocked" }] } }).steps[0].state, "blocked")
  assert.equal(lane({ progress: { runs: [] } }), null)
})

test("CR-06: the board groups sessions by project, prefers the running one, and counts the team", () => {
  const home = freshHome()
  const a = temp("kriya-crew-a-")
  const b = temp("kriya-crew-b-")
  writeProgress(a, "old", { version: 1, root: a, sessionId: "old", plan: { ...PLAN, goal: "Old plan", at: "2026-12-01T00:00:00.000Z" }, runs: [], builders: [] })
  writeProgress(a, "s1", { version: 1, root: a, sessionId: "s1", plan: PLAN, runs: RUNS, builders: BUILDERS })
  writeProgress(b, "s2", { version: 1, root: b, sessionId: "s2", runs: [] })
  // A broken record is skipped, never fatal
  mkdirSync(join(home, "progress", "broken"), { recursive: true })
  writeFileSync(join(home, "progress", "broken", "x.json"), "{")
  setPin(b, "frontend", home)

  const board = crewBoard({ home })
  assert.equal(board.roles.length, 16)
  assert.equal(board.pinnable.length, 16)
  const pa = board.projects.find((p) => p.root === a)
  assert.equal(pa.lane.goal, "Predict churn")
  assert.equal(pa.sessions, 2)
  const pb = board.projects.find((p) => p.root === b)
  assert.deepEqual([pb.pin, pb.lane, pb.exists], ["frontend", null, true])
  const role = (id) => board.roles.find((r) => r.role === id)
  assert.deepEqual([role("data").passed, role("ml").passed, role("ml").working], [1, 0, 0])

  // The running session's plan is shown, even when an older one
  const running = crewBoard({ home, live: new Map([["old", { n: 1 }]]) })
  const ra = running.projects.find((p) => p.root === a)
  assert.equal(ra.lane.goal, "Old plan")
  assert.equal(ra.lane.running, true)
  assert.ok(running.roles.some((r) => r.working === 1))
})

/* ───────────────────────────── routes ───────────────────────────── */

const req = (body, type = "application/json") => new Request("http://x/api/kriya.crew.pin", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) })

test("CR-07: the routes: the board reads, and a pin is only for a project Kriya has worked in", async () => {
  const home = freshHome()
  const a = temp("kriya-crew-r-")
  writeProgress(a, "s1", { version: 1, root: a, sessionId: "s1", plan: PLAN, runs: RUNS, builders: BUILDERS })
  const routes = handlers({ running: () => ["s1", "gone"], liveOf: (id) => (id === "s1" ? { n: 3 } : undefined), home })
  assert.deepEqual(ROUTES, { board: "/api/kriya.crew", pin: "/api/kriya.crew.pin" })
  const board = await routes.board()
  assert.equal(board.projects[0].lane.steps[2].state, "working")

  const ok = await answer(routes.pin, req({ root: a, role: "ml" }))
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { root: a, pin: "ml" })
  assert.equal(readPins(home)[a], "ml")
  const unknown = await answer(routes.pin, req({ root: "/somewhere/else", role: "ml" }))
  assert.equal(unknown.status, 400)
  assert.match((await unknown.json()).error, /isn't one Kriya has worked in/)
  assert.equal((await answer(routes.pin, req({ root: a, role: "wizard" }))).status, 400)
  assert.equal((await answer(routes.pin, req("x", "text/plain"))).status, 400)
  const off = await answer(routes.pin, req({ root: a, role: null }))
  assert.deepEqual(await off.json(), { root: a, pin: null })
  // An unexpected failure is a plain 500, its detail only in the log
  const logged = []
  const boom = await answer(() => { throw new Error("secret detail") }, req({}), (e) => logged.push(e))
  assert.equal(boom.status, 500)
  assert.ok(!(await boom.text()).includes("secret detail"))
  assert.equal(logged.length, 1)
})

/* ───────────────────────────── switch and mounting ───────────────────────────── */

test("CR-08: Crew is on by default (owner, 2026-12-02), its row is behind its switch and Web UI only", () => {
  assert.deepEqual(SWITCHES.find(([f]) => f === "crew"), ["crew", "KRIYA_CREW", true])
  assert.ok(LINKED["@kriya-ai/harness-crew"].endsWith(join("plugins", "crew")))
  for (const profile of ["kriya", "kriya-run", "kriya-acp"])
    assert.match(readFileSync(join(ROOT, "expected", `${profile}.dump.yml`), "utf8"), /- id: kriya-crew\n {2}name: '@kriya-ai\/harness-crew'\n {2}disabled: !!js >-\n {4}process\.env\.KRIYA_CREW !== 'on'/)
  // A run pinned to a KRHE profile is an experiment: Crew stays off so the profile alone decides
  assert.equal(flowEnv({ profile: { env: { KRIYA_LOOP: "on", KRIYA_CREW: "on" } } }).KRIYA_CREW, "off")
  assert.equal(flowEnv({}).KRIYA_CREW, undefined)
  // Launch turns cartridges on with Crew, only where the person didn't set them
  assert.match(readFileSync(join(ROOT, "src", "launch.js"), "utf8"), /KRIYA_CREW === "on" && applyWorkforce\(process\.env, true, \["cartridges"\]\)/)
})

/* ───────────────────────────── the page ───────────────────────────── */

const over = { data: undefined }
const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
  useState: (v) => {
    const init = typeof v === "function" ? v() : v
    if (init && typeof init === "object" && "data" in init && over.data) return [{ data: over.data, error: null }, () => {}]
    return [init, () => {}]
  },
  useEffect: () => {},
  useCallback: (f) => f,
}
const render = (node) => {
  if (Array.isArray(node)) return node.map(render)
  if (!node || typeof node !== "object") return node
  if (typeof node.type === "function") return render(node.type({ ...node.props, children: node.children }))
  return { ...node, children: node.children.map(render) }
}
const text = (node) => (node === null || node === undefined || node === false ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(text).join("") : text(node.children))

function loadClient(storage) {
  let spec
  const context = { window: { __ModuleLoader__: { load: (s) => (spec = s) } }, localStorage: storage }
  context.globalThis = context
  vm.runInNewContext(readFileSync(join(ROOT, "plugins", "crew", "client.js"), "utf8"), context)
  return spec.factory((name) => (name === "react" ? react : assert.fail(`unexpected require ${name}`)))
}

test("CR-09: the page draws the team and each project's steps, in words or under the hood; storage may fail", () => {
  const home = freshHome()
  const a = temp("kriya-crew-u-")
  writeProgress(a, "s1", { version: 1, root: a, sessionId: "s1", plan: PLAN, runs: RUNS, builders: BUILDERS })
  over.data = crewBoard({ home, live: new Map([["s1", { n: 2, tier: "escalation" }]]) })
  try {
    const story = text(render(react.createElement(loadClient({ getItem: () => null, setItem() {} }).CrewPage)))
    assert.match(story, /Crew/)
    assert.match(story, /The team/)
    assert.match(story, /ML & AI/)
    assert.match(story, /ML & AI is building this now\./)
    assert.match(story, /Data built it and every check passed\./)
    assert.match(story, /1 of 4 steps passed/)
    assert.ok(!story.includes("kriya-role-ml@1.1.0"))
    // Under the hood: the cartridge, the model level and the check the loop used
    const hood = text(render(react.createElement(loadClient({ getItem: () => "hood", setItem() {} }).CrewPage)))
    assert.match(hood, /kriya-role-ml@1\.1\.0/)
    assert.match(hood, /escalation/)
    assert.match(hood, /python -m pytest/)
    // A private window whose storage throws still renders
    const throwing = { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("denied") } }
    assert.match(text(render(react.createElement(loadClient(throwing).CrewPage))), /The team/)
  } finally {
    over.data = undefined
  }
  const C = loadClient(undefined)
  // Every interactive control is at least 44 px; motion yields to reduced motion
  assert.match(C.CSS, /\.kh-cw-seg button \{ min-height: 44px; min-width: 44px;/)
  assert.match(C.CSS, /\.kh-cw-lead select \{ min-height: 44px; min-width: 44px;/)
  assert.match(C.CSS, /prefers-reduced-motion: reduce/)
  assert.match(C.CSS, /@media \(max-width: 767px\)/)
  // Mounting registers the page and the sidebar row
  const seen = []
  C.apply({ effect() {}, slots: { inject: (_n, fn) => fn(), register: (where) => seen.push(where) } })
  assert.deepEqual(seen.map((s) => s.name), ["main", "sidebar.panellist"])
  assert.equal(seen[1].label, "Crew")
})
