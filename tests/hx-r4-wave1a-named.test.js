import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { checkNamed, collectNamed, duplicateHelpers, namedCheck, namedFile, namedNotice, noteNamed, readNamed, strikeNamed } from "../src/named.js"
import { checkHandler, handler } from "../plugins/progress/index.js"
import { importGraph } from "../src/recon.js"
import { checkpoint } from "../src/checkpoints.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, privateFile } from "./helpers.js"
import { kriya } from "./fixtures/hx/spike.js"

// Harness 4.0 H4-03: what you named must exist (src/named.js). Exact names, signatures, paths and "don't touch" items
// from the request are compared with the finished files by code, and a new function that copies a helper is named.

const seen = (text, exists = () => true) => collectNamed(text, { exists }).map((i) => `${i.kind}: ${i.text}`)

function put(dir, files) {
  for (const [name, body] of Object.entries(files)) {
    if (body === null) rmSync(join(dir, name))
    else {
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      writeFileSync(join(dir, name), body)
    }
  }
}
function project(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-named-")))
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, stdio: "ignore" })
  git("init", "-q")
  put(dir, { "package.json": '{"name":"t"}\n', ...files })
  git("add", "-A")
  git("commit", "-qm", "start")
  return dir
}

/** What Kriya finds after `request` was answered by turning `before` into `after` */
function findings(request, before, after) {
  const dir = project(before)
  put(dir, after)
  const changed = Object.keys(after)
  const change = { root: dir, graph: importGraph(dir), changed, before: new Map(changed.map((f) => [f, before[f]])) }
  const items = collectNamed(request, { exists: (p) => changed.concat(Object.keys(before)).some((f) => f === p || f.startsWith(p)) })
  return { named: checkNamed(items, change).map((f) => f.why), copies: duplicateHelpers(change, items).map((f) => f.why) }
}
const clean = (request, before, after) => assert.deepEqual(findings(request, before, after), { named: [], copies: [] }, request)

/* ───────────── what is collected ───────────── */

test("H4-03a: names, signatures, paths and don't-touch items are collected from how a request asks for them", () => {
  assert.deepEqual(seen("Create src/sim.js with createSim({ seed }) and an advance(ms) method. Don't touch billing/."), ["path: src/sim.js", "function: createSim({ seed })", "function: advance(ms)", "untouched: billing/"])
  assert.deepEqual(seen("In src/sim.js, export `createSim({ seed })` with `advance(ms)`."), ["function: createSim({ seed })", "function: advance(ms)"])
  assert.deepEqual(seen("src/sim.js exports `createSim({ seed }).advance(ms)`"), ["function: createSim({ seed })", "function: advance(ms)"])
  assert.deepEqual(seen("Please add a pure helper `parseRange(text)` to src/range.js"), ["function: parseRange(text)"])
  assert.deepEqual(seen("Could you write a deterministic fixed-step simulation `createSim({ seed, width })`?"), ["function: createSim({ seed, width })"])
  assert.deepEqual(seen("Rename `fetchUser(id)` to `loadUser(id)`"), ["function: loadUser(id)"])
  assert.deepEqual(seen("Add a `created_at` column and the `useCart` hook"), ["name: created_at", "name: useCart"])
  assert.deepEqual(seen("Put the helper in `src/lib/dates.js`"), ["path: src/lib/dates.js"])
  assert.deepEqual(seen("- add `total(items, taxRate)` to the cart\n- leave `src/legacy/api.js` alone\n- don't edit `package.json` or schema/base.sql"), ["function: total(items, taxRate)", "untouched: src/legacy/api.js", "untouched: package.json", "untouched: schema/base.sql"])
  assert.deepEqual(seen("Speed up the report without touching `db/schema.sql`"), ["untouched: db/schema.sql"])
  assert.deepEqual(seen("Tidy up. Keep `parseRange` unchanged."), ["untouched: parseRange"])
  // Named twice is one item, and a don't-touch path has to be there to be kept
  assert.deepEqual(seen("Add `parseRange(text)`. Create `parseRange(text)`."), ["function: parseRange(text)"])
  assert.deepEqual(seen("Don't touch and/or his/her input/output", () => false), [])
})

