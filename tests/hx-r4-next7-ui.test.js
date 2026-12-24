import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { statsRoute, namesOf, ROUTE } from "../plugins/stats/index.js"
import { activityDir, activityProject } from "../src/activity-ledger.js"
import * as server from "../src/activity-stats.js"
import { folder } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-40 (Harness 4.x Wave N7): the Activity & cost page, drawn here with a stand-in for React, and its route.

const NOON = Date.UTC(2026, 11, 24, 12)
const DAY = 86_400_000
const line = (kind, fields, t = NOON) => `\n${JSON.stringify({ v: 1, t, z: new Date(t).getTimezoneOffset(), kind, ...fields })}\n`
const pair = (id, cost, over = {}, t = NOON) => line("request", { session: "session-abcdef0123", turn: 1, project: "p1", name: "northwind", mode: "build", role: "lead", where: "own", model: "OpenRouter · a/b", input: 100, output: 10, read: 400, id, ...over }, t) + line("answer", { id, provider: "openrouter", model: "a/b", input: 500, output: 10, read: 400, thinking: 4, ...(cost !== undefined && { cost }), ...over.answer }, t)
function home(...lines) {
  const dir = freshHome()
  mkdirSync(activityDir(dir), { recursive: true })
  writeFileSync(join(activityDir(dir), "2026-12.jsonl"), lines.join(""))
  return dir
}
const get = async (dir, query = "range=30d", options = {}) => statsRoute({ home: dir, env: {}, now: () => NOON, unsaved: () => ({ waiting: 0, dropped: 0 }), ...options })(new Request(`http://127.0.0.1${ROUTE}?${query}`))
const json = async (...args) => (await get(...args)).json()

/** The page's module on a stand-in for React: hooks give their first value, a chart is 900 wide, the data is `data` */
function client(data, view = {}) {
  const react = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (v) => [v?.busy === true ? { data, error: "", busy: false } : v === 0 ? 900 : v?.range && v?.measure ? { ...v, ...view } : typeof v === "function" ? v() : v, () => {}],
    useMemo: (f) => f(),
    useCallback: (f) => f,
    useRef: (current) => ({ current }),
    useEffect: () => {},
  }
  let made
  const window = { __ModuleLoader__: { load: (m) => (made = m.factory((id) => (id === "react" ? react : assert.fail(id)))) } }
  new Function("window", readFileSync(join(ROOT, "plugins", "stats", "client.js"), "utf8"))(window)
  return made
}
/** Everything the page draws, as text; siblings with one key fail, since React then leaves old shapes behind */
function draw(node, out = { text: [], nodes: [] }) {
  if (Array.isArray(node)) node.forEach((n) => draw(n, out))
  else if (typeof node === "string" || typeof node === "number") out.text.push(String(node))
  else if (node && typeof node === "object") {
    const keys = node.children.filter((c) => c?.props?.key !== undefined).map((c) => String(c.props.key))
    assert.equal(new Set(keys).size, keys.length, `two of ${typeof node.type === "string" ? node.type : node.type.name} share a key: ${keys.filter((k, i) => keys.indexOf(k) !== i).slice(0, 3)}`)
    if (typeof node.type === "function") draw(node.type({ ...node.props, children: node.children }), out)
    else {
      out.nodes.push(node)
      draw(node.children, out)
    }
  }
  return out
}
const page = (data, view) => {
  const out = draw({ type: client(data, view).StatsPage, props: {}, children: [] })
  return { ...out, said: out.text.join(" ") }
}

test("H4-40p: the page says amounts and counts as the command does", () => {
  const c = client(null)
  for (const n of [0, 1, 420, 9_999, 10_000, 14_999, 15_000, 123_456_789, 999_995_000]) assert.equal(c.money(n), server.money(n))
  for (const n of [0, 999, 1000, 99_949, 99_950, 999_499, 999_500, 999_500_000]) assert.equal(c.compact(n), server.compact(n))
  assert.deepEqual(c.ROLES, server.ROLES)
  assert.deepEqual(Object.fromEntries(c.OUTCOMES.map(([id, , label]) => [id, label])), server.OUTCOME_WORDS)
})