const ORDINARY = [
  "Fix the login button, it doesn't work on Safari",
  "Add GitHub login with NextAuth.js and PostgreSQL",
  "Make formatDate(date) accept a locale",
  "Change getUser(id) so it returns null instead of throwing",
  "Use something like `debounceInput(fn, 300)` for the search box",
  "Why does `getUser(id)` return null sometimes?",
  "Should we add a `useAuth(options)` hook or keep the context?",
  "Is it better to create `makeStore(init)` or to use Redux?",
  "Add tests for parseRange(text)",
  "Add an optional `locale` to formatDate(date)",
  "Add logging around chargeCard(order, amount)",
  "Add a dark mode toggle (like on GitHub)",
  "Create a landing page for my bakery with a menu(PDF) and photo(s)",
  "Write a function that reverses a string",
  "Refactor the search to call lodash.debounce(fn, 100)",
  "Please don't change the design, and don't touch anything else",
  "Don't change the signature of formatDate(date)",
  "Don't touch anything outside src/",
  "Don't edit src/api.js unless you have to",
  "Set up CI with actions/checkout@v4 and add 20.x/22.x to the matrix",
  "Add https://example.com/docs/setup.html to the footer",
  "Create a .env.example and install `date-fns`",
  "Add an `npm run lint` script",
  "create table users(id, name)",
  "When users create `newItem(x)` twice the list shows it twice, fix that",
  "I added `parseRows(text, sep)` yesterday and it breaks on empty lines",
  "Add either `loadUser(id)` or `fetchUser(id)`, whatever fits",
  "Maybe add a `retryFetch(url, times)`? Not sure",
  "TypeError: x.map is not a function\n    at renderList (src/list.js:12:5)\n    at Object.<anonymous> (src/app.js:3:1)",
  "It fails with:\n```\ncreate createThing({ a }) failed\n```\nfix it",
  "> add `quotedThing(a, b)`\nI don't agree with this comment, reply to it",
  "Update three.js, chart.js and Next.js",
  "Add a scene with three.js",
  "Add support for iPhone and macOS, with webGL turned off",
  "The onboarding is confusing. Can you make it simpler? Thanks (and sorry)",
  "బటన్ పని చేయడం లేదు, సరి చేయండి",
  "लॉगिन पेज ठीक करो और बटन का रंग नीला करो",
  "Add `API_KEY` to .env",
  "Don't add `extraHelper(a, b)`, the existing one is enough",
  "Move the header into its own component, e.g. `SiteHeader({ user })`",
  "Remove `oldThing(a, b)` and everything that uses it",
  "Add a link from docs/index.md to the wiki",
]
test("H4-03b: an example, a question, a description or a loose word is never collected", () => {
  for (const request of ORDINARY) assert.deepEqual(seen(request), [], request)
})

/* ───────────── the two failures it's for ───────────── */

// What glm-5.3-flash built in the roles-play scenario: right physics, another interface
const SIM_ASKED = "Build the simulation in src/sim.js: export `createSim({ seed })` with an `advance(ms)` method. Fixed steps, no Math.random."
const SIM_WRONG = `const STEP = 1000 / 60
export function createSim({ seed }) {
  return { seed, time: 0, x: 0 }
}
export function advance(sim, ms) {
  sim.time += ms
  while (sim.time >= STEP) {
    sim.time -= STEP
    sim.x += 1
  }
  return sim
}
`
const SIM_RIGHT = `const STEP = 1000 / 60
export function createSim({ seed, width = 800 }) {
  let time = 0
  const state = { seed, width, x: 0 }
  return {
    state,
    advance(ms) {
      time += ms
      while (time >= STEP) {
        time -= STEP
        state.x += 1
      }
    },
  }
}
`
test("H4-03c: roles-play replayed: advance(sim, ms) isn't the advance(ms) that was asked for", () => {
  const { named, copies } = findings(SIM_ASKED, {}, { "src/sim.js": SIM_WRONG })
  assert.equal(named.length, 1)
  assert.match(named[0], /`advance\(ms\)`.*src\/sim\.js:5.*`advance\(sim, ms\)`/)
  assert.deepEqual(copies, [])
  clean(SIM_ASKED, {}, { "src/sim.js": SIM_RIGHT })
  // The same interface as a class, as an arrow, in TypeScript
  clean(SIM_ASKED, {}, { "src/sim.ts": "export class Sim {\n  constructor(private seed: number) {}\n  advance(ms: number): void {\n    this.t += ms\n  }\n}\nexport const createSim = ({ seed }: { seed: number }) => new Sim(seed)\n" })
  clean(SIM_ASKED, {}, { "src/sim.js": "export const createSim = (options) => {\n  const { seed } = options\n  return { advance: (ms) => seed + ms }\n}\n" })
})

const DATES = `/** 2026-12-23 */
export function formatDate(date) {
  return date.toISOString().slice(0, 10)
}
`
test("H4-03d: skill-lean replayed: the project's formatDate written again, as a function and inline", () => {
  const before = { "src/dates.js": DATES, "src/todo.js": 'export const line = (todo) => `- ${todo.title}`\n' }
  const ask = "Show an optional due date after each todo's title"
  const inline = findings(ask, before, { "src/todo.js": 'export const line = (todo) => `- ${todo.title}${todo.due ? ` (${todo.due.toISOString().slice(0, 10)})` : ""}`\n' })
  assert.equal(inline.copies.length, 1)
  assert.match(inline.copies[0], /src\/todo\.js:1.*`formatDate`.*src\/dates\.js:2/)
  const again = findings(ask, before, { "src/todo.js": "function dueText(d) {\n  return d.toISOString().slice(0, 10);\n}\nexport const line = (todo) => `- ${todo.title} ${todo.due ? dueText(todo.due) : \"\"}`\n" })
  assert.equal(again.copies.length, 1)
  assert.match(again.copies[0], /`dueText`.*src\/todo\.js:1.*`formatDate`.*src\/dates\.js:2/)
  const samename = findings(ask, { ...before, "src/dates.js": DATES.replace("date.toISOString().slice(0, 10)", "date.toLocaleDateString(\"en-IN\")"), "src/a.js": 'import { formatDate } from "./dates.js"\nformatDate(1)\n', "src/b.js": 'import { formatDate } from "./dates.js"\nformatDate(2)\n' }, { "src/todo.js": "function format_date(d) {\n  const month = String(d.getMonth() + 1).padStart(2, \"0\")\n  return `${d.getFullYear()}-${month}`\n}\nexport const line = (todo) => format_date(todo.due)\n" })
  assert.equal(samename.copies.length, 1)
  assert.match(samename.copies[0], /`format_date`.*`formatDate`/)
  clean(ask, before, { "src/todo.js": 'import { formatDate } from "./dates.js"\nexport const line = (todo) => `- ${todo.title}${todo.due ? ` (${formatDate(todo.due)})` : ""}`\n' })
})

test("H4-03d: Python helpers too, whatever the names inside are", () => {
  const before = { "app/text.py": "def slugify(text):\n    words = text.lower().split()\n    return '-'.join(words)[:60]\n" }
  const { copies } = findings("add tags to posts", before, { "app/tags.py": 'def tag_slug(name):\n    # words joined by dashes\n    parts = name.lower().split()\n    return "-".join(parts)[:60]\n' })
  assert.equal(copies.length, 1)
  assert.match(copies[0], /`tag_slug`.*`slugify`/)
})

/* ───────────── what is judged ───────────── */