test("H4-40p: every view draws whole, in money and in tokens, for a day, a month and years, and each control has a name", async () => {
  const lines = []
  for (let d = 0; d < 400; d += 3) lines.push(pair(`g${d}`, d % 4 ? d * 1000 : undefined, { session: `session-${d}`, project: `p${d % 3}`, turn: d % 2 }, NOON - d * DAY))
  const dir = home(...lines, line("request", { session: "session-0", turn: 0, project: "p0", name: "northwind", role: "scout", where: "kriya", model: "Kriya Balanced", input: 9, output: 9, estimate: 40 }))
  for (const range of ["today", "7d", "30d", "90d", "365d", "all"])
    for (const measure of ["money", "tokens"])
      for (const tab of ["project", "session", "task", "model", "role", "mode"]) {
        const { nodes, said } = page(await json(dir, `range=${range}&measure=${measure}`), { range, measure, tab })
        assert.match(said, /Where it went/)
        assert.doesNotMatch(said, /undefined|NaN|\[object|null/, `${range} ${measure} ${tab}`)
        for (const n of nodes.filter((x) => x.type === "button")) assert.ok(draw(n).text.join("").trim() || n.props["aria-label"], "a button without a name")
        for (const n of nodes.filter((x) => x.props.role === "slider")) assert.ok(n.props["aria-label"] && n.props["aria-valuetext"] && n.props.tabIndex === 0)
      }
})

test("H4-40p: what is known about the money is what is shown: at least, estimated, no price, nothing to pay, unknown; never an invented $0", async () => {
  const shown = async (dir, options) => page(await json(dir, "range=30d", options))
  assert.match((await shown(home(pair("1", 2_500_000)))).said, /\$2\.50 as your providers reported it/)
  const least = await shown(home(pair("1", 2_500_000), pair("2")))
  assert.match(least.said, /At least \$2\.50/)
  assert.match(least.said, /1 request \(510 tokens\) came without a price/)
  const none = await shown(home(pair("1")))
  assert.match(none.said, /No price known Your provider doesn't say/)
  assert.doesNotMatch(none.said, /\$0(?!\.0*[1-9])(?:\.00)?(?= as| report| of)/)
  assert.match((await shown(home(line("request", { session: "s", role: "lead", where: "local", model: "Local · q", input: 5, output: 5 })))).said, /Nothing to pay Every request ran on this computer/)
  assert.match((await shown(home(line("request", { session: "s", role: "lead", where: "kriya", model: "Kriya Balanced", input: 5, output: 5, estimate: 30_000 })))).said, /About \$0\.03 estimated from Kriya's listed prices/)
  const broken = await shown(home("garbage\n"))
  assert.match(broken.said, /Unknown The records can't be read/)
  assert.doesNotMatch(broken.said, /\$0|Tokens|0 tasks/)
  assert.ok(broken.nodes.some((n) => n.props.role === "alert"))
  const empty = await shown(freshHome())
  assert.match(empty.said, /Nothing counted yet/)
  assert.doesNotMatch(empty.said, /\$/)
  assert.match((await shown(home(pair("1", 5)), { unsaved: () => ({ waiting: 2, dropped: 0 }) })).said, /2 records couldn't be saved and will be tried again/)
})

test("H4-40p: today against the daily limit; a count that can't be read is said, not shown as nothing", async () => {
  const dir = home(pair("1", 5))
  const env = { KRIYA_DAILY_CAP_USD: "2" }
  writeFileSync(join(dir, "own-spend.json"), "{broken")
  assert.match(page(await json(dir, "range=30d", { env })).said, /What today cost can't be read/)
  const today = new Date(NOON)
  writeFileSync(join(dir, "own-spend.json"), JSON.stringify({ day: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`, microUsd: 410_000, unpriced: 0 }))
  assert.match(page(await json(dir, "range=30d", { env })).said, /Today: \$0\.41 of your \$2\.00 daily limit\./)
  assert.equal((await json(dir)).limit, null)
})

test("H4-40p: bars take every day into account, by day, week, month and hour, and the axis is round", async () => {
  const dir = home(pair("1", 100), pair("2", 50, {}, NOON - 80 * DAY), pair("3", 7, {}, NOON - 1000 * DAY))
  for (const [range, unit, count] of [["today", "hour", 24], ["30d", "day", 30], ["365d", "week", 53], ["all", "month", 34]]) {
    const data = await json(dir, `range=${range}`)
    const { unit: said, list } = client(null).bucketsOf(data)
    assert.equal(said, unit)
    assert.ok(Math.abs(list.length - count) <= 1, `${range}: ${list.length}`)
    assert.equal(list.reduce((n, b) => n + b.reported, 0), data.totals.reported)
  }
  const { ticksOf, levelsOf } = client(null)
  assert.deepEqual(ticksOf(3_530_000, true), [0, 2_000_000, 4_000_000])
  assert.deepEqual(ticksOf(1, true), [0, 1])
  const level = levelsOf([0, 1, 2, 3, 4, 1000])
  assert.deepEqual([0, 1, 2, 3, 4, 1000].map(level), [0, 1, 1, 2, 3, 4])
})

test("H4-40q: the picture and the table hold no project name and no money until they are ticked", async () => {
  const dir = home(pair("1", 2_500_000))
  const data = await json(dir, "range=30d&project=p1")
  const { cardOf } = client(null)
  const plain = JSON.stringify(cardOf(data))
  assert.doesNotMatch(plain, /northwind|\$|2\.5/)
  assert.match(plain, /510.*tokens/)
  const full = JSON.stringify(cardOf(data, { names: true, withMoney: true }))
  assert.match(full, /northwind/)
  assert.match(full, /\$2\.50/)
  const table = await (await get(dir, "export=csv&range=30d")).text()
  assert.doesNotMatch(table, /northwind|usd|2\.5/)
  assert.match(await (await get(dir, "export=csv&range=30d&names=1&money=1")).text(), /northwind,OpenRouter,a\/b,1,100,400,0,10,0,2\.500000/)
  // Ticking is the only way: other words for yes are no
  assert.doesNotMatch(await (await get(dir, "export=csv&range=30d&names=true&money=yes")).text(), /northwind|usd/)
})

test("H4-40q: a session's title is looked up where it is and never sent; one that is gone has its id", async () => {
  const data = await json(home(pair("1", 5)))
  assert.doesNotMatch(JSON.stringify(data), /title/i)
  const { nameOf } = client(null)
  assert.equal(nameOf("session", { key: "session-abcdef0123" }), "Session abcdef01")
  assert.equal(nameOf("session", { key: null }), "Not tied to a session")
})

test("H4-40q: the route reads only, takes today's project names, and answers a wrong question with a sentence", async () => {
  const cwd = folder()
  const { project } = activityProject(cwd)
  const dir = home(pair("1", 5, { project }))
  const projects = () => [{ id: "w", title: "Renamed", directory: cwd }, { id: "x", title: "Gone", directory: null }]
  assert.deepEqual([...namesOf(projects())], [[project, "Renamed"]])
  assert.equal((await json(dir, "range=30d", { projects })).by.project.rows[0].name, "Renamed")
  const wrong = await get(dir, "range=forever")
  assert.equal(wrong.status, 400)
  assert.match((await wrong.json()).error, /A range is one of/)
  assert.equal((await get(dir)).headers.get("cache-control"), "no-store")
  assert.match(readFileSync(join(ROOT, "plugins", "stats", "index.js"), "utf8"), /methods: \["GET"\]/)
})

test("H4-40r: a page beside Run board and Automations, shown by default", () => {
  const c = client(null)
  const slots = []
  c.apply({ slots: { inject: (_, f) => f(), register: (options) => slots.push(options) } })
  assert.deepEqual(slots.map((s) => [s.name, s.key ?? s.id, s.label, s.order]), [["main", "kriya-stats", undefined, undefined], ["sidebar.panellist", "kriya-stats", "Activity & cost", 5.8]])
  assert.match(readFileSync(join(ROOT, "plugins", "sidebar-more", "client.js"), "utf8"), /"kriya-automations", "kriya-stats"\]/)
})