test("H4-03e: a name that isn't there, a path that isn't there, another order, a missing key, a touched folder", () => {
  const one = (request, before, after, pattern) => {
    const { named } = findings(request, before, after)
    assert.equal(named.length, 1, `${request}: ${named.join(" | ")}`)
    assert.match(named[0], pattern)
  }
  one("Add `parseRange(text)` to src/range.js", {}, { "src/range.js": "export const parse = (text) => text\n" }, /`parseRange\(text\)`.*isn't there/)
  one("Create src/lib/range.js", {}, { "src/range.js": "export const a = 1\n" }, /src\/lib\/range\.js isn't there/)
  one("Add a `useCart` hook", {}, { "src/cart.js": "export const useBasket = () => 1\n" }, /`useCart` isn't there/)
  one("Add `movePiece(from, to)`", {}, { "src/a.js": "export function movePiece(to, from) {\n  return [from, to]\n}\n" }, /`movePiece\(to, from\)`/)
  one("Add `createSim({ seed, width })`", {}, { "src/a.js": "export function createSim({ seed }) {\n  return seed\n}\n" }, /`createSim\(\{ seed \}\)`/)
  one("Add `createSim({ seed })`", {}, { "src/a.js": "export function createSim(seed) {\n  return seed * 2\n}\n" }, /`createSim\(seed\)`/)
  one("Add `parse_range(text)`", {}, { "a.py": "def parse_range(text, sep):\n    return text.split(sep)\n" }, /`parse_range\(text, sep\)`/)
  one("Fix the totals. Don't touch billing/", { "billing/tax.js": "export const tax = 1\n" }, { "billing/tax.js": "export const tax = 2\n" }, /billing\/.*billing\/tax\.js/)
  one("Fix it, but keep `taxOf` unchanged", { "a.js": "export function taxOf(x) {\n  return x * 2\n}\n" }, { "a.js": "export function taxOf(x) {\n  return x * 3\n}\n" }, /`taxOf`.*a\.js/)
})

test("H4-03f: ordinary work gives no finding", () => {
  clean("Add `parseRange(text)` to src/range.js", {}, { "src/range.js": "export function parseRange(input, { strict = false } = {}) {\n  return strict ? input : input.trim()\n}\n" })
  clean("Add `useCart(userId)`", {}, { "src/use-cart.tsx": "export const useCart = (userId: string): Cart => {\n  return load(userId)\n}\n" })
  clean("Add `parse_range(text)`", {}, { "a.py": "def parse_range(text: str, *, strict: bool = False) -> list:\n    return []\n" })
  clean("Add `saveOrder(order)`", {}, { "src/order.js": "export const saveOrder = withRetry(async (order, tries) => order)\n" })
  clean("Add `ParseRange(text)`", {}, { "range.go": "package main\n\nfunc ParseRange(text string, strict bool) error { return nil }\n" })
  clean("Add a `userId` column", {}, { "db/001.sql": "ALTER TABLE t ADD COLUMN user_id bigint;\n" })
  // Something that was there already is what the person described, not what was built
  clean("Add `retry` around `loadUser(id)` and write `src/a.js`", { "src/a.js": "export function loadUser(id, db) {\n  return db[id]\n}\n" }, { "src/a.js": "const retry = 1\nexport function loadUser(id, db) {\n  return db[id]\n}\n" })
  clean("Fix the totals. Don't touch billing/", { "billing/tax.js": "1\n", "a.js": "1\n" }, { "a.js": "2\n" })
  clean("Fix it, but keep `taxOf` unchanged", { "a.js": "export function taxOf(x) {\n  return x * 2\n}\nexport const b = 1\n" }, { "a.js": "export const b = 2\nexport function taxOf(x) {\n  return x * 2\n}\n" })
  // Parallel modules, handlers, tests, packages and moves repeat names and shapes on purpose
  const csv = "export function parseRow(line) {\n  return line.split(\",\").map((cell) => cell.trim())\n}\n"
  clean("add an xlsx importer", { "src/importers/csv.js": csv }, { "src/importers/xlsx.js": "export function parseRow(row) {\n  const cells = []\n  row.eachCell((c) => cells.push(c.value))\n  return cells\n}\n" })
  clean("add a second page", { "src/a.jsx": "export function A() {\n  const handleSubmit = (e) => {\n    e.preventDefault()\n    send(new FormData(e.target))\n  }\n  return handleSubmit\n}\n" }, { "src/b.jsx": "export function B() {\n  const handleSubmit = (e) => {\n    e.preventDefault()\n    save(new FormData(e.target), 1)\n  }\n  return handleSubmit\n}\n" })
  clean("test the dates", { "src/dates.js": DATES }, { "tests/dates.test.js": "const day = (d) => d.toISOString().slice(0, 10)\nday(new Date())\n" })
  clean("move the helper", { "src/dates.js": DATES }, { "src/dates.js": null, "src/lib/dates.js": DATES })
  clean("add the api package", { "web/package.json": "{}", "web/dates.js": DATES }, { "api/package.json": "{}", "api/dates.js": DATES })
  clean("small helpers", { "src/a.js": "export const pick = (o) => o.id\nexport const noop = () => {}\n" }, { "src/b.js": "export const take = (x) => x.id\nexport const nothing = () => {}\n" })
  // One name for two things, as Kriya's own radar and agent templates have
  const use = (n) => `import { templatesFor } from "./templates.js"\nexport const x${n} = templatesFor("a")\n`
  clean("add the radar", { "src/templates.js": "export const templatesFor = (useCase) => ALL.filter((t) => t.cases.includes(useCase))\n", "src/a.js": use(1), "src/b.js": use(2) }, { "src/radar/templates.js": "export const templatesFor = (role) => DUTIES.filter((t) => !t.roles.length || t.roles.includes(role))\n" })
  // Asked for by name: the person wants it there
  clean("Add `formatDate(date)` to src/print.js", { "src/dates.js": DATES }, { "src/print.js": DATES })
})

/* ───────────── a session ───────────── */

test("H4-03g: a turn's items wait for the turn that changes files, are checked once, and a struck one never again", async () => {
  freshHome()
  const dir = project({ "src/a.js": "export const a = 1\n", "billing/tax.js": "export const t = 1\n" })
  const at = async () => (await checkpoint(dir, "s1", "x")).tree
  noteNamed(dir, "s1", [`${SIM_ASKED} Don't touch billing/.`])
  noteNamed(dir, "s1", [`${SIM_ASKED} Don't touch billing/.`, "yes, go ahead"])
  assert.deepEqual(readNamed(dir, "s1").items.map((i) => i.text), ["src/sim.js", "createSim({ seed })", "advance(ms)", "billing/"].filter((t) => t !== "src/sim.js"))
  privateFile(namedFile(dir, "s1"))
  const from = await at()
  assert.equal(await namedCheck({ cwd: dir, sessionId: "s1", from, to: from }), undefined, "nothing changed yet")
  put(dir, { "src/sim.js": SIM_WRONG, "billing/tax.js": "export const t = 2\n" })
  const found = await namedCheck({ cwd: dir, sessionId: "s1", from, to: await at() })
  assert.equal(found.length, 2)
  const notice = namedNotice(found)
  assert.match(notice, /advance\(ms\)/)
  assert.match(notice, /billing\/tax\.js/)
  assert.match(notice, /later message|asked for it since/)
  // Kept with the item, where the person reads it
  assert.match(readNamed(dir, "s1").items.find((i) => i.text === "advance(ms)").why, /advance\(sim, ms\)/)
  assert.equal(readNamed(dir, "s1").items.find((i) => i.text === "createSim({ seed })").state, "found")
  // The person's own later message lifts a don't-touch item; what was found is not asked for again
  noteNamed(dir, "s1", [`${SIM_ASKED} Don't touch billing/.`, "yes, go ahead", "Now update billing/tax.js too"])
  assert.ok(!readNamed(dir, "s1").items.some((i) => i.kind === "untouched"))
  // Struck by the person: never judged again
  const n = readNamed(dir, "s1").items.findIndex((i) => i.text === "advance(ms)") + 1
  assert.equal(strikeNamed(dir, "s1", n).text, "advance(ms)")
  assert.equal(await namedCheck({ cwd: dir, sessionId: "s1", from, to: await at() }), undefined)
  assert.throws(() => strikeNamed(dir, "s1", 99), /no item 99/)
  // A session with nothing named has no file
  noteNamed(dir, "s2", ["fix the button"])
  assert.equal(readNamed(dir, "s2").items.length, 0)
  assert.throws(() => statSync(namedFile(dir, "s2")))
})

test("H4-03h: one folder has one list, whichever way its path is written", () => {
  const home = freshHome()
  const dir = project({ "src/a.js": "export const a = 1\n" })
  const same = [join(dir, "src", ".."), `${dir}/`]
  if (process.platform === "win32") same.push(dir.replaceAll("\\", "/"), dir.toUpperCase(), dir.replaceAll("\\", "/").toLowerCase())
  else {
    symlinkSync(dir, join(home, "alias"))
    same.push(join(home, "alias"))
  }
  for (const path of same) assert.equal(namedFile(path, "s1"), namedFile(dir, "s1"), path)
  assert.notEqual(namedFile(join(dir, "src"), "s1"), namedFile(dir, "s1"))
})

test("H4-03g: the plan's own symbols are held to their shape, never to being there, and its invariants to being untouched", async () => {
  freshHome()
  const dir = project({ "src/a.js": "export const a = 1\n", "db/schema.sql": "select 1;\n" })
  const plan = { goal: "sim", invariants: ["Don't change db/schema.sql"], steps: [{ title: "Build it", blueprint: { symbols: ["src/sim.js: createSim({ seed })", "stepOnce(state, dt)", "advance(ms) on the returned object"] } }] }
  noteNamed(dir, "s1", ["build the game"], plan)
  assert.deepEqual(readNamed(dir, "s1").items.map((i) => `${i.kind}: ${i.text}${i.from ? ` (${i.from})` : ""}`), ["function: createSim({ seed }) (plan)", "function: stepOnce(state, dt) (plan)", "function: advance(ms) (plan)", "untouched: db/schema.sql (plan)"])
  const from = (await checkpoint(dir, "s1", "x")).tree
  put(dir, { "src/sim.js": SIM_WRONG })
  const found = await namedCheck({ cwd: dir, sessionId: "s1", from, to: (await checkpoint(dir, "s1", "y")).tree })
  assert.deepEqual(found.map((f) => f.item), ["advance(ms)"])
})

test("H4-03g: the person reads and strikes items in the terminal and the Progress tab; the agent's shell can't strike", async () => {
  const home = freshHome()
  const dir = project({ "src/a.js": "export const a = 1\n" })
  noteNamed(dir, "s1", ["Add `parseRange(text)` and a `useCart` hook"])
  const env = { KRIYA_HOME: home }
  const list = await kriya(["verify", "named"], dir, env)
  assert.equal(list.code, 0, list.stderr)
  assert.match(list.stdout, /1\. .*parseRange\(text\)/)
  const refused = await kriya(["verify", "named", "strike", "1"], dir, { ...env, KRIYA_AGENT_SHELL: "1" })
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /yours alone/)
  assert.equal((await kriya(["verify", "named", "strike", "1"], dir, env)).code, 0)
  assert.equal(readNamed(dir, "s1").items[0].state, "struck")
  assert.equal((await kriya(["verify", "named", "strike", "9"], dir, env)).code, 1)

  const folderOf = async (id) => (id === "s1" ? dir : undefined)
  const shown = await handler({ folderOf })(new Request("http://127.0.0.1/api/kriya.progress?session=s1"))
  assert.deepEqual(shown.named.map((i) => [i.text, i.state]), [["parseRange(text)", "struck"], ["useCart", "waiting"]])
  const post = (body) => checkHandler({ folderOf })(new Request("http://127.0.0.1/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
  await post({ session: "s1", strike: "useCart" })
  assert.equal(readNamed(dir, "s1").items[1].state, "struck")
  await assert.rejects(post({ session: "s1", strike: "nothing" }), /isn't on the list/)
  // Without items the answer is what it always was
  assert.ok(!("named" in (await handler({ folderOf: async () => project({}) })(new Request("http://127.0.0.1/api/kriya.progress?session=s2")))))
  assert.ok(readFileSync(namedFile(dir, "s1"), "utf8").length < 5000)
})
